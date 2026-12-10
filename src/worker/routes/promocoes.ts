import { Hono } from "hono";
import { HTTPException } from "hono/http-exception";
import { z } from "zod";
import type { AppEnv } from "../types";
import { uuid } from "../lib/crypto";
import { requireGerente } from "../middleware/auth";
import type { TenantDb } from "../lib/tenant-db";
import { TIPOS_PROMOCAO, validarPromocao, type Promocao } from "../lib/promocoes";

/**
 * Promoções do caixa (todos os planos). O gerente cria em Produtos › Promoções; o caixa baixa a lista
 * (GET /caixa), guarda no aparelho e aplica sozinho, mesmo sem internet. Montado em /api/promocoes.
 */
const hhmm = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, "Horário inválido").nullable().optional();
const dia = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Data inválida").nullable().optional();

const corpo = z.object({
	nome: z.string().trim().min(1, "Dê um nome à promoção").max(80),
	tipo: z.enum(TIPOS_PROMOCAO as [string, ...string[]]),
	ativo: z.boolean().default(true),
	inicio: dia,
	fim: dia,
	dias: z.array(z.number().int().min(0).max(6)).max(7).nullable().optional(),
	horaIni: hhmm,
	horaFim: hhmm,
	produtos: z.array(z.string().min(1)).max(500).default([]),
	precoCent: z.number().int().min(1).nullable().optional(),
	leve: z.number().int().min(2).max(100).nullable().optional(),
	pague: z.number().int().min(1).max(99).nullable().optional(),
	faixas: z.array(z.object({ qtd: z.number().int().min(2).max(100000), precoCent: z.number().int().min(1) })).max(10).nullable().optional(),
	pctBp: z.number().int().min(1).max(5000).nullable().optional(),
	formas: z.array(z.enum(["DINHEIRO", "PIX", "DEBITO", "CREDITO", "FIADO", "VALE"])).max(6).nullable().optional(),
});

interface Linha {
	id: string; nome: string; tipo: string; ativo: number; excluida: number; inicio: string | null; fim: string | null; dias: string | null;
	hora_ini: string | null; hora_fim: string | null; produtos: string; params: string; criado_em: string; atualizado_em: string;
}

export function deLinha(r: Linha): Promocao & { excluida: boolean } {
	const params = JSON.parse(r.params || "{}") as Partial<Promocao>;
	return {
		id: r.id, nome: r.nome, tipo: r.tipo as Promocao["tipo"], ativo: !!r.ativo && !r.excluida, excluida: !!r.excluida,
		inicio: r.inicio, fim: r.fim, dias: r.dias ? (JSON.parse(r.dias) as number[]) : null, horaIni: r.hora_ini, horaFim: r.hora_fim,
		produtos: JSON.parse(r.produtos || "[]") as string[],
		precoCent: params.precoCent ?? null, leve: params.leve ?? null, pague: params.pague ?? null, faixas: params.faixas ?? null,
		pctBp: params.pctBp ?? null, formas: params.formas ?? null,
	};
}

/** Promoções da loja. `todas`: inclui as excluídas (para conferir vendas feitas sem internet). */
export async function carregarPromocoes(tdb: TenantDb, todas = false) {
	const rows = await tdb.all<Linha>(`SELECT * FROM promocoes WHERE tenant_id = ?1 ${todas ? "" : "AND excluida = 0"} ORDER BY criado_em DESC`);
	return rows.map(deLinha);
}

function normalizar(b: z.infer<typeof corpo>) {
	const p = {
		nome: b.nome, tipo: b.tipo as Promocao["tipo"], inicio: b.inicio || null, fim: b.fim || null,
		dias: b.dias?.length && b.dias.length < 7 ? [...new Set(b.dias)].sort() : null,
		horaIni: b.horaIni || null, horaFim: b.horaFim || null,
		produtos: b.tipo === "PAGAMENTO" ? [] : [...new Set(b.produtos)],
		precoCent: b.tipo === "PRECO" ? (b.precoCent ?? null) : null,
		leve: b.tipo === "LEVE_PAGUE" ? (b.leve ?? null) : null,
		pague: b.tipo === "LEVE_PAGUE" ? (b.pague ?? null) : null,
		faixas: b.tipo === "QUANTIDADE" ? (b.faixas ?? null) : null,
		pctBp: b.tipo === "PAGAMENTO" ? (b.pctBp ?? null) : null,
		formas: b.tipo === "PAGAMENTO" ? (b.formas ?? null) : null,
	};
	const erro = validarPromocao(p);
	if (erro) throw new HTTPException(400, { message: erro });
	return p;
}

