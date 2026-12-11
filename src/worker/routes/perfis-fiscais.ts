import { Hono } from "hono";
import { HTTPException } from "hono/http-exception";
import { z } from "zod";
import type { AppEnv } from "../types";
import { requireGerente } from "../middleware/auth";
import type { TenantDb } from "../lib/tenant-db";

/**
 * Perfis fiscais da loja (engrenagem › Perfis fiscais): o "pacote" de tributação que os produtos usam.
 * Os códigos aceitos são os que o emissor sabe montar (ver grupoIcms e grupoPisCofins em fiscal/acbr.ts).
 * Erros saem com 400 (o api() do front trata 422 como resposta normal).
 */

const uuid = () => crypto.randomUUID();

/** CSOSN (MEI e Simples) e CST do ICMS (Regime Normal) aceitos pelo emissor. */
export const CSOSN_ACEITOS = ["102", "103", "300", "400", "500", "900"];
export const CST_ICMS_ACEITOS = ["00", "40", "41", "50", "60"];
export const CST_PIS_COFINS = ["01", "02", "04", "05", "06", "07", "08", "09", "49", "99"];

const perfilSchema = z.object({
	nome: z.string().trim().min(3, "Nome com pelo menos 3 letras").max(60, "Nome com até 60 letras"),
	cfop: z.string().regex(/^5\d{3}$/, "CFOP de venda dentro do estado: 4 números começando com 5 (ex.: 5102). Para outro estado o sistema troca para 6xxx sozinho"),
	csosnCst: z.string().regex(/^\d{2,3}$/, "Informe o CSOSN ou o CST do ICMS"),
	origem: z.number().int().min(0).max(8),
	pisCofinsCst: z.enum(CST_PIS_COFINS as [string, ...string[]], { message: "CST do PIS/COFINS inválido" }),
	icmsPct: z.number().min(0).max(100).nullable().optional(),
	cestPadrao: z.union([z.string().regex(/^\d{7}$/, "CEST com 7 números"), z.literal(""), z.null()]).optional(),
	padrao: z.boolean().optional(),
});
type DadosPerfil = z.infer<typeof perfilSchema>;

async function conferir(tdb: TenantDb, d: DadosPerfil, id: string | null) {
	const loja = (await tdb.tenant<{ regime: string }>("regime"))!;
	const normal = loja.regime === "NORMAL";
	if (normal) {
		if (!CST_ICMS_ACEITOS.includes(d.csosnCst))
			throw new HTTPException(400, { message: `No Regime Normal o ICMS usa CST: ${CST_ICMS_ACEITOS.join(", ")} (o CSOSN ${d.csosnCst} é do Simples Nacional)` });
		if (d.csosnCst === "00" && !(d.icmsPct && d.icmsPct > 0))
			throw new HTTPException(400, { message: "CST 00 (tributado) precisa da alíquota do ICMS. Ex.: 18 em SP" });
	} else if (!CSOSN_ACEITOS.includes(d.csosnCst)) {
		throw new HTTPException(400, { message: `No ${loja.regime === "MEI" ? "MEI" : "Simples Nacional"} o ICMS usa CSOSN: ${CSOSN_ACEITOS.join(", ")}` });
	}
	const igual = await tdb.first<{ id: string }>(
		"SELECT id FROM fiscal_profiles WHERE tenant_id = ?1 AND lower(nome) = lower(?2) AND id <> ?3",
		d.nome, id ?? "",
	);
	if (igual) throw new HTTPException(400, { message: `Já existe um perfil chamado "${d.nome}"` });
	return { normal, icmsPct: normal && d.csosnCst === "00" ? d.icmsPct! : null, cest: d.cestPadrao || null };
}

