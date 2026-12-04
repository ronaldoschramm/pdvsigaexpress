import { Hono } from "hono";
import { HTTPException } from "hono/http-exception";
import { z } from "zod";
import type { AppEnv } from "../types";
import { requireGerente } from "../middleware/auth";
import { asaas, asaasConfigurado, type AsaasPagamento } from "../lib/asaas";
import { hojeBrasilia } from "../lib/cobranca";
import { ativarLote, cotaNfce, refPacote } from "../lib/cota-nfce";
import { tabelaPlanos } from "../lib/planos";
import { garantirClienteAsaas } from "./planos";

const PAGO = ["RECEIVED", "CONFIRMED", "RECEIVED_IN_CASH"];

interface Lote {
	id: string; origem: string; quantidade: number; usados: number; valor_cent: number; status: string;
	validade_dias: number; expira_em: string | null; criado_em: string; ativado_em: string | null; asaas_payment_id: string | null; observacao: string | null;
}

/** QR Code do Pix da cobrança (imagem base64 e copia e cola). */
async function pixDe(env: Env, paymentId: string) {
	const q = await asaas<{ encodedImage: string; payload: string; expirationDate?: string }>(env, "GET", `/payments/${encodeURIComponent(paymentId)}/pixQrCode`);
	return { imagem: q.encodedImage, copiaECola: q.payload, expiraEm: q.expirationDate ?? null };
}

/**
 * Notas avulsas da loja (Configurações › Plano): saldo, compra de pacotes por Pix e acompanhamento do pagamento.
 * Pacote liberado quando o Asaas confirma o Pix (webhook ou consulta desta tela).
 */
