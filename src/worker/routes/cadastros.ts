import { MSG_GRATIS_PRODUCAO, MSG_TESTE_PRODUCAO } from "../lib/cota-nfce";
import { exigirNcmValido, mensagemNcmInvalido, ncmInvalidos } from "./ncm";
import { exigirCestValido } from "./cest";
import { problemaCest } from "../lib/cest";
import { Hono } from "hono";
import type { TenantDb } from "../lib/tenant-db";
import { limiteUsuarios, planoDe, tabelaPlanos } from "../lib/planos";
import { SQL_USUARIOS_ADICIONAIS } from "../lib/modulos";
import { modoCadastro, sincronizarFilial } from "../lib/grupo-cadastro";
import type { Context } from "hono";

const brlCent = (c: number) => `R$ ${(c / 100).toFixed(2).replace(".", ",")}`;
import { HTTPException } from "hono/http-exception";
import { z } from "zod";
import { encryptSecret, hashSecret, uuid } from "../lib/crypto";
import { requireGerente } from "../middleware/auth";
import type { AppEnv } from "../types";

const productSchema = z.object({
	codigo: z.string().trim().max(30).optional().nullable(),
	ean: z.string().regex(/^\d{8,14}$/, "EAN com 8 a 14 dígitos").optional().nullable(),
	descricao: z.string().trim().min(2).max(120),
	precoCent: z.number().int().nonnegative(),
	unidade: z.enum(["UN", "KG", "CX", "LT", "MT", "PC"]).default("UN"),
	ncm: z.string().regex(/^\d{8}$/, "NCM deve ter 8 dígitos"),
	cest: z.string().regex(/^\d{7}$/).optional().nullable(),
	fiscalProfileId: z.string().uuid().optional().nullable(),
	favorito: z.boolean().default(false),
});

/** Linhas por requisição na importação: cada linha vira até 2 comandos no D1 (limite de consultas por requisição). */
export const IMPORT_LOTE = 20;

const PRODUCT_COLS =
	"id, codigo, ean, descricao, preco_cent, unidade, ncm, cest, fiscal_profile_id, favorito, ativo, updated_at, grade_id, grade_nome, grade_tam, grade_cor, grade_ordem, preco_alterado_em, servico, origem_id, preco_local";

/** Tamanhos e cores da grade: texto curto, sem repetir (ignora maiúsculas). */
const listaGrade = (max: number, rotulo: string) =>
	z
		.array(z.string().trim().min(1).max(20, `${rotulo} com no máximo 20 letras`))
		.max(max, `No máximo ${max} ${rotulo.toLowerCase()}s`)
		.default([])
		.transform((l) => l.filter((v, i) => l.findIndex((x) => x.toLowerCase() === v.toLowerCase()) === i));

const gradeBase = z.object({
	nome: z.string().trim().min(2).max(90),
	codigoBase: z.string().trim().max(24).optional().nullable(),
	precoCent: z.number().int().nonnegative(),
	ncm: z.string().regex(/^\d{8}$/, "NCM deve ter 8 dígitos"),
	cest: z.string().regex(/^\d{7}$/).optional().nullable(),
	fiscalProfileId: z.string().uuid().optional().nullable(),
	favorito: z.boolean().default(false),
});
/** Combinação na criação: EAN, preço e estoque inicial opcionais. */
const varianteNova = z.object({
	tam: z.string().trim().max(20).optional().nullable(),
	cor: z.string().trim().max(20).optional().nullable(),
	ean: z.string().regex(/^\d{8,14}$/, "EAN com 8 a 14 dígitos").optional().nullable(),
	precoCent: z.number().int().nonnegative().optional().nullable(),
	estoqueInicialMilesimos: z.number().int().min(0).max(1_000_000_000).optional().nullable(),
});
const descricaoGrade = (nome: string, tam?: string | null, cor?: string | null) => [nome, tam, cor].filter(Boolean).join(" ").slice(0, 120);
const unico = (e: unknown): never => {
	if (/UNIQUE/i.test(String(e))) throw new HTTPException(409, { message: "Código de barras, código interno ou combinação de tamanho e cor repetidos" });
	throw e;
};

/**
 * Grava combinações novas de uma grade (na criação ou ao acrescentar tamanho/cor).
 * A ordem guarda a posição do tamanho (milhares) e da cor (unidades) para o caixa mostrar na ordem cadastrada.
 */
