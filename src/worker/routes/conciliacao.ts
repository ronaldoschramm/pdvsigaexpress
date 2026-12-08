import { Hono } from "hono";
import { HTTPException } from "hono/http-exception";
import { z } from "zod";
import type { AppEnv } from "../types";
import { requireGerente } from "../middleware/auth";
import { requireModulo } from "../lib/modulos";
import { uuid } from "../lib/crypto";
import { somaDias } from "../lib/cobranca";
import type { TenantDb } from "../lib/tenant-db";
import { lerOfx } from "../lib/ofx";
import { paresAutomaticos, sugestoes, type Lancamento } from "../lib/conciliacao";
import { baixar, cancelarCobrancas, COLS_TITULO, titulo, type Titulo } from "./financeiro";

/**
 * Conciliação bancária (adicional Financeiro): importa o extrato OFX de uma conta e casa cada linha
 * do banco com um lançamento do sistema, uma conta a pagar/receber ou um lançamento novo.
 * Montado em /api/financeiro/conciliacao.
 */

type LinhaExtrato = {
	id: string; conta_id: string; data: string; valor_cent: number; descricao: string; tipo_banco: string | null;
	status: string; movimento_id: string | null; criou_movimento: number;
};
const COLS = "id, conta_id, data, valor_cent, descricao, tipo_banco, status, movimento_id, criou_movimento";

async function conta(tdb: TenantDb, id: string) {
	const c = await tdb.first<{ id: string; nome: string }>("SELECT id, nome FROM fin_contas WHERE tenant_id = ?1 AND id = ?2", id);
	if (!c) throw new HTTPException(404, { message: "Conta (caixa/banco) não encontrada" });
	return c;
}

async function linha(tdb: TenantDb, id: string) {
	const l = await tdb.first<LinhaExtrato>(`SELECT ${COLS} FROM fin_extrato WHERE tenant_id = ?1 AND id = ?2`, id);
	if (!l) throw new HTTPException(404, { message: "Linha do extrato não encontrada" });
	return l;
}

const exigirPendente = (l: LinhaExtrato) => {
	if (l.status !== "PENDENTE") throw new HTTPException(409, { message: "Esta linha já foi conciliada ou ignorada. Use Desfazer antes." });
};

/** Lançamento apagado ou estornado: a linha do banco volta a ficar pendente. */
const soltarOrfas = (tdb: TenantDb) =>
	tdb.run(
		`UPDATE fin_extrato SET status = 'PENDENTE', movimento_id = NULL, criou_movimento = 0
		  WHERE tenant_id = ?1 AND movimento_id IS NOT NULL
		    AND NOT EXISTS (SELECT 1 FROM fin_movimentos m WHERE m.tenant_id = fin_extrato.tenant_id AND m.id = fin_extrato.movimento_id)`,
	);

/** Lançamentos da conta ainda sem linha do banco, no período (com folga). */
async function livres(tdb: TenantDb, contaId: string, de: string, ate: string): Promise<Lancamento[]> {
	return tdb.all<Lancamento>(
		`SELECT m.id, m.data, m.tipo, m.valor_cent AS valorCent FROM fin_movimentos m
		  WHERE m.tenant_id = ?1 AND m.conta_id = ?2 AND m.data BETWEEN ?3 AND ?4
		    AND NOT EXISTS (SELECT 1 FROM fin_extrato e WHERE e.tenant_id = m.tenant_id AND e.movimento_id = m.id)`,
		contaId, somaDias(de, -7), somaDias(ate, 7),
	);
}

/** Concilia sozinho o que só tem um par possível. */
async function automatico(tdb: TenantDb, contaId: string) {
	const pend = await tdb.all<{ id: string; data: string; valorCent: number }>(
		"SELECT id, data, valor_cent AS valorCent FROM fin_extrato WHERE tenant_id = ?1 AND conta_id = ?2 AND status = 'PENDENTE' ORDER BY data LIMIT 2000",
		contaId,
	);
	if (!pend.length) return 0;
	const pares = paresAutomaticos(pend, await livres(tdb, contaId, pend[0].data, pend[pend.length - 1].data));
	if (!pares.length) return 0;
	const r = await tdb.batch(
		pares.map((p) =>
			tdb.prepare("UPDATE fin_extrato SET status = 'CONCILIADO', movimento_id = ?3 WHERE tenant_id = ?1 AND id = ?2 AND status = 'PENDENTE'", p.linhaId, p.lancamentoId),
		),
	);
	return r.reduce((s, x) => s + (x.meta.changes ?? 0), 0);
}

