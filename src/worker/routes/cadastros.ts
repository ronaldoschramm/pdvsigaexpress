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
	nomeFantasia: z.string().trim().max(60).optional(),
	ie: z.string().trim().max(20).optional(),
	ambiente: z.enum(["SANDBOX", "HOMOLOGACAO", "PRODUCAO"]).optional(),
	serieNfce: z.number().int().min(1).max(999).optional(),
	chavePix: z.string().trim().max(77).optional(),
	devnotaCompanyUuid: z.union([z.string().uuid("UUID da empresa DevNota inválido"), z.literal("")]).optional(),
	/** Token próprio da loja (opcional). Sem ele, vale o token da plataforma (secret DEVNOTA_TOKEN). "" remove. */
	devnotaToken: z.union([z.string().min(10), z.literal("")]).optional(),
});

const TENANT_COLS =
	"id, slug, cnpj, razao_social, nome_fantasia, ie, uf, regime, ambiente, serie_nfce, chave_pix, devnota_company_uuid, (devnota_token_enc IS NOT NULL) AS devnota_token_proprio";

export const tenantRoutes = new Hono<AppEnv>()
	.get("/", async (c) => {
		const env = c.env as Env & { DEVNOTA_TOKEN?: string };
		return c.json({ tenant: await c.get("tdb").tenant(TENANT_COLS), devnotaTokenPlataforma: !!env.DEVNOTA_TOKEN });
	})
	.put("/", requireGerente, async (c) => {
		const s = tenantSettingsSchema.parse(await c.req.json());
		const tdb = c.get("tdb");
		if (s.ambiente === "PRODUCAO") {
			const t = await tdb.tenant<{ ie: string | null; devnota_company_uuid: string | null }>("ie, devnota_company_uuid");
			const ie = s.ie ?? t?.ie;
			const comp = s.devnotaCompanyUuid ?? t?.devnota_company_uuid;
			if (!ie || !comp) throw new HTTPException(422, { message: "Para ativar PRODUÇÃO informe a Inscrição Estadual e o UUID da empresa na DevNota" });
		}
		const token = s.devnotaToken ? await encryptSecret(c.env, s.devnotaToken) : null;
		await c.env.DB.prepare(
			`UPDATE tenants SET
			   nome_fantasia = COALESCE(?2, nome_fantasia), ie = COALESCE(?3, ie), ambiente = COALESCE(?4, ambiente),
			   serie_nfce = COALESCE(?5, serie_nfce), chave_pix = COALESCE(?6, chave_pix),
			   devnota_company_uuid = CASE WHEN ?7 IS NULL THEN devnota_company_uuid WHEN ?7 = '' THEN NULL ELSE ?7 END,
			   devnota_token_enc = CASE WHEN ?9 = 1 THEN NULL WHEN ?8 IS NULL THEN devnota_token_enc ELSE ?8 END
			 WHERE id = ?1`,
		)
			.bind(
				tdb.tenantId, s.nomeFantasia ?? null, s.ie ?? null, s.ambiente ?? null, s.serieNfce ?? null, s.chavePix ?? null,
				s.devnotaCompanyUuid ?? null, token, s.devnotaToken === "" ? 1 : 0,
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
