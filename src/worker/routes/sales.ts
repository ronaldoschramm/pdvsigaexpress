import { Hono } from "hono";
import { emiteNfce } from "../lib/planos";
import { HTTPException } from "hono/http-exception";
import { z } from "zod";
import type { AppEnv } from "../types";
import { requireGerente } from "../middleware/auth";
import { PRAZO_CANCELAMENTO_MIN } from "../durable/tenant-do";
import { aplicarPromocoes, descontoPagamento, promocaoPagamento } from "../lib/promocoes";
import { carregarPromocoes } from "./promocoes";
import { SERVICO_MAX_BP } from "../lib/comandas";

const saleSchema = z.object({
	id: z.string().uuid(), // gerado no aparelho
	tipo: z.enum(["GERENCIAL", "FISCAL"]),
	criadoEm: z.string().datetime(),
	customerDoc: z
		.string()
		.transform((s) => s.replace(/\D/g, ""))
		.pipe(z.string().regex(/^(\d{11}|\d{14})$/, "CPF/CNPJ inválido"))
		.optional()
		.nullable(),
	descontoCent: z.number().int().nonnegative().default(0),
	/** Desconto da promoção por forma de pagamento (fora do limite de desconto do operador). */
	descontoPromoCent: z.number().int().nonnegative().default(0),
	promocaoId: z.string().optional().nullable(),
	/** Cliente da venda (obrigatório quando há pagamento no fiado). */
	customerId: z.string().uuid().optional().nullable(),
	pediuNota: z.boolean().default(false),
	/** Comanda/mesa fechada por esta venda (adicional Mesas e comandas). */
	comandaId: z.string().uuid().optional().nullable(),
	/** Recebida sem internet, pela cópia guardada no caixa: hora (do servidor) dessa cópia. */
	comandaCopiaEm: z.string().datetime().optional().nullable(),
	/** Pagamento parcial da comanda (cada um paga o que consumiu): a comanda continua aberta com o resto. */
	comandaParcial: z.boolean().default(false),
	/** Itens da comanda pagos por esta venda (seq do item e quanto dele; meio a meio = metade). */
	comandaItens: z.array(z.object({ seq: z.number().int().positive(), qtdMilesimos: z.number().int().positive() })).max(300).optional(),
	/** O cliente não quis pagar a taxa de serviço. */
	servicoTirado: z.boolean().default(false),
	/** Orçamento / pré-venda finalizado por esta venda (O + número no caixa). */
	orcamentoId: z.string().uuid().optional().nullable(),
	itens: z
		.array(
			z.object({
				productId: z.string().uuid(),
				qtdMilesimos: z.number().int().positive(),
				precoCent: z.number().int().nonnegative(),
				descontoCent: z.number().int().nonnegative().default(0),
				/** Desconto de promoção do item (fora do limite de desconto do operador). */
				descontoPromoCent: z.number().int().nonnegative().default(0),
				promocaoId: z.string().optional().nullable(),
			}),
		)
		.min(1),
	pagamentos: z
		.array(
			z.object({
				forma: z.enum(["DINHEIRO", "PIX", "CREDITO", "DEBITO", "FIADO", "VALE"]),
				valorCent: z.number().int().positive(),
				trocoCent: z.number().int().nonnegative().default(0),
				/** Vale-troca usado (forma VALE). */
				valeId: z.string().uuid().optional().nullable(),
				/** Pix confirmado automaticamente (cobrança gerada em /pix-auto). */
				pixCobrancaId: z.string().uuid().optional().nullable(),
			}),
		)
		.min(1),
});
type Sale = z.infer<typeof saleSchema>;

const SEM_NFCE = "O plano da loja não emite NFC-e. Faça a venda como gerencial ou mude para um plano com NFC-e (engrenagem › Plano e adicionais).";

const itemTotal = (i: Sale["itens"][number]) => Math.round((i.precoCent * i.qtdMilesimos) / 1000) - i.descontoCent - i.descontoPromoCent;

