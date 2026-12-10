import { Hono } from "hono";
import { HTTPException } from "hono/http-exception";
import { z } from "zod";
import type { AppEnv } from "../types";
import { uuid } from "../lib/crypto";
import { hojeBrasilia } from "../lib/cobranca";
import type { TenantDb } from "../lib/tenant-db";
import { requireModulo } from "../lib/modulos";
import { aplicarPromocoes } from "../lib/promocoes";
import { carregarPromocoes } from "./promocoes";

/**
 * Orçamento / pré-venda (adicional Orçamentos). O vendedor monta com os preços do dia, manda ao cliente
 * (WhatsApp ou impresso) e o caixa finaliza digitando O + número. O preço do orçamento vale até a
 * validade; depois disso o caixa usa o preço atual. Não reserva estoque. Montado em /api/orcamentos.
 */
const VALIDADE_PADRAO_DIAS = 7;

const corpo = z.object({
	customerId: z.string().uuid().nullable().optional(),
	clienteNome: z.string().trim().max(120).nullable().optional(),
	clienteTelefone: z.string().trim().max(20).nullable().optional(),
	clienteDoc: z.string().trim().max(18).nullable().optional(),
	validade: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Validade inválida").optional(),
	observacao: z.string().trim().max(1000).nullable().optional(),
	descontoCent: z.number().int().min(0).default(0),
	itens: z.array(z.object({ productId: z.string(), qtdMilesimos: z.number().int().min(1).max(100_000_000) })).min(1, "Inclua pelo menos um produto").max(300),
});

const soDigitos = (s: string | null | undefined) => (s ?? "").replace(/\D/g, "") || null;
const somaDias = (dia: string, n: number) => new Date(Date.parse(`${dia}T12:00:00Z`) + n * 86400e3).toISOString().slice(0, 10);

interface Orc {
	id: string; numero: number; status: string; customer_id: string | null; cliente_nome: string | null; cliente_telefone: string | null; cliente_doc: string | null;
	validade: string; observacao: string | null; desconto_cent: number; total_cent: number; user_id: string; sale_id: string | null; vendido_em: string | null;
	cancelado_em: string | null; criado_em: string; atualizado_em: string; vendedor?: string | null;
}
interface Item { seq: number; product_id: string; descricao: string; unidade: string; qtd_milesimos: number; preco_cent: number; desconto_promo_cent: number; promocao_id: string | null }

const valorItem = (i: { preco_cent: number; qtd_milesimos: number }) => Math.round((i.preco_cent * i.qtd_milesimos) / 1000);

/** Preços do catálogo, desconto dentro do limite de quem faz o orçamento, cliente da loja. */
async function montar(tdb: TenantDb, d: z.infer<typeof corpo>, limitePct: number) {
	const ids = [...new Set(d.itens.map((i) => i.productId))];
	const prods = new Map(
		(await tdb.all<{ id: string; descricao: string; unidade: string; preco_cent: number }>(
			"SELECT id, descricao, unidade, preco_cent FROM products WHERE tenant_id = ?1 AND ativo = 1 AND id IN (SELECT value FROM json_each(?2))",
			JSON.stringify(ids),
		)).map((p) => [p.id, p]),
	);
	const falta = d.itens.find((i) => !prods.has(i.productId));
	if (falta) throw new HTTPException(422, { message: "Um dos produtos não existe mais ou foi desativado. Tire-o do orçamento." });
	const itens: Item[] = d.itens.map((i, n) => {
		const p = prods.get(i.productId)!;
		return { seq: n + 1, product_id: p.id, descricao: p.descricao, unidade: p.unidade, qtd_milesimos: i.qtdMilesimos, preco_cent: p.preco_cent, desconto_promo_cent: 0, promocao_id: null };
	});
	// Promoções de hoje entram no orçamento e valem até a validade dele (fora do limite de desconto de quem faz)
	const promos = (await carregarPromocoes(tdb)).filter((p) => p.ativo);
	if (promos.length)
		aplicarPromocoes(itens.map((i) => ({ productId: i.product_id, qtdMilesimos: i.qtd_milesimos, precoCent: i.preco_cent })), promos, new Date()).forEach((r, k) => {
			itens[k].desconto_promo_cent = r.descontoCent;
			itens[k].promocao_id = r.promocaoId;
		});
	const promo = itens.reduce((a, i) => a + i.desconto_promo_cent, 0);
	const bruto = itens.reduce((a, i) => a + valorItem(i), 0);
	if (d.descontoCent >= bruto - promo) throw new HTTPException(422, { message: "Desconto maior ou igual ao valor do orçamento" });
	if (bruto && (d.descontoCent / bruto) * 100 > limitePct + 1e-9)
		throw new HTTPException(422, { message: `Desconto de ${((d.descontoCent / bruto) * 100).toFixed(1)}% acima do seu limite (${limitePct}%)` });
	let cliente = { id: null as string | null, nome: d.clienteNome || null, telefone: soDigitos(d.clienteTelefone), doc: soDigitos(d.clienteDoc) };
	if (d.customerId) {
		const c = await tdb.first<{ id: string; nome: string; telefone: string | null; documento: string | null }>(
			"SELECT id, nome, telefone, documento FROM customers WHERE tenant_id = ?1 AND id = ?2", d.customerId,
		);
		if (!c) throw new HTTPException(422, { message: "Cliente não encontrado" });
		cliente = { id: c.id, nome: c.nome, telefone: cliente.telefone ?? c.telefone, doc: cliente.doc ?? c.documento };
	}
	if (cliente.doc && ![11, 14].includes(cliente.doc.length)) throw new HTTPException(422, { message: "CPF ou CNPJ do cliente incompleto" });
	return { itens, total: bruto - promo - d.descontoCent, cliente };
}

