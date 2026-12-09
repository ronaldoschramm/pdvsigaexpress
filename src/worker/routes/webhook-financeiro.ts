import { Hono } from "hono";
import type { AppEnv } from "../types";
import { tokenConfere } from "../lib/cobranca";
import { hojeBrasilia } from "../lib/cobranca";
import { TenantDb } from "../lib/tenant-db";
import type { CobrancaAsaas } from "../lib/asaas-loja";
import { baixarPorCobranca, desfazerCobranca } from "./financeiro";
import { marcarPixPago } from "./pix-auto";

/**
 * Aviso de pagamento do Asaas DA LOJA (adicional Financeiro): /api/webhooks/financeiro/asaas/:tenantId.
 * Cadastrado sozinho quando a loja liga o Asaas; o token (asaas-access-token) é único por loja.
 * Responde 200 sempre que o token confere, senão o Asaas pausa a fila da loja.
 */
export const webhookFinanceiro = new Hono<AppEnv>().post("/asaas/:tenantId", async (c) => {
	const tenantId = c.req.param("tenantId");
	const integ = await c.env.DB.prepare("SELECT webhook_token, conta_id FROM fin_integracoes WHERE tenant_id = ?1 AND provedor = 'ASAAS'")
		.bind(tenantId)
		.first<{ webhook_token: string; conta_id: string | null }>();
	if (!integ || !tokenConfere(c.req.header("asaas-access-token"), integ.webhook_token)) return c.json({ erro: "Token inválido" }, 401);

	const ev = await c.req.json<{ event?: string; payment?: CobrancaAsaas & { billingType?: string; pixQrCodeId?: string } }>().catch(() => null);
	const p = ev?.payment;
	if (!ev?.event || !p?.id) return c.json({ ok: true, ignorado: true });

	const tdb = new TenantDb(c.env.DB, tenantId);
	// Pix do caixa (QR Code com valor gerado pelo PDV): a venda fecha sozinha
	if (p.pixQrCodeId) {
		const pix = await tdb.first<{ id: string }>("SELECT id FROM pix_cobrancas WHERE tenant_id = ?1 AND externo_id = ?2", p.pixQrCodeId);
		if (pix) {
			if (ev.event === "PAYMENT_RECEIVED" || ev.event === "PAYMENT_CONFIRMED") await marcarPixPago(tdb, pix.id, p);
			return c.json({ ok: true });
		}
	}
	const cob = await tdb.first<{ id: string }>("SELECT id FROM fin_cobrancas WHERE tenant_id = ?1 AND provedor = 'ASAAS' AND externo_id = ?2", p.id);
	if (!cob) return c.json({ ok: true, ignorado: "cobrança de fora do PDV" });

	if (ev.event === "PAYMENT_RECEIVED" || ev.event === "PAYMENT_CONFIRMED") {
		const dia = (p.clientPaymentDate || p.paymentDate || hojeBrasilia()).slice(0, 10);
		const forma = p.billingType === "PIX" ? "PIX" : p.billingType === "CREDIT_CARD" ? "CARTAO" : "BOLETO";
		await baixarPorCobranca(tdb, cob.id, Math.round(p.value * 100), dia, forma, integ.conta_id);
	} else if (["PAYMENT_DELETED", "PAYMENT_REFUNDED", "PAYMENT_RECEIVED_IN_CASH_UNDONE"].includes(ev.event)) {
		await desfazerCobranca(tdb, cob.id);
	}
	return c.json({ ok: true });
});
