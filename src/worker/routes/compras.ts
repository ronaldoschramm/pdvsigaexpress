import { Hono, type Context } from "hono";
import { HTTPException } from "hono/http-exception";
import { z } from "zod";
import type { AppEnv, AuthCtx } from "../types";
import { requireGerente } from "../middleware/auth";
import { modulosDaLoja, requireModulo } from "../lib/modulos";
import { uuid } from "../lib/crypto";
import type { TenantDb } from "../lib/tenant-db";
import { hojeBrasilia, somaDias } from "../lib/cobranca";
import {
	cnpjValido, configComprasSchema, conferir, lerBrasilApi, lerCnpjWs, type DadosCnpj, custoMedio, custosComFrete, fornecedorSchema, margemAtualBp, PEDIDO_ABERTO, pedidoSchema, precoSugerido,
	quantidadeSugerida, recebimentoSchema, sqlCustoMedio, type Divergencia, type StatusPedido,
} from "../lib/compras";

/**
 * Adicional Compras: fornecedores, sugestão de compra, pedido, recebimento com conferência,
 * custo médio e sugestão de preço. Operador monta pedido em rascunho e recebe mercadoria;
 * enviar/cancelar pedido, cadastrar fornecedor, aceitar preço e configurar é do gerente.
 * Custos ficam escondidos do operador, a menos que o gerente libere.
 */

interface PedidoRow {
	id: string; numero: number; fornecedor_id: string; status: StatusPedido; previsao: string | null; condicao: string | null; frete_cent: number;
	obs: string | null; total_cent: number; enviado_em: string | null; recebido_em: string | null; cancelado_em: string | null; cancel_motivo: string | null; criado_em: string;
}
interface ProdRow { id: string; descricao: string; unidade: string; preco_cent: number; custo_cent: number | null; estoque_milesimos: number | null; margem_bp: number | null }

const agora = () => new Date().toISOString();
const UNIDADES_INTEIRAS = new Set(["UN", "CX", "PC"]);

type Ctx = Context<AppEnv>;
async function loja(tdb: TenantDb) {
	return (await tdb.tenant<{ compras_margem_bp: number; compras_dias_cobertura: number; compras_operador_custo: number; nome_fantasia: string | null; razao_social: string; cnpj: string; sefaz_dist_intervalo: number }>(
		"compras_margem_bp, compras_dias_cobertura, compras_operador_custo, nome_fantasia, razao_social, cnpj, sefaz_dist_intervalo",
	))!;
}
const ehGerente = (c: Ctx) => c.get("auth").papel === "GERENTE";
async function veCusto(c: Ctx) {
	return ehGerente(c) || (await loja(c.get("tdb"))).compras_operador_custo === 1;
}
function soGerente(c: Ctx, oque: string) {
	if (!ehGerente(c)) throw new HTTPException(403, { message: `Só o gerente pode ${oque}` });
}
/** Tira os campos de custo das linhas quando o usuário não pode ver custos. */
const semCusto = <T extends Record<string, unknown>>(linhas: T[], ve: boolean, campos: string[]) =>
	ve ? linhas : linhas.map((l) => Object.fromEntries(Object.entries(l).filter(([k]) => !campos.includes(k))) as T);

async function produtos(tdb: TenantDb, ids: string[]) {
	const rows = await tdb.all<ProdRow>(
		"SELECT id, descricao, unidade, preco_cent, custo_cent, estoque_milesimos, margem_bp FROM products WHERE tenant_id = ?1 AND ativo = 1 AND id IN (SELECT value FROM json_each(?2))",
		JSON.stringify([...new Set(ids)]),
	);
	return new Map(rows.map((p) => [p.id, p]));
}

async function carregarPedido(tdb: TenantDb, id: string) {
	const p = await tdb.first<PedidoRow>("SELECT * FROM compras_pedidos WHERE tenant_id = ?1 AND id = ?2", id);
	if (!p) throw new HTTPException(404, { message: "Pedido não encontrado" });
	return p;
}
const itensPedido = (tdb: TenantDb, id: string) =>
	tdb.all<{ seq: number; product_id: string; descricao: string; fator: number; qtd_milesimos: number; custo_cent: number; recebido_milesimos: number; unidade: string | null; codigo_fornecedor: string | null }>(
		`SELECT i.seq, i.product_id, i.descricao, i.fator, i.qtd_milesimos, i.custo_cent, i.recebido_milesimos, p.unidade, pf.codigo_fornecedor
		   FROM compras_pedido_itens i
		   JOIN compras_pedidos pe ON pe.tenant_id = i.tenant_id AND pe.id = i.pedido_id
		   LEFT JOIN products p ON p.tenant_id = i.tenant_id AND p.id = i.product_id
		   LEFT JOIN compras_produto_fornecedor pf ON pf.tenant_id = i.tenant_id AND pf.product_id = i.product_id AND pf.fornecedor_id = pe.fornecedor_id
		  WHERE i.tenant_id = ?1 AND i.pedido_id = ?2 ORDER BY i.seq`,
		id,
	);

export interface ItemEntrada {
	productId: string; descricao: string; qtdMilesimos: number;
	/** Custo por unidade do PDV, sem o frete. */
	custoCent: number;
	fator?: number; codigoFornecedor?: string | null;
}

/**
 * Entrada de mercadoria do adicional Compras (recebimento manual ou NF-e importada): estoque, custo médio,
 * vínculo com o fornecedor, conferência e baixa no pedido, sugestão de preço. Devolve os comandos para
 * entrar no mesmo lote (nada fica pela metade).
 */