async function gravarVariantes(
	tdb: TenantDb, userId: string, gradeId: string, base: z.infer<typeof gradeBase>,
	tamanhos: string[], cores: string[], variantes: z.infer<typeof varianteNova>[],
) {
	const existentes = await tdb.all<{ id: string; grade_tam: string | null; grade_cor: string | null; grade_ordem: number | null; codigo: string | null; ativo: number }>(
		"SELECT id, grade_tam, grade_cor, grade_ordem, codigo, ativo FROM products WHERE tenant_id = ?1 AND grade_id = ?2",
		gradeId,
	);
	// posições já usadas por tamanho e cor
	const posTam = new Map<string, number>();
	const posCor = new Map<string, number>();
	for (const e of existentes) {
		const o = e.grade_ordem ?? 0;
		if (e.grade_tam != null && !posTam.has(e.grade_tam.toLowerCase())) posTam.set(e.grade_tam.toLowerCase(), Math.floor(o / 1000));
		if (e.grade_cor != null && !posCor.has(e.grade_cor.toLowerCase())) posCor.set(e.grade_cor.toLowerCase(), o % 1000);
	}
	const pos = (m: Map<string, number>, v: string | null) => {
		if (v == null) return 0;
		const k = v.toLowerCase();
		if (!m.has(k)) m.set(k, m.size ? Math.max(...m.values()) + 1 : 0);
		return m.get(k)!;
	};
	tamanhos.forEach((t) => pos(posTam, t));
	cores.forEach((c) => pos(posCor, c));
	const tams: (string | null)[] = tamanhos.length ? tamanhos : [null];
	const cors: (string | null)[] = cores.length ? cores : [null];
	if (tams.length * cors.length > 200) throw new HTTPException(400, { message: "No máximo 200 combinações por modelo" });
	const extra = new Map(variantes.map((v) => [`${(v.tam ?? "").toLowerCase()}|${(v.cor ?? "").toLowerCase()}`, v]));
	let seq = existentes.reduce((m, e) => Math.max(m, Number(/-(\d+)$/.exec(e.codigo ?? "")?.[1] ?? 0)), 0);
	const stmts: D1PreparedStatement[] = [];
	let criadas = 0;
	for (const t of tams)
		for (const c of cors) {
			const k = `${(t ?? "").toLowerCase()}|${(c ?? "").toLowerCase()}`;
			const v = extra.get(k);
			const ja = existentes.find((e) => `${(e.grade_tam ?? "").toLowerCase()}|${(e.grade_cor ?? "").toLowerCase()}` === k);
			if (ja) {
				// combinação excluída antes: volta a valer
				if (!ja.ativo) stmts.push(tdb.prepare("UPDATE products SET ativo = 1, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE tenant_id = ?1 AND id = ?2", ja.id));
				continue;
			}
			const id = uuid();
			const estoque = v?.estoqueInicialMilesimos ?? null;
			stmts.push(
				tdb.prepare(
					`INSERT INTO products (tenant_id, id, codigo, ean, descricao, preco_cent, unidade, ncm, cest, fiscal_profile_id, favorito, estoque_milesimos,
					                       grade_id, grade_nome, grade_tam, grade_cor, grade_ordem)
					 VALUES (?1, ?2, ?3, ?4, ?5, ?6, 'UN', ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16)`,
					id, base.codigoBase ? `${base.codigoBase}-${++seq}` : null, v?.ean ?? null, descricaoGrade(base.nome, t, c), v?.precoCent ?? base.precoCent,
					base.ncm, base.cest ?? null, base.fiscalProfileId ?? null, base.favorito ? 1 : 0, estoque,
					gradeId, base.nome, t, c, pos(posTam, t) * 1000 + pos(posCor, c),
				),
			);
			if (estoque !== null)
				stmts.push(
					tdb.prepare(
						"INSERT INTO stock_moves (tenant_id, id, product_id, tipo, qtd_milesimos, motivo, user_id) VALUES (?1, ?2, ?3, 'AJUSTE', ?4, 'Saldo inicial', ?5)",
						uuid(), id, estoque, userId,
					),
				);
			criadas++;
		}
	if (stmts.length) await tdb.batch(stmts).catch(unico);
	return criadas;
}

/** Filial que recebe o cadastro da matriz (Fase 2 das filiais): não cria produtos. */
async function semCriarNaFilial(c: Context<AppEnv>) {
	if ((await modoCadastro(c.env.DB, c.get("auth").tenantId)) === "RECEBE") {
		throw new HTTPException(409, { message: "Esta loja recebe o cadastro de produtos da matriz: cadastre o produto na matriz e ele chega aqui sozinho. O estoque continua sendo desta loja." });
	}
}
/** Produto que veio da matriz: em RECEBE não muda; em MISTO só o preço (devolve o modo para o chamador decidir). */
async function vindoDaMatriz(c: Context<AppEnv>, where: string, ...params: unknown[]) {
	const modo = await modoCadastro(c.env.DB, c.get("auth").tenantId);
	if (modo === "PROPRIO") return null;
	const r = await c.get("tdb").first<{ n: number }>(`SELECT COUNT(*) AS n FROM products WHERE tenant_id = ?1 AND origem_id IS NOT NULL AND ${where}`, ...params);
	return r?.n ? modo : null;
}