export const creditosRoutes = new Hono<AppEnv>()
	/** Cota do mês (franquia + avulsas), pacotes à venda e histórico de lotes. Qualquer usuário vê a cota (o caixa usa). */
	.get("/", async (c) => {
		const { tenantId } = c.get("auth");
		const t = await c.get("tdb").tenant<{ plano: string; ambiente: string }>("plano, ambiente");
		const cfg = tabelaPlanos();
		const [cota, lotes] = await Promise.all([
			cotaNfce(c.env.DB, tenantId, t?.plano),
			c.get("tdb").all<Lote>(
				`SELECT id, origem, quantidade, usados, valor_cent, status, validade_dias, expira_em, criado_em, ativado_em, asaas_payment_id, observacao
				   FROM nfce_creditos WHERE tenant_id = ?1 AND (status = 'ATIVO' OR criado_em > strftime('%Y-%m-%dT%H:%M:%fZ','now','-2 day'))
				  ORDER BY criado_em DESC LIMIT 30`,
			),
		]);
		return c.json({
			cota,
			producao: t?.ambiente === "PRODUCAO",
			pacotes: cfg.pacotesNfce.map((q) => ({ quantidade: q, valorCent: q * cfg.notaExtraCent })),
			precoNotaCent: cfg.notaExtraCent,
			validadeDias: cfg.validadeCreditosDias,
			pixDisponivel: asaasConfigurado(c.env),
			lotes: lotes.map((l) => ({ ...l, asaas_payment_id: undefined, vencido: !!l.expira_em && l.expira_em < new Date().toISOString() })),
		});
	})

	/** Compra um pacote: cria a cobrança Pix no Asaas e devolve o QR Code. */
	.post("/comprar", requireGerente, async (c) => {
		const cfg = tabelaPlanos();
		const { quantidade } = z
			.object({ quantidade: z.number().int().refine((q) => cfg.pacotesNfce.includes(q), `Escolha um dos pacotes: ${cfg.pacotesNfce.join(", ")} notas`) })
			.parse(await c.req.json());
		if (!asaasConfigurado(c.env)) throw new HTTPException(503, { message: "Pagamento por Pix ainda não configurado na plataforma. Fale com o suporte." });
		const { tenantId, userId, nome } = c.get("auth");
		const tdb = c.get("tdb");
		const t = (await tdb.tenant<{ cnpj: string; razao_social: string; telefone: string | null; asaas_customer_id: string | null; plano: string }>(
			"cnpj, razao_social, telefone, asaas_customer_id, plano",
		))!;
		const pendentes = await tdb.first<{ n: number }>(
			"SELECT COUNT(*) AS n FROM nfce_creditos WHERE tenant_id = ?1 AND status = 'AGUARDANDO_PAGAMENTO' AND criado_em > strftime('%Y-%m-%dT%H:%M:%fZ','now','-1 hour')",
		);
		if ((pendentes?.n ?? 0) >= 5) throw new HTTPException(429, { message: "Há várias compras aguardando pagamento. Pague uma delas ou aguarde alguns minutos." });

		const cliente = await garantirClienteAsaas(c.env, tenantId, t, userId);
		const id = crypto.randomUUID();
		const valorCent = quantidade * cfg.notaExtraCent;
		await tdb.run(
			`INSERT INTO nfce_creditos (tenant_id, id, origem, quantidade, valor_cent, status, validade_dias, criado_por)
			 VALUES (?1, ?2, 'COMPRA', ?3, ?4, 'AGUARDANDO_PAGAMENTO', ?5, ?6)`,
			id, quantidade, valorCent, cfg.validadeCreditosDias, nome,
		);
		const p = await asaas<AsaasPagamento>(c.env, "POST", "/payments", {
			customer: cliente, billingType: "PIX", value: valorCent / 100, dueDate: hojeBrasilia(),
			description: `PDV SigaExpress - pacote de ${quantidade} NFC-e`, externalReference: refPacote(tenantId, id),
		});
		await tdb.batch([
			tdb.prepare("UPDATE nfce_creditos SET asaas_payment_id = ?3 WHERE tenant_id = ?1 AND id = ?2", id, p.id),
			tdb.prepare("INSERT INTO audit_log (tenant_id, id, user_id, acao, alvo, dados_json) VALUES (?1, ?2, ?3, 'PACOTE_NFCE_PEDIDO', ?4, ?5)",
				crypto.randomUUID(), userId, id, JSON.stringify({ quantidade, valorCent, pagamento: p.id })),
		]);
		return c.json({ id, quantidade, valorCent, status: "AGUARDANDO_PAGAMENTO", pix: await pixDe(c.env, p.id) }, 201);
	})

	/** Situação da compra. Aguardando: confere no Asaas (não depende do webhook) e libera se o Pix já caiu. */
	.get("/:id", requireGerente, async (c) => {
		const { tenantId } = c.get("auth");
		const tdb = c.get("tdb");
		const l = await tdb.first<Lote>("SELECT * FROM nfce_creditos WHERE tenant_id = ?1 AND id = ?2", c.req.param("id"));
		if (!l) throw new HTTPException(404, { message: "Compra não encontrada" });
		let status = l.status;
		let pix = null;
		if (status === "AGUARDANDO_PAGAMENTO" && l.asaas_payment_id) {
			const p = await asaas<AsaasPagamento>(c.env, "GET", `/payments/${encodeURIComponent(l.asaas_payment_id)}`);
			if (PAGO.includes(p.status)) {
				await ativarLote(c.env.DB, tenantId, l.id);
				status = "ATIVO";
			} else if (p.deleted || p.status === "REFUNDED") {
				await tdb.run("UPDATE nfce_creditos SET status = 'CANCELADO' WHERE tenant_id = ?1 AND id = ?2 AND status = 'AGUARDANDO_PAGAMENTO'", l.id);
				status = "CANCELADO";
			} else if (c.req.query("qr")) {
				pix = await pixDe(c.env, l.asaas_payment_id);
			}
		}
		const cota = await cotaNfce(c.env.DB, tenantId, (await tdb.tenant<{ plano: string }>("plano"))?.plano);
		return c.json({ id: l.id, quantidade: l.quantidade, valorCent: l.valor_cent, status, pix, cota });
	});
