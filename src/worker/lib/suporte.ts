/**
 * Níveis de suporte por plano. A regra segue a MENSALIDADE do plano (planoDe(plano).precoCent),
 * então continua certa quando a administração muda preços ou cria planos:
 *   - R$ 0 (Grátis):            chamado pela plataforma · SLA até 12 h úteis
 *   - abaixo de R$ 29 (MEI):    plataforma + e-mail     · SLA até 8 h úteis
 *   - R$ 29 ou mais:            assistente de IA na hora + plataforma + e-mail · SLA até 6 h úteis
 * O SLA é o prazo da 1ª resposta da equipe aos chamados por e-mail e pela plataforma (o assistente responde na hora).
 */

export type CanalSuporte = "CHATBOT" | "EMAIL" | "PLATAFORMA";

export interface NivelSuporte {
	nivel: "PLATAFORMA" | "EMAIL" | "COMPLETO";
	canais: CanalSuporte[];
	slaHoras: number;
}

/** Mensalidade a partir da qual o assistente de IA é liberado. */
export const PRECO_MIN_CHATBOT_CENT = 2900;

export function nivelSuporte(precoCent: number): NivelSuporte {
	if (precoCent >= PRECO_MIN_CHATBOT_CENT) return { nivel: "COMPLETO", canais: ["CHATBOT", "EMAIL", "PLATAFORMA"], slaHoras: 6 };
	if (precoCent > 0) return { nivel: "EMAIL", canais: ["EMAIL", "PLATAFORMA"], slaHoras: 8 };
	return { nivel: "PLATAFORMA", canais: ["PLATAFORMA"], slaHoras: 12 };
}

/** Horas úteis: segunda a sexta, das 8h às 18h, horário de Brasília (UTC−3, sem horário de verão). Feriados não entram. */
export const EXPEDIENTE = { inicio: 8, fim: 18 } as const;
const FUSO_MS = 3 * 3600e3;

/** Prazo do SLA: soma `horas` úteis a partir de `de`. Fora do expediente, a contagem começa no próximo dia útil às 8h. */
export function prazoSla(de: Date, horas: number): Date {
	// trabalha com o relógio de Brasília nos campos UTC
	let t = new Date(Math.floor((de.getTime() - FUSO_MS) / 60_000) * 60_000);
	let resta = Math.round(horas * 60);
	const ini = EXPEDIENTE.inicio * 60, fim = EXPEDIENTE.fim * 60;
	while (resta > 0) {
		const dia = t.getUTCDay();
		const min = t.getUTCHours() * 60 + t.getUTCMinutes();
		if (dia === 0 || dia === 6 || min >= fim) {
			t = new Date(Date.UTC(t.getUTCFullYear(), t.getUTCMonth(), t.getUTCDate() + 1, EXPEDIENTE.inicio));
			continue;
		}
		if (min < ini) {
			t = new Date(Date.UTC(t.getUTCFullYear(), t.getUTCMonth(), t.getUTCDate(), EXPEDIENTE.inicio));
			continue;
		}
		const usa = Math.min(fim - min, resta);
		t = new Date(t.getTime() + usa * 60_000);
		resta -= usa;
	}
	return new Date(t.getTime() + FUSO_MS);
}

const DIAS = ["dom.", "seg.", "ter.", "qua.", "qui.", "sex.", "sáb."];
/** "sex. 12/12 às 13:00" (horário de Brasília). */
export function prazoTexto(d: Date): string {
	const b = new Date(d.getTime() - FUSO_MS);
	const p = (n: number) => String(n).padStart(2, "0");
	return `${DIAS[b.getUTCDay()]} ${p(b.getUTCDate())}/${p(b.getUTCMonth() + 1)} às ${p(b.getUTCHours())}:${p(b.getUTCMinutes())}`;
}

/** Texto do SLA para o chamado e o e-mail. */
export const slaTexto = (horas: number, de = new Date()) => `até ${horas} h úteis (resposta até ${prazoTexto(prazoSla(de, horas))})`;

// ---------------------------------------------------------------------------
// Token do assistente: o PDV assina quem está pedindo ajuda; o chatbot confere com o mesmo segredo
// (SUPORTE_CHATBOT_SECRET aqui = PDV_SUPORTE_SECRET no projeto do chatbot). Vale 2 horas.
// ---------------------------------------------------------------------------

export interface TokenChatbot {
	v: 1;
	/** loja (tenant) */
	t: string;
	/** nome da loja */
	l: string;
	/** nome de quem está no PDV */
	u: string;
	/** GERENTE | OPERADOR */
	p: string;
	/** nome do plano */
	n: string;
	/** origem do PDV: o chatbot só conversa por postMessage com ela */
	o: string;
	/** expira em (segundos desde 1970) */
	exp: number;
}

export const TOKEN_CHATBOT_VALIDADE_S = 2 * 3600;

const b64url = (b: Uint8Array) => btoa(String.fromCharCode(...b)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");

export async function assinarTokenChatbot(segredo: string, dados: Omit<TokenChatbot, "v" | "exp">, agora = Date.now()): Promise<string> {
	const payload: TokenChatbot = { v: 1, ...dados, exp: Math.floor(agora / 1000) + TOKEN_CHATBOT_VALIDADE_S };
	const corpo = b64url(new TextEncoder().encode(JSON.stringify(payload)));
	const chave = await crypto.subtle.importKey("raw", new TextEncoder().encode(segredo), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
	const assinatura = new Uint8Array(await crypto.subtle.sign("HMAC", chave, new TextEncoder().encode(corpo)));
	return `${corpo}.${b64url(assinatura)}`;
}
