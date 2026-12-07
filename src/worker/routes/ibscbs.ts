import { Hono } from "hono";
import { HTTPException } from "hono/http-exception";
import { z } from "zod";
import { uuid } from "../lib/crypto";
import { requireGerente } from "../middleware/auth";
import { credenciaisDevNota } from "../fiscal/devnota-admin";
import { hojeBrasilia, INICIO_NORMAL, INICIO_SIMPLES, prontidaoIbsCbs, validarClassificacao, type LojaIbsCbs, type PerfilIbsCbs } from "../fiscal/ibscbs";
import type { AppEnv } from "../types";

const pct = z.number().min(0).max(100).nullable();
const aliquotasSchema = z.object({ ibsSimplesPct: pct, cbsSimplesPct: pct, cbsPct: pct, ibsUfPct: pct, ibsMunPct: pct });
const perfilSchema = z
	.object({
		cst: z.string().regex(/^\d{3}$/, "CST com 3 números"),
		cclasstrib: z.string().regex(/^\d{6}$/, "cClassTrib com 6 números"),
		reducaoPct: pct.optional(),
	})
	.superRefine((p, ctx) => {
		const e = validarClassificacao(p.cst, p.cclasstrib);
		if (e) ctx.addIssue({ code: "custom", message: e, path: ["cclasstrib"] });
	});

/** Tabela mínima, usada quando a tabela da Receita (via DevNota) não está disponível. */
const TABELA_BASICA = [
	{ cst: "000", descricao: "Tributação integral", classificacoes: [{ cClassTrib: "000001", descricao: "Situações tributadas integralmente pelo IBS e CBS." }] },
];

type Tabela = typeof TABELA_BASICA;

const COLS_LOJA = "regime, regime_normal, ibs_simples_pct, cbs_simples_pct, cbs_pct, ibs_uf_pct, ibs_mun_pct, pis_pct, cofins_pct, devnota_token_enc";

/** Regime normal: ICMS do perfil fiscal (CST + alíquota do ICMS próprio no CST 00). */
const icmsSchema = z
	.object({ cst: z.enum(["00", "40", "41", "50", "60"]), icmsPct: z.number().gt(0).max(40).nullable() })
	.refine((x) => x.cst !== "00" || x.icmsPct != null, { message: "CST 00 precisa da alíquota do ICMS", path: ["icmsPct"] });
const pisCofinsSchema = z.object({ pisPct: z.number().min(0).max(10), cofinsPct: z.number().min(0).max(20) });

/** Configuração do IBS/CBS (reforma tributária) da loja. Montado em /api/tenant/fiscal/ibscbs. */
export const ibscbsRoutes = new Hono<AppEnv>();
ibscbsRoutes.use("*", requireGerente);

ibscbsRoutes.get("/", async (c) => {
		const tdb = c.get("tdb");
		const loja = (await tdb.tenant<LojaIbsCbs & { devnota_token_enc: string | null }>(COLS_LOJA))!;
		const perfis = await tdb.all<PerfilIbsCbs & { id: string; nome: string; padrao: number; csosn_cst: string }>(
			"SELECT id, nome, padrao, csosn_cst, icms_pct, ibscbs_cst, ibscbs_cclasstrib, ibscbs_reducao_pct FROM fiscal_profiles WHERE tenant_id = ?1 ORDER BY padrao DESC, nome",
		);
		const { devnota_token_enc: _, ...dados } = loja;
		return c.json({
			loja: dados,
			perfis,
			prontidao: prontidaoIbsCbs(loja, perfis),
			obrigatorioDesde: loja.regime === "SIMPLES" ? INICIO_SIMPLES : loja.regime === "NORMAL" ? INICIO_NORMAL : null,
			hoje: hojeBrasilia(),
		});
});

ibscbsRoutes.put("/aliquotas", async (c) => {
		const d = aliquotasSchema.parse(await c.req.json());
		const tdb = c.get("tdb");
		await c.env.DB.batch([
			// tenants não tem tenant_id: a chave é o id da própria loja (vem da sessão, nunca do corpo)
			c.env.DB.prepare(
				"UPDATE tenants SET ibs_simples_pct = ?2, cbs_simples_pct = ?3, cbs_pct = ?4, ibs_uf_pct = ?5, ibs_mun_pct = ?6 WHERE id = ?1",
			).bind(tdb.tenantId, d.ibsSimplesPct, d.cbsSimplesPct, d.cbsPct, d.ibsUfPct, d.ibsMunPct),
			tdb.prepare(
				"INSERT INTO audit_log (tenant_id, id, user_id, acao, alvo, dados_json) VALUES (?1, ?2, ?3, 'IBSCBS_ALIQUOTAS', NULL, ?4)",
				uuid(), c.get("auth").userId, JSON.stringify(d),
			),
		]);
		return c.json({ ok: true });
});

