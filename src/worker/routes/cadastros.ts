import { Hono } from "hono";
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

const PRODUCT_COLS =
	"id, codigo, ean, descricao, preco_cent, unidade, ncm, cest, fiscal_profile_id, favorito, ativo, updated_at";

export const productRoutes = new Hono<AppEnv>()
	/** Catálogo da loja. ?since=ISO devolve só o que mudou (sync incremental do PWA). */
	.get("/", async (c) => {
		const since = c.req.query("since") ?? "";
		const rows = await c
			.get("tdb")
			.all(`SELECT ${PRODUCT_COLS} FROM products WHERE tenant_id = ?1 AND updated_at > ?2 ORDER BY updated_at`, since);
		return c.json({ products: rows, now: new Date().toISOString() });
	})
	.post("/", requireGerente, async (c) => {
		const p = productSchema.parse(await c.req.json());
		const id = uuid();
		await c
			.get("tdb")
			.run(
				`INSERT INTO products (tenant_id, id, codigo, ean, descricao, preco_cent, unidade, ncm, cest, fiscal_profile_id, favorito)
				 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11)`,
				id, p.codigo ?? null, p.ean ?? null, p.descricao, p.precoCent, p.unidade, p.ncm, p.cest ?? null,
				p.fiscalProfileId ?? null, p.favorito ? 1 : 0,
			);
		return c.json({ id }, 201);
	})
	.put("/:id", requireGerente, async (c) => {
		const p = productSchema.parse(await c.req.json());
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
	.delete("/:id", requireGerente, async (c) => {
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

const userSchema = z.object({
	nome: z.string().trim().min(2),
	pin: z.string().regex(/^\d{4}$/),
	papel: z.enum(["GERENTE", "OPERADOR"]).default("OPERADOR"),
	limiteDescontoPct: z.number().int().min(0).max(100).default(5),
});

export const userRoutes = new Hono<AppEnv>()
	/** Lista para a tela "quem vai operar o caixa?" (sem hashes). */
	.get("/", async (c) =>
		c.json({
			users: await c
				.get("tdb")
				.all("SELECT id, nome, papel, limite_desconto_pct FROM users WHERE tenant_id = ?1 AND ativo = 1 ORDER BY nome"),
		}),
	)
	.post("/", requireGerente, async (c) => {
		const u = userSchema.parse(await c.req.json());
		const id = uuid();
		await c
			.get("tdb")
			.run(
				"INSERT INTO users (tenant_id, id, nome, pin_hash, papel, limite_desconto_pct) VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
				id, u.nome, await hashSecret(u.pin), u.papel, u.limiteDescontoPct,
			);
		return c.json({ id }, 201);
	});

const tenantSettingsSchema = z.object({
	nomeFantasia: z.string().optional(),
	ie: z.string().optional(),
	ambiente: z.enum(["HOMOLOGACAO", "PRODUCAO"]).optional(),
	serieNfce: z.number().int().min(1).max(999).optional(),
	chavePix: z.string().max(77).optional(),
	devnotaToken: z.string().min(10).optional(),
	endereco: z
		.object({
			logradouro: z.string(), numero: z.string(), bairro: z.string(),
			municipio: z.string(), codigoMunicipio: z.string().regex(/^\d{7}$/), cep: z.string(),
		})
		.optional(),
});

export const tenantRoutes = new Hono<AppEnv>().put("/", requireGerente, async (c) => {
	const s = tenantSettingsSchema.parse(await c.req.json());
	const tdb = c.get("tdb");
	const token = s.devnotaToken ? await encryptSecret(c.env, s.devnotaToken) : null;
	await c.env.DB.prepare(
		`UPDATE tenants SET
		   nome_fantasia = COALESCE(?2, nome_fantasia), ie = COALESCE(?3, ie), ambiente = COALESCE(?4, ambiente),
		   serie_nfce = COALESCE(?5, serie_nfce), chave_pix = COALESCE(?6, chave_pix),
		   devnota_token_enc = COALESCE(?7, devnota_token_enc), endereco_json = COALESCE(?8, endereco_json)
		 WHERE id = ?1`,
	)
		.bind(
			tdb.tenantId, s.nomeFantasia ?? null, s.ie ?? null, s.ambiente ?? null, s.serieNfce ?? null,
			s.chavePix ?? null, token, s.endereco ? JSON.stringify(s.endereco) : null,
		)
		.run();
	return c.json({ ok: true });
});
