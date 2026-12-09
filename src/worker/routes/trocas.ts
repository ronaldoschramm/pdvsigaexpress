import { Hono } from "hono";
import { HTTPException } from "hono/http-exception";
import { z } from "zod";
import type { AppEnv } from "../types";
import { uuid } from "../lib/crypto";
import type { TenantDb } from "../lib/tenant-db";
import { ratearDesconto } from "../durable/tenant-do";
import { modulosDaLoja } from "../lib/modulos";
import { abaterFiado, cancelarNoAsaas } from "./financeiro";

/**
 * Troca e devolução (plano básico). O cliente traz itens de uma venda: o estoque volta (trigger
 * em devolucao_itens) e o valor vira
 * - VALE: vale-troca com código de 8 dígitos, usado como forma de pagamento no caixa (qualquer operador);
 * - DINHEIRO: sai da gaveta do caixa aberto de quem registrou (só gerente);
 * - ESTORNO: devolvido no cartão ou Pix fora do sistema (só gerente);
 * - FIADO: abate a dívida do cliente da venda.
 * Precisa de internet. Não emite NF-e de devolução (Fase 1).
 */

const ATIVA = "status NOT IN ('CANCELADA', 'CANCELANDO')";

interface ItemVenda { seq: number; product_id: string | null; descricao: string; unidade: string; qtd_milesimos: number; preco_cent: number; desconto_cent: number }

/** Itens da venda com o valor líquido (desconto do item e do total rateado), quanto já foi devolvido e quanto ainda pode. */
export async function itensDevolviveis(tdb: TenantDb, saleId: string) {
	const venda = await tdb.first<{ id: string; status: string; desconto_cent: number; total_cent: number; customer_id: string | null; criado_em: string; tipo: string }>(
		"SELECT id, status, desconto_cent, total_cent, customer_id, criado_em, tipo FROM sales WHERE tenant_id = ?1 AND id = ?2",
		saleId,
	);
	if (!venda) throw new HTTPException(404, { message: "Venda não encontrada" });
	const [itens, devolvidos] = await Promise.all([
		tdb.all<ItemVenda>("SELECT seq, product_id, descricao, unidade, qtd_milesimos, preco_cent, desconto_cent FROM sale_items WHERE tenant_id = ?1 AND sale_id = ?2 ORDER BY seq", saleId),
		tdb.all<{ seq: number; qtd: number; valor: number }>(
			"SELECT seq, SUM(qtd_milesimos) AS qtd, SUM(valor_cent) AS valor FROM devolucao_itens WHERE tenant_id = ?1 AND sale_id = ?2 GROUP BY seq",
			saleId,
		),
	]);
	const brutos = itens.map((i) => Math.round((i.preco_cent * i.qtd_milesimos) / 1000) - i.desconto_cent);
	const rateio = ratearDesconto(brutos, venda.desconto_cent);
	const dev = new Map(devolvidos.map((d) => [d.seq, d]));
	return {
		venda,
		itens: itens.map((i, k) => {
			const liquido = brutos[k] - rateio[k];
			const d = dev.get(i.seq);
			return {
				...i,
				liquido_cent: liquido,
				devolvido_milesimos: d?.qtd ?? 0,
				devolvido_cent: d?.valor ?? 0,
				resta_milesimos: i.qtd_milesimos - (d?.qtd ?? 0),
			};
		}),
	};
}

/** Código do vale: 8 dígitos (fácil de digitar no caixa). */
function novoCodigo() {
	const n = crypto.getRandomValues(new Uint32Array(1))[0] % 100_000_000;
	return String(n).padStart(8, "0");
}

const devolucaoSchema = z.object({
	saleId: z.string().uuid(),
	itens: z.array(z.object({ seq: z.number().int().positive(), qtdMilesimos: z.number().int().positive() })).min(1, "Escolha os itens devolvidos"),
	destino: z.enum(["VALE", "DINHEIRO", "ESTORNO", "FIADO"]),
	motivo: z.string().trim().max(160).optional(),
});

