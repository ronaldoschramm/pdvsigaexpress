import { modulosDaLoja } from "../lib/modulos";
import { abaterFiado, cancelarNoAsaas } from "./financeiro";
import { Hono } from "hono";
import { HTTPException } from "hono/http-exception";
import { z } from "zod";
import { uuid } from "../lib/crypto";
import { requireGerente } from "../middleware/auth";
import type { AppEnv } from "../types";
import type { TenantDb } from "../lib/tenant-db";

/**
 * Clientes e fiado. Qualquer usuário (operador também) lista, cadastra e recebe pagamento no caixa;
 * limite de crédito, edição, ajuste e desativação só o gerente.
 * O saldo muda por triggers na venda e no cancelamento (migrations/0015) e pelas rotas abaixo.
 */

const so = (s: string) => s.replace(/\D/g, "");
const cent = z.number().int().min(0).max(100_000_000);

const clienteSchema = z.object({
	nome: z.string().trim().min(2, "Informe o nome").max(80),
	documento: z
		.string()
		.transform(so)
		.pipe(z.string().regex(/^(\d{11}|\d{14})?$/, "CPF com 11 ou CNPJ com 14 dígitos"))
		.optional()
		.nullable(),
	telefone: z
		.string()
		.transform(so)
		.pipe(z.string().regex(/^(\d{10,11})?$/, "Telefone com DDD (10 ou 11 dígitos)"))
		.optional()
		.nullable(),
	endereco: z.string().trim().max(160).optional().nullable(),
	obs: z.string().trim().max(255).optional().nullable(),
	/** Limite de fiado em centavos; null = sem limite. Só o gerente define. */
	limiteCent: cent.optional().nullable(),
});

const COLS = "id, nome, documento, telefone, endereco, limite_cent, saldo_cent, obs, ativo, criado_em, updated_at";

/** Sessão de caixa aberta do usuário (o pagamento recebido entra nela). */
const sessaoAberta = (tdb: TenantDb, userId: string) =>
	tdb.first<{ id: string }>("SELECT id FROM cash_sessions WHERE tenant_id = ?1 AND user_id = ?2 AND fechado_em IS NULL", userId);

const duplicado = (e: unknown) => {
	if (/UNIQUE/i.test(String(e))) throw new HTTPException(409, { message: "Já existe um cliente com este CPF/CNPJ" });
	throw e;
};

