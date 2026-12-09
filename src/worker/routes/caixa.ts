import { Hono } from "hono";
import { HTTPException } from "hono/http-exception";
import { z } from "zod";
import { uuid } from "../lib/crypto";
import type { TenantDb } from "../lib/tenant-db";
import type { AppEnv } from "../types";

/**
 * Caixa do operador: abertura com fundo de troco, sangria, suprimento e fechamento cego.
 * Cada operador tem o seu caixa (uma sessão aberta por usuário). As vendas sincronizadas
 * entram na sessão aberta de quem vendeu.
 */
export const FORMAS = ["DINHEIRO", "PIX", "DEBITO", "CREDITO"] as const;
type Forma = (typeof FORMAS)[number];
type Totais = Record<Forma, number>;

const cent = z.number().int().nonnegative().max(100_000_000);

interface Sessao { id: string; user_id: string; aberto_em: string; fechado_em: string | null; fundo_cent: number; contado_json: string | null; esperado_json: string | null; observacao: string | null }

async function sessaoAberta(tdb: TenantDb, userId: string) {
	return tdb.first<Sessao>("SELECT * FROM cash_sessions WHERE tenant_id = ?1 AND user_id = ?2 AND fechado_em IS NULL", userId);
}

/** Calcula o esperado de cada forma: vendas válidas da sessão (líquidas de troco) + fundo + suprimentos − sangrias. */
async function resumo(tdb: TenantDb, s: Sessao) {
	const [pags, movs, vendas, pend, receb, devs] = await Promise.all([
		tdb.all<{ forma: Forma; liquido: number }>(
			`SELECT p.forma, SUM(p.valor_cent - p.troco_cent) AS liquido
			   FROM sale_payments p JOIN sales v ON v.tenant_id = p.tenant_id AND v.id = p.sale_id
			  WHERE p.tenant_id = ?1 AND v.session_id = ?2 AND v.status NOT IN ('CANCELADA','CANCELANDO')
			  GROUP BY p.forma`,
			s.id,
		),
		tdb.all<{ id: string; tipo: string; valor_cent: number; motivo: string | null; em: string }>(
			"SELECT id, tipo, valor_cent, motivo, em FROM cash_movements WHERE tenant_id = ?1 AND session_id = ?2 ORDER BY em",
			s.id,
		),
		tdb.first<{ qtd: number; total: number; canceladas: number; fiscais: number; gerenciais: number }>(
			`SELECT COUNT(*) FILTER (WHERE status NOT IN ('CANCELADA','CANCELANDO')) AS qtd,
			        COALESCE(SUM(total_cent) FILTER (WHERE status NOT IN ('CANCELADA','CANCELANDO')), 0) AS total,
			        COUNT(*) FILTER (WHERE status IN ('CANCELADA','CANCELANDO')) AS canceladas,
			        COUNT(*) FILTER (WHERE status = 'AUTORIZADA') AS fiscais,
			        COUNT(*) FILTER (WHERE status = 'GERENCIAL_CONCLUIDA') AS gerenciais
			   FROM sales WHERE tenant_id = ?1 AND session_id = ?2`,
			s.id,
		),
		tdb.all<{ id: string; status: string; total_cent: number; pediu_nota: number }>(
			`SELECT id, status, total_cent, pediu_nota FROM sales
			  WHERE tenant_id = ?1 AND session_id = ?2
			    AND (status IN ('FISCAL_PENDENTE','FISCAL_PROCESSANDO','REJEITADA','CANCELANDO') OR (status = 'GERENCIAL_CONCLUIDA' AND pediu_nota = 1))`,
			s.id,
		),
		// Pagamentos de fiado recebidos neste caixa (valor_cent negativo no extrato do cliente)
		tdb.all<{ forma: Forma; total: number }>(
			"SELECT forma, -SUM(valor_cent) AS total FROM customer_moves WHERE tenant_id = ?1 AND session_id = ?2 AND tipo = 'PAGAMENTO' GROUP BY forma",
			s.id,
		),
		// Trocas/devoluções registradas neste caixa (dinheiro devolvido sai da gaveta)
		tdb.all<{ destino: string; total: number; qtd: number }>(
			"SELECT destino, SUM(total_cent) AS total, COUNT(*) AS qtd FROM devolucoes WHERE tenant_id = ?1 AND session_id = ?2 GROUP BY destino",
			s.id,
		),
	]);
	const devolucoes = Object.fromEntries(devs.map((d) => [d.destino, d.total])) as Record<string, number>;
	const devolvidoDinheiro = devolucoes.DINHEIRO ?? 0;
	const recebimentosFiado = Object.fromEntries(FORMAS.map((f) => [f, receb.find((r) => r.forma === f)?.total ?? 0])) as Totais;
	const vendasPorForma = Object.fromEntries(FORMAS.map((f) => [f, pags.find((p) => p.forma === f)?.liquido ?? 0])) as Totais;
	const sangrias = movs.filter((m) => m.tipo === "SANGRIA").reduce((a, m) => a + m.valor_cent, 0);
	const suprimentos = movs.filter((m) => m.tipo === "SUPRIMENTO").reduce((a, m) => a + m.valor_cent, 0);
	const esperado = Object.fromEntries(FORMAS.map((f) => [f, vendasPorForma[f] + recebimentosFiado[f]])) as Totais;
	esperado.DINHEIRO += s.fundo_cent + suprimentos - sangrias - devolvidoDinheiro;
	const fiado = pags.find((p) => (p.forma as string) === "FIADO")?.liquido ?? 0;
	const vale = pags.find((p) => (p.forma as string) === "VALE")?.liquido ?? 0;
	return { vendasPorForma, recebimentosFiado, fiado, vale, devolucoes, devolvidoDinheiro, esperado, sangrias, suprimentos, movimentos: movs, vendas: vendas!, pendencias: pend };
}

