/**
 * Filiais, Fase 2: a matriz envia o cadastro de produtos para as filiais que escolheram
 * "Recebe da matriz" (RECEBE) ou "Misto" (MISTO). Cada loja continua com o próprio estoque,
 * custo e validade; só o cadastro (descrição, códigos, preço, unidade, fiscal, grade) vem da matriz.
 *
 * O envio é incremental (products.updated_at da matriz > tenants.cadastro_sync_em da filial) e roda:
 * ao abrir o catálogo da filial, no cron de 5 minutos, ao mudar o modo e pelo botão "Enviar agora".
 * Consulta duas lojas de propósito (matriz e filial), por isso usa o D1 direto: os ids vêm do grupo.
 */

export type ModoCadastro = "PROPRIO" | "RECEBE" | "MISTO";
export const MODOS_CADASTRO: ModoCadastro[] = ["PROPRIO", "RECEBE", "MISTO"];

const LOTE = 500;

interface ProdMatriz {
	id: string; codigo: string | null; ean: string | null; descricao: string; preco_cent: number; unidade: string; ncm: string; cest: string | null;
	perfil: string | null; favorito: number; ativo: number; grade_id: string | null; grade_nome: string | null; grade_tam: string | null; grade_cor: string | null;
	grade_ordem: number | null; preparo: string | null; updated_at: string;
}
interface ProdFilial {
	id: string; origem_id: string | null; codigo: string | null; ean: string | null; descricao: string; preco_cent: number; unidade: string; ncm: string; cest: string | null;
	fiscal_profile_id: string | null; favorito: number; ativo: number; grade_id: string | null; grade_nome: string | null; grade_tam: string | null; grade_cor: string | null;
	grade_ordem: number | null; preparo: string | null; preco_local: number;
}

export interface ResultadoEnvio { criados: number; atualizados: number; conflitos: string[] }