export const fiscalProfileRoutes = new Hono<AppEnv>()
	/** Lista (todos os usuários: o cadastro de produtos usa). emUso = produtos ligados ao perfil. */
	.get("/", async (c) => {
		const tdb = c.get("tdb");
		const [profiles, loja] = await Promise.all([
			tdb.all(
				`SELECT f.id, f.nome, f.cfop, f.csosn_cst, f.origem, f.pis_cofins_cst, f.cest_padrao, f.padrao, f.icms_pct,
				        f.ibscbs_cst, f.ibscbs_cclasstrib,
				        (SELECT COUNT(*) FROM products p WHERE p.tenant_id = f.tenant_id AND p.fiscal_profile_id = f.id AND p.ativo = 1) AS em_uso
				   FROM fiscal_profiles f WHERE f.tenant_id = ?1 ORDER BY f.padrao DESC, f.nome`,
			),
			tdb.tenant<{ regime: string }>("regime"),
		]);
		return c.json({ profiles, regime: loja?.regime ?? null });
	})

	.post("/", requireGerente, async (c) => {
		const d = perfilSchema.parse(await c.req.json());
		const tdb = c.get("tdb");
		const { icmsPct, cest } = await conferir(tdb, d, null);
		// IBS/CBS: começa igual ao perfil padrão (ajuste em Configurações › Reforma tributária)
		const base = await tdb.first<{ ibscbs_cst: string | null; ibscbs_cclasstrib: string | null; ibscbs_reducao_pct: number | null }>(
			"SELECT ibscbs_cst, ibscbs_cclasstrib, ibscbs_reducao_pct FROM fiscal_profiles WHERE tenant_id = ?1 ORDER BY padrao DESC LIMIT 1",
		);
		const id = uuid();
		await tdb.batch([
			...(d.padrao ? [tdb.prepare("UPDATE fiscal_profiles SET padrao = 0 WHERE tenant_id = ?1")] : []),
			tdb.prepare(
				`INSERT INTO fiscal_profiles (tenant_id, id, nome, cfop, csosn_cst, origem, pis_cofins_cst, cest_padrao, padrao, icms_pct, ibscbs_cst, ibscbs_cclasstrib, ibscbs_reducao_pct)
				 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13)`,
				id, d.nome, d.cfop, d.csosnCst, d.origem, d.pisCofinsCst, cest, d.padrao ? 1 : 0, icmsPct,
				base?.ibscbs_cst ?? "000", base?.ibscbs_cclasstrib ?? "000001", base?.ibscbs_reducao_pct ?? null,
			),
			tdb.prepare(
				"INSERT INTO audit_log (tenant_id, id, user_id, acao, alvo, dados_json) VALUES (?1, ?2, ?3, 'PERFIL_FISCAL_CRIADO', ?4, ?5)",
				uuid(), c.get("auth").userId, id, JSON.stringify({ ...d, por: c.get("auth").nome }),
			),
		]);
		return c.json({ id }, 201);
	})

	.put("/:id", requireGerente, async (c) => {
		const d = perfilSchema.parse(await c.req.json());
		const tdb = c.get("tdb");
		const id = c.req.param("id");
		const atual = await tdb.first<{ padrao: number }>("SELECT padrao FROM fiscal_profiles WHERE tenant_id = ?1 AND id = ?2", id);
		if (!atual) throw new HTTPException(404, { message: "Perfil fiscal não encontrado" });
		if (atual.padrao && d.padrao === false) throw new HTTPException(400, { message: "Para tirar o padrão deste perfil, marque outro perfil como padrão" });
		const { icmsPct, cest } = await conferir(tdb, d, id);
		await tdb.batch([
			...(d.padrao && !atual.padrao ? [tdb.prepare("UPDATE fiscal_profiles SET padrao = 0 WHERE tenant_id = ?1")] : []),
			tdb.prepare(
				`UPDATE fiscal_profiles SET nome = ?3, cfop = ?4, csosn_cst = ?5, origem = ?6, pis_cofins_cst = ?7, cest_padrao = ?8, icms_pct = ?9,
				        padrao = CASE WHEN ?10 = 1 THEN 1 ELSE padrao END
				  WHERE tenant_id = ?1 AND id = ?2`,
				id, d.nome, d.cfop, d.csosnCst, d.origem, d.pisCofinsCst, cest, icmsPct, d.padrao ? 1 : 0,
			),
			tdb.prepare(
				"INSERT INTO audit_log (tenant_id, id, user_id, acao, alvo, dados_json) VALUES (?1, ?2, ?3, 'PERFIL_FISCAL_ALTERADO', ?4, ?5)",
				uuid(), c.get("auth").userId, id, JSON.stringify({ ...d, por: c.get("auth").nome }),
			),
		]);
		return c.json({ ok: true });
	})

	/** Exclui um perfil sem produtos. O padrão não pode ser excluído (marque outro antes). */
	.delete("/:id", requireGerente, async (c) => {
		const tdb = c.get("tdb");
		const id = c.req.param("id");
		const p = await tdb.first<{ nome: string; padrao: number }>("SELECT nome, padrao FROM fiscal_profiles WHERE tenant_id = ?1 AND id = ?2", id);
		if (!p) throw new HTTPException(404, { message: "Perfil fiscal não encontrado" });
		if (p.padrao) throw new HTTPException(400, { message: "Este é o perfil padrão da loja. Marque outro como padrão antes de excluir" });
		const uso = await tdb.first<{ n: number }>("SELECT COUNT(*) AS n FROM products WHERE tenant_id = ?1 AND fiscal_profile_id = ?2", id);
		if (uso?.n)
			throw new HTTPException(400, { message: `${uso.n} produto(s) usam este perfil (contando os inativos). Troque o perfil desses produtos antes de excluir` });
		await tdb.batch([
			tdb.prepare("DELETE FROM fiscal_profiles WHERE tenant_id = ?1 AND id = ?2", id),
			tdb.prepare(
				"INSERT INTO audit_log (tenant_id, id, user_id, acao, alvo, dados_json) VALUES (?1, ?2, ?3, 'PERFIL_FISCAL_EXCLUIDO', ?4, ?5)",
				uuid(), c.get("auth").userId, id, JSON.stringify({ nome: p.nome, por: c.get("auth").nome }),
			),
		]);
		return c.json({ ok: true });
	});
