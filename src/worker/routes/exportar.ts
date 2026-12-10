import { Hono } from "hono";
import { HTTPException } from "hono/http-exception";
import { z } from "zod";
import { remessasAtivas } from "./validade";
import type { AppEnv } from "../types";
import { requireGerente } from "../middleware/auth";
import { modulosDaLoja } from "../lib/modulos";
import type { CodigoModulo } from "../lib/planos";
import type { TenantDb } from "../lib/tenant-db";

/**
 * Engrenagem › Exportar dados (todos os planos, só gerente): cada planilha em CSV (abre no Excel: ";" e acentos com BOM).
 * Planilhas de movimento aceitam período (?de=&ate=, dias de Brasília); sem período, vai o histórico todo.
 * "Baixar todos os meus dados" junta tudo num .zip no navegador. Montado em /api/exportar.
 */

type Valor = string | number | null | undefined;
const csv = (linhas: Valor[][]) =>
	"﻿" + linhas.map((l) => l.map((v) => (v == null ? "" : /[";\r\n]/.test(String(v)) ? `"${String(v).replace(/"/g, '""')}"` : String(v))).join(";")).join("\r\n");
const reais = (c: number | null | undefined) => (c == null ? "" : (c / 100).toFixed(2).replace(".", ","));
const qtd = (m: number | null | undefined) => (m == null ? "" : String(m / 1000).replace(".", ","));
const brt = (iso: string | null | undefined) => (iso ? new Date(Date.parse(iso) - 3 * 3600e3).toISOString().slice(0, 19).replace("T", " ") : "");
const dataBr = (d: string | null | undefined) => (d ? d.slice(0, 10).split("-").reverse().join("/") : "");
const simNao = (b: number | null | undefined) => (b ? "Sim" : "Não");
/** CPF, CNPJ, EAN e chave de acesso: com apóstrofo o Excel não tira o zero da frente nem vira notação científica. */
const texto = (s: string | null | undefined) => (s && /^\d{11,}$/.test(s) ? `'${s}` : s);

interface Periodo { ini: string; fim: string; de: string; ate: string }

interface Planilha {
	id: string;
	nome: string;
	descricao: string;
	/** Aceita período (planilhas de movimento). */
	periodo?: boolean;
	modulo?: CodigoModulo;
	gerar: (tdb: TenantDb, p: Periodo) => Promise<Valor[][]>;
}

const SEM_PERIODO: Periodo = { ini: "0000", fim: "9999", de: "0000-01-01", ate: "9999-12-31" };

export const PLANILHAS: Planilha[] = [
	{
		id: "produtos",
		nome: "Produtos",
		descricao: "Cadastro dos produtos ativos. Tem as colunas da importação: dá para mudar preços no Excel e importar de volta em Produtos › Importar planilha.",
		gerar: async (tdb) => {
			const rows = await tdb.all<{
				codigo: string | null; ean: string | null; descricao: string; preco_cent: number; unidade: string; ncm: string; cest: string | null;
				estoque_milesimos: number | null; custo_cent: number | null; estoque_minimo_milesimos: number | null; favorito: number; perfil: string | null;
				grade_nome: string | null; grade_tam: string | null; grade_cor: string | null; id: string;
			}>(
				`SELECT p.*, f.nome AS perfil FROM products p LEFT JOIN fiscal_profiles f ON f.tenant_id = p.tenant_id AND f.id = p.fiscal_profile_id
				  WHERE p.tenant_id = ?1 AND p.ativo = 1 ORDER BY p.descricao`,
			);
			return [
				["Código", "Código de barras", "Descrição", "Preço", "Unidade", "NCM", "CEST", "Estoque", "Custo", "Estoque mínimo", "Favorito", "Perfil fiscal", "Modelo (grade)", "Tamanho", "Cor", "ID"],
				...rows.map((r) => [
					r.codigo, texto(r.ean), r.descricao, reais(r.preco_cent), r.unidade, r.ncm, r.cest, qtd(r.estoque_milesimos), reais(r.custo_cent), qtd(r.estoque_minimo_milesimos),
					simNao(r.favorito), r.perfil ?? "Padrão da loja", r.grade_nome, r.grade_tam, r.grade_cor, r.id,
				]),
			];
		},
	},
	{
		id: "estoque",
		nome: "Estoque (posição atual)",
		descricao: "Saldo, custo e valor em estoque de cada produto com controle de estoque, e o que está abaixo do mínimo.",
		gerar: async (tdb) => {
			const rows = await tdb.all<{ codigo: string | null; ean: string | null; descricao: string; unidade: string; estoque_milesimos: number; estoque_minimo_milesimos: number | null; custo_cent: number | null; preco_cent: number }>(
				"SELECT codigo, ean, descricao, unidade, estoque_milesimos, estoque_minimo_milesimos, custo_cent, preco_cent FROM products WHERE tenant_id = ?1 AND ativo = 1 AND estoque_milesimos IS NOT NULL ORDER BY descricao",
			);
			return [
				["Código", "Código de barras", "Descrição", "Unidade", "Saldo", "Mínimo", "Abaixo do mínimo", "Custo unitário", "Valor em estoque (custo)", "Preço de venda", "Valor em estoque (venda)"],
				...rows.map((r) => [
					r.codigo, texto(r.ean), r.descricao, r.unidade, qtd(r.estoque_milesimos), qtd(r.estoque_minimo_milesimos),
					r.estoque_minimo_milesimos != null && r.estoque_milesimos < r.estoque_minimo_milesimos ? "Sim" : "Não",
					reais(r.custo_cent), r.custo_cent != null ? reais(Math.round((r.custo_cent * r.estoque_milesimos) / 1000)) : "",
					reais(r.preco_cent), reais(Math.round((r.preco_cent * r.estoque_milesimos) / 1000)),
				]),
			];
		},
	},
	{
		id: "movimentos-estoque",
		nome: "Movimentos de estoque",
		descricao: "Entradas, vendas, cancelamentos, compras e ajustes de estoque.",
		periodo: true,
		gerar: async (tdb, p) => {
			const rows = await tdb.all<{ criado_em: string; tipo: string; qtd_milesimos: number; motivo: string | null; ref: string | null; descricao: string | null; codigo: string | null; usuario: string | null }>(
				`SELECT m.criado_em, m.tipo, m.qtd_milesimos, m.motivo, m.ref, p.descricao, p.codigo, u.nome AS usuario
				   FROM stock_moves m LEFT JOIN products p ON p.tenant_id = m.tenant_id AND p.id = m.product_id LEFT JOIN users u ON u.tenant_id = m.tenant_id AND u.id = m.user_id
				  WHERE m.tenant_id = ?1 AND m.criado_em >= ?2 AND m.criado_em < ?3 ORDER BY m.criado_em`,
				p.ini, p.fim,
			);
			return [
				["Data/hora", "Tipo", "Código", "Produto", "Quantidade", "Motivo", "Referência", "Usuário"],
				...rows.map((r) => [brt(r.criado_em), r.tipo, r.codigo, r.descricao, qtd(r.qtd_milesimos), r.motivo, texto(r.ref), r.usuario]),
			];
		},
	},
	{
		id: "validades",
		nome: "Validades",
		descricao: "Validade de cada remessa ainda em estoque, da que vence primeiro, com o que resta e o custo.",
		gerar: async (tdb) => {
			const rs = await remessasAtivas(tdb);
			return [
				["Validade", "Dias para vencer", "Código", "Código de barras", "Produto", "Lote", "Entrou", "Resta", "Unidade", "Custo do que resta"],
				...rs.map((r) => [dataBr(r.validade), String(r.dias), r.codigo, texto(r.ean), r.descricao, r.lote, qtd(r.qtd_milesimos), qtd(r.restante), r.unidade, reais(Math.round((r.restante * (r.custo_cent ?? 0)) / 1000))]),
			];
		},
	},
	{
		id: "clientes",
		nome: "Clientes",
		descricao: "Cadastro de clientes com endereço, limite e saldo do fiado.",
		gerar: async (tdb) => {
			const rows = await tdb.all<{
				nome: string; documento: string | null; ie: string | null; telefone: string | null; email: string | null; cep: string | null; logradouro: string | null; numero: string | null;
				complemento: string | null; bairro: string | null; municipio: string | null; uf: string | null; endereco: string | null; limite_cent: number | null; saldo_cent: number; obs: string | null; ativo: number; criado_em: string;
			}>("SELECT * FROM customers WHERE tenant_id = ?1 ORDER BY nome");
			return [
				["Nome", "CPF/CNPJ", "IE", "Telefone", "E-mail", "CEP", "Logradouro", "Número", "Complemento", "Bairro", "Município", "UF", "Endereço (texto)", "Limite do fiado", "Deve (fiado)", "Observação", "Ativo", "Cadastrado em"],
				...rows.map((r) => [
					r.nome, texto(r.documento), r.ie, r.telefone, r.email, r.cep, r.logradouro, r.numero, r.complemento, r.bairro, r.municipio, r.uf, r.endereco,
					r.limite_cent == null ? "Sem limite" : reais(r.limite_cent), reais(r.saldo_cent), r.obs, simNao(r.ativo), brt(r.criado_em),
				]),
			];
		},
	},
	{
		id: "fiado",
		nome: "Fiado (movimentos)",
		descricao: "Compras no fiado, pagamentos recebidos, estornos e ajustes de cada cliente.",
		periodo: true,
		gerar: async (tdb, p) => {
			const rows = await tdb.all<{ criado_em: string; tipo: string; valor_cent: number; forma: string | null; obs: string | null; cliente: string | null; documento: string | null; usuario: string | null; sale_id: string | null }>(
				`SELECT m.criado_em, m.tipo, m.valor_cent, m.forma, m.obs, m.sale_id, c.nome AS cliente, c.documento, u.nome AS usuario
				   FROM customer_moves m LEFT JOIN customers c ON c.tenant_id = m.tenant_id AND c.id = m.customer_id LEFT JOIN users u ON u.tenant_id = m.tenant_id AND u.id = m.user_id
				  WHERE m.tenant_id = ?1 AND m.criado_em >= ?2 AND m.criado_em < ?3 ORDER BY m.criado_em`,
				p.ini, p.fim,
			);
			return [
				["Data/hora", "Cliente", "CPF/CNPJ", "Tipo", "Valor", "Forma", "Observação", "Usuário", "ID da venda"],
				...rows.map((r) => [brt(r.criado_em), r.cliente, texto(r.documento), r.tipo, reais(r.valor_cent), r.forma, r.obs, r.usuario, r.sale_id]),
			];
		},
	},
	{
		id: "vendas",
		nome: "Vendas",
		descricao: "Uma linha por venda: situação, total, descontos, formas de pagamento, operador, cliente e NFC-e.",
		periodo: true,
		gerar: async (tdb, p) => {
			const rows = await tdb.all<{
				criado_em: string; id: string; tipo: string; status: string; total_cent: number; desconto_cent: number; desconto_promo_cent: number; promo_itens: number | null; desc_itens: number | null;
				customer_doc: string | null; cliente: string | null; operador: string | null; formas: string | null; numero: number | null; serie: number | null; chave: string | null; cancelado_em: string | null;
			}>(
				`SELECT s.criado_em, s.id, s.tipo, s.status, s.total_cent, s.desconto_cent, s.desconto_promo_cent, s.customer_doc, s.cancelado_em, c.nome AS cliente, u.nome AS operador,
				        (SELECT SUM(i.desconto_promo_cent) FROM sale_items i WHERE i.tenant_id = s.tenant_id AND i.sale_id = s.id) AS promo_itens,
				        (SELECT SUM(i.desconto_cent) FROM sale_items i WHERE i.tenant_id = s.tenant_id AND i.sale_id = s.id) AS desc_itens,
				        (SELECT GROUP_CONCAT(pg.forma || ' ' || printf('%.2f', (pg.valor_cent - pg.troco_cent) / 100.0), ' + ') FROM sale_payments pg WHERE pg.tenant_id = s.tenant_id AND pg.sale_id = s.id) AS formas,
				        f.numero, f.serie, f.chave
				   FROM sales s
				   LEFT JOIN users u ON u.tenant_id = s.tenant_id AND u.id = s.user_id
				   LEFT JOIN customers c ON c.tenant_id = s.tenant_id AND c.id = s.customer_id
				   LEFT JOIN fiscal_docs f ON f.tenant_id = s.tenant_id AND f.sale_id = s.id AND f.status IN ('AUTORIZADA','CANCELANDO','CANCELADA')
				  WHERE s.tenant_id = ?1 AND s.criado_em >= ?2 AND s.criado_em < ?3 ORDER BY s.criado_em`,
				p.ini, p.fim,
			);
			return [
				["Data/hora", "Tipo", "Situação", "Total", "Descontos (todos)", "Desconto de promoções", "Pagamento", "Operador", "Cliente", "CPF/CNPJ", "NFC-e nº", "Série", "Chave de acesso", "Cancelada em", "ID da venda"],
				...rows.map((r) => [
					brt(r.criado_em), r.tipo === "FISCAL" ? "NFC-e" : "Gerencial", r.status, reais(r.total_cent),
					reais(r.desconto_cent + (r.desc_itens ?? 0)), reais(r.desconto_promo_cent + (r.promo_itens ?? 0)),
					r.formas?.replace(/\./g, ",") ?? "", r.operador, r.cliente, texto(r.customer_doc), r.numero, r.serie, texto(r.chave), brt(r.cancelado_em), r.id,
				]),
			];
		},
	},
	{
		id: "itens-vendidos",
		nome: "Itens vendidos",
		descricao: "Produto por produto de cada venda: quantidade, preço, desconto e promoção (vendas canceladas marcadas).",
		periodo: true,
		gerar: async (tdb, p) => {
			const rows = await tdb.all<{
				criado_em: string; sale_id: string; status: string; seq: number; codigo: string | null; ean: string | null; descricao: string; unidade: string; qtd_milesimos: number;
				preco_cent: number; desconto_cent: number; desconto_promo_cent: number; promocao: string | null; ncm: string | null; cfop: string | null; operador: string | null;
			}>(
				`SELECT s.criado_em, i.sale_id, s.status, i.seq, p.codigo, p.ean, i.descricao, i.unidade, i.qtd_milesimos, i.preco_cent, i.desconto_cent, i.desconto_promo_cent,
				        pr.nome AS promocao, i.ncm, i.cfop, u.nome AS operador
				   FROM sale_items i JOIN sales s ON s.tenant_id = i.tenant_id AND s.id = i.sale_id
				   LEFT JOIN products p ON p.tenant_id = i.tenant_id AND p.id = i.product_id
				   LEFT JOIN promocoes pr ON pr.tenant_id = i.tenant_id AND pr.id = i.promocao_id
				   LEFT JOIN users u ON u.tenant_id = s.tenant_id AND u.id = s.user_id
				  WHERE i.tenant_id = ?1 AND s.criado_em >= ?2 AND s.criado_em < ?3 ORDER BY s.criado_em, i.seq`,
				p.ini, p.fim,
			);
			return [
				["Data/hora", "Situação da venda", "Item", "Código", "Código de barras", "Produto", "Unidade", "Quantidade", "Preço unitário", "Valor bruto", "Desconto (todos)", "Desconto de promoção", "Promoção", "Valor líquido", "NCM", "CFOP", "Operador", "ID da venda"],
				...rows.map((r) => {
					const bruto = Math.round((r.preco_cent * r.qtd_milesimos) / 1000);
					return [
						brt(r.criado_em), r.status, r.seq, r.codigo, texto(r.ean), r.descricao, r.unidade, qtd(r.qtd_milesimos), reais(r.preco_cent), reais(bruto), reais(r.desconto_cent),
						reais(r.desconto_promo_cent), r.promocao, reais(bruto - r.desconto_cent), r.ncm, r.cfop, r.operador, r.sale_id,
					];
				}),
			];
		},
	},
	{
		id: "pagamentos",
		nome: "Pagamentos recebidos",
		descricao: "Cada forma de pagamento de cada venda (dinheiro, Pix, cartão, fiado, vale), com troco.",
		periodo: true,
		gerar: async (tdb, p) => {
			const rows = await tdb.all<{ criado_em: string; sale_id: string; status: string; forma: string; valor_cent: number; troco_cent: number; operador: string | null }>(
				`SELECT s.criado_em, pg.sale_id, s.status, pg.forma, pg.valor_cent, pg.troco_cent, u.nome AS operador
				   FROM sale_payments pg JOIN sales s ON s.tenant_id = pg.tenant_id AND s.id = pg.sale_id LEFT JOIN users u ON u.tenant_id = s.tenant_id AND u.id = s.user_id
				  WHERE pg.tenant_id = ?1 AND s.criado_em >= ?2 AND s.criado_em < ?3 ORDER BY s.criado_em, pg.seq`,
				p.ini, p.fim,
			);
			return [
				["Data/hora", "Situação da venda", "Forma", "Valor recebido", "Troco", "Valor líquido", "Operador", "ID da venda"],
				...rows.map((r) => [brt(r.criado_em), r.status, r.forma, reais(r.valor_cent), reais(r.troco_cent), reais(r.valor_cent - r.troco_cent), r.operador, r.sale_id]),
			];
		},
	},
	{
		id: "caixas",
		nome: "Caixas (aberturas, sangrias e suprimentos)",
		descricao: "Cada abertura e fechamento de caixa com o fundo de troco, e as sangrias e suprimentos.",
		periodo: true,
		gerar: async (tdb, p) => {
			const rows = await tdb.all<{ quando: string; tipo: string; caixa: string | null; operador: string | null; valor_cent: number | null; motivo: string | null; fechado_em: string | null; session_id: string }>(
				`SELECT cs.aberto_em AS quando, 'ABERTURA' AS tipo, cs.caixa, u.nome AS operador, cs.fundo_cent AS valor_cent, cs.observacao AS motivo, cs.fechado_em, cs.id AS session_id
				   FROM cash_sessions cs LEFT JOIN users u ON u.tenant_id = cs.tenant_id AND u.id = cs.user_id
				  WHERE cs.tenant_id = ?1 AND cs.aberto_em >= ?2 AND cs.aberto_em < ?3
				 UNION ALL
				 SELECT m.em, m.tipo, cs.caixa, u.nome, m.valor_cent, m.motivo, NULL, m.session_id
				   FROM cash_movements m JOIN cash_sessions cs ON cs.tenant_id = m.tenant_id AND cs.id = m.session_id LEFT JOIN users u ON u.tenant_id = m.tenant_id AND u.id = m.user_id
				  WHERE m.tenant_id = ?1 AND m.em >= ?2 AND m.em < ?3
				 ORDER BY 1`,
				p.ini, p.fim,
			);
			return [
				["Data/hora", "Tipo", "Caixa", "Operador", "Valor", "Motivo / observação", "Fechado em", "ID do caixa"],
				...rows.map((r) => [brt(r.quando), r.tipo === "ABERTURA" ? "Abertura (fundo de troco)" : r.tipo === "SANGRIA" ? "Sangria" : r.tipo === "SUPRIMENTO" ? "Suprimento" : r.tipo, r.caixa, r.operador, reais(r.valor_cent), r.motivo, r.tipo === "ABERTURA" ? brt(r.fechado_em) || "Aberto" : "", r.session_id]),
			];
		},
	},
	{
		id: "trocas",
		nome: "Trocas e devoluções",
		descricao: "Cada troca ou devolução: valor, destino (vale, dinheiro, estorno, fiado) e motivo.",
		periodo: true,
		gerar: async (tdb, p) => {
			const rows = await tdb.all<{ criado_em: string; destino: string; total_cent: number; motivo: string | null; usuario: string | null; sale_id: string; cliente: string | null }>(
				`SELECT d.criado_em, d.destino, d.total_cent, d.motivo, d.sale_id, u.nome AS usuario, c.nome AS cliente
				   FROM devolucoes d LEFT JOIN users u ON u.tenant_id = d.tenant_id AND u.id = d.user_id LEFT JOIN customers c ON c.tenant_id = d.tenant_id AND c.id = d.customer_id
				  WHERE d.tenant_id = ?1 AND d.criado_em >= ?2 AND d.criado_em < ?3 ORDER BY d.criado_em`,
				p.ini, p.fim,
			);
			return [
				["Data/hora", "Destino do valor", "Valor", "Motivo", "Cliente (fiado)", "Usuário", "ID da venda"],
				...rows.map((r) => [brt(r.criado_em), r.destino, reais(r.total_cent), r.motivo, r.cliente, r.usuario, r.sale_id]),
			];
		},
	},
	{
		id: "promocoes",
		nome: "Promoções",
		descricao: "Promoções cadastradas, com a regra, o período e quanto já deram de desconto.",
		gerar: async (tdb) => {
			const rows = await tdb.all<{ id: string; nome: string; tipo: string; ativo: number; inicio: string | null; fim: string | null; dias: string | null; hora_ini: string | null; hora_fim: string | null; produtos: string; params: string; criado_em: string; desconto: number | null; vendas: number | null }>(
				`SELECT pr.*,
				        (SELECT SUM(i.desconto_promo_cent) FROM sale_items i JOIN sales s ON s.tenant_id = i.tenant_id AND s.id = i.sale_id WHERE i.tenant_id = pr.tenant_id AND i.promocao_id = pr.id AND s.status NOT IN ('CANCELADA','CANCELANDO'))
				      + COALESCE((SELECT SUM(s.desconto_promo_cent) FROM sales s WHERE s.tenant_id = pr.tenant_id AND s.promocao_id = pr.id AND s.status NOT IN ('CANCELADA','CANCELANDO')), 0) AS desconto
				   FROM promocoes pr WHERE pr.tenant_id = ?1 AND pr.excluida = 0 ORDER BY pr.criado_em`,
			);
			const nomes = new Map((await tdb.all<{ id: string; descricao: string }>("SELECT id, descricao FROM products WHERE tenant_id = ?1")).map((x) => [x.id, x.descricao]));
			const TIPO: Record<string, string> = { PRECO: "Preço promocional", LEVE_PAGUE: "Leve X, pague Y", QUANTIDADE: "Preço por quantidade", PAGAMENTO: "Desconto no pagamento" };
			const DIAS = ["dom", "seg", "ter", "qua", "qui", "sex", "sáb"];
			return [
				["Nome", "Tipo", "Regra", "Produtos", "Ligada", "Início", "Fim", "Dias da semana", "Horário", "Desconto dado até hoje", "Criada em"],
				...rows.map((r) => {
					const pa = JSON.parse(r.params || "{}") as { precoCent?: number; leve?: number; pague?: number; faixas?: { qtd: number; precoCent: number }[]; pctBp?: number; formas?: string[] };
					const regra =
						r.tipo === "PRECO" ? `por ${reais(pa.precoCent)}` : r.tipo === "LEVE_PAGUE" ? `leve ${pa.leve}, pague ${pa.pague}`
						: r.tipo === "QUANTIDADE" ? (pa.faixas ?? []).map((f) => `${f.qtd}+ un. = ${reais(f.precoCent)}`).join(" | ")
						: `${String((pa.pctBp ?? 0) / 100).replace(".", ",")}% em ${(pa.formas ?? []).join(" ou ")}`;
					const prods = (JSON.parse(r.produtos || "[]") as string[]).map((id) => nomes.get(id) ?? id).join(" | ");
					return [
						r.nome, TIPO[r.tipo] ?? r.tipo, regra, r.tipo === "PAGAMENTO" ? "Venda toda" : prods, simNao(r.ativo), dataBr(r.inicio), dataBr(r.fim),
						r.dias ? (JSON.parse(r.dias) as number[]).map((d) => DIAS[d]).join(", ") : "Todos", r.hora_ini && r.hora_fim ? `${r.hora_ini} às ${r.hora_fim}` : "O dia todo",
						reais(r.desconto ?? 0), brt(r.criado_em),
					];
				}),
			];
		},
	},
	{
		id: "fornecedores",
		nome: "Fornecedores",
		descricao: "Cadastro de fornecedores do adicional Compras.",
		modulo: "COMPRAS",
		gerar: async (tdb) => {
			const rows = await tdb.all<{ nome: string; documento: string | null; contato: string | null; telefone: string | null; email: string | null; prazo_dias: number | null; condicao: string | null; obs: string | null; ativo: number }>(
				"SELECT * FROM compras_fornecedores WHERE tenant_id = ?1 ORDER BY nome",
			);
			return [
				["Nome", "CNPJ/CPF", "Contato", "Telefone", "E-mail", "Prazo de entrega (dias)", "Condição de pagamento", "Observação", "Ativo"],
				...rows.map((r) => [r.nome, texto(r.documento), r.contato, r.telefone, r.email, r.prazo_dias, r.condicao, r.obs, simNao(r.ativo)]),
			];
		},
	},
	{
		id: "contas",
		nome: "Contas a pagar e a receber",
		descricao: "Títulos do Financeiro (filtrados pelo vencimento): valor, situação, pagamento, categoria e conta.",
		periodo: true,
		modulo: "FINANCEIRO",
		gerar: async (tdb, p) => {
			const rows = await tdb.all<{
				tipo: string; descricao: string; pessoa_nome: string | null; pessoa_doc: string | null; valor_cent: number; vencimento: string; parcela: number; parcelas: number; status: string;
				pago_cent: number | null; pago_em: string | null; origem: string; obs: string | null; categoria: string | null; conta: string | null; criado_em: string;
			}>(
				`SELECT t.*, cat.nome AS categoria, ct.nome AS conta FROM fin_titulos t
				   LEFT JOIN fin_categorias cat ON cat.tenant_id = t.tenant_id AND cat.id = t.categoria_id
				   LEFT JOIN fin_contas ct ON ct.tenant_id = t.tenant_id AND ct.id = t.conta_id
				  WHERE t.tenant_id = ?1 AND t.vencimento >= ?2 AND t.vencimento <= ?3 ORDER BY t.vencimento`,
				p.de, p.ate,
			);
			return [
				["Tipo", "Descrição", "Pessoa", "CPF/CNPJ", "Valor", "Vencimento", "Parcela", "Situação", "Valor pago", "Pago em", "Categoria", "Conta", "Origem", "Observação", "Lançado em"],
				...rows.map((r) => [
					r.tipo === "PAGAR" ? "A pagar" : "A receber", r.descricao, r.pessoa_nome, texto(r.pessoa_doc), reais(r.valor_cent), dataBr(r.vencimento), `${r.parcela}/${r.parcelas}`,
					r.status, reais(r.pago_cent), dataBr(r.pago_em), r.categoria, r.conta, r.origem, r.obs, brt(r.criado_em),
				]),
			];
		},
	},
	{
		id: "orcamentos",
		nome: "Orçamentos",
		descricao: "Orçamentos feitos: cliente, validade, total, situação e vendedor.",
		periodo: true,
		modulo: "ORCAMENTOS",
		gerar: async (tdb, p) => {
			const rows = await tdb.all<{ numero: number; criado_em: string; status: string; cliente_nome: string | null; cliente_telefone: string | null; cliente_doc: string | null; validade: string; desconto_cent: number; total_cent: number; vendedor: string | null; vendido_em: string | null; observacao: string | null }>(
				`SELECT o.*, u.nome AS vendedor FROM orcamentos o LEFT JOIN users u ON u.tenant_id = o.tenant_id AND u.id = o.user_id
				  WHERE o.tenant_id = ?1 AND o.criado_em >= ?2 AND o.criado_em < ?3 ORDER BY o.numero`,
				p.ini, p.fim,
			);
			return [
				["Número", "Feito em", "Situação", "Cliente", "Telefone", "CPF/CNPJ", "Validade", "Desconto", "Total", "Vendedor", "Vendido em", "Observação"],
				...rows.map((r) => [r.numero, brt(r.criado_em), r.status, r.cliente_nome, r.cliente_telefone, texto(r.cliente_doc), dataBr(r.validade), reais(r.desconto_cent), reais(r.total_cent), r.vendedor, brt(r.vendido_em), r.observacao]),
			];
		},
	},
];

const dia = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Data no formato AAAA-MM-DD");

export const exportarRoutes = new Hono<AppEnv>()
	.use("*", requireGerente)
	/** Planilhas disponíveis para esta loja (as de adicionais só com o adicional). */
	.get("/", async (c) => {
		const mods = await modulosDaLoja(c.env.DB, c.get("tdb").tenantId);
		return c.json({
			planilhas: PLANILHAS.filter((p) => !p.modulo || mods.includes(p.modulo)).map(({ id, nome, descricao, periodo }) => ({ id, nome, descricao, periodo: !!periodo })),
		});
	})
	.get("/:arquivo{[a-z-]+\\.csv}", async (c) => {
		const id = c.req.param("arquivo").replace(/\.csv$/, "");
		const pl = PLANILHAS.find((p) => p.id === id);
		if (!pl) throw new HTTPException(404, { message: "Planilha não encontrada" });
		if (pl.modulo && !(await modulosDaLoja(c.env.DB, c.get("tdb").tenantId)).includes(pl.modulo)) throw new HTTPException(404, { message: "Planilha não encontrada" });
		const q = z.object({ de: dia.optional(), ate: dia.optional() }).parse(c.req.query());
		let periodo = SEM_PERIODO;
		let sufixo = "";
		if (pl.periodo && (q.de || q.ate)) {
			const de = q.de ?? "2000-01-01", ate = q.ate ?? "2999-12-31";
			if (de > ate) throw new HTTPException(422, { message: "A data inicial é depois da final" });
			const fim = new Date(`${ate}T03:00:00.000Z`);
			fim.setUTCDate(fim.getUTCDate() + 1);
			periodo = { ini: new Date(`${de}T03:00:00.000Z`).toISOString(), fim: fim.toISOString(), de, ate };
			sufixo = `-${q.de ?? "inicio"}-a-${q.ate ?? "hoje"}`;
		}
		const linhas = await pl.gerar(c.get("tdb"), periodo);
		return c.body(csv(linhas), 200, {
			"Content-Type": "text/csv; charset=utf-8",
			"Content-Disposition": `attachment; filename="${pl.id}${sufixo}.csv"`,
			"Cache-Control": "no-store",
		});
	});
