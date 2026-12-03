import type { TenantDb } from "./lib/tenant-db";

export type Papel = "GERENTE" | "OPERADOR";

export interface AuthCtx {
	sessionId: string;
	tenantId: string;
	userId: string;
	papel: Papel;
	nome: string;
	limiteDescontoPct: number;
	/** Loja sem pagar (teste acabou ou atraso além da carência). */
	bloqueado: boolean;
}

export interface AppEnv {
	Bindings: Env;
	Variables: {
		auth: AuthCtx;
		/** Acesso ao D1 já preso ao tenant da sessão. Use sempre este, nunca c.env.DB direto. */
		tdb: TenantDb;
	};
}
