import { Hono, type Context } from "hono";
import { HTTPException } from "hono/http-exception";
import { z } from "zod";
import { uuid } from "../lib/crypto";
import { sqlCustoMedio } from "../lib/compras";
import { modulosDaLoja } from "../lib/modulos";
import { nfeDadosSchema } from "../lib/nfe";
import { requireGerente } from "../middleware/auth";
import type { AppEnv } from "../types";
import { rascunhoNfe } from "./nfe";
import { brt, csv, limites, periodoSchema, reais } from "./relatorios";

/**
 * Filiais, Fase 3: transferência de estoque entre lojas do mesmo grupo.
 *
 * - A loja que envia baixa o estoque na hora (stock_moves TRANSFERENCIA, negativo) e a transferência fica ENVIADA.
 * - A loja que recebe confere as quantidades e dá entrada (custo médio pelo custo da loja que envia).
 *   O produto é achado pelo vínculo com a matriz (Fase 2), pelo código de barras ou pelo código interno;
 *   se não existir, é criado com os dados do produto enviado.
 * - Enquanto ENVIADA, quem enviou pode cancelar (o estoque volta). NF-e de transferência (CFOP 5152 no mesmo
 *   estado, 6152 em outro) é opcional: vira um rascunho no adicional Notas da loja que envia, sem baixar estoque de novo.
 *
 * A tabela é da loja que envia (tenant_id); a loja que recebe lê pelas consultas com destino_tenant_id da sessão.
 */

type Transf = { tenant_id: string; id: string; grupo_id: string; destino_tenant_id: string; status: string; nfe_id: string | null };

async function grupoDaSessao(c: Context<AppEnv>) {
	const g = await c.env.DB.prepare("SELECT grupo_id FROM tenants WHERE id = ?1").bind(c.get("auth").tenantId).first<{ grupo_id: string | null }>();
	if (!g?.grupo_id) throw new HTTPException(409, { message: "Esta loja não está num grupo de lojas: a transferência é entre lojas do mesmo grupo (engrenagem › Filiais e grupo de lojas)." });
	return g.grupo_id;
}

/** Transferência em que a loja da sessão é a que envia ou a que recebe. */
async function acharTransf(c: Context<AppEnv>, id: string) {
	const t = await c.env.DB.prepare("SELECT tenant_id, id, grupo_id, destino_tenant_id, status, nfe_id FROM transferencias WHERE id = ?1 AND (tenant_id = ?2 OR destino_tenant_id = ?2)")
		.bind(id, c.get("auth").tenantId)
		.first<Transf>();
	if (!t) throw new HTTPException(404, { message: "Transferência não encontrada" });
	return t;
}

const so = (s: string | null | undefined) => (s ?? "").replace(/\D/g, "");

const novaSchema = z.object({
	destinoId: z.string().uuid(),
	observacao: z.string().trim().max(500).nullish(),
	itens: z.array(z.object({ productId: z.string().min(1).max(64), qtdMilesimos: z.number().int().positive().max(1_000_000_000) })).min(1, "Inclua pelo menos um produto").max(300),
	/** Cria o rascunho da NF-e de transferência (adicional Notas da loja que envia). */
	nfe: z.boolean().default(false),
});

/**
 * Filtro do relatório: só esta loja (enviadas e recebidas) ou, para a matriz, a rede inteira.
 * Período pela data do envio (dias de Brasília).
 */
async function filtroRelatorio(c: Context<AppEnv>) {
	const q = periodoSchema.parse(c.req.query());
	const [ini, fim] = limites(q.de, q.ate);
	const me = c.get("auth").tenantId;
	const g = await c.env.DB.prepare("SELECT t.grupo_id, g.matriz_tenant_id FROM tenants t LEFT JOIN grupos g ON g.id = t.grupo_id WHERE t.id = ?1")
		.bind(me)
		.first<{ grupo_id: string | null; matriz_tenant_id: string | null }>();
	const podeRede = !!g?.grupo_id && g.matriz_tenant_id === me;
	const rede = podeRede && c.req.query("escopo") === "rede";
	return {
		de: q.de, ate: q.ate, podeRede, rede,
		where: rede ? "t.grupo_id = ?1 AND t.criado_em >= ?2 AND t.criado_em < ?3" : "(t.tenant_id = ?1 OR t.destino_tenant_id = ?1) AND t.criado_em >= ?2 AND t.criado_em < ?3",
		params: [rede ? g!.grupo_id! : me, ini, fim],
	};
}

