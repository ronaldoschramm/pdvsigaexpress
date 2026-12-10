import { Hono } from "hono";
import { HTTPException } from "hono/http-exception";
import { z } from "zod";
import type { AppEnv } from "../types";
import { requireGerente } from "../middleware/auth";
import { uuid } from "../lib/crypto";
import type { TenantDb } from "../lib/tenant-db";
import { comRestante, dataValida, diasPara, hojeBrasilia, restantes, type Remessa } from "../lib/validade";

/**
 * Controle de validade por remessa (todos os planos, gerente). As remessas nascem na entrada de mercadoria
 * (manual, NF-e de compra, recebimento do Compras) ou informadas aqui para o que já está na prateleira.
 */

const data = z.string().refine(dataValida, "Data de validade inválida");
export const validadeOpcional = data.optional().nullable();

/** Comando que registra a remessa (vai no mesmo lote da entrada do estoque). */
export function stmtValidade(
	tdb: TenantDb,
	x: { productId: string; validade: string; qtdMilesimos: number; origem: "ENTRADA" | "NFE" | "COMPRA" | "INFORMADA"; ref?: string | null; lote?: string | null; userId: string },
) {
	return tdb.prepare(
		"INSERT INTO validades (tenant_id, id, product_id, validade, qtd_milesimos, origem, ref, lote, user_id) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)",
		uuid(), x.productId, x.validade, x.qtdMilesimos, x.origem, x.ref ?? null, x.lote ?? null, x.userId,
	);
}

/**
 * Remessas que contam no cálculo do que resta: as da lista e as tiradas da lista sem perda (continuam "donas" da
 * mercadoria delas, senão o estoque voltaria para uma remessa mais antiga que já tinha acabado).
 */
const OCUPA = "(v.baixada_em IS NULL OR COALESCE(v.baixa_milesimos, 0) = 0)";

type Linha = Remessa & { baixada_em: string | null; lote: string | null; origem: string; descricao: string; codigo: string | null; ean: string | null; unidade: string; preco_cent: number; custo_cent: number | null; estoque_milesimos: number | null };

/** Remessas que ainda têm mercadoria (restante > 0), da que vence primeiro para a última. */
export async function remessasAtivas(tdb: TenantDb, productId?: string) {
	const linhas = await tdb.all<Linha>(
		`SELECT v.id, v.product_id, v.validade, v.qtd_milesimos, v.criado_em, v.baixada_em, v.lote, v.origem,
		        p.descricao, p.codigo, p.ean, p.unidade, p.preco_cent, p.custo_cent, p.estoque_milesimos
		   FROM validades v JOIN products p ON p.tenant_id = v.tenant_id AND p.id = v.product_id AND p.ativo = 1
		  WHERE v.tenant_id = ?1 AND ${OCUPA} AND (?2 IS NULL OR v.product_id = ?2)`,
		productId ?? null,
	);
	const estoques = new Map(linhas.map((l) => [l.product_id, l.estoque_milesimos]));
	const hoje = hojeBrasilia();
	return comRestante(linhas, estoques)
		.filter((r) => r.restante > 0 && !r.baixada_em)
		.map((r) => ({ ...r, dias: diasPara(r.validade, hoje) }))
		.sort((a, b) => a.validade.localeCompare(b.validade) || a.descricao.localeCompare(b.descricao));
}

/** Para o Painel: produtos com mercadoria vencida e vencendo nos próximos 7 dias. */
export async function resumoValidade(tdb: TenantDb) {
	const rs = await remessasAtivas(tdb);
	return {
		vencidos: new Set(rs.filter((r) => r.dias < 0).map((r) => r.product_id)).size,
		vencendo: new Set(rs.filter((r) => r.dias >= 0 && r.dias <= 7).map((r) => r.product_id)).size,
	};
}