export const productRoutes = new Hono<AppEnv>()
	/** Catálogo da loja. ?since=ISO devolve só o que mudou (sync incremental do PWA). */
	.get("/", async (c) => {
		const since = c.req.query("since") ?? "";
		// filial que recebe o cadastro da matriz: puxa o que mudou lá antes de responder
		if ((await modoCadastro(c.env.DB, c.get("auth").tenantId)) !== "PROPRIO") await sincronizarFilial(c.env.DB, c.get("auth").tenantId).catch((e) => console.error("cadastro do grupo", e));
		const rows = await c
			.get("tdb")
			.all(`SELECT ${PRODUCT_COLS} FROM products WHERE tenant_id = ?1 AND updated_at > ?2 ORDER BY updated_at`, since);
		return c.json({ products: rows, now: new Date().toISOString() });
	})
	.post("/", requireGerente, async (c) => {
		const p = productSchema
			.extend({
				/** Opcional: já começa controlando o estoque com este saldo (em milésimos). */
				estoqueInicialMilesimos: z.number().int().min(0).max(1_000_000_000).optional().nullable(),
				custoCent: z.number().int().min(0).optional().nullable(),
			})
			.parse(await c.req.json());
		await semCriarNaFilial(c);
		await exigirNcmValido(c.env.DB, p.ncm);
		await exigirCestValido(c.env.DB, p.ncm, p.cest);
		const id = uuid();
		const tdb = c.get("tdb");
		const temEstoque = p.estoqueInicialMilesimos !== undefined && p.estoqueInicialMilesimos !== null;
		const stmts = [
			tdb.prepare(
				`INSERT INTO products (tenant_id, id, codigo, ean, descricao, preco_cent, unidade, ncm, cest, fiscal_profile_id, favorito, estoque_milesimos, custo_cent)
				 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13)`,
				id, p.codigo ?? null, p.ean ?? null, p.descricao, p.precoCent, p.unidade, p.ncm, p.cest ?? null,
				p.fiscalProfileId ?? null, p.favorito ? 1 : 0, temEstoque ? p.estoqueInicialMilesimos : null, p.custoCent ?? null,
			),
		];
		if (temEstoque) {
			stmts.push(
				tdb.prepare(
					"INSERT INTO stock_moves (tenant_id, id, product_id, tipo, qtd_milesimos, motivo, user_id) VALUES (?1, ?2, ?3, 'AJUSTE', ?4, 'Saldo inicial', ?5)",
					uuid(), id, p.estoqueInicialMilesimos, c.get("auth").userId,
				),
			);
		}
		await tdb.batch(stmts);
		return c.json({ id }, 201);
	})
	/**
	 * Importação da planilha (o navegador lê o CSV e manda em lotes de até IMPORT_LOTE linhas).
	 * Produto que já existe (mesmo EAN, ou mesmo código interno) tem descrição, preço, unidade, NCM e CEST atualizados;
	 * o estoque dele não muda. Produto novo entra já com o estoque e o custo da planilha, se vierem.
	 */
	.post("/importar", requireGerente, async (c) => {
		const { itens } = z
			.object({
				itens: z
					.array(
						productSchema.omit({ fiscalProfileId: true, favorito: true }).extend({
							estoqueMilesimos: z.number().int().min(0).max(1_000_000_000).optional().nullable(),
							custoCent: z.number().int().min(0).optional().nullable(),
						}),
					)
					.min(1)
					.max(IMPORT_LOTE),
			})
			.parse(await c.req.json());
		await semCriarNaFilial(c);
		const tdb = c.get("tdb");
		const ncmRuins = new Set(await ncmInvalidos(c.env.DB, itens.map((i) => i.ncm)));
		const eans = itens.map((i) => i.ean).filter((v): v is string => !!v);
		const codigos = itens.map((i) => i.codigo).filter((v): v is string => !!v);
		const existentes = await tdb.all<{ id: string; ean: string | null; codigo: string | null }>(
			`SELECT id, ean, codigo FROM products WHERE tenant_id = ?1 AND (ean IN (SELECT value FROM json_each(?2)) OR codigo IN (SELECT value FROM json_each(?3)))`,
			JSON.stringify(eans), JSON.stringify(codigos),
		);
		const porEan = new Map(existentes.filter((e) => e.ean).map((e) => [e.ean, e.id]));
		const porCodigo = new Map(existentes.filter((e) => e.codigo).map((e) => [e.codigo, e.id]));
		const { userId } = c.get("auth");
		const stmts: D1PreparedStatement[] = [];
		let criados = 0;
		let atualizados = 0;
		/** Linhas puladas (posição no lote enviado). */
		const erros: { indice: number; erro: string }[] = [];
		for (const [indice, p] of itens.entries()) {
			if (ncmRuins.has(p.ncm)) {
				erros.push({ indice, erro: mensagemNcmInvalido([p.ncm]) });
				continue;
			}
			const cestRuim = await problemaCest(c.env.DB, p.ncm, p.cest);
			if (cestRuim) {
				erros.push({ indice, erro: cestRuim });
				continue;
			}
			const idEan = (p.ean && porEan.get(p.ean)) || null;
			const idCodigo = (p.codigo && porCodigo.get(p.codigo)) || null;
			if (idEan && idCodigo && idEan !== idCodigo) {
				erros.push({ indice, erro: `o código de barras ${p.ean} e o código interno ${p.codigo} são de produtos diferentes já cadastrados` });
				continue;
			}
			const id = idEan || idCodigo;
			if (id) {
				atualizados++;
				// ativo = 1: reimportar traz de volta um produto excluído
				stmts.push(
					tdb.prepare(
						`UPDATE products SET descricao = ?3, preco_cent = ?4, unidade = ?5, ncm = ?6, cest = COALESCE(?7, cest),
						        ean = COALESCE(ean, ?8), codigo = COALESCE(codigo, ?9), custo_cent = COALESCE(?10, custo_cent), ativo = 1,
						        updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')
						  WHERE tenant_id = ?1 AND id = ?2`,
						id, p.descricao, p.precoCent, p.unidade, p.ncm, p.cest ?? null, p.ean ?? null, p.codigo ?? null, p.custoCent ?? null,
					),
				);
				continue;
			}
			criados++;
			const novo = uuid();
			const temEstoque = p.estoqueMilesimos !== undefined && p.estoqueMilesimos !== null;
			stmts.push(
				tdb.prepare(
					`INSERT INTO products (tenant_id, id, codigo, ean, descricao, preco_cent, unidade, ncm, cest, estoque_milesimos, custo_cent)
					 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11)`,
					novo, p.codigo ?? null, p.ean ?? null, p.descricao, p.precoCent, p.unidade, p.ncm, p.cest ?? null, temEstoque ? p.estoqueMilesimos : null, p.custoCent ?? null,
				),
			);
			if (temEstoque) {
				stmts.push(
					tdb.prepare(
						"INSERT INTO stock_moves (tenant_id, id, product_id, tipo, qtd_milesimos, motivo, user_id) VALUES (?1, ?2, ?3, 'AJUSTE', ?4, 'Saldo inicial (planilha)', ?5)",
						uuid(), novo, p.estoqueMilesimos, userId,
					),
				);
			}
		}
		stmts.push(
			tdb.prepare("INSERT INTO audit_log (tenant_id, id, user_id, acao, dados_json) VALUES (?1, ?2, ?3, 'PRODUTOS_IMPORTADOS', ?4)", uuid(), userId, JSON.stringify({ criados, atualizados })),
		);
		try {
			await tdb.batch(stmts);
		} catch (e) {
			if (/UNIQUE/i.test(String(e))) throw new HTTPException(409, { message: "Há um código interno ou EAN repetido entre produtos diferentes. Confira a planilha." });
			throw e;
		}
		return c.json({ criados, atualizados, erros });
	})
	/**
	 * Produto com grade: gera uma combinação para cada tamanho × cor (só tamanhos ou só cores também vale).
	 * Código interno base "100" vira 100-1, 100-2…
	 */
	.post("/grade", requireGerente, async (c) => {
		const b = gradeBase
			.extend({ tamanhos: listaGrade(30, "Tamanho"), cores: listaGrade(30, "Cor"), variantes: z.array(varianteNova).max(200).default([]) })
			.parse(await c.req.json());
		await exigirNcmValido(c.env.DB, b.ncm);
		await exigirCestValido(c.env.DB, b.ncm, b.cest);
		if (!b.tamanhos.length && !b.cores.length) throw new HTTPException(400, { message: "Informe os tamanhos, as cores ou os dois" });
		await semCriarNaFilial(c);
		const gradeId = uuid();
		const criadas = await gravarVariantes(c.get("tdb"), c.get("auth").userId, gradeId, b, b.tamanhos, b.cores, b.variantes);
		return c.json({ gradeId, criadas }, 201);
	})
	/** Acrescenta tamanhos e/ou cores a uma grade (cria as combinações que faltam). */
	.post("/grade/:gradeId/variantes", requireGerente, async (c) => {
		const b = z
			.object({ tamanhos: listaGrade(30, "Tamanho"), cores: listaGrade(30, "Cor"), variantes: z.array(varianteNova).max(200).default([]) })
			.parse(await c.req.json());
		const tdb = c.get("tdb");
		const gradeId = c.req.param("gradeId");
		await semCriarNaFilial(c);
		if (await vindoDaMatriz(c, "grade_id = ?2", gradeId)) throw new HTTPException(409, { message: "Esta grade vem da matriz: os tamanhos e cores novos são criados lá." });
		const modelo = await tdb.all<{ grade_nome: string; grade_tam: string | null; grade_cor: string | null; preco_cent: number; ncm: string; cest: string | null; fiscal_profile_id: string | null; favorito: number; codigo: string | null }>(
			"SELECT grade_nome, grade_tam, grade_cor, preco_cent, ncm, cest, fiscal_profile_id, favorito, codigo FROM products WHERE tenant_id = ?1 AND grade_id = ?2 ORDER BY grade_ordem",
			gradeId,
		);
		if (!modelo.length) throw new HTTPException(404, { message: "Grade não encontrada" });
		const m = modelo[0];
		// os tamanhos/cores atuais entram no cruzamento para gerar as combinações novas
		const tamAtuais = [...new Set(modelo.map((x) => x.grade_tam).filter((x): x is string => x != null))];
		const corAtuais = [...new Set(modelo.map((x) => x.grade_cor).filter((x): x is string => x != null))];
		const base = { nome: m.grade_nome, codigoBase: /^(.*)-\d+$/.exec(m.codigo ?? "")?.[1] ?? null, precoCent: m.preco_cent, ncm: m.ncm, cest: m.cest, fiscalProfileId: m.fiscal_profile_id, favorito: !!m.favorito };
		const junta = (a: string[], b2: string[]) => [...a, ...b2.filter((x) => !a.some((y) => y.toLowerCase() === x.toLowerCase()))];
		const criadas = await gravarVariantes(tdb, c.get("auth").userId, gradeId, base, junta(tamAtuais, b.tamanhos), junta(corAtuais, b.cores), b.variantes);
		return c.json({ criadas });
	})
	/**
	 * Edita o modelo inteiro: nome, NCM, CEST, perfil fiscal e favorito valem para todas as combinações;
	 * precoCent (se vier) troca o preço de todas. Em variantes: EAN, preço e exclusão de cada combinação.
	 */
	.put("/grade/:gradeId", requireGerente, async (c) => {
		const b = gradeBase
			.omit({ precoCent: true, codigoBase: true })
			.extend({
				precoCent: z.number().int().nonnegative().optional().nullable(),
				variantes: z
					.array(z.object({ id: z.string().uuid(), ean: z.string().regex(/^\d{8,14}$/, "EAN com 8 a 14 dígitos").optional().nullable(), precoCent: z.number().int().nonnegative(), ativo: z.boolean().default(true) }))
					.max(200)
					.default([]),
			})
			.parse(await c.req.json());
		await exigirNcmValido(c.env.DB, b.ncm);
		await exigirCestValido(c.env.DB, b.ncm, b.cest);
		const tdb = c.get("tdb");
		const gradeId = c.req.param("gradeId");
		const modoG = await vindoDaMatriz(c, "grade_id = ?2", gradeId);
		if (modoG) {
			throw new HTTPException(409, {
				message: modoG === "MISTO" ? "Esta grade vem da matriz. Para ter preço próprio nesta loja, edite cada tamanho/cor na lista de produtos." : "Esta grade vem da matriz e só muda lá.",
			});
		}
		const stmts: D1PreparedStatement[] = [
			tdb.prepare(
				`UPDATE products SET grade_nome = ?3, descricao = substr(trim(?3 || COALESCE(' ' || grade_tam, '') || COALESCE(' ' || grade_cor, '')), 1, 120),
				        ncm = ?4, cest = ?5, fiscal_profile_id = ?6, favorito = ?7, preco_cent = COALESCE(?8, preco_cent),
				        updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')
				  WHERE tenant_id = ?1 AND grade_id = ?2`,
				gradeId, b.nome, b.ncm, b.cest ?? null, b.fiscalProfileId ?? null, b.favorito ? 1 : 0, b.precoCent ?? null,
			),
			...b.variantes.map((v) =>
				tdb.prepare(
					`UPDATE products SET ean = ?4, ativo = ?5, preco_cent = CASE WHEN ?6 IS NULL THEN ?7 ELSE preco_cent END,
					        updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')
					  WHERE tenant_id = ?1 AND id = ?2 AND grade_id = ?3`,
					v.id, gradeId, v.ean ?? null, v.ativo ? 1 : 0, b.precoCent ?? null, v.precoCent,
				),
			),
		];
		const r = await tdb.batch(stmts).catch(unico);
		if (!r[0].meta.changes) throw new HTTPException(404, { message: "Grade não encontrada" });
		return c.json({ ok: true });
	})
	.put("/:id", requireGerente, async (c) => {
		const p = productSchema.parse(await c.req.json());
		const modo = await vindoDaMatriz(c, "id = ?2", c.req.param("id"));
		if (modo !== "MISTO") {
			await exigirNcmValido(c.env.DB, p.ncm);
			await exigirCestValido(c.env.DB, p.ncm, p.cest);
		}
		if (modo === "RECEBE") throw new HTTPException(409, { message: "Este produto vem da matriz e só muda lá. O estoque desta loja você ajusta em Estoque." });
		if (modo === "MISTO") {
			// misto: só o preço é desta loja; o resto continua vindo da matriz
			await c.get("tdb").run(
				"UPDATE products SET preco_cent = ?3, preco_local = 1, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE tenant_id = ?1 AND id = ?2",
				c.req.param("id"), p.precoCent,
			);
			return c.json({ ok: true, aviso: "Produto da matriz: só o preço foi alterado nesta loja. Descrição, códigos e dados fiscais continuam vindo da matriz." });
		}
		const r = await c
			.get("tdb")
			.run(
				`UPDATE products SET codigo = ?3, ean = ?4, descricao = ?5, preco_cent = ?6, unidade = ?7, ncm = ?8, cest = ?9,
				        fiscal_profile_id = ?10, favorito = ?11, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')
				  WHERE tenant_id = ?1 AND id = ?2`,
				c.req.param("id"), p.codigo ?? null, p.ean ?? null, p.descricao, p.precoCent, p.unidade, p.ncm, p.cest ?? null,
				p.fiscalProfileId ?? null, p.favorito ? 1 : 0,
			);
		if (!r.meta.changes) throw new HTTPException(404, { message: "Produto não encontrado" });
		return c.json({ ok: true });
	})
	/** Exclusão lógica: vendas antigas continuam apontando para o produto. */
	/** Misto: volta a usar o preço da matriz neste produto. */
	.post("/:id/preco-matriz", requireGerente, async (c) => {
		const r = await c.get("tdb").run(
			`UPDATE products SET preco_local = 0, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now'),
			        preco_cent = COALESCE((SELECT m.preco_cent FROM products m WHERE m.id = products.origem_id), preco_cent)
			  WHERE tenant_id = ?1 AND id = ?2 AND origem_id IS NOT NULL`,
			c.req.param("id"),
		);
		if (!r.meta.changes) throw new HTTPException(404, { message: "Produto da matriz não encontrado" });
		return c.json({ ok: true });
	})
	.delete("/:id", requireGerente, async (c) => {
		if (await vindoDaMatriz(c, "id = ?2", c.req.param("id"))) throw new HTTPException(409, { message: "Este produto vem da matriz: para tirar das lojas, exclua na matriz." });
		await c
			.get("tdb")
			.run(
				"UPDATE products SET ativo = 0, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE tenant_id = ?1 AND id = ?2",
				c.req.param("id"),
			);
		return c.json({ ok: true });
	});

