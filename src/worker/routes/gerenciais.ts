import { Hono } from "hono";
import { HTTPException } from "hono/http-exception";
import { z } from "zod";
import { quantidadeSugerida } from "../lib/compras";
import { UNIDADES_INTEIRAS, diasDesde, dividaAberta, margemBp, type MovFiado } from "../lib/gerenciais";
import { temRelatoriosGerenciais } from "../lib/planos";
import { requireGerente } from "../middleware/auth";
import type { AppEnv } from "../types";
import { limites, periodoSchema } from "./relatorios";

/**
 * Relatórios gerenciais (Relatórios › Gerenciais): estoque valorizado, devedores do fiado, produtos para repor e lucro bruto.
 * Sem cobrança à parte: liberados pelo plano (Administração › Planos › Relatórios gerenciais).
 */
const ATIVA = "s.status NOT IN ('CANCELADA','CANCELANDO')";
const SEM_CATEGORIA = "Sem categoria";
/** Filtro opcional de categoria (?2 = '' quer dizer todas). */
const filtroCategoria = (n: number) => `(?${n} = '' OR COALESCE(NULLIF(TRIM(p.categoria), ''), '${SEM_CATEGORIA}') = ?${n})`;
const categoriaDe = (q: string | undefined) => (q ?? "").trim().slice(0, 60);