const inserirItens = (tdb: TenantDb, id: string, itens: Item[]) =>
	itens.map((i) =>
		tdb.prepare(
			"INSERT INTO orcamento_itens (tenant_id, orcamento_id, seq, product_id, descricao, unidade, qtd_milesimos, preco_cent, desconto_promo_cent, promocao_id) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10)",
			id, i.seq, i.product_id, i.descricao, i.unidade, i.qtd_milesimos, i.preco_cent, i.desconto_promo_cent, i.promocao_id,
		),
	);

const SELECT_ORC = `SELECT o.*, u.nome AS vendedor FROM orcamentos o LEFT JOIN users u ON u.tenant_id = o.tenant_id AND u.id = o.user_id`;

async function carregar(tdb: TenantDb, id: string) {
	const o = await tdb.first<Orc>(`${SELECT_ORC} WHERE o.tenant_id = ?1 AND o.id = ?2`, id);
	if (!o) throw new HTTPException(404, { message: "Orçamento não encontrado" });
	const itens = await tdb.all<Item>("SELECT seq, product_id, descricao, unidade, qtd_milesimos, preco_cent, desconto_promo_cent, promocao_id FROM orcamento_itens WHERE tenant_id = ?1 AND orcamento_id = ?2 ORDER BY seq", id);
	return { ...o, vencido: o.status === "ABERTO" && o.validade < hojeBrasilia(), itens };
}