export const fiscalProfileRoutes = new Hono<AppEnv>().get("/", async (c) =>
	c.json({
		profiles: await c
			.get("tdb")
			.all("SELECT id, nome, cfop, csosn_cst, origem, pis_cofins_cst, cest_padrao, padrao FROM fiscal_profiles WHERE tenant_id = ?1 ORDER BY padrao DESC, nome"),
	}),
);

const pin = z.string().regex(/^\d{4,6}$/, "PIN de 4 a 6 números");
const userSchema = z.object({
	nome: z.string().trim().min(2, "Informe o nome").max(60),
	pin,
	papel: z.enum(["GERENTE", "OPERADOR"]).default("OPERADOR"),
	limiteDescontoPct: z.number().int().min(0).max(100).default(5),
	/** Gerente pode ter e-mail e senha para entrar pelo login (além do PIN). */
	email: z.union([z.email("E-mail inválido"), z.literal("")]).optional(),
	senha: z.string().min(8, "Senha com pelo menos 8 caracteres").optional(),
});
const userUpdateSchema = z.object({
	nome: z.string().trim().min(2).max(60).optional(),
	pin: pin.optional(),
	papel: z.enum(["GERENTE", "OPERADOR"]).optional(),
	limiteDescontoPct: z.number().int().min(0).max(100).optional(),
	ativo: z.boolean().optional(),
});