async function conferirProdutos(tdb: TenantDb, p: ReturnType<typeof normalizar>) {
	if (!p.produtos.length) return;
	const rows = await tdb.all<{ id: string; preco_cent: number; descricao: string }>(
		"SELECT id, preco_cent, descricao FROM products WHERE tenant_id = ?1 AND id IN (SELECT value FROM json_each(?2))",
		JSON.stringify(p.produtos),
	);
	if (rows.length !== p.produtos.length) throw new HTTPException(400, { message: "Produto não encontrado nesta loja" });
	if (p.tipo === "PRECO") {
		const caro = rows.find((r) => (p.precoCent ?? 0) >= r.preco_cent);
		if (caro) throw new HTTPException(400, { message: `O preço promocional precisa ser menor que o preço normal de "${caro.descricao}" (${(caro.preco_cent / 100).toFixed(2).replace(".", ",")})` });
	}
}

const paramsJson = (p: ReturnType<typeof normalizar>) =>
	JSON.stringify(
		p.tipo === "PRECO" ? { precoCent: p.precoCent } : p.tipo === "LEVE_PAGUE" ? { leve: p.leve, pague: p.pague } : p.tipo === "QUANTIDADE" ? { faixas: p.faixas } : { pctBp: p.pctBp, formas: p.formas },
	);

