import { DurableObject } from "cloudflare:workers";
import { decryptSecret, uuid } from "../lib/crypto";
import { TenantDb } from "../lib/tenant-db";
import { DevNotaProvider, MockProvider, type Ambiente, type FiscalProvider, type NfcePayload } from "../fiscal/provider";
import { traduzirRejeicao } from "../fiscal/mensagens";
import { CRT, type Regime } from "../lib/fiscal-templates";

interface TenantFiscal {
	cnpj: string;
	ie: string | null;
	razao_social: string;
	uf: string;
	regime: string;
	ambiente: Ambiente;
	serie_nfce: number;
	endereco_json: string | null;
	devnota_token_enc: string | null;
	devnota_company_uuid: string | null;
}

/** Rateia o desconto do total entre os itens, proporcional ao valor (a NFC-e só tem desconto por item). */
export function ratearDesconto(valores: number[], desconto: number): number[] {
	const total = valores.reduce((a, v) => a + v, 0);
	if (!desconto || !total) return valores.map(() => 0);
	const partes = valores.map((v) => Math.floor((v * desconto) / total));
	let resto = desconto - partes.reduce((a, v) => a + v, 0);
	// centavos que sobraram vão para os maiores itens
	const ordem = valores.map((v, i) => [v, i] as const).sort((a, b) => b[0] - a[0]);
	for (let k = 0; resto > 0; k = (k + 1) % ordem.length, resto--) partes[ordem[k][1]]++;
	return partes;
}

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

	/**
	 * Escolhe o emissor:
	 * - token DevNota (da loja ou da plataforma) configurado → DevNota
	 * - sem token: simulado, exceto em PRODUÇÃO (aí recusa, para nunca gerar nota falsa em produção)
	 */
	private async provider(t: TenantFiscal): Promise<FiscalProvider> {
		const env = this.env as Env & { DEVNOTA_TOKEN?: string };
		const token = t.devnota_token_enc ? await decryptSecret(this.env, t.devnota_token_enc) : env.DEVNOTA_TOKEN;
		if ((this.env.FISCAL_PROVIDER as string) !== "mock" && token) {
			if (t.ambiente !== "SANDBOX" && !t.devnota_company_uuid) throw new Error("Informe o UUID da empresa na DevNota (Configurações) para emitir fora do modo treino");
			return new DevNotaProvider(this.env.DEVNOTA_BASE_URL, token, t.devnota_company_uuid);
		}
		if (t.ambiente === "PRODUCAO") throw new Error("Emissor fiscal não configurado (token DevNota ausente)");
		return new MockProvider();
	}

	/** Emite a NFC-e de uma venda já sincronizada. Idempotente: venda autorizada não é reemitida. */
	async emitir(tenantId: string, saleId: string) {
		const tdb = new TenantDb(this.env.DB, tenantId);
		const sale = await tdb.first<{ id: string; status: string; customer_doc: string | null; desconto_cent: number }>(
			"SELECT id, status, customer_doc, desconto_cent FROM sales WHERE tenant_id = ?1 AND id = ?2", saleId,
		);
		if (!sale) return { ok: false as const, mensagem: "Venda não encontrada" };
		if (sale.status === "AUTORIZADA") {
			const doc = await tdb.first("SELECT chave, numero, serie, qrcode_url, danfe_url FROM fiscal_docs WHERE tenant_id = ?1 AND sale_id = ?2 AND status = 'AUTORIZADA'", saleId);
			return { ok: true as const, status: "AUTORIZADA", doc };
		}

		const tenant = await tdb.tenant<TenantFiscal>();
		if (!tenant) return { ok: false as const, mensagem: "Loja não encontrada" };

		// Reenvio depois de rejeição: o operador corrigiu o cadastro (NCM, perfil fiscal). A cópia fiscal
		// dos itens desta venda é atualizada com o cadastro atual antes de emitir de novo.
		const rejeitada = await tdb.first("SELECT 1 FROM fiscal_docs WHERE tenant_id = ?1 AND sale_id = ?2 AND status = 'REJEITADA'", saleId);
		if (rejeitada) {
			await tdb.run(
				`UPDATE sale_items SET
				   ncm = COALESCE((SELECT p.ncm FROM products p WHERE p.tenant_id = sale_items.tenant_id AND p.id = sale_items.product_id), ncm),
				   unidade = COALESCE((SELECT p.unidade FROM products p WHERE p.tenant_id = sale_items.tenant_id AND p.id = sale_items.product_id), unidade),
				   cfop = COALESCE((SELECT f.cfop FROM products p JOIN fiscal_profiles f ON f.tenant_id = p.tenant_id AND f.id = COALESCE(p.fiscal_profile_id,
				            (SELECT id FROM fiscal_profiles WHERE tenant_id = p.tenant_id AND padrao = 1 LIMIT 1))
				          WHERE p.tenant_id = sale_items.tenant_id AND p.id = sale_items.product_id), cfop),
				   csosn_cst = COALESCE((SELECT f.csosn_cst FROM products p JOIN fiscal_profiles f ON f.tenant_id = p.tenant_id AND f.id = COALESCE(p.fiscal_profile_id,
				            (SELECT id FROM fiscal_profiles WHERE tenant_id = p.tenant_id AND padrao = 1 LIMIT 1))
				          WHERE p.tenant_id = sale_items.tenant_id AND p.id = sale_items.product_id), csosn_cst)
				 WHERE tenant_id = ?1 AND sale_id = ?2`,
				saleId,
			);
		}

		const itens = await tdb.all<{ seq: number; product_id: string | null; descricao: string; qtd_milesimos: number; preco_cent: number; desconto_cent: number; unidade: string; ncm: string; cfop: string; csosn_cst: string; ean: string | null; cest: string | null; codigo: string | null; pis_cofins_cst: string | null; origem: number | null }>(
			`SELECT i.seq, i.product_id, i.descricao, i.qtd_milesimos, i.preco_cent, i.desconto_cent, i.unidade, i.ncm, i.cfop, i.csosn_cst,
			        p.ean, p.cest, p.codigo, f.pis_cofins_cst, f.origem
			   FROM sale_items i
			   LEFT JOIN products p ON p.tenant_id = i.tenant_id AND p.id = i.product_id
			   LEFT JOIN fiscal_profiles f ON f.tenant_id = i.tenant_id AND f.id = COALESCE(p.fiscal_profile_id,
			        (SELECT id FROM fiscal_profiles WHERE tenant_id = i.tenant_id AND padrao = 1 LIMIT 1))
			  WHERE i.tenant_id = ?1 AND i.sale_id = ?2 ORDER BY i.seq`,
			saleId,
		);
		const pags = await tdb.all<{ forma: string; valor_cent: number; troco_cent: number }>(
			"SELECT forma, valor_cent, troco_cent FROM sale_payments WHERE tenant_id = ?1 AND sale_id = ?2 ORDER BY seq", saleId,
		);

		let prov: FiscalProvider;
		try {
			prov = await this.provider(tenant);
		} catch (e) {
			return { ok: false as const, status: "REJEITADA", mensagem: (e as Error).message };
		}

		// Tentativa anterior: PROCESSANDO → só consulta; REJEITADA → reaproveita o número (nota rejeitada não usa a numeração).
		const anterior = await tdb.first<{ id: string; numero: number; status: string; provider_ref: string | null }>(
			"SELECT id, numero, status, provider_ref FROM fiscal_docs WHERE tenant_id = ?1 AND sale_id = ?2 AND status IN ('PROCESSANDO','REJEITADA') ORDER BY criado_em DESC LIMIT 1",
			saleId,
		);
		const consultando = anterior?.status === "PROCESSANDO";
		const numero = anterior?.numero ?? (await this.proximoNumero(tdb, tenant.serie_nfce));
		const docId = anterior?.id ?? uuid();

		const brutos = itens.map((i) => Math.round((i.preco_cent * i.qtd_milesimos) / 1000));
		const rateio = ratearDesconto(brutos.map((b, k) => b - itens[k].desconto_cent), sale.desconto_cent);
		// troco sai do dinheiro: a nota informa o valor efetivamente pago em cada forma
		const payload: NfcePayload = {
			ambiente: tenant.ambiente,
			serie: tenant.serie_nfce,
			numero,
			referencia: saleId,
			emitente: { cnpj: tenant.cnpj, ie: tenant.ie, razaoSocial: tenant.razao_social, uf: tenant.uf, regime: tenant.regime, crt: CRT[tenant.regime as Regime] ?? 1, endereco: tenant.endereco_json ? JSON.parse(tenant.endereco_json) : null },
			destinatario: sale.customer_doc ? { documento: sale.customer_doc } : null,
			itens: itens.map((i, k) => ({
				seq: i.seq, codigo: i.codigo || i.product_id || String(i.seq), ean: i.ean, descricao: i.descricao, ncm: i.ncm, cest: i.cest,
				cfop: i.cfop, csosnCst: i.csosn_cst, pisCofinsCst: i.pis_cofins_cst ?? "49", origem: i.origem ?? 0, unidade: i.unidade,
				quantidade: i.qtd_milesimos / 1000, valorUnitario: i.preco_cent / 100, desconto: (i.desconto_cent + rateio[k]) / 100,
			})),
			pagamentos: pags.map((p) => ({ forma: p.forma, valor: (p.valor_cent - p.troco_cent) / 100, troco: p.troco_cent / 100 })),
		};

		if (!anterior) {
			await tdb.batch([
				tdb.prepare(
					"INSERT INTO fiscal_docs (tenant_id, id, sale_id, serie, numero, status) VALUES (?1, ?2, ?3, ?4, ?5, 'PROCESSANDO')",
					docId, saleId, tenant.serie_nfce, numero,
				),
				tdb.prepare("UPDATE sales SET status = 'FISCAL_PROCESSANDO', tipo = 'FISCAL' WHERE tenant_id = ?1 AND id = ?2", saleId),
			]);
		} else if (!consultando) {
			await tdb.batch([
				tdb.prepare("UPDATE fiscal_docs SET status = 'PROCESSANDO', motivo_rejeicao = NULL, provider_ref = NULL WHERE tenant_id = ?1 AND id = ?2", docId),
				tdb.prepare("UPDATE sales SET status = 'FISCAL_PROCESSANDO', tipo = 'FISCAL' WHERE tenant_id = ?1 AND id = ?2", saleId),
			]);
		}

		let r;
		try {
			r = consultando
				? await prov.consultar({ protocolo: anterior?.provider_ref, referencia: saleId, ambiente: tenant.ambiente })
				: await prov.emitir(payload);
		} catch (e) {
			// Sem resposta: fica PROCESSANDO e o cron reconsulta.
			return { ok: false as const, status: "FISCAL_PROCESSANDO", mensagem: `Sem resposta do emissor: ${(e as Error).message}. O caixa pode seguir.` };
		}

		if (r.status === "AUTORIZADA" || r.status === "CONTINGENCIA") {
			let xmlKey: string | null = null;
			if (r.status === "AUTORIZADA" && r.xml && r.chave) {
				xmlKey = `${tenantId}/nfce/${new Date().toISOString().slice(0, 7)}/${r.chave}.xml`;
				await this.env.FILES.put(xmlKey, r.xml, { httpMetadata: { contentType: "application/xml" } });
			}
			await tdb.batch([
				tdb.prepare(
					`UPDATE fiscal_docs SET status = ?3, chave = ?4, protocolo = ?5, qrcode_url = ?6, xml_r2_key = ?7, provider_ref = ?8,
					        provider_nota_id = ?9, danfe_url = ?10, autorizado_em = strftime('%Y-%m-%dT%H:%M:%fZ','now')
					  WHERE tenant_id = ?1 AND id = ?2`,
					docId, r.status, r.chave, r.status === "AUTORIZADA" ? (r.protocolo ?? null) : null, r.qrcodeUrl ?? null, xmlKey,
					r.providerRef ?? null, r.notaId ?? null, r.danfeUrl ?? null,
				),
				tdb.prepare("UPDATE sales SET status = ?3 WHERE tenant_id = ?1 AND id = ?2", saleId, r.status),
			]);
			return {
				ok: true as const,
				status: r.status,
				emissor: prov.nome,
				doc: { chave: r.chave, numero, serie: tenant.serie_nfce, qrcode_url: r.qrcodeUrl ?? null, danfe_url: r.danfeUrl ?? null },
			};
		}

		if (r.status === "REJEITADA") {
			const mensagem = r.correcao ? `${r.motivo}\nComo corrigir: ${r.correcao}` : traduzirRejeicao(r.codigo, r.motivo);
			await tdb.batch([
				tdb.prepare("UPDATE fiscal_docs SET status = 'REJEITADA', motivo_rejeicao = ?3 WHERE tenant_id = ?1 AND id = ?2", docId, `${r.codigo}: ${r.motivo}`),
				tdb.prepare("UPDATE sales SET status = 'REJEITADA' WHERE tenant_id = ?1 AND id = ?2", saleId),
			]);
			return { ok: false as const, status: "REJEITADA", mensagem };
		}

		await tdb.run("UPDATE fiscal_docs SET provider_ref = ?3 WHERE tenant_id = ?1 AND id = ?2", docId, r.providerRef ?? anterior?.provider_ref ?? null);
		return { ok: false as const, status: "FISCAL_PROCESSANDO", mensagem: "Nota em processamento na SEFAZ. O caixa pode seguir; o resultado aparece em instantes." };
	}

	/** Diagnóstico da conexão com a DevNota (tela de configurações). */
	async diagnostico(tenantId: string) {
		const tdb = new TenantDb(this.env.DB, tenantId);
		const t = await tdb.tenant<TenantFiscal>();
		if (!t) return { ok: false, mensagem: "Loja não encontrada" };
		try {
			const p = await this.provider(t);
			if (p instanceof DevNotaProvider) return await p.diagnostico();
			return { ok: true, mensagem: "Usando emissor SIMULADO (nenhum token DevNota configurado). As notas não são reais." };
		} catch (e) {
			return { ok: false, mensagem: (e as Error).message };
		}
	}
}