/** Usuários ativos não podem passar do limite do plano (criar ou reativar). */
async function conferirLimiteUsuarios(tdb: TenantDb) {
	const [t, n, ad] = await Promise.all([
		tdb.tenant<{ plano: string; usuarios_custom: number | null }>("plano, usuarios_custom"),
		tdb.first<{ n: number }>("SELECT COUNT(*) AS n FROM users WHERE tenant_id = ?1 AND ativo = 1 AND vinculo_user_id IS NULL"),
		tdb.first<{ n: number }>(SQL_USUARIOS_ADICIONAIS),
	]);
	const p = planoDe(t?.plano);
	const adicionais = ad?.n ?? 0;
	const limite = limiteUsuarios(t?.plano, t?.usuarios_custom, adicionais);
	if ((n?.n ?? 0) >= limite) {
		const preco = brlCent(tabelaPlanos().modulos.USUARIOS.precoCent);
		throw new HTTPException(409, {
			message:
				(t?.usuarios_custom != null
					? `Sua loja permite ${limite} usuários ativos.`
					: `O plano ${p.nome}${adicionais ? ` com ${adicionais} usuário(s) adicional(is)` : ""} permite ${limite} usuários ativos.`) +
				` Desative um usuário ou contrate mais um em engrenagem › Plano e adicionais › Usuário adicional (${preco}/mês por usuário).`,
		});
	}
}

