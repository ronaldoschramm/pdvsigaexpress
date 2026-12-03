import { DurableObject } from "cloudflare:workers";
import { decryptSecret, uuid } from "../lib/crypto";
import { TenantDb } from "../lib/tenant-db";
import { DevNotaProvider, MockProvider, type FiscalProvider, type NfcePayload } from "../fiscal/provider";
import { traduzirRejeicao } from "../fiscal/mensagens";
import { CRT, type Regime } from "../lib/fiscal-templates";

/**
 * Um Durable Object por loja (env.TENANT.idFromName(tenantId)).
 * Por ser single-threaded, garante numeração NFC-e sequencial sem duplicar
 * mesmo com vários caixas emitindo ao mesmo tempo.
 */
export class TenantDO extends DurableObject<Env> {
	constructor(ctx: DurableObjectState, env: Env) {
		super(ctx, env);
		ctx.blockConcurrencyWhile(async () => {
			ctx.storage.sql.exec("CREATE TABLE IF NOT EXISTS numeracao (serie INTEGER PRIMARY KEY, ultimo INTEGER NOT NULL)");
		});
	}

	private async proximoNumero(tdb: TenantDb, serie: number): Promise<number> {
		const row = this.ctx.storage.sql.exec<{ ultimo: number }>("SELECT ultimo FROM numeracao WHERE serie = ?", serie).toArray()[0];
		let ultimo = row?.ultimo;
		if (ultimo === undefined) {
			// Primeira emissão nesta série: parte do maior número já gravado no D1.
			const max = await tdb.first<{ m: number | null }>("SELECT MAX(numero) AS m FROM fiscal_docs WHERE tenant_id = ?1 AND serie = ?2", serie);
			ultimo = max?.m ?? 0;
		}
		const n = ultimo + 1;
		this.ctx.storage.sql.exec("INSERT OR REPLACE INTO numeracao (serie, ultimo) VALUES (?, ?)", serie, n);
		return n;
	}

	private async provider(tenant: { devnota_token_enc: string | null }): Promise<FiscalProvider> {
		if (this.env.FISCAL_PROVIDER === "mock") return new MockProvider();
		if (!tenant.devnota_token_enc) throw new Error("Token DevNota não configurado para esta loja");
		return new DevNotaProvider(this.env.DEVNOTA_BASE_URL, await decryptSecret(this.env, tenant.devnota_token_enc));
	}