async function vincular(tdb: TenantDb, linhaId: string, movimentoId: string, criou = false) {
	try {
		const r = await tdb.run(
			"UPDATE fin_extrato SET status = 'CONCILIADO', movimento_id = ?3, criou_movimento = ?4 WHERE tenant_id = ?1 AND id = ?2 AND status = 'PENDENTE'",
			linhaId, movimentoId, criou ? 1 : 0,
		);
		if (!r.meta.changes) throw new HTTPException(409, { message: "Esta linha já foi conciliada" });
	} catch (e) {
		if (/UNIQUE/i.test(String(e))) throw new HTTPException(409, { message: "Este lançamento já está ligado a outra linha do extrato" });
		throw e;
	}
}

export const conciliacaoRoutes = new Hono<AppEnv>()
	.use("*", requireGerente)
	.use("*", requireModulo("FINANCEIRO"))

	/** Linhas do extrato de uma conta, com sugestões para as pendentes e o saldo do banco × sistema. */
	.get("/", async (c) => {
		const tdb = c.get("tdb");
		const contaId = c.req.query("conta") ?? "";
		const sit = c.req.query("situacao") ?? "pendentes";
		await conta(tdb, contaId);
		await soltarOrfas(tdb);
		const filtro = sit === "conciliados" ? "status = 'CONCILIADO'" : sit === "ignorados" ? "status = 'IGNORADO'" : sit === "todas" ? "1 = 1" : "status = 'PENDENTE'";
		const linhas = await tdb.all<LinhaExtrato>(`SELECT ${COLS} FROM fin_extrato WHERE tenant_id = ?1 AND conta_id = ?2 AND ${filtro} ORDER BY data DESC, id LIMIT 500`, contaId);
		const pend = linhas.filter((l) => l.status === "PENDENTE");
		let lanc: (Lancamento & { descricao: string })[] = [];
		let tits: Titulo[] = [];
		if (pend.length) {
			const datas = pend.map((l) => l.data).sort();
			lanc = await tdb.all(
				`SELECT m.id, m.data, m.tipo, m.valor_cent AS valorCent, m.descricao FROM fin_movimentos m
				  WHERE m.tenant_id = ?1 AND m.conta_id = ?2 AND m.data BETWEEN ?3 AND ?4
				    AND NOT EXISTS (SELECT 1 FROM fin_extrato e WHERE e.tenant_id = m.tenant_id AND e.movimento_id = m.id)`,
				contaId, somaDias(datas[0], -7), somaDias(datas[datas.length - 1], 7),
			);
			tits = await tdb.all<Titulo>(
				`SELECT ${COLS_TITULO} FROM fin_titulos WHERE tenant_id = ?1 AND status = 'ABERTO' AND valor_cent IN (SELECT value FROM json_each(?2))`,
				JSON.stringify([...new Set(pend.map((l) => Math.abs(l.valor_cent)))]),
			);
		}
		const vinculados = await tdb.all<{ id: string; descricao: string; data: string; titulo_id: string | null }>(
			"SELECT id, descricao, data, titulo_id FROM fin_movimentos WHERE tenant_id = ?1 AND id IN (SELECT value FROM json_each(?2))",
			JSON.stringify(linhas.map((l) => l.movimento_id).filter(Boolean)),
		);
		const info = await tdb.first<{ nome: string; extrato_saldo_cent: number | null; extrato_saldo_em: string | null }>(
			"SELECT nome, extrato_saldo_cent, extrato_saldo_em FROM fin_contas WHERE tenant_id = ?1 AND id = ?2", contaId,
		);
		const sistema = info?.extrato_saldo_em
			? await tdb.first<{ s: number }>(
					`SELECT c.saldo_inicial_cent + COALESCE((SELECT SUM(CASE WHEN m.tipo = 'ENTRADA' THEN m.valor_cent ELSE -m.valor_cent END)
					   FROM fin_movimentos m WHERE m.tenant_id = c.tenant_id AND m.conta_id = c.id AND m.data <= ?3), 0) AS s
					   FROM fin_contas c WHERE c.tenant_id = ?1 AND c.id = ?2`,
					contaId, info.extrato_saldo_em,
				)
			: null;
		const contagem = await tdb.all<{ status: string; n: number }>("SELECT status, COUNT(*) AS n FROM fin_extrato WHERE tenant_id = ?1 AND conta_id = ?2 GROUP BY status", contaId);
		return c.json({
			conta: info?.nome,
			banco: info?.extrato_saldo_em ? { saldoCent: info.extrato_saldo_cent, em: info.extrato_saldo_em, sistemaCent: sistema?.s ?? 0 } : null,
			contagem: Object.fromEntries(contagem.map((x) => [x.status, x.n])),
			linhas: linhas.map((l) => {
				const s = l.status === "PENDENTE"
					? sugestoes({ id: l.id, data: l.data, valorCent: l.valor_cent }, lanc.slice(), tits.map((t) => ({ id: t.id, tipo: t.tipo, valorCent: t.valor_cent, vencimento: t.vencimento })))
					: null;
				return {
					...l,
					vinculo: vinculados.find((m) => m.id === l.movimento_id) ?? null,
					sugestoes: s && {
						lancamentos: s.lancamentos.map((m) => lanc.find((x) => x.id === m.id)!),
						titulos: s.titulos.map((t) => {
							const x = tits.find((y) => y.id === t.id)!;
							return { id: x.id, descricao: `${x.descricao}${x.parcelas > 1 ? ` (${x.parcela}/${x.parcelas})` : ""}`, pessoa_nome: x.pessoa_nome, vencimento: x.vencimento, valor_cent: x.valor_cent };
						}),
					},
				};
			}),
		});
	})

	/** Importa o OFX (texto já decodificado no navegador) e concilia o que for óbvio. */
	.post("/importar", async (c) => {
		const d = z.object({ contaId: z.string().min(1), texto: z.string().min(20).max(5_000_000) }).parse(await c.req.json());
		const tdb = c.get("tdb");
		await conta(tdb, d.contaId);
		let ext;
		try {
			ext = lerOfx(d.texto);
		} catch (e) {
			throw new HTTPException(422, { message: (e as Error).message });
		}
		if (!ext.linhas.length) throw new HTTPException(422, { message: "O extrato não tem lançamentos no período." });
		if (ext.linhas.length > 3000) throw new HTTPException(422, { message: "Extrato grande demais: exporte no máximo 3 meses por vez." });
		let novas = 0;
		for (let i = 0; i < ext.linhas.length; i += 100) {
			const r = await tdb.batch(
				ext.linhas.slice(i, i + 100).map((l) =>
					tdb.prepare(
						"INSERT OR IGNORE INTO fin_extrato (tenant_id, id, conta_id, chave, data, valor_cent, descricao, tipo_banco) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)",
						uuid(), d.contaId, l.chave, l.data, l.valorCent, l.descricao, l.tipo || null,
					),
				),
			);
			novas += r.reduce((s, x) => s + (x.meta.changes ?? 0), 0);
		}
		if (ext.saldo) {
			await tdb.run(
				"UPDATE fin_contas SET extrato_saldo_cent = ?3, extrato_saldo_em = ?4 WHERE tenant_id = ?1 AND id = ?2 AND (extrato_saldo_em IS NULL OR extrato_saldo_em <= ?4)",
				d.contaId, ext.saldo.valorCent, ext.saldo.data,
			);
		}
		await soltarOrfas(tdb);
		const conciliadas = await automatico(tdb, d.contaId);
		return c.json({ ok: true, lidas: ext.linhas.length, novas, repetidas: ext.linhas.length - novas, conciliadas, inicio: ext.inicio, fim: ext.fim, saldo: ext.saldo });
	})

	.post("/automatico", async (c) => {
		const d = z.object({ contaId: z.string().min(1) }).parse(await c.req.json());
		const tdb = c.get("tdb");
		await conta(tdb, d.contaId);
		await soltarOrfas(tdb);
		return c.json({ ok: true, conciliadas: await automatico(tdb, d.contaId) });
	})

	/** É este lançamento que já está no sistema. */
	.post("/:id/vincular", async (c) => {
		const d = z.object({ movimentoId: z.string().min(1) }).parse(await c.req.json());
		const tdb = c.get("tdb");
		const l = await linha(tdb, c.req.param("id"));
		exigirPendente(l);
		const m = await tdb.first<{ conta_id: string; tipo: string }>("SELECT conta_id, tipo FROM fin_movimentos WHERE tenant_id = ?1 AND id = ?2", d.movimentoId);
		if (!m) throw new HTTPException(404, { message: "Lançamento não encontrado" });
		if (m.conta_id !== l.conta_id) throw new HTTPException(422, { message: "Este lançamento é de outra conta" });
		if (m.tipo !== (l.valor_cent > 0 ? "ENTRADA" : "SAIDA")) throw new HTTPException(422, { message: l.valor_cent > 0 ? "A linha do banco é uma entrada e o lançamento é uma saída" : "A linha do banco é uma saída e o lançamento é uma entrada" });
		await vincular(tdb, l.id, d.movimentoId);
		return c.json({ ok: true });
	})

	/** É o pagamento desta conta a pagar/receber: baixa com a data e o valor do banco. */
	.post("/:id/baixar", async (c) => {
		const d = z.object({ tituloId: z.string().min(1) }).parse(await c.req.json());
		const tdb = c.get("tdb");
		const l = await linha(tdb, c.req.param("id"));
		exigirPendente(l);
		const t = await titulo(tdb, d.tituloId);
		if (t.status !== "ABERTO") throw new HTTPException(409, { message: "Esta conta já foi baixada ou cancelada" });
		if (t.tipo !== (l.valor_cent > 0 ? "RECEBER" : "PAGAR")) throw new HTTPException(422, { message: l.valor_cent > 0 ? "Entrada no banco só baixa conta a receber" : "Saída no banco só baixa conta a pagar" });
		await baixar(tdb, t, { contaId: l.conta_id, valorCent: Math.abs(l.valor_cent), data: l.data, forma: "TRANSFERENCIA" }, c.get("auth").userId);
		const mov = await tdb.first<{ id: string }>("SELECT id FROM fin_movimentos WHERE tenant_id = ?1 AND titulo_id = ?2 ORDER BY criado_em DESC LIMIT 1", t.id);
		if (mov) await vincular(tdb, l.id, mov.id);
		await cancelarCobrancas(c.env, tdb, t.id);
		return c.json({ ok: true });
	})

	/** Lançamento que só aparece no banco (tarifa, rendimento, retirada…): cria no sistema. */
	.post("/:id/lancar", async (c) => {
		const d = z.object({ descricao: z.string().trim().max(140).optional(), categoriaId: z.string().nullable().optional() }).parse(await c.req.json());
		const tdb = c.get("tdb");
		const l = await linha(tdb, c.req.param("id"));
		exigirPendente(l);
		if (d.categoriaId && !(await tdb.first("SELECT 1 FROM fin_categorias WHERE tenant_id = ?1 AND id = ?2", d.categoriaId))) throw new HTTPException(404, { message: "Categoria não encontrada" });
		const mov = uuid();
		await tdb.batch([
			tdb.prepare(
				"INSERT INTO fin_movimentos (tenant_id, id, conta_id, tipo, valor_cent, data, descricao, categoria_id, forma, user_id) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, 'OUTRO', ?9)",
				mov, l.conta_id, l.valor_cent > 0 ? "ENTRADA" : "SAIDA", Math.abs(l.valor_cent), l.data, (d.descricao || l.descricao).slice(0, 200), d.categoriaId ?? null, c.get("auth").userId,
			),
			tdb.prepare("UPDATE fin_extrato SET status = 'CONCILIADO', movimento_id = ?3, criou_movimento = 1 WHERE tenant_id = ?1 AND id = ?2 AND status = 'PENDENTE'", l.id, mov),
		]);
		return c.json({ ok: true, movimentoId: mov });
	})

	/** Não entra no Financeiro (ex.: Pix de vendas, que já entram pelo caixa do PDV). */
	.post("/:id/ignorar", async (c) => {
		const tdb = c.get("tdb");
		const l = await linha(tdb, c.req.param("id"));
		exigirPendente(l);
		await tdb.run("UPDATE fin_extrato SET status = 'IGNORADO' WHERE tenant_id = ?1 AND id = ?2", l.id);
		return c.json({ ok: true });
	})

	/** Volta a linha para pendente; o lançamento criado a partir dela sai junto (a baixa de conta continua). */
	.post("/:id/desfazer", async (c) => {
		const tdb = c.get("tdb");
		const l = await linha(tdb, c.req.param("id"));
		if (l.status === "PENDENTE") return c.json({ ok: true });
		const stmts = [tdb.prepare("UPDATE fin_extrato SET status = 'PENDENTE', movimento_id = NULL, criou_movimento = 0 WHERE tenant_id = ?1 AND id = ?2", l.id)];
		if (l.criou_movimento && l.movimento_id) stmts.push(tdb.prepare("DELETE FROM fin_movimentos WHERE tenant_id = ?1 AND id = ?2 AND titulo_id IS NULL", l.movimento_id));
		await tdb.batch(stmts);
		return c.json({ ok: true });
	});