type UserRow = { id: string; nome: string; papel: string; ativo: number; email: string | null };

export const userRoutes = new Hono<AppEnv>()
	/**
	 * Gerente: todos os usuários (inclusive inativos) para a tela Operadores.
	 * Demais: só os ativos, para a tela "quem vai operar o caixa?". Nunca devolve hashes.
	 */
	.get("/", async (c) => {
		const tdb = c.get("tdb");
		if (c.get("auth").papel === "GERENTE") {
			return c.json({
				users: await tdb.all(
					`SELECT id, nome, email, papel, limite_desconto_pct, ativo, (pin_hash IS NOT NULL) AS tem_pin, criado_em
					   FROM users WHERE tenant_id = ?1 AND vinculo_user_id IS NULL ORDER BY ativo DESC, nome`,
				),
			});
		}
		return c.json({ users: await tdb.all("SELECT id, nome, papel FROM users WHERE tenant_id = ?1 AND ativo = 1 AND vinculo_user_id IS NULL ORDER BY nome") });
	})

	.post("/", requireGerente, async (c) => {
		const u = userSchema.parse(await c.req.json());
		if (u.email && !u.senha) throw new HTTPException(422, { message: "Informe a senha para o login por e-mail" });
		if (u.email && u.papel !== "GERENTE") throw new HTTPException(422, { message: "Só gerente entra por e-mail; operador usa o PIN" });
		const id = uuid();
		const tdb = c.get("tdb");
		await conferirLimiteUsuarios(tdb);
		try {
			await tdb.batch([
				tdb.prepare(
					"INSERT INTO users (tenant_id, id, nome, email, senha_hash, pin_hash, papel, limite_desconto_pct) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)",
					id, u.nome, u.email || null, u.email && u.senha ? await hashSecret(u.senha) : null, await hashSecret(u.pin), u.papel,
					u.papel === "GERENTE" ? Math.max(u.limiteDescontoPct, 0) : u.limiteDescontoPct,
				),
				tdb.prepare(
					"INSERT INTO audit_log (tenant_id, id, user_id, acao, alvo, dados_json) VALUES (?1, ?2, ?3, 'USUARIO_CRIADO', ?4, ?5)",
					uuid(), c.get("auth").userId, id, JSON.stringify({ nome: u.nome, papel: u.papel, limiteDescontoPct: u.limiteDescontoPct }),
				),
			]);
		} catch (e) {
			if (/UNIQUE/i.test(String(e))) throw new HTTPException(409, { message: "Este e-mail já está em uso" });
			throw e;
		}
		return c.json({ id }, 201);
	})

	.put("/:id", requireGerente, async (c) => {
		const d = userUpdateSchema.parse(await c.req.json());
		const id = c.req.param("id");
		const { userId } = c.get("auth");
		const tdb = c.get("tdb");
		const alvo = await tdb.first<UserRow>("SELECT id, nome, papel, ativo, email FROM users WHERE tenant_id = ?1 AND id = ?2", id);
		if (!alvo) throw new HTTPException(404, { message: "Usuário não encontrado" });
		if (d.ativo === true && !alvo.ativo) await conferirLimiteUsuarios(tdb);

		const perdeGerencia = alvo.papel === "GERENTE" && (d.papel === "OPERADOR" || d.ativo === false);
		if (perdeGerencia) {
			if (id === userId) throw new HTTPException(422, { message: "Você não pode tirar o seu próprio acesso de gerente. Peça a outro gerente." });
			const outros = await tdb.first<{ n: number }>(
				"SELECT COUNT(*) AS n FROM users WHERE tenant_id = ?1 AND papel = 'GERENTE' AND ativo = 1 AND id <> ?2 AND vinculo_user_id IS NULL", id,
			);
			if (!outros?.n) throw new HTTPException(422, { message: "A loja precisa ter pelo menos um gerente ativo" });
		}

		const stmts = [
			tdb.prepare(
				`UPDATE users SET nome = COALESCE(?3, nome), papel = COALESCE(?4, papel), limite_desconto_pct = COALESCE(?5, limite_desconto_pct),
				        ativo = COALESCE(?6, ativo), pin_hash = COALESCE(?7, pin_hash)
				  WHERE tenant_id = ?1 AND id = ?2`,
				id, d.nome ?? null, d.papel ?? null, d.limiteDescontoPct ?? null, d.ativo === undefined ? null : d.ativo ? 1 : 0, d.pin ? await hashSecret(d.pin) : null,
			),
			tdb.prepare(
				"INSERT INTO audit_log (tenant_id, id, user_id, acao, alvo, dados_json) VALUES (?1, ?2, ?3, 'USUARIO_ALTERADO', ?4, ?5)",
				uuid(), userId, id, JSON.stringify({ ...d, pin: d.pin ? "***" : undefined }),
			),
		];
		// PIN novo libera um bloqueio por tentativas erradas.
		if (d.pin) stmts.push(tdb.prepare("INSERT INTO audit_log (tenant_id, id, user_id, acao, alvo) VALUES (?1, ?2, ?3, 'PIN_REDEFINIDO', ?4)", uuid(), userId, id));
		// Desativado ou rebaixado: derruba as sessões abertas dele (o acesso muda na hora).
		if (d.ativo === false || perdeGerencia) stmts.push(tdb.prepare("DELETE FROM sessions WHERE tenant_id = ?1 AND user_id = ?2", id));
		await tdb.batch(stmts);
		return c.json({ ok: true });
	});