/** Envia o que mudou na matriz desde o último envio. `tudo` refaz do zero (ao ligar o modo ou pelo botão). */
export async function sincronizarFilial(db: D1Database, filialId: string, tudo = false): Promise<ResultadoEnvio | null> {
	const f = await db
		.prepare(
			`SELECT t.cadastro_modo AS modo, t.cadastro_sync_em AS desde, g.matriz_tenant_id AS matriz
			   FROM tenants t JOIN grupos g ON g.id = t.grupo_id WHERE t.id = ?1 AND t.ativo = 1`,
		)
		.bind(filialId)
		.first<{ modo: ModoCadastro; desde: string | null; matriz: string }>();
	if (!f || f.modo === "PROPRIO" || f.matriz === filialId) return null;

	const res: ResultadoEnvio = { criados: 0, atualizados: 0, conflitos: [] };
	// perfis fiscais: o da matriz vira o da filial com o mesmo nome (senão, o padrão da filial)
	const perfis = (await db.prepare("SELECT id, nome, padrao FROM fiscal_profiles WHERE tenant_id = ?1").bind(filialId).all<{ id: string; nome: string; padrao: number }>()).results;
	const perfilPadrao = perfis.find((p) => p.padrao)?.id ?? null;
	const perfilDe = (nome: string | null) => (nome && perfis.find((p) => p.nome === nome)?.id) || perfilPadrao;

	let desde = tudo ? "" : (f.desde ?? "");
	for (let volta = 0; volta < 40; volta++) {
		const { results: mat } = await db
			.prepare(
				`SELECT p.id, p.codigo, p.ean, p.descricao, p.preco_cent, p.unidade, p.ncm, p.cest, fp.nome AS perfil, p.favorito, p.ativo,
				        p.grade_id, p.grade_nome, p.grade_tam, p.grade_cor, p.grade_ordem, p.preparo, p.updated_at
				   FROM products p LEFT JOIN fiscal_profiles fp ON fp.tenant_id = p.tenant_id AND fp.id = p.fiscal_profile_id
				  WHERE p.tenant_id = ?1 AND p.servico = 0 AND p.updated_at > ?2
				  ORDER BY p.updated_at LIMIT ${LOTE}`,
			)
			.bind(f.matriz, desde)
			.all<ProdMatriz>();
		if (!mat.length) break;

		const ids = JSON.stringify(mat.map((m) => m.id));
		const eans = JSON.stringify(mat.map((m) => m.ean).filter(Boolean));
		const cods = JSON.stringify(mat.map((m) => m.codigo).filter(Boolean));
		const { results: fil } = await db
			.prepare(
				`SELECT id, origem_id, codigo, ean, descricao, preco_cent, unidade, ncm, cest, fiscal_profile_id, favorito, ativo,
				        grade_id, grade_nome, grade_tam, grade_cor, grade_ordem, preparo, preco_local
				   FROM products WHERE tenant_id = ?1 AND (origem_id IN (SELECT value FROM json_each(?2))
				        OR (origem_id IS NULL AND (ean IN (SELECT value FROM json_each(?3)) OR codigo IN (SELECT value FROM json_each(?4)))))`,
			)
			.bind(filialId, ids, eans, cods)
			.all<ProdFilial>();
		const porOrigem = new Map(fil.filter((x) => x.origem_id).map((x) => [x.origem_id, x]));
		const livres = fil.filter((x) => !x.origem_id);
		const usados = new Set<string>();

		const stmts: { sql: D1PreparedStatement; rotulo: string; novo: boolean }[] = [];
		for (const m of mat) {
			let alvo = porOrigem.get(m.id);
			if (!alvo) {
				// produto que a filial já tinha: liga pelo código de barras, depois pelo código interno (o estoque dela fica)
				alvo = livres.find((x) => !usados.has(x.id) && m.ean && x.ean === m.ean) ?? livres.find((x) => !usados.has(x.id) && m.codigo && x.codigo === m.codigo);
				if (alvo) usados.add(alvo.id);
			}
			const preco = alvo && f.modo === "MISTO" && alvo.preco_local ? alvo.preco_cent : m.preco_cent;
			const perfil = perfilDe(m.perfil);
			const rotulo = m.descricao;
			if (alvo) {
				const igual =
					alvo.origem_id === m.id && alvo.codigo === m.codigo && alvo.ean === m.ean && alvo.descricao === m.descricao && alvo.preco_cent === preco &&
					alvo.unidade === m.unidade && alvo.ncm === m.ncm && alvo.cest === m.cest && alvo.fiscal_profile_id === perfil && alvo.favorito === m.favorito &&
					alvo.ativo === m.ativo && alvo.grade_id === m.grade_id && alvo.grade_nome === m.grade_nome && alvo.grade_tam === m.grade_tam &&
					alvo.grade_cor === m.grade_cor && alvo.grade_ordem === m.grade_ordem && alvo.preparo === m.preparo;
				if (igual) continue;
				stmts.push({
					rotulo,
					novo: false,
					sql: db
						.prepare(
							`UPDATE products SET origem_id = ?3, codigo = ?4, ean = ?5, descricao = ?6, preco_cent = ?7, unidade = ?8, ncm = ?9, cest = ?10,
							        fiscal_profile_id = ?11, favorito = ?12, ativo = ?13, grade_id = ?14, grade_nome = ?15, grade_tam = ?16, grade_cor = ?17,
							        grade_ordem = ?18, preparo = ?19, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')
							  WHERE tenant_id = ?1 AND id = ?2`,
						)
						.bind(filialId, alvo.id, m.id, m.codigo, m.ean, m.descricao, preco, m.unidade, m.ncm, m.cest, perfil, m.favorito, m.ativo,
							m.grade_id, m.grade_nome, m.grade_tam, m.grade_cor, m.grade_ordem, m.preparo),
				});
			} else if (m.ativo) {
				stmts.push({
					rotulo,
					novo: true,
					sql: db
						.prepare(
							`INSERT INTO products (tenant_id, id, origem_id, codigo, ean, descricao, preco_cent, unidade, ncm, cest, fiscal_profile_id, favorito,
							                       grade_id, grade_nome, grade_tam, grade_cor, grade_ordem, preparo)
							 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16, ?17, ?18)`,
						)
						.bind(filialId, crypto.randomUUID(), m.id, m.codigo, m.ean, m.descricao, m.preco_cent, m.unidade, m.ncm, m.cest, perfil, m.favorito,
							m.grade_id, m.grade_nome, m.grade_tam, m.grade_cor, m.grade_ordem, m.preparo),
				});
			}
		}
		const conta = (s: { novo: boolean }) => (s.novo ? res.criados++ : res.atualizados++);
		try {
			if (stmts.length) await db.batch(stmts.map((s) => s.sql));
			stmts.forEach(conta);
		} catch {
			// algum código de barras/código interno bate com outro produto da filial: aplica um a um e anota os que não deram
			for (const s of stmts) {
				try {
					await s.sql.run();
					conta(s);
				} catch {
					res.conflitos.push(s.rotulo);
				}
			}
		}
		desde = mat[mat.length - 1].updated_at;
		await db.prepare("UPDATE tenants SET cadastro_sync_em = ?2 WHERE id = ?1").bind(filialId, desde).run();
		if (mat.length < LOTE) break;
	}
	return res;
}

/** Cron: todas as filiais que recebem cadastro da matriz. */
export async function sincronizarTodas(db: D1Database) {
	const { results } = await db
		.prepare("SELECT t.id FROM tenants t JOIN grupos g ON g.id = t.grupo_id WHERE t.ativo = 1 AND t.cadastro_modo <> 'PROPRIO' AND t.id <> g.matriz_tenant_id LIMIT 200")
		.all<{ id: string }>();
	for (const r of results) await sincronizarFilial(db, r.id).catch((e) => console.error("cadastro do grupo", r.id, e));
}

/** Modo de cadastro da loja (PROPRIO fora de grupo, na matriz ou se não escolheu). */
export async function modoCadastro(db: D1Database, tenantId: string): Promise<ModoCadastro> {
	const r = await db
		.prepare("SELECT t.cadastro_modo AS modo, g.matriz_tenant_id AS matriz FROM tenants t LEFT JOIN grupos g ON g.id = t.grupo_id WHERE t.id = ?1")
		.bind(tenantId)
		.first<{ modo: ModoCadastro; matriz: string | null }>();
	if (!r?.matriz || r.matriz === tenantId) return "PROPRIO";
	return r.modo;
}
