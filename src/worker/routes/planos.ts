import { Hono, type Context } from "hono";
import { HTTPException } from "hono/http-exception";
import { z } from "zod";
import type { AppEnv } from "../types";
import { requireGerente } from "../middleware/auth";
import { CODIGOS_PLANO, codigoPlano, contaDoMes, mesBrasilia, NOTA_EXTRA_CENT, PLANOS, SQL_NFCE_MES } from "../lib/planos";

/**
 * Administradores da plataforma (quem muda o plano das lojas): e-mails no secret ADMIN_EMAILS,
 * separados por vírgula. Sem o secret, ninguém é administrador.
 */
export async function ehAdmin(c: Context<AppEnv>) {
	const lista = ((c.env as { ADMIN_EMAILS?: string }).ADMIN_EMAILS ?? "")
		.split(",")
		.map((e) => e.trim().toLowerCase())
		.filter(Boolean);
	if (!lista.length) return false;
	const u = await c.get("tdb").first<{ email: string | null }>("SELECT email FROM users WHERE tenant_id = ?1 AND id = ?2", c.get("auth").userId);
	return !!u?.email && lista.includes(u.email.toLowerCase());
}

const catalogo = () => ({ planos: CODIGOS_PLANO.map((codigo) => ({ codigo, ...PLANOS[codigo] })), notaExtraCent: NOTA_EXTRA_CENT });

/** Plano da loja e uso do mês (tela Configurações › Plano). */
export const planoRoutes = new Hono<AppEnv>().get("/", requireGerente, async (c) => {
	const tdb = c.get("tdb");
	const { mes, de, ate } = mesBrasilia();
	const t = await tdb.tenant<{ plano: string }>("plano");
	const [nfce, usuarios] = await Promise.all([
		tdb.first<{ n: number }>(SQL_NFCE_MES, de, ate),
		tdb.first<{ n: number }>("SELECT COUNT(*) AS n FROM users WHERE tenant_id = ?1 AND ativo = 1"),
	]);
	const plano = codigoPlano(t?.plano);
	return c.json({ plano, ...catalogo(), uso: { mes, nfce: nfce?.n ?? 0, usuarios: usuarios?.n ?? 0 }, conta: contaDoMes(plano, nfce?.n ?? 0) });
});

/**
 * Administração da plataforma: todas as lojas. Único lugar que lê o D1 sem filtro de loja,
 * por isso exige administrador (ADMIN_EMAILS).
 */
export const adminRoutes = new Hono<AppEnv>()
	.use("/*", async (c, next) => {
		if (!(await ehAdmin(c))) throw new HTTPException(403, { message: "Apenas administrador da plataforma" });
		await next();
	})
	.get("/lojas", async (c) => {
		const { mes, de, ate } = mesBrasilia();
		const { results } = await c.env.DB.prepare(
			`SELECT t.id, t.cnpj, t.razao_social, t.nome_fantasia, t.uf, t.plano, t.ambiente, t.criado_em,
			        (SELECT COUNT(*) FROM users u WHERE u.tenant_id = t.id AND u.ativo = 1) AS usuarios,
			        (SELECT COUNT(*) FROM fiscal_docs f WHERE f.tenant_id = t.id AND f.ambiente = 'PRODUCAO'
			            AND f.status IN ('AUTORIZADA','CANCELANDO','CANCELADA') AND f.autorizado_em >= ?1 AND f.autorizado_em < ?2) AS nfce,
			        (SELECT MAX(s.criado_em) FROM sales s WHERE s.tenant_id = t.id) AS ultima_venda
			   FROM tenants t WHERE t.ativo = 1 ORDER BY t.criado_em DESC`,
		)
			.bind(de, ate)
			.all<{ id: string; plano: string; nfce: number }>();
		const lojas = results.map((l) => ({ ...l, plano: codigoPlano(l.plano), conta: contaDoMes(l.plano, l.nfce) }));
		return c.json({ mes, ...catalogo(), lojas, totalCent: lojas.reduce((a, l) => a + l.conta.totalCent, 0) });
	})
	.put("/lojas/:id/plano", async (c) => {
		const { plano } = z.object({ plano: z.enum(CODIGOS_PLANO as [string, ...string[]]) }).parse(await c.req.json());
		const id = c.req.param("id");
		const r = await c.env.DB.prepare("UPDATE tenants SET plano = ?2 WHERE id = ?1").bind(id, plano).run();
		if (!r.meta.changes) throw new HTTPException(404, { message: "Loja não encontrada" });
		// registro na auditoria da PRÓPRIA loja alterada (quem mudou e para qual plano)
		await c.env.DB.prepare("INSERT INTO audit_log (tenant_id, id, user_id, acao, alvo, dados_json) VALUES (?1, ?2, ?3, 'PLANO_ALTERADO', ?1, ?4)")
			.bind(id, crypto.randomUUID(), c.get("auth").userId, JSON.stringify({ plano, por: c.get("auth").nome }))
			.run();
		return c.json({ ok: true });
	});
