import { createMiddleware } from "hono/factory";
import { getCookie } from "hono/cookie";
import { HTTPException } from "hono/http-exception";
import { sha256 } from "../lib/crypto";
import { TenantDb } from "../lib/tenant-db";
import { hojeBrasilia, situacao } from "../lib/cobranca";
import { asaasConfigurado } from "../lib/asaas";
import type { AppEnv, Papel } from "../types";

export const SESSION_COOKIE = "pdv_session";

/** Resolve a sessão e prende a requisição ao tenant dela. */
export const requireAuth = createMiddleware<AppEnv>(async (c, next) => {
	const token = getCookie(c, SESSION_COOKIE);
	if (!token) throw new HTTPException(401, { message: "Não autenticado" });

	const row = await c.env.DB.prepare(
		`SELECT s.id, s.tenant_id, u.id AS user_id, u.papel, u.nome, u.limite_desconto_pct, t.cobranca, t.teste_ate,
		        (SELECT MIN(b.vencimento) FROM billing_payments b WHERE b.tenant_id = t.id
		            AND (b.status = 'OVERDUE' OR (b.status = 'PENDING' AND b.vencimento < ?2))) AS atraso
		   FROM sessions s
		   JOIN users u   ON u.id = s.user_id AND u.tenant_id = s.tenant_id AND u.ativo = 1
		   JOIN tenants t ON t.id = s.tenant_id AND t.ativo = 1
		  WHERE s.id = ?1 AND s.expira_em > strftime('%Y-%m-%dT%H:%M:%fZ','now')
		    -- acesso pelo grupo de lojas: o gerente de origem continua ativo e a loja continua no grupo dele
		    AND (u.vinculo_user_id IS NULL OR EXISTS (
		          SELECT 1 FROM users o JOIN tenants ot ON ot.id = o.tenant_id JOIN grupos g ON g.id = t.grupo_id
		           WHERE o.id = u.vinculo_user_id AND o.ativo = 1 AND o.papel = 'GERENTE' AND ot.id = g.matriz_tenant_id))`,
	)
		.bind(await sha256(token), hojeBrasilia())
		.first<{ id: string; tenant_id: string; user_id: string; papel: Papel; nome: string; limite_desconto_pct: number; cobranca: string; teste_ate: string | null; atraso: string | null }>();

	if (!row) throw new HTTPException(401, { message: "Sessão expirada" });

	c.set("auth", { sessionId: row.id, tenantId: row.tenant_id, userId: row.user_id, papel: row.papel, nome: row.nome, limiteDescontoPct: row.limite_desconto_pct,
		// sem Asaas configurado não há como pagar: ninguém é bloqueado
		bloqueado: asaasConfigurado(c.env) && situacao(row.cobranca, row.teste_ate, row.atraso).bloqueado,
	});
	c.set("tdb", new TenantDb(c.env.DB, row.tenant_id));
	await next();
});

export const requireGerente = createMiddleware<AppEnv>(async (c, next) => {
	if (c.get("auth").papel !== "GERENTE") throw new HTTPException(403, { message: "Apenas gerente" });
	await next();
});