export async function entradaCompra(
	tdb: TenantDb,
	auth: Pick<AuthCtx, "userId" | "nome">,
	x: {
		origem: "XML" | "MANUAL"; pedidoId?: string | null; fornecedorId?: string | null; fornecedorNovo?: { documento: string | null; nome: string } | null;
		nfeChave?: string | null; numeroNota?: string | null; freteCent: number; obs?: string | null; itens: ItemEntrada[];
		/** Produtos cadastrados no mesmo lote (ainda não existem no banco) */
		novos?: Map<string, { preco_cent: number; unidade: string }>;
	},
) {
	const stmts: D1PreparedStatement[] = [];
	const [cfg, prods] = await Promise.all([loja(tdb), produtos(tdb, x.itens.map((i) => i.productId))]);
	for (const [id, n] of x.novos ?? []) prods.set(id, { id, descricao: "", unidade: n.unidade, preco_cent: n.preco_cent, custo_cent: null, estoque_milesimos: 0, margem_bp: null });
	for (const i of x.itens) if (!prods.has(i.productId)) throw new HTTPException(404, { message: `Produto não encontrado: ${i.descricao}` });

	// pedido e fornecedor
	let pedido: PedidoRow | null = null;
	let pendentes: { productId: string; descricao: string; pendente: number; custoCent: number }[] = [];
	if (x.pedidoId) {
		pedido = await carregarPedido(tdb, x.pedidoId);
		if (!["RASCUNHO", "ENVIADO", "PARCIAL"].includes(pedido.status)) throw new HTTPException(409, { message: `O pedido ${pedido.numero} está ${pedido.status === "RECEBIDO" ? "recebido" : "cancelado"}` });
		pendentes = (await itensPedido(tdb, pedido.id)).map((i) => ({ productId: i.product_id, descricao: i.descricao, pendente: Math.max(i.qtd_milesimos - i.recebido_milesimos, 0), custoCent: i.custo_cent }));
	}
	let fornecedorId = x.fornecedorId ?? pedido?.fornecedor_id ?? null;
	if (fornecedorId && !pedido) {
		const f = await tdb.first("SELECT 1 FROM compras_fornecedores WHERE tenant_id = ?1 AND id = ?2", fornecedorId);
		if (!f) throw new HTTPException(404, { message: "Fornecedor não encontrado" });
	}
	if (pedido && x.fornecedorId && x.fornecedorId !== pedido.fornecedor_id) throw new HTTPException(409, { message: "Esta nota é de outro fornecedor, não do pedido escolhido" });
	if (pedido && x.fornecedorNovo?.documento) {
		const f = await tdb.first<{ documento: string | null }>("SELECT documento FROM compras_fornecedores WHERE tenant_id = ?1 AND id = ?2", pedido.fornecedor_id);
		if (f?.documento && f.documento !== x.fornecedorNovo.documento) throw new HTTPException(409, { message: `A nota é de outro fornecedor (CNPJ ${x.fornecedorNovo.documento}), não do pedido ${pedido.numero}` });
	}
	if (!fornecedorId && x.fornecedorNovo?.nome) {
		const doc = x.fornecedorNovo.documento || null;
		const ja = doc ? await tdb.first<{ id: string }>("SELECT id FROM compras_fornecedores WHERE tenant_id = ?1 AND documento = ?2", doc) : null;
		fornecedorId = ja?.id ?? uuid();
		if (!ja) stmts.push(tdb.prepare("INSERT INTO compras_fornecedores (tenant_id, id, documento, nome) VALUES (?1, ?2, ?3, ?4)", fornecedorId, doc, x.fornecedorNovo.nome.slice(0, 120)));
	}

	// custo com o frete rateado, estoque e custo médio
	const custos = custosComFrete(x.itens.map((i) => ({ totalCent: Math.round((i.custoCent * i.qtdMilesimos) / 1000), qtdMilesimos: i.qtdMilesimos })), x.freteCent);
	const recebId = uuid();
	const estoqueAgora = new Map([...prods].map(([id, p]) => [id, { estoque: p.estoque_milesimos, custo: p.custo_cent }]));
	const precos: { productId: string; descricao: string; precoAtual: number; sugerido: number }[] = [];
	const ref = x.nfeChave ?? recebId;
	const motivo = (x.numeroNota ? `NF ${x.numeroNota}` : pedido ? `Pedido ${pedido.numero}` : "Recebimento").slice(0, 120);
	let itensCent = 0;
	x.itens.forEach((i, k) => {
		const custo = custos[k];
		const p = prods.get(i.productId)!;
		const descricao = p.descricao || i.descricao;
		const ant = estoqueAgora.get(i.productId)!;
		const medio = custoMedio(ant.estoque, ant.custo, i.qtdMilesimos, custo);
		estoqueAgora.set(i.productId, { estoque: (ant.estoque ?? 0) + i.qtdMilesimos, custo: medio });
		itensCent += Math.round((i.custoCent * i.qtdMilesimos) / 1000);
		const sug = precoSugerido(medio, p.margem_bp ?? cfg.compras_margem_bp, p.preco_cent);
		stmts.push(
			tdb.prepare(
				"INSERT INTO stock_moves (tenant_id, id, product_id, tipo, qtd_milesimos, ref, motivo, user_id) VALUES (?1, ?2, ?3, 'COMPRA', ?4, ?5, ?6, ?7)",
				uuid(), i.productId, i.qtdMilesimos, ref, motivo, auth.userId,
			),
			tdb.prepare(
				`UPDATE products SET custo_cent = ${sqlCustoMedio("?3", "?4")}, estoque_milesimos = COALESCE(estoque_milesimos, 0) + ?3,
				        preco_sugerido_cent = ?5, preco_sugerido_em = CASE WHEN ?5 IS NULL THEN NULL ELSE ?6 END, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')
				  WHERE tenant_id = ?1 AND id = ?2`,
				i.productId, i.qtdMilesimos, custo, sug, agora(),
			),
			tdb.prepare(
				"INSERT INTO compras_recebimento_itens (tenant_id, recebimento_id, seq, product_id, descricao, qtd_milesimos, custo_cent, custo_anterior, custo_medio) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)",
				recebId, k + 1, i.productId, descricao.slice(0, 120), i.qtdMilesimos, custo, ant.custo, medio,
			),
		);
		if (sug) precos.push({ productId: i.productId, descricao, precoAtual: p.preco_cent, sugerido: sug });
		if (fornecedorId) {
			stmts.push(
				tdb.prepare(
					`INSERT INTO compras_produto_fornecedor (tenant_id, fornecedor_id, product_id, codigo_fornecedor, fator, ultimo_custo_cent, ultima_compra_em)
					 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)
					 ON CONFLICT (tenant_id, fornecedor_id, product_id) DO UPDATE SET
					   codigo_fornecedor = COALESCE(excluded.codigo_fornecedor, codigo_fornecedor),
					   fator = CASE WHEN ?8 = 1 THEN excluded.fator ELSE fator END,
					   ultimo_custo_cent = excluded.ultimo_custo_cent, ultima_compra_em = excluded.ultima_compra_em`,
					fornecedorId, i.productId, i.codigoFornecedor ?? null, i.fator ?? 1, custo, agora(), i.fator ? 1 : 0,
				),
			);
		}
		if (pedido) {
			stmts.push(
				tdb.prepare(
					`UPDATE compras_pedido_itens SET recebido_milesimos = recebido_milesimos + ?3
					  WHERE tenant_id = ?1 AND pedido_id = ?2 AND seq = (SELECT MIN(seq) FROM compras_pedido_itens WHERE tenant_id = ?1 AND pedido_id = ?2 AND product_id = ?4)`,
					pedido.id, i.qtdMilesimos, i.productId,
				),
			);
		}
	});

	const divergencias: Divergencia[] = pedido ? conferir(pendentes, x.itens.map((i) => ({ productId: i.productId, descricao: i.descricao, qtdMilesimos: i.qtdMilesimos, custoCent: i.custoCent }))) : [];
	stmts.push(
		tdb.prepare(
			`INSERT INTO compras_recebimentos (tenant_id, id, pedido_id, fornecedor_id, origem, nfe_chave, numero_nota, itens_cent, frete_cent, total_cent, divergencias, obs, user_id, user_nome)
			 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14)`,
			recebId, pedido?.id ?? null, fornecedorId, x.origem, x.nfeChave ?? null, x.numeroNota ?? null, itensCent, x.freteCent, itensCent + x.freteCent,
			divergencias.length ? JSON.stringify(divergencias) : null, x.obs ?? null, auth.userId, auth.nome,
		),
	);
	if (pedido) {
		stmts.push(
			tdb.prepare(
				`UPDATE compras_pedidos SET
				   status = CASE WHEN EXISTS (SELECT 1 FROM compras_pedido_itens WHERE tenant_id = ?1 AND pedido_id = ?2 AND recebido_milesimos < qtd_milesimos) THEN 'PARCIAL' ELSE 'RECEBIDO' END,
				   recebido_em = ?3, atualizado_em = ?3
				 WHERE tenant_id = ?1 AND id = ?2`,
				pedido.id, agora(),
			),
		);
	}
	return { stmts, recebimentoId: recebId, fornecedorId, divergencias, precos, totalCent: itensCent + x.freteCent, pedidoNumero: pedido?.numero ?? null };
}

