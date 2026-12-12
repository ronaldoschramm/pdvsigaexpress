import { Hono } from "hono";
import { HTTPException } from "hono/http-exception";
import { z } from "zod";
import { quantidadeSugerida } from "../lib/compras";
import { UNIDADES_INTEIRAS, classificarAbc, diasDesde, dividaAberta, idadeDaDivida, margemBp, type FaixasIdade, type MovFiado } from "../lib/gerenciais";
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

/**
 * Itens vendidos no período (?2, ?3) sem as vendas canceladas. A receita de cada item é a parte dele no total pago da venda
 * (o desconto no total é repartido entre os itens). Filtro de categoria em ?{n}.
 */
const cteItens = (n: number) => `WITH it AS (
   SELECT i.product_id, COALESCE(p.grade_nome, i.descricao) AS descricao, i.unidade, i.qtd_milesimos, p.grade_id, i.sale_id,
          COALESCE(NULLIF(TRIM(p.categoria), ''), '${SEM_CATEGORIA}') AS categoria,
          ROUND(i.preco_cent * i.qtd_milesimos / 1000.0) - i.desconto_cent AS liquido,
          SUM(ROUND(i.preco_cent * i.qtd_milesimos / 1000.0) - i.desconto_cent) OVER (PARTITION BY i.sale_id) AS soma_venda,
          s.total_cent, i.custo_cent AS custo_venda, p.custo_cent AS custo_atual
     FROM sale_items i JOIN sales s ON s.tenant_id = i.tenant_id AND s.id = i.sale_id
     LEFT JOIN products p ON p.tenant_id = i.tenant_id AND p.id = i.product_id
    WHERE i.tenant_id = ?1 AND s.criado_em >= ?2 AND s.criado_em < ?3 AND ${ATIVA} AND ${filtroCategoria(n)}
 )`;
const RECEITA = "ROUND(SUM(CASE WHEN soma_venda > 0 THEN liquido * total_cent * 1.0 / soma_venda ELSE 0 END))";

/** Extrato do fiado dos clientes que devem, agrupado por cliente. */
async function devedoresComExtrato(tdb: AppEnv["Variables"]["tdb"]) {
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
	return clientes.map((cl) => ({ cliente: cl, movs: porCliente.get(cl.id) ?? [] }));
}

