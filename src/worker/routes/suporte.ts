import { Hono } from "hono";
import { HTTPException } from "hono/http-exception";
import { z } from "zod";
import type { AppEnv } from "../types";

/**
 * Suporte técnico (engrenagem › Suporte técnico). Os chamados ficam no CRM da Sigacerto
 * (crm.sigacerto.com.br › Suporte): o PDV só repassa, preso à loja da sessão.
 * Configuração: var SUPORTE_CRM_URL e secret SUPORTE_CRM_TOKEN (o mesmo valor do
 * SUPPORT_INTEGRATION_TOKEN do CRM).
 */

export const CATEGORIAS_SUPORTE = [
	"Nota fiscal (NFC-e / NF-e)",
	"Certificado digital e cadastro fiscal",
	"Caixa e vendas",
	"Produtos e estoque",
	"Financeiro",
	"Plano, cobrança e adicionais",
	"Impressora e equipamentos",
	"Acesso e usuários",
	"Outro",
] as const;

type EnvSuporte = Env & { SUPORTE_CRM_URL?: string; SUPORTE_CRM_TOKEN?: string };

async function crm(env: Env, metodo: "GET" | "POST", caminho: string, tenantId: string, corpo?: unknown) {
	const e = env as EnvSuporte;
	if (!e.SUPORTE_CRM_URL || !e.SUPORTE_CRM_TOKEN) {
		throw new HTTPException(503, { message: "O suporte pelo sistema ainda não está ligado. Fale com a Sigacerto pelo WhatsApp ou e-mail." });
	}
	const url = new URL(`/api/integrations/support/tickets${caminho}`, e.SUPORTE_CRM_URL);
	url.searchParams.set("source", "PDV");
	url.searchParams.set("tenantId", tenantId);
	let res: Response;
	try {
		res = await fetch(url, {
			method: metodo,
			headers: { Authorization: `Bearer ${e.SUPORTE_CRM_TOKEN}`, ...(corpo ? { "Content-Type": "application/json" } : {}) },
			body: corpo ? JSON.stringify(corpo) : undefined,
		});
	} catch {
		throw new HTTPException(502, { message: "Não foi possível falar com o suporte agora. Tente de novo em alguns minutos." });
	}
	const json = (await res.json().catch(() => ({}))) as Record<string, unknown>;
	if (!res.ok) {
		if (res.status === 404) throw new HTTPException(404, { message: "Chamado não encontrado" });
		if (res.status === 400) throw new HTTPException(400, { message: String(json.error ?? "Dados inválidos") });
		console.error("suporte: CRM respondeu", res.status, json.error);
		throw new HTTPException(502, { message: "O suporte não respondeu como esperado. Tente de novo em alguns minutos." });
	}
	return json;
}

const novoSchema = z.object({
	categoria: z.enum(CATEGORIAS_SUPORTE),
	assunto: z.string().trim().min(3, "Escreva o assunto").max(150),
	mensagem: z.string().trim().min(10, "Descreva o problema com um pouco mais de detalhe").max(8000),
	telefone: z.string().trim().max(30).optional().nullable(),
});

export const suporteRoutes = new Hono<AppEnv>()
	.get("/", async (c) => c.json(await crm(c.env, "GET", "", c.get("auth").tenantId)))

	.post("/", async (c) => {
		const d = novoSchema.parse(await c.req.json());
		const { tenantId, userId, nome } = c.get("auth");
		const t = await c.get("tdb").tenant<{
			cnpj: string; razao_social: string; nome_fantasia: string | null; uf: string; municipio: string | null; regime: string;
			ambiente: string; plano: string | null; emissor: string | null; telefone: string | null; certificado_validade: string | null;
		}>("cnpj, razao_social, nome_fantasia, uf, municipio, regime, ambiente, plano, emissor, telefone, certificado_validade");
		const u = await c.env.DB.prepare("SELECT email, papel FROM users WHERE id = ?1 AND tenant_id = ?2")
			.bind(userId, tenantId)
			.first<{ email: string | null; papel: string }>();
		return c.json(
			await crm(c.env, "POST", "", tenantId, {
				source: "PDV",
				tenantId,
				storeName: t!.nome_fantasia || t!.razao_social,
				storeDocument: t!.cnpj,
				requesterName: nome,
				requesterEmail: u?.email ?? null,
				requesterPhone: d.telefone || t!.telefone,
				category: d.categoria,
				subject: d.assunto,
				message: d.mensagem,
				// o que o suporte costuma perguntar primeiro
				context: {
					"Razão social": t!.razao_social,
					"UF / Município": `${t!.uf}${t!.municipio ? ` / ${t!.municipio}` : ""}`,
					Regime: t!.regime,
					Plano: t!.plano ?? "-",
					Emissor: t!.emissor ?? "-",
					Ambiente: t!.ambiente,
					"Certificado até": t!.certificado_validade ?? "não enviado",
					Perfil: u?.papel ?? "-",
					Navegador: (c.req.header("User-Agent") ?? "").slice(0, 160),
				},
			}),
			201,
		);
	})

	.get("/:id{[0-9]+}", async (c) => c.json(await crm(c.env, "GET", `/${c.req.param("id")}`, c.get("auth").tenantId)))

	.post("/:id{[0-9]+}/mensagens", async (c) => {
		const { mensagem } = z.object({ mensagem: z.string().trim().min(1, "Escreva a mensagem").max(8000) }).parse(await c.req.json());
		return c.json(
			await crm(c.env, "POST", `/${c.req.param("id")}/messages`, c.get("auth").tenantId, { body: mensagem, authorName: c.get("auth").nome }),
			201,
		);
	});