export const validadeRoutes = new Hono<AppEnv>()
	.use("/*", requireGerente)

	.get("/", async (c) => {
		const tdb = c.get("tdb");
		const [remessas, perdas] = await Promise.all([
			remessasAtivas(tdb),
			tdb.first<{ qtd: number; valor: number }>(
				`SELECT COUNT(*) AS qtd, COALESCE(SUM(v.baixa_milesimos * COALESCE(p.custo_cent, 0)), 0) / 1000 AS valor
				   FROM validades v LEFT JOIN products p ON p.tenant_id = v.tenant_id AND p.id = v.product_id
				  WHERE v.tenant_id = ?1 AND v.baixa_milesimos > 0 AND v.baixada_em >= ?2`,
				new Date(Date.now() - 30 * 864e5).toISOString(),
			),
		]);
		return c.json({ hoje: hojeBrasilia(), remessas, perdas30: { remessas: perdas?.qtd ?? 0, custoCent: Math.round(perdas?.valor ?? 0) } });
	})

	.get("/resumo", async (c) => c.json(await resumoValidade(c.get("tdb"))))

	/** Informa a validade do que já está na prateleira (não mexe no estoque). Sem quantidade = o estoque atual todo. */
	.post("/", async (c) => {
		const d = z
			.object({ productId: z.string().min(1), validade: data, qtdMilesimos: z.number().int().positive().max(1_000_000_000).optional(), lote: z.string().trim().max(60).optional().nullable() })
			.parse(await c.req.json());
		const tdb = c.get("tdb");
		const p = await tdb.first<{ estoque_milesimos: number | null }>("SELECT estoque_milesimos FROM products WHERE tenant_id = ?1 AND id = ?2 AND ativo = 1", d.productId);
		if (!p) throw new HTTPException(404, { message: "Produto não encontrado" });
		const qtd = d.qtdMilesimos ?? p.estoque_milesimos ?? 0;
		if (qtd <= 0) throw new HTTPException(400, { message: "Informe a quantidade com esta validade (o produto está sem estoque)" });
		const id = uuid();
		await tdb.run(
			"INSERT INTO validades (tenant_id, id, product_id, validade, qtd_milesimos, origem, lote, user_id) VALUES (?1, ?2, ?3, ?4, ?5, 'INFORMADA', ?6, ?7)",
			id, d.productId, d.validade, qtd, d.lote || null, c.get("auth").userId,
		);
		return c.json({ ok: true, id });
	})

	/** Corrige a data (ou o lote) de uma remessa. */
	.put("/:id", async (c) => {
		const d = z.object({ validade: data, lote: z.string().trim().max(60).optional().nullable() }).parse(await c.req.json());
		const r = await c.get("tdb").run(
			"UPDATE validades SET validade = ?3, lote = COALESCE(?4, lote) WHERE tenant_id = ?1 AND id = ?2 AND baixada_em IS NULL",
			c.req.param("id"), d.validade, d.lote === undefined ? null : d.lote,
		);
		if (!r.meta.changes) throw new HTTPException(404, { message: "Remessa não encontrada" });
		return c.json({ ok: true });
	})

	/**
	 * Tira a remessa da lista. perda = true: o que resta dela sai do estoque como perda por vencimento
	 * (fica no histórico do produto); perda = false: só tira da lista (já foi devolvida, vendida, era engano).
	 */
	.post("/:id/baixar", async (c) => {
		const d = z.object({ perda: z.boolean() }).parse(await c.req.json());
		const tdb = c.get("tdb");
		const id = c.req.param("id");
		const v = await tdb.first<Remessa & { estoque_milesimos: number | null; descricao: string }>(
			`SELECT v.id, v.product_id, v.validade, v.qtd_milesimos, v.criado_em, p.estoque_milesimos, p.descricao
			   FROM validades v JOIN products p ON p.tenant_id = v.tenant_id AND p.id = v.product_id
			  WHERE v.tenant_id = ?1 AND v.id = ?2 AND v.baixada_em IS NULL`,
			id,
		);
		if (!v) throw new HTTPException(404, { message: "Remessa não encontrada (já foi baixada?)" });
		const irmas = await tdb.all<Remessa>(`SELECT id, product_id, validade, qtd_milesimos, criado_em FROM validades v WHERE tenant_id = ?1 AND product_id = ?2 AND ${OCUPA}`, v.product_id);
		const resta = restantes(v.estoque_milesimos, irmas).find((r) => r.id === id)?.restante ?? 0;
		const perda = d.perda && v.estoque_milesimos !== null ? resta : 0;
		const stmts = [
			tdb.prepare(
				// tirada sem perda: guarda só o que restava (é isso que ela continua ocupando no cálculo)
				"UPDATE validades SET baixada_em = strftime('%Y-%m-%dT%H:%M:%fZ','now'), baixa_milesimos = ?3, qtd_milesimos = CASE WHEN ?3 = 0 THEN ?4 ELSE qtd_milesimos END WHERE tenant_id = ?1 AND id = ?2 AND baixada_em IS NULL",
				id, perda, resta,
			),
		];
		if (perda > 0) {
			const [a, m, dd] = v.validade.split("-");
			stmts.push(
				tdb.prepare(
					"INSERT INTO stock_moves (tenant_id, id, product_id, tipo, qtd_milesimos, ref, motivo, user_id) SELECT ?1, ?2, ?3, 'PERDA', ?4, ?5, ?6, ?7 FROM validades WHERE tenant_id = ?1 AND id = ?5 AND changes() > 0",
					uuid(), v.product_id, -perda, id, `Perda por vencimento (validade ${dd}/${m}/${a})`, c.get("auth").userId,
				),
				tdb.prepare(
					"UPDATE products SET estoque_milesimos = estoque_milesimos - ?3 WHERE tenant_id = ?1 AND id = ?2 AND estoque_milesimos IS NOT NULL AND EXISTS (SELECT 1 FROM stock_moves WHERE tenant_id = ?1 AND product_id = ?2 AND ref = ?4 AND tipo = 'PERDA')",
					v.product_id, perda, id,
				),
			);
		}
		await tdb.batch(stmts);
		return c.json({ ok: true, perdaMilesimos: perda });
	});
