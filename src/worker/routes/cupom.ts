import { Hono, type Context } from "hono";
import { HTTPException } from "hono/http-exception";
import { z } from "zod";
import { uuid } from "../lib/crypto";
import { requireGerente } from "../middleware/auth";
import { credenciaisDevNota, DevNotaErro } from "../fiscal/devnota-admin";
import { chaveLogo, chaveLogoTela, LOGO_MAX_BYTES, LOGO_TELA_MAX_BYTES } from "../lib/cupom";
import type { AppEnv } from "../types";

const data = z.union([z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Data inválida"), z.literal(""), z.null()]).transform((v) => v || null);
const mensagemSchema = z
	.object({
		mensagem: z
			.string()
			.max(200, "Mensagem com no máximo 200 caracteres")
			.transform((m) => m.replace(/\r/g, "").split("\n").map((l) => l.trimEnd()).join("\n").trim())
			.refine((m) => m.split("\n").length <= 3, "Mensagem com no máximo 3 linhas"),
		inicio: data,
		fim: data,
	})
	.refine((d) => !d.inicio || !d.fim || d.inicio <= d.fim, { message: "A data final deve ser depois da inicial", path: ["fim"] });

type LojaCupom = {
	logo_versao: string | null; cupom_mensagem: string | null; cupom_msg_inicio: string | null; cupom_msg_fim: string | null;
	devnota_company_uuid: string | null; devnota_token_enc: string | null;
};

const auditar = (c: Context<AppEnv>, acao: string, dados: unknown) =>
	c.get("tdb").run(
		"INSERT INTO audit_log (tenant_id, id, user_id, acao, alvo, dados_json) VALUES (?1, ?2, ?3, ?4, NULL, ?5)",
		uuid(), c.get("auth").userId, acao, JSON.stringify(dados),
	);

function base64(buf: ArrayBuffer) {
	const b = new Uint8Array(buf);
	let s = "";
	for (let i = 0; i < b.length; i += 0x8000) s += String.fromCharCode(...b.subarray(i, i + 0x8000));
	return btoa(s);
}

function tipoImagem(b: Uint8Array): "image/png" | "image/jpeg" | null {
	if (b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47) return "image/png";
	if (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return "image/jpeg";
	return null;
}

/** Envia (ou remove) a logomarca no cadastro da empresa na DevNota, para o PDF do DANFE. Nunca derruba a operação. */
async function logoNaDevNota(env: Env, loja: LojaCupom, imagem: ArrayBuffer | null): Promise<string> {
	if (!loja.devnota_company_uuid) return "A loja ainda não está cadastrada no ambiente criptografado: o logotipo vale só no cupom impresso.";
	const cred = await credenciaisDevNota(env, loja.devnota_token_enc);
	if (!cred) return "Sem conexão com o ambiente criptografado: o logotipo vale só no cupom impresso.";
	try {
		const res = await fetch(`${cred.baseUrl}/v2/empresas/${encodeURIComponent(loja.devnota_company_uuid)}/logo`, {
			method: imagem ? "PUT" : "DELETE",
			headers: { Authorization: `Bearer ${cred.token}`, Accept: "application/json", "Content-Type": "application/json" },
			body: imagem ? JSON.stringify({ logo: base64(imagem) }) : undefined,
			signal: AbortSignal.timeout(15_000),
		});
		if (res.ok) return imagem ? "Logotipo enviado também para o ambiente criptografado (PDF da NFC-e)." : "Logotipo removido também do ambiente criptografado.";
		const j = (await res.json().catch(() => ({}))) as { message?: string };
		throw new DevNotaErro(res.status, j.message || `HTTP ${res.status}`);
	} catch (e) {
		return `O cupom impresso já usa o logotipo, mas o ambiente criptografado não aceitou: ${(e as Error).message}`;
	}
}

/** Personalização do cupom. Montado em /api/tenant/cupom. */
export const cupomRoutes = new Hono<AppEnv>();

cupomRoutes.get("/", async (c) => {
	const t = (await c.get("tdb").tenant<LojaCupom>("logo_versao, cupom_mensagem, cupom_msg_inicio, cupom_msg_fim"))!;
	return c.json({ logoVersao: t.logo_versao, mensagem: t.cupom_mensagem ?? "", inicio: t.cupom_msg_inicio, fim: t.cupom_msg_fim });
});

cupomRoutes.put("/", requireGerente, async (c) => {
	const d = mensagemSchema.parse(await c.req.json());
	await c.env.DB.prepare("UPDATE tenants SET cupom_mensagem = ?2, cupom_msg_inicio = ?3, cupom_msg_fim = ?4 WHERE id = ?1")
		.bind(c.get("tdb").tenantId, d.mensagem || null, d.inicio, d.fim)
		.run();
	await auditar(c, "CUPOM_MENSAGEM", d);
	return c.json({ ok: true });
});

/** Mensagem de cobrança do fiado pelo WhatsApp (tela Clientes). Montado em /api/tenant/cobranca-fiado. */
export const cobrancaFiadoRoutes = new Hono<AppEnv>();
const cobrancaFiadoSchema = z.object({ mensagem: z.string().max(1000, "A mensagem pode ter até 1.000 caracteres") });
cobrancaFiadoRoutes.put("/", requireGerente, async (c) => {
	const mensagem = cobrancaFiadoSchema.parse(await c.req.json()).mensagem.replace(/\r\n/g, "\n").trim();
	await c.env.DB.prepare("UPDATE tenants SET fiado_msg_cobranca = ?2 WHERE id = ?1").bind(c.get("tdb").tenantId, mensagem || null).run();
	await auditar(c, "FIADO_MSG_COBRANCA", { mensagem });
	return c.json({ ok: true, mensagem: mensagem || null });
});

/** Logotipo para o cupom (qualquer operador do caixa precisa dele para imprimir). URL versionada: cache longo. */
cupomRoutes.get("/logo", async (c) => {
	const o = await c.env.FILES.get(chaveLogo(c.get("tdb").tenantId));
	if (!o) throw new HTTPException(404, { message: "Loja sem logotipo" });
	return new Response(o.body, {
		headers: { "Content-Type": o.httpMetadata?.contentType ?? "image/png", "Cache-Control": "private, max-age=31536000, immutable" },
	});
});

/** Logotipo colorido para a tela do caixa; sem ele, usa o do cupom. */
cupomRoutes.get("/logo/tela", async (c) => {
	const t = c.get("tdb").tenantId;
	const o = (await c.env.FILES.get(chaveLogoTela(t))) ?? (await c.env.FILES.get(chaveLogo(t)));
	if (!o) throw new HTTPException(404, { message: "Loja sem logotipo" });
	return new Response(o.body, {
		headers: { "Content-Type": o.httpMetadata?.contentType ?? "image/png", "Cache-Control": "private, max-age=31536000, immutable" },
	});
});

/** Envia a versão da tela ANTES da do cupom: o envio do cupom é que troca a versão (e os aparelhos baixam as duas). */
cupomRoutes.put("/logo/tela", requireGerente, async (c) => {
	const img = await c.req.arrayBuffer();
	if (img.byteLength === 0) throw new HTTPException(400, { message: "Envie a imagem do logotipo" });
	if (img.byteLength > LOGO_TELA_MAX_BYTES) throw new HTTPException(413, { message: "Logotipo da tela maior que 400 KB" });
	const tipo = tipoImagem(new Uint8Array(img, 0, 4));
	if (!tipo) throw new HTTPException(415, { message: "O logotipo deve ser PNG ou JPEG" });
	await c.env.FILES.put(chaveLogoTela(c.get("tdb").tenantId), img, { httpMetadata: { contentType: tipo } });
	return c.json({ ok: true });
});

cupomRoutes.put("/logo", requireGerente, async (c) => {
	const img = await c.req.arrayBuffer();
	if (img.byteLength === 0) throw new HTTPException(400, { message: "Envie a imagem do logotipo" });
	if (img.byteLength > LOGO_MAX_BYTES) throw new HTTPException(413, { message: "Logotipo maior que 200 KB" });
	const tipo = tipoImagem(new Uint8Array(img, 0, 4));
	if (!tipo) throw new HTTPException(415, { message: "O logotipo deve ser PNG ou JPEG" });
	const tdb = c.get("tdb");
	await c.env.FILES.put(chaveLogo(tdb.tenantId), img, { httpMetadata: { contentType: tipo } });
	const versao = uuid().slice(0, 8);
	await c.env.DB.prepare("UPDATE tenants SET logo_versao = ?2 WHERE id = ?1").bind(tdb.tenantId, versao).run();
	await auditar(c, "CUPOM_LOGO", { bytes: img.byteLength, tipo });
	const loja = (await tdb.tenant<LojaCupom>("devnota_company_uuid, devnota_token_enc"))!;
	return c.json({ ok: true, logoVersao: versao, devnota: await logoNaDevNota(c.env, loja, img) });
});

cupomRoutes.delete("/logo", requireGerente, async (c) => {
	const tdb = c.get("tdb");
	await c.env.FILES.delete([chaveLogo(tdb.tenantId), chaveLogoTela(tdb.tenantId)]);
	await c.env.DB.prepare("UPDATE tenants SET logo_versao = NULL WHERE id = ?1").bind(tdb.tenantId).run();
	await auditar(c, "CUPOM_LOGO_REMOVIDO", {});
	const loja = (await tdb.tenant<LojaCupom>("devnota_company_uuid, devnota_token_enc"))!;
	return c.json({ ok: true, devnota: await logoNaDevNota(c.env, loja, null) });
});

/** Numeração da NFC-e. Montado em /api/tenant/numeracao. */
export const numeracaoRoutes = new Hono<AppEnv>();
numeracaoRoutes.use("*", requireGerente);

const serieAtual = async (c: Context<AppEnv>) =>
	(await c.get("tdb").tenant<{ serie_nfce: number }>("serie_nfce"))!.serie_nfce;

numeracaoRoutes.get("/", async (c) => {
	const { tenantId } = c.get("auth");
	return c.json(await c.env.TENANT.get(c.env.TENANT.idFromName(tenantId)).numeracaoInfo(tenantId, await serieAtual(c)));
});

numeracaoRoutes.put("/", async (c) => {
	const { proximo } = z.object({ proximo: z.number().int().min(1).max(999_999_999, "Número máximo da NFC-e: 999.999.999") }).parse(await c.req.json());
	const { tenantId } = c.get("auth");
	const serie = await serieAtual(c);
	const r = await c.env.TENANT.get(c.env.TENANT.idFromName(tenantId)).definirProximoNumero(tenantId, serie, proximo);
	if (!r.ok) throw new HTTPException(409, { message: r.mensagem });
	await auditar(c, "NUMERACAO_ALTERADA", { serie, de: r.anterior, para: r.proximo });
	return c.json({ ok: true, serie, proximo: r.proximo });
});

/** Números da série sem nota (para inutilizar) e o histórico de inutilizações. Consulta as pendentes antes. */
numeracaoRoutes.get("/inutilizacoes", async (c) => {
	const { tenantId } = c.get("auth");
	const stub = c.env.TENANT.get(c.env.TENANT.idFromName(tenantId));
	await stub.consultarInutilizacoes(tenantId).catch(() => null);
	const serie = Number(c.req.query("serie")) || (await serieAtual(c));
	return c.json(await stub.inutilizacaoInfo(tenantId, serie));
});

numeracaoRoutes.post("/inutilizar", async (c) => {
	const d = z
		.object({
			serie: z.number().int().min(0).max(999),
			numeroInicial: z.number().int().min(1).max(999_999_999),
			numeroFinal: z.number().int().min(1).max(999_999_999),
			justificativa: z.string().trim().min(15, "Justificativa com pelo menos 15 caracteres").max(255),
		})
		.parse(await c.req.json());
	const { tenantId, userId } = c.get("auth");
	const r = await c.env.TENANT.get(c.env.TENANT.idFromName(tenantId)).inutilizar(tenantId, userId, d);
	if (!r.ok) throw new HTTPException(422, { message: r.mensagem });
	return c.json(r);
});
