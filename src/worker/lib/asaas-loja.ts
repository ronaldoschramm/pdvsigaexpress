/**
 * Asaas da PRÓPRIA loja (adicional Financeiro): boletos e Pix para os clientes do lojista.
 * Diferente de lib/asaas.ts, que cobra a mensalidade da plataforma: aqui a chave é a da loja,
 * guardada criptografada em fin_integracoes, e o dinheiro cai na conta Asaas dela.
 */
import { HTTPException } from "hono/http-exception";
import { decryptSecret } from "./crypto";

export const URL_ASAAS = { PRODUCAO: "https://api.asaas.com/v3", SANDBOX: "https://api-sandbox.asaas.com/v3" } as const;
export type AmbienteAsaas = keyof typeof URL_ASAAS;

export interface ClienteAsaasLoja {
	chave: string;
	base: string;
}

/** Endereço da API: FIN_ASAAS_URL (só testes locais) ou o do ambiente escolhido pela loja. */
export const baseAsaas = (env: unknown, ambiente: string) =>
	((env as { FIN_ASAAS_URL?: string }).FIN_ASAAS_URL || URL_ASAAS[ambiente as AmbienteAsaas] || URL_ASAAS.PRODUCAO).replace(/\/$/, "");

/** Credencial da loja (null = loja não ligou o Asaas). */
export async function asaasDaLoja(env: Env, db: D1Database, tenantId: string): Promise<(ClienteAsaasLoja & { contaId: string | null; webhookToken: string }) | null> {
	const r = await db
		.prepare("SELECT ambiente, credencial_enc, webhook_token, conta_id FROM fin_integracoes WHERE tenant_id = ?1 AND provedor = 'ASAAS' AND ativo = 1")
		.bind(tenantId)
		.first<{ ambiente: string; credencial_enc: string; webhook_token: string; conta_id: string | null }>();
	if (!r) return null;
	return { chave: await decryptSecret(env, r.credencial_enc), base: baseAsaas(env, r.ambiente), contaId: r.conta_id, webhookToken: r.webhook_token };
}

export async function chamarAsaas<T>(cli: ClienteAsaasLoja, metodo: "GET" | "POST" | "PUT" | "DELETE", caminho: string, corpo?: unknown): Promise<T> {
	let r: Response;
	try {
		r = await fetch(cli.base + caminho, {
			method: metodo,
			headers: { access_token: cli.chave, "content-type": "application/json", "user-agent": "PDV-SigaExpress/1.0" },
			body: corpo === undefined ? undefined : JSON.stringify(corpo),
			signal: AbortSignal.timeout(15_000),
		});
	} catch {
		throw new HTTPException(502, { message: "Não consegui falar com o Asaas da loja agora. Tente de novo em instantes." });
	}
	const texto = await r.text();
	let json: unknown = null;
	try {
		json = texto ? JSON.parse(texto) : null;
	} catch {
		/* sem JSON */
	}
	if (r.status === 401) throw new HTTPException(422, { message: "A chave de API do Asaas da loja foi recusada. Confira em Financeiro › Configurar." });
	if (!r.ok) {
		const desc = (json as { errors?: { description?: string }[] } | null)?.errors?.map((x) => x.description).filter(Boolean).join("; ");
		throw new HTTPException(422, { message: `Asaas recusou: ${desc || `HTTP ${r.status}`}` });
	}
	return json as T;
}

export interface CobrancaAsaas {
	id: string;
	status: string;
	value: number;
	netValue?: number;
	dueDate: string;
	invoiceUrl?: string | null;
	bankSlipUrl?: string | null;
	paymentDate?: string | null;
	clientPaymentDate?: string | null;
	externalReference?: string | null;
	deleted?: boolean;
}

/** Cliente do lojista no Asaas, achado pelo CPF/CNPJ (ou criado). */
async function clienteAsaas(cli: ClienteAsaasLoja, p: { nome: string; doc: string; email?: string | null; telefone?: string | null }) {
	const achados = await chamarAsaas<{ data?: { id: string }[] }>(cli, "GET", `/customers?cpfCnpj=${encodeURIComponent(p.doc)}&limit=1`);
	if (achados.data?.[0]?.id) return achados.data[0].id;
	const novo = await chamarAsaas<{ id: string }>(cli, "POST", "/customers", {
		name: p.nome, cpfCnpj: p.doc, email: p.email || undefined, mobilePhone: p.telefone || undefined, notificationDisabled: true,
	});
	return novo.id;
}

/**
 * Emite a cobrança de um título: o cliente escolhe boleto ou Pix na página do Asaas (billingType UNDEFINED).
 * Multa e juros vão para o boleto. As notificações do próprio Asaas ficam desligadas: quem avisa o cliente
 * é a régua de lembretes do PDV, em nome da loja.
 */
export async function emitirCobrancaAsaas(
	cli: ClienteAsaasLoja,
	t: { id: string; descricao: string; valorCent: number; vencimento: string; nome: string; doc: string; email?: string | null; telefone?: string | null; multaPct: number; jurosMesPct: number; customerId?: string },
) {
	// no carnê o cliente é o mesmo em todas as parcelas: busca uma vez só
	const customer = t.customerId ?? (await clienteAsaas(cli, t));
	const c = await chamarAsaas<CobrancaAsaas>(cli, "POST", "/payments", {
		customer, billingType: "UNDEFINED", value: t.valorCent / 100, dueDate: t.vencimento, description: t.descricao.slice(0, 500),
		externalReference: `fin:${t.id}`, fine: { value: t.multaPct }, interest: { value: t.jurosMesPct },
	});
	// Pix copia e cola e linha digitável: se falharem, o link da cobrança continua valendo
	const [pix, linha] = await Promise.all([
		chamarAsaas<{ payload?: string }>(cli, "GET", `/payments/${encodeURIComponent(c.id)}/pixQrCode`).catch(() => null),
		chamarAsaas<{ identificationField?: string }>(cli, "GET", `/payments/${encodeURIComponent(c.id)}/identificationField`).catch(() => null),
	]);
	return { cobranca: c, pix: pix?.payload ?? null, linha: linha?.identificationField ?? null, customerId: customer };
}

/** Cadastra no Asaas da loja o aviso de pagamento (webhook) apontando para o PDV. */
export async function cadastrarWebhookAsaas(cli: ClienteAsaasLoja, url: string, token: string, email: string | null) {
	await chamarAsaas(cli, "POST", "/webhooks", {
		name: "PDV SigaExpress - Financeiro",
		url,
		email: email || undefined,
		enabled: true,
		interrupted: false,
		apiVersion: 3,
		authToken: token,
		sendType: "SEQUENTIALLY",
		events: ["PAYMENT_RECEIVED", "PAYMENT_CONFIRMED", "PAYMENT_DELETED", "PAYMENT_REFUNDED", "PAYMENT_RECEIVED_IN_CASH_UNDONE"],
	});
}
