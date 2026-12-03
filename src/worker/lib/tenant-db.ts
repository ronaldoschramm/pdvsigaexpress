/**
 * Acesso ao D1 isolado por tenant.
 *
 * Regra de ouro do multi-tenant: toda consulta de negócio passa por aqui.
 * O tenant_id é sempre o parâmetro ?1, vindo da sessão (nunca do corpo da requisição),
 * e o SQL é recusado se não referenciar tenant_id = ?1.
 */
export class TenantDb {
	constructor(
		private readonly db: D1Database,
		readonly tenantId: string,
	) {}

	private stmt(sql: string, params: unknown[]): D1PreparedStatement {
		if (!/tenant_id\s*=\s*\?1\b/i.test(sql) && !/\(\s*tenant_id\b[^)]*\)\s*VALUES\s*\(\s*\?1\b/i.test(sql)) {
			throw new Error(`SQL sem filtro de tenant (tenant_id = ?1): ${sql.slice(0, 80)}`);
		}
		return this.db.prepare(sql).bind(this.tenantId, ...params);
	}

	async all<T = Record<string, unknown>>(sql: string, ...params: unknown[]): Promise<T[]> {
		const r = await this.stmt(sql, params).all<T>();
		return r.results;
	}

	async first<T = Record<string, unknown>>(sql: string, ...params: unknown[]): Promise<T | null> {
		return this.stmt(sql, params).first<T>();
	}

	async run(sql: string, ...params: unknown[]): Promise<D1Result> {
		return this.stmt(sql, params).run();
	}

	/** Prepara sem executar, para usar em batch() (transação atômica no D1). */
	prepare(sql: string, ...params: unknown[]): D1PreparedStatement {
		return this.stmt(sql, params);
	}

	/** Dados da própria loja (a tabela tenants é a única sem coluna tenant_id). */
	tenant<T = Record<string, unknown>>(cols = "*"): Promise<T | null> {
		return this.db.prepare(`SELECT ${cols} FROM tenants WHERE id = ?1`).bind(this.tenantId).first<T>();
	}

	batch(stmts: D1PreparedStatement[]): Promise<D1Result[]> {
		return this.db.batch(stmts);
	}
}
