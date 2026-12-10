import { Hono } from "hono";
import { HTTPException } from "hono/http-exception";
import { z } from "zod";
import type { AppEnv } from "../types";
import { requireGerente } from "../middleware/auth";
import { requireModulo } from "../lib/modulos";
import { uuid } from "../lib/crypto";
import type { TenantDb } from "../lib/tenant-db";
import { cotaNfce } from "../lib/cota-nfce";
import { carregarPlanos } from "../lib/planos";
import { nfeDadosSchema, podeCancelarNfe, totalNfeCent, type NfeDados } from "../lib/nfe";

/**
 * NF-e modelo 55 (adicional de notas, gerente). As notas somam com as NFC-e na franquia mensal do plano.
 * A emissão, o cancelamento e a carta de correção passam pelo Durable Object da loja (numeração sem duplicar).
 */

const COLS_LISTA = `id, ambiente, serie, numero, status, emissor, dest_nome, dest_doc, natureza, total_cent, chave, protocolo, motivo_rejeicao,
  autorizado_em, cancelado_em, cancel_justificativa, cce_seq, cce_texto, sale_id, criado_em, atualizado_em`;

const so = (s: string | null | undefined) => (s ?? "").replace(/\D/g, "");

async function nota(tdb: TenantDb, id: string) {
	const n = await tdb.first<Record<string, unknown> & { status: string; dados_json: string; xml_r2_key: string | null; chave: string | null }>(
		`SELECT ${COLS_LISTA}, dados_json, xml_r2_key, customer_id FROM nfe_docs WHERE tenant_id = ?1 AND id = ?2`, id,
	);
	if (!n) throw new HTTPException(404, { message: "NF-e não encontrada" });
	return n;
}

const publica = (n: Record<string, unknown> & { dados_json: string; autorizado_em?: unknown; status: string }) => {
	const resto: Record<string, unknown> = { ...n };
	delete resto.dados_json;
	delete resto.xml_r2_key;
	return { ...resto, dados: JSON.parse(n.dados_json), podeCancelar: n.status === "AUTORIZADA" && podeCancelarNfe(n.autorizado_em as string | null) };
};

/** Destinatário/tomador como guardado no cadastro de clientes. */
export interface PessoaNota {
	customerId?: string | null; documento: string; nome: string; ie?: string | null; email?: string | null; telefone?: string | null;
	cep: string; logradouro: string; numero: string; complemento?: string | null; bairro: string; municipio: string; codigoIbge: string; uf: string;
}

/** Guarda o destinatário no cadastro de clientes (cria pelo CPF/CNPJ ou atualiza o endereço). Devolve o id. */
export async function salvarCliente(tdb: TenantDb, x: PessoaNota): Promise<string | null> {
	const doc = so(x.documento);
	if ((doc.length !== 11 && doc.length !== 14) || x.nome.trim().length < 2) return x.customerId ?? null;
	const campos = [
		x.ie ? so(x.ie) || (x.ie.toUpperCase() === "ISENTO" ? "ISENTO" : null) : null, x.email || null, so(x.cep) || null, x.logradouro || null, x.numero || null,
		x.complemento || null, x.bairro || null, x.municipio || null, so(x.codigoIbge) || null, x.uf.toUpperCase() || null, so(x.telefone) || null,
	];
	const existente = await tdb.first<{ id: string }>("SELECT id FROM customers WHERE tenant_id = ?1 AND documento = ?2", doc);
	if (existente) {
		await tdb.run(
			// Campo vazio não apaga o que já está no cadastro (ex.: NFS-e sem endereço)
			`UPDATE customers SET ie = COALESCE(?3, ie), email = COALESCE(?4, email), cep = COALESCE(?5, cep), logradouro = COALESCE(?6, logradouro),
			        numero = COALESCE(?7, numero), complemento = COALESCE(?8, complemento), bairro = COALESCE(?9, bairro), municipio = COALESCE(?10, municipio),
			        codigo_ibge = COALESCE(?11, codigo_ibge), uf = COALESCE(?12, uf), telefone = COALESCE(?13, telefone), updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')
			  WHERE tenant_id = ?1 AND id = ?2`,
			existente.id, ...campos,
		);
		return existente.id;
	}
	const id = uuid();
	await tdb.run(
		`INSERT INTO customers (tenant_id, id, nome, documento, ie, email, cep, logradouro, numero, complemento, bairro, municipio, codigo_ibge, uf, telefone)
		 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15)`,
		id, x.nome.trim(), doc, ...campos,
	);
	return id;
}