export const promocoesRoutes = new Hono<AppEnv>()
	/** Para o caixa: promoções ativas (o aparelho guarda e confere data/hora sozinho). */
	.get("/caixa", async (c) => {
		const lista = (await carregarPromocoes(c.get("tdb"))).filter((p) => p.ativo);
		return c.json({ promocoes: lista, agora: new Date().toISOString() });
	})
	.get("/", requireGerente, async (c) => {
		const tdb = c.get("tdb");
		const lista = await carregarPromocoes(tdb);
		const usos = await tdb.all<{ promocao_id: string; vendas: number; desconto: number }>(
			`SELECT promocao_id, COUNT(DISTINCT sale_id) AS vendas, SUM(desconto_promo_cent) AS desconto FROM (
			   SELECT i.promocao_id, i.sale_id, i.desconto_promo_cent FROM sale_items i JOIN sales s ON s.tenant_id = i.tenant_id AND s.id = i.sale_id
			    WHERE i.tenant_id = ?1 AND i.promocao_id IS NOT NULL AND s.status NOT IN ('CANCELADA','CANCELANDO')
			   UNION ALL
			   SELECT promocao_id, id, desconto_promo_cent FROM sales WHERE tenant_id = ?1 AND promocao_id IS NOT NULL AND status NOT IN ('CANCELADA','CANCELANDO')
			 ) GROUP BY promocao_id`,
		);
		const porId = new Map(usos.map((u) => [u.promocao_id, u]));
		return c.json({ promocoes: lista.map((p) => ({ ...p, vendas: porId.get(p.id)?.vendas ?? 0, descontoCent: porId.get(p.id)?.desconto ?? 0 })) });
	})
	.post("/", requireGerente, async (c) => {
		const tdb = c.get("tdb");
		const b = corpo.parse(await c.req.json());
		const p = normalizar(b);
		await conferirProdutos(tdb, p);
		const id = uuid();
		await tdb.run(
			`INSERT INTO promocoes (tenant_id, id, nome, tipo, ativo, inicio, fim, dias, hora_ini, hora_fim, produtos, params)
			 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12)`,
			id, p.nome, p.tipo, b.ativo ? 1 : 0, p.inicio, p.fim, p.dias ? JSON.stringify(p.dias) : null, p.horaIni, p.horaFim, JSON.stringify(p.produtos), paramsJson(p),
		);
		return c.json({ id }, 201);
	})
	.put("/:id", requireGerente, async (c) => {
		const tdb = c.get("tdb");
		const b = corpo.parse(await c.req.json());
		const p = normalizar(b);
		await conferirProdutos(tdb, p);
		const r = await tdb.run(
			`UPDATE promocoes SET nome = ?3, tipo = ?4, ativo = ?5, inicio = ?6, fim = ?7, dias = ?8, hora_ini = ?9, hora_fim = ?10, produtos = ?11, params = ?12,
			        atualizado_em = strftime('%Y-%m-%dT%H:%M:%fZ','now')
			  WHERE tenant_id = ?1 AND id = ?2 AND excluida = 0`,
			c.req.param("id"), p.nome, p.tipo, b.ativo ? 1 : 0, p.inicio, p.fim, p.dias ? JSON.stringify(p.dias) : null, p.horaIni, p.horaFim, JSON.stringify(p.produtos), paramsJson(p),
		);
		if (!r.meta.changes) throw new HTTPException(404, { message: "Promoção não encontrada" });
		return c.json({ ok: true });
	})
	/** Liga/desliga sem mexer no resto. */
	.post("/:id/ativo", requireGerente, async (c) => {
		const { ativo } = z.object({ ativo: z.boolean() }).parse(await c.req.json());
		const r = await c.get("tdb").run(
			"UPDATE promocoes SET ativo = ?3, atualizado_em = strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE tenant_id = ?1 AND id = ?2 AND excluida = 0",
			c.req.param("id"), ativo ? 1 : 0,
		);
		if (!r.meta.changes) throw new HTTPException(404, { message: "Promoção não encontrada" });
		return c.json({ ok: true });
	})
	.delete("/:id", requireGerente, async (c) => {
		const r = await c.get("tdb").run(
			"UPDATE promocoes SET excluida = 1, ativo = 0, atualizado_em = strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE tenant_id = ?1 AND id = ?2 AND excluida = 0",
			c.req.param("id"),
		);
		if (!r.meta.changes) throw new HTTPException(404, { message: "Promoção não encontrada" });
		return c.json({ ok: true });
	})
	/** Relatório: quanto cada promoção vendeu e deu de desconto no período. */
	.get("/relatorio", requireGerente, async (c) => {
		const q = z.object({ de: z.string().regex(/^\d{4}-\d{2}-\d{2}$/), ate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/) }).parse(c.req.query());
		const tdb = c.get("tdb");
		// Período em horário de Brasília
		const ini = new Date(Date.parse(`${q.de}T03:00:00Z`)).toISOString();
		const fim = new Date(Date.parse(`${q.ate}T03:00:00Z`) + 86400e3).toISOString();
		const itens = await tdb.all<{ promocao_id: string; vendas: number; qtd: number; bruto: number; desconto: number }>(
			`SELECT i.promocao_id, COUNT(DISTINCT i.sale_id) AS vendas, SUM(i.qtd_milesimos) AS qtd,
			        SUM(ROUND(i.preco_cent * i.qtd_milesimos / 1000.0)) AS bruto, SUM(i.desconto_promo_cent) AS desconto
			   FROM sale_items i JOIN sales s ON s.tenant_id = i.tenant_id AND s.id = i.sale_id
			  WHERE i.tenant_id = ?1 AND i.promocao_id IS NOT NULL AND s.status NOT IN ('CANCELADA','CANCELANDO') AND s.criado_em >= ?2 AND s.criado_em < ?3
			  GROUP BY i.promocao_id`,
			ini, fim,
		);
		const pagto = await tdb.all<{ promocao_id: string; vendas: number; bruto: number; desconto: number }>(
			`SELECT promocao_id, COUNT(*) AS vendas, SUM(total_cent + desconto_promo_cent) AS bruto, SUM(desconto_promo_cent) AS desconto
			   FROM sales WHERE tenant_id = ?1 AND promocao_id IS NOT NULL AND status NOT IN ('CANCELADA','CANCELANDO') AND criado_em >= ?2 AND criado_em < ?3
			  GROUP BY promocao_id`,
			ini, fim,
		);
		const nomes = new Map((await carregarPromocoes(tdb, true)).map((p) => [p.id, p]));
		const linhas = [...itens.map((r) => ({ ...r })), ...pagto.map((r) => ({ ...r, qtd: null as number | null }))].map((r) => {
			const p = nomes.get(r.promocao_id);
			return { id: r.promocao_id, nome: p?.nome ?? "(promoção removida)", tipo: p?.tipo ?? null, excluida: p?.excluida ?? true, vendas: r.vendas, qtdMilesimos: r.qtd, brutoCent: r.bruto, descontoCent: r.desconto };
		});
		linhas.sort((a, b) => b.descontoCent - a.descontoCent);
		return c.json({ linhas, totalDescontoCent: linhas.reduce((a, l) => a + l.descontoCent, 0) });
	});