export const orcamentosRoutes = new Hono<AppEnv>()
	.use("*", requireModulo("ORCAMENTOS"))
	/** Lista: abertos (com vencidos), vendidos, cancelados. Busca por número, cliente ou produto. */
	.get("/", async (c) => {
		const status = c.req.query("status") ?? "ABERTO";
		const q = (c.req.query("q") ?? "").trim();
		const num = /^\d{1,7}$/.test(q) ? Number(q) : null;
		const lista = await c.get("tdb").all<Orc & { itens_qtd: number }>(
			`${SELECT_ORC.replace("SELECT o.*", "SELECT o.*, (SELECT COUNT(*) FROM orcamento_itens i WHERE i.tenant_id = o.tenant_id AND i.orcamento_id = o.id) AS itens_qtd")}
			  WHERE o.tenant_id = ?1 AND (?2 = 'TODOS' OR o.status = ?2)
			    AND (?3 = '' OR o.numero = ?4 OR o.cliente_nome LIKE ?5 OR (LENGTH(?3) >= 4 AND o.cliente_telefone LIKE ?5)
			         OR EXISTS (SELECT 1 FROM orcamento_itens i WHERE i.tenant_id = o.tenant_id AND i.orcamento_id = o.id AND i.descricao LIKE ?5))
			  ORDER BY o.numero DESC LIMIT 200`,
			status, q, num ?? -1, `%${q}%`,
		);
		const hoje = hojeBrasilia();
		return c.json({ orcamentos: lista.map((o) => ({ ...o, vencido: o.status === "ABERTO" && o.validade < hoje })), validadePadrao: somaDias(hoje, VALIDADE_PADRAO_DIAS) });
	})

	.get("/:id{[0-9a-f-]{36}}", async (c) => c.json(await carregar(c.get("tdb"), c.req.param("id"))))

	.post("/", async (c) => {
		const d = corpo.parse(await c.req.json());
		const tdb = c.get("tdb");
		const a = c.get("auth");
		const { itens, total, cliente } = await montar(tdb, d, a.limiteDescontoPct);
		const hoje = hojeBrasilia();
		const validade = d.validade ?? somaDias(hoje, VALIDADE_PADRAO_DIAS);
		if (validade < hoje) throw new HTTPException(422, { message: "A validade não pode ser antes de hoje" });
		const id = uuid();
		await tdb.batch([
			tdb.prepare(
				`INSERT INTO orcamentos (tenant_id, id, numero, customer_id, cliente_nome, cliente_telefone, cliente_doc, validade, observacao, desconto_cent, total_cent, user_id)
				 VALUES (?1, ?2, (SELECT COALESCE(MAX(numero), 0) + 1 FROM orcamentos WHERE tenant_id = ?1), ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11)`,
				id, cliente.id, cliente.nome, cliente.telefone, cliente.doc, validade, d.observacao || null, d.descontoCent, total, a.userId,
			),
			...inserirItens(tdb, id, itens),
		]);
		return c.json(await carregar(tdb, id), 201);
	})

	/** Editar só enquanto aberto. Os preços voltam aos do catálogo de hoje. */
	.put("/:id{[0-9a-f-]{36}}", async (c) => {
		const d = corpo.parse(await c.req.json());
		const tdb = c.get("tdb");
		const id = c.req.param("id");
		const atual = await carregar(tdb, id);
		if (atual.status !== "ABERTO") throw new HTTPException(409, { message: `Orçamento ${atual.status === "VENDIDO" ? "já vendido" : "cancelado"}: não dá para alterar` });
		const { itens, total, cliente } = await montar(tdb, d, c.get("auth").limiteDescontoPct);
		const validade = d.validade ?? atual.validade;
		await tdb.batch([
			tdb.prepare(
				`UPDATE orcamentos SET customer_id = ?3, cliente_nome = ?4, cliente_telefone = ?5, cliente_doc = ?6, validade = ?7, observacao = ?8, desconto_cent = ?9,
				        total_cent = ?10, atualizado_em = strftime('%Y-%m-%dT%H:%M:%fZ','now')
				  WHERE tenant_id = ?1 AND id = ?2 AND status = 'ABERTO'`,
				id, cliente.id, cliente.nome, cliente.telefone, cliente.doc, validade, d.observacao || null, d.descontoCent, total,
			),
			tdb.prepare("DELETE FROM orcamento_itens WHERE tenant_id = ?1 AND orcamento_id = ?2", id),
			...inserirItens(tdb, id, itens),
		]);
		return c.json(await carregar(tdb, id));
	})

	.post("/:id{[0-9a-f-]{36}}/cancelar", async (c) => {
		const tdb = c.get("tdb");
		const id = c.req.param("id");
		const r = await tdb.run(
			"UPDATE orcamentos SET status = 'CANCELADO', cancelado_em = strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE tenant_id = ?1 AND id = ?2 AND status = 'ABERTO'",
			id,
		);
		if (!r.meta.changes) throw new HTTPException(409, { message: "Só dá para cancelar orçamento em aberto" });
		return c.json(await carregar(tdb, id));
	})

	/** Caixa: O + número. Dentro da validade vale o preço do orçamento; vencido, o preço de hoje (sem o desconto). */
	.post("/caixa", async (c) => {
		const { numero } = z.object({ numero: z.number().int().min(1) }).parse(await c.req.json());
		const tdb = c.get("tdb");
		const o = await tdb.first<{ id: string }>("SELECT id FROM orcamentos WHERE tenant_id = ?1 AND numero = ?2", numero);
		if (!o) throw new HTTPException(404, { message: `Orçamento ${numero} não encontrado` });
		const orc = await carregar(tdb, o.id);
		if (orc.status === "VENDIDO") throw new HTTPException(409, { message: `Orçamento ${numero} já foi vendido` });
		if (orc.status === "CANCELADO") throw new HTTPException(409, { message: `Orçamento ${numero} foi cancelado` });
		if (!orc.vencido) return c.json(orc);
		const precos = new Map(
			(await tdb.all<{ id: string; preco_cent: number }>(
				"SELECT id, preco_cent FROM products WHERE tenant_id = ?1 AND ativo = 1 AND id IN (SELECT value FROM json_each(?2))",
				JSON.stringify(orc.itens.map((i) => i.product_id)),
			)).map((p) => [p.id, p.preco_cent]),
		);
		// Vencido: preço de hoje; as promoções que valerem agora o caixa aplica sozinho
		const itens = orc.itens.filter((i) => precos.has(i.product_id)).map((i) => ({ ...i, preco_cent: precos.get(i.product_id)!, desconto_promo_cent: 0, promocao_id: null }));
		return c.json({ ...orc, itens, desconto_cent: 0, total_cent: itens.reduce((a, i) => a + valorItem(i), 0), removidos: orc.itens.length - itens.length });
	});