async function gravar(tdb: TenantDb, d: NfeDados, id: string | null, userId: string, extra: { ambiente?: string; serie?: number; saleId?: string | null } = {}) {
	const customerId = await salvarCliente(tdb, d.destinatario).catch(() => d.destinatario.customerId ?? null);
	const dados = { ...d, destinatario: { ...d.destinatario, customerId } };
	const comum = [customerId, d.destinatario.nome || null, so(d.destinatario.documento) || null, d.natureza || "VENDA DE MERCADORIA", totalNfeCent(d), JSON.stringify(dados)];
	if (id) {
		const r = await tdb.run(
			`UPDATE nfe_docs SET customer_id = ?3, dest_nome = ?4, dest_doc = ?5, natureza = ?6, total_cent = ?7, dados_json = ?8,
			        atualizado_em = strftime('%Y-%m-%dT%H:%M:%fZ','now')
			  WHERE tenant_id = ?1 AND id = ?2 AND status IN ('RASCUNHO','REJEITADA')`,
			id, ...comum,
		);
		if (!r.meta.changes) throw new HTTPException(409, { message: "Só rascunhos e notas rejeitadas podem ser alterados" });
		return id;
	}
	const novo = uuid();
	await tdb.run(
		`INSERT INTO nfe_docs (tenant_id, id, ambiente, serie, status, customer_id, dest_nome, dest_doc, natureza, total_cent, dados_json, sale_id, user_id)
		 VALUES (?1, ?2, ?3, ?4, 'RASCUNHO', ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12)`,
		novo, extra.ambiente, extra.serie, ...comum, extra.saleId ?? null, userId,
	);
	return novo;
}

/** Novo rascunho de NF-e com os dados prontos (ex.: transferência entre lojas do grupo). Devolve o id. */
export async function rascunhoNfe(tdb: TenantDb, d: NfeDados, userId: string) {
	const t = await tdb.tenant<{ ambiente: string; serie_nfe: number }>("ambiente, serie_nfe");
	return gravar(tdb, d, null, userId, { ambiente: t?.ambiente, serie: t?.serie_nfe });
}

const stub = (env: Env, tenantId: string) => env.TENANT.get(env.TENANT.idFromName(tenantId));

