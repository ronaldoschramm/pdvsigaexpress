import { Hono } from "hono";
import { HTTPException } from "hono/http-exception";
import { z } from "zod";
import { requireGerente } from "../middleware/auth";
import type { AppEnv } from "../types";
import { resumoValidade } from "./validade";

/**
 * Relatórios do gerente. As datas são dias do calendário de Brasília (UTC−3):
 * o dia 05/03 vai de 05/03 03:00Z até 06/03 03:00Z.
 */
const FUSO = "-3 hours";
const diaLocal = (col: string) => `date(${col}, '${FUSO}')`;
const ATIVA = "status NOT IN ('CANCELADA','CANCELANDO')";

const dia = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Data no formato AAAA-MM-DD");
export const periodoSchema = z.object({ de: dia, ate: dia }).refine((p) => p.de <= p.ate, "A data inicial é depois da final");
const mesSchema = z.object({ mes: z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/, "Mês no formato AAAA-MM") });

/** Limites UTC do período [de, ate] em dias locais. */
export function limites(de: string, ate: string) {
	const ini = new Date(`${de}T03:00:00.000Z`);
	const fim = new Date(`${ate}T03:00:00.000Z`);
	fim.setUTCDate(fim.getUTCDate() + 1);
	if ((fim.getTime() - ini.getTime()) / 864e5 > 400) throw new HTTPException(422, { message: "Período máximo de 400 dias" });
	return [ini.toISOString(), fim.toISOString()] as const;
}
function limitesMes(mes: string) {
	const [a, m] = mes.split("-").map(Number);
	const ultimo = new Date(Date.UTC(a, m, 0)).getUTCDate();
	return limites(`${mes}-01`, `${mes}-${String(ultimo).padStart(2, "0")}`);
}