	/** Emite a NFC-e de uma venda já sincronizada. Idempotente: venda autorizada não é reemitida. */
	async emitir(tenantId: string, saleId: string) {
		const tdb = new TenantDb(this.env.DB, tenantId);
		const sale = await tdb.first<{ id: string; status: string; customer_doc: string | null }>(
			"SELECT id, status, customer_doc FROM sales WHERE tenant_id = ?1 AND id = ?2", saleId,
		);
		if (!sale) return { ok: false as const, mensagem: "Venda não encontrada" };
		if (sale.status === "AUTORIZADA") {
			const doc = await tdb.first("SELECT chave, numero, serie, qrcode_url FROM fiscal_docs WHERE tenant_id = ?1 AND sale_id = ?2 AND status = 'AUTORIZADA'", saleId);
			return { ok: true as const, status: "AUTORIZADA", doc };
		}

		const tenant = await tdb.tenant<{
			cnpj: string; ie: string | null; razao_social: string; uf: string; regime: string; ambiente: "HOMOLOGACAO" | "PRODUCAO";
			serie_nfce: number; endereco_json: string | null; devnota_token_enc: string | null;
		}>();
		if (!tenant) return { ok: false as const, mensagem: "Loja não encontrada" };

		const itens = await tdb.all<{ seq: number; product_id: string | null; descricao: string; qtd_milesimos: number; preco_cent: number; desconto_cent: number; unidade: string; ncm: string; cfop: string; csosn_cst: string }>(
			"SELECT seq, product_id, descricao, qtd_milesimos, preco_cent, desconto_cent, unidade, ncm, cfop, csosn_cst FROM sale_items WHERE tenant_id = ?1 AND sale_id = ?2 ORDER BY seq", saleId,
		);
		const pags = await tdb.all<{ forma: string; valor_cent: number; troco_cent: number }>(
			"SELECT forma, valor_cent, troco_cent FROM sale_payments WHERE tenant_id = ?1 AND sale_id = ?2 ORDER BY seq", saleId,
		);

		// Já existe tentativa sem resposta? Consulta no provedor em vez de gastar outro número.
		const pendente = await tdb.first<{ id: string; numero: number }>(
			"SELECT id, numero FROM fiscal_docs WHERE tenant_id = ?1 AND sale_id = ?2 AND status = 'PROCESSANDO'", saleId,
		);
		const numero = pendente?.numero ?? (await this.proximoNumero(tdb, tenant.serie_nfce));
		const payload: NfcePayload = {
			ambiente: tenant.ambiente,
			serie: tenant.serie_nfce,
			numero,
			referencia: saleId,
			emitente: { cnpj: tenant.cnpj, ie: tenant.ie, razaoSocial: tenant.razao_social, uf: tenant.uf, regime: tenant.regime, crt: CRT[tenant.regime as Regime] ?? 1, endereco: tenant.endereco_json ? JSON.parse(tenant.endereco_json) : null },
			destinatario: sale.customer_doc ? { documento: sale.customer_doc } : null,
			itens: itens.map((i) => ({
				seq: i.seq, codigo: i.product_id ?? String(i.seq), descricao: i.descricao, ncm: i.ncm, cfop: i.cfop, csosnCst: i.csosn_cst,
				unidade: i.unidade, quantidade: i.qtd_milesimos / 1000, valorUnitario: i.preco_cent / 100, desconto: i.desconto_cent / 100,
			})),
			pagamentos: pags.map((p) => ({ forma: p.forma, valor: p.valor_cent / 100, troco: p.troco_cent / 100 })),
		};

		const docId = pendente?.id ?? uuid();
		if (!pendente) {
			await tdb.batch([
				tdb.prepare(
					"INSERT INTO fiscal_docs (tenant_id, id, sale_id, serie, numero, status) VALUES (?1, ?2, ?3, ?4, ?5, 'PROCESSANDO')",
					docId, saleId, tenant.serie_nfce, numero,
				),
				tdb.prepare("UPDATE sales SET status = 'FISCAL_PROCESSANDO', tipo = 'FISCAL' WHERE tenant_id = ?1 AND id = ?2", saleId),
			]);
		}

		let r;
		try {
			const prov = await this.provider(tenant);
			r = pendente ? await prov.consultar(saleId) : await prov.emitir(payload);
		} catch (e) {
			// Sem resposta: fica PROCESSANDO e o cron reconsulta.
			return { ok: false as const, status: "FISCAL_PROCESSANDO", mensagem: `Sem resposta do emissor: ${(e as Error).message}` };
		}

		if (r.status === "AUTORIZADA" || r.status === "CONTINGENCIA") {
			let xmlKey: string | null = null;
			if (r.status === "AUTORIZADA" && r.xml) {
				xmlKey = `${tenantId}/nfce/${new Date().toISOString().slice(0, 7)}/${r.chave}.xml`;
				await this.env.FILES.put(xmlKey, r.xml, { httpMetadata: { contentType: "application/xml" } });
			}
			await tdb.batch([
				tdb.prepare(
					"UPDATE fiscal_docs SET status = ?3, chave = ?4, protocolo = ?5, qrcode_url = ?6, xml_r2_key = ?7, provider_ref = ?8, autorizado_em = strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE tenant_id = ?1 AND id = ?2",
					docId, r.status, r.chave, r.status === "AUTORIZADA" ? r.protocolo : null, r.qrcodeUrl, xmlKey, r.providerRef ?? null,
				),
				tdb.prepare("UPDATE sales SET status = ?3 WHERE tenant_id = ?1 AND id = ?2", saleId, r.status),
			]);
			return { ok: true as const, status: r.status, doc: { chave: r.chave, numero, serie: tenant.serie_nfce, qrcode_url: r.qrcodeUrl } };
		}

		if (r.status === "REJEITADA") {
			const mensagem = traduzirRejeicao(r.codigo, r.motivo);
			await tdb.batch([
				tdb.prepare("UPDATE fiscal_docs SET status = 'REJEITADA', motivo_rejeicao = ?3 WHERE tenant_id = ?1 AND id = ?2", docId, `${r.codigo}: ${r.motivo}`),
				tdb.prepare("UPDATE sales SET status = 'REJEITADA' WHERE tenant_id = ?1 AND id = ?2", saleId),
			]);
			return { ok: false as const, status: "REJEITADA", mensagem };
		}

		await tdb.run("UPDATE fiscal_docs SET provider_ref = ?3 WHERE tenant_id = ?1 AND id = ?2", docId, r.providerRef ?? null);
		return { ok: false as const, status: "FISCAL_PROCESSANDO", mensagem: "Nota em processamento. O caixa pode seguir." };
	}
}
