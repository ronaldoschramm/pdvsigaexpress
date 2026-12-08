import { Hono } from "hono";
import { HTTPException } from "hono/http-exception";
import { z } from "zod";
import type { AppEnv } from "../types";
import { requireGerente } from "../middleware/auth";
import { requireModulo } from "../lib/modulos";
import { decryptSecret, encryptSecret, uuid } from "../lib/crypto";
import type { TenantDb } from "../lib/tenant-db";
import { cotaNfce } from "../lib/cota-nfce";
import { carregarPlanos } from "../lib/planos";
import { MSG_CIDADE_NAO_ATENDIDA, MOTIVOS_CANCELAMENTO_NFSE, nfseDadosSchema, servicoSchema, totalNfseCent, type NfseDados } from "../lib/nfse";
import { salvarCliente } from "./nfe";

/**
 * NFS-e (adicional de notas, gerente): DPS do padrão nacional pela ACBr, que entrega à prefeitura.
 * Soma com NFC-e e NF-e na franquia mensal do plano. A numeração é da prefeitura.
 */

const COLS = `id, ambiente, status, emissor, toma_nome, toma_doc, descricao, total_cent, numero, codigo_verificacao, link_url, motivo_rejeicao,
  autorizado_em, cancel_motivo, cancelado_em, criado_em, atualizado_em`;
const so = (s: string | null | undefined) => (s ?? "").replace(/\D/g, "");
const stub = (env: Env, tenantId: string) => env.TENANT.get(env.TENANT.idFromName(tenantId));

async function nota(tdb: TenantDb, id: string) {
	const n = await tdb.first<Record<string, unknown> & { status: string; dados_json: string; xml_r2_key: string | null }>(
		`SELECT ${COLS}, dados_json, xml_r2_key FROM nfse_docs WHERE tenant_id = ?1 AND id = ?2`, id,
	);
	if (!n) throw new HTTPException(404, { message: "NFS-e não encontrada" });
	return n;
}
const publica = (n: Record<string, unknown> & { dados_json: string }) => {
	const r: Record<string, unknown> = { ...n };
	delete r.dados_json;
	delete r.xml_r2_key;
	return { ...r, dados: JSON.parse(n.dados_json) };
};

/** Grava (cria ou altera) o rascunho de NFS-e. Exportado para a Ordem de Serviço. */
export async function gravarNfse(tdb: TenantDb, d: NfseDados, id: string | null, userId: string, ambiente?: string) {
	const t = d.tomador;
	const customerId = so(t.documento) ? await salvarCliente(tdb, { ...t, ie: null }).catch(() => t.customerId ?? null) : (t.customerId ?? null);
	const dados = { ...d, tomador: { ...t, customerId } };
	let descricao = d.descricao.trim();
	if (!descricao && d.servicoId) descricao = (await tdb.first<{ descricao: string }>("SELECT descricao FROM servicos WHERE tenant_id = ?1 AND id = ?2", d.servicoId))?.descricao ?? "";
	const comum = [customerId, t.nome || null, so(t.documento) || null, descricao.slice(0, 200) || "Serviço", totalNfseCent(d), JSON.stringify(dados)];
	if (id) {
		const r = await tdb.run(
			`UPDATE nfse_docs SET customer_id = ?3, toma_nome = ?4, toma_doc = ?5, descricao = ?6, total_cent = ?7, dados_json = ?8, atualizado_em = strftime('%Y-%m-%dT%H:%M:%fZ','now')
			  WHERE tenant_id = ?1 AND id = ?2 AND status IN ('RASCUNHO','REJEITADA')`,
			id, ...comum,
		);
		if (!r.meta.changes) throw new HTTPException(409, { message: "Só rascunhos e notas rejeitadas podem ser alterados" });
		return id;
	}
	const novo = uuid();
	await tdb.run(
		`INSERT INTO nfse_docs (tenant_id, id, ambiente, status, customer_id, toma_nome, toma_doc, descricao, total_cent, dados_json, user_id)
		 VALUES (?1, ?2, ?3, 'RASCUNHO', ?4, ?5, ?6, ?7, ?8, ?9, ?10)`,
		novo, ambiente, ...comum, userId,
	);
	return novo;
}