export const salesRoutes = new Hono<AppEnv>()
	/**
	 * Recebe vendas do aparelho (uma ou várias, fila offline). Idempotente pelo id da venda.
	 * Os dados fiscais do item (NCM/CFOP/CSOSN) vêm do cadastro no servidor, nunca do navegador.
	 */
	.post("/sync", async (c) => {
		const body = z.object({ sales: z.array(saleSchema).min(1).max(50) }).parse(await c.req.json());
		const tdb = c.get("tdb");
		const { userId } = c.get("auth");
		const loja = await tdb.tenant<{ plano: string; ambiente: string; nfce_mes_custom: number | null }>("plano, ambiente, nfce_mes_custom");
		const podeNfce = emiteNfce(loja?.plano, loja?.ambiente ?? "SANDBOX", loja?.nfce_mes_custom);

		const ids = [...new Set(body.sales.flatMap((s) => s.itens.map((i) => i.productId)))];
		const prods = await tdb.all<{ id: string; descricao: string; unidade: string; ncm: string; cfop: string | null; csosn_cst: string | null; servico: number }>(
			`SELECT p.id, p.descricao, p.unidade, p.ncm, f.cfop, f.csosn_cst, p.servico
			   FROM products p
			   LEFT JOIN fiscal_profiles f ON f.tenant_id = p.tenant_id AND f.id = COALESCE(
			        p.fiscal_profile_id,
			        (SELECT id FROM fiscal_profiles WHERE tenant_id = p.tenant_id AND padrao = 1 LIMIT 1))
			  WHERE p.tenant_id = ?1 AND p.id IN (SELECT value FROM json_each(?2))`,
			JSON.stringify(ids),
		);
		const byId = new Map(prods.map((p) => [p.id, p]));
		const clienteIds = [...new Set(body.sales.map((s) => s.customerId).filter((x): x is string => !!x))];
		const clientes = new Set(
			clienteIds.length
				? (await tdb.all<{ id: string }>("SELECT id FROM customers WHERE tenant_id = ?1 AND id IN (SELECT value FROM json_each(?2))", JSON.stringify(clienteIds))).map((r) => r.id)
				: [],
		);

		// Orçamentos: o desconto já aprovado por quem fez o orçamento vale no caixa, mesmo acima do limite do operador
		const orcIds = [...new Set(body.sales.map((s) => s.orcamentoId).filter((x): x is string => !!x))];
		const orcamentos = new Map(
			orcIds.length
				? (await tdb.all<{ id: string; desconto_cent: number }>(`SELECT o.id, o.desconto_cent + COALESCE((SELECT SUM(i.desconto_promo_cent) FROM orcamento_itens i WHERE i.tenant_id = o.tenant_id AND i.orcamento_id = o.id), 0) AS desconto_cent
				   FROM orcamentos o WHERE o.tenant_id = ?1 AND o.id IN (SELECT value FROM json_each(?2))`, JSON.stringify(orcIds))).map((r) => [r.id, r.desconto_cent])
				: [],
		);

		const valeIds = [...new Set(body.sales.flatMap((s) => s.pagamentos.map((p) => p.valeId)).filter((x): x is string => !!x))];
		const vales = new Set(
			valeIds.length
				? (await tdb.all<{ id: string }>("SELECT id FROM vales WHERE tenant_id = ?1 AND cancelado_em IS NULL AND id IN (SELECT value FROM json_each(?2))", JSON.stringify(valeIds))).map((r) => r.id)
				: [],
		);

		// Promoções: conferidas aqui pela hora da venda (inclusive as já desligadas, pois a venda pode ter sido feita sem internet).
		// O que passar do que a promoção permite conta como desconto manual do operador.
		const temPromo = body.sales.some((s) => s.descontoPromoCent > 0 || s.itens.some((i) => i.descontoPromoCent > 0));
		const promocoes = temPromo ? (await carregarPromocoes(tdb, true)).map((p) => ({ ...p, ativo: true })) : [];
		const idsPromo = new Set(promocoes.map((p) => p.id));

		const stmts: D1PreparedStatement[] = [];
		const result: { id: string; ok: boolean; erro?: string }[] = [];

		for (const s of body.sales) {
			if (s.tipo === "FISCAL" && !podeNfce) {
				result.push({ id: s.id, ok: false, erro: SEM_NFCE });
				continue;
			}
			const faltando = s.itens.find((i) => !byId.has(i.productId));
			if (faltando) {
				result.push({ id: s.id, ok: false, erro: `Produto ${faltando.productId} não pertence a esta loja` });
				continue;
			}
			// Taxa de serviço (item "Taxa de serviço" da loja): até 20% do consumo e fora da conta do desconto do operador
			const ehServico = (i: Sale["itens"][number]) => byId.get(i.productId)!.servico === 1;
			const servicoCent = s.itens.filter(ehServico).reduce((acc, i) => acc + itemTotal(i), 0);
			const bruto = s.itens.filter((i) => !ehServico(i)).reduce((acc, i) => acc + Math.round((i.precoCent * i.qtdMilesimos) / 1000), 0);
			const total = s.itens.reduce((acc, i) => acc + itemTotal(i), 0) - s.descontoCent - s.descontoPromoCent;
			if (servicoCent > 0 && servicoCent > Math.ceil((total - servicoCent) * (SERVICO_MAX_BP / 10000)) + 1) {
				result.push({ id: s.id, ok: false, erro: "Taxa de serviço acima de 20% do consumo" });
				continue;
			}
			if (s.itens.some((i) => itemTotal(i) <= 0) || total <= 0) {
				result.push({ id: s.id, ok: false, erro: "Desconto maior ou igual ao valor do item/venda" });
				continue;
			}
			// Quanto de promoção é aceito em cada item e no pagamento; só isso fica registrado como promoção
			const aceitoItem = s.itens.map(() => 0);
			let aceitoPag = 0;
			if (temPromo) {
				// Hora da venda e 15 min antes (pagamento demorado no fim de um happy hour, relógio do aparelho um pouco adiantado)
				const agora = new Date(s.criadoEm);
				const antes = new Date(agora.getTime() - 15 * 60e3);
				const linhas = s.itens.map((i) => ({ productId: i.productId, qtdMilesimos: i.qtdMilesimos, precoCent: i.precoCent }));
				const p1 = aplicarPromocoes(linhas, promocoes, agora), p2 = aplicarPromocoes(linhas, promocoes, antes);
				s.itens.forEach((i, k) => (aceitoItem[k] = Math.min(i.descontoPromoCent, Math.max(p1[k].descontoCent, p2[k].descontoCent))));
				if (s.descontoPromoCent > 0) {
					const base = total + s.descontoPromoCent;
					const formas = [...new Set(s.pagamentos.map((p) => p.forma))];
					const pode = Math.max(descontoPagamento(promocaoPagamento(promocoes, formas, agora), base), descontoPagamento(promocaoPagamento(promocoes, formas, antes), base));
					aceitoPag = Math.min(s.descontoPromoCent, pode);
				}
			}
			const promoAceita = aceitoItem.reduce((a, v) => a + v, 0) + aceitoPag;
			const descontoPct = bruto ? ((bruto + servicoCent - total - promoAceita) / bruto) * 100 : 0;
			const aprovadoNoOrcamento = s.orcamentoId ? (orcamentos.get(s.orcamentoId) ?? -1) : -1;
			if (descontoPct > c.get("auth").limiteDescontoPct + 1e-9 && bruto + servicoCent - total - promoAceita > aprovadoNoOrcamento) {
				result.push({ id: s.id, ok: false, erro: `Desconto de ${descontoPct.toFixed(1)}% acima do limite do operador` });
				continue;
			}
			if (s.customerId && !clientes.has(s.customerId)) {
				result.push({ id: s.id, ok: false, erro: "Cliente não pertence a esta loja" });
				continue;
			}
			if (s.pagamentos.some((p) => p.forma === "FIADO" && p.trocoCent > 0)) {
				result.push({ id: s.id, ok: false, erro: "Fiado não tem troco" });
				continue;
			}
			if (s.pagamentos.some((p) => p.forma === "FIADO") && !s.customerId) {
				result.push({ id: s.id, ok: false, erro: "Venda no fiado sem cliente" });
				continue;
			}
			if (s.pagamentos.some((p) => p.forma === "VALE" && (p.trocoCent > 0 || !p.valeId || !vales.has(p.valeId)))) {
				result.push({ id: s.id, ok: false, erro: "Vale-troca inválido (ou com troco)" });
				continue;
			}
			const pago = s.pagamentos.reduce((acc, p) => acc + p.valorCent - p.trocoCent, 0);
			if (pago !== total) {
				result.push({ id: s.id, ok: false, erro: `Pagamentos (${pago}) diferem do total (${total})` });
				continue;
			}
			const status = s.tipo === "GERENCIAL" ? "GERENCIAL_CONCLUIDA" : "FISCAL_PENDENTE";
			stmts.push(
				tdb.prepare(
					`INSERT OR IGNORE INTO sales (tenant_id, id, user_id, tipo, status, total_cent, desconto_cent, customer_doc, pediu_nota, criado_em, session_id, customer_id, orcamento_id,
					                              desconto_promo_cent, promocao_id, comanda_id, servico_cent, servico_tirado)
					 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10,
					         (SELECT id FROM cash_sessions WHERE tenant_id = ?1 AND user_id = ?3 AND fechado_em IS NULL), ?11, ?12, ?13, ?14, ?15, ?16, ?17)`,
					s.id, userId, s.tipo, status, total, s.descontoCent + s.descontoPromoCent, s.customerDoc ?? null, s.pediuNota ? 1 : 0, s.criadoEm, s.customerId ?? null,
					s.orcamentoId && orcamentos.has(s.orcamentoId) ? s.orcamentoId : null,
					aceitoPag, aceitoPag && s.promocaoId && idsPromo.has(s.promocaoId) ? s.promocaoId : null,
					s.comandaId ?? null, servicoCent, s.servicoTirado ? 1 : 0,
				),
				...s.itens.map((i, n) => {
					const p = byId.get(i.productId)!;
					return tdb.prepare(
						`INSERT OR IGNORE INTO sale_items (tenant_id, sale_id, seq, product_id, descricao, qtd_milesimos, preco_cent, desconto_cent, unidade, ncm, cfop, csosn_cst,
						                                   desconto_promo_cent, promocao_id)
						 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14)`,
						s.id, n + 1, p.id, p.descricao, i.qtdMilesimos, i.precoCent, i.descontoCent + i.descontoPromoCent, p.unidade, p.ncm, p.cfop ?? "5102", p.csosn_cst ?? "102",
						aceitoItem[n], aceitoItem[n] && i.promocaoId && idsPromo.has(i.promocaoId) ? i.promocaoId : null,
					);
				}),
				...s.pagamentos.map((p, n) =>
					tdb.prepare(
						"INSERT OR IGNORE INTO sale_payments (tenant_id, sale_id, seq, forma, valor_cent, troco_cent, vale_id, pix_cobranca_id) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)",
						s.id, n + 1, p.forma, p.valorCent, p.trocoCent, p.forma === "VALE" ? p.valeId : null, p.forma === "PIX" ? (p.pixCobrancaId ?? null) : null,
					),
				),
			);
			if (s.orcamentoId && orcamentos.has(s.orcamentoId))
				stmts.push(
					tdb.prepare(
						"UPDATE orcamentos SET status = 'VENDIDO', sale_id = ?3, vendido_em = ?4 WHERE tenant_id = ?1 AND id = ?2 AND status = 'ABERTO'",
						s.orcamentoId, s.id, s.criadoEm,
					),
				);
			// Pix confirmado pelo Asaas: a cobrança fica presa a esta venda (uma cobrança, uma venda)
			for (const pg of s.pagamentos)
				if (pg.forma === "PIX" && pg.pixCobrancaId)
					stmts.push(tdb.prepare("UPDATE pix_cobrancas SET sale_id = ?3 WHERE tenant_id = ?1 AND id = ?2 AND sale_id IS NULL", pg.pixCobrancaId, s.id));
			if (s.comandaId && s.comandaParcial) {
				// Pagamento parcial: marca o que foi pago; a comanda continua aberta com o resto
				for (const ci of s.comandaItens ?? [])
					stmts.push(
						tdb.prepare(
							"INSERT OR IGNORE INTO comanda_pagos (tenant_id, sale_id, comanda_id, seq, qtd_milesimos) VALUES (?1, ?2, ?3, ?4, ?5)",
							s.id, s.comandaId, ci.seq, ci.qtdMilesimos,
						),
					);
			} else if (s.comandaId && s.comandaCopiaEm) {
				// Paga pela cópia offline: se lançaram itens depois dela, a comanda continua aberta só com eles.
				const novos = "EXISTS (SELECT 1 FROM comanda_itens n WHERE n.tenant_id = ?1 AND n.comanda_id = ?2 AND n.cancelado_em IS NULL AND n.criado_em > ?3)";
				stmts.push(
					tdb.prepare(
						`UPDATE comanda_itens SET cancelado_em = ?4, cancelado_por = 'Pago no caixa sem internet'
						  WHERE tenant_id = ?1 AND comanda_id = ?2 AND cancelado_em IS NULL AND criado_em <= ?3 AND ${novos}
						    AND EXISTS (SELECT 1 FROM comandas WHERE tenant_id = ?1 AND id = ?2 AND status IN ('ABERTA', 'NO_CAIXA'))`,
						s.comandaId, s.comandaCopiaEm, s.criadoEm,
					),
					tdb.prepare(
						`UPDATE comandas SET status = 'ABERTA', no_caixa_em = NULL WHERE tenant_id = ?1 AND id = ?2 AND status = 'NO_CAIXA' AND ${novos}`,
						s.comandaId, s.comandaCopiaEm,
					),
					tdb.prepare(
						`UPDATE comandas SET status = 'FECHADA', sale_id = ?4, fechada_em = ?5, no_caixa_em = NULL
						  WHERE tenant_id = ?1 AND id = ?2 AND status IN ('ABERTA', 'NO_CAIXA') AND NOT ${novos}`,
						s.comandaId, s.comandaCopiaEm, s.id, s.criadoEm,
					),
				);
			} else if (s.comandaId)
				stmts.push(
					tdb.prepare(
						"UPDATE comandas SET status = 'FECHADA', sale_id = ?3, fechada_em = ?4, no_caixa_em = NULL WHERE tenant_id = ?1 AND id = ?2 AND status IN ('ABERTA', 'NO_CAIXA')",
						s.comandaId, s.id, s.criadoEm,
					),
				);
			result.push({ id: s.id, ok: true });
		}

		if (stmts.length) await tdb.batch(stmts);
		return c.json({ result });
	})

	/** Emite (ou reemite após correção) a NFC-e de uma venda. Também converte gerencial → NFC-e. */
	.post("/:id/nfce", async (c) => {
		const { tenantId } = c.get("auth");
		const saleId = c.req.param("id");
		const loja = await c.get("tdb").tenant<{ plano: string; ambiente: string; nfce_mes_custom: number | null }>("plano, ambiente, nfce_mes_custom");
		if (!emiteNfce(loja?.plano, loja?.ambiente ?? "SANDBOX", loja?.nfce_mes_custom)) throw new HTTPException(409, { message: SEM_NFCE });
		// Converter gerencial → NFC-e: pode informar o CPF/CNPJ do consumidor nessa hora.
		const corpo = z
			.object({ customerDoc: z.string().transform((s) => s.replace(/\D/g, "")).pipe(z.string().regex(/^(\d{11}|\d{14})?$/, "CPF/CNPJ inválido")).optional() })
			.parse(await c.req.json().catch(() => ({})));
		if (corpo.customerDoc) {
			await c.get("tdb").run(
				"UPDATE sales SET customer_doc = ?3 WHERE tenant_id = ?1 AND id = ?2 AND status = 'GERENCIAL_CONCLUIDA'",
				saleId, corpo.customerDoc,
			);
		}
		const stub = c.env.TENANT.get(c.env.TENANT.idFromName(tenantId));
		const r = await stub.emitir(tenantId, saleId);
		return c.json(r, r.ok ? 200 : r.status === "REJEITADA" ? 422 : 202);
	})

	/** Últimas vendas do dia (tela F10). */
	.get("/", async (c) => {
		const desde = c.req.query("desde") ?? new Date(Date.now() - 864e5).toISOString();
		const rows = await c.get("tdb").all(
			`SELECT s.id, s.tipo, s.status, s.total_cent, s.desconto_cent, s.customer_doc, s.criado_em, s.pediu_nota, s.cancelado_em,
			        f.numero, f.serie, f.chave, f.status AS fiscal_status, f.motivo_rejeicao, f.autorizado_em, f.danfe_url,
			        u.nome AS operador, (SELECT nome FROM customers c WHERE c.tenant_id = s.tenant_id AND c.id = s.customer_id) AS cliente,
			        (SELECT COUNT(*) FROM sale_items i WHERE i.tenant_id = s.tenant_id AND i.sale_id = s.id) AS qtd_itens
			   FROM sales s
			   LEFT JOIN users u ON u.tenant_id = s.tenant_id AND u.id = s.user_id
			   LEFT JOIN fiscal_docs f ON f.tenant_id = s.tenant_id AND f.sale_id = s.id
			        AND f.criado_em = (SELECT MAX(criado_em) FROM fiscal_docs WHERE tenant_id = s.tenant_id AND sale_id = s.id)
			  WHERE s.tenant_id = ?1 AND s.criado_em >= ?2
			  ORDER BY s.criado_em DESC LIMIT 200`,
			desde,
		);
		return c.json({ sales: rows, prazoCancelamentoMin: PRAZO_CANCELAMENTO_MIN, agora: new Date().toISOString() });
	})

	.get("/:id", async (c) => {
		const tdb = c.get("tdb");
		const id = c.req.param("id");
		const sale = await tdb.first("SELECT * FROM sales WHERE tenant_id = ?1 AND id = ?2", id);
		if (!sale) throw new HTTPException(404, { message: "Venda não encontrada" });
		const [itens, pagamentos, docs] = await Promise.all([
			tdb.all("SELECT * FROM sale_items WHERE tenant_id = ?1 AND sale_id = ?2 ORDER BY seq", id),
			tdb.all("SELECT * FROM sale_payments WHERE tenant_id = ?1 AND sale_id = ?2 ORDER BY seq", id),
			tdb.all("SELECT numero, serie, chave, protocolo, status, motivo_rejeicao, qrcode_url, danfe_url, autorizado_em, url_consulta, ambiente FROM fiscal_docs WHERE tenant_id = ?1 AND sale_id = ?2 ORDER BY criado_em", id),
		]);
		return c.json({ sale, itens, pagamentos, docs });
	})
	/** Cancela NFC-e (dentro do prazo) ou venda gerencial. Só gerente. */
	.post("/:id/cancelar", requireGerente, async (c) => {
		const { tenantId, userId } = c.get("auth");
		const { justificativa } = z.object({ justificativa: z.string().trim().max(255).default("") }).parse(await c.req.json().catch(() => ({})));
		const r = await c.env.TENANT.get(c.env.TENANT.idFromName(tenantId)).cancelar(tenantId, c.req.param("id"), userId, justificativa);
		return c.json(r, r.ok ? 200 : r.status === "CANCELANDO" ? 202 : 422);
	});
