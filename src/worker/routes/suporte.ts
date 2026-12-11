import { Hono } from "hono";
import { HTTPException } from "hono/http-exception";
import { z } from "zod";
import type { Context } from "hono";
import type { AppEnv } from "../types";
import { carregarPlanos, planoDe } from "../lib/planos";
import { assinarTokenChatbot, nivelSuporte, prazoSla, prazoTexto, slaTexto } from "../lib/suporte";
import { enviarEmail } from "../lib/email";

/**
 * Suporte técnico (engrenagem › Suporte técnico). Os chamados ficam no CRM da Sigacerto
 * (crm.sigacerto.com.br › Suporte): o PDV só repassa, preso à loja da sessão.
 * Configuração: var SUPORTE_CRM_URL e secret SUPORTE_CRM_TOKEN (o mesmo valor do
 * SUPPORT_INTEGRATION_TOKEN do CRM).
 *
 * Canais por plano (lib/suporte.ts): Grátis só plataforma; abaixo de R$ 29 também e-mail;
 * R$ 29 ou mais também o assistente de IA (projeto sigacerto-chatbot-livre, aberto num iframe).
 *   var SUPORTE_CHATBOT_URL      endereço do chatbot (ex.: https://sigacerto-chatbot-livre.pages.dev)
 *   secret SUPORTE_CHATBOT_SECRET o mesmo valor de PDV_SUPORTE_SECRET no chatbot
 *   var SUPORTE_EMAIL            caixa que recebe os chamados por e-mail (padrão contato@sigacerto.com.br)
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

type EnvSuporte = Env & {
	SUPORTE_CRM_URL?: string;
	SUPORTE_CRM_TOKEN?: string;
	SUPORTE_CHATBOT_URL?: string;
	SUPORTE_CHATBOT_SECRET?: string;
	SUPORTE_EMAIL?: string;
};

/** Plano da loja e o nível de suporte que ele dá (pela mensalidade atual do plano). */
async function nivelDaLoja(c: Context<AppEnv>) {
	await carregarPlanos(c.env.DB);
	const t = await c.get("tdb").tenant<{ plano: string | null }>("plano");
	const plano = planoDe(t?.plano);
	return { plano, ...nivelSuporte(plano.precoCent) };
}

/** E-mails por chamado: no máximo 5 por hora por loja (evita que o formulário vire disparador). */
const EMAILS_POR_HORA = 5;