export const trocasRoutes = new Hono<AppEnv>()
	/**
	 * Procura a venda para trocar (últimos 180 dias): número da NFC-e, CPF/CNPJ,
	 * nome do produto ou do cliente. Sem texto: as últimas vendas.
	 */
	.get("/vendas", async (c) => {
		const q = (c.req.query("q") ?? "").trim();
		const desde = new Date(Date.now() - 180 * 864e5).toISOString();
		const digitos = q.replace(/\D/g, "");
		let filtro = "";
		let valor: unknown = null;
		if (q && digitos === q.replace(/[\s.\-/]/g, "") && (digitos.length === 11 || digitos.length === 14)) {
			filtro = "AND (s.customer_doc = ?3 OR s.customer_id IN (SELECT id FROM customers WHERE tenant_id = ?1 AND documento = ?3))";
			valor = digitos;
		} else if (q && /^\d{1,9}$/.test(q)) {
			filtro = "AND EXISTS (SELECT 1 FROM fiscal_docs f WHERE f.tenant_id = s.tenant_id AND f.sale_id = s.id AND f.numero = ?3)";
			valor = Number(q);
		} else if (q) {
			filtro = `AND (EXISTS (SELECT 1 FROM sale_items i WHERE i.tenant_id = s.tenant_id AND i.sale_id = s.id AND i.descricao LIKE ?3)
			           OR s.customer_id IN (SELECT id FROM customers WHERE tenant_id = ?1 AND nome LIKE ?3))`;
			valor = `%${q.replace(/[%_]/g, "")}%`;
		}
		const vendas = await c.get("tdb").all(
			`SELECT s.id, s.tipo, s.status, s.total_cent, s.criado_em, s.customer_doc,
			        (SELECT nome FROM customers k WHERE k.tenant_id = s.tenant_id AND k.id = s.customer_id) AS cliente,
			        (SELECT MAX(numero) FROM fiscal_docs f WHERE f.tenant_id = s.tenant_id AND f.sale_id = s.id AND f.status IN ('AUTORIZADA','CONTINGENCIA')) AS numero,
			        (SELECT group_concat(descricao, ', ') FROM (SELECT descricao FROM sale_items i WHERE i.tenant_id = s.tenant_id AND i.sale_id = s.id ORDER BY seq LIMIT 3)) AS resumo,
			        (SELECT COUNT(*) FROM devolucoes d WHERE d.tenant_id = s.tenant_id AND d.sale_id = s.id) AS trocas
			   FROM sales s
			  WHERE s.tenant_id = ?1 AND s.criado_em >= ?2 AND s.${ATIVA} ${filtro}
			  ORDER BY s.criado_em DESC LIMIT 30`,
			desde, ...(valor === null ? [] : [valor]),
		);
		return c.json({ vendas });
	})

	/** Itens da venda com o que ainda pode ser devolvido. */
	.get("/vendas/:id", async (c) => {
		const tdb = c.get("tdb");
		const r = await itensDevolviveis(tdb, c.req.param("id"));
		const [pagamentos, cliente, trocas] = await Promise.all([
			tdb.all<{ forma: string; valor_cent: number; troco_cent: number }>("SELECT forma, valor_cent, troco_cent FROM sale_payments WHERE tenant_id = ?1 AND sale_id = ?2 ORDER BY seq", r.venda.id),
			r.venda.customer_id ? tdb.first<{ id: string; nome: string; saldo_cent: number }>("SELECT id, nome, saldo_cent FROM customers WHERE tenant_id = ?1 AND id = ?2", r.venda.customer_id) : null,
			tdb.all(
				`SELECT d.id, d.destino, d.total_cent, d.motivo, d.criado_em, u.nome AS operador, v.codigo AS vale_codigo
				   FROM devolucoes d LEFT JOIN users u ON u.tenant_id = d.tenant_id AND u.id = d.user_id
				   LEFT JOIN vales v ON v.tenant_id = d.tenant_id AND v.id = d.vale_id
				  WHERE d.tenant_id = ?1 AND d.sale_id = ?2 ORDER BY d.criado_em`,
				r.venda.id,
			),
		]);
		return c.json({ ...r, pagamentos, cliente, trocas });
	})

	/** Registra a troca/devolução. */
	.post("/", async (c) => {
		const b = devolucaoSchema.parse(await c.req.json());
		const tdb = c.get("tdb");
		const { userId, papel, nome } = c.get("auth");
		const gerente = papel === "GERENTE";
		if ((b.destino === "DINHEIRO" || b.destino === "ESTORNO") && !gerente)
			throw new HTTPException(403, { message: "Devolver dinheiro ou estornar só o gerente. O operador pode dar vale-troca." });

		const { venda, itens } = await itensDevolviveis(tdb, b.saleId);
		if (venda.status === "CANCELADA" || venda.status === "CANCELANDO") throw new HTTPException(409, { message: "Venda cancelada não tem troca" });
		const porSeq = new Map(itens.map((i) => [i.seq, i]));
		const vistos = new Set<number>();
		const linhas = b.itens.map((x) => {
			const i = porSeq.get(x.seq);
			if (!i) throw new HTTPException(400, { message: "Item não pertence à venda" });
			if (vistos.has(x.seq)) throw new HTTPException(400, { message: "Item repetido" });
			vistos.add(x.seq);
			if (x.qtdMilesimos > i.resta_milesimos)
				throw new HTTPException(409, { message: `${i.descricao}: só resta ${i.resta_milesimos / 1000} para devolver` });
			// devolvendo tudo o que resta: leva o valor que sobrou (sem perder centavos no arredondamento)
			const valor = x.qtdMilesimos === i.resta_milesimos
				? i.liquido_cent - i.devolvido_cent
				: Math.round((i.liquido_cent * x.qtdMilesimos) / i.qtd_milesimos);
			return { i, qtd: x.qtdMilesimos, valor: Math.max(valor, 0) };
		});
		const total = linhas.reduce((a, l) => a + l.valor, 0);
		if (total <= 0) throw new HTTPException(422, { message: "Nada a devolver" });

		const sessao = await tdb.first<{ id: string }>("SELECT id FROM cash_sessions WHERE tenant_id = ?1 AND user_id = ?2 AND fechado_em IS NULL", userId);
		if (b.destino === "DINHEIRO") {
			if (!sessao) throw new HTTPException(409, { message: "Abra o caixa para devolver dinheiro (sai da gaveta e entra na conferência)." });
		}
		let customerId: string | null = null;
		if (b.destino === "FIADO") {
			if (!venda.customer_id) throw new HTTPException(409, { message: "A venda não tem cliente: escolha vale-troca, dinheiro ou estorno." });
			const cli = await tdb.first<{ saldo_cent: number }>("SELECT saldo_cent FROM customers WHERE tenant_id = ?1 AND id = ?2", venda.customer_id);
			if (!cli || cli.saldo_cent < total)
				throw new HTTPException(409, { message: `O cliente deve ${((cli?.saldo_cent ?? 0) / 100).toFixed(2).replace(".", ",")}, menos que a devolução. Use vale-troca para o restante.` });
			customerId = venda.customer_id;
		}

		const id = uuid();
		const stmts: D1PreparedStatement[] = [];
		let vale: { id: string; codigo: string } | null = null;
		if (b.destino === "VALE") {
			// código único na loja (tenta alguns; colisão é rara)
			for (let k = 0; k < 5 && !vale; k++) {
				const codigo = novoCodigo();
				if (!(await tdb.first("SELECT 1 FROM vales WHERE tenant_id = ?1 AND codigo = ?2", codigo))) vale = { id: uuid(), codigo };
			}
			if (!vale) throw new HTTPException(500, { message: "Não foi possível gerar o código do vale. Tente de novo." });
			stmts.push(
				tdb.prepare(
					"INSERT INTO vales (tenant_id, id, codigo, valor_cent, saldo_cent, customer_id, devolucao_id, user_id) VALUES (?1, ?2, ?3, ?4, ?4, ?5, ?6, ?7)",
					vale.id, vale.codigo, total, venda.customer_id, id, userId,
				),
			);
		}
		stmts.push(
			tdb.prepare(
				`INSERT INTO devolucoes (tenant_id, id, sale_id, user_id, session_id, destino, total_cent, vale_id, customer_id, motivo)
				 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10)`,
				id, venda.id, userId, sessao?.id ?? null, b.destino, total, vale?.id ?? null, customerId, b.motivo || null,
			),
			...linhas.map((l) =>
				tdb.prepare(
					`INSERT INTO devolucao_itens (tenant_id, devolucao_id, sale_id, seq, product_id, descricao, unidade, qtd_milesimos, valor_cent)
					 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)`,
					id, venda.id, l.i.seq, l.i.product_id, l.i.descricao, l.i.unidade, l.qtd, l.valor,
				),
			),
			tdb.prepare(
				"INSERT INTO audit_log (tenant_id, id, user_id, acao, alvo, dados_json) VALUES (?1, ?2, ?3, 'DEVOLUCAO', ?4, ?5)",
				uuid(), userId, venda.id, JSON.stringify({ devolucao: id, destino: b.destino, total, itens: b.itens, vale: vale?.codigo }),
			),
		);
		if (customerId) {
			stmts.push(
				tdb.prepare(
					"UPDATE customers SET saldo_cent = saldo_cent - ?3, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE tenant_id = ?1 AND id = ?2",
					customerId, total,
				),
				tdb.prepare(
					"INSERT INTO customer_moves (tenant_id, id, customer_id, tipo, valor_cent, sale_id, user_id, obs) VALUES (?1, ?2, ?3, 'ESTORNO', -?4, ?5, ?6, 'Devolução de mercadoria')",
					uuid(), customerId, total, venda.id, userId,
				),
			);
		}
		await tdb.batch(stmts);
		if (customerId && (await modulosDaLoja(c.env.DB, tdb.tenantId)).includes("FINANCEIRO")) {
			const semEfeito = await abaterFiado(tdb, customerId, total);
			if (semEfeito.length) c.executionCtx.waitUntil(cancelarNoAsaas(c.env, tdb.tenantId, semEfeito));
		}
		return c.json(
			{
				ok: true, id, destino: b.destino, totalCent: total, operador: nome, criadoEm: new Date().toISOString(),
				vale: vale ? { codigo: vale.codigo, valorCent: total } : null,
				itens: linhas.map((l) => ({ descricao: l.i.descricao, unidade: l.i.unidade, qtdMilesimos: l.qtd, valorCent: l.valor })),
			},
			201,
		);
	})

	/** Confere um vale no caixa (antes de usar como pagamento). */
	.get("/vale/:codigo", async (c) => {
		const codigo = c.req.param("codigo").replace(/\D/g, "");
		const v = await c.get("tdb").first<{ id: string; codigo: string; valor_cent: number; saldo_cent: number; cancelado_em: string | null; criado_em: string; cliente: string | null }>(
			`SELECT v.id, v.codigo, v.valor_cent, v.saldo_cent, v.cancelado_em, v.criado_em,
			        (SELECT nome FROM customers k WHERE k.tenant_id = v.tenant_id AND k.id = v.customer_id) AS cliente
			   FROM vales v WHERE v.tenant_id = ?1 AND v.codigo = ?2`,
			codigo,
		);
		if (!v) throw new HTTPException(404, { message: "Vale-troca não encontrado. Confira os 8 números." });
		if (v.cancelado_em) throw new HTTPException(409, { message: "Este vale-troca foi cancelado" });
		if (v.saldo_cent <= 0) throw new HTTPException(409, { message: "Este vale-troca já foi usado" });
		return c.json({ vale: v });
	})

	/** Vales com saldo e trocas recentes (tela de consulta). */
	.get("/", async (c) => {
		const tdb = c.get("tdb");
		const desde = c.req.query("desde") ?? new Date(Date.now() - 30 * 864e5).toISOString();
		const [trocas, vales] = await Promise.all([
			tdb.all(
				`SELECT d.id, d.sale_id, d.destino, d.total_cent, d.motivo, d.criado_em, u.nome AS operador, v.codigo AS vale_codigo,
				        (SELECT group_concat(descricao, ', ') FROM devolucao_itens i WHERE i.tenant_id = d.tenant_id AND i.devolucao_id = d.id) AS itens
				   FROM devolucoes d LEFT JOIN users u ON u.tenant_id = d.tenant_id AND u.id = d.user_id
				   LEFT JOIN vales v ON v.tenant_id = d.tenant_id AND v.id = d.vale_id
				  WHERE d.tenant_id = ?1 AND d.criado_em >= ?2 ORDER BY d.criado_em DESC LIMIT 200`,
				desde,
			),
			tdb.all(
				`SELECT v.codigo, v.valor_cent, v.saldo_cent, v.criado_em, (SELECT nome FROM customers k WHERE k.tenant_id = v.tenant_id AND k.id = v.customer_id) AS cliente
				   FROM vales v WHERE v.tenant_id = ?1 AND v.saldo_cent > 0 AND v.cancelado_em IS NULL ORDER BY v.criado_em DESC LIMIT 200`,
			),
		]);
		return c.json({ trocas, vales });
	});
