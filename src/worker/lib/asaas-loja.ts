/**
 * Asaas da PRÓPRIA loja (adicional Financeiro): boletos e Pix para os clientes do lojista.
 * Diferente de lib/asaas.ts, que cobra a mensalidade da plataforma: aqui a chave é a da loja,
 * guardada criptografada em fin_integracoes, e o dinheiro cai na conta Asaas dela.
 */
import { HTTPException } from "hono/http-exception";
import { decryptSecret, encryptSecret, randomToken, uuid } from "./crypto";
import type { TenantDb } from "./tenant-db";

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

/**
 * Liga o Asaas da loja (Financeiro › Configurar ou Configurações › Pix automático): confere a chave,
 * cadastra o aviso de pagamento e guarda tudo criptografado. Uma integração só por loja, usada pelos dois.
 */
export async function ligarAsaasLoja(
	env: Env, tdb: TenantDb, origem: string, userId: string,
	d: { chave: string; ambiente: AmbienteAsaas; contaId?: string | null; manterConta?: boolean },
) {
	const cli = { chave: d.chave, base: baseAsaas(env, d.ambiente) };
	await chamarAsaas(cli, "GET", "/customers?limit=1"); // chave errada → 422 com mensagem clara
	const token = randomToken(32);
	const url = `${origem}/api/webhooks/financeiro/asaas/${tdb.tenantId}`;
	const email = await tdb.first<{ email: string | null }>("SELECT COALESCE(u.email, o.email) AS email FROM users u LEFT JOIN users o ON o.id = u.vinculo_user_id WHERE u.tenant_id = ?1 AND u.id = ?2", userId);
	let webhookOk = 1;
	let aviso: string | null = null;
	try {
		await cadastrarWebhookAsaas(cli, url, token, email?.email ?? null);
	} catch (e) {
		webhookOk = 0;
		aviso = `A chave funciona, mas não consegui cadastrar o aviso de pagamento no Asaas (${(e as Error).message}). Cadastre à mão em Integrações › Webhooks com a URL e o token mostrados nesta tela, ou os pagamentos não vão baixar sozinhos.`;
	}
	await tdb.run(
		`INSERT INTO fin_integracoes (tenant_id, provedor, ambiente, credencial_enc, webhook_token, webhook_ok, conta_id) VALUES (?1, 'ASAAS', ?2, ?3, ?4, ?5, ?6)
		 ON CONFLICT(tenant_id, provedor) DO UPDATE SET ambiente = ?2, credencial_enc = ?3, webhook_token = ?4, webhook_ok = ?5,
		   conta_id = CASE WHEN ?7 = 1 THEN fin_integracoes.conta_id ELSE ?6 END, ativo = 1, atualizado_em = strftime('%Y-%m-%dT%H:%M:%fZ','now')`,
		d.ambiente, await encryptSecret(env, d.chave), token, webhookOk, d.contaId ?? null, d.manterConta ? 1 : 0,
	);
	await tdb.run(
		"INSERT INTO audit_log (tenant_id, id, user_id, acao, alvo, dados_json) VALUES (?1, ?2, ?3, 'FIN_ASAAS_LIGADO', 'ASAAS', ?4)",
		uuid(), userId, JSON.stringify({ ambiente: d.ambiente, webhookOk: !!webhookOk }),
	);
	// token só aparece agora, para o cadastro manual quando o automático falhar
	return { ok: true, webhookOk: !!webhookOk, aviso, ...(webhookOk ? {} : { webhookUrl: url, webhookToken: token }) };
}

/** Pix copia e cola com o valor, uso único, na chave Pix da conta Asaas da loja (QR Code estático com valor). */
export async function criarQrPixAsaas(cli: ClienteAsaasLoja, p: { valorCent: number; descricao: string; ref: string; expiraSeg: number }) {
	const chaves = await chamarAsaas<{ data?: { key?: string; status?: string }[] }>(cli, "GET", "/pix/addressKeys?status=ACTIVE&limit=1");
	const chave = chaves.data?.find((k) => k.key)?.key;
	if (!chave) throw new HTTPException(422, { message: "A conta Asaas da loja não tem chave Pix ativa. Cadastre uma chave no app do Asaas (Pix › Minhas chaves)." });
	const qr = await chamarAsaas<{ id: string; payload: string }>(cli, "POST", "/pix/qrCodes/static", {
		addressKey: chave, description: p.descricao.slice(0, 37), value: p.valorCent / 100, format: "PAYLOAD",
		expirationSeconds: p.expiraSeg, allowsMultiplePayments: false, externalReference: p.ref,
	});
	return { id: qr.id, payload: qr.payload };
}

/** Pagamento recebido por um QR Code estático (null = ainda não pago). */
export async function pagamentoDoQrPix(cli: ClienteAsaasLoja, qrId: string) {
	const r = await chamarAsaas<{ data?: (CobrancaAsaas & { pixQrCodeId?: string })[] }>(cli, "GET", `/payments?pixQrCodeId=${encodeURIComponent(qrId)}&limit=10`);
	return r.data?.find((p) => !p.deleted && ["RECEIVED", "CONFIRMED", "RECEIVED_IN_CASH"].includes(p.status)) ?? null;
}