const KARDEX_MAX = 5000;
const KARDEX_LISTA_MAX = 5000;
const diasSchema = (padrao: number) => z.coerce.number().int().min(7).max(730).default(padrao);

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
		const agora = new Date();
		const itens = (await devedoresComExtrato(c.get("tdb"))).map(({ cliente: cl, movs }) => {
			const d = dividaAberta(movs);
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
			`${cteItens(4)}
			 SELECT MAX(descricao) AS descricao, MAX(categoria) AS categoria, MAX(unidade) AS unidade, SUM(qtd_milesimos) AS qtd, COUNT(*) AS itens,
			        ${RECEITA} AS receita,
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
	})
	/** Curva ABC do período: produtos por faturamento, com participação, acumulado e classe A, B ou C. */
	.get("/abc", async (c) => {
		const { de, ate } = periodoSchema.parse(c.req.query());
		const categoria = categoriaDe(c.req.query("categoria"));
		const [ini, fim] = limites(de, ate);
		const linhas = await c.get("tdb").all<{ descricao: string; categoria: string; unidade: string; qtd: number; receita: number; vendas: number }>(
			`${cteItens(4)}
			 SELECT MAX(descricao) AS descricao, MAX(categoria) AS categoria, MAX(unidade) AS unidade, SUM(qtd_milesimos) AS qtd,
			        COUNT(DISTINCT sale_id) AS vendas, ${RECEITA} AS receita
			   FROM it GROUP BY COALESCE(grade_id, product_id, descricao)`,
			ini, fim, categoria,
		);
		const itens = classificarAbc(linhas);
		const resumo = (k: "A" | "B" | "C") => {
			const l = itens.filter((i) => i.classe === k);
			return { produtos: l.length, receita: l.reduce((s, i) => s + i.receita, 0) };
		};
		return c.json({ de, ate, itens, totais: { produtos: itens.length, receita: itens.reduce((s, i) => s + i.receita, 0), A: resumo("A"), B: resumo("B"), C: resumo("C") } });
	})

	/**
 * Produtos parados: com estoque e sem venda há X dias, com o valor parado a custo. Nunca vendido conta da primeira
 * movimentação de estoque (ou do cadastro), para um produto recém-chegado não aparecer como parado.
 */
	.get("/parados", async (c) => {
		const dias = diasSchema(60).parse(c.req.query("dias"));
		const categoria = categoriaDe(c.req.query("categoria"));
		const limite = new Date(Date.now() - dias * 864e5).toISOString();
		const linhas = await c.get("tdb").all<{
			codigo: string | null; descricao: string; categoria: string; unidade: string; estoque: number; custo_cent: number | null; preco_cent: number; ultima: string | null; criado: string | null;
		}>(
			`SELECT * FROM (
			   SELECT p.codigo, p.descricao, COALESCE(NULLIF(TRIM(p.categoria), ''), '${SEM_CATEGORIA}') AS categoria, p.unidade,
			          p.estoque_milesimos AS estoque, p.custo_cent, p.preco_cent,
			          (SELECT MAX(m.criado_em) FROM stock_moves m WHERE m.tenant_id = p.tenant_id AND m.product_id = p.id AND m.tipo = 'VENDA') AS ultima,
			          (SELECT MIN(m.criado_em) FROM stock_moves m WHERE m.tenant_id = p.tenant_id AND m.product_id = p.id) AS criado, p.updated_at
			     FROM products p
			    WHERE p.tenant_id = ?1 AND p.ativo = 1 AND p.servico = 0 AND p.estoque_milesimos > 0 AND ${filtroCategoria(3)}
			 ) WHERE COALESCE(ultima, criado, updated_at) < ?2`,
			limite, categoria,
		);
		const agora = new Date();
		const itens = linhas
			.map((l) => ({
				...l, dias: diasDesde(l.ultima, agora), valorCusto: l.custo_cent == null ? null : Math.round((l.estoque * l.custo_cent) / 1000),
				valorVenda: Math.round((l.estoque * l.preco_cent) / 1000),
			}))
			.sort((a, b) => (b.valorCusto ?? 0) - (a.valorCusto ?? 0) || a.descricao.localeCompare(b.descricao));
		return c.json({
			dias, itens,
			totais: {
				produtos: itens.length, valorCusto: itens.reduce((s, i) => s + (i.valorCusto ?? 0), 0), valorVenda: itens.reduce((s, i) => s + i.valorVenda, 0),
				nuncaVendidos: itens.filter((i) => !i.ultima).length, semCusto: itens.filter((i) => i.custo_cent == null).length,
			},
		});
	})

	/** Fiado por idade da dívida: quanto de cada cliente está em aberto há até 30, 31 a 60, 61 a 90 e mais de 90 dias. */
	.get("/fiado-idade", async (c) => {
		const agora = new Date();
		const itens = (await devedoresComExtrato(c.get("tdb"))).map(({ cliente: cl, movs }) => ({
			nome: cl.nome, telefone: cl.telefone, saldo_cent: cl.saldo_cent, ativo: cl.ativo, ...idadeDaDivida(movs, cl.saldo_cent, agora),
		}));
		const soma = (k: keyof FaixasIdade) => itens.reduce((s, i) => s + i[k], 0);
		return c.json({
			itens,
			totais: { clientes: itens.length, total: itens.reduce((s, i) => s + i.saldo_cent, 0), ate30: soma("ate30"), de31a60: soma("de31a60"), de61a90: soma("de61a90"), mais90: soma("mais90") },
		});
	})

	/** Melhores clientes do período: quem mais comprou (vendas com o cliente identificado no caixa ou no fiado). */
	.get("/melhores-clientes", async (c) => {
		const { de, ate } = periodoSchema.parse(c.req.query());
		const [ini, fim] = limites(de, ate);
		const tdb = c.get("tdb");
		const [itens, geral] = await Promise.all([
			tdb.all<{ nome: string; telefone: string | null; compras: number; total: number; ultima: string; saldo_cent: number; ativo: number }>(
				`SELECT cl.nome, cl.telefone, COUNT(*) AS compras, SUM(s.total_cent) AS total, MAX(s.criado_em) AS ultima, cl.saldo_cent, cl.ativo
				   FROM sales s JOIN customers cl ON cl.tenant_id = s.tenant_id AND cl.id = s.customer_id
				  WHERE s.tenant_id = ?1 AND s.criado_em >= ?2 AND s.criado_em < ?3 AND ${ATIVA}
				  GROUP BY s.customer_id ORDER BY total DESC`,
				ini, fim,
			),
			tdb.first<{ total: number; identificadas: number }>(
				`SELECT COALESCE(SUM(s.total_cent), 0) AS total, COALESCE(SUM(s.total_cent) FILTER (WHERE s.customer_id IS NOT NULL), 0) AS identificadas
				   FROM sales s WHERE s.tenant_id = ?1 AND s.criado_em >= ?2 AND s.criado_em < ?3 AND ${ATIVA}`,
				ini, fim,
			),
		]);
		const total = itens.reduce((s, i) => s + i.total, 0);
		return c.json({
			de, ate,
			itens: itens.map((i) => ({ ...i, ticket: Math.round(i.total / i.compras), participacaoBp: total ? Math.round((i.total / total) * 10000) : 0 })),
			totais: { clientes: itens.length, total, compras: itens.reduce((s, i) => s + i.compras, 0), vendasLoja: geral?.total ?? 0 },
		});
	})

	/** Clientes sumidos: compraram pelo menos N vezes e não compram há X dias. */
	.get("/sumidos", async (c) => {
		const q = z.object({ dias: diasSchema(45), minimo: z.coerce.number().int().min(1).max(50).default(3) }).parse(c.req.query());
		const limite = new Date(Date.now() - q.dias * 864e5).toISOString();
		const linhas = await c.get("tdb").all<{ nome: string; telefone: string | null; compras: number; total: number; primeira: string; ultima: string; saldo_cent: number }>(
			`SELECT cl.nome, cl.telefone, COUNT(*) AS compras, SUM(s.total_cent) AS total, MIN(s.criado_em) AS primeira, MAX(s.criado_em) AS ultima, cl.saldo_cent
			   FROM sales s JOIN customers cl ON cl.tenant_id = s.tenant_id AND cl.id = s.customer_id
			  WHERE s.tenant_id = ?1 AND cl.ativo = 1 AND ${ATIVA}
			  GROUP BY s.customer_id
			 HAVING COUNT(*) >= ?3 AND MAX(s.criado_em) < ?2
			  ORDER BY total DESC`,
			limite, q.minimo,
		);
		const agora = new Date();
		const itens = linhas.map((l) => {
			const meses = Math.max((Date.parse(l.ultima) - Date.parse(l.primeira)) / (30 * 864e5), 1);
			return { ...l, dias: diasDesde(l.ultima, agora), ticket: Math.round(l.total / l.compras), porMes: Math.round((l.compras / meses) * 10) / 10 };
		});
		return c.json({ dias: q.dias, minimo: q.minimo, itens, totais: { clientes: itens.length, total: itens.reduce((s, i) => s + i.total, 0) } });
	})
	/** Kardex: produtos que têm (ou tiveram) controle de estoque. Sem "q", a lista toda (a tela filtra enquanto digita). */
	.get("/kardex/produtos", async (c) => {
		const q = (c.req.query("q") ?? "").trim().slice(0, 60);
		const digitos = q.replace(/\D/g, "");
		const produtos = await c.get("tdb").all(
			`SELECT p.id, p.codigo, p.ean, p.descricao, p.unidade, p.estoque_milesimos AS estoque, p.ativo
			   FROM products p
			  WHERE p.tenant_id = ?1 AND p.servico = 0
			    AND (p.estoque_milesimos IS NOT NULL OR EXISTS (SELECT 1 FROM stock_moves m WHERE m.tenant_id = p.tenant_id AND m.product_id = p.id))
			    AND (?3 = '' OR p.descricao LIKE ?2 ESCAPE '\\' OR p.codigo = ?3 OR (?4 <> '' AND p.ean = ?4))
			  ORDER BY p.ativo DESC, p.descricao COLLATE NOCASE LIMIT ${KARDEX_LISTA_MAX}`,
			`%${q.replace(/[\\%_]/g, (x) => `\\${x}`)}%`, q, digitos,
		);
		return c.json({ produtos });
	})

	/**
	 * Kardex de um produto no período: saldo anterior, cada entrada e saída com o saldo depois dela, e os totais.
	 * O saldo anterior sai do estoque de agora menos o que se moveu desde o início do período.
	 */
	.get("/kardex", async (c) => {
		const { de, ate } = periodoSchema.parse(c.req.query());
		const id = z.string().min(1).max(80).parse(c.req.query("produto"));
		const [ini, fim] = limites(de, ate);
		const tdb = c.get("tdb");
		const produto = await tdb.first<{ id: string; codigo: string | null; ean: string | null; descricao: string; unidade: string; estoque: number | null; custo_cent: number | null; ativo: number }>(
			"SELECT id, codigo, ean, descricao, unidade, estoque_milesimos AS estoque, custo_cent, ativo FROM products WHERE tenant_id = ?1 AND id = ?2",
			id,
		);
		if (!produto) throw new HTTPException(404, { message: "Produto não encontrado" });
		const [desdeIni, movs] = await Promise.all([
			tdb.first<{ q: number }>("SELECT COALESCE(SUM(qtd_milesimos), 0) AS q FROM stock_moves WHERE tenant_id = ?1 AND product_id = ?2 AND criado_em >= ?3", id, ini),
			tdb.all<{ criado_em: string; tipo: string; qtd_milesimos: number; motivo: string | null; usuario: string | null; nota: string | null }>(
				`SELECT m.criado_em, m.tipo, m.qtd_milesimos, m.motivo, u.nome AS usuario,
				        CASE WHEN m.tipo IN ('VENDA','CANCELAMENTO','DEVOLUCAO') THEN
				          (SELECT 'NFC-e ' || f.numero FROM fiscal_docs f WHERE f.tenant_id = m.tenant_id AND f.sale_id = m.ref ORDER BY f.numero DESC LIMIT 1) END AS nota
				   FROM stock_moves m LEFT JOIN users u ON u.tenant_id = m.tenant_id AND u.id = m.user_id
				  WHERE m.tenant_id = ?1 AND m.product_id = ?2 AND m.criado_em >= ?3 AND m.criado_em < ?4
				  ORDER BY m.criado_em, m.rowid LIMIT ${KARDEX_MAX + 1}`,
				id, ini, fim,
			),
		]);
		if (movs.length > KARDEX_MAX) throw new HTTPException(422, { message: `Mais de ${KARDEX_MAX.toLocaleString("pt-BR")} movimentos no período: escolha um período menor` });
		const saldoAnterior = (produto.estoque ?? 0) - (desdeIni?.q ?? 0);
		let saldo = saldoAnterior;
		const movimentos = movs.map((m) => {
			saldo += m.qtd_milesimos;
			const venda = m.tipo === "VENDA" || m.tipo === "CANCELAMENTO" || m.tipo === "DEVOLUCAO";
			const documento = [m.nota, m.motivo].filter(Boolean).join(" · ") || (venda ? "Cupom gerencial" : "");
			return {
				criado_em: m.criado_em, tipo: m.tipo, documento, usuario: m.usuario,
				entrada: m.qtd_milesimos > 0 ? m.qtd_milesimos : 0, saida: m.qtd_milesimos < 0 ? -m.qtd_milesimos : 0, saldo,
			};
		});
		return c.json({
			de, ate, produto, saldoAnterior, movimentos,
			totais: {
				entradas: movimentos.reduce((s, m) => s + m.entrada, 0), saidas: movimentos.reduce((s, m) => s + m.saida, 0), saldoFinal: saldo,
				movimentos: movimentos.length, semControle: produto.estoque == null,
			},
		});
	});