export const clienteRoutes = new Hono<AppEnv>()
	/** Clientes ativos (o caixa guarda a lista para usar sem internet). ?todos=1 inclui inativos (gerente). */
	.get("/", async (c) => {
		const todos = c.req.query("todos") === "1" && c.get("auth").papel === "GERENTE";
		const clientes = await c.get("tdb").all(`SELECT ${COLS} FROM customers WHERE tenant_id = ?1 ${todos ? "" : "AND ativo = 1"} ORDER BY nome`);
		return c.json({ clientes });
	})

	.post("/", async (c) => {
		/** saldoInicialCent: dívida trazida do caderno no cadastro (só o gerente, como o ajuste). */
		const d = clienteSchema.extend({ saldoInicialCent: cent.optional().nullable() }).parse(await c.req.json());
		const { papel, userId } = c.get("auth");
		const id = uuid();
		const tdb = c.get("tdb");
		const saldoInicial = papel === "GERENTE" ? (d.saldoInicialCent ?? 0) : 0;
		await tdb
			.batch([
				tdb.prepare(
					"INSERT INTO customers (tenant_id, id, nome, documento, telefone, endereco, obs, limite_cent, saldo_cent) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)",
					id, d.nome, d.documento || null, d.telefone || null, d.endereco || null, d.obs || null, papel === "GERENTE" ? (d.limiteCent ?? null) : null, saldoInicial,
				),
				tdb.prepare("INSERT INTO audit_log (tenant_id, id, user_id, acao, alvo, dados_json) VALUES (?1, ?2, ?3, 'CLIENTE_CRIADO', ?4, ?5)", uuid(), userId, id, JSON.stringify(d)),
				...(saldoInicial > 0
					? [
							tdb.prepare(
								"INSERT INTO customer_moves (tenant_id, id, customer_id, tipo, valor_cent, user_id, obs) VALUES (?1, ?2, ?3, 'AJUSTE', ?4, ?5, 'Saldo inicial no cadastro')",
								uuid(), id, saldoInicial, userId,
							),
						]
					: []),
			])
			.catch(duplicado);
		return c.json({ cliente: await tdb.first(`SELECT ${COLS} FROM customers WHERE tenant_id = ?1 AND id = ?2`, id) }, 201);
	})

	.put("/:id", requireGerente, async (c) => {
		const d = clienteSchema.extend({ ativo: z.boolean().optional() }).parse(await c.req.json());
		const tdb = c.get("tdb");
		const id = c.req.param("id");
		if (d.ativo === false) {
			const s = await tdb.first<{ saldo_cent: number }>("SELECT saldo_cent FROM customers WHERE tenant_id = ?1 AND id = ?2", id);
			if (s && s.saldo_cent > 0) throw new HTTPException(422, { message: "Cliente ainda deve. Receba ou ajuste o saldo antes de desativar." });
		}
		const r = await tdb
			.batch([
				tdb.prepare(
					`UPDATE customers SET nome = ?3, documento = ?4, telefone = ?5, endereco = ?6, obs = ?7, limite_cent = ?8,
					        ativo = COALESCE(?9, ativo), updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')
					  WHERE tenant_id = ?1 AND id = ?2`,
					id, d.nome, d.documento || null, d.telefone || null, d.endereco || null, d.obs || null, d.limiteCent ?? null,
					d.ativo === undefined ? null : d.ativo ? 1 : 0,
				),
				tdb.prepare("INSERT INTO audit_log (tenant_id, id, user_id, acao, alvo, dados_json) VALUES (?1, ?2, ?3, 'CLIENTE_ALTERADO', ?4, ?5)", uuid(), c.get("auth").userId, id, JSON.stringify(d)),
			])
			.catch(duplicado);
		if (!r[0].meta.changes) throw new HTTPException(404, { message: "Cliente não encontrado" });
		return c.json({ ok: true });
	})

	/** Extrato: saldo e últimos movimentos (compras com o número da venda, pagamentos, estornos, ajustes). */
	.get("/:id/extrato", async (c) => {
		const tdb = c.get("tdb");
		const id = c.req.param("id");
		const cliente = await tdb.first(`SELECT ${COLS} FROM customers WHERE tenant_id = ?1 AND id = ?2`, id);
		if (!cliente) throw new HTTPException(404, { message: "Cliente não encontrado" });
		const movimentos = await tdb.all(
			`SELECT m.id, m.tipo, m.valor_cent, m.forma, m.sale_id, m.obs, m.criado_em, u.nome AS usuario,
			        (SELECT COUNT(*) FROM sale_items i WHERE i.tenant_id = m.tenant_id AND i.sale_id = m.sale_id) AS itens
			   FROM customer_moves m LEFT JOIN users u ON u.tenant_id = m.tenant_id AND u.id = m.user_id
			  WHERE m.tenant_id = ?1 AND m.customer_id = ?2 ORDER BY m.criado_em DESC LIMIT 200`,
			id,
		);
		return c.json({ cliente, movimentos });
	})

	/** Itens de uma compra no fiado (para mostrar ao cliente o que ele levou). */
	.get("/:id/compra/:saleId", async (c) => {
		const tdb = c.get("tdb");
		const venda = await tdb.first("SELECT id, total_cent, criado_em FROM sales WHERE tenant_id = ?1 AND id = ?2 AND customer_id = ?3", c.req.param("saleId"), c.req.param("id"));
		if (!venda) throw new HTTPException(404, { message: "Compra não encontrada" });
		const itens = await tdb.all(
			"SELECT descricao, qtd_milesimos, unidade, preco_cent, desconto_cent FROM sale_items WHERE tenant_id = ?1 AND sale_id = ?2 ORDER BY seq",
			c.req.param("saleId"),
		);
		return c.json({ venda, itens });
	})

	/** Recebe um pagamento do fiado. O valor entra no caixa aberto de quem recebeu (conta no fechamento). */
	.post("/:id/pagamento", async (c) => {
		const d = z
			.object({
				valorCent: cent.min(1, "Informe o valor"),
				forma: z.enum(["DINHEIRO", "PIX", "DEBITO", "CREDITO"]),
				obs: z.string().trim().max(120).optional(),
			})
			.parse(await c.req.json());
		const { userId } = c.get("auth");
		const tdb = c.get("tdb");
		const id = c.req.param("id");
		const sessao = await sessaoAberta(tdb, userId);
		if (!sessao) throw new HTTPException(409, { message: "Abra o caixa para receber pagamentos (o valor entra na conferência do caixa)." });
		const moveId = uuid();
		const r = await tdb.batch([
			tdb.prepare(
				"UPDATE customers SET saldo_cent = saldo_cent - ?3, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE tenant_id = ?1 AND id = ?2 AND saldo_cent >= ?3",
				id, d.valorCent,
			),
			tdb.prepare(
				`INSERT INTO customer_moves (tenant_id, id, customer_id, tipo, valor_cent, forma, session_id, user_id, obs)
				 SELECT ?1, ?2, ?3, 'PAGAMENTO', -?4, ?5, ?6, ?7, ?8 FROM customers WHERE tenant_id = ?1 AND id = ?3 AND changes() > 0`,
				moveId, id, d.valorCent, d.forma, sessao.id, userId, d.obs || null,
			),
		]);
		if (!r[0].meta.changes) {
			const cli = await tdb.first<{ saldo_cent: number }>("SELECT saldo_cent FROM customers WHERE tenant_id = ?1 AND id = ?2", id);
			if (!cli) throw new HTTPException(404, { message: "Cliente não encontrado" });
			throw new HTTPException(422, { message: `Valor maior que a dívida do cliente (${(cli.saldo_cent / 100).toFixed(2).replace(".", ",")})` });
		}
		// Financeiro: o que foi pago no caixa sai das contas a receber de fiado deste cliente
		if ((await modulosDaLoja(c.env.DB, tdb.tenantId)).includes("FINANCEIRO")) {
			const semEfeito = await abaterFiado(tdb, id, d.valorCent);
			if (semEfeito.length) c.executionCtx.waitUntil(cancelarNoAsaas(c.env, tdb.tenantId, semEfeito));
		}
		const cliente = await tdb.first(`SELECT ${COLS} FROM customers WHERE tenant_id = ?1 AND id = ?2`, id);
		return c.json({ ok: true, id: moveId, cliente }, 201);
	})

	/**
	 * Lançar no fiado sem produto ("pendura" no caderno): valor e descrição. Operador também lança,
	 * dentro do limite do cliente; o gerente pode passar do limite. Não mexe no caixa nem no estoque.
	 */
	.post("/:id/lancamento", async (c) => {
		const d = z
			.object({ valorCent: cent.min(1, "Informe o valor"), descricao: z.string().trim().min(3, "Diga o que foi levado (ex.: compras do mês)").max(120) })
			.parse(await c.req.json());
		const tdb = c.get("tdb");
		const id = c.req.param("id");
		const { userId, papel } = c.get("auth");
		const gerente = papel === "GERENTE" ? 1 : 0;
		const sessao = await sessaoAberta(tdb, userId);
		const moveId = uuid();
		const r = await tdb.batch([
			tdb.prepare(
				`UPDATE customers SET saldo_cent = saldo_cent + ?3, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')
				  WHERE tenant_id = ?1 AND id = ?2 AND ativo = 1 AND (?4 = 1 OR limite_cent IS NULL OR saldo_cent + ?3 <= limite_cent)`,
				id, d.valorCent, gerente,
			),
			tdb.prepare(
				`INSERT INTO customer_moves (tenant_id, id, customer_id, tipo, valor_cent, session_id, user_id, obs)
				 SELECT ?1, ?2, ?3, 'COMPRA', ?4, ?5, ?6, ?7 FROM customers WHERE tenant_id = ?1 AND id = ?3 AND changes() > 0`,
				moveId, id, d.valorCent, sessao?.id ?? null, userId, d.descricao,
			),
		]);
		if (!r[0].meta.changes) {
			const cli = await tdb.first<{ saldo_cent: number; limite_cent: number | null; ativo: number }>(
				"SELECT saldo_cent, limite_cent, ativo FROM customers WHERE tenant_id = ?1 AND id = ?2", id,
			);
			if (!cli || !cli.ativo) throw new HTTPException(404, { message: "Cliente não encontrado" });
			const reais = (v: number) => (v / 100).toFixed(2).replace(".", ",");
			throw new HTTPException(422, {
				message: `Passa do limite de fiado do cliente: disponível R$ ${reais(Math.max((cli.limite_cent ?? 0) - cli.saldo_cent, 0))} (deve R$ ${reais(cli.saldo_cent)} de R$ ${reais(cli.limite_cent ?? 0)}). Só o gerente pode passar do limite.`,
			});
		}
		await tdb.run("INSERT INTO audit_log (tenant_id, id, user_id, acao, alvo, dados_json) VALUES (?1, ?2, ?3, 'FIADO_LANCAMENTO', ?4, ?5)", uuid(), userId, id, JSON.stringify(d));
		const cliente = await tdb.first(`SELECT ${COLS} FROM customers WHERE tenant_id = ?1 AND id = ?2`, id);
		return c.json({ ok: true, id: moveId, cliente }, 201);
	})

	/** Ajuste do gerente: saldo trazido do caderno (positivo) ou desconto/perdão de dívida (negativo). Não mexe no caixa. */
	.post("/:id/ajuste", requireGerente, async (c) => {
		const d = z
			.object({ valorCent: z.number().int().min(-100_000_000).max(100_000_000).refine((v) => v !== 0, "Informe o valor"), obs: z.string().trim().min(3, "Informe o motivo").max(120) })
			.parse(await c.req.json());
		const tdb = c.get("tdb");
		const id = c.req.param("id");
		const { userId } = c.get("auth");
		const r = await tdb.batch([
			tdb.prepare(
				"UPDATE customers SET saldo_cent = saldo_cent + ?3, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE tenant_id = ?1 AND id = ?2 AND saldo_cent + ?3 >= 0",
				id, d.valorCent,
			),
			tdb.prepare(
				"INSERT INTO customer_moves (tenant_id, id, customer_id, tipo, valor_cent, user_id, obs) SELECT ?1, ?2, ?3, 'AJUSTE', ?4, ?5, ?6 FROM customers WHERE tenant_id = ?1 AND id = ?3 AND changes() > 0",
				uuid(), id, d.valorCent, userId, d.obs,
			),
			tdb.prepare("INSERT INTO audit_log (tenant_id, id, user_id, acao, alvo, dados_json) VALUES (?1, ?2, ?3, 'FIADO_AJUSTE', ?4, ?5)", uuid(), userId, id, JSON.stringify(d)),
		]);
		if (!r[0].meta.changes) throw new HTTPException(422, { message: "O ajuste deixaria o saldo negativo (ou o cliente não existe)" });
		return c.json({ ok: true });
	});