const tenantSettingsSchema = z.object({
	nomeFantasia: z.string().trim().max(60).optional(),
	ie: z.string().trim().max(20).optional(),
	ambiente: z.enum(["SANDBOX", "HOMOLOGACAO", "PRODUCAO"]).optional(),
	serieNfce: z.number().int().min(1).max(999).optional(),
	chavePix: z.string().trim().max(77).optional(),
	/** Telefone/WhatsApp da loja com DDD (10 ou 11 dígitos). "" remove. */
	telefone: z
		.string()
		.transform((s) => s.replace(/\D/g, ""))
		.pipe(z.string().regex(/^(\d{10,11})?$/, "Telefone inválido: use DDD + número"))
		.optional(),
	devnotaCompanyUuid: z.union([z.string().uuid("UUID da empresa no ambiente criptografado inválido"), z.literal("")]).optional(),
	/** Token próprio da loja (opcional). Sem ele, vale o token da plataforma (secret DEVNOTA_TOKEN). "" remove. */
	devnotaToken: z.union([z.string().min(10), z.literal("")]).optional(),
});

const TENANT_COLS =
	"id, slug, cnpj, razao_social, nome_fantasia, ie, uf, regime, ambiente, cobranca, serie_nfce, chave_pix, devnota_company_uuid, (devnota_token_enc IS NOT NULL) AS devnota_token_proprio, telefone, logradouro, numero, complemento, bairro, municipio, cep";

