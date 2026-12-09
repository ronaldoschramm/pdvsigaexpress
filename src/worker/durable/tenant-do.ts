import { DurableObject } from "cloudflare:workers";
import { dadosQrDoXml } from "../fiscal/danfce";
import { decryptSecret, uuid } from "../lib/crypto";
import { credenciaisDevNota } from "../fiscal/devnota-admin";
import { TenantDb } from "../lib/tenant-db";
import { ACBR_ESCOPO_NFE, ACBR_ESCOPO_NFSE, acbrAdmin, AcbrNfseProvider, AcbrProvider, ambienteAcbr, cacheD1, ClienteAcbr, credenciaisAcbr, MockNfseProvider, montarDpsAcbr, montarNfeAcbr, opSimpNac, type LoginPrefeitura, type NfsePayload, type NfseResultado } from "../fiscal/acbr";
import { DevNotaProvider, MockProvider, type Ambiente, type CancelResultado, type EmissaoResultado, type FiscalProvider, type InutilizacaoResultado, type NfcePayload, type NfePayload } from "../fiscal/provider";
import { traduzirRejeicao } from "../fiscal/mensagens";
import { CRT, type Regime } from "../lib/fiscal-templates";
import { grupoIbsCbs, hojeBrasilia, type GrupoIbsCbs } from "../fiscal/ibscbs";
import { mensagemVigente } from "../lib/cupom";
import { consumirNota, cotaNfce, MSG_SEM_NOTAS, MSG_TESTE_PRODUCAO } from "../lib/cota-nfce";
import { carregarPlanos } from "../lib/planos";
import { itensNfe, MSG_SEM_NOTAS_NFE, nfeDadosSchema, payloadNfe, podeCancelarNfe, PRAZO_CANCELAMENTO_NFE_H, totalNfeCent, type NfeDados, type ProdutoNfe } from "../lib/nfe";
import { modulosDaLoja } from "../lib/modulos";
import { MSG_CIDADE_NAO_ATENDIDA, MSG_SEM_NOTAS_NFSE, nfseDadosSchema, payloadNfse, totalNfseCent, type ServicoRow } from "../lib/nfse";
import { cancelarCobrancas } from "../routes/financeiro";

interface NfeDocRow {
	id: string; ambiente: string; serie: number; numero: number | null; status: string; emissor: string | null; customer_id: string | null;
	dados_json: string; chave: string | null; provider_ref: string | null; autorizado_em: string | null; criado_em: string;
	pdf_r2_key: string | null; cce_seq: number;
}

interface NfseDocRow {
	id: string; ambiente: string; status: string; emissor: string | null; customer_id: string | null; dados_json: string;
	provider_ref: string | null; autorizado_em: string | null; criado_em: string; pdf_r2_key: string | null;
}

interface TenantFiscal {
	cnpj: string;
	ie: string | null;
	razao_social: string;
	uf: string;
	regime: string;
	ambiente: Ambiente;
	plano: string;
	serie_nfce: number;
	serie_nfe: number;
	acbr_nfe_cfg: string | null;
	acbr_nfse_cfg: string | null;
	nfse_prefeitura: string | null;
	municipio: string | null;
	im: string | null;
	endereco_json: string | null;
	devnota_token_enc: string | null;
	devnota_company_uuid: string | null;
	/** Emissor escolhido para a loja: DEVNOTA | ACBR */
	emissor: string;
	codigo_ibge: string | null;
	ibs_simples_pct: number | null;
	cbs_simples_pct: number | null;
	cbs_pct: number | null;
	ibs_uf_pct: number | null;
	ibs_mun_pct: number | null;
	pis_pct: number | null;
	cofins_pct: number | null;
	cupom_mensagem: string | null;
	cupom_msg_inicio: string | null;
	cupom_msg_fim: string | null;
}

/** Código gravado em fiscal_docs.emissor / nfce_inutilizacoes.emissor para o emissor usado. */
function codigoEmissor(p: FiscalProvider) {
	return p instanceof AcbrProvider ? "ACBR" : p instanceof DevNotaProvider ? "DEVNOTA" : "SIMULADO";
}

