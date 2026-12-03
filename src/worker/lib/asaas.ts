/**
 * Cliente mínimo da API v3 do Asaas.
 * Chave no secret ASAAS_API_KEY; endereço em ASAAS_URL (produção: https://api.asaas.com/v3,
 * sandbox: https://api-sandbox.asaas.com/v3).
 */
import { HTTPException } from "hono/http-exception";
import { PAGO } from "./cobranca";
export { tokenConfere } from "./cobranca";

export interface AsaasEnv {
	ASAAS_API_KEY?: string;
	ASAAS_URL?: string;
	ASAAS_WEBHOOK_TOKEN?: string;
}

export interface AsaasPagamento {
	id: string;
	customer: string;
	subscription?: string | null;
	value: number;
	dueDate: string;
	status: string;
	invoiceUrl?: string | null;
	paymentDate?: string | null;
	clientPaymentDate?: string | null;
	description?: string | null;
	externalReference?: string | null;
	deleted?: boolean;
}

export const asaasEnv = (env: unknown) => env as AsaasEnv;
export const asaasConfigurado = (env: unknown) => !!asaasEnv(env).ASAAS_API_KEY;

export async function asaas<T>(env: unknown, metodo: "GET" | "POST" | "PUT" | "DELETE", caminho: string, corpo?: unknown): Promise<T> {
	const e = asaasEnv(env);
	if (!e.ASAAS_API_KEY) throw new HTTPException(503, { message: "Cobrança ainda não configurada na plataforma. Fale com o suporte." });
	const base = (e.ASAAS_URL || "https://api.asaas.com/v3").replace(/\/$/, "");
	let r: Response;
	try {
		r = await fetch(base + caminho, {
			method: metodo,
			headers: { access_token: e.ASAAS_API_KEY, "content-type": "application/json", "user-agent": "PDV-SigaExpress/1.0" },
			body: corpo === undefined ? undefined : JSON.stringify(corpo),
		});
	} catch (err) {
		console.error("asaas rede", caminho, err);
		throw new HTTPException(502, { message: "Não consegui falar com o Asaas agora. Tente de novo em instantes." });
	}
	const texto = await r.text();
	let json: unknown = null;
	try {
		json = texto ? JSON.parse(texto) : null;
	} catch {
		/* resposta sem JSON */
	}
	if (!r.ok) {
		const desc = (json as { errors?: { description?: string }[] } | null)?.errors?.map((x) => x.description).filter(Boolean).join("; ");
		console.error("asaas", metodo, caminho, r.status, texto.slice(0, 300));
		throw new HTTPException(502, { message: `Asaas recusou: ${desc || `HTTP ${r.status}`}` });
	}
	return json as T;
}

/**
 * Grava/atualiza a cobrança local a partir do objeto do Asaas.
 * Não volta de "pago" para pendente/vencida (eventos podem chegar fora de ordem).
 */
export function gravarPagamento(db: D1Database, tenantId: string, p: AsaasPagamento, apagado = false) {
	const status = apagado || p.deleted ? "DELETED" : p.status;
	const pagoEm = p.clientPaymentDate || p.paymentDate || null;
	return db
		.prepare(
			`INSERT INTO billing_payments (tenant_id, id, descricao, valor_cent, vencimento, status, link, pago_em)
			 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)
			 ON CONFLICT (tenant_id, id) DO UPDATE SET
			   descricao = excluded.descricao, valor_cent = excluded.valor_cent, vencimento = excluded.vencimento, link = COALESCE(excluded.link, link),
			   pago_em = COALESCE(excluded.pago_em, pago_em),
			   status = CASE WHEN billing_payments.status IN (${PAGO.map((s) => `'${s}'`).join(",")}) AND excluded.status IN ('PENDING','OVERDUE')
			                 THEN billing_payments.status ELSE excluded.status END,
			   atualizado_em = strftime('%Y-%m-%dT%H:%M:%fZ','now')`,
		)
		.bind(tenantId, p.id, p.description ?? null, Math.round(p.value * 100), p.dueDate, status, p.invoiceUrl ?? null, pagoEm);
}

/** Busca no Asaas as cobranças da assinatura e grava (usado ao assinar e no botão "Já paguei"). */
export async function sincronizarAssinatura(env: Env, tenantId: string, assinatura: string) {
	const r = await asaas<{ data: AsaasPagamento[] }>(env, "GET", `/subscriptions/${encodeURIComponent(assinatura)}/payments`);
	if (r.data?.length) await env.DB.batch(r.data.map((p) => gravarPagamento(env.DB, tenantId, p)));
}