const esc = (s: string) => s.replace(/[&<>"']/g, (ch) => `&#${ch.charCodeAt(0)};`);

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

const emailSchema = novoSchema.extend({
	emailResposta: z.string().trim().email("Informe um e-mail válido para receber a resposta").max(120),
});

export const suporteRoutes = new Hono<AppEnv>()
	.get("/", async (c) => c.json(await crm(c.env, "GET", "", c.get("auth").tenantId)))

	/** Canais que o plano da loja dá e o SLA (horas úteis) das respostas por e-mail e plataforma. */
	.get("/canais", async (c) => {
		const n = await nivelDaLoja(c);
		const e = c.env as EnvSuporte;
		const u = await c.env.DB.prepare("SELECT email FROM users WHERE id = ?1 AND tenant_id = ?2")
			.bind(c.get("auth").userId, c.get("auth").tenantId)
			.first<{ email: string | null }>();
		return c.json({
			nivel: n.nivel,
			canais: n.canais,
			slaHoras: n.slaHoras,
			prazoSeAbrirAgora: prazoTexto(prazoSla(new Date(), n.slaHoras)),
			plano: n.plano.nome,
			// o assistente só aparece quando está configurado na plataforma
			chatbotPronto: n.canais.includes("CHATBOT") && !!e.SUPORTE_CHATBOT_URL && !!e.SUPORTE_CHATBOT_SECRET,
			emailUsuario: u?.email ?? null,
		});
	})

	/** Endereço do assistente de IA com o token desta sessão (planos de R$ 29 ou mais). */
	.post("/chatbot", async (c) => {
		const n = await nivelDaLoja(c);
		if (!n.canais.includes("CHATBOT")) {
			throw new HTTPException(403, { message: "O assistente de IA vem nos planos a partir de R$ 29. Veja em engrenagem › Plano e adicionais." });
		}
		const e = c.env as EnvSuporte;
		if (!e.SUPORTE_CHATBOT_URL || !e.SUPORTE_CHATBOT_SECRET) {
			throw new HTTPException(503, { message: "O assistente de IA ainda não está ligado. Abra um chamado pela plataforma ou por e-mail." });
		}
		const { tenantId, nome, papel } = c.get("auth");
		const t = await c.get("tdb").tenant<{ razao_social: string; nome_fantasia: string | null }>("razao_social, nome_fantasia");
		const token = await assinarTokenChatbot(e.SUPORTE_CHATBOT_SECRET, {
			t: tenantId,
			l: (t?.nome_fantasia || t?.razao_social || "").slice(0, 80),
			u: nome.slice(0, 60),
			p: papel,
			n: n.plano.nome,
			o: new URL(c.req.url).origin,
		});
		const url = new URL(e.SUPORTE_CHATBOT_URL);
		url.searchParams.set("pdv", "1");
		// no "#": o token não vai para logs nem para o Referer
		url.hash = `t=${token}`;
		return c.json({ url: url.toString(), origem: url.origin });
	})

	/** Chamado por e-mail (planos pagos): vai para a caixa do suporte, com "responder para" no e-mail da pessoa. */
	.post("/email", async (c) => {
		const n = await nivelDaLoja(c);
		if (!n.canais.includes("EMAIL")) {
			throw new HTTPException(403, { message: "No Plano Grátis o suporte é pela plataforma: use + Novo chamado." });
		}
		const d = emailSchema.parse(await c.req.json());
		const { userId, nome } = c.get("auth");
		const tdb = c.get("tdb");
		const recentes = await tdb.first<{ n: number }>(
			"SELECT COUNT(*) AS n FROM audit_log WHERE tenant_id = ?1 AND acao = 'SUPORTE_EMAIL' AND em > strftime('%Y-%m-%dT%H:%M:%fZ','now','-1 hour')",
		);
		if ((recentes?.n ?? 0) >= EMAILS_POR_HORA) {
			throw new HTTPException(429, { message: "Muitos e-mails ao suporte na última hora. Aguarde a resposta ou abra um chamado pela plataforma." });
		}
		const t = await tdb.tenant<{ cnpj: string; razao_social: string; nome_fantasia: string | null; uf: string; regime: string; ambiente: string; telefone: string | null }>(
			"cnpj, razao_social, nome_fantasia, uf, regime, ambiente, telefone",
		);
		const loja = t!.nome_fantasia || t!.razao_social;
		const protocolo = `E${Date.now().toString(36).toUpperCase()}`;
		const sla = slaTexto(n.slaHoras);
		const linhas: [string, string][] = [
			["Protocolo", protocolo],
			["Loja", `${loja} (CNPJ ${t!.cnpj})`],
			["Razão social", t!.razao_social],
			["UF", t!.uf],
			["Regime", t!.regime],
			["Ambiente", t!.ambiente],
			["Plano", n.plano.nome],
			["SLA", sla],
			["Quem pediu", nome],
			["Responder para", d.emailResposta],
			["Telefone", d.telefone || t!.telefone || "-"],
			["Categoria", d.categoria],
		];
		const texto = `${linhas.map(([k, v]) => `${k}: ${v}`).join("\n")}\n\nAssunto: ${d.assunto}\n\n${d.mensagem}`;
		const html = `<div style="font-family:Arial,sans-serif;font-size:14px;color:#0f172a">
<table style="border-collapse:collapse;margin-bottom:12px">${linhas.map(([k, v]) => `<tr><td style="padding:2px 12px 2px 0;color:#64748b">${esc(k)}</td><td style="padding:2px 0"><b>${esc(v)}</b></td></tr>`).join("")}</table>
<p style="font-size:16px"><b>${esc(d.assunto)}</b></p>
<div style="white-space:pre-wrap">${esc(d.mensagem)}</div></div>`;
		const destino = (c.env as EnvSuporte).SUPORTE_EMAIL || "contato@sigacerto.com.br";
		const ok = await enviarEmail(c.env, destino, `[Suporte PDV ${protocolo}] ${d.categoria} · ${d.assunto} · ${loja}`.slice(0, 200), texto, html, `Suporte PDV · ${loja}`, d.emailResposta);
		if (!ok) throw new HTTPException(502, { message: "Não consegui enviar o e-mail agora. Tente de novo em alguns minutos ou abra um chamado pela plataforma." });
		await tdb.run(
			"INSERT INTO audit_log (tenant_id, id, user_id, acao, alvo, dados_json) VALUES (?1, ?2, ?3, 'SUPORTE_EMAIL', ?4, ?5)",
			crypto.randomUUID(), userId, protocolo, JSON.stringify({ categoria: d.categoria, assunto: d.assunto, emailResposta: d.emailResposta }),
		);
		return c.json({ ok: true, protocolo, slaHoras: n.slaHoras, prazo: prazoTexto(prazoSla(new Date(), n.slaHoras)), emailResposta: d.emailResposta }, 201);
	})

	.post("/", async (c) => {
		const d = novoSchema.parse(await c.req.json());
		const n = await nivelDaLoja(c);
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
					Plano: `${n.plano.nome} (${t!.plano ?? "-"})`,
					SLA: slaTexto(n.slaHoras),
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