const NOME_LOJA = (a: string) => `COALESCE(${a}.nome_fantasia, ${a}.razao_social)`;
/** Diferença do item em milésimos (recebido − enviado): negativo = faltou, positivo = sobrou. */
const DIF = "(COALESCE(i.recebido_milesimos, i.qtd_milesimos) - i.qtd_milesimos)";
const STATUS_CSV: Record<string, string> = { ENVIADA: "A receber", RECEBIDA: "Recebida", RECEBIDA_DIFERENCA: "Recebida com diferença", CANCELADA: "Cancelada" };

export const transferenciasRoutes = new Hono<AppEnv>()
	.use("*", requireGerente)

	/** Relatório de transferências e diferenças: ?de=&ate= (AAAA-MM-DD) &escopo=rede (só a matriz). */
	.get("/relatorio", async (c) => {
		const f = await filtroRelatorio(c);
		const db = c.env.DB;
		const me = c.get("auth").tenantId;
		const nao = "t.status <> 'CANCELADA'";
		const [resumo, rotas, diferencas, aCaminho] = await Promise.all([
			db.prepare(
				`SELECT COUNT(*) AS total,
				        SUM(t.status = 'CANCELADA') AS canceladas,
				        SUM(t.status = 'ENVIADA') AS a_caminho, COALESCE(SUM(CASE WHEN t.status = 'ENVIADA' THEN t.total_cent END), 0) AS a_caminho_cent,
				        SUM(t.status = 'RECEBIDA_DIFERENCA') AS com_diferenca,
				        SUM(${nao} AND t.tenant_id = ?4) AS enviadas, COALESCE(SUM(CASE WHEN ${nao} AND t.tenant_id = ?4 THEN t.total_cent END), 0) AS enviadas_cent,
				        SUM(${nao} AND t.destino_tenant_id = ?4) AS recebidas, COALESCE(SUM(CASE WHEN ${nao} AND t.destino_tenant_id = ?4 THEN t.total_cent END), 0) AS recebidas_cent,
				        COALESCE(SUM(CASE WHEN ${nao} THEN t.total_cent END), 0) AS movimentado_cent
				   FROM transferencias t WHERE ${f.where}`,
			).bind(...f.params, me).first<Record<string, number | null>>(),
			db.prepare(
				`SELECT t.tenant_id AS origem_id, t.destino_tenant_id AS destino_id, ${NOME_LOJA("o")} AS origem, ${NOME_LOJA("d")} AS destino,
				        COUNT(*) AS transferencias, COALESCE(SUM(t.total_cent), 0) AS valor_cent,
				        SUM(t.status = 'RECEBIDA_DIFERENCA') AS com_diferenca, SUM(t.status = 'ENVIADA') AS a_caminho,
				        COALESCE((SELECT SUM(ROUND(${DIF} * i.custo_cent / 1000.0)) FROM transferencia_itens i JOIN transferencias t2 ON t2.tenant_id = i.tenant_id AND t2.id = i.transferencia_id
				                   WHERE t2.tenant_id = t.tenant_id AND t2.destino_tenant_id = t.destino_tenant_id AND t2.status = 'RECEBIDA_DIFERENCA'
				                     AND t2.criado_em >= ?2 AND t2.criado_em < ?3), 0) AS diferenca_cent
				   FROM transferencias t JOIN tenants o ON o.id = t.tenant_id JOIN tenants d ON d.id = t.destino_tenant_id
				  WHERE ${f.where} AND ${nao}
				  GROUP BY t.tenant_id, t.destino_tenant_id ORDER BY valor_cent DESC`,
			).bind(...f.params).all(),
			db.prepare(
				`SELECT t.id, t.criado_em, t.recebido_em, ${NOME_LOJA("o")} AS origem, ${NOME_LOJA("d")} AS destino, i.descricao, i.codigo, i.ean, i.unidade,
				        i.qtd_milesimos, i.recebido_milesimos, ${DIF} AS dif_milesimos, i.custo_cent, ROUND(${DIF} * i.custo_cent / 1000.0) AS dif_cent,
				        u.nome AS conferido_por
				   FROM transferencias t JOIN transferencia_itens i ON i.tenant_id = t.tenant_id AND i.transferencia_id = t.id
				   JOIN tenants o ON o.id = t.tenant_id JOIN tenants d ON d.id = t.destino_tenant_id
				   LEFT JOIN users u ON u.id = t.recebido_por
				  WHERE ${f.where} AND t.status = 'RECEBIDA_DIFERENCA' AND i.recebido_milesimos IS NOT NULL AND i.recebido_milesimos <> i.qtd_milesimos
				  ORDER BY t.criado_em DESC, i.seq LIMIT 500`,
			).bind(...f.params).all(),
			db.prepare(
				`SELECT t.id, t.criado_em, ${NOME_LOJA("o")} AS origem, ${NOME_LOJA("d")} AS destino, t.total_cent,
				        CAST(julianday('now') - julianday(t.criado_em) AS INTEGER) AS dias
				   FROM transferencias t JOIN tenants o ON o.id = t.tenant_id JOIN tenants d ON d.id = t.destino_tenant_id
				  WHERE ${f.where} AND t.status = 'ENVIADA' ORDER BY t.criado_em LIMIT 100`,
			).bind(...f.params).all(),
		]);
		const difs = diferencas.results as { dif_cent: number }[];
		return c.json({
			de: f.de, ate: f.ate, podeRede: f.podeRede, rede: f.rede,
			resumo: {
				...resumo,
				faltou_cent: difs.reduce((a, d) => a + Math.min(d.dif_cent, 0), 0),
				sobrou_cent: difs.reduce((a, d) => a + Math.max(d.dif_cent, 0), 0),
			},
			rotas: rotas.results, diferencas: difs, aCaminho: aCaminho.results,
		});
	})

	/** Planilha item a item das transferências do período (mesmo filtro do relatório). */
	.get("/relatorio.csv", async (c) => {
		const f = await filtroRelatorio(c);
		const { results } = await c.env.DB.prepare(
			`SELECT t.id, t.criado_em, t.recebido_em, t.status, ${NOME_LOJA("o")} AS origem, ${NOME_LOJA("d")} AS destino, i.descricao, i.codigo, i.ean, i.unidade,
			        i.qtd_milesimos, i.recebido_milesimos, i.custo_cent
			   FROM transferencias t JOIN transferencia_itens i ON i.tenant_id = t.tenant_id AND i.transferencia_id = t.id
			   JOIN tenants o ON o.id = t.tenant_id JOIN tenants d ON d.id = t.destino_tenant_id
			  WHERE ${f.where} ORDER BY t.criado_em, i.seq`,
		)
			.bind(...f.params)
			.all<{ id: string; criado_em: string; recebido_em: string | null; status: string; origem: string; destino: string; descricao: string; codigo: string | null; ean: string | null; unidade: string; qtd_milesimos: number; recebido_milesimos: number | null; custo_cent: number }>();
		const q = (m: number | null) => (m == null ? null : (m / 1000).toLocaleString("pt-BR", { maximumFractionDigits: 3, useGrouping: false }));
		const corpo = csv([
			["Enviada em", "Recebida em", "Situação", "Loja que enviou", "Loja que recebeu", "Produto", "Código", "Código de barras", "Unidade",
				"Enviado", "Conferido", "Diferença", "Custo unit. (R$)", "Valor enviado (R$)", "Valor da diferença (R$)", "ID da transferência"],
			...results.map((r) => {
				const dif = r.recebido_milesimos == null ? null : r.recebido_milesimos - r.qtd_milesimos;
				return [
					brt(r.criado_em), brt(r.recebido_em), STATUS_CSV[r.status] ?? r.status, r.origem, r.destino, r.descricao, r.codigo, r.ean ? `'${r.ean}` : null, r.unidade,
					q(r.qtd_milesimos), q(r.recebido_milesimos), q(dif), reais(r.custo_cent), reais(Math.round((r.qtd_milesimos * r.custo_cent) / 1000)),
					dif == null ? null : reais(Math.round((dif * r.custo_cent) / 1000)), r.id,
				];
			}),
		]);
		return c.body(corpo, 200, {
			"Content-Type": "text/csv; charset=utf-8",
			"Content-Disposition": `attachment; filename="transferencias-${f.de}-a-${f.ate}${f.rede ? "-rede" : ""}.csv"`,
		});
	})

	/** Enviadas e recebidas por esta loja (e as lojas do grupo para escolher o destino). */
	.get("/", async (c) => {
		const db = c.env.DB;
		const me = c.get("auth").tenantId;
		const g = await db.prepare("SELECT grupo_id FROM tenants WHERE id = ?1").bind(me).first<{ grupo_id: string | null }>();
		if (!g?.grupo_id) return c.json({ grupo: false, lojas: [], enviadas: [], recebidas: [] });
		const sel = `SELECT t.tenant_id AS origem_id, t.id, t.destino_tenant_id AS destino_id, t.status, t.observacao, t.total_cent, t.nfe_id, t.criado_em, t.recebido_em, t.cancelado_em,
		                    COALESCE(o.nome_fantasia, o.razao_social) AS origem, COALESCE(d.nome_fantasia, d.razao_social) AS destino,
		                    (SELECT COUNT(*) FROM transferencia_itens i WHERE i.tenant_id = t.tenant_id AND i.transferencia_id = t.id) AS itens,
		                    (SELECT n.status FROM nfe_docs n WHERE n.tenant_id = t.tenant_id AND n.id = t.nfe_id) AS nfe_status
		               FROM transferencias t JOIN tenants o ON o.id = t.tenant_id JOIN tenants d ON d.id = t.destino_tenant_id`;
		const [lojas, enviadas, recebidas] = await Promise.all([
			db.prepare("SELECT id, COALESCE(nome_fantasia, razao_social) AS nome, uf FROM tenants WHERE grupo_id = ?1 AND ativo = 1 AND id <> ?2 ORDER BY nome").bind(g.grupo_id, me).all(),
			db.prepare(`${sel} WHERE t.tenant_id = ?1 ORDER BY t.criado_em DESC LIMIT 100`).bind(me).all(),
			db.prepare(`${sel} WHERE t.destino_tenant_id = ?1 ORDER BY (t.status = 'ENVIADA') DESC, t.criado_em DESC LIMIT 100`).bind(me).all(),
		]);
		return c.json({ grupo: true, lojas: lojas.results, enviadas: enviadas.results, recebidas: recebidas.results });
	})

	.get("/:id", async (c) => {
		const t = await acharTransf(c, c.req.param("id"));
		const { results } = await c.env.DB.prepare(
			"SELECT seq, product_id, descricao, codigo, ean, unidade, qtd_milesimos, custo_cent, recebido_milesimos FROM transferencia_itens WHERE tenant_id = ?1 AND transferencia_id = ?2 ORDER BY seq",
		)
			.bind(t.tenant_id, t.id)
			.all();
		return c.json({ transferencia: { ...t, souOrigem: t.tenant_id === c.get("auth").tenantId }, itens: results });
	})

	/** Envia: baixa o estoque desta loja e deixa a transferência esperando a outra loja conferir. */
	.post("/", async (c) => {
		const d = novaSchema.parse(await c.req.json());
		const db = c.env.DB;
		const tdb = c.get("tdb");
		const { tenantId, userId } = c.get("auth");
		const grupoId = await grupoDaSessao(c);
		if (d.destinoId === tenantId) throw new HTTPException(409, { message: "Escolha outra loja como destino" });
		const destino = await db
			.prepare("SELECT id, cnpj, razao_social, ie, uf, cep, logradouro, numero, complemento, bairro, municipio, codigo_ibge, telefone FROM tenants WHERE id = ?1 AND grupo_id = ?2 AND ativo = 1")
			.bind(d.destinoId, grupoId)
			.first<Record<string, string | null>>();
		if (!destino) throw new HTTPException(404, { message: "A loja de destino não está no grupo" });
		if (new Set(d.itens.map((i) => i.productId)).size !== d.itens.length) throw new HTTPException(409, { message: "Produto repetido na lista: some as quantidades numa linha só" });

		const prods = await tdb.all<{ id: string; descricao: string; codigo: string | null; ean: string | null; unidade: string; custo_cent: number | null; preco_cent: number; estoque_milesimos: number | null; servico: number }>(
			"SELECT id, descricao, codigo, ean, unidade, custo_cent, preco_cent, estoque_milesimos, servico FROM products WHERE tenant_id = ?1 AND ativo = 1 AND id IN (SELECT value FROM json_each(?2))",
			JSON.stringify(d.itens.map((i) => i.productId)),
		);
		const porId = new Map(prods.map((p) => [p.id, p]));
		for (const i of d.itens) {
			const p = porId.get(i.productId);
			if (!p || p.servico) throw new HTTPException(409, { message: "Produto da lista não encontrado nesta loja (foi excluído?)" });
		}
		if (d.nfe && !(await modulosDaLoja(db, tenantId)).includes("NOTAS")) {
			throw new HTTPException(409, { message: "A NF-e de transferência precisa do adicional Notas nesta loja. Envie sem a nota ou contrate o adicional." });
		}

		const id = uuid();
		const itens = d.itens.map((i, k) => {
			const p = porId.get(i.productId)!;
			return { seq: k + 1, p, qtd: i.qtdMilesimos, custo: p.custo_cent ?? 0 };
		});
		const total = itens.reduce((a, i) => a + Math.round((i.custo * i.qtd) / 1000), 0);
		await tdb.batch([
			tdb.prepare(
				"INSERT INTO transferencias (tenant_id, id, grupo_id, destino_tenant_id, status, observacao, total_cent, criado_por) VALUES (?1, ?2, ?3, ?4, 'ENVIADA', ?5, ?6, ?7)",
				id, grupoId, d.destinoId, d.observacao || null, total, userId,
			),
			...itens.flatMap((i) => [
				tdb.prepare(
					`INSERT INTO transferencia_itens (tenant_id, transferencia_id, seq, product_id, descricao, codigo, ean, unidade, qtd_milesimos, custo_cent)
					 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10)`,
					id, i.seq, i.p.id, i.p.descricao, i.p.codigo, i.p.ean, i.p.unidade, i.qtd, i.custo,
				),
				tdb.prepare(
					"UPDATE products SET estoque_milesimos = estoque_milesimos - ?3, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE tenant_id = ?1 AND id = ?2 AND estoque_milesimos IS NOT NULL",
					i.p.id, i.qtd,
				),
				tdb.prepare(
					"INSERT INTO stock_moves (tenant_id, id, product_id, tipo, qtd_milesimos, ref, motivo, user_id) VALUES (?1, ?2, ?3, 'TRANSFERENCIA', ?4, ?5, ?6, ?7)",
					uuid(), i.p.id, -i.qtd, id, `Transferência para ${destino.razao_social}`, userId,
				),
			]),
			tdb.prepare("INSERT INTO audit_log (tenant_id, id, user_id, acao, alvo, dados_json) VALUES (?1, ?2, ?3, 'TRANSFERENCIA_ENVIADA', ?4, ?5)", uuid(), userId, id, JSON.stringify({ destino: d.destinoId, itens: itens.length, total })),
		]);

		let nfeId: string | null = null;
		let avisoNfe: string | null = null;
		if (d.nfe) {
			const origem = await tdb.tenant<{ uf: string }>("uf");
			const outroEstado = (destino.uf ?? "").toUpperCase() !== (origem?.uf ?? "").toUpperCase();
			try {
				const dados = nfeDadosSchema.parse({
					natureza: "TRANSFERENCIA DE MERCADORIA",
					consumidorFinal: false,
					presenca: "OUTROS",
					cfop: outroEstado ? "6152" : "5152",
					destinatario: {
						documento: so(destino.cnpj), nome: (destino.razao_social ?? "").slice(0, 60), contribuinte: destino.ie ? "CONTRIBUINTE" : "ISENTO", ie: destino.ie ? so(destino.ie) : null,
						telefone: destino.telefone, cep: destino.cep ?? "", logradouro: destino.logradouro ?? "", numero: destino.numero ?? "", complemento: destino.complemento,
						bairro: destino.bairro ?? "", municipio: destino.municipio ?? "", codigoIbge: destino.codigo_ibge ?? "", uf: destino.uf ?? "",
					},
					// valor pelo custo; sem custo cadastrado, pelo preço de venda (a SEFAZ não aceita item zerado)
					itens: itens.map((i) => ({ productId: i.p.id, quantidade: i.qtd / 1000, precoCent: i.custo || i.p.preco_cent, descontoCent: 0 })),
					pagamento: { tipo: "SEM_PAGAMENTO", forma: "SEM_PAGAMENTO", parcelas: [] },
					baixarEstoque: false,
					lancarFinanceiro: false,
					informacoes: `Transferência de mercadoria entre estabelecimentos do mesmo grupo (PDV SigaExpress, ref. ${id.slice(0, 8)}).${d.observacao ? ` ${d.observacao}` : ""}`.slice(0, 2000),
				});
				nfeId = await rascunhoNfe(tdb, dados, userId);
				await tdb.run("UPDATE transferencias SET nfe_id = ?3 WHERE tenant_id = ?1 AND id = ?2", id, nfeId);
				if (!destino.logradouro || !destino.codigo_ibge) avisoNfe = "O endereço fiscal da loja de destino está incompleto: complete no rascunho da NF-e antes de emitir.";
			} catch (e) {
				avisoNfe = `A transferência foi feita, mas o rascunho da NF-e não foi criado (${(e as Error).message}). Crie a nota em Faturamento › Notas fiscais.`;
			}
		}
		return c.json({ id, nfeId, avisoNfe }, 201);
	})

	/**
	 * A loja que recebe confere e dá entrada. Sem `itens`, recebe tudo o que foi enviado.
	 * Quantidade conferida menor que a enviada fica registrada como diferença (o que faltou não volta sozinho).
	 */
	.post("/:id/receber", async (c) => {
		const b = z
			.object({ itens: z.array(z.object({ seq: z.number().int().positive(), recebidoMilesimos: z.number().int().min(0).max(1_000_000_000) })).max(300).optional() })
			.parse(await c.req.json().catch(() => ({})));
		const db = c.env.DB;
		const tdb = c.get("tdb");
		const { tenantId, userId } = c.get("auth");
		const t = await acharTransf(c, c.req.param("id"));
		if (t.destino_tenant_id !== tenantId) throw new HTTPException(403, { message: "Só a loja de destino confere o recebimento" });
		if (t.status !== "ENVIADA") throw new HTTPException(409, { message: "Esta transferência já foi recebida ou cancelada" });

		const { results: itens } = await db
			.prepare("SELECT seq, product_id, descricao, codigo, ean, unidade, qtd_milesimos, custo_cent FROM transferencia_itens WHERE tenant_id = ?1 AND transferencia_id = ?2 ORDER BY seq")
			.bind(t.tenant_id, t.id)
			.all<{ seq: number; product_id: string; descricao: string; codigo: string | null; ean: string | null; unidade: string; qtd_milesimos: number; custo_cent: number }>();
		const conferido = new Map((b.itens ?? []).map((i) => [i.seq, i.recebidoMilesimos]));
		// produto enviado (para criar igual, se a loja não tiver) e produto desta loja que corresponde
		const { results: origens } = await db
			.prepare(
				"SELECT id, origem_id, ncm, cest, preco_cent, grade_id, grade_nome, grade_tam, grade_cor, grade_ordem FROM products WHERE tenant_id = ?1 AND id IN (SELECT value FROM json_each(?2))",
			)
			.bind(t.tenant_id, JSON.stringify(itens.map((i) => i.product_id)))
			.all<{ id: string; origem_id: string | null; ncm: string; cest: string | null; preco_cent: number; grade_id: string | null; grade_nome: string | null; grade_tam: string | null; grade_cor: string | null; grade_ordem: number | null }>();
		const origemDe = new Map(origens.map((o) => [o.id, o]));
		const locais = await tdb.all<{ id: string; origem_id: string | null; ean: string | null; codigo: string | null; ativo: number }>(
			`SELECT id, origem_id, ean, codigo, ativo FROM products WHERE tenant_id = ?1 AND servico = 0 AND (
			   origem_id IN (SELECT value FROM json_each(?2)) OR id IN (SELECT value FROM json_each(?2))
			   OR ean IN (SELECT value FROM json_each(?3)) OR codigo IN (SELECT value FROM json_each(?4)))`,
			JSON.stringify([...itens.map((i) => i.product_id), ...origens.map((o) => o.origem_id).filter(Boolean)]),
			JSON.stringify(itens.map((i) => i.ean).filter(Boolean)),
			JSON.stringify(itens.map((i) => i.codigo).filter(Boolean)),
		);
		const perfilPadrao = await tdb.first<{ id: string }>("SELECT id FROM fiscal_profiles WHERE tenant_id = ?1 AND padrao = 1 LIMIT 1");

		const stmts: D1PreparedStatement[] = [];
		const destinoDe: { seq: number; productId: string; recebido: number }[] = [];
		let diferenca = false;
		for (const i of itens) {
			const recebido = conferido.has(i.seq) ? conferido.get(i.seq)! : i.qtd_milesimos;
			if (recebido !== i.qtd_milesimos) diferenca = true;
			const o = origemDe.get(i.product_id);
			// 1) mesmo produto da matriz (Fase 2): o enviado veio da matriz, ou esta loja recebe dele; 2) código de barras; 3) código interno
			const alvo =
				locais.find((l) => l.origem_id && (l.origem_id === i.product_id || l.origem_id === o?.origem_id)) ??
				locais.find((l) => o?.origem_id && l.id === o.origem_id) ??
				(i.ean ? locais.find((l) => l.ean === i.ean) : undefined) ??
				(i.codigo ? locais.find((l) => l.codigo === i.codigo) : undefined);
			let productId = alvo?.id;
			if (!productId) {
				productId = uuid();
				stmts.push(
					tdb.prepare(
						`INSERT INTO products (tenant_id, id, codigo, ean, descricao, preco_cent, unidade, ncm, cest, fiscal_profile_id, estoque_milesimos, custo_cent,
						                       grade_id, grade_nome, grade_tam, grade_cor, grade_ordem)
						 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, 0, NULL, ?11, ?12, ?13, ?14, ?15)`,
						productId, i.codigo, i.ean, i.descricao, o?.preco_cent ?? 0, i.unidade, o?.ncm ?? "00000000", o?.cest ?? null, perfilPadrao?.id ?? null,
						o?.grade_id ?? null, o?.grade_nome ?? null, o?.grade_tam ?? null, o?.grade_cor ?? null, o?.grade_ordem ?? null,
					),
				);
			} else if (alvo && !alvo.ativo) {
				stmts.push(tdb.prepare("UPDATE products SET ativo = 1 WHERE tenant_id = ?1 AND id = ?2", productId));
			}
			destinoDe.push({ seq: i.seq, productId, recebido });
			if (recebido > 0) {
				stmts.push(
					// custo médio pelo custo da loja que envia; sem custo lá, só soma o estoque
					i.custo_cent
						? tdb.prepare(
								`UPDATE products SET custo_cent = ${sqlCustoMedio("?3", "?4")}, estoque_milesimos = COALESCE(estoque_milesimos, 0) + ?3,
								        updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')
								  WHERE tenant_id = ?1 AND id = ?2`,
								productId, recebido, i.custo_cent,
							)
						: tdb.prepare(
								"UPDATE products SET estoque_milesimos = COALESCE(estoque_milesimos, 0) + ?3, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE tenant_id = ?1 AND id = ?2",
								productId, recebido,
							),
					tdb.prepare(
						"INSERT INTO stock_moves (tenant_id, id, product_id, tipo, qtd_milesimos, ref, motivo, user_id) VALUES (?1, ?2, ?3, 'TRANSFERENCIA', ?4, ?5, 'Transferência recebida', ?6)",
						uuid(), productId, recebido, t.id, userId,
					),
				);
			}
		}
		const status = diferenca ? "RECEBIDA_DIFERENCA" : "RECEBIDA";
		// a tabela é da loja que envia: grava a conferência pelo D1 direto, preso a esta transferência e a este destino
		const marcar = db
			.prepare(
				"UPDATE transferencias SET status = ?4, recebido_por = ?5, recebido_em = strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE tenant_id = ?1 AND id = ?2 AND destino_tenant_id = ?3 AND status = 'ENVIADA'",
			)
			.bind(t.tenant_id, t.id, tenantId, status, userId);
		// primeiro "pega" a transferência (só uma conferência passa); se o resto falhar, ela volta a ENVIADA
		if (!(await marcar.run()).meta.changes) throw new HTTPException(409, { message: "Esta transferência acabou de ser recebida ou cancelada" });
		await db.batch([
			...stmts,
			...destinoDe.map((x) =>
				db
					.prepare("UPDATE transferencia_itens SET recebido_milesimos = ?4, destino_product_id = ?5 WHERE tenant_id = ?1 AND transferencia_id = ?2 AND seq = ?3")
					.bind(t.tenant_id, t.id, x.seq, x.recebido, x.productId),
			),
			tdb.prepare("INSERT INTO audit_log (tenant_id, id, user_id, acao, alvo, dados_json) VALUES (?1, ?2, ?3, 'TRANSFERENCIA_RECEBIDA', ?4, ?5)", uuid(), userId, t.id, JSON.stringify({ origem: t.tenant_id, status })),
		]).catch(async (e) => {
			await db.prepare("UPDATE transferencias SET status = 'ENVIADA', recebido_por = NULL, recebido_em = NULL WHERE tenant_id = ?1 AND id = ?2").bind(t.tenant_id, t.id).run();
			throw e;
		});
		return c.json({ ok: true, status });
	})

	/** Quem enviou cancela enquanto a outra loja não conferiu: o estoque volta. */
	.post("/:id/cancelar", async (c) => {
		const db = c.env.DB;
		const tdb = c.get("tdb");
		const { tenantId, userId } = c.get("auth");
		const t = await acharTransf(c, c.req.param("id"));
		if (t.tenant_id !== tenantId) throw new HTTPException(403, { message: "Só a loja que enviou pode cancelar" });
		if (t.status !== "ENVIADA") throw new HTTPException(409, { message: "Só dá para cancelar antes de a outra loja conferir o recebimento" });
		if (t.nfe_id) {
			const n = await tdb.first<{ status: string }>("SELECT status FROM nfe_docs WHERE tenant_id = ?1 AND id = ?2", t.nfe_id);
			if (n && ["AUTORIZADA", "PROCESSANDO", "CANCELANDO"].includes(n.status)) {
				throw new HTTPException(409, { message: "A NF-e desta transferência já foi emitida: cancele a nota em Faturamento › Notas fiscais antes de cancelar a transferência." });
			}
		}
		const itens = await tdb.all<{ product_id: string; qtd_milesimos: number }>(
			"SELECT product_id, qtd_milesimos FROM transferencia_itens WHERE tenant_id = ?1 AND transferencia_id = ?2", t.id,
		);
		const pegou = await tdb.run("UPDATE transferencias SET status = 'CANCELADA', cancelado_em = strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE tenant_id = ?1 AND id = ?2 AND status = 'ENVIADA'", t.id);
		if (!pegou.meta.changes) throw new HTTPException(409, { message: "Esta transferência acabou de ser recebida" });
		await db.batch([
			...itens.flatMap((i) => [
				tdb.prepare(
					"UPDATE products SET estoque_milesimos = estoque_milesimos + ?3, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE tenant_id = ?1 AND id = ?2 AND estoque_milesimos IS NOT NULL",
					i.product_id, i.qtd_milesimos,
				),
				tdb.prepare(
					"INSERT INTO stock_moves (tenant_id, id, product_id, tipo, qtd_milesimos, ref, motivo, user_id) VALUES (?1, ?2, ?3, 'TRANSFERENCIA', ?4, ?5, 'Transferência cancelada', ?6)",
					uuid(), i.product_id, i.qtd_milesimos, t.id, userId,
				),
			]),
			...(t.nfe_id ? [tdb.prepare("UPDATE nfe_docs SET status = 'DESCARTADA' WHERE tenant_id = ?1 AND id = ?2 AND status IN ('RASCUNHO','REJEITADA')", t.nfe_id)] : []),
			tdb.prepare("INSERT INTO audit_log (tenant_id, id, user_id, acao, alvo) VALUES (?1, ?2, ?3, 'TRANSFERENCIA_CANCELADA', ?4)", uuid(), userId, t.id),
		]).catch(async (e) => {
			await tdb.run("UPDATE transferencias SET status = 'ENVIADA', cancelado_em = NULL WHERE tenant_id = ?1 AND id = ?2", t.id);
			throw e;
		});
		return c.json({ ok: true });
	});