/** Rascunho de NF-e a partir de uma venda gerencial do caixa (estoque já baixado pela venda). Devolve o id. */
export async function nfeDeVenda(tdb: TenantDb, saleId: string, userId: string, informacoes?: string): Promise<string> {
	const s = await tdb.first<{ status: string; customer_doc: string | null; customer_id: string | null; desconto_cent: number }>(
		"SELECT status, customer_doc, customer_id, desconto_cent FROM sales WHERE tenant_id = ?1 AND id = ?2", saleId,
	);
	if (!s) throw new HTTPException(404, { message: "Venda não encontrada" });
	if (s.status !== "GERENCIAL_CONCLUIDA") throw new HTTPException(409, { message: "Só vendas gerenciais (sem NFC-e) podem virar NF-e" });
	const ja = await tdb.first<{ id: string }>("SELECT id FROM nfe_docs WHERE tenant_id = ?1 AND sale_id = ?2 AND status <> 'DESCARTADA'", saleId);
	if (ja) return ja.id;
	const itens = await tdb.all<{ product_id: string | null; qtd_milesimos: number; preco_cent: number; desconto_cent: number }>(
		"SELECT product_id, qtd_milesimos, preco_cent, desconto_cent FROM sale_items WHERE tenant_id = ?1 AND sale_id = ?2 ORDER BY seq", saleId,
	);
	if (itens.some((i) => !i.product_id)) throw new HTTPException(422, { message: "A venda tem item sem cadastro de produto: não dá para converter em NF-e" });
	// Desconto do total rateado nos itens (a NF-e só tem desconto por item)
	const liquidos = itens.map((i) => Math.round((i.preco_cent * i.qtd_milesimos) / 1000) - i.desconto_cent);
	const soma = liquidos.reduce((a, v) => a + v, 0);
	const partes = liquidos.map((v) => (soma ? Math.floor((v * s.desconto_cent) / soma) : 0));
	let resto = s.desconto_cent - partes.reduce((a, v) => a + v, 0);
	for (let k = 0; resto > 0 && partes.length; k = (k + 1) % partes.length, resto--) partes[k]++;
	const pag = await tdb.first<{ forma: string }>("SELECT forma FROM sale_payments WHERE tenant_id = ?1 AND sale_id = ?2 ORDER BY valor_cent DESC LIMIT 1", saleId);
	// cliente da venda (OS, fiado) ou pelo CPF/CNPJ informado no caixa
	const cli = s.customer_id
		? await tdb.first<Record<string, string | null>>("SELECT * FROM customers WHERE tenant_id = ?1 AND id = ?2", s.customer_id)
		: so(s.customer_doc)
			? await tdb.first<Record<string, string | null>>("SELECT * FROM customers WHERE tenant_id = ?1 AND documento = ?2", so(s.customer_doc))
			: null;
	const doc = so(s.customer_doc) || so(cli?.documento);
	const d = nfeDadosSchema.parse({
		destinatario: {
			customerId: cli?.id ?? null, documento: doc, nome: cli?.nome ?? "", ie: cli?.ie ?? null, email: cli?.email ?? null, telefone: cli?.telefone ?? null,
			contribuinte: cli?.ie ? (cli.ie === "ISENTO" ? "ISENTO" : "CONTRIBUINTE") : "NAO_CONTRIBUINTE",
			cep: cli?.cep ?? "", logradouro: cli?.logradouro ?? "", numero: cli?.numero ?? "", complemento: cli?.complemento ?? null, bairro: cli?.bairro ?? "",
			municipio: cli?.municipio ?? "", codigoIbge: cli?.codigo_ibge ?? "", uf: cli?.uf ?? "",
		},
		itens: itens.map((i, k) => ({ productId: i.product_id!, quantidade: i.qtd_milesimos / 1000, precoCent: i.preco_cent, descontoCent: i.desconto_cent + partes[k] })),
		pagamento: { tipo: "AVISTA", forma: pag?.forma === "FIADO" || pag?.forma === "VALE" ? "CREDITO_LOJA" : (pag?.forma ?? "DINHEIRO"), parcelas: [] },
		baixarEstoque: false,
		informacoes: informacoes ?? `Referente à venda do caixa de ${new Date().toLocaleDateString("pt-BR", { timeZone: "America/Sao_Paulo" })}.`,
	});
	const t = await tdb.tenant<{ ambiente: string; serie_nfe: number }>("ambiente, serie_nfe");
	const id = await gravar(tdb, d, null, userId, { ambiente: t?.ambiente, serie: t?.serie_nfe, saleId });
	return id;
}