async function proximoNumero(tdb: TenantDb) {
	const r = await tdb.first<{ n: number }>("SELECT COALESCE(MAX(numero), 0) + 1 AS n FROM compras_pedidos WHERE tenant_id = ?1");
	return r?.n ?? 1;
}

/** Monta os itens do pedido: confere os produtos e preenche o custo atual quando o operador não informa. */
async function montarItens(tdb: TenantDb, itens: z.infer<typeof pedidoSchema>["itens"], podeCusto: boolean) {
	const prods = await produtos(tdb, itens.map((i) => i.productId));
	return itens.map((i, k) => {
		const p = prods.get(i.productId);
		if (!p) throw new HTTPException(404, { message: `Produto do item ${k + 1} não encontrado` });
		const custo = podeCusto && i.custoCent != null ? i.custoCent : (p.custo_cent ?? 0);
		return { seq: k + 1, productId: p.id, descricao: p.descricao, fator: i.fator, qtd: i.qtdMilesimos, custo };
	});
}
const totalItens = (itens: { qtd: number; custo: number }[]) => itens.reduce((a, i) => a + Math.round((i.custo * i.qtd) / 1000), 0);

export const comprasRoutes = new Hono<AppEnv>()
	.use("/*", requireModulo("COMPRAS"))

	// ----- configuração e resumo -----
	.get("/config", async (c) => {
		const l = await loja(c.get("tdb"));
		return c.json({
			margemPct: l.compras_margem_bp / 100, diasCobertura: l.compras_dias_cobertura, operadorVeCusto: l.compras_operador_custo === 1,
			veCusto: ehGerente(c) || l.compras_operador_custo === 1, modulos: await modulosDaLoja(c.env.DB, c.get("tdb").tenantId),
			loja: { nome: l.nome_fantasia || l.razao_social, cnpj: l.cnpj }, sefazIntervaloHoras: l.sefaz_dist_intervalo,
		});
	})
	.put("/config", requireGerente, async (c) => {
		const d = configComprasSchema.parse(await c.req.json());
		// tenants é a única tabela sem tenant_id: o id da loja vem da sessão
		await c.env.DB.prepare("UPDATE tenants SET compras_margem_bp = ?2, compras_dias_cobertura = ?3, compras_operador_custo = ?4 WHERE id = ?1")
			.bind(c.get("tdb").tenantId, Math.round(d.margemPct * 100), d.diasCobertura, d.operadorVeCusto ? 1 : 0)
			.run();
		if (d.sefazIntervaloHoras !== undefined) {
			// a próxima busca automática passa a contar do novo intervalo (desde a última busca, nunca no passado); 0 = sem busca automática
			const t = (await c.get("tdb").tenant<{ sefaz_dist_ultima: string | null; sefaz_dist_intervalo: number }>("sefaz_dist_ultima, sefaz_dist_intervalo"))!;
			if (t.sefaz_dist_intervalo !== d.sefazIntervaloHoras) {
				const base = t.sefaz_dist_ultima ? Date.parse(t.sefaz_dist_ultima) : Date.now();
				const proxima = d.sefazIntervaloHoras ? new Date(Math.max(base + d.sefazIntervaloHoras * 3600e3, Date.now())).toISOString() : null;
				await c.env.DB.prepare("UPDATE tenants SET sefaz_dist_intervalo = ?2, sefaz_dist_proxima = CASE WHEN sefaz_dist_ativo = 1 THEN ?3 ELSE sefaz_dist_proxima END WHERE id = ?1")
					.bind(c.get("tdb").tenantId, d.sefazIntervaloHoras, proxima)
					.run();
			}
		}
		return c.json({ ok: true });
	})
	.get("/resumo", async (c) => {
		const tdb = c.get("tdb");
		const hoje = hojeBrasilia();
		const [p, precos] = await Promise.all([
			tdb.first<{ abertos: number; atrasados: number; rascunhos: number }>(
				`SELECT SUM(status IN ('ENVIADO','PARCIAL')) AS abertos, SUM(status IN ('ENVIADO','PARCIAL') AND previsao IS NOT NULL AND previsao < ?2) AS atrasados,
				        SUM(status = 'RASCUNHO') AS rascunhos FROM compras_pedidos WHERE tenant_id = ?1`,
				hoje,
			),
			ehGerente(c) ? tdb.first<{ n: number }>("SELECT COUNT(*) AS n FROM products WHERE tenant_id = ?1 AND ativo = 1 AND preco_sugerido_cent IS NOT NULL") : null,
		]);
		return c.json({ abertos: p?.abertos ?? 0, atrasados: p?.atrasados ?? 0, rascunhos: p?.rascunhos ?? 0, precos: precos?.n ?? 0 });
	})

	// ----- fornecedores -----
	.get("/fornecedores", async (c) => {
		const fornecedores = await c.get("tdb").all(
			`SELECT f.*, (SELECT COUNT(*) FROM compras_produto_fornecedor pf WHERE pf.tenant_id = f.tenant_id AND pf.fornecedor_id = f.id) AS produtos,
			        (SELECT MAX(criado_em) FROM compras_recebimentos r WHERE r.tenant_id = f.tenant_id AND r.fornecedor_id = f.id) AS ultima_compra
			   FROM compras_fornecedores f WHERE f.tenant_id = ?1 ORDER BY f.ativo DESC, f.nome`,
		);
		return c.json({ fornecedores });
	})
	.post("/fornecedores", requireGerente, async (c) => {
		const d = fornecedorSchema.parse(await c.req.json());
		const id = uuid();
		try {
			await c.get("tdb").run(
				"INSERT INTO compras_fornecedores (tenant_id, id, documento, nome, contato, telefone, email, prazo_dias, condicao, obs, ativo) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11)",
				id, d.documento, d.nome, d.contato, d.telefone, d.email, d.prazoDias ?? null, d.condicao, d.obs, d.ativo ? 1 : 0,
			);
		} catch (e) {
			if (/UNIQUE/i.test(String(e))) throw new HTTPException(409, { message: "Já existe fornecedor com este CPF/CNPJ" });
			throw e;
		}
		return c.json({ id });
	})
	.put("/fornecedores/:id", requireGerente, async (c) => {
		const d = fornecedorSchema.parse(await c.req.json());
		try {
			const r = await c.get("tdb").run(
				"UPDATE compras_fornecedores SET documento = ?3, nome = ?4, contato = ?5, telefone = ?6, email = ?7, prazo_dias = ?8, condicao = ?9, obs = ?10, ativo = ?11 WHERE tenant_id = ?1 AND id = ?2",
				c.req.param("id"), d.documento, d.nome, d.contato, d.telefone, d.email, d.prazoDias ?? null, d.condicao, d.obs, d.ativo ? 1 : 0,
			);
			if (!r.meta.changes) throw new HTTPException(404, { message: "Fornecedor não encontrado" });
		} catch (e) {
			if (/UNIQUE/i.test(String(e))) throw new HTTPException(409, { message: "Já existe fornecedor com este CPF/CNPJ" });
			throw e;
		}
		return c.json({ ok: true });
	})
	/**
	 * Dados públicos da empresa pelo CNPJ (Receita Federal, via BrasilAPI; reserva: publica.cnpj.ws).
	 * Só o CNPJ do fornecedor sai daqui, nada da loja.
	 */
	.get("/cnpj/:cnpj", requireGerente, async (c) => {
		const cnpj = c.req.param("cnpj").replace(/\D/g, "");
		if (!cnpjValido(cnpj)) throw new HTTPException(400, { message: "CNPJ inválido: confira os números" });
		const ja = await c.get("tdb").first<{ id: string; nome: string }>("SELECT id, nome FROM compras_fornecedores WHERE tenant_id = ?1 AND documento = ?2", cnpj);
		const fontes: [string, (j: Record<string, unknown>) => DadosCnpj | null][] = [
			[`https://brasilapi.com.br/api/cnpj/v1/${cnpj}`, lerBrasilApi],
			[`https://publica.cnpj.ws/cnpj/${cnpj}`, lerCnpjWs],
		];
		let naoExiste = false;
		for (const [url, ler] of fontes) {
			try {
				const r = await fetch(url, { headers: { accept: "application/json", "user-agent": "pdv-compras/1.0" }, signal: AbortSignal.timeout(8000) });
				if (r.status === 404) { naoExiste = true; continue; }
				if (!r.ok) continue;
				const dados = ler((await r.json()) as Record<string, unknown>);
				if (dados) return c.json({ dados, jaCadastrado: ja });
			} catch {
				/* fonte fora do ar: tenta a próxima */
			}
		}
		if (naoExiste) throw new HTTPException(404, { message: "CNPJ não encontrado na Receita Federal" });
		throw new HTTPException(503, { message: "A consulta do CNPJ está fora do ar agora. Preencha à mão ou tente daqui a pouco." });
	})
	/** Produtos que o fornecedor vende (aprendidos nas compras) */
	.get("/fornecedores/:id/produtos", async (c) => {
		const linhas = await c.get("tdb").all<Record<string, unknown>>(
			`SELECT pf.product_id, p.descricao, p.unidade, pf.codigo_fornecedor, pf.fator, pf.ultimo_custo_cent, pf.ultima_compra_em
			   FROM compras_produto_fornecedor pf JOIN products p ON p.tenant_id = pf.tenant_id AND p.id = pf.product_id AND p.ativo = 1
			  WHERE pf.tenant_id = ?1 AND pf.fornecedor_id = ?2 ORDER BY p.descricao`,
			c.req.param("id"),
		);
		return c.json({ produtos: semCusto(linhas, await veCusto(c), ["ultimo_custo_cent"]) });
	})

	// ----- sugestão de compra -----
	.get("/sugestao", async (c) => {
		const tdb = c.get("tdb");
		const l = await loja(tdb);
		const cobertura = Math.min(Math.max(Number(c.req.query("cobertura")) || l.compras_dias_cobertura, 1), 365);
		const base = Math.min(Math.max(Number(c.req.query("base")) || 60, 7), 365);
		const fornecedorId = c.req.query("fornecedorId") || null;
		const desde = new Date(Date.now() - base * 86400e3).toISOString();
		const linhas = await tdb.all<{
			id: string; descricao: string; unidade: string; estoque_milesimos: number; estoque_minimo_milesimos: number | null; custo_cent: number | null;
			vendido: number | null; pendente: number | null; fornecedor_id: string | null; fornecedor_nome: string | null; fator: number | null; ultimo_custo_cent: number | null;
		}>(
			`SELECT p.id, p.descricao, p.unidade, p.estoque_milesimos, p.estoque_minimo_milesimos, p.custo_cent,
			        (SELECT -SUM(m.qtd_milesimos) FROM stock_moves m WHERE m.tenant_id = p.tenant_id AND m.product_id = p.id AND m.tipo IN ('VENDA','CANCELAMENTO') AND m.criado_em >= ?2) AS vendido,
			        (SELECT SUM(MAX(i.qtd_milesimos - i.recebido_milesimos, 0)) FROM compras_pedido_itens i JOIN compras_pedidos pe ON pe.tenant_id = i.tenant_id AND pe.id = i.pedido_id
			          WHERE i.tenant_id = p.tenant_id AND i.product_id = p.id AND pe.status IN ('RASCUNHO','ENVIADO','PARCIAL')) AS pendente,
			        pf.fornecedor_id, f.nome AS fornecedor_nome, pf.fator, pf.ultimo_custo_cent
			   FROM products p
			   LEFT JOIN compras_produto_fornecedor pf ON pf.tenant_id = p.tenant_id AND pf.product_id = p.id
			        AND pf.fornecedor_id = COALESCE(?3, (SELECT x.fornecedor_id FROM compras_produto_fornecedor x WHERE x.tenant_id = p.tenant_id AND x.product_id = p.id ORDER BY x.ultima_compra_em DESC LIMIT 1))
			   LEFT JOIN compras_fornecedores f ON f.tenant_id = pf.tenant_id AND f.id = pf.fornecedor_id
			  WHERE p.tenant_id = ?1 AND p.ativo = 1 AND p.estoque_milesimos IS NOT NULL
			    AND (?3 IS NULL OR pf.fornecedor_id IS NOT NULL)`,
			desde, fornecedorId,
		);
		const itens = linhas
			.map((p) => {
				const s = quantidadeSugerida({
					vendidoMilesimos: p.vendido ?? 0, diasBase: base, cobertura, minimoMilesimos: p.estoque_minimo_milesimos, estoqueMilesimos: p.estoque_milesimos,
					pendenteMilesimos: p.pendente ?? 0, inteiro: UNIDADES_INTEIRAS.has(p.unidade),
				});
				const fator = p.fator ?? 1;
				const qtd = fator > 1 ? Math.ceil(s.qtd / (fator * 1000)) * fator * 1000 : s.qtd;
				return {
					productId: p.id, descricao: p.descricao, unidade: p.unidade, estoque: p.estoque_milesimos, minimo: p.estoque_minimo_milesimos, vendido: p.vendido ?? 0,
					pendente: p.pendente ?? 0, porDia: Math.round(s.porDia), diasRestantes: s.diasRestantes == null ? null : Math.floor(s.diasRestantes), sugerido: qtd, fator,
					fornecedorId: p.fornecedor_id, fornecedorNome: p.fornecedor_nome, custo_cent: p.ultimo_custo_cent ?? p.custo_cent,
				};
			})
			.filter((i) => i.sugerido > 0)
			.sort((a, b) => (a.diasRestantes ?? 1e9) - (b.diasRestantes ?? 1e9) || a.descricao.localeCompare(b.descricao));
		return c.json({ cobertura, base, itens: semCusto(itens, await veCusto(c), ["custo_cent"]) });
	})

	// ----- pedidos -----
	.get("/pedidos", async (c) => {
		const status = c.req.query("status") || "";
		const fornecedorId = c.req.query("fornecedorId") || "";
		const pedidos = await c.get("tdb").all<Record<string, unknown>>(
			`SELECT pe.id, pe.numero, pe.status, pe.previsao, pe.total_cent, pe.criado_em, pe.enviado_em, pe.recebido_em, pe.fornecedor_id, f.nome AS fornecedor_nome,
			        (SELECT COUNT(*) FROM compras_pedido_itens i WHERE i.tenant_id = pe.tenant_id AND i.pedido_id = pe.id) AS itens
			   FROM compras_pedidos pe JOIN compras_fornecedores f ON f.tenant_id = pe.tenant_id AND f.id = pe.fornecedor_id
			  WHERE pe.tenant_id = ?1
			    AND (?2 = '' OR (?2 = 'ABERTOS' AND pe.status IN ('RASCUNHO','ENVIADO','PARCIAL')) OR pe.status = ?2)
			    AND (?3 = '' OR pe.fornecedor_id = ?3)
			  ORDER BY pe.numero DESC LIMIT 300`,
			status, fornecedorId,
		);
		return c.json({ pedidos: semCusto(pedidos, await veCusto(c), ["total_cent"]) });
	})
	.get("/pedidos/:id", async (c) => {
		const tdb = c.get("tdb");
		const p = await carregarPedido(tdb, c.req.param("id"));
		const [itens, fornecedor, recebimentos] = await Promise.all([
			itensPedido(tdb, p.id),
			tdb.first("SELECT * FROM compras_fornecedores WHERE tenant_id = ?1 AND id = ?2", p.fornecedor_id),
			tdb.all<Record<string, unknown>>("SELECT id, origem, numero_nota, total_cent, divergencias, user_nome, criado_em FROM compras_recebimentos WHERE tenant_id = ?1 AND pedido_id = ?2 ORDER BY criado_em", p.id),
		]);
		const ve = await veCusto(c);
		return c.json({
			pedido: semCusto([p as unknown as Record<string, unknown>], ve, ["total_cent", "frete_cent"])[0],
			itens: semCusto(itens, ve, ["custo_cent"]),
			fornecedor,
			recebimentos: semCusto(recebimentos, ve, ["total_cent"]),
		});
	})
	.post("/pedidos", async (c) => {
		const d = pedidoSchema.parse(await c.req.json());
		const tdb = c.get("tdb");
		const f = await tdb.first<{ prazo_dias: number | null; condicao: string | null }>("SELECT prazo_dias, condicao FROM compras_fornecedores WHERE tenant_id = ?1 AND id = ?2 AND ativo = 1", d.fornecedorId);
		if (!f) throw new HTTPException(404, { message: "Fornecedor não encontrado" });
		const podeCusto = await veCusto(c);
		const itens = await montarItens(tdb, d.itens, podeCusto);
		const frete = podeCusto ? d.freteCent : 0;
		const previsao = d.previsao ?? (f.prazo_dias != null ? somaDias(hojeBrasilia(), f.prazo_dias) : null);
		for (let tentativa = 0; tentativa < 4; tentativa++) {
			const id = uuid();
			const numero = await proximoNumero(tdb);
			try {
				await tdb.batch([
					tdb.prepare(
						"INSERT INTO compras_pedidos (tenant_id, id, numero, fornecedor_id, previsao, condicao, frete_cent, obs, total_cent, user_id) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10)",
						id, numero, d.fornecedorId, previsao, d.condicao ?? f.condicao, frete, d.obs, totalItens(itens) + frete, c.get("auth").userId,
					),
					...itens.map((i) =>
						tdb.prepare(
							"INSERT INTO compras_pedido_itens (tenant_id, pedido_id, seq, product_id, descricao, fator, qtd_milesimos, custo_cent) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)",
							id, i.seq, i.productId, i.descricao, i.fator, i.qtd, i.custo,
						),
					),
				]);
				return c.json({ id, numero });
			} catch (e) {
				if (!/UNIQUE/i.test(String(e))) throw e;
			}
		}
		throw new HTTPException(409, { message: "Não foi possível numerar o pedido. Tente de novo." });
	})
	.put("/pedidos/:id", async (c) => {
		const d = pedidoSchema.parse(await c.req.json());
		const tdb = c.get("tdb");
		const p = await carregarPedido(tdb, c.req.param("id"));
		if (p.status !== "RASCUNHO" && p.status !== "ENVIADO") throw new HTTPException(409, { message: "Só dá para alterar pedido em rascunho ou enviado (antes de receber)" });
		if (p.status === "ENVIADO") soGerente(c, "alterar um pedido já enviado");
		if (d.fornecedorId !== p.fornecedor_id) {
			const f = await tdb.first("SELECT 1 FROM compras_fornecedores WHERE tenant_id = ?1 AND id = ?2 AND ativo = 1", d.fornecedorId);
			if (!f) throw new HTTPException(404, { message: "Fornecedor não encontrado" });
		}
		const podeCusto = await veCusto(c);
		// operador sem custo: mantém o custo que já estava no pedido para o mesmo produto
		const antigos = new Map((await itensPedido(tdb, p.id)).map((i) => [i.product_id, i.custo_cent]));
		const itens = (await montarItens(tdb, d.itens, podeCusto)).map((i, k) => (podeCusto || d.itens[k].custoCent != null || !antigos.has(i.productId) ? i : { ...i, custo: antigos.get(i.productId)! }));
		const frete = podeCusto ? d.freteCent : p.frete_cent;
		await tdb.batch([
			tdb.prepare(
				"UPDATE compras_pedidos SET fornecedor_id = ?3, previsao = ?4, condicao = ?5, frete_cent = ?6, obs = ?7, total_cent = ?8, atualizado_em = ?9 WHERE tenant_id = ?1 AND id = ?2 AND status IN ('RASCUNHO','ENVIADO')",
				p.id, d.fornecedorId, d.previsao ?? null, d.condicao, frete, d.obs, totalItens(itens) + frete, agora(),
			),
			tdb.prepare("DELETE FROM compras_pedido_itens WHERE tenant_id = ?1 AND pedido_id = ?2", p.id),
			...itens.map((i) =>
				tdb.prepare(
					"INSERT INTO compras_pedido_itens (tenant_id, pedido_id, seq, product_id, descricao, fator, qtd_milesimos, custo_cent) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)",
					p.id, i.seq, i.productId, i.descricao, i.fator, i.qtd, i.custo,
				),
			),
		]);
		return c.json({ ok: true });
	})
	/** Marca como enviado ao fornecedor (o envio em si é pelo WhatsApp/impressão, na tela) */
	.post("/pedidos/:id/enviar", requireGerente, async (c) => {
		const tdb = c.get("tdb");
		const p = await carregarPedido(tdb, c.req.param("id"));
		if (p.status !== "RASCUNHO" && p.status !== "ENVIADO") throw new HTTPException(409, { message: "Este pedido não pode mais ser enviado" });
		await tdb.run("UPDATE compras_pedidos SET status = 'ENVIADO', enviado_em = COALESCE(enviado_em, ?3), atualizado_em = ?3 WHERE tenant_id = ?1 AND id = ?2", p.id, agora());
		return c.json({ ok: true });
	})
	.post("/pedidos/:id/cancelar", requireGerente, async (c) => {
		const { motivo } = z.object({ motivo: z.string().trim().max(200).default("") }).parse(await c.req.json().catch(() => ({})));
		const tdb = c.get("tdb");
		const p = await carregarPedido(tdb, c.req.param("id"));
		if (!PEDIDO_ABERTO.includes(p.status)) throw new HTTPException(409, { message: "Este pedido já foi encerrado" });
		await tdb.run("UPDATE compras_pedidos SET status = 'CANCELADO', cancelado_em = ?3, cancel_motivo = ?4, atualizado_em = ?3 WHERE tenant_id = ?1 AND id = ?2", p.id, agora(), motivo || null);
		return c.json({ ok: true });
	})
	/** Encerra um pedido recebido em parte (o que faltou não vem mais) */
	.post("/pedidos/:id/encerrar", requireGerente, async (c) => {
		const tdb = c.get("tdb");
		const p = await carregarPedido(tdb, c.req.param("id"));
		if (p.status !== "PARCIAL") throw new HTTPException(409, { message: "Só pedido recebido em parte pode ser encerrado" });
		await tdb.run("UPDATE compras_pedidos SET status = 'RECEBIDO', atualizado_em = ?3 WHERE tenant_id = ?1 AND id = ?2", p.id, agora());
		return c.json({ ok: true });
	})

	// ----- recebimento manual -----
	.get("/recebimentos", async (c) => {
		const linhas = await c.get("tdb").all<Record<string, unknown>>(
			`SELECT r.id, r.origem, r.numero_nota, r.nfe_chave, r.total_cent, r.divergencias, r.user_nome, r.criado_em, r.pedido_id, pe.numero AS pedido_numero, f.nome AS fornecedor_nome,
			        (SELECT COUNT(*) FROM compras_recebimento_itens i WHERE i.tenant_id = r.tenant_id AND i.recebimento_id = r.id) AS itens
			   FROM compras_recebimentos r
			   LEFT JOIN compras_pedidos pe ON pe.tenant_id = r.tenant_id AND pe.id = r.pedido_id
			   LEFT JOIN compras_fornecedores f ON f.tenant_id = r.tenant_id AND f.id = r.fornecedor_id
			  WHERE r.tenant_id = ?1 ORDER BY r.criado_em DESC LIMIT 200`,
		);
		return c.json({ recebimentos: semCusto(linhas, await veCusto(c), ["total_cent"]) });
	})
	.get("/recebimentos/:id", async (c) => {
		const tdb = c.get("tdb");
		const r = await tdb.first<Record<string, unknown>>(
			`SELECT r.*, pe.numero AS pedido_numero, f.nome AS fornecedor_nome FROM compras_recebimentos r
			   LEFT JOIN compras_pedidos pe ON pe.tenant_id = r.tenant_id AND pe.id = r.pedido_id
			   LEFT JOIN compras_fornecedores f ON f.tenant_id = r.tenant_id AND f.id = r.fornecedor_id
			  WHERE r.tenant_id = ?1 AND r.id = ?2`,
			c.req.param("id"),
		);
		if (!r) throw new HTTPException(404, { message: "Recebimento não encontrado" });
		const itens = await tdb.all<Record<string, unknown>>("SELECT seq, product_id, descricao, qtd_milesimos, custo_cent, custo_anterior, custo_medio FROM compras_recebimento_itens WHERE tenant_id = ?1 AND recebimento_id = ?2 ORDER BY seq", r.id);
		const ve = await veCusto(c);
		return c.json({ recebimento: semCusto([r], ve, ["itens_cent", "frete_cent", "total_cent"])[0], itens: semCusto(itens, ve, ["custo_cent", "custo_anterior", "custo_medio"]) });
	})
	.post("/recebimentos", async (c) => {
		const d = recebimentoSchema.parse(await c.req.json());
		const tdb = c.get("tdb");
		const auth = c.get("auth");
		const podeCusto = await veCusto(c);
		if (!d.pedidoId && !d.fornecedorId) throw new HTTPException(400, { message: "Escolha o pedido ou o fornecedor" });
		// custo: o informado (se pode ver custo), senão o do pedido, senão o custo atual do produto
		const doPedido = d.pedidoId ? new Map((await itensPedido(tdb, d.pedidoId)).map((i) => [i.product_id, i.custo_cent])) : new Map<string, number>();
		const prods = await produtos(tdb, d.itens.map((i) => i.productId));
		const itens: ItemEntrada[] = d.itens.map((i, k) => {
			const p = prods.get(i.productId);
			if (!p) throw new HTTPException(404, { message: `Produto do item ${k + 1} não encontrado` });
			const custo = podeCusto && i.custoCent != null ? i.custoCent : (doPedido.get(i.productId) ?? p.custo_cent ?? 0);
			return { productId: p.id, descricao: p.descricao, qtdMilesimos: i.qtdMilesimos, custoCent: custo };
		});
		const r = await entradaCompra(tdb, auth, {
			origem: "MANUAL", pedidoId: d.pedidoId, fornecedorId: d.fornecedorId, numeroNota: d.numeroNota, freteCent: podeCusto ? d.freteCent : 0, obs: d.obs, itens,
		});
		// contas a pagar (Financeiro, só gerente)
		let contasPagar = 0;
		if (d.parcelas.length && ehGerente(c) && (await modulosDaLoja(c.env.DB, tdb.tenantId)).includes("FINANCEIRO")) {
			const [cat, f] = await Promise.all([
				tdb.first<{ id: string }>("SELECT id FROM fin_categorias WHERE tenant_id = ?1 AND nome = 'Mercadorias (fornecedores)'"),
				r.fornecedorId ? tdb.first<{ nome: string; documento: string | null }>("SELECT nome, documento FROM compras_fornecedores WHERE tenant_id = ?1 AND id = ?2", r.fornecedorId) : null,
			]);
			const grupo = d.parcelas.length > 1 ? uuid() : null;
			const desc = `Compra${r.pedidoNumero ? ` · pedido ${r.pedidoNumero}` : ""}${d.numeroNota ? ` · NF ${d.numeroNota}` : ""}`;
			d.parcelas.forEach((p, k) => {
				r.stmts.push(
					tdb.prepare(
						`INSERT INTO fin_titulos (tenant_id, id, tipo, descricao, pessoa_nome, pessoa_doc, categoria_id, valor_cent, vencimento, parcela, parcelas, grupo_id, origem, origem_ref, obs, user_id)
						 VALUES (?1, ?2, 'PAGAR', ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, 'COMPRA', ?12, 'Lançada no recebimento da compra', ?13)`,
						uuid(), `${desc} · ${k + 1}/${d.parcelas.length}`.slice(0, 140), f?.nome ?? null, f?.documento ?? null, cat?.id ?? null, p.valorCent, p.vencimento,
						k + 1, d.parcelas.length, grupo, r.recebimentoId, auth.userId,
					),
				);
				contasPagar++;
			});
		}
		await tdb.batch(r.stmts);
		return c.json({
			ok: true, id: r.recebimentoId, contasPagar, divergencias: r.divergencias,
			precos: ehGerente(c) ? r.precos : [], ...(podeCusto ? { totalCent: r.totalCent } : {}),
		});
	})

	// ----- preços sugeridos (gerente) -----
	.get("/precos", requireGerente, async (c) => {
		const tdb = c.get("tdb");
		const l = await loja(tdb);
		const linhas = await tdb.all<{ id: string; descricao: string; unidade: string; preco_cent: number; custo_cent: number | null; margem_bp: number | null; preco_sugerido_cent: number; preco_sugerido_em: string }>(
			"SELECT id, descricao, unidade, preco_cent, custo_cent, margem_bp, preco_sugerido_cent, preco_sugerido_em FROM products WHERE tenant_id = ?1 AND ativo = 1 AND preco_sugerido_cent IS NOT NULL ORDER BY preco_sugerido_em DESC",
		);
		return c.json({
			margemPadraoPct: l.compras_margem_bp / 100,
			produtos: linhas.map((p) => ({ ...p, margemAtualPct: margemAtualBp(p.preco_cent, p.custo_cent) == null ? null : margemAtualBp(p.preco_cent, p.custo_cent)! / 100, margemPct: (p.margem_bp ?? l.compras_margem_bp) / 100 })),
		});
	})
	.post("/precos/aplicar", requireGerente, async (c) => {
		const d = z.object({ itens: z.array(z.object({ productId: z.string().min(1), precoCent: z.number().int().positive().optional() })).min(1).max(500) }).parse(await c.req.json());
		const tdb = c.get("tdb");
		await tdb.batch(
			d.itens.map((i) =>
				tdb.prepare(
					`UPDATE products SET preco_cent = COALESCE(?3, preco_sugerido_cent), preco_sugerido_cent = NULL, preco_sugerido_em = NULL, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')
					  WHERE tenant_id = ?1 AND id = ?2 AND (preco_sugerido_cent IS NOT NULL OR ?3 IS NOT NULL)`,
					i.productId, i.precoCent ?? null,
				),
			),
		);
		return c.json({ ok: true });
	})
	.post("/precos/descartar", requireGerente, async (c) => {
		const d = z.object({ ids: z.array(z.string().min(1)).min(1).max(500) }).parse(await c.req.json());
		await c.get("tdb").run(
			"UPDATE products SET preco_sugerido_cent = NULL, preco_sugerido_em = NULL WHERE tenant_id = ?1 AND id IN (SELECT value FROM json_each(?2))",
			JSON.stringify(d.ids),
		);
		return c.json({ ok: true });
	})
	/** Margem própria de um produto (NULL = padrão da loja) */
	.put("/margem/:productId", requireGerente, async (c) => {
		const d = z.object({ margemPct: z.number().min(0).max(1000).nullable() }).parse(await c.req.json());
		const r = await c.get("tdb").run("UPDATE products SET margem_bp = ?3 WHERE tenant_id = ?1 AND id = ?2", c.req.param("productId"), d.margemPct == null ? null : Math.round(d.margemPct * 100));
		if (!r.meta.changes) throw new HTTPException(404, { message: "Produto não encontrado" });
		return c.json({ ok: true });
	})

	// ----- relatório (gerente) -----
	.get("/relatorio", requireGerente, async (c) => {
		const tdb = c.get("tdb");
		const hoje = hojeBrasilia();
		const de = c.req.query("de") || `${hoje.slice(0, 8)}01`;
		const ate = c.req.query("ate") || hoje;
		const ini = new Date(`${de}T03:00:00Z`).toISOString();
		const fim = new Date(Date.parse(`${somaDias(ate, 1)}T03:00:00Z`)).toISOString();
		const l = await loja(tdb);
		const [tot, porFornecedor, produtosTop, atrasados, margemBaixa] = await Promise.all([
			tdb.first<{ qtd: number; total: number; frete: number }>("SELECT COUNT(*) AS qtd, COALESCE(SUM(total_cent), 0) AS total, COALESCE(SUM(frete_cent), 0) AS frete FROM compras_recebimentos WHERE tenant_id = ?1 AND criado_em >= ?2 AND criado_em < ?3", ini, fim),
			tdb.all(
				`SELECT COALESCE(f.nome, 'Sem fornecedor') AS fornecedor, COUNT(*) AS qtd, SUM(r.total_cent) AS total
				   FROM compras_recebimentos r LEFT JOIN compras_fornecedores f ON f.tenant_id = r.tenant_id AND f.id = r.fornecedor_id
				  WHERE r.tenant_id = ?1 AND r.criado_em >= ?2 AND r.criado_em < ?3 GROUP BY 1 ORDER BY total DESC LIMIT 20`,
				ini, fim,
			),
			tdb.all(
				`SELECT i.descricao, SUM(i.qtd_milesimos) AS qtd, SUM(CAST(ROUND(i.custo_cent * i.qtd_milesimos / 1000.0) AS INTEGER)) AS total
				   FROM compras_recebimento_itens i JOIN compras_recebimentos r ON r.tenant_id = i.tenant_id AND r.id = i.recebimento_id
				  WHERE i.tenant_id = ?1 AND r.criado_em >= ?2 AND r.criado_em < ?3 GROUP BY i.product_id ORDER BY total DESC LIMIT 20`,
				ini, fim,
			),
			tdb.all(
				`SELECT pe.id, pe.numero, pe.previsao, pe.status, f.nome AS fornecedor_nome, f.telefone FROM compras_pedidos pe JOIN compras_fornecedores f ON f.tenant_id = pe.tenant_id AND f.id = pe.fornecedor_id
				  WHERE pe.tenant_id = ?1 AND pe.status IN ('ENVIADO','PARCIAL') AND pe.previsao IS NOT NULL AND pe.previsao < ?2 ORDER BY pe.previsao`,
				hoje,
			),
			tdb.all<{ id: string; descricao: string; preco_cent: number; custo_cent: number; margem_bp: number | null }>(
				"SELECT id, descricao, preco_cent, custo_cent, margem_bp FROM products WHERE tenant_id = ?1 AND ativo = 1 AND custo_cent > 0 ORDER BY descricao",
			),
		]);
		const baixa = margemBaixa
			.map((p) => ({ id: p.id, descricao: p.descricao, preco_cent: p.preco_cent, custo_cent: p.custo_cent, margemPct: margemAtualBp(p.preco_cent, p.custo_cent)! / 100, desejadaPct: (p.margem_bp ?? l.compras_margem_bp) / 100 }))
			.filter((p) => p.margemPct < p.desejadaPct / 2)
			.sort((a, b) => a.margemPct - b.margemPct)
			.slice(0, 30);
		return c.json({ de, ate, recebimentos: tot?.qtd ?? 0, totalCent: tot?.total ?? 0, freteCent: tot?.frete ?? 0, porFornecedor, produtos: produtosTop, atrasados, margemBaixa: baixa });
	});