export const nfseRoutes = new Hono<AppEnv>()
	.use("*", requireGerente)
	.use("*", requireModulo("NOTAS"))

	.get("/", async (c) => {
		const q = (c.req.query("q") ?? "").trim();
		const status = c.req.query("status") ?? "";
		const notas = await c.get("tdb").all(
			`SELECT ${COLS} FROM nfse_docs WHERE tenant_id = ?1 AND status <> 'DESCARTADA' AND (?2 = '' OR status = ?2)
			    AND (?3 = '' OR toma_nome LIKE '%' || ?3 || '%' OR toma_doc LIKE '%' || ?4 || '%' OR numero = ?3 OR descricao LIKE '%' || ?3 || '%')
			  ORDER BY criado_em DESC LIMIT 300`,
			status, q, so(q) || "#",
		);
		return c.json({ notas });
	})

	/** Inscrição municipal, cidade na ACBr (provedor/login da prefeitura) e a cota única do plano. */
	.get("/config", async (c) => {
		const tdb = c.get("tdb");
		const t = await tdb.tenant<{
			ambiente: string; emissor: string; im: string | null; codigo_ibge: string | null; municipio: string | null;
			nfse_prefeitura: string | null; nfse_prefeitura_login: string | null; nfse_prefeitura_em: string | null;
		}>("ambiente, emissor, im, codigo_ibge, municipio, nfse_prefeitura, nfse_prefeitura_login, nfse_prefeitura_em");
		await carregarPlanos(c.env.DB);
		const [cota, cidade] = await Promise.all([cotaNfce(c.env.DB, tdb.tenantId), stub(c.env, tdb.tenantId).cidadeNfse(tdb.tenantId).catch(() => null)]);
		const avisos: string[] = [];
		if (!t?.codigo_ibge) avisos.push("Complete o Cadastro fiscal da loja (endereço com código IBGE).");
		if (!t?.im) avisos.push("Informe a inscrição municipal da loja (abaixo): a prefeitura exige na NFS-e.");
		if (t && t.ambiente !== "SANDBOX" && t.emissor !== "ACBR") avisos.push("A NFS-e é emitida pelo ambiente criptografado (ACBr). Fale com o suporte para mudar o emissor da loja.");
		if (cidade?.atendida === false) avisos.push(MSG_CIDADE_NAO_ATENDIDA(t?.municipio ?? null));
		const pedeLogin = cidade?.credenciais.some((x) => x === "login_senha" || x === "token");
		if (cidade && pedeLogin && !t?.nfse_prefeitura) avisos.push(`A prefeitura de ${cidade.municipio} (${cidade.provedor}) exige login próprio para emitir NFS-e. Cadastre o acesso em “Serviços e configuração”.`);
		const prefeitura = { login: t?.nfse_prefeitura_login ?? null, salvo: !!t?.nfse_prefeitura, em: t?.nfse_prefeitura_em ?? null };
		return c.json({ ambiente: t?.ambiente, im: t?.im ?? null, municipio: t?.municipio ?? null, cidade, prefeitura, cota, avisos, motivos: MOTIVOS_CANCELAMENTO_NFSE });
	})

	.put("/config", async (c) => {
		const d = z.object({ im: z.string().transform(so).pipe(z.string().max(15)) }).parse(await c.req.json());
		await c.env.DB.prepare("UPDATE tenants SET im = ?2 WHERE id = ?1").bind(c.get("tdb").tenantId, d.im || null).run();
		return c.json({ ok: true });
	})

	/**
	 * Login do sistema da prefeitura (cidades que exigem). Senha e token nunca voltam para a tela:
	 * em branco = mantém o que já estava salvo. Guardado criptografado e reenviado à ACBr.
	 */
	.put("/prefeitura", async (c) => {
		const d = z
			.object({
				login: z.string().trim().max(255).optional().default(""),
				senha: z.string().max(255).optional().default(""),
				token: z.string().trim().max(255).optional().default(""),
				remover: z.boolean().optional(),
			})
			.parse(await c.req.json());
		const tdb = c.get("tdb");
		if (d.remover) {
			await c.env.DB.prepare("UPDATE tenants SET nfse_prefeitura = NULL, nfse_prefeitura_login = NULL, nfse_prefeitura_em = NULL WHERE id = ?1").bind(tdb.tenantId).run();
		} else {
			const atual = await tdb.tenant<{ nfse_prefeitura: string | null }>("nfse_prefeitura");
			const antes: { login?: string; senha?: string; token?: string } = atual?.nfse_prefeitura ? JSON.parse(await decryptSecret(c.env, atual.nfse_prefeitura)) : {};
			const novo = { login: d.login || antes.login || "", senha: d.senha || antes.senha || "", token: d.token || antes.token || "" };
			if (!novo.token && !(novo.login && novo.senha)) throw new HTTPException(400, { message: "Informe o usuário e a senha da prefeitura (ou o token)" });
			await c.env.DB.prepare("UPDATE tenants SET nfse_prefeitura = ?2, nfse_prefeitura_login = ?3, nfse_prefeitura_em = strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id = ?1")
				.bind(tdb.tenantId, await encryptSecret(c.env, JSON.stringify(novo)), novo.login || null)
				.run();
		}
		await c.env.DB.prepare("INSERT INTO audit_log (tenant_id, id, user_id, acao, alvo) VALUES (?1, ?2, ?3, ?4, 'tenant')")
			.bind(tdb.tenantId, uuid(), c.get("auth").userId, d.remover ? "NFSE_PREFEITURA_REMOVIDA" : "NFSE_PREFEITURA_SALVA")
			.run()
			.catch(() => {});
		const r = await stub(c.env, tdb.tenantId).reconfigurarNfse(tdb.tenantId);
		if (!r.ok) return c.json({ ok: false, erro: `Acesso guardado, mas o ambiente criptografado recusou: ${r.mensagem}` }, 409);
		return c.json({ ok: true, enviado: r.enviado });
	})

	// ----- Serviços --------------------------------------------------------------------
	.get("/servicos", async (c) => {
		const servicos = await c.get("tdb").all(
			"SELECT id, descricao, ctrib_nac, ctrib_mun, cnae, cnbs, aliquota_iss, valor_cent, ativo FROM servicos WHERE tenant_id = ?1 ORDER BY ativo DESC, descricao",
		);
		return c.json({ servicos });
	})
	.post("/servicos", async (c) => {
		const d = servicoSchema.parse(await c.req.json());
		const id = uuid();
		await c.get("tdb").run(
			"INSERT INTO servicos (tenant_id, id, descricao, ctrib_nac, ctrib_mun, cnae, cnbs, aliquota_iss, valor_cent) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)",
			id, d.descricao, d.ctribNac, d.ctribMun || null, d.cnae || null, d.cnbs || null, d.aliquotaIss ?? null, d.valorCent ?? null,
		);
		return c.json({ ok: true, id }, 201);
	})
	.put("/servicos/:id", async (c) => {
		const d = servicoSchema.extend({ ativo: z.boolean().optional() }).parse(await c.req.json());
		const r = await c.get("tdb").run(
			`UPDATE servicos SET descricao = ?3, ctrib_nac = ?4, ctrib_mun = ?5, cnae = ?6, cnbs = ?7, aliquota_iss = ?8, valor_cent = ?9, ativo = COALESCE(?10, ativo)
			  WHERE tenant_id = ?1 AND id = ?2`,
			c.req.param("id"), d.descricao, d.ctribNac, d.ctribMun || null, d.cnae || null, d.cnbs || null, d.aliquotaIss ?? null, d.valorCent ?? null,
			d.ativo === undefined ? null : d.ativo ? 1 : 0,
		);
		if (!r.meta.changes) throw new HTTPException(404, { message: "Serviço não encontrado" });
		return c.json({ ok: true });
	})

	// ----- Notas ------------------------------------------------------------------------
	.get("/:id", async (c) => c.json({ nota: publica(await nota(c.get("tdb"), c.req.param("id"))) }))

	.post("/", async (c) => {
		const d = nfseDadosSchema.parse(await c.req.json());
		const tdb = c.get("tdb");
		const t = await tdb.tenant<{ ambiente: string }>("ambiente");
		return c.json({ ok: true, id: await gravarNfse(tdb, d, null, c.get("auth").userId, t?.ambiente) }, 201);
	})

	.put("/:id", async (c) => {
		await gravarNfse(c.get("tdb"), nfseDadosSchema.parse(await c.req.json()), c.req.param("id"), c.get("auth").userId);
		return c.json({ ok: true });
	})

	.post("/:id/duplicar", async (c) => {
		const tdb = c.get("tdb");
		const n = await nota(tdb, c.req.param("id"));
		const t = await tdb.tenant<{ ambiente: string }>("ambiente");
		return c.json({ ok: true, id: await gravarNfse(tdb, nfseDadosSchema.parse(JSON.parse(n.dados_json)), null, c.get("auth").userId, t?.ambiente) }, 201);
	})

	.post("/:id/descartar", async (c) => {
		const r = await c.get("tdb").run(
			"UPDATE nfse_docs SET status = 'DESCARTADA', atualizado_em = strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE tenant_id = ?1 AND id = ?2 AND status IN ('RASCUNHO','REJEITADA')",
			c.req.param("id"),
		);
		if (!r.meta.changes) throw new HTTPException(409, { message: "Só rascunhos e notas rejeitadas podem ser descartados" });
		return c.json({ ok: true });
	})

	.post("/:id/emitir", async (c) => {
		const tdb = c.get("tdb");
		const id = c.req.param("id");
		await nota(tdb, id);
		const r = await stub(c.env, tdb.tenantId).emitirNfse(tdb.tenantId, id);
		return c.json({ ...r, nota: publica(await nota(tdb, id)) });
	})

	.post("/:id/cancelar", async (c) => {
		const d = z
			.object({ codigo: z.enum(["1", "2", "4", "9"]).default("1"), motivo: z.string().trim().min(15, "O motivo precisa ter pelo menos 15 letras").max(255) })
			.parse(await c.req.json());
		const tdb = c.get("tdb");
		const id = c.req.param("id");
		await nota(tdb, id);
		const r = await stub(c.env, tdb.tenantId).cancelarNfse(tdb.tenantId, id, d.codigo, d.motivo);
		return c.json({ ...r, nota: publica(await nota(tdb, id)) });
	})

	.get("/:id/xml", async (c) => {
		const n = await nota(c.get("tdb"), c.req.param("id"));
		const obj = n.xml_r2_key ? await c.env.FILES.get(n.xml_r2_key) : null;
		if (!obj) throw new HTTPException(404, { message: "XML não disponível" });
		return new Response(obj.body, { headers: { "content-type": "application/xml", "content-disposition": `attachment; filename="NFSe-${n.numero ?? n.id}.xml"` } });
	})

	.get("/:id/pdf", async (c) => {
		const tdb = c.get("tdb");
		const n = await nota(tdb, c.req.param("id"));
		const key = await stub(c.env, tdb.tenantId).pdfNfse(tdb.tenantId, String(n.id)).catch(() => null);
		const obj = key ? await c.env.FILES.get(key) : null;
		if (!obj) throw new HTTPException(404, { message: "PDF não disponível" });
		return new Response(obj.body, { headers: { "content-type": "application/pdf", "content-disposition": `inline; filename="NFSe-${n.numero ?? n.id}.pdf"` } });
	});
