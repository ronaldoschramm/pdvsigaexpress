import { Hono } from "hono";
import type { AppEnv } from "../types";
import { asaasEnv, gravarPagamento, type AsaasPagamento } from "../lib/asaas";
import { tokenConfere } from "../lib/cobranca";
import { ativarLote, lerRefPacote } from "../lib/cota-nfce";

/**
 * Webhook do Asaas (Integrações › Webhooks): URL https://<app>/api/webhooks/asaas,
 * token de autenticação = secret ASAAS_WEBHOOK_TOKEN. Eventos de cobrança (PAYMENT_*).
 * Responde 200 rápido sempre que o token confere, senão o Asaas pausa a fila depois de 15 falhas.
 */
export const webhookAsaas = new Hono<AppEnv>().post("/", async (c) => {
	const esperado = asaasEnv(c.env).ASAAS_WEBHOOK_TOKEN;
	if (!esperado) return c.json({ erro: "Webhook não configurado" }, 503);
	if (!tokenConfere(c.req.header("asaas-access-token"), esperado)) return c.json({ erro: "Token inválido" }, 401);

	const ev = await c.req.json<{ id?: string; event?: string; payment?: AsaasPagamento }>().catch(() => null);
	if (!ev?.event?.startsWith("PAYMENT_") || !ev.payment?.id) return c.json({ ok: true, ignorado: true });
	const p = ev.payment;

	const db = c.env.DB;

	// Pacote de notas avulsas (Pix): pago → libera na hora. Não entra nas mensalidades (Pix vencido não bloqueia a loja).
	const pacote = lerRefPacote(p.externalReference);
	if (pacote) {
		const lote = await db
			.prepare("SELECT tenant_id, id FROM nfce_creditos WHERE tenant_id = ?1 AND id = ?2 AND asaas_payment_id = ?3")
			.bind(pacote.tenantId, pacote.loteId, p.id)
			.first<{ tenant_id: string; id: string }>();
		if (!lote) return c.json({ ok: true, ignorado: "pacote desconhecido" });
		if (["PAYMENT_RECEIVED", "PAYMENT_CONFIRMED"].includes(ev.event)) await ativarLote(db, lote.tenant_id, lote.id);
		else if (["PAYMENT_DELETED", "PAYMENT_REFUNDED"].includes(ev.event))
			await db.prepare("UPDATE nfce_creditos SET status = 'CANCELADO' WHERE tenant_id = ?1 AND id = ?2 AND status = 'AGUARDANDO_PAGAMENTO'").bind(lote.tenant_id, lote.id).run();
		await db.prepare("INSERT OR IGNORE INTO billing_events (id, evento) VALUES (?1, ?2)").bind(ev.id ?? `${ev.event}:${p.id}:${Date.now()}`, ev.event).run();
		return c.json({ ok: true, pacote: true });
	}

	const loja = await db
		.prepare("SELECT id FROM tenants WHERE (?1 IS NOT NULL AND asaas_subscription_id = ?1) OR asaas_customer_id = ?2 LIMIT 1")
		.bind(p.subscription ?? null, p.customer)
		.first<{ id: string }>();
	if (!loja) return c.json({ ok: true, ignorado: "cliente desconhecido" }); // outra cobrança da conta Asaas, não é do PDV

	// Gravar é idempotente (mesmo evento de novo = mesmo resultado); o registro do evento fica junto, na mesma transação.
	await db.batch([
		gravarPagamento(db, loja.id, p, ev.event === "PAYMENT_DELETED"),
		db.prepare("INSERT OR IGNORE INTO billing_events (id, evento) VALUES (?1, ?2)").bind(ev.id ?? `${ev.event}:${p.id}:${Date.now()}`, ev.event),
	]);
	return c.json({ ok: true });
});