export const tenantRoutes = new Hono<AppEnv>()
	.get("/", async (c) => {
		const env = c.env as Env & { DEVNOTA_TOKEN?: string };
		return c.json({ tenant: await c.get("tdb").tenant(TENANT_COLS), devnotaTokenPlataforma: !!env.DEVNOTA_TOKEN });
	})
	.put("/", requireGerente, async (c) => {
		const s = tenantSettingsSchema.parse(await c.req.json());
		const tdb = c.get("tdb");
		if (s.ambiente === "PRODUCAO") {
			const t = await tdb.tenant<{ ie: string | null; devnota_company_uuid: string | null; cobranca: string | null; ambiente: string }>("ie, devnota_company_uuid, cobranca, ambiente");
			const ie = s.ie ?? t?.ie;
			const comp = s.devnotaCompanyUuid ?? t?.devnota_company_uuid;
			if (!ie || !comp) throw new HTTPException(422, { message: "Para ativar PRODUÇÃO informe a Inscrição Estadual e o UUID da empresa no ambiente criptografado" });
			// teste grátis: só Treino e Homologação
			if (t?.cobranca === "TESTE" && t.ambiente !== "PRODUCAO") throw new HTTPException(409, { message: MSG_TESTE_PRODUCAO });
			// Plano Grátis: não emite nota fiscal
			if (t?.cobranca === "GRATIS" && t.ambiente !== "PRODUCAO") throw new HTTPException(409, { message: MSG_GRATIS_PRODUCAO });
		}
		const token = s.devnotaToken ? await encryptSecret(c.env, s.devnotaToken) : null;
		await c.env.DB.prepare(
			`UPDATE tenants SET
			   nome_fantasia = COALESCE(?2, nome_fantasia), ie = COALESCE(?3, ie), ambiente = COALESCE(?4, ambiente),
			   serie_nfce = COALESCE(?5, serie_nfce), chave_pix = COALESCE(?6, chave_pix),
			   telefone = CASE WHEN ?10 IS NULL THEN telefone WHEN ?10 = '' THEN NULL ELSE ?10 END,
			   devnota_company_uuid = CASE WHEN ?7 IS NULL THEN devnota_company_uuid WHEN ?7 = '' THEN NULL ELSE ?7 END,
			   devnota_token_enc = CASE WHEN ?9 = 1 THEN NULL WHEN ?8 IS NULL THEN devnota_token_enc ELSE ?8 END
			 WHERE id = ?1`,
		)
			.bind(
				tdb.tenantId, s.nomeFantasia ?? null, s.ie ?? null, s.ambiente ?? null, s.serieNfce ?? null, s.chavePix ?? null,
				s.devnotaCompanyUuid ?? null, token, s.devnotaToken === "" ? 1 : 0, s.telefone ?? null,
			)
			.run();
		await tdb.run(
			"INSERT INTO audit_log (tenant_id, id, user_id, acao, dados_json) VALUES (?1, ?2, ?3, 'CONFIG_LOJA', ?4)",
			crypto.randomUUID(), c.get("auth").userId, JSON.stringify({ ...s, devnotaToken: s.devnotaToken ? "***" : undefined }),
		);
		return c.json({ ok: true });
	})
	/** Testa a conexão com a DevNota usando a configuração atual da loja. */
	.get("/devnota", requireGerente, async (c) => {
		const { tenantId } = c.get("auth");
		return c.json(await c.env.TENANT.get(c.env.TENANT.idFromName(tenantId)).diagnostico(tenantId));
	});