export const nfeRoutes = new Hono<AppEnv>()
	.use("*", requireGerente)
	.use("*", requireModulo("NOTAS"))

	/** Lista: ?status=&q= (nome, CPF/CNPJ ou número)&de=&ate= (AAAA-MM-DD, data de criação). */
	.get("/", async (c) => {
		const tdb = c.get("tdb");
		const q = (c.req.query("q") ?? "").trim();
		const status = c.req.query("status") ?? "";
		const de = c.req.query("de") ?? "0000";
		const ate = c.req.query("ate") ?? "9999";
		const notas = await tdb.all(
			`SELECT ${COLS_LISTA} FROM nfe_docs
			  WHERE tenant_id = ?1 AND status <> 'DESCARTADA' AND (?2 = '' OR status = ?2)
			    AND substr(criado_em, 1, 10) >= ?3 AND substr(criado_em, 1, 10) <= ?4
			    AND (?5 = '' OR dest_nome LIKE '%' || ?5 || '%' OR dest_doc LIKE '%' || ?6 || '%' OR CAST(numero AS TEXT) = ?5)
			  ORDER BY criado_em DESC LIMIT 300`,
			status, de, ate, q, so(q) || "#",
		);
		return c.json({ notas });
	})

	/** Situação para o topo da tela: ambiente, série/próximo número e notas do plano (NFC-e + NF-e). */
	.get("/config", async (c) => {
		const tdb = c.get("tdb");
		const t = await tdb.tenant<{ ambiente: string; emissor: string; serie_nfe: number; ie: string | null; codigo_ibge: string | null; uf: string; regime: string }>("ambiente, emissor, serie_nfe, ie, codigo_ibge, uf, regime");
		await carregarPlanos(c.env.DB);
		const [num, cota] = await Promise.all([stub(c.env, tdb.tenantId).numeracaoNfe(tdb.tenantId), cotaNfce(c.env.DB, tdb.tenantId)]);
		const avisos: string[] = [];
		if (!t?.ie || !t.codigo_ibge) avisos.push("Complete o Cadastro fiscal da loja (Inscrição Estadual e endereço com código IBGE).");
		if (t && t.ambiente !== "SANDBOX" && t.emissor !== "ACBR") avisos.push("A NF-e é emitida pelo ambiente criptografado (ACBr). Fale com o suporte para mudar o emissor da loja.");
		return c.json({ ambiente: t?.ambiente, emissor: t?.emissor, uf: t?.uf, regime: t?.regime, numeracao: num, cota, avisos });
	})

	/** Série da NF-e e próximo número (loja que já emitia NF-e em outro sistema). */
	.put("/config", async (c) => {
		const d = z.object({ serie: z.number().int().min(1).max(889).optional(), proximo: z.number().int().min(1).max(999_999_999).optional() }).parse(await c.req.json());
		const tdb = c.get("tdb");
		if (d.serie) await c.env.DB.prepare("UPDATE tenants SET serie_nfe = ?2 WHERE id = ?1").bind(tdb.tenantId, d.serie).run();
		if (d.proximo) {
			const r = await stub(c.env, tdb.tenantId).definirProximoNumeroNfe(tdb.tenantId, d.proximo);
			if (!r.ok) throw new HTTPException(409, { message: r.mensagem });
		}
		return c.json({ ok: true, numeracao: await stub(c.env, tdb.tenantId).numeracaoNfe(tdb.tenantId) });
	})

	/** Clientes com os dados da NF-e (para preencher o destinatário). */
	.get("/clientes", async (c) => {
		const q = (c.req.query("q") ?? "").trim();
		const clientes = await c.get("tdb").all(
			`SELECT id, nome, documento, telefone, ie, email, cep, logradouro, numero, complemento, bairro, municipio, codigo_ibge, uf
			   FROM customers WHERE tenant_id = ?1 AND ativo = 1 AND (?2 = '' OR nome LIKE '%' || ?2 || '%' OR documento LIKE ?3 || '%')
			  ORDER BY nome LIMIT 30`,
			q, so(q) || "#",
		);
		return c.json({ clientes });
	})

	/** Números da série da NF-e sem nota (para inutilizar) e o histórico. Consulta as pendentes antes. */
	.get("/inutilizacoes", async (c) => {
		const tdb = c.get("tdb");
		const s = stub(c.env, tdb.tenantId);
		await s.consultarInutilizacoes(tdb.tenantId).catch(() => null);
		const t = await tdb.tenant<{ serie_nfe: number }>("serie_nfe");
		const serie = Number(c.req.query("serie")) || t?.serie_nfe || 1;
		return c.json(await s.inutilizacaoInfo(tdb.tenantId, serie, 55));
	})

	.post("/inutilizar", async (c) => {
		const d = z
			.object({
				serie: z.number().int().min(0).max(999),
				numeroInicial: z.number().int().min(1).max(999_999_999),
				numeroFinal: z.number().int().min(1).max(999_999_999),
				justificativa: z.string().trim().min(15, "Justificativa com pelo menos 15 caracteres").max(255),
			})
			.parse(await c.req.json());
		const tdb = c.get("tdb");
		const r = await stub(c.env, tdb.tenantId).inutilizar(tdb.tenantId, c.get("auth").userId, d, 55);
		if (!r.ok) throw new HTTPException(422, { message: r.mensagem });
		return c.json(r);
	})

	.get("/:id", async (c) => c.json({ nota: publica(await nota(c.get("tdb"), c.req.param("id"))) }))

	/** Novo rascunho. */
	.post("/", async (c) => {
		const d = nfeDadosSchema.parse(await c.req.json());
		const tdb = c.get("tdb");
		const t = await tdb.tenant<{ ambiente: string; serie_nfe: number }>("ambiente, serie_nfe");
		const id = await gravar(tdb, d, null, c.get("auth").userId, { ambiente: t?.ambiente, serie: t?.serie_nfe });
		return c.json({ ok: true, id }, 201);
	})

	.put("/:id", async (c) => {
		const d = nfeDadosSchema.parse(await c.req.json());
		await gravar(c.get("tdb"), d, c.req.param("id"), c.get("auth").userId);
		return c.json({ ok: true });
	})

	/** Venda gerencial do caixa → rascunho de NF-e (o estoque já saiu na venda: a nota não baixa de novo). */
	.post("/de-venda/:saleId", async (c) => {
		const id = await nfeDeVenda(c.get("tdb"), c.req.param("saleId"), c.get("auth").userId);
		return c.json({ ok: true, id }, 201);
	})

	/** Cópia em rascunho (ex.: refazer uma nota cancelada). */
	.post("/:id/duplicar", async (c) => {
		const tdb = c.get("tdb");
		const n = await nota(tdb, c.req.param("id"));
		const d = nfeDadosSchema.parse(JSON.parse(n.dados_json));
		const t = await tdb.tenant<{ ambiente: string; serie_nfe: number }>("ambiente, serie_nfe");
		const id = await gravar(tdb, d, null, c.get("auth").userId, { ambiente: t?.ambiente, serie: t?.serie_nfe });
		return c.json({ ok: true, id }, 201);
	})

	.post("/:id/emitir", async (c) => {
		const tdb = c.get("tdb");
		const id = c.req.param("id");
		await nota(tdb, id);
		const r = await stub(c.env, tdb.tenantId).emitirNfe(tdb.tenantId, id);
		return c.json({ ...r, nota: publica(await nota(tdb, id)) });
	})

	.post("/:id/cancelar", async (c) => {
		const { justificativa } = z.object({ justificativa: z.string().trim().min(15, "A justificativa precisa ter pelo menos 15 letras").max(255) }).parse(await c.req.json());
		const tdb = c.get("tdb");
		const id = c.req.param("id");
		await nota(tdb, id);
		const r = await stub(c.env, tdb.tenantId).cancelarNfe(tdb.tenantId, id, justificativa);
		return c.json({ ...r, nota: publica(await nota(tdb, id)) });
	})

	.post("/:id/carta-correcao", async (c) => {
		const { correcao } = z.object({ correcao: z.string().trim().min(15, "A correção precisa ter pelo menos 15 letras").max(1000) }).parse(await c.req.json());
		const tdb = c.get("tdb");
		const id = c.req.param("id");
		await nota(tdb, id);
		const r = await stub(c.env, tdb.tenantId).cartaCorrecaoNfe(tdb.tenantId, id, correcao);
		return c.json({ ...r, nota: publica(await nota(tdb, id)) });
	})

	.post("/:id/descartar", async (c) => {
		const tdb = c.get("tdb");
		const r = await stub(c.env, tdb.tenantId).descartarNfe(tdb.tenantId, c.req.param("id"));
		if (!r.ok) throw new HTTPException(409, { message: r.mensagem });
		return c.json(r);
	})

	.get("/:id/xml", async (c) => {
		const n = await nota(c.get("tdb"), c.req.param("id"));
		const obj = n.xml_r2_key ? await c.env.FILES.get(n.xml_r2_key) : null;
		if (!obj) throw new HTTPException(404, { message: "XML não disponível" });
		return new Response(obj.body, {
			headers: { "content-type": "application/xml", "content-disposition": `attachment; filename="NFe${n.chave ?? n.id}.xml"` },
		});
	})

	/** DANFE em PDF. 404 = não há (modo treino): a tela imprime o espelho. */
	.get("/:id/pdf", async (c) => {
		const tdb = c.get("tdb");
		const n = await nota(tdb, c.req.param("id"));
		const key = await stub(c.env, tdb.tenantId).pdfNfe(tdb.tenantId, String(n.id)).catch(() => null);
		const obj = key ? await c.env.FILES.get(key) : null;
		if (!obj) throw new HTTPException(404, { message: "DANFE não disponível" });
		return new Response(obj.body, { headers: { "content-type": "application/pdf", "content-disposition": `inline; filename="DANFE-${n.chave ?? n.id}.pdf"` } });
	});