ibscbsRoutes.put("/perfis/:id", async (c) => {
		const d = perfilSchema.parse(await c.req.json());
		const tdb = c.get("tdb");
		const id = c.req.param("id");
		const r = await tdb.run(
			"UPDATE fiscal_profiles SET ibscbs_cst = ?3, ibscbs_cclasstrib = ?4, ibscbs_reducao_pct = ?5 WHERE tenant_id = ?1 AND id = ?2",
			id, d.cst, d.cclasstrib, d.reducaoPct ?? null,
		);
		if (!r.meta.changes) throw new HTTPException(404, { message: "Perfil fiscal não encontrado" });
		await tdb.run(
			"INSERT INTO audit_log (tenant_id, id, user_id, acao, alvo, dados_json) VALUES (?1, ?2, ?3, 'IBSCBS_PERFIL', ?4, ?5)",
			uuid(), c.get("auth").userId, id, JSON.stringify(d),
		);
		return c.json({ ok: true });
});

/** Regime normal: CST do ICMS e alíquota do ICMS próprio de um perfil fiscal. */
ibscbsRoutes.put("/perfis/:id/icms", async (c) => {
		const d = icmsSchema.parse(await c.req.json());
		const tdb = c.get("tdb");
		const loja = (await tdb.tenant<{ regime: string }>("regime"))!;
		if (loja.regime !== "NORMAL") throw new HTTPException(409, { message: "Só lojas do regime normal usam CST do ICMS (no Simples vale o CSOSN)" });
		const id = c.req.param("id");
		const r = await tdb.run(
			"UPDATE fiscal_profiles SET csosn_cst = ?3, icms_pct = ?4 WHERE tenant_id = ?1 AND id = ?2",
			id, d.cst, d.cst === "00" ? d.icmsPct : null,
		);
		if (!r.meta.changes) throw new HTTPException(404, { message: "Perfil fiscal não encontrado" });
		await tdb.run(
			"INSERT INTO audit_log (tenant_id, id, user_id, acao, alvo, dados_json) VALUES (?1, ?2, ?3, 'ICMS_PERFIL', ?4, ?5)",
			uuid(), c.get("auth").userId, id, JSON.stringify(d),
		);
		return c.json({ ok: true });
});

/** Regime normal: alíquotas do PIS e da COFINS da loja. */
ibscbsRoutes.put("/pis-cofins", async (c) => {
		const d = pisCofinsSchema.parse(await c.req.json());
		const tdb = c.get("tdb");
		await c.env.DB.batch([
			c.env.DB.prepare("UPDATE tenants SET pis_pct = ?2, cofins_pct = ?3 WHERE id = ?1").bind(tdb.tenantId, d.pisPct, d.cofinsPct),
			tdb.prepare(
				"INSERT INTO audit_log (tenant_id, id, user_id, acao, alvo, dados_json) VALUES (?1, ?2, ?3, 'PIS_COFINS', NULL, ?4)",
				uuid(), c.get("auth").userId, JSON.stringify(d),
			),
		]);
		return c.json({ ok: true });
});

/** CST e cClassTrib aceitos na NFC-e (Calculadora de Tributos da Receita, via DevNota), com cache de 1 dia. */
ibscbsRoutes.get("/classificacoes", async (c) => {
		const loja = (await c.get("tdb").tenant<{ devnota_token_enc: string | null }>("devnota_token_enc"))!;
		const cred = await credenciaisDevNota(c.env, loja.devnota_token_enc);
		if (!cred) return c.json({ fonte: "basica", tabela: TABELA_BASICA });
		const url = `${cred.baseUrl}/v2/tabelas/ibscbs/classificacoes?documento=nfce&data=${hojeBrasilia()}`;
		const chaveCache = new Request(`https://cache.pdvexpress/ibscbs/${hojeBrasilia()}`);
		const cache = (caches as unknown as { default: Cache }).default;
		const guardado = await cache.match(chaveCache);
		if (guardado) return c.json({ fonte: "receita", tabela: (await guardado.json()) as Tabela });
		try {
			const res = await fetch(url, { headers: { Authorization: `Bearer ${cred.token}`, Accept: "application/json" }, signal: AbortSignal.timeout(8000) });
			const tabela = (await res.json()) as Tabela;
			if (!res.ok || !Array.isArray(tabela)) return c.json({ fonte: "basica", tabela: TABELA_BASICA, aviso: "Tabela da Receita indisponível agora; mostrando só a tributação integral." });
			c.executionCtx.waitUntil(cache.put(chaveCache, new Response(JSON.stringify(tabela), { headers: { "Cache-Control": "max-age=86400" } })));
			return c.json({ fonte: "receita", tabela });
		} catch {
			return c.json({ fonte: "basica", tabela: TABELA_BASICA, aviso: "Tabela da Receita indisponível agora; mostrando só a tributação integral." });
		}
});