/** Prazo para cancelar NFC-e após a autorização (regra nacional da NFC-e). */
export const PRAZO_CANCELAMENTO_MIN = 30;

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
			ctx.storage.sql.exec("CREATE TABLE IF NOT EXISTS numeracao_nfe (chave TEXT PRIMARY KEY, ultimo INTEGER NOT NULL)");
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
	 * Escolhe o emissor. `emissor` = o que emitiu o documento (cancelar/consultar/XML vão sempre para ele);
	 * sem documento, vale o emissor atual da loja.
	 * - SIMULADO: nota do modo treino
	 * - ACBR: ACBr API (homologação ou produção); no modo treino (SANDBOX) usa o simulado
	 * - DEVNOTA (ou registros antigos sem emissor): token DevNota da loja ou da plataforma;
	 *   sem token, simulado — exceto em PRODUÇÃO (aí recusa, para nunca gerar nota falsa em produção)
	 */
	private async provider(t: TenantFiscal, emissor: string | null = t.emissor): Promise<FiscalProvider> {
		if (emissor === "SIMULADO") return new MockProvider();
		if (emissor === "ACBR" && (this.env.FISCAL_PROVIDER as string) !== "mock") {
			const amb = ambienteAcbr(t.ambiente);
			if (!amb) return new MockProvider();
			const cred = credenciaisAcbr(this.env, amb);
			if (!cred) throw new Error(`Ambiente criptografado sem credencial de ${amb === "prod" ? "produção" : "homologação"} na plataforma. Avise o suporte`);
			return new AcbrProvider(new ClienteAcbr(cred, cacheD1(this.env.DB)), t.cnpj);
		}
		const cred = await credenciaisDevNota(this.env, t.devnota_token_enc);
		if (cred) {
			if (t.ambiente !== "SANDBOX" && !t.devnota_company_uuid) throw new Error("Faça o cadastro fiscal da loja (Configurações) para emitir fora do modo treino");
			return new DevNotaProvider(cred.baseUrl, cred.token, t.devnota_company_uuid);
		}
		if (t.ambiente === "PRODUCAO") throw new Error("Emissor fiscal não configurado (ambiente criptografado sem token). Avise o suporte");
		return new MockProvider();
	}

	/**
	 * Guarda no R2 os XMLs das NFC-e do período que ainda não têm cópia local (para o pacote do contador).
	 * Faz no máximo `limite` downloads por chamada (limite de subrequisições do plano gratuito); o cliente repete até faltar 0.
	 */
	async baixarXmls(tenantId: string, de: string, ate: string, limite = 25) {
		const tdb = new TenantDb(this.env.DB, tenantId);
		const docs = await tdb.all<{ id: string; chave: string; provider_nota_id: string | null; autorizado_em: string; emissor: string | null }>(
			`SELECT id, chave, provider_nota_id, autorizado_em, emissor FROM fiscal_docs
			  WHERE tenant_id = ?1 AND status IN ('AUTORIZADA','CANCELANDO','CANCELADA') AND chave IS NOT NULL AND xml_r2_key IS NULL
			    AND autorizado_em >= ?2 AND autorizado_em < ?3
			  ORDER BY autorizado_em LIMIT ?4`,
			de, ate, limite + 1,
		);
		if (!docs.length) return { baixados: 0, faltam: 0, falhas: [] as string[] };
		const t = await tdb.tenant<TenantFiscal>();
		const provs = new Map<string, FiscalProvider | null>();
		let baixados = 0;
		const falhas: string[] = [];
		for (const d of docs.slice(0, limite)) {
			const qual = d.emissor ?? "DEVNOTA";
			if (!provs.has(qual)) provs.set(qual, await this.provider(t!, qual).catch(() => null));
			const prov = provs.get(qual);
			const xml = !prov ? null : await prov.obterXml({ notaId: d.provider_nota_id, chave: d.chave }).catch(() => null);
			if (!xml) {
				falhas.push(d.chave);
				continue;
			}
			const key = `${tenantId}/nfce/${d.autorizado_em.slice(0, 7)}/${d.chave}.xml`;
			await this.env.FILES.put(key, xml, { httpMetadata: { contentType: "application/xml" } });
			await tdb.run("UPDATE fiscal_docs SET xml_r2_key = ?3 WHERE tenant_id = ?1 AND id = ?2", d.id, key);
			baixados++;
		}
		return { baixados, faltam: Math.max(docs.length - baixados - falhas.length, 0), falhas };
	}

	/** Emite a NFC-e de uma venda já sincronizada. Idempotente: venda autorizada não é reemitida. */
	async emitir(tenantId: string, saleId: string) {
		const tdb = new TenantDb(this.env.DB, tenantId);
		const sale = await tdb.first<{ id: string; status: string; customer_doc: string | null; desconto_cent: number }>(
			"SELECT id, status, customer_doc, desconto_cent FROM sales WHERE tenant_id = ?1 AND id = ?2", saleId,
		);
		if (!sale) return { ok: false as const, mensagem: "Venda não encontrada" };
		if (sale.status === "CANCELADA" || sale.status === "CANCELANDO") return { ok: false as const, status: sale.status, mensagem: "Venda cancelada: não pode emitir NFC-e" };
		if (sale.status === "AUTORIZADA") {
			const doc = await tdb.first(
				"SELECT chave, numero, serie, qrcode_url, danfe_url, protocolo, autorizado_em, url_consulta, ambiente FROM fiscal_docs WHERE tenant_id = ?1 AND sale_id = ?2 AND status = 'AUTORIZADA'",
				saleId,
			);
			return { ok: true as const, status: "AUTORIZADA", doc };
		}

		const tenant = await tdb.tenant<TenantFiscal>();
		if (!tenant) return { ok: false as const, mensagem: "Loja não encontrada" };

		// Reenvio depois de rejeição: o operador corrigiu o cadastro (NCM, perfil fiscal). A cópia fiscal
		// dos itens desta venda é atualizada com o cadastro atual antes de emitir de novo.
		const rejeitada = await tdb.first("SELECT 1 FROM fiscal_docs WHERE tenant_id = ?1 AND sale_id = ?2 AND status IN ('REJEITADA','INUTILIZADA')", saleId);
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

		const itens = await tdb.all<{ seq: number; product_id: string | null; descricao: string; qtd_milesimos: number; preco_cent: number; desconto_cent: number; unidade: string; ncm: string; cfop: string; csosn_cst: string; ean: string | null; cest: string | null; codigo: string | null; pis_cofins_cst: string | null; origem: number | null; ibscbs_cst: string | null; ibscbs_cclasstrib: string | null; ibscbs_reducao_pct: number | null; icms_pct: number | null }>(
			`SELECT i.seq, i.product_id, i.descricao, i.qtd_milesimos, i.preco_cent, i.desconto_cent, i.unidade, i.ncm, i.cfop, i.csosn_cst,
			        p.ean, p.cest, p.codigo, f.pis_cofins_cst, f.origem, f.ibscbs_cst, f.ibscbs_cclasstrib, f.ibscbs_reducao_pct, f.icms_pct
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

		// IBS/CBS (reforma tributária): monta o grupo de cada item ou para aqui, antes de gastar numeração,
		// quando a nota certamente seria rejeitada (ex.: regime normal em 2027 sem alíquota da CBS).
		const dia = hojeBrasilia();
		const ibsCbs: (GrupoIbsCbs | null)[] = [];
		for (const i of itens) {
			const g = grupoIbsCbs(tenant, i, dia);
			if ("erro" in g) return { ok: false as const, status: "REJEITADA", mensagem: `Item ${i.seq} (${i.descricao}): ${g.erro}` };
			ibsCbs.push(g.grupo);
		}

		// Tentativa anterior: PROCESSANDO → só consulta (no emissor que recebeu a nota); REJEITADA → reaproveita o número
		// (nota rejeitada não usa a numeração) e emite pelo emissor atual da loja.
		const anterior = await tdb.first<{ id: string; numero: number; status: string; provider_ref: string | null; emissor: string | null }>(
			"SELECT id, numero, status, provider_ref, emissor FROM fiscal_docs WHERE tenant_id = ?1 AND sale_id = ?2 AND status IN ('PROCESSANDO','REJEITADA') ORDER BY criado_em DESC LIMIT 1",
			saleId,
		);
		const consultando = anterior?.status === "PROCESSANDO";

		// Cota de NFC-e (só produção): franquia do mês + notas avulsas. Sem nenhuma, não emite: a venda
		// vira gerencial "pediu nota" (Pendências) e é convertida em NFC-e depois que o gerente comprar notas.
		if (tenant.ambiente === "PRODUCAO") await carregarPlanos(this.env.DB);
		if (tenant.ambiente === "PRODUCAO" && !consultando) {
			const cota = await cotaNfce(this.env.DB, tenantId);
			if (cota.disponivel <= 0) {
				await tdb.run(
					"UPDATE sales SET status = 'GERENCIAL_CONCLUIDA', tipo = 'GERENCIAL', pediu_nota = 1 WHERE tenant_id = ?1 AND id = ?2 AND status = 'FISCAL_PENDENTE'",
					saleId,
				);
				return { ok: false as const, status: "SEM_NOTAS", mensagem: cota.emTeste ? MSG_TESTE_PRODUCAO : MSG_SEM_NOTAS };
			}
		}

		let prov: FiscalProvider;
		try {
			prov = await this.provider(tenant, consultando ? (anterior.emissor ?? "DEVNOTA") : tenant.emissor);
		} catch (e) {
			return { ok: false as const, status: "REJEITADA", mensagem: (e as Error).message };
		}
		const emissorDoc = codigoEmissor(prov);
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
			emitente: {
				cnpj: tenant.cnpj, ie: tenant.ie, razaoSocial: tenant.razao_social, uf: tenant.uf, regime: tenant.regime, crt: CRT[tenant.regime as Regime] ?? 1,
				endereco: tenant.endereco_json ? JSON.parse(tenant.endereco_json) : null, codigoMunicipio: tenant.codigo_ibge,
				pisPct: tenant.pis_pct, cofinsPct: tenant.cofins_pct,
			},
			destinatario: sale.customer_doc ? { documento: sale.customer_doc } : null,
			itens: itens.map((i, k) => ({
				seq: i.seq, codigo: i.codigo || i.product_id || String(i.seq), ean: i.ean, descricao: i.descricao, ncm: i.ncm, cest: i.cest,
				cfop: i.cfop, csosnCst: i.csosn_cst, pisCofinsCst: i.pis_cofins_cst ?? "49", origem: i.origem ?? 0, unidade: i.unidade,
				quantidade: i.qtd_milesimos / 1000, valorUnitario: i.preco_cent / 100, desconto: (i.desconto_cent + rateio[k]) / 100,
				ibsCbs: ibsCbs[k], icmsPct: i.icms_pct,
			})),
			pagamentos: pags.map((p) => ({ forma: p.forma, valor: (p.valor_cent - p.troco_cent) / 100, troco: p.troco_cent / 100 })),
			// Mensagem da loja (ex.: Boas Festas) no campo de interesse do contribuinte, impresso no DANFE NFC-e
			informacoesComplementares: mensagemVigente(tenant, dia),
		};

		if (!anterior) {
			await tdb.batch([
				tdb.prepare(
					"INSERT INTO fiscal_docs (tenant_id, id, sale_id, serie, numero, status, ambiente, emissor) VALUES (?1, ?2, ?3, ?4, ?5, 'PROCESSANDO', ?6, ?7)",
					docId, saleId, tenant.serie_nfce, numero, tenant.ambiente, emissorDoc,
				),
				tdb.prepare("UPDATE sales SET status = 'FISCAL_PROCESSANDO', tipo = 'FISCAL' WHERE tenant_id = ?1 AND id = ?2", saleId),
			]);
		} else if (!consultando) {
			await tdb.batch([
				tdb.prepare("UPDATE fiscal_docs SET status = 'PROCESSANDO', motivo_rejeicao = NULL, provider_ref = NULL, emissor = ?3 WHERE tenant_id = ?1 AND id = ?2", docId, emissorDoc),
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
			// DANFCE: URL de consulta e QR Code oficiais vêm do XML autorizado (infNFeSupl)
			const sup = dadosQrDoXml(r.status === "AUTORIZADA" ? r.xml : undefined);
			const qrcodeUrl = r.qrcodeUrl ?? sup.qrCode ?? null;
			const autorizadoEm = new Date().toISOString();
			// Produção: passou da franquia do mês → gasta 1 nota avulsa
			const creditoId = tenant.ambiente === "PRODUCAO" ? await consumirNota(this.env.DB, tenantId, docId) : null;
			await tdb.batch([
				tdb.prepare(
					`UPDATE fiscal_docs SET status = ?3, chave = ?4, protocolo = ?5, qrcode_url = ?6, xml_r2_key = ?7, provider_ref = ?8,
					        provider_nota_id = ?9, danfe_url = ?10, autorizado_em = ?11, url_consulta = ?12, credito_id = ?13
					  WHERE tenant_id = ?1 AND id = ?2`,
					docId, r.status, r.chave, r.status === "AUTORIZADA" ? (r.protocolo ?? null) : null, qrcodeUrl, xmlKey,
					r.providerRef ?? null, r.notaId ?? null, r.danfeUrl ?? null, autorizadoEm, sup.urlChave, creditoId,
				),
				tdb.prepare("UPDATE sales SET status = ?3 WHERE tenant_id = ?1 AND id = ?2", saleId, r.status),
			]);
			return {
				ok: true as const,
				status: r.status,
				emissor: prov.nome,
				doc: {
					chave: r.chave, numero, serie: tenant.serie_nfce, qrcode_url: qrcodeUrl, danfe_url: r.danfeUrl ?? null,
					protocolo: r.status === "AUTORIZADA" ? (r.protocolo ?? null) : null, autorizado_em: autorizadoEm, url_consulta: sup.urlChave, ambiente: tenant.ambiente,
				},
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

	/**
	 * Cancela uma venda.
	 * - Gerencial: estorno simples (status CANCELADA).
	 * - NFC-e autorizada: pede o cancelamento à SEFAZ via emissor, dentro do prazo (PRAZO_CANCELAMENTO_MIN).
	 *   Se a SEFAZ não responder na hora, a venda fica CANCELANDO e o cron consulta de novo.
	 * - CANCELANDO: só consulta o resultado pendente.
	 */
	async cancelar(tenantId: string, saleId: string, userId: string | null, justificativa: string) {
		const tdb = new TenantDb(this.env.DB, tenantId);
		const sale = await tdb.first<{ status: string }>("SELECT status FROM sales WHERE tenant_id = ?1 AND id = ?2", saleId);
		if (!sale) return { ok: false as const, status: "ERRO", mensagem: "Venda não encontrada" };
		if (sale.status === "CANCELADA") return { ok: true as const, status: "CANCELADA", mensagem: "Venda já estava cancelada" };
		// Com troca/devolução os itens já voltaram ao estoque e o valor já virou vale/dinheiro: cancelar inteira duplicaria.
		if (sale.status !== "CANCELANDO" && (await tdb.first("SELECT 1 FROM devolucoes WHERE tenant_id = ?1 AND sale_id = ?2 LIMIT 1", saleId)))
			return { ok: false as const, status: "ERRO", mensagem: "Esta venda tem troca/devolução registrada: não dá mais para cancelá-la inteira. Devolva os itens que faltam em Troca / devolução, no caixa." };

		if (sale.status === "GERENCIAL_CONCLUIDA") {
			await tdb.batch([
				tdb.prepare(
					"UPDATE sales SET status = 'CANCELADA', cancelado_em = strftime('%Y-%m-%dT%H:%M:%fZ','now'), cancelado_por = ?3 WHERE tenant_id = ?1 AND id = ?2",
					saleId, userId,
				),
				tdb.prepare(
					"INSERT INTO audit_log (tenant_id, id, user_id, acao, alvo, dados_json) VALUES (?1, ?2, ?3, 'CANCELAMENTO_GERENCIAL', ?4, ?5)",
					uuid(), userId, saleId, JSON.stringify({ justificativa }),
				),
			]);
			return { ok: true as const, status: "CANCELADA", mensagem: "Venda gerencial cancelada" };
		}

		if (sale.status !== "AUTORIZADA" && sale.status !== "CANCELANDO") {
			return { ok: false as const, status: "ERRO", mensagem: "Só é possível cancelar NFC-e autorizada ou venda gerencial" };
		}
		const doc = await tdb.first<{ id: string; numero: number; provider_nota_id: string | null; autorizado_em: string | null; cancel_protocolo: string | null; cancel_justificativa: string | null; emissor: string | null }>(
			"SELECT id, numero, provider_nota_id, autorizado_em, cancel_protocolo, cancel_justificativa, emissor FROM fiscal_docs WHERE tenant_id = ?1 AND sale_id = ?2 AND status IN ('AUTORIZADA','CANCELANDO') ORDER BY criado_em DESC LIMIT 1",
			saleId,
		);
		if (!doc) return { ok: false as const, status: "ERRO", mensagem: "NFC-e autorizada não encontrada" };

		const t = await tdb.tenant<TenantFiscal>();
		let prov: FiscalProvider;
		try {
			prov = await this.provider(t!, doc.emissor ?? "DEVNOTA");
		} catch (e) {
			return { ok: false as const, status: "ERRO", mensagem: (e as Error).message };
		}

		let r: CancelResultado;
		try {
			if (sale.status === "CANCELANDO" && doc.cancel_protocolo) {
				r = await prov.consultarCancelamento(doc.cancel_protocolo);
			} else {
				const minutos = doc.autorizado_em ? (Date.now() - Date.parse(doc.autorizado_em)) / 60_000 : 0;
				if (minutos > PRAZO_CANCELAMENTO_MIN) {
					return { ok: false as const, status: "ERRO", mensagem: `Prazo de cancelamento encerrado (${PRAZO_CANCELAMENTO_MIN} minutos após a autorização). Fale com o contador.` };
				}
				if (justificativa.trim().length < 15) return { ok: false as const, status: "ERRO", mensagem: "A justificativa precisa ter pelo menos 15 caracteres (exigência da SEFAZ)" };
				if (!(prov instanceof MockProvider) && !doc.provider_nota_id) {
					return { ok: false as const, status: "ERRO", mensagem: `Esta nota foi emitida pelo emissor simulado e não existe no ambiente criptografado` };
				}
				r = await prov.cancelar(doc.provider_nota_id ?? "", justificativa.trim(), t!.ambiente);
			}
		} catch (e) {
			return { ok: false as const, status: "ERRO", mensagem: `Sem resposta do emissor: ${(e as Error).message}. Tente de novo em instantes.` };
		}

		const just = doc.cancel_justificativa ?? justificativa.trim();
		if (r.status === "RECUSADO") {
			await tdb.batch([
				tdb.prepare("UPDATE fiscal_docs SET status = 'AUTORIZADA', cancel_protocolo = NULL WHERE tenant_id = ?1 AND id = ?2", doc.id),
				tdb.prepare("UPDATE sales SET status = 'AUTORIZADA' WHERE tenant_id = ?1 AND id = ?2", saleId),
			]);
			return { ok: false as const, status: "AUTORIZADA", mensagem: `Cancelamento recusado: ${r.motivo}` };
		}
		if (r.status === "PROCESSANDO") {
			await tdb.batch([
				tdb.prepare("UPDATE fiscal_docs SET status = 'CANCELANDO', cancel_protocolo = ?3, cancel_justificativa = ?4 WHERE tenant_id = ?1 AND id = ?2", doc.id, r.protocolo, just),
				tdb.prepare("UPDATE sales SET status = 'CANCELANDO', cancelado_por = COALESCE(?3, cancelado_por) WHERE tenant_id = ?1 AND id = ?2", saleId, userId),
			]);
			return { ok: false as const, status: "CANCELANDO", mensagem: "Cancelamento enviado à SEFAZ. O resultado aparece em instantes." };
		}
		await tdb.batch([
			tdb.prepare(
				"UPDATE fiscal_docs SET status = 'CANCELADA', cancel_protocolo = ?3, cancel_justificativa = ?4, cancelado_em = strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE tenant_id = ?1 AND id = ?2",
				doc.id, r.protocolo ?? doc.cancel_protocolo, just,
			),
			tdb.prepare(
				"UPDATE sales SET status = 'CANCELADA', cancelado_em = strftime('%Y-%m-%dT%H:%M:%fZ','now'), cancelado_por = COALESCE(?3, cancelado_por) WHERE tenant_id = ?1 AND id = ?2",
				saleId, userId,
			),
			tdb.prepare(
				"INSERT INTO audit_log (tenant_id, id, user_id, acao, alvo, dados_json) VALUES (?1, ?2, ?3, 'CANCELAMENTO_NFCE', ?4, ?5)",
				uuid(), userId, saleId, JSON.stringify({ numero: doc.numero, justificativa: just, protocolo: r.protocolo ?? null }),
			),
		]);
		return { ok: true as const, status: "CANCELADA", mensagem: `NFC-e ${doc.numero} cancelada` };
	}

	/** Próximo número da NFC-e na série e o menor valor aceito (depois da maior nota já gravada). */
	async numeracaoInfo(tenantId: string, serie: number) {
		const tdb = new TenantDb(this.env.DB, tenantId);
		const max = (await tdb.first<{ m: number | null }>("SELECT MAX(numero) AS m FROM fiscal_docs WHERE tenant_id = ?1 AND serie = ?2", serie))?.m ?? 0;
		const row = this.ctx.storage.sql.exec<{ ultimo: number }>("SELECT ultimo FROM numeracao WHERE serie = ?", serie).toArray()[0];
		return { serie, proximo: (row?.ultimo ?? max) + 1, minimo: max + 1 };
	}

	/**
	 * Define o próximo número da NFC-e (ex.: continuar a numeração do sistema anterior).
	 * Nunca abaixo da maior nota já gravada nesta série: o índice único também impede repetir número.
	 */
	async definirProximoNumero(tenantId: string, serie: number, proximo: number) {
		const info = await this.numeracaoInfo(tenantId, serie);
		if (proximo < info.minimo) {
			return { ok: false as const, mensagem: `O próximo número precisa ser ${info.minimo} ou maior: a NFC-e nº ${info.minimo - 1} da série ${serie} já foi emitida por este PDV.` };
		}
		this.ctx.storage.sql.exec("INSERT OR REPLACE INTO numeracao (serie, ultimo) VALUES (?, ?)", serie, proximo - 1);
		return { ok: true as const, anterior: info.proximo, proximo };
	}

	/**
	 * Números da série que sobraram sem nota no ambiente atual (buracos na sequência e notas rejeitadas
	 * que ninguém reenviou), já descontadas as faixas inutilizadas ou em processamento, e o histórico.
	 */
	async inutilizacaoInfo(tenantId: string, serie: number, modelo: 55 | 65 = 65) {
		const tdb = new TenantDb(this.env.DB, tenantId);
		const t = await tdb.tenant<{ ambiente: Ambiente }>("ambiente");
		const ambiente = t!.ambiente;
		const [docs, inut] = await Promise.all([
			modelo === 65
				? tdb.all<{ numero: number; status: string }>(
						"SELECT numero, status FROM fiscal_docs WHERE tenant_id = ?1 AND serie = ?2 AND ambiente = ?3 ORDER BY numero", serie, ambiente,
					)
				: tdb.all<{ numero: number; status: string }>(
						"SELECT numero, status FROM nfe_docs WHERE tenant_id = ?1 AND serie = ?2 AND ambiente = ?3 AND numero IS NOT NULL ORDER BY numero", serie, ambiente,
					),
			tdb.all<{ id: string; serie: number; numero_inicial: number; numero_final: number; justificativa: string; status: string; protocolo_sefaz: string | null; motivo: string | null; criado_em: string; usuario: string | null }>(
				`SELECT i.id, i.serie, i.numero_inicial, i.numero_final, i.justificativa, i.status, i.protocolo_sefaz, i.motivo, i.criado_em, u.nome AS usuario
				   FROM nfce_inutilizacoes i LEFT JOIN users u ON u.tenant_id = i.tenant_id AND u.id = i.user_id
				  WHERE i.tenant_id = ?1 AND i.ambiente = ?2 AND i.modelo = ?3 ORDER BY i.criado_em DESC LIMIT 50`,
				ambiente, modelo,
			),
		]);
		const proximo = modelo === 65 ? (await this.numeracaoInfo(tenantId, serie)).proximo : await this.proximoNfeSemReservar(tdb, ambiente, serie);
		const ultimo = proximo - 1;
		const usados = new Set(docs.filter((d) => d.status !== "REJEITADA" && d.status !== "INUTILIZADA").map((d) => d.numero));
		const rejeitados = new Set(docs.filter((d) => d.status === "REJEITADA").map((d) => d.numero));
		const faixas = inut.filter((i) => i.serie === serie && i.status !== "RECUSADA");
		const coberto = (n: number) => usados.has(n) || faixas.some((f) => n >= f.numero_inicial && n <= f.numero_final);
		// A conferência começa na 1ª nota deste PDV no ambiente: antes disso a numeração era do sistema anterior.
		const inicio = docs[0]?.numero ?? proximo;
		const sobras: { inicial: number; final: number; rejeitada: boolean }[] = [];
		for (let n = inicio; n <= ultimo && sobras.length < 200; n++) {
			if (coberto(n)) continue;
			const rej = rejeitados.has(n);
			const ult = sobras[sobras.length - 1];
			if (ult && ult.final === n - 1 && ult.rejeitada === rej) ult.final = n;
			else sobras.push({ inicial: n, final: n, rejeitada: rej });
		}
		return { serie, ambiente, proximo, sobras, historico: inut };
	}

	/**
	 * Inutiliza uma faixa de números da série. Não pode ter nota autorizada, cancelada ou em processamento.
	 * Notas rejeitadas da faixa ficam INUTILIZADA: se a venda for reenviada, recebe um número novo.
	 * Faixa à frente da numeração atual: o próximo número pula para depois dela.
	 */
	async inutilizar(tenantId: string, userId: string, p: { serie: number; numeroInicial: number; numeroFinal: number; justificativa: string }, modelo: 55 | 65 = 65) {
		const tdb = new TenantDb(this.env.DB, tenantId);
		const t = await tdb.tenant<TenantFiscal>();
		if (!t) return { ok: false as const, mensagem: "Loja não encontrada" };
		if (p.numeroFinal < p.numeroInicial) return { ok: false as const, mensagem: "O número final precisa ser igual ou maior que o inicial" };
		if (p.numeroFinal - p.numeroInicial + 1 > 1000) return { ok: false as const, mensagem: "Inutilize no máximo 1000 números por vez" };

		const nome = modelo === 65 ? "NFC-e" : "NF-e";
		const ocupado = await tdb.first<{ numero: number; status: string }>(
			`SELECT numero, status FROM ${modelo === 65 ? "fiscal_docs" : "nfe_docs"} WHERE tenant_id = ?1 AND serie = ?2 AND ambiente = ?3 AND numero BETWEEN ?4 AND ?5
			    AND status NOT IN ('REJEITADA','INUTILIZADA','RASCUNHO','DESCARTADA') ORDER BY numero LIMIT 1`,
			p.serie, t.ambiente, p.numeroInicial, p.numeroFinal,
		);
		if (ocupado) {
			const st = ocupado.status === "PROCESSANDO" ? "está em processamento" : "já tem nota emitida";
			return { ok: false as const, mensagem: `A ${nome} nº ${ocupado.numero} ${st}. Inutilize só os números sem nota.` };
		}
		const sobrepoe = await tdb.first<{ numero_inicial: number; numero_final: number }>(
			`SELECT numero_inicial, numero_final FROM nfce_inutilizacoes WHERE tenant_id = ?1 AND serie = ?2 AND ambiente = ?3 AND status <> 'RECUSADA'
			    AND numero_inicial <= ?5 AND numero_final >= ?4 AND modelo = ?6 LIMIT 1`,
			p.serie, t.ambiente, p.numeroInicial, p.numeroFinal, modelo,
		);
		if (sobrepoe) return { ok: false as const, mensagem: `A faixa ${sobrepoe.numero_inicial} a ${sobrepoe.numero_final} já foi inutilizada (ou está em processamento).` };

		let r: InutilizacaoResultado;
		let emissorInut: string;
		try {
			const prov = modelo === 65 ? await this.provider(t) : await this.providerNfe(tenantId, t, t.emissor);
			emissorInut = prov instanceof AcbrProvider ? "ACBR" : codigoEmissor(prov);
			r = await prov.inutilizar({ ambiente: t.ambiente, ...p });
		} catch (e) {
			return { ok: false as const, mensagem: (e as Error).message };
		}
		if (r.status === "RECUSADA") return { ok: false as const, mensagem: r.motivo };

		const id = uuid();
		await tdb.batch([
			tdb.prepare(
				`INSERT INTO nfce_inutilizacoes (tenant_id, id, ambiente, serie, numero_inicial, numero_final, justificativa, status, protocolo, protocolo_sefaz, user_id, concluido_em, emissor, modelo)
				 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14)`,
				id, t.ambiente, p.serie, p.numeroInicial, p.numeroFinal, p.justificativa, r.status,
				r.status === "PROCESSANDO" ? r.protocolo : null, r.status === "INUTILIZADA" ? (r.protocoloSefaz ?? null) : null, userId,
				r.status === "INUTILIZADA" ? new Date().toISOString() : null, emissorInut, modelo,
			),
			modelo === 65
				? tdb.prepare(
						"UPDATE fiscal_docs SET status = 'INUTILIZADA' WHERE tenant_id = ?1 AND serie = ?2 AND ambiente = ?3 AND numero BETWEEN ?4 AND ?5 AND status = 'REJEITADA'",
						p.serie, t.ambiente, p.numeroInicial, p.numeroFinal,
					)
				: // NF-e rejeitada da faixa perde o número: se for reenviada, recebe um novo
					tdb.prepare(
						"UPDATE nfe_docs SET numero = NULL WHERE tenant_id = ?1 AND serie = ?2 AND ambiente = ?3 AND numero BETWEEN ?4 AND ?5 AND status IN ('REJEITADA','RASCUNHO')",
						p.serie, t.ambiente, p.numeroInicial, p.numeroFinal,
					),
			tdb.prepare(
				`INSERT INTO audit_log (tenant_id, id, user_id, acao, alvo, dados_json) VALUES (?1, ?2, ?3, '${modelo === 65 ? "NFCE" : "NFE"}_INUTILIZADA', ?4, ?5)`,
				uuid(), userId, id, JSON.stringify({ ...p, ambiente: t.ambiente, status: r.status }),
			),
		]);
		// Faixa que alcança a numeração atual: o próximo número vem depois dela.
		if (modelo === 65 && p.serie === t.serie_nfce) {
			const { proximo } = await this.numeracaoInfo(tenantId, p.serie);
			if (p.numeroFinal >= proximo) this.ctx.storage.sql.exec("INSERT OR REPLACE INTO numeracao (serie, ultimo) VALUES (?, ?)", p.serie, p.numeroFinal);
		}
		if (modelo === 55 && p.numeroFinal >= (await this.proximoNfeSemReservar(tdb, t.ambiente, p.serie))) {
			this.ctx.storage.sql.exec("INSERT OR REPLACE INTO numeracao_nfe (chave, ultimo) VALUES (?, ?)", `${t.ambiente}:${p.serie}`, p.numeroFinal);
		}
		const faixa = p.numeroInicial === p.numeroFinal ? `nº ${p.numeroInicial}` : `nº ${p.numeroInicial} a ${p.numeroFinal}`;
		return r.status === "INUTILIZADA"
			? { ok: true as const, status: r.status, mensagem: `Numeração ${faixa} da série ${p.serie} inutilizada na SEFAZ.` }
			: { ok: true as const, status: r.status, mensagem: `Pedido de inutilização ${faixa} enviado. A SEFAZ ainda está processando; o resultado aparece aqui em instantes.` };
	}

	/** Consulta as inutilizações que ficaram aguardando a SEFAZ (tela e cron). Recusada libera os números de novo. */
	async consultarInutilizacoes(tenantId: string) {
		const tdb = new TenantDb(this.env.DB, tenantId);
		const pend = await tdb.all<{ id: string; protocolo: string | null; serie: number; ambiente: string; numero_inicial: number; numero_final: number; emissor: string | null; modelo: number }>(
			"SELECT id, protocolo, serie, ambiente, numero_inicial, numero_final, emissor, modelo FROM nfce_inutilizacoes WHERE tenant_id = ?1 AND status = 'PROCESSANDO' LIMIT 10",
		);
		if (!pend.length) return { pendentes: 0 };
		const t = await tdb.tenant<TenantFiscal>();
		const provs = new Map<string, FiscalProvider | AcbrProvider | MockProvider | null>();
		let restam = 0;
		for (const i of pend) {
			const qual = `${i.modelo}:${i.emissor ?? "DEVNOTA"}`;
			if (!provs.has(qual)) {
				const ambT = { ...t!, ambiente: i.ambiente as Ambiente };
				provs.set(qual, await (i.modelo === 55 ? this.providerNfe(tenantId, ambT, i.emissor) : this.provider(ambT, i.emissor ?? "DEVNOTA")).catch(() => null));
			}
			const prov = provs.get(qual);
			const r = i.protocolo && prov ? await prov.consultarInutilizacao(i.protocolo).catch(() => null) : null;
			if (!r || r.status === "PROCESSANDO") {
				restam++;
				continue;
			}
			if (r.status === "INUTILIZADA") {
				await tdb.run(
					"UPDATE nfce_inutilizacoes SET status = 'INUTILIZADA', protocolo_sefaz = ?3, concluido_em = strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE tenant_id = ?1 AND id = ?2",
					i.id, r.protocoloSefaz ?? null,
				);
			} else {
				if (i.modelo === 55) {
					await tdb.run(
						"UPDATE nfce_inutilizacoes SET status = 'RECUSADA', motivo = ?3, concluido_em = strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE tenant_id = ?1 AND id = ?2",
						i.id, r.motivo,
					);
					continue;
				}
				await tdb.batch([
					tdb.prepare(
						"UPDATE nfce_inutilizacoes SET status = 'RECUSADA', motivo = ?3, concluido_em = strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE tenant_id = ?1 AND id = ?2",
						i.id, r.motivo,
					),
					// as notas rejeitadas da faixa voltam a poder ser reenviadas com o mesmo número
					tdb.prepare(
						"UPDATE fiscal_docs SET status = 'REJEITADA' WHERE tenant_id = ?1 AND serie = ?2 AND ambiente = ?3 AND numero BETWEEN ?4 AND ?5 AND status = 'INUTILIZADA'",
						i.serie, i.ambiente, i.numero_inicial, i.numero_final,
					),
				]);
			}
		}
		return { pendentes: restam };
	}

	// =====================================================================================
	// NF-e modelo 55 (adicional de notas)
	// =====================================================================================

	/** Numeração da NF-e: separada da NFC-e e de cada ambiente (chave "AMBIENTE:serie"). */
	private async proximoNumeroNfe(tdb: TenantDb, ambiente: string, serie: number): Promise<number> {
		const chave = `${ambiente}:${serie}`;
		const row = this.ctx.storage.sql.exec<{ ultimo: number }>("SELECT ultimo FROM numeracao_nfe WHERE chave = ?", chave).toArray()[0];
		let ultimo = row?.ultimo;
		if (ultimo === undefined) {
			const max = await tdb.first<{ m: number | null }>("SELECT MAX(numero) AS m FROM nfe_docs WHERE tenant_id = ?1 AND ambiente = ?2 AND serie = ?3", ambiente, serie);
			ultimo = max?.m ?? 0;
		}
		this.ctx.storage.sql.exec("INSERT OR REPLACE INTO numeracao_nfe (chave, ultimo) VALUES (?, ?)", chave, ultimo + 1);
		return ultimo + 1;
	}

	/** Próximo número da NF-e sem reservar (conferência e inutilização). */
	private async proximoNfeSemReservar(tdb: TenantDb, ambiente: string, serie: number): Promise<number> {
		let ultimo = this.ultimoNfe(ambiente, serie);
		if (ultimo === null) {
			const max = await tdb.first<{ m: number | null }>("SELECT MAX(numero) AS m FROM nfe_docs WHERE tenant_id = ?1 AND ambiente = ?2 AND serie = ?3", ambiente, serie);
			ultimo = max?.m ?? 0;
		}
		return ultimo + 1;
	}

	private ultimoNfe(ambiente: string, serie: number): number | null {
		return this.ctx.storage.sql.exec<{ ultimo: number }>("SELECT ultimo FROM numeracao_nfe WHERE chave = ?", `${ambiente}:${serie}`).toArray()[0]?.ultimo ?? null;
	}

	/** Próximo número da NF-e na série atual da loja (tela Configurações da NF-e). */
	async numeracaoNfe(tenantId: string) {
		const tdb = new TenantDb(this.env.DB, tenantId);
		const t = await tdb.tenant<{ ambiente: string; serie_nfe: number }>("ambiente, serie_nfe");
		if (!t) return null;
		let ultimo = this.ultimoNfe(t.ambiente, t.serie_nfe);
		if (ultimo === null) {
			const max = await tdb.first<{ m: number | null }>("SELECT MAX(numero) AS m FROM nfe_docs WHERE tenant_id = ?1 AND ambiente = ?2 AND serie = ?3", t.ambiente, t.serie_nfe);
			ultimo = max?.m ?? 0;
		}
		return { ambiente: t.ambiente, serie: t.serie_nfe, proximo: ultimo + 1 };
	}

	/** Loja que já emitia NF-e em outro sistema: continua a numeração de onde parou. Nunca volta para um número já usado aqui. */
	async definirProximoNumeroNfe(tenantId: string, proximo: number) {
		const tdb = new TenantDb(this.env.DB, tenantId);
		const t = await tdb.tenant<{ ambiente: string; serie_nfe: number }>("ambiente, serie_nfe");
		if (!t) return { ok: false as const, mensagem: "Loja não encontrada" };
		const max = await tdb.first<{ m: number | null }>("SELECT MAX(numero) AS m FROM nfe_docs WHERE tenant_id = ?1 AND ambiente = ?2 AND serie = ?3", t.ambiente, t.serie_nfe);
		if (proximo <= (max?.m ?? 0)) return { ok: false as const, mensagem: `A NF-e nº ${max?.m} já foi emitida nesta série: o próximo número precisa ser maior` };
		this.ctx.storage.sql.exec("INSERT OR REPLACE INTO numeracao_nfe (chave, ultimo) VALUES (?, ?)", `${t.ambiente}:${t.serie_nfe}`, proximo - 1);
		return { ok: true as const, proximo };
	}

	/**
	 * Emissor da NF-e. Modo treino (ou emissor SIMULADO): simulado. Fora dele, só pela ACBr, com um token de escopo "nfe";
	 * na 1ª NF-e de cada ambiente liga a NF-e da empresa na ACBr (regime tributário).
	 */
	private async providerNfe(tenantId: string, t: TenantFiscal, emissor: string | null): Promise<AcbrProvider | MockProvider> {
		if (emissor === "SIMULADO" || t.ambiente === "SANDBOX" || (this.env.FISCAL_PROVIDER as string) === "mock") return new MockProvider();
		if (emissor !== "ACBR") throw new Error("A NF-e é emitida pelo ambiente criptografado (ACBr) e esta loja usa outro emissor. Fale com o suporte para mudar o emissor da loja.");
		const amb = ambienteAcbr(t.ambiente);
		if (!amb) return new MockProvider();
		const cred = credenciaisAcbr(this.env, amb);
		if (!cred) throw new Error(`Ambiente criptografado sem credencial de ${amb === "prod" ? "produção" : "homologação"} na plataforma. Avise o suporte`);
		const api = new ClienteAcbr(cred, cacheD1(this.env.DB), ACBR_ESCOPO_NFE);
		const crt = CRT[t.regime as Regime] ?? 1;
		const marca = `${amb}:${crt}`;
		const feitos = (t.acbr_nfe_cfg ?? "").split(",").filter(Boolean);
		if (!feitos.includes(marca)) {
			await acbrAdmin.configurarNfe(api, t.cnpj, crt);
			const novo = [...feitos.filter((f) => !f.startsWith(`${amb}:`)), marca].join(",");
			await this.env.DB.prepare("UPDATE tenants SET acbr_nfe_cfg = ?2 WHERE id = ?1").bind(tenantId, novo).run();
		}
		return new AcbrProvider(api, t.cnpj, undefined, "nfe");
	}

	/** Produtos dos itens com o perfil fiscal (o do produto ou o padrão da loja). */
	private async produtosNfe(tdb: TenantDb, ids: string[]) {
		const unicos = [...new Set(ids)];
		const mapa = new Map<string, ProdutoNfe>();
		for (let k = 0; k < unicos.length; k += 90) {
			const lote = unicos.slice(k, k + 90);
			const marcas = lote.map((_, j) => `?${j + 2}`).join(",");
			const rows = await tdb.all<ProdutoNfe>(
				`SELECT p.id, p.codigo, p.descricao, p.ean, p.ncm, p.cest, p.unidade, f.cfop, f.csosn_cst, f.pis_cofins_cst, f.origem, f.icms_pct,
				        f.ibscbs_cst, f.ibscbs_cclasstrib, f.ibscbs_reducao_pct
				   FROM products p
				   LEFT JOIN fiscal_profiles f ON f.tenant_id = p.tenant_id AND f.id = COALESCE(p.fiscal_profile_id,
				        (SELECT id FROM fiscal_profiles WHERE tenant_id = p.tenant_id AND padrao = 1 LIMIT 1))
				  WHERE p.tenant_id = ?1 AND p.id IN (${marcas})`,
				...lote,
			);
			for (const r of rows) mapa.set(r.id, r);
		}
		return mapa;
	}

	/**
	 * Emite (ou reconsulta) uma NF-e da tela Notas.
	 * - RASCUNHO/REJEITADA: valida, confere a cota do plano (produção), reserva o número e envia.
	 *   Rejeitada reaproveita o número (nota rejeitada não usa a numeração).
	 * - PROCESSANDO: só consulta no emissor que recebeu.
	 * - Autorizada: guarda XML e DANFE no R2, gasta nota avulsa se passou da franquia, baixa o estoque e lança as parcelas.
	 */
	async emitirNfe(tenantId: string, id: string) {
		const tdb = new TenantDb(this.env.DB, tenantId);
		const doc = await tdb.first<NfeDocRow>("SELECT * FROM nfe_docs WHERE tenant_id = ?1 AND id = ?2", id);
		if (!doc) return { ok: false as const, mensagem: "NF-e não encontrada" };
		if (doc.status === "AUTORIZADA") return { ok: true as const, status: "AUTORIZADA" };
		if (!["RASCUNHO", "REJEITADA", "PROCESSANDO"].includes(doc.status)) return { ok: false as const, status: doc.status, mensagem: "Esta NF-e não pode mais ser emitida" };
		const tenant = await tdb.tenant<TenantFiscal>();
		if (!tenant) return { ok: false as const, mensagem: "Loja não encontrada" };

		const consultando = doc.status === "PROCESSANDO" && doc.numero != null;
		// Mudou o ambiente ou a série desde a última tentativa: o número reservado não vale mais
		let numeroAnterior = doc.numero;
		if (!consultando && (doc.ambiente !== tenant.ambiente || doc.serie !== tenant.serie_nfe)) numeroAnterior = null;
		const ambiente = consultando ? doc.ambiente : tenant.ambiente;
		const serie = consultando ? doc.serie : tenant.serie_nfe;

		const dados = nfeDadosSchema.parse(JSON.parse(doc.dados_json));
		const base = {
			ambiente: ambiente as Ambiente, serie, numero: numeroAnterior ?? 0, referencia: id,
			emitente: {
				cnpj: tenant.cnpj, ie: tenant.ie, razaoSocial: tenant.razao_social, uf: tenant.uf, regime: tenant.regime, crt: CRT[tenant.regime as Regime] ?? 1,
				endereco: tenant.endereco_json ? JSON.parse(tenant.endereco_json) : null, codigoMunicipio: tenant.codigo_ibge,
				pisPct: tenant.pis_pct, cofinsPct: tenant.cofins_pct,
			},
		};
		let payload: NfePayload | null = null;
		if (!consultando) {
			// Valida tudo antes de gastar numeração e cota
			const falhar = async (mensagem: string) => {
				await tdb.run("UPDATE nfe_docs SET status = 'REJEITADA', motivo_rejeicao = ?3, atualizado_em = ?4 WHERE tenant_id = ?1 AND id = ?2", id, `PDV: ${mensagem}`, new Date().toISOString());
				return { ok: false as const, status: "REJEITADA", mensagem };
			};
			if (!dados.itens.length) return { ok: false as const, status: doc.status, mensagem: "Inclua pelo menos um item" };
			const produtos = await this.produtosNfe(tdb, dados.itens.map((i) => i.productId));
			const dia = hojeBrasilia();
			const grupos: (GrupoIbsCbs | null)[] = [];
			for (const [k, i] of dados.itens.entries()) {
				const p = produtos.get(i.productId);
				if (!p) continue; // itensNfe devolve o erro
				const g = grupoIbsCbs(tenant, p, dia);
				if ("erro" in g) return falhar(`Item ${k + 1} (${p.descricao}): ${g.erro}`);
				grupos[k] = g.grupo;
			}
			const itens = itensNfe(dados, produtos, grupos);
			if ("erro" in itens) return falhar(itens.erro);
			payload = payloadNfe(dados, base, itens);
			// Modo treino: a loja pode ainda não ter IE/código IBGE (o cadastro fiscal vem antes da homologação)
			const emitente = ambiente === "SANDBOX" ? { ...payload.emitente, ie: payload.emitente.ie || "000000000000", codigoMunicipio: payload.emitente.codigoMunicipio || "3550308" } : payload.emitente;
			const teste = montarNfeAcbr({ ...payload, emitente, numero: payload.numero || 1 }, ambiente === "PRODUCAO" ? "prod" : "hom");
			if ("erro" in teste) return falhar(teste.erro!);

			if (ambiente === "PRODUCAO") {
				await carregarPlanos(this.env.DB);
				const cota = await cotaNfce(this.env.DB, tenantId, id);
				if (cota.disponivel <= 0) return { ok: false as const, status: "SEM_NOTAS", mensagem: cota.emTeste ? MSG_TESTE_PRODUCAO : MSG_SEM_NOTAS_NFE };
			}
		}

		let prov: AcbrProvider | MockProvider;
		try {
			prov = await this.providerNfe(tenantId, tenant, consultando ? doc.emissor : tenant.emissor);
		} catch (e) {
			return { ok: false as const, status: doc.status, mensagem: (e as Error).message };
		}
		const emissorDoc = prov instanceof AcbrProvider ? "ACBR" : "SIMULADO";
		const numero = consultando ? doc.numero! : (numeroAnterior ?? (await this.proximoNumeroNfe(tdb, ambiente, serie)));
		const agoraIso = () => new Date().toISOString();

		if (!consultando) {
			await tdb.run(
				`UPDATE nfe_docs SET status = 'PROCESSANDO', numero = ?3, serie = ?4, ambiente = ?5, emissor = ?6, motivo_rejeicao = NULL, provider_ref = NULL,
				        total_cent = ?7, atualizado_em = ?8 WHERE tenant_id = ?1 AND id = ?2`,
				id, numero, serie, ambiente, emissorDoc, totalNfeCent(dados), agoraIso(),
			);
		}

		let r: EmissaoResultado;
		try {
			r = consultando
				? await prov.consultar({ protocolo: doc.provider_ref, referencia: id, ambiente: ambiente as Ambiente })
				: await prov.emitirNfe({ ...payload!, numero });
		} catch (e) {
			return { ok: false as const, status: "PROCESSANDO", mensagem: `Sem resposta do emissor: ${(e as Error).message}. A nota será consultada de novo em instantes.` };
		}

		if (r.status === "AUTORIZADA") {
			const mes = agoraIso().slice(0, 7);
			let xmlKey: string | null = null;
			let pdfKey: string | null = null;
			if (r.xml && r.chave) {
				xmlKey = `${tenantId}/nfe/${mes}/${r.chave}.xml`;
				await this.env.FILES.put(xmlKey, r.xml, { httpMetadata: { contentType: "application/xml" } });
			}
			if (prov instanceof AcbrProvider && r.notaId && r.chave) {
				const pdf = await prov.obterPdf(r.notaId).catch(() => null);
				if (pdf) {
					pdfKey = `${tenantId}/nfe/${mes}/${r.chave}.pdf`;
					await this.env.FILES.put(pdfKey, pdf, { httpMetadata: { contentType: "application/pdf" } });
				}
			}
			const creditoId = ambiente === "PRODUCAO" ? await consumirNota(this.env.DB, tenantId, id) : null;
			const autorizadoEm = agoraIso();
			await tdb.run(
				`UPDATE nfe_docs SET status = 'AUTORIZADA', chave = ?3, protocolo = ?4, provider_ref = ?5, xml_r2_key = ?6, pdf_r2_key = ?7,
				        autorizado_em = ?8, credito_id = ?9, atualizado_em = ?8 WHERE tenant_id = ?1 AND id = ?2`,
				id, r.chave, r.protocolo ?? null, r.notaId ?? r.providerRef ?? null, xmlKey, pdfKey, autorizadoEm, creditoId,
			);
			await this.efeitosNfeAutorizada(tdb, id, numero, dados, doc.customer_id);
			return { ok: true as const, status: "AUTORIZADA", chave: r.chave, numero, serie };
		}
		if (r.status === "REJEITADA") {
			const mensagem = r.correcao ? `${r.motivo}\nComo corrigir: ${r.correcao}` : traduzirRejeicao(r.codigo, r.motivo);
			await tdb.run("UPDATE nfe_docs SET status = 'REJEITADA', motivo_rejeicao = ?3, atualizado_em = ?4 WHERE tenant_id = ?1 AND id = ?2", id, `${r.codigo}: ${r.motivo}`, agoraIso());
			return { ok: false as const, status: "REJEITADA", mensagem };
		}
		await tdb.run("UPDATE nfe_docs SET provider_ref = COALESCE(?3, provider_ref) WHERE tenant_id = ?1 AND id = ?2", id, r.status === "PROCESSANDO" ? (r.providerRef ?? null) : null);
		return { ok: false as const, status: "PROCESSANDO", mensagem: "NF-e em processamento na SEFAZ. O resultado aparece em instantes." };
	}

	/** Depois da autorização (uma vez só): estoque e contas a receber. */
	private async efeitosNfeAutorizada(tdb: TenantDb, id: string, numero: number, d: NfeDados, customerId: string | null) {
		if (d.baixarEstoque) {
			const marcou = await tdb.run("UPDATE nfe_docs SET estoque_baixado = 1 WHERE tenant_id = ?1 AND id = ?2 AND estoque_baixado = 0", id);
			if (marcou.meta.changes > 0) {
				await tdb.batch(
					d.itens.flatMap((i) => {
						const q = Math.round(i.quantidade * 1000);
						return [
							tdb.prepare(
								`INSERT INTO stock_moves (tenant_id, id, product_id, tipo, qtd_milesimos, ref, motivo)
								 SELECT tenant_id, ?3, id, 'VENDA', ?4, ?5, ?6 FROM products WHERE tenant_id = ?1 AND id = ?2 AND estoque_milesimos IS NOT NULL`,
								i.productId, uuid(), -q, id, `NF-e ${numero}`,
							),
							tdb.prepare("UPDATE products SET estoque_milesimos = estoque_milesimos - ?3 WHERE tenant_id = ?1 AND id = ?2 AND estoque_milesimos IS NOT NULL", i.productId, q),
						];
					}),
				);
			}
		}
		if (d.pagamento.tipo === "PRAZO" && d.lancarFinanceiro && d.pagamento.parcelas.length) {
			if (!(await modulosDaLoja(this.env.DB, tdb.tenantId)).includes("FINANCEIRO")) return;
			const dest = d.destinatario;
			const n = d.pagamento.parcelas.length;
			const grupo = uuid();
			await tdb.batch(
				d.pagamento.parcelas.map((p, k) =>
					tdb.prepare(
						`INSERT OR IGNORE INTO fin_titulos (tenant_id, id, tipo, descricao, pessoa_nome, pessoa_doc, pessoa_email, pessoa_telefone, customer_id,
						   valor_cent, vencimento, parcela, parcelas, grupo_id, origem, origem_ref)
						 VALUES (?1, ?2, 'RECEBER', ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, 'NFE_VENDA', ?14)`,
						uuid(), `NF-e ${numero}`, dest.nome || null, dest.documento.replace(/\D/g, "") || null, dest.email || null,
						(dest.telefone ?? "").replace(/\D/g, "") || null, customerId, p.valorCent, p.vencimento, k + 1, n, grupo, id,
					),
				),
			);
		}
	}

	/**
	 * Cancela uma NF-e autorizada (até 24 h depois da autorização). CANCELANDO: só consulta.
	 * Cancelada: devolve o estoque e cancela as parcelas em aberto.
	 */
	async cancelarNfe(tenantId: string, id: string, justificativa: string) {
		const tdb = new TenantDb(this.env.DB, tenantId);
		const doc = await tdb.first<NfeDocRow>("SELECT * FROM nfe_docs WHERE tenant_id = ?1 AND id = ?2", id);
		if (!doc) return { ok: false as const, mensagem: "NF-e não encontrada" };
		if (doc.status === "CANCELADA") return { ok: true as const, status: "CANCELADA" };
		if (doc.status !== "AUTORIZADA" && doc.status !== "CANCELANDO") return { ok: false as const, mensagem: "Só uma NF-e autorizada pode ser cancelada" };
		const consultando = doc.status === "CANCELANDO";
		if (!consultando) {
			if (!podeCancelarNfe(doc.autorizado_em)) return { ok: false as const, mensagem: `Passou o prazo de ${PRAZO_CANCELAMENTO_NFE_H} horas para cancelar esta NF-e. Para corrigir dados, use a carta de correção; para desfazer a venda, emita uma NF-e de devolução (fale com o contador).` };
			if (justificativa.trim().length < 15) return { ok: false as const, mensagem: "A justificativa precisa ter pelo menos 15 letras" };
		}
		const tenant = await tdb.tenant<TenantFiscal>();
		if (!tenant) return { ok: false as const, mensagem: "Loja não encontrada" };
		let prov: AcbrProvider | MockProvider;
		try {
			prov = await this.providerNfe(tenantId, { ...tenant, ambiente: doc.ambiente as Ambiente }, doc.emissor);
		} catch (e) {
			return { ok: false as const, mensagem: (e as Error).message };
		}
		const ref = doc.provider_ref ?? doc.chave ?? "";
		if (!consultando) {
			await tdb.run("UPDATE nfe_docs SET status = 'CANCELANDO', cancel_justificativa = ?3, atualizado_em = ?4 WHERE tenant_id = ?1 AND id = ?2", id, justificativa.trim(), new Date().toISOString());
		}
		let r: CancelResultado;
		try {
			r = consultando ? await prov.consultarCancelamento(ref) : await prov.cancelar(ref, justificativa.trim());
		} catch (e) {
			return { ok: false as const, status: "CANCELANDO", mensagem: `Sem resposta do emissor: ${(e as Error).message}. O cancelamento será consultado de novo.` };
		}
		if (r.status === "CANCELADA") {
			const agora = new Date().toISOString();
			await tdb.run("UPDATE nfe_docs SET status = 'CANCELADA', cancelado_em = ?3, atualizado_em = ?3 WHERE tenant_id = ?1 AND id = ?2", id, agora);
			await this.efeitosNfeCancelada(tdb, doc);
			return { ok: true as const, status: "CANCELADA" };
		}
		if (r.status === "RECUSADO") {
			await tdb.run("UPDATE nfe_docs SET status = 'AUTORIZADA', atualizado_em = ?3 WHERE tenant_id = ?1 AND id = ?2", id, new Date().toISOString());
			return { ok: false as const, status: "AUTORIZADA", mensagem: r.motivo };
		}
		return { ok: false as const, status: "CANCELANDO", mensagem: "Cancelamento em processamento na SEFAZ. O resultado aparece em instantes." };
	}

	private async efeitosNfeCancelada(tdb: TenantDb, doc: NfeDocRow) {
		const devolveu = await tdb.run("UPDATE nfe_docs SET estoque_baixado = 2 WHERE tenant_id = ?1 AND id = ?2 AND estoque_baixado = 1", doc.id);
		if (devolveu.meta.changes > 0) {
			const d = nfeDadosSchema.parse(JSON.parse(doc.dados_json));
			await tdb.batch(
				d.itens.flatMap((i) => {
					const q = Math.round(i.quantidade * 1000);
					return [
						tdb.prepare(
							`INSERT INTO stock_moves (tenant_id, id, product_id, tipo, qtd_milesimos, ref, motivo)
							 SELECT tenant_id, ?3, id, 'CANCELAMENTO', ?4, ?5, ?6 FROM products WHERE tenant_id = ?1 AND id = ?2 AND estoque_milesimos IS NOT NULL`,
							i.productId, uuid(), q, doc.id, `NF-e ${doc.numero} cancelada`,
						),
						tdb.prepare("UPDATE products SET estoque_milesimos = estoque_milesimos + ?3 WHERE tenant_id = ?1 AND id = ?2 AND estoque_milesimos IS NOT NULL", i.productId, q),
					];
				}),
			);
		}
		const abertos = await tdb.all<{ id: string }>("SELECT id FROM fin_titulos WHERE tenant_id = ?1 AND origem = 'NFE_VENDA' AND origem_ref = ?2 AND status = 'ABERTO'", doc.id);
		for (const t of abertos) {
			await cancelarCobrancas(this.env, tdb, t.id).catch((e) => console.error("nfe cancelar cobrança", t.id, e));
			await tdb.run("UPDATE fin_titulos SET status = 'CANCELADO', atualizado_em = strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE tenant_id = ?1 AND id = ?2", t.id);
		}
	}

	/** Carta de correção (CC-e): corrige dados que não mudam valores, imposto, destinatário ou data. */
	async cartaCorrecaoNfe(tenantId: string, id: string, correcao: string) {
		const tdb = new TenantDb(this.env.DB, tenantId);
		const doc = await tdb.first<NfeDocRow>("SELECT * FROM nfe_docs WHERE tenant_id = ?1 AND id = ?2", id);
		if (!doc || doc.status !== "AUTORIZADA") return { ok: false as const, mensagem: "Só dá para corrigir uma NF-e autorizada" };
		const texto = correcao.trim().replace(/\s+/g, " ");
		if (texto.length < 15 || texto.length > 1000) return { ok: false as const, mensagem: "A correção precisa ter de 15 a 1000 letras" };
		if (doc.cce_seq >= 20) return { ok: false as const, mensagem: "Esta NF-e já tem 20 cartas de correção (o máximo)" };
		const tenant = await tdb.tenant<TenantFiscal>();
		if (!tenant) return { ok: false as const, mensagem: "Loja não encontrada" };
		let r;
		try {
			const prov = await this.providerNfe(tenantId, { ...tenant, ambiente: doc.ambiente as Ambiente }, doc.emissor);
			r = await prov.cartaCorrecao(doc.provider_ref ?? doc.chave ?? "", texto);
		} catch (e) {
			return { ok: false as const, mensagem: (e as Error).message };
		}
		if (r.status === "RECUSADA") return { ok: false as const, mensagem: r.motivo };
		// Cada carta substitui a anterior: o texto guardado é o da última
		await tdb.run("UPDATE nfe_docs SET cce_seq = cce_seq + 1, cce_texto = ?3, atualizado_em = ?4 WHERE tenant_id = ?1 AND id = ?2", id, texto, new Date().toISOString());
		return { ok: true as const, status: r.status === "REGISTRADA" ? "REGISTRADA" : "PROCESSANDO" };
	}

	/** Descarta um rascunho ou uma NF-e rejeitada. Se era o último número reservado, ele volta a ficar livre. */
	async descartarNfe(tenantId: string, id: string) {
		const tdb = new TenantDb(this.env.DB, tenantId);
		const doc = await tdb.first<NfeDocRow>("SELECT * FROM nfe_docs WHERE tenant_id = ?1 AND id = ?2", id);
		if (!doc) return { ok: false as const, mensagem: "NF-e não encontrada" };
		if (doc.status !== "RASCUNHO" && doc.status !== "REJEITADA") return { ok: false as const, mensagem: "Só rascunhos e notas rejeitadas podem ser descartados" };
		let lacuna: number | null = null;
		if (doc.numero != null) {
			if (this.ultimoNfe(doc.ambiente, doc.serie) === doc.numero) {
				this.ctx.storage.sql.exec("UPDATE numeracao_nfe SET ultimo = ultimo - 1 WHERE chave = ?", `${doc.ambiente}:${doc.serie}`);
			} else lacuna = doc.numero;
		}
		await tdb.run("UPDATE nfe_docs SET status = 'DESCARTADA', numero = NULL, atualizado_em = ?3 WHERE tenant_id = ?1 AND id = ?2", id, new Date().toISOString());
		return { ok: true as const, lacuna };
	}

	/** DANFE em PDF: do R2, ou baixado agora da ACBr (e guardado). null = não há (modo treino: a tela imprime o espelho). */
	async pdfNfe(tenantId: string, id: string): Promise<string | null> {
		const tdb = new TenantDb(this.env.DB, tenantId);
		const doc = await tdb.first<NfeDocRow>("SELECT * FROM nfe_docs WHERE tenant_id = ?1 AND id = ?2", id);
		if (!doc || !doc.chave || !["AUTORIZADA", "CANCELANDO", "CANCELADA"].includes(doc.status)) return null;
		if (doc.pdf_r2_key) return doc.pdf_r2_key;
		if (doc.emissor !== "ACBR" || !doc.provider_ref) return null;
		const tenant = await tdb.tenant<TenantFiscal>();
		if (!tenant) return null;
		const prov = await this.providerNfe(tenantId, { ...tenant, ambiente: doc.ambiente as Ambiente }, doc.emissor);
		if (!(prov instanceof AcbrProvider)) return null;
		const pdf = await prov.obterPdf(doc.provider_ref).catch(() => null);
		if (!pdf) return null;
		const key = `${tenantId}/nfe/${(doc.autorizado_em ?? doc.criado_em).slice(0, 7)}/${doc.chave}.pdf`;
		await this.env.FILES.put(key, pdf, { httpMetadata: { contentType: "application/pdf" } });
		await tdb.run("UPDATE nfe_docs SET pdf_r2_key = ?3 WHERE tenant_id = ?1 AND id = ?2", id, key);
		return key;
	}

	// =====================================================================================
	// NFS-e (adicional de notas) — DPS do padrão nacional; a numeração é da ACBr/prefeitura
	// =====================================================================================

	private async providerNfse(tenantId: string, t: TenantFiscal, emissor: string | null): Promise<AcbrNfseProvider | MockNfseProvider> {
		if (emissor === "SIMULADO" || t.ambiente === "SANDBOX" || (this.env.FISCAL_PROVIDER as string) === "mock") return new MockNfseProvider();
		if (emissor !== "ACBR") throw new Error("A NFS-e é emitida pelo ambiente criptografado (ACBr) e esta loja usa outro emissor. Fale com o suporte para mudar o emissor da loja.");
		const amb = ambienteAcbr(t.ambiente);
		if (!amb) return new MockNfseProvider();
		const cred = credenciaisAcbr(this.env, amb);
		if (!cred) throw new Error(`Ambiente criptografado sem credencial de ${amb === "prod" ? "produção" : "homologação"} na plataforma. Avise o suporte`);
		const api = new ClienteAcbr(cred, cacheD1(this.env.DB), ACBR_ESCOPO_NFSE);
		const op = opSimpNac(t.regime);
		const marca = `${amb}:${op}`;
		const feitos = (t.acbr_nfse_cfg ?? "").split(",").filter(Boolean);
		if (!feitos.includes(marca)) {
			await acbrAdmin.configurarNfse(api, t.cnpj, op, await this.loginPrefeitura(t));
			const novo = [...feitos.filter((f) => !f.startsWith(`${amb}:`)), marca].join(",");
			await this.env.DB.prepare("UPDATE tenants SET acbr_nfse_cfg = ?2 WHERE id = ?1").bind(tenantId, novo).run();
		}
		return new AcbrNfseProvider(api, t.cnpj);
	}

	private async loginPrefeitura(t: TenantFiscal): Promise<LoginPrefeitura | null> {
		if (!t.nfse_prefeitura) return null;
		return JSON.parse(await decryptSecret(this.env, t.nfse_prefeitura)) as LoginPrefeitura;
	}

	/**
	 * Depois de salvar o login da prefeitura: refaz a configuração da NFS-e na ACBr já agora,
	 * para o gerente saber na hora se foi aceito. Modo treino/outro emissor: só guarda.
	 */
	async reconfigurarNfse(tenantId: string): Promise<{ ok: boolean; enviado: boolean; mensagem?: string }> {
		await this.env.DB.prepare("UPDATE tenants SET acbr_nfse_cfg = NULL WHERE id = ?1").bind(tenantId).run();
		const t = await new TenantDb(this.env.DB, tenantId).tenant<TenantFiscal>();
		if (!t || t.ambiente === "SANDBOX" || t.emissor !== "ACBR" || (this.env.FISCAL_PROVIDER as string) === "mock") return { ok: true, enviado: false };
		try {
			await this.providerNfse(tenantId, t, t.emissor);
			return { ok: true, enviado: true };
		} catch (e) {
			return { ok: false, enviado: false, mensagem: (e as Error).message };
		}
	}

	/** Emite (ou reconsulta) uma NFS-e. Mesmas regras da NF-e: valida e confere a cota antes de enviar. */
	async emitirNfse(tenantId: string, id: string) {
		const tdb = new TenantDb(this.env.DB, tenantId);
		const doc = await tdb.first<NfseDocRow>("SELECT * FROM nfse_docs WHERE tenant_id = ?1 AND id = ?2", id);
		if (!doc) return { ok: false as const, mensagem: "NFS-e não encontrada" };
		if (doc.status === "AUTORIZADA") return { ok: true as const, status: "AUTORIZADA" };
		if (!["RASCUNHO", "REJEITADA", "PROCESSANDO"].includes(doc.status)) return { ok: false as const, status: doc.status, mensagem: "Esta NFS-e não pode mais ser emitida" };
		const tenant = await tdb.tenant<TenantFiscal>();
		if (!tenant) return { ok: false as const, mensagem: "Loja não encontrada" };
		const consultando = doc.status === "PROCESSANDO" && !!doc.provider_ref;
		const ambiente = consultando ? doc.ambiente : tenant.ambiente;
		const dados = nfseDadosSchema.parse(JSON.parse(doc.dados_json));
		const agoraIso = () => new Date().toISOString();

		let payload: NfsePayload | null = null;
		if (!consultando) {
			const falhar = async (mensagem: string) => {
				await tdb.run("UPDATE nfse_docs SET status = 'REJEITADA', motivo_rejeicao = ?3, atualizado_em = ?4 WHERE tenant_id = ?1 AND id = ?2", id, `PDV: ${mensagem}`, agoraIso());
				return { ok: false as const, status: "REJEITADA", mensagem };
			};
			if (!dados.servicoId) return { ok: false as const, status: doc.status, mensagem: "Escolha o serviço prestado" };
			const serv = await tdb.first<ServicoRow>("SELECT id, descricao, ctrib_nac, ctrib_mun, cnae, cnbs, aliquota_iss FROM servicos WHERE tenant_id = ?1 AND id = ?2", dados.servicoId);
			if (!serv) return falhar("Serviço não encontrado (foi excluído?)");
			payload = payloadNfse(dados, serv, {
				referencia: id,
				emitente: {
					cnpj: tenant.cnpj, uf: tenant.uf, im: tenant.im,
					// Modo treino: a loja pode ainda não ter o código IBGE
					codigoMunicipio: tenant.codigo_ibge || (ambiente === "SANDBOX" ? "3550308" : null),
				},
			});
			const teste = montarDpsAcbr(payload, ambiente === "PRODUCAO" ? "prod" : "hom");
			if ("erro" in teste) return falhar(teste.erro!);
			if (ambiente !== "SANDBOX" && tenant.emissor === "ACBR" && (await this.cidadeNfse(tenantId))?.atendida === false) {
				return falhar(MSG_CIDADE_NAO_ATENDIDA(tenant.municipio));
			}
			if (ambiente === "PRODUCAO") {
				await carregarPlanos(this.env.DB);
				const cota = await cotaNfce(this.env.DB, tenantId, id);
				if (cota.disponivel <= 0) return { ok: false as const, status: "SEM_NOTAS", mensagem: cota.emTeste ? MSG_TESTE_PRODUCAO : MSG_SEM_NOTAS_NFSE };
			}
		}

		let prov: AcbrNfseProvider | MockNfseProvider;
		try {
			prov = await this.providerNfse(tenantId, tenant, consultando ? doc.emissor : tenant.emissor);
		} catch (e) {
			return { ok: false as const, status: doc.status, mensagem: (e as Error).message };
		}
		if (!consultando) {
			await tdb.run(
				`UPDATE nfse_docs SET status = 'PROCESSANDO', ambiente = ?3, emissor = ?4, motivo_rejeicao = NULL, provider_ref = NULL, total_cent = ?5, atualizado_em = ?6
				  WHERE tenant_id = ?1 AND id = ?2`,
				id, ambiente, prov instanceof AcbrNfseProvider ? "ACBR" : "SIMULADO", totalNfseCent(dados), agoraIso(),
			);
		}
		let r: NfseResultado;
		try {
			r = consultando ? await prov.consultar(doc.provider_ref!) : await prov.emitir(payload!);
		} catch (e) {
			return { ok: false as const, status: "PROCESSANDO", mensagem: `Sem resposta do emissor: ${(e as Error).message}. A nota será consultada de novo em instantes.` };
		}

		if (r.status === "AUTORIZADA") {
			const mes = agoraIso().slice(0, 7);
			// Simulado: numeração sequencial da loja no modo treino
			let numero = r.numero;
			if (!numero && prov instanceof MockNfseProvider) {
				const n = await tdb.first<{ n: number }>("SELECT COUNT(*) AS n FROM nfse_docs WHERE tenant_id = ?1 AND ambiente = ?2 AND status IN ('AUTORIZADA','CANCELANDO','CANCELADA')", ambiente);
				numero = String((n?.n ?? 0) + 1);
			}
			let xmlKey: string | null = null;
			let pdfKey: string | null = null;
			if (r.xml) {
				xmlKey = `${tenantId}/nfse/${mes}/${r.id}.xml`;
				await this.env.FILES.put(xmlKey, r.xml, { httpMetadata: { contentType: "application/xml" } });
			}
			const pdf = r.id ? await prov.obterPdf(r.id).catch(() => null) : null;
			if (pdf) {
				pdfKey = `${tenantId}/nfse/${mes}/${r.id}.pdf`;
				await this.env.FILES.put(pdfKey, pdf, { httpMetadata: { contentType: "application/pdf" } });
			}
			const creditoId = ambiente === "PRODUCAO" ? await consumirNota(this.env.DB, tenantId, id) : null;
			const autorizadoEm = agoraIso();
			await tdb.run(
				`UPDATE nfse_docs SET status = 'AUTORIZADA', numero = ?3, codigo_verificacao = ?4, link_url = ?5, provider_ref = ?6, xml_r2_key = ?7, pdf_r2_key = ?8,
				        autorizado_em = ?9, credito_id = ?10, atualizado_em = ?9 WHERE tenant_id = ?1 AND id = ?2`,
				id, numero, r.codigoVerificacao, r.link, r.id || null, xmlKey, pdfKey, autorizadoEm, creditoId,
			);
			if (dados.vencimento && dados.lancarFinanceiro && (await modulosDaLoja(this.env.DB, tenantId)).includes("FINANCEIRO")) {
				const t = dados.tomador;
				await tdb.run(
					`INSERT OR IGNORE INTO fin_titulos (tenant_id, id, tipo, descricao, pessoa_nome, pessoa_doc, pessoa_email, pessoa_telefone, customer_id, valor_cent, vencimento, origem, origem_ref)
					 VALUES (?1, ?2, 'RECEBER', ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, 'NFSE', ?11)`,
					uuid(), `NFS-e ${numero ?? ""}`.trim(), t.nome || null, t.documento.replace(/\D/g, "") || null, t.email || null,
					(t.telefone ?? "").replace(/\D/g, "") || null, doc.customer_id, totalNfseCent(dados), dados.vencimento, id,
				);
			}
			return { ok: true as const, status: "AUTORIZADA", numero };
		}
		if (r.status === "REJEITADA") {
			await tdb.run("UPDATE nfse_docs SET status = 'REJEITADA', motivo_rejeicao = ?3, atualizado_em = ?4 WHERE tenant_id = ?1 AND id = ?2", id, `${r.codigo}: ${r.motivo}`, agoraIso());
			return { ok: false as const, status: "REJEITADA", mensagem: r.motivo };
		}
		await tdb.run("UPDATE nfse_docs SET provider_ref = COALESCE(?3, provider_ref) WHERE tenant_id = ?1 AND id = ?2", id, r.id ?? null);
		return { ok: false as const, status: "PROCESSANDO", mensagem: "NFS-e em processamento na prefeitura. O resultado aparece em instantes." };
	}

	/** Cancela uma NFS-e autorizada (CANCELANDO: só consulta). Cancela a parcela em aberto no Financeiro. */
	async cancelarNfse(tenantId: string, id: string, codigo: string, motivo: string) {
		const tdb = new TenantDb(this.env.DB, tenantId);
		const doc = await tdb.first<NfseDocRow>("SELECT * FROM nfse_docs WHERE tenant_id = ?1 AND id = ?2", id);
		if (!doc) return { ok: false as const, mensagem: "NFS-e não encontrada" };
		if (doc.status === "CANCELADA") return { ok: true as const, status: "CANCELADA" };
		if (doc.status !== "AUTORIZADA" && doc.status !== "CANCELANDO") return { ok: false as const, mensagem: "Só uma NFS-e autorizada pode ser cancelada" };
		const consultando = doc.status === "CANCELANDO";
		if (!consultando && motivo.trim().length < 15) return { ok: false as const, mensagem: "O motivo precisa ter pelo menos 15 letras" };
		const tenant = await tdb.tenant<TenantFiscal>();
		if (!tenant) return { ok: false as const, mensagem: "Loja não encontrada" };
		let prov: AcbrNfseProvider | MockNfseProvider;
		try {
			prov = await this.providerNfse(tenantId, { ...tenant, ambiente: doc.ambiente as Ambiente }, doc.emissor);
		} catch (e) {
			return { ok: false as const, mensagem: (e as Error).message };
		}
		if (!consultando) {
			await tdb.run("UPDATE nfse_docs SET status = 'CANCELANDO', cancel_motivo = ?3, atualizado_em = ?4 WHERE tenant_id = ?1 AND id = ?2", id, motivo.trim(), new Date().toISOString());
		}
		let r: CancelResultado;
		try {
			r = consultando ? await prov.consultarCancelamento(doc.provider_ref ?? "") : await prov.cancelar(doc.provider_ref ?? "", codigo, motivo.trim());
		} catch (e) {
			return { ok: false as const, status: "CANCELANDO", mensagem: `Sem resposta do emissor: ${(e as Error).message}. O cancelamento será consultado de novo.` };
		}
		if (r.status === "CANCELADA") {
			const agora = new Date().toISOString();
			await tdb.run("UPDATE nfse_docs SET status = 'CANCELADA', cancelado_em = ?3, atualizado_em = ?3 WHERE tenant_id = ?1 AND id = ?2", id, agora);
			const abertos = await tdb.all<{ id: string }>("SELECT id FROM fin_titulos WHERE tenant_id = ?1 AND origem = 'NFSE' AND origem_ref = ?2 AND status = 'ABERTO'", id);
			for (const t of abertos) {
				await cancelarCobrancas(this.env, tdb, t.id).catch((e) => console.error("nfse cancelar cobrança", t.id, e));
				await tdb.run("UPDATE fin_titulos SET status = 'CANCELADO', atualizado_em = strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE tenant_id = ?1 AND id = ?2", t.id);
			}
			return { ok: true as const, status: "CANCELADA" };
		}
		if (r.status === "RECUSADO") {
			await tdb.run("UPDATE nfse_docs SET status = 'AUTORIZADA', atualizado_em = ?3 WHERE tenant_id = ?1 AND id = ?2", id, new Date().toISOString());
			return { ok: false as const, status: "AUTORIZADA", mensagem: r.motivo };
		}
		return { ok: false as const, status: "CANCELANDO", mensagem: "Cancelamento em processamento na prefeitura. O resultado aparece em instantes." };
	}

	/** PDF da NFS-e: do R2 ou baixado agora da ACBr (e guardado). */
	async pdfNfse(tenantId: string, id: string): Promise<string | null> {
		const tdb = new TenantDb(this.env.DB, tenantId);
		const doc = await tdb.first<NfseDocRow>("SELECT * FROM nfse_docs WHERE tenant_id = ?1 AND id = ?2", id);
		if (!doc || !["AUTORIZADA", "CANCELANDO", "CANCELADA"].includes(doc.status)) return null;
		if (doc.pdf_r2_key) return doc.pdf_r2_key;
		if (doc.emissor !== "ACBR" || !doc.provider_ref) return null;
		const tenant = await tdb.tenant<TenantFiscal>();
		if (!tenant) return null;
		const prov = await this.providerNfse(tenantId, { ...tenant, ambiente: doc.ambiente as Ambiente }, doc.emissor);
		const pdf = await prov.obterPdf(doc.provider_ref).catch(() => null);
		if (!pdf) return null;
		const key = `${tenantId}/nfse/${(doc.autorizado_em ?? doc.criado_em).slice(0, 7)}/${doc.provider_ref}.pdf`;
		await this.env.FILES.put(key, pdf, { httpMetadata: { contentType: "application/pdf" } });
		await tdb.run("UPDATE nfse_docs SET pdf_r2_key = ?3 WHERE tenant_id = ?1 AND id = ?2", id, key);
		return key;
	}

	/** Cidade da loja na ACBr: provedor da prefeitura e se exige login próprio (tela de configuração). */
	async cidadeNfse(tenantId: string) {
		const tdb = new TenantDb(this.env.DB, tenantId);
		const t = await tdb.tenant<TenantFiscal>();
		if (!t?.codigo_ibge || t.ambiente === "SANDBOX" || t.emissor !== "ACBR") return null;
		const amb = ambienteAcbr(t.ambiente);
		const cred = amb ? credenciaisAcbr(this.env, amb) : null;
		if (!cred) return null;
		const cache = cacheD1(this.env.DB);
		const api = new ClienteAcbr(cred, cache, ACBR_ESCOPO_NFSE);
		const atendida = await acbrAdmin.cidadeAtendidaNfse(api, cache, t.codigo_ibge).catch(() => null);
		if (atendida === false) return { atendida: false as const, municipio: t.municipio ?? "sua cidade", provedor: "", ambientes: [] as string[], credenciais: [] as string[] };
		const info = await acbrAdmin.cidadeNfse(api, t.codigo_ibge).catch(() => null);
		return info ? { atendida: atendida ?? true, ...info } : null;
	}

	/** Diagnóstico da conexão com o emissor da loja (tela de configurações). */
	async diagnostico(tenantId: string) {
		const tdb = new TenantDb(this.env.DB, tenantId);
		const t = await tdb.tenant<TenantFiscal>();
		if (!t) return { ok: false, mensagem: "Loja não encontrada" };
		try {
			const p = await this.provider(t);
			if (p instanceof DevNotaProvider || p instanceof AcbrProvider) return await p.diagnostico();
			if (t.emissor === "ACBR") return { ok: true, mensagem: "No modo treino as notas são SIMULADAS. Mude para homologação ou produção para emitir de verdade." };
			return { ok: true, mensagem: "Usando emissor SIMULADO (ambiente criptografado não configurado). As notas não são reais." };
		} catch (e) {
			return { ok: false, mensagem: (e as Error).message };
		}
	}
}