export const csv = (linhas: (string | number | null)[][]) =>
	"﻿" + linhas.map((l) => l.map((v) => (v == null ? "" : /[";\n]/.test(String(v)) ? `"${String(v).replace(/"/g, '""')}"` : String(v))).join(";")).join("\r\n");
export const reais = (c: number) => (c / 100).toFixed(2).replace(".", ",");
export const brt = (iso: string | null) => (iso ? new Date(Date.parse(iso) - 3 * 3600e3).toISOString().slice(0, 19).replace("T", " ") : "");

export const relatoriosRoutes = new Hono<AppEnv>()
	.use("*", requireGerente)

	/** Resumo do período: totais, por dia, por forma, por operador, por hora e produtos mais vendidos. */
	.get("/", async (c) => {
		const { de, ate } = periodoSchema.parse(c.req.query());
		const [ini, fim] = limites(de, ate);
		const tdb = c.get("tdb");
		const P = "s.tenant_id = ?1 AND s.criado_em >= ?2 AND s.criado_em < ?3";
		const [resumo, porDia, porForma, porOperador, porHora, produtos, devolucoes, gradeVendas] = await Promise.all([
			tdb.first<Record<string, number>>(
				`SELECT COUNT(*) FILTER (WHERE ${ATIVA}) AS vendas,
				        COALESCE(SUM(total_cent) FILTER (WHERE ${ATIVA}), 0) AS total,
				        COALESCE(SUM(desconto_cent) FILTER (WHERE ${ATIVA}), 0) AS descontos,
				        COUNT(*) FILTER (WHERE status = 'AUTORIZADA') AS nfce,
				        COALESCE(SUM(total_cent) FILTER (WHERE status = 'AUTORIZADA'), 0) AS total_nfce,
				        COUNT(*) FILTER (WHERE status = 'GERENCIAL_CONCLUIDA') AS gerenciais,
				        COALESCE(SUM(total_cent) FILTER (WHERE status = 'GERENCIAL_CONCLUIDA'), 0) AS total_gerencial,
				        COUNT(*) FILTER (WHERE status IN ('CANCELADA','CANCELANDO')) AS canceladas,
				        COALESCE(SUM(total_cent) FILTER (WHERE status IN ('CANCELADA','CANCELANDO')), 0) AS total_canceladas,
				        COUNT(*) FILTER (WHERE status IN ('FISCAL_PENDENTE','FISCAL_PROCESSANDO','REJEITADA','CONTINGENCIA')) AS pendentes
				   FROM sales s WHERE ${P}`,
				ini, fim,
			),
			tdb.all(
				`SELECT ${diaLocal("criado_em")} AS dia, COUNT(*) AS vendas, SUM(total_cent) AS total
				   FROM sales s WHERE ${P} AND ${ATIVA} GROUP BY dia ORDER BY dia`,
				ini, fim,
			),
			tdb.all(
				`SELECT p.forma, COUNT(DISTINCT p.sale_id) AS vendas, SUM(p.valor_cent - p.troco_cent) AS total
				   FROM sale_payments p JOIN sales s ON s.tenant_id = p.tenant_id AND s.id = p.sale_id
				  WHERE p.tenant_id = ?1 AND s.criado_em >= ?2 AND s.criado_em < ?3 AND s.${ATIVA}
				  GROUP BY p.forma ORDER BY total DESC`,
				ini, fim,
			),
			tdb.all(
				`SELECT COALESCE(u.nome, '—') AS nome, COUNT(*) AS vendas, SUM(s.total_cent) AS total, SUM(s.desconto_cent) AS descontos,
				        (SELECT COUNT(*) FROM sales x WHERE x.tenant_id = ?1 AND x.user_id IS s.user_id AND x.criado_em >= ?2 AND x.criado_em < ?3 AND x.status IN ('CANCELADA','CANCELANDO')) AS canceladas
				   FROM sales s LEFT JOIN users u ON u.tenant_id = s.tenant_id AND u.id = s.user_id
				  WHERE ${P} AND s.${ATIVA}
				  GROUP BY s.user_id ORDER BY total DESC`,
				ini, fim,
			),
			tdb.all(
				`SELECT CAST(strftime('%H', criado_em, '${FUSO}') AS INTEGER) AS hora, COUNT(*) AS vendas, SUM(total_cent) AS total
				   FROM sales s WHERE ${P} AND ${ATIVA} GROUP BY hora ORDER BY hora`,
				ini, fim,
			),
			// Mais vendidos: produto com grade soma todos os tamanhos/cores do modelo
			tdb.all(
				`SELECT COALESCE(MAX(p.grade_nome), i.descricao) AS descricao, i.unidade, SUM(i.qtd_milesimos) AS qtd_milesimos,
				        SUM(ROUND(i.preco_cent * i.qtd_milesimos / 1000.0) - i.desconto_cent) AS total, COUNT(DISTINCT i.sale_id) AS vendas,
				        p.grade_id
				   FROM sale_items i JOIN sales s ON s.tenant_id = i.tenant_id AND s.id = i.sale_id
				   LEFT JOIN products p ON p.tenant_id = i.tenant_id AND p.id = i.product_id
				  WHERE i.tenant_id = ?1 AND s.criado_em >= ?2 AND s.criado_em < ?3 AND s.${ATIVA}
				  GROUP BY COALESCE(p.grade_id, i.product_id, i.descricao) ORDER BY total DESC LIMIT 50`,
				ini, fim,
			),
			// Trocas e devoluções do período, por destino do valor
			tdb.all(
				"SELECT destino, COUNT(*) AS qtd, SUM(total_cent) AS total FROM devolucoes WHERE tenant_id = ?1 AND criado_em >= ?2 AND criado_em < ?3 GROUP BY destino ORDER BY total DESC",
				ini, fim,
			),
			// Vendas de cada tamanho/cor dos modelos com grade (para abrir a tabela no relatório)
			tdb.all(
				`SELECT p.grade_id, p.grade_tam AS tam, p.grade_cor AS cor, p.grade_ordem AS ordem, SUM(i.qtd_milesimos) AS qtd_milesimos,
				        SUM(ROUND(i.preco_cent * i.qtd_milesimos / 1000.0) - i.desconto_cent) AS total
				   FROM sale_items i JOIN sales s ON s.tenant_id = i.tenant_id AND s.id = i.sale_id
				   JOIN products p ON p.tenant_id = i.tenant_id AND p.id = i.product_id
				  WHERE i.tenant_id = ?1 AND s.criado_em >= ?2 AND s.criado_em < ?3 AND s.${ATIVA} AND p.grade_id IS NOT NULL
				  GROUP BY i.product_id`,
				ini, fim,
			),
		]);
		return c.json({ de, ate, resumo, porDia, porForma, porOperador, porHora, produtos, devolucoes, gradeVendas });
	})

	/**
	 * Painel do dono (celular): hoje x ontem até a mesma hora, mês, por hora e forma, mais vendidos,
	 * caixas abertos, últimas vendas e alertas (estoque baixo, notas com problema, fiado a receber).
	 */
	.get("/painel", async (c) => {
		const tdb = c.get("tdb");
		const agora = new Date();
		const hojeLocal = new Date(agora.getTime() - 3 * 3600e3).toISOString().slice(0, 10);
		const [ini] = limites(hojeLocal, hojeLocal);
		const ontemIni = new Date(Date.parse(ini) - 864e5).toISOString();
		const ontemAgora = new Date(agora.getTime() - 864e5).toISOString();
		const [mesIni] = limitesMes(hojeLocal.slice(0, 7));
		const fim = new Date(agora.getTime() + 60e3).toISOString();
		const soma = (de: string, ate: string) =>
			tdb.first<{ vendas: number; total: number; canceladas: number }>(
				`SELECT COUNT(*) FILTER (WHERE ${ATIVA}) AS vendas, COALESCE(SUM(total_cent) FILTER (WHERE ${ATIVA}), 0) AS total,
				        COUNT(*) FILTER (WHERE status IN ('CANCELADA','CANCELANDO')) AS canceladas
				   FROM sales WHERE tenant_id = ?1 AND criado_em >= ?2 AND criado_em < ?3`,
				de, ate,
			);
		const [hoje, ontem, mes, porHora, porForma, produtos, caixas, ultimas, estoque, notas, fiado, validade] = await Promise.all([
			soma(ini, fim),
			soma(ontemIni, ontemAgora),
			soma(mesIni, fim),
			tdb.all<{ hora: number; total: number }>(
				`SELECT CAST(strftime('%H', criado_em, '${FUSO}') AS INTEGER) AS hora, SUM(total_cent) AS total
				   FROM sales WHERE tenant_id = ?1 AND criado_em >= ?2 AND ${ATIVA} GROUP BY hora ORDER BY hora`,
				ini,
			),
			tdb.all<{ forma: string; total: number }>(
				`SELECT p.forma, SUM(p.valor_cent - p.troco_cent) AS total
				   FROM sale_payments p JOIN sales s ON s.tenant_id = p.tenant_id AND s.id = p.sale_id
				  WHERE p.tenant_id = ?1 AND s.criado_em >= ?2 AND s.${ATIVA} GROUP BY p.forma ORDER BY total DESC`,
				ini,
			),
			tdb.all<{ descricao: string; unidade: string; qtd_milesimos: number; total: number }>(
				`SELECT i.descricao, i.unidade, SUM(i.qtd_milesimos) AS qtd_milesimos, SUM(ROUND(i.preco_cent * i.qtd_milesimos / 1000.0) - i.desconto_cent) AS total
				   FROM sale_items i JOIN sales s ON s.tenant_id = i.tenant_id AND s.id = i.sale_id
				  WHERE i.tenant_id = ?1 AND s.criado_em >= ?2 AND s.${ATIVA}
				  GROUP BY COALESCE(i.product_id, i.descricao) ORDER BY total DESC LIMIT 5`,
				ini,
			),
			tdb.all<{ operador: string; aberto_em: string; vendas: number; total: number }>(
				`SELECT u.nome AS operador, cs.aberto_em,
				        (SELECT COUNT(*) FROM sales s WHERE s.tenant_id = cs.tenant_id AND s.session_id = cs.id AND s.${ATIVA}) AS vendas,
				        (SELECT COALESCE(SUM(total_cent), 0) FROM sales s WHERE s.tenant_id = cs.tenant_id AND s.session_id = cs.id AND s.${ATIVA}) AS total
				   FROM cash_sessions cs LEFT JOIN users u ON u.tenant_id = cs.tenant_id AND u.id = cs.user_id
				  WHERE cs.tenant_id = ?1 AND cs.fechado_em IS NULL ORDER BY cs.aberto_em`,
			),
			tdb.all<{ criado_em: string; total_cent: number; status: string; operador: string | null; cliente: string | null; formas: string | null }>(
				`SELECT s.criado_em, s.total_cent, s.status, u.nome AS operador,
				        (SELECT nome FROM customers c WHERE c.tenant_id = s.tenant_id AND c.id = s.customer_id) AS cliente,
				        (SELECT GROUP_CONCAT(p.forma, '+') FROM sale_payments p WHERE p.tenant_id = s.tenant_id AND p.sale_id = s.id) AS formas
				   FROM sales s LEFT JOIN users u ON u.tenant_id = s.tenant_id AND u.id = s.user_id
				  WHERE s.tenant_id = ?1 ORDER BY s.criado_em DESC LIMIT 8`,
			),
			tdb.first<{ baixo: number }>(
				"SELECT COUNT(*) AS baixo FROM products WHERE tenant_id = ?1 AND ativo = 1 AND estoque_milesimos IS NOT NULL AND estoque_milesimos <= COALESCE(estoque_minimo_milesimos, 0)",
			),
			tdb.first<{ rejeitadas: number; pendentes: number }>(
				`SELECT COUNT(*) FILTER (WHERE status = 'REJEITADA') AS rejeitadas,
				        COUNT(*) FILTER (WHERE status IN ('FISCAL_PENDENTE','FISCAL_PROCESSANDO','CONTINGENCIA')) AS pendentes
				   FROM sales WHERE tenant_id = ?1 AND criado_em >= ?2`,
				new Date(agora.getTime() - 7 * 864e5).toISOString(),
			),
			tdb.first<{ clientes: number; total: number }>("SELECT COUNT(*) AS clientes, COALESCE(SUM(saldo_cent), 0) AS total FROM customers WHERE tenant_id = ?1 AND saldo_cent > 0"),
			resumoValidade(tdb),
		]);
		return c.json({ agora: agora.toISOString(), hoje, ontem, mes, porHora, porForma, produtos, caixas, ultimas, alertas: { estoqueBaixo: estoque?.baixo ?? 0, ...notas, fiado, validade } });
	})

	/** Planilha de vendas do período (abre no Excel: separador ; e acentos em UTF-8 com BOM). */
	.get("/vendas.csv", async (c) => {
		const { de, ate } = periodoSchema.parse(c.req.query());
		const [ini, fim] = limites(de, ate);
		const rows = await c.get("tdb").all<{
			criado_em: string; id: string; tipo: string; status: string; total_cent: number; desconto_cent: number; customer_doc: string | null;
			operador: string | null; formas: string | null; numero: number | null; serie: number | null; chave: string | null;
		}>(
			`SELECT s.criado_em, s.id, s.tipo, s.status, s.total_cent, s.desconto_cent, s.customer_doc, u.nome AS operador,
			        (SELECT GROUP_CONCAT(p.forma || ' ' || printf('%.2f', (p.valor_cent - p.troco_cent) / 100.0), ' + ') FROM sale_payments p WHERE p.tenant_id = s.tenant_id AND p.sale_id = s.id) AS formas,
			        f.numero, f.serie, f.chave
			   FROM sales s
			   LEFT JOIN users u ON u.tenant_id = s.tenant_id AND u.id = s.user_id
			   LEFT JOIN fiscal_docs f ON f.tenant_id = s.tenant_id AND f.sale_id = s.id AND f.status IN ('AUTORIZADA','CANCELANDO','CANCELADA')
			  WHERE s.tenant_id = ?1 AND s.criado_em >= ?2 AND s.criado_em < ?3
			  ORDER BY s.criado_em`,
			ini, fim,
		);
		const corpo = csv([
			["Data/hora", "Situação", "Total (R$)", "Desconto (R$)", "Pagamento", "Operador", "CPF/CNPJ", "NFC-e nº", "Série", "Chave de acesso", "ID da venda"],
			...rows.map((r) => [
				brt(r.criado_em), r.status, reais(r.total_cent), reais(r.desconto_cent), r.formas?.replace(/\./g, ",") ?? "", r.operador, r.customer_doc,
				r.numero, r.serie, r.chave ? `'${r.chave}` : null, r.id,
			]),
		]);
		return c.body(corpo, 200, {
			"Content-Type": "text/csv; charset=utf-8",
			"Content-Disposition": `attachment; filename="vendas-${de}-a-${ate}.csv"`,
		});
	})

	/** Notas do mês para o contador: lista + quantas ainda não têm XML guardado. */
	.get("/contador", async (c) => {
		const { mes } = mesSchema.parse(c.req.query());
		const [ini, fim] = limitesMes(mes);
		const notas = await c.get("tdb").all<{
			id: string; numero: number; serie: number; chave: string; status: string; autorizado_em: string; cancelado_em: string | null;
			total_cent: number; customer_doc: string | null; tem_xml: number;
		}>(
			`SELECT f.id, f.numero, f.serie, f.chave, f.status, f.autorizado_em, f.cancelado_em, s.total_cent, s.customer_doc, (f.xml_r2_key IS NOT NULL) AS tem_xml
			   FROM fiscal_docs f JOIN sales s ON s.tenant_id = f.tenant_id AND s.id = f.sale_id
			  WHERE f.tenant_id = ?1 AND f.status IN ('AUTORIZADA','CANCELANDO','CANCELADA') AND f.chave IS NOT NULL
			    AND f.autorizado_em >= ?2 AND f.autorizado_em < ?3
			  ORDER BY f.serie, f.numero`,
			ini, fim,
		);
		return c.json({ mes, notas: notas.map((n) => ({ ...n, autorizado_em: brt(n.autorizado_em), cancelado_em: brt(n.cancelado_em) })) });
	})

	/** Busca na DevNota os XMLs que faltam (em lotes) e guarda no R2. Repita enquanto `faltam` > 0 e `baixados` > 0. */
	.post("/contador/preparar", async (c) => {
		const { mes } = mesSchema.parse(c.req.query());
		const [ini, fim] = limitesMes(mes);
		const { tenantId } = c.get("auth");
		const r = await c.env.TENANT.get(c.env.TENANT.idFromName(tenantId)).baixarXmls(tenantId, ini, fim);
		return c.json(r);
	})

	/**
	 * XMLs guardados do mês, em páginas de 100. O ZIP é montado no navegador
	 * (o plano gratuito limita o processamento por requisição no servidor).
	 */
	.get("/contador/xmls", async (c) => {
		const { mes } = mesSchema.parse(c.req.query());
		const pagina = Math.max(0, Number(c.req.query("pagina") ?? 0) | 0);
		const [ini, fim] = limitesMes(mes);
		const docs = await c.get("tdb").all<{ chave: string; status: string; xml_r2_key: string }>(
			`SELECT chave, status, xml_r2_key FROM fiscal_docs
			  WHERE tenant_id = ?1 AND status IN ('AUTORIZADA','CANCELANDO','CANCELADA') AND xml_r2_key IS NOT NULL
			    AND autorizado_em >= ?2 AND autorizado_em < ?3
			  ORDER BY serie, numero LIMIT 101 OFFSET ?4`,
			ini, fim, pagina * 100,
		);
		const { tenantId } = c.get("auth");
		const arquivos = await Promise.all(
			docs.slice(0, 100).map(async (d) => {
				// A chave do R2 sempre começa pelo tenant: nunca lê arquivo de outra loja.
				if (!d.xml_r2_key.startsWith(`${tenantId}/`)) return null;
				const o = await c.env.FILES.get(d.xml_r2_key);
				return o ? { chave: d.chave, cancelada: d.status !== "AUTORIZADA", xml: await o.text() } : null;
			}),
		);
		return c.json({ arquivos: arquivos.filter(Boolean), proxima: docs.length > 100 ? pagina + 1 : null });
	});