export const caixaRoutes = new Hono<AppEnv>()
	/**
	 * Caixa aberto do usuário. Fechamento cego: o operador não vê o valor esperado
	 * (só o gerente), para contar a gaveta sem saber quanto "deveria" ter.
	 */
	.get("/", async (c) => {
		const { userId, papel } = c.get("auth");
		const tdb = c.get("tdb");
		const s = await sessaoAberta(tdb, userId);
		if (!s) return c.json({ caixa: null });
		const r = await resumo(tdb, s);
		const gerente = papel === "GERENTE";
		return c.json({
			caixa: {
				id: s.id, abertoEm: s.aberto_em, fundoCent: s.fundo_cent,
				qtdVendas: r.vendas.qtd, movimentos: r.movimentos,
				...(gerente ? { totalVendas: r.vendas.total, vendasPorForma: r.vendasPorForma, recebimentosFiado: r.recebimentosFiado, fiado: r.fiado, vale: r.vale, devolucoes: r.devolucoes, esperado: r.esperado } : {}),
			},
		});
	})

	.post("/abrir", async (c) => {
		const { fundoCent } = z.object({ fundoCent: cent }).parse(await c.req.json());
		const { userId } = c.get("auth");
		const tdb = c.get("tdb");
		if (await sessaoAberta(tdb, userId)) throw new HTTPException(409, { message: "Você já tem um caixa aberto" });
		const id = uuid();
		await tdb.batch([
			tdb.prepare("INSERT INTO cash_sessions (tenant_id, id, user_id, fundo_cent) VALUES (?1, ?2, ?3, ?4)", id, userId, fundoCent),
			tdb.prepare("INSERT INTO audit_log (tenant_id, id, user_id, acao, alvo, dados_json) VALUES (?1, ?2, ?3, 'CAIXA_ABERTO', ?4, ?5)", uuid(), userId, id, JSON.stringify({ fundoCent })),
		]);
		return c.json({ ok: true, id }, 201);
	})

	/** Sangria (retirada) ou suprimento (reforço de troco). */
	.post("/movimento", async (c) => {
		const m = z
			.object({ tipo: z.enum(["SANGRIA", "SUPRIMENTO"]), valorCent: cent.min(1, "Informe o valor"), motivo: z.string().trim().max(120).optional() })
			.parse(await c.req.json());
		const { userId } = c.get("auth");
		const tdb = c.get("tdb");
		const s = await sessaoAberta(tdb, userId);
		if (!s) throw new HTTPException(409, { message: "Abra o caixa antes" });
		if (m.tipo === "SANGRIA") {
			const { esperado } = await resumo(tdb, s);
			if (m.valorCent > esperado.DINHEIRO) throw new HTTPException(422, { message: "Sangria maior que o dinheiro que deveria haver na gaveta" });
		}
		const id = uuid();
		await tdb.batch([
			tdb.prepare(
				"INSERT INTO cash_movements (tenant_id, id, session_id, tipo, valor_cent, motivo, user_id) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
				id, s.id, m.tipo, m.valorCent, m.motivo ?? null, userId,
			),
			tdb.prepare("INSERT INTO audit_log (tenant_id, id, user_id, acao, alvo, dados_json) VALUES (?1, ?2, ?3, ?4, ?5, ?6)", uuid(), userId, m.tipo, s.id, JSON.stringify(m)),
		]);
		return c.json({ ok: true, id }, 201);
	})

	/** Fechamento cego: recebe o que foi contado, calcula o esperado e grava as diferenças. */
	.post("/fechar", async (c) => {
		const b = z
			.object({ contado: z.object({ DINHEIRO: cent, PIX: cent, DEBITO: cent, CREDITO: cent }), observacao: z.string().trim().max(255).optional() })
			.parse(await c.req.json());
		const { userId, nome } = c.get("auth");
		const tdb = c.get("tdb");
		const s = await sessaoAberta(tdb, userId);
		if (!s) throw new HTTPException(409, { message: "Nenhum caixa aberto" });
		const r = await resumo(tdb, s);
		const diferenca = Object.fromEntries(FORMAS.map((f) => [f, b.contado[f] - r.esperado[f]])) as Totais;
		const fechadoEm = new Date().toISOString();
		const res = await tdb.batch([
			tdb.prepare(
				"UPDATE cash_sessions SET fechado_em = ?3, contado_json = ?4, esperado_json = ?5, observacao = ?6 WHERE tenant_id = ?1 AND id = ?2 AND fechado_em IS NULL",
				s.id, fechadoEm, JSON.stringify(b.contado), JSON.stringify(r.esperado), b.observacao ?? null,
			),
			tdb.prepare(
				"INSERT INTO audit_log (tenant_id, id, user_id, acao, alvo, dados_json) VALUES (?1, ?2, ?3, 'CAIXA_FECHADO', ?4, ?5)",
				uuid(), userId, s.id, JSON.stringify({ contado: b.contado, esperado: r.esperado, diferenca }),
			),
		]);
		if (!res[0].meta.changes) throw new HTTPException(409, { message: "Este caixa já foi fechado" });
		return c.json({
			ok: true,
			relatorio: {
				id: s.id, operador: nome, abertoEm: s.aberto_em, fechadoEm, fundoCent: s.fundo_cent,
				vendas: r.vendas, vendasPorForma: r.vendasPorForma, recebimentosFiado: r.recebimentosFiado, fiado: r.fiado, vale: r.vale, devolucoes: r.devolucoes, sangrias: r.sangrias, suprimentos: r.suprimentos,
				esperado: r.esperado, contado: b.contado, diferenca, pendencias: r.pendencias, observacao: b.observacao ?? null,
			},
		});
	});