export const gerenciaisRoutes = new Hono<AppEnv>()
	.use("*", requireGerente)
	.use("*", async (c, next) => {
		const t = await c.get("tdb").tenant<{ plano: string | null }>("plano");
		if (!temRelatoriosGerenciais(t?.plano)) throw new HTTPException(403, { message: "Os relatórios gerenciais não fazem parte do plano da loja" });
		await next();
	})

	/** Categorias dos produtos ativos, para o filtro. */
	.get("/categorias", async (c) => {
		const r = await c.get("tdb").all<{ categoria: string }>(
			`SELECT DISTINCT COALESCE(NULLIF(TRIM(categoria), ''), '${SEM_CATEGORIA}') AS categoria FROM products
			  WHERE tenant_id = ?1 AND ativo = 1 AND servico = 0 ORDER BY categoria`,
		);
		return c.json({ categorias: r.map((x) => x.categoria) });
	})

	/** Posição de estoque valorizada: produtos com controle de estoque, a custo médio e a preço de venda. */
	.get("/estoque", async (c) => {
		const categoria = categoriaDe(c.req.query("categoria"));
		const linhas = await c.get("tdb").all<{
			id: string; codigo: string | null; descricao: string; categoria: string; unidade: string; estoque: number; minimo: number | null; custo_cent: number | null; preco_cent: number;
		}>(
			`SELECT p.id, p.codigo, p.descricao, COALESCE(NULLIF(TRIM(p.categoria), ''), '${SEM_CATEGORIA}') AS categoria, p.unidade,
			        p.estoque_milesimos AS estoque, p.estoque_minimo_milesimos AS minimo, p.custo_cent, p.preco_cent
			   FROM products p
			  WHERE p.tenant_id = ?1 AND p.ativo = 1 AND p.servico = 0 AND p.estoque_milesimos IS NOT NULL AND ${filtroCategoria(2)}
			  ORDER BY categoria, COALESCE(p.grade_nome, p.descricao), p.grade_ordem`,
			categoria,
		);
		const itens = linhas.map((l) => {
			const q = Math.max(l.estoque, 0);
			return { ...l, valorCusto: l.custo_cent == null ? null : Math.round((q * l.custo_cent) / 1000), valorVenda: Math.round((q * l.preco_cent) / 1000) };
		});
		return c.json({
			itens,
			totais: {
				produtos: itens.length,
				valorCusto: itens.reduce((s, i) => s + (i.valorCusto ?? 0), 0),
				valorVenda: itens.reduce((s, i) => s + i.valorVenda, 0),
				semCusto: itens.filter((i) => i.custo_cent == null && i.estoque > 0).length,
				negativos: itens.filter((i) => i.estoque < 0).length,
			},
		});
	})

	/** Relação de devedores do fiado, com a compra mais antiga ainda em aberto. */
	.get("/devedores", async (c) => {
		const tdb = c.get("tdb");
		const [clientes, movs] = await Promise.all([
			tdb.all<{ id: string; nome: string; telefone: string | null; documento: string | null; saldo_cent: number; limite_cent: number | null; ativo: number }>(
				"SELECT id, nome, telefone, documento, saldo_cent, limite_cent, ativo FROM customers WHERE tenant_id = ?1 AND saldo_cent > 0 ORDER BY saldo_cent DESC",
			),
			tdb.all<MovFiado & { customer_id: string }>(
				`SELECT m.customer_id, m.tipo, m.valor_cent, m.criado_em FROM customer_moves m
				   JOIN customers cl ON cl.tenant_id = m.tenant_id AND cl.id = m.customer_id
				  WHERE m.tenant_id = ?1 AND cl.saldo_cent > 0 ORDER BY m.customer_id, m.criado_em`,
			),
		]);
		const porCliente = new Map<string, MovFiado[]>();
		for (const m of movs) (porCliente.get(m.customer_id) ?? porCliente.set(m.customer_id, []).get(m.customer_id)!).push(m);
		const agora = new Date();
		const itens = clientes.map((cl) => {
			const d = dividaAberta(porCliente.get(cl.id) ?? []);
			return {
				...cl,
				desde: d.desde, dias: diasDesde(d.desde, agora), ultimaCompra: d.ultimaCompra, ultimoPagamento: d.ultimoPagamento,
				acimaLimite: cl.limite_cent != null && cl.saldo_cent >= cl.limite_cent,
			};
		});
		return c.json({
			itens,
			totais: {
				clientes: itens.length,
				total: itens.reduce((s, i) => s + i.saldo_cent, 0),
				mais30: itens.filter((i) => (i.dias ?? 0) > 30).reduce((s, i) => s + i.saldo_cent, 0),
				acimaLimite: itens.filter((i) => i.acimaLimite).length,
			},
		});
	})

	/** Produtos para repor: abaixo do mínimo ou que acabam antes da cobertura desejada, com a sugestão de compra. */
	.get("/repor", async (c) => {
		const q = z
			.object({ base: z.coerce.number().int().min(7).max(365).default(30), cobertura: z.coerce.number().int().min(1).max(180).default(15) })
			.parse(c.req.query());
		const categoria = categoriaDe(c.req.query("categoria"));
		const desde = new Date(Date.now() - q.base * 864e5).toISOString();
		const linhas = await c.get("tdb").all<{
			id: string; codigo: string | null; descricao: string; categoria: string; unidade: string; estoque: number; minimo: number | null; custo_cent: number | null;
			vendido: number | null; pendente: number | null;
		}>(
			`SELECT p.id, p.codigo, p.descricao, COALESCE(NULLIF(TRIM(p.categoria), ''), '${SEM_CATEGORIA}') AS categoria, p.unidade,
			        p.estoque_milesimos AS estoque, p.estoque_minimo_milesimos AS minimo, p.custo_cent,
			        (SELECT -SUM(m.qtd_milesimos) FROM stock_moves m WHERE m.tenant_id = p.tenant_id AND m.product_id = p.id AND m.tipo IN ('VENDA','CANCELAMENTO') AND m.criado_em >= ?2) AS vendido,
			        (SELECT SUM(MAX(i.qtd_milesimos - i.recebido_milesimos, 0)) FROM compras_pedido_itens i JOIN compras_pedidos pe ON pe.tenant_id = i.tenant_id AND pe.id = i.pedido_id
			          WHERE i.tenant_id = p.tenant_id AND i.product_id = p.id AND pe.status IN ('RASCUNHO','ENVIADO','PARCIAL')) AS pendente
			   FROM products p
			  WHERE p.tenant_id = ?1 AND p.ativo = 1 AND p.servico = 0 AND p.estoque_milesimos IS NOT NULL AND ${filtroCategoria(3)}`,
			desde, categoria,
		);
		const itens = linhas
			.map((p) => {
				const s = quantidadeSugerida({
					vendidoMilesimos: p.vendido ?? 0, diasBase: q.base, cobertura: q.cobertura, minimoMilesimos: p.minimo, estoqueMilesimos: p.estoque,
					pendenteMilesimos: p.pendente ?? 0, inteiro: UNIDADES_INTEIRAS.has(p.unidade),
				});
				const abaixo = p.minimo != null && p.estoque <= p.minimo;
				return {
					id: p.id, codigo: p.codigo, descricao: p.descricao, categoria: p.categoria, unidade: p.unidade, estoque: p.estoque, minimo: p.minimo,
					vendido: Math.max(p.vendido ?? 0, 0), porDia: Math.round(s.porDia), diasRestantes: s.diasRestantes == null ? null : Math.floor(s.diasRestantes),
					pendente: p.pendente ?? 0, sugerido: s.qtd, abaixoMinimo: abaixo, custoSugerido: p.custo_cent == null ? null : Math.round((s.qtd * p.custo_cent) / 1000),
				};
			})
			.filter((i) => i.sugerido > 0 || i.abaixoMinimo)
			.sort((a, b) => (a.diasRestantes ?? 1e9) - (b.diasRestantes ?? 1e9) || a.descricao.localeCompare(b.descricao));
		return c.json({
			base: q.base, cobertura: q.cobertura, itens,
			totais: { produtos: itens.length, abaixoMinimo: itens.filter((i) => i.abaixoMinimo).length, custoSugerido: itens.reduce((s, i) => s + (i.custoSugerido ?? 0), 0) },
		});
	})

	/**
	 * Lucro bruto do período por produto ou por categoria. A receita de cada item é a parte dele no total pago da venda
	 * (o desconto no total é repartido entre os itens). Custo: o gravado na venda; sem ele (vendas antigas), o custo atual.
	 */
	.get("/lucro", async (c) => {
		const { de, ate } = periodoSchema.parse(c.req.query());
		const agrupar = c.req.query("agrupar") === "categoria" ? "categoria" : "produto";
		const categoria = categoriaDe(c.req.query("categoria"));
		const [ini, fim] = limites(de, ate);
		const chave = agrupar === "categoria" ? "categoria" : "COALESCE(grade_id, product_id, descricao)";
		const linhas = await c.get("tdb").all<{
			descricao: string; categoria: string; unidade: string; qtd: number; receita: number; custo: number; itens: number; semCusto: number; custoAtual: number;
		}>(
			`WITH it AS (
			   SELECT i.product_id, COALESCE(p.grade_nome, i.descricao) AS descricao, i.unidade, i.qtd_milesimos, p.grade_id,
			          COALESCE(NULLIF(TRIM(p.categoria), ''), '${SEM_CATEGORIA}') AS categoria,
			          ROUND(i.preco_cent * i.qtd_milesimos / 1000.0) - i.desconto_cent AS liquido,
			          SUM(ROUND(i.preco_cent * i.qtd_milesimos / 1000.0) - i.desconto_cent) OVER (PARTITION BY i.sale_id) AS soma_venda,
			          s.total_cent, i.custo_cent AS custo_venda, p.custo_cent AS custo_atual
			     FROM sale_items i JOIN sales s ON s.tenant_id = i.tenant_id AND s.id = i.sale_id
			     LEFT JOIN products p ON p.tenant_id = i.tenant_id AND p.id = i.product_id
			    WHERE i.tenant_id = ?1 AND s.criado_em >= ?2 AND s.criado_em < ?3 AND ${ATIVA} AND ${filtroCategoria(4)}
			 )
			 SELECT MAX(descricao) AS descricao, MAX(categoria) AS categoria, MAX(unidade) AS unidade, SUM(qtd_milesimos) AS qtd, COUNT(*) AS itens,
			        ROUND(SUM(CASE WHEN soma_venda > 0 THEN liquido * total_cent * 1.0 / soma_venda ELSE 0 END)) AS receita,
			        ROUND(SUM(qtd_milesimos * COALESCE(custo_venda, custo_atual, 0) / 1000.0)) AS custo,
			        SUM(CASE WHEN COALESCE(custo_venda, custo_atual) IS NULL THEN 1 ELSE 0 END) AS semCusto,
			        SUM(CASE WHEN custo_venda IS NULL AND custo_atual IS NOT NULL THEN 1 ELSE 0 END) AS custoAtual
			   FROM it GROUP BY ${chave} ORDER BY receita - custo DESC`,
			ini, fim, categoria,
		);
		const itens = linhas.map((l) => ({ ...l, lucro: l.receita - l.custo, margemBp: margemBp(l.receita, l.custo) }));
		const receita = itens.reduce((s, i) => s + i.receita, 0);
		const custo = itens.reduce((s, i) => s + i.custo, 0);
		return c.json({
			de, ate, agrupar, itens,
			totais: {
				receita, custo, lucro: receita - custo, margemBp: margemBp(receita, custo),
				semCusto: itens.reduce((s, i) => s + i.semCusto, 0), custoAtual: itens.reduce((s, i) => s + i.custoAtual, 0), itens: itens.reduce((s, i) => s + i.itens, 0),
			},
		});
	});
