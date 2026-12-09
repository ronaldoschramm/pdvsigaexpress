import { createMiddleware } from "hono/factory";
import { HTTPException } from "hono/http-exception";
import type { AppEnv } from "../types";
import { hojeBrasilia, somaDias } from "./cobranca";
import { tabelaPlanos, type CodigoModulo } from "./planos";

/**
 * Adicionais pagos por loja (tenant_modulos). A loja só vê um módulo (menu, telas, rotas e rotinas)
 * enquanto ele estiver em teste, contratado ou liberado como cortesia.
 */
export interface LinhaModulo {
	modulo: string;
	status: string; // TESTE | ATIVO | CORTESIA | CANCELADO
	teste_ate: string | null;
	asaas_subscription_id: string | null;
	valor_cent: number | null;
}

export const moduloLiberado = (m: Pick<LinhaModulo, "status" | "teste_ate">, hoje = hojeBrasilia()) =>
	m.status === "ATIVO" || m.status === "CORTESIA" || (m.status === "TESTE" && !!m.teste_ate && hoje <= m.teste_ate);

/** Módulos liberados para a loja hoje. O pacote de Notas traz junto a Ordem de serviço. */
export async function modulosDaLoja(db: D1Database, tenantId: string, hoje = hojeBrasilia()): Promise<CodigoModulo[]> {
	const { results } = await db.prepare("SELECT modulo, status, teste_ate FROM tenant_modulos WHERE tenant_id = ?1").bind(tenantId).all<LinhaModulo>();
	const mods = results.filter((m) => moduloLiberado(m, hoje)).map((m) => m.modulo as CodigoModulo);
	if (mods.includes("NOTAS") && !mods.includes("OS")) mods.push("OS");
	return mods;
}

/** Busca automática das notas na SEFAZ: vem no Compras contratado (pago ou cortesia), não no teste grátis. */
export async function buscaAutomatica(db: D1Database, tenantId: string): Promise<boolean> {
	return !!(await db.prepare("SELECT 1 FROM tenant_modulos WHERE tenant_id = ?1 AND modulo = 'COMPRAS' AND status IN ('ATIVO','CORTESIA')").bind(tenantId).first());
}

/** Lojas com o Compras contratado (rotina da busca automática na SEFAZ). */
export async function lojasComBuscaAutomatica(db: D1Database): Promise<string[]> {
	const { results } = await db.prepare("SELECT tenant_id FROM tenant_modulos WHERE modulo = 'COMPRAS' AND status IN ('ATIVO','CORTESIA')").all<{ tenant_id: string }>();
	return results.map((r) => r.tenant_id);
}

/** Lojas com o módulo liberado hoje (para as rotinas automáticas). */
export async function lojasComModulo(db: D1Database, modulo: CodigoModulo, hoje = hojeBrasilia()): Promise<string[]> {
	const { results } = await db
		.prepare("SELECT tenant_id, status, teste_ate FROM tenant_modulos WHERE modulo = ?1 AND status IN ('TESTE','ATIVO','CORTESIA')")
		.bind(modulo)
		.all<{ tenant_id: string; status: string; teste_ate: string | null }>();
	return results.filter((m) => moduloLiberado(m, hoje)).map((m) => m.tenant_id);
}

/**
 * Rotas do módulo: sem ele a loja recebe 404, como se a rota não existisse
 * (quem não contratou não fica sabendo de telas que não tem).
 */
export const requireModulo = (modulo: CodigoModulo) =>
	createMiddleware<AppEnv>(async (c, next) => {
		const tem = (await modulosDaLoja(c.env.DB, c.get("tdb").tenantId)).includes(modulo);
		if (!tem) throw new HTTPException(404, { message: "Não encontrado" });
		await next();
	});

/** Último dia do teste grátis que começa hoje (hoje conta como o 1º dia). */
export const fimDoTeste = (modulo: CodigoModulo, hoje = hojeBrasilia()) => somaDias(hoje, tabelaPlanos().modulos[modulo].testeDias - 1);
