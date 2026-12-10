import { Hono } from "hono";
import { HTTPException } from "hono/http-exception";
import { z } from "zod";
import type { AppEnv } from "../types";
import { requireGerente } from "../middleware/auth";
import { requireModulo } from "../lib/modulos";
import { uuid } from "../lib/crypto";
import type { TenantDb } from "../lib/tenant-db";
import { emAberto, repartir, SERVICO_MAX_BP, SERVICO_MIN_BP } from "../lib/comandas";

/**
 * Adicional Mesas e comandas (Fase 1). Qualquer operador abre a comanda (nº do cartão ou da mesa)
 * e lança itens; no caixa ela é carregada (fica NO_CAIXA, sem receber itens) e fecha junto com a
 * venda (POST /sales/sync com comandaId). Precisa de internet: o caixa continua vendendo sem ela.
 */

interface ComandaRow {
	id: string; numero: number; nome: string | null; status: "ABERTA" | "NO_CAIXA" | "FECHADA" | "CANCELADA";
	aberta_por: string | null; aberta_em: string; no_caixa_em: string | null; sale_id: string | null; fechada_em: string | null; cancel_motivo: string | null;
}
interface ItemRow {
	seq: number; product_id: string; descricao: string; unidade: string; qtd_milesimos: number; preco_cent: number; obs: string | null;
	user_id: string | null; user_nome: string | null; criado_em: string; cancelado_em: string | null; cancelado_por: string | null; pago_milesimos: number;
	preparo: string | null; pronto_em: string | null; entregue_em: string | null;
}

const agora = () => new Date().toISOString();
const MSG_NO_CAIXA = "Esta comanda está sendo fechada no caixa. Peça ao caixa para devolvê-la (Esc) antes de lançar mais itens.";
/** Valor do que ainda falta pagar do item (o que foi pago em pagamento parcial sai da conta). */
const totalItem = (i: Pick<ItemRow, "qtd_milesimos" | "preco_cent" | "pago_milesimos">) => Math.round((i.preco_cent * emAberto(i)) / 1000);
/** SQL: valor em aberto do item i. */
const EM_ABERTO_SQL = "ROUND(i.preco_cent * MAX(i.qtd_milesimos - i.pago_milesimos, 0) / 1000.0)";

/** Taxa de serviço da loja (null = desligada) e o produto que sai na venda. */
export async function servicoDaLoja(tdb: TenantDb) {
	const t = await tdb.tenant<{ servico_bp: number | null; servico_product_id: string | null }>("servico_bp, servico_product_id");
	if (!t?.servico_bp || !t.servico_product_id) return null;
	const p = await tdb.first<{ id: string }>("SELECT id FROM products WHERE tenant_id = ?1 AND id = ?2 AND ativo = 1", t.servico_product_id);
	return p ? { bp: t.servico_bp, productId: p.id } : null;
}

async function carregar(tdb: TenantDb, id: string) {
	const c = await tdb.first<ComandaRow>("SELECT * FROM comandas WHERE tenant_id = ?1 AND id = ?2", id);
	if (!c) throw new HTTPException(404, { message: "Comanda não encontrada" });
	return c;
}
async function comItens(tdb: TenantDb, c: ComandaRow) {
	const itens = await tdb.all<ItemRow>("SELECT * FROM comanda_itens WHERE tenant_id = ?1 AND comanda_id = ?2 ORDER BY seq", c.id);
	const total = itens.filter((i) => !i.cancelado_em).reduce((a, i) => a + totalItem(i), 0);
	const pagoCent = itens.filter((i) => !i.cancelado_em).reduce((a, i) => a + Math.round((i.preco_cent * Math.min(i.pago_milesimos, i.qtd_milesimos)) / 1000), 0);
	return { ...c, itens, totalCent: total, pagoCent, servico: await servicoDaLoja(tdb) };
}
const numeroSchema = z.coerce.number().int().min(1, "Número inválido").max(99999, "Número inválido");

export const comandasRoutes = new Hono<AppEnv>()
	.use("*", requireModulo("COMANDAS"))

	/** Comandas abertas (e as que estão no caixa), com total e quantidade de itens. */
	.get("/", async (c) => {
		const comandas = await c.get("tdb").all<ComandaRow & { itens: number; total_cent: number; prontos: number }>(
			`SELECT c.*,
			        (SELECT COUNT(*) FROM comanda_itens i WHERE i.tenant_id = c.tenant_id AND i.comanda_id = c.id AND i.cancelado_em IS NULL) AS itens,
			        (SELECT COALESCE(SUM(${EM_ABERTO_SQL}), 0) FROM comanda_itens i
			          WHERE i.tenant_id = c.tenant_id AND i.comanda_id = c.id AND i.cancelado_em IS NULL) AS total_cent,
			        (SELECT COUNT(*) FROM comanda_itens i WHERE i.tenant_id = c.tenant_id AND i.comanda_id = c.id AND i.cancelado_em IS NULL
			            AND i.pronto_em IS NOT NULL AND i.entregue_em IS NULL) AS prontos
			   FROM comandas c WHERE c.tenant_id = ?1 AND c.status IN ('ABERTA', 'NO_CAIXA') ORDER BY c.numero`,
		);
		return c.json({ comandas, servico: await servicoDaLoja(c.get("tdb")) });
	})

	/** Taxa de serviço: todos leem (caixa e garçom); só o gerente muda. Ligar cria o item "Taxa de serviço". */
	.get("/config", async (c) => {
		const tdb = c.get("tdb");
		const t = await tdb.tenant<{ servico_bp: number | null; servico_product_id: string | null }>("servico_bp, servico_product_id");
		const p = t?.servico_product_id ? await tdb.first<{ ncm: string }>("SELECT ncm FROM products WHERE tenant_id = ?1 AND id = ?2", t.servico_product_id) : null;
		return c.json({ servicoBp: t?.servico_bp ?? null, servicoProductId: t?.servico_product_id ?? null, ncm: p?.ncm ?? null, servico: await servicoDaLoja(tdb) });
	})
	.put("/config", requireGerente, async (c) => {
		const d = z
			.object({
				servicoBp: z.number().int().min(SERVICO_MIN_BP, "Taxa mínima de 1%").max(SERVICO_MAX_BP, "Taxa máxima de 20%").nullable(),
				/** NCM do item "Taxa de serviço" na NFC-e (o contador indica). Sem ele, só venda gerencial. */
				ncm: z.string().regex(/^\d{8}$/, "NCM deve ter 8 dígitos").optional().nullable(),
			})
			.parse(await c.req.json());
		const tdb = c.get("tdb");
		const t = await tdb.tenant<{ servico_product_id: string | null }>("servico_product_id");
		let productId = t?.servico_product_id ?? null;
		const stmts: D1PreparedStatement[] = [];
		if (d.servicoBp) {
			const existe = productId ? await tdb.first<{ ativo: number }>("SELECT ativo FROM products WHERE tenant_id = ?1 AND id = ?2", productId) : null;
			if (!existe) {
				// Item da taxa: sem estoque, fora da busca do caixa. Fiscal (NCM, perfil) ajustável em Produtos, com o contador.
				productId = uuid();
				const perfil = await tdb.first<{ id: string }>("SELECT id FROM fiscal_profiles WHERE tenant_id = ?1 AND padrao = 1 LIMIT 1");
				stmts.push(
					tdb.prepare(
						"INSERT INTO products (tenant_id, id, codigo, descricao, preco_cent, unidade, ncm, fiscal_profile_id, servico) VALUES (?1, ?2, NULL, 'Taxa de serviço', 0, 'UN', '00000000', ?3, 1)",
						productId, perfil?.id ?? null,
					),
				);
				if (d.ncm) stmts.push(tdb.prepare("UPDATE products SET ncm = ?3 WHERE tenant_id = ?1 AND id = ?2", productId, d.ncm));
			} else if (!existe.ativo) stmts.push(tdb.prepare("UPDATE products SET ativo = 1 WHERE tenant_id = ?1 AND id = ?2", productId));
			if (existe && d.ncm) stmts.push(tdb.prepare("UPDATE products SET ncm = ?3, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE tenant_id = ?1 AND id = ?2", productId, d.ncm));
		}
		stmts.push(c.env.DB.prepare("UPDATE tenants SET servico_bp = ?2, servico_product_id = ?3 WHERE id = ?1").bind(tdb.tenantId, d.servicoBp, productId));
		await tdb.batch(stmts);
		return c.json({ ok: true, servico: await servicoDaLoja(tdb) });
	})

	/** Relatório da taxa de serviço no período: total, quantas contas sem a taxa e o repasse por quem lançou os itens. */
	.get("/servico", requireGerente, async (c) => {
		const q = z.object({ de: z.string().regex(/^\d{4}-\d{2}-\d{2}$/), ate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/) }).parse(c.req.query());
		const tdb = c.get("tdb");
		const ini = new Date(`${q.de}T03:00:00Z`).toISOString();
		const fim = new Date(Date.parse(`${q.ate}T03:00:00Z`) + 864e5).toISOString();
		const vendas = await tdb.all<{ comanda_id: string; servico: number; tirado: number; vendas: number }>(
			`SELECT comanda_id, SUM(servico_cent) AS servico, SUM(servico_tirado) AS tirado, COUNT(*) AS vendas FROM sales
			  WHERE tenant_id = ?1 AND comanda_id IS NOT NULL AND status NOT IN ('CANCELADA', 'CANCELANDO') AND criado_em >= ?2 AND criado_em < ?3
			  GROUP BY comanda_id`,
			ini, fim,
		);
		const lancados = vendas.length
			? await tdb.all<{ comanda_id: string; user_id: string | null; user_nome: string | null; valor: number }>(
					`SELECT i.comanda_id, i.user_id, MAX(i.user_nome) AS user_nome, SUM(ROUND(i.preco_cent * i.qtd_milesimos / 1000.0)) AS valor FROM comanda_itens i
					  WHERE i.tenant_id = ?1 AND i.cancelado_em IS NULL AND i.comanda_id IN (SELECT value FROM json_each(?2)) GROUP BY i.comanda_id, i.user_id`,
					JSON.stringify(vendas.map((v) => v.comanda_id)),
				)
			: [];
		const porPessoa = new Map<string, { nome: string; servicoCent: number; vendidoCent: number }>();
		for (const v of vendas) {
			const daComanda = lancados.filter((l) => l.comanda_id === v.comanda_id);
			const pesos = new Map(daComanda.map((l) => [l.user_id ?? "?", l.valor]));
			const parte = repartir(v.servico, pesos);
			for (const l of daComanda) {
				const k = l.user_id ?? "?";
				const x = porPessoa.get(k) ?? { nome: l.user_nome ?? "Sem nome", servicoCent: 0, vendidoCent: 0 };
				x.servicoCent += parte.get(k) ?? 0;
				x.vendidoCent += l.valor;
				porPessoa.set(k, x);
			}
		}
		return c.json({
			servicoCent: vendas.reduce((a, v) => a + v.servico, 0),
			contas: vendas.length,
			semTaxa: vendas.filter((v) => v.tirado > 0).length,
			porPessoa: [...porPessoa.values()].sort((a, b) => b.servicoCent - a.servicoCent),
		});
	})

	/** Cópia das abertas com os itens, guardada no caixa para receber mesmo sem internet. */
	.get("/copia", async (c) => {
		const tdb = c.get("tdb");
		const agoraIso = agora();
		const cmds = await tdb.all<Pick<ComandaRow, "id" | "numero" | "nome">>("SELECT id, numero, nome FROM comandas WHERE tenant_id = ?1 AND status IN ('ABERTA', 'NO_CAIXA')");
		const itens = cmds.length
			? await tdb.all<Pick<ItemRow, "seq" | "product_id" | "descricao" | "unidade" | "qtd_milesimos" | "preco_cent" | "pago_milesimos"> & { comanda_id: string }>(
					`SELECT comanda_id, seq, product_id, descricao, unidade, qtd_milesimos, preco_cent, pago_milesimos FROM comanda_itens
					  WHERE tenant_id = ?1 AND cancelado_em IS NULL AND qtd_milesimos > pago_milesimos AND comanda_id IN (SELECT value FROM json_each(?2)) ORDER BY comanda_id, seq`,
					JSON.stringify(cmds.map((x) => x.id)),
				)
			: [];
		return c.json({
			agora: agoraIso,
			servico: await servicoDaLoja(tdb),
			comandas: cmds.map((x) => ({ ...x, itens: itens.filter((i) => i.comanda_id === x.id).map(({ comanda_id: _, ...i }) => i) })),
		});
	})

	.post("/", async (c) => {
		const d = z.object({ numero: numeroSchema, nome: z.string().trim().max(60).optional().nullable() }).parse(await c.req.json());
		const tdb = c.get("tdb");
		const ja = await tdb.first<{ id: string }>("SELECT id FROM comandas WHERE tenant_id = ?1 AND numero = ?2 AND status IN ('ABERTA', 'NO_CAIXA')", d.numero);
		if (ja) throw new HTTPException(409, { message: `A comanda ${d.numero} já está aberta` });
		const id = uuid();
		await tdb.run(
			"INSERT INTO comandas (tenant_id, id, numero, nome, status, aberta_por, aberta_em) VALUES (?1, ?2, ?3, ?4, 'ABERTA', ?5, ?6)",
			id, d.numero, d.nome || null, c.get("auth").userId, agora(),
		);
		return c.json(await comItens(tdb, await carregar(tdb, id)), 201);
	})

	.get("/:id", async (c) => {
		const tdb = c.get("tdb");
		return c.json(await comItens(tdb, await carregar(tdb, c.req.param("id"))));
	})

	/** Troca o número (mudou de mesa) ou o nome. */
	.put("/:id", async (c) => {
		const d = z.object({ numero: numeroSchema.optional(), nome: z.string().trim().max(60).optional().nullable() }).parse(await c.req.json());
		const tdb = c.get("tdb");
		const cmd = await carregar(tdb, c.req.param("id"));
		if (cmd.status !== "ABERTA") throw new HTTPException(409, { message: cmd.status === "NO_CAIXA" ? MSG_NO_CAIXA : "Comanda já encerrada" });
		if (d.numero !== undefined && d.numero !== cmd.numero) {
			const ja = await tdb.first("SELECT 1 FROM comandas WHERE tenant_id = ?1 AND numero = ?2 AND status IN ('ABERTA', 'NO_CAIXA')", d.numero);
			if (ja) throw new HTTPException(409, { message: `A comanda ${d.numero} já está aberta` });
		}
		await tdb.run(
			"UPDATE comandas SET numero = ?3, nome = ?4 WHERE tenant_id = ?1 AND id = ?2",
			cmd.id, d.numero ?? cmd.numero, d.nome !== undefined ? d.nome || null : cmd.nome,
		);
		return c.json(await comItens(tdb, await carregar(tdb, cmd.id)));
	})

	/** Lança itens. O preço vem do cadastro do produto, nunca do aparelho. */
	.post("/:id/itens", async (c) => {
		const d = z
			.object({
				itens: z
					.array(z.object({ productId: z.string().uuid(), qtdMilesimos: z.number().int().positive().max(9_999_000), obs: z.string().trim().max(120).optional().nullable() }))
					.min(1)
					.max(50),
			})
			.parse(await c.req.json());
		const tdb = c.get("tdb");
		const auth = c.get("auth");
		const cmd = await carregar(tdb, c.req.param("id"));
		if (cmd.status !== "ABERTA") throw new HTTPException(409, { message: cmd.status === "NO_CAIXA" ? MSG_NO_CAIXA : "Comanda já encerrada" });
		const ids = [...new Set(d.itens.map((i) => i.productId))];
		const prods = new Map(
			(
				await tdb.all<{ id: string; descricao: string; unidade: string; preco_cent: number; preparo: string | null }>(
					"SELECT id, descricao, unidade, preco_cent, preparo FROM products WHERE tenant_id = ?1 AND ativo = 1 AND servico = 0 AND id IN (SELECT value FROM json_each(?2))",
					JSON.stringify(ids),
				)
			).map((p) => [p.id, p]),
		);
		const falta = d.itens.find((i) => !prods.has(i.productId));
		if (falta) throw new HTTPException(400, { message: "Produto não encontrado ou inativo" });
		const ultimo = (await tdb.first<{ n: number }>("SELECT COALESCE(MAX(seq), 0) AS n FROM comanda_itens WHERE tenant_id = ?1 AND comanda_id = ?2", cmd.id))?.n ?? 0;
		const quando = agora();
		await tdb.batch(
			d.itens.map((i, n) => {
				const p = prods.get(i.productId)!;
				return tdb.prepare(
					`INSERT INTO comanda_itens (tenant_id, comanda_id, seq, product_id, descricao, unidade, qtd_milesimos, preco_cent, obs, user_id, user_nome, criado_em, preparo)
					 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13)`,
					cmd.id, ultimo + n + 1, p.id, p.descricao, p.unidade, i.qtdMilesimos, p.preco_cent, i.obs || null, auth.userId, auth.nome, quando, p.preparo,
				);
			}),
		);
		return c.json(await comItens(tdb, cmd));
	})

	/** Tira um item. O operador tira o que ele mesmo lançou; o gerente, qualquer um. */
	.delete("/:id/itens/:seq", async (c) => {
		const tdb = c.get("tdb");
		const auth = c.get("auth");
		const cmd = await carregar(tdb, c.req.param("id"));
		if (cmd.status !== "ABERTA") throw new HTTPException(409, { message: cmd.status === "NO_CAIXA" ? MSG_NO_CAIXA : "Comanda já encerrada" });
		const item = await tdb.first<ItemRow>("SELECT * FROM comanda_itens WHERE tenant_id = ?1 AND comanda_id = ?2 AND seq = ?3", cmd.id, Number(c.req.param("seq")));
		if (!item || item.cancelado_em) throw new HTTPException(404, { message: "Item não encontrado" });
		if (item.pago_milesimos > 0) throw new HTTPException(409, { message: "Este item já foi pago (pagamento parcial) e não pode ser tirado" });
		if (auth.papel !== "GERENTE" && item.user_id !== auth.userId) throw new HTTPException(403, { message: "Só o gerente tira item lançado por outra pessoa" });
		await tdb.run(
			"UPDATE comanda_itens SET cancelado_em = ?4, cancelado_por = ?5 WHERE tenant_id = ?1 AND comanda_id = ?2 AND seq = ?3",
			cmd.id, item.seq, agora(), auth.nome,
		);
		return c.json(await comItens(tdb, cmd));
	})

	/** Garçom levou à mesa o que a cozinha aprontou (opcional). Sem seqs: tudo o que está pronto. */
	.post("/:id/entregue", async (c) => {
		const d = z.object({ seqs: z.array(z.number().int().positive()).max(200).optional() }).parse(await c.req.json().catch(() => ({})));
		const tdb = c.get("tdb");
		const cmd = await carregar(tdb, c.req.param("id"));
		await tdb.run(
			`UPDATE comanda_itens SET entregue_em = ?4 WHERE tenant_id = ?1 AND comanda_id = ?2 AND pronto_em IS NOT NULL AND entregue_em IS NULL
			    AND (?3 IS NULL OR seq IN (SELECT value FROM json_each(?3)))`,
			cmd.id, d.seqs ? JSON.stringify(d.seqs) : null, agora(),
		);
		return c.json(await comItens(tdb, cmd));
	})

	/** Caixa: carrega a comanda pelo número para receber. Ela para de aceitar itens até fechar ou voltar. */
	.post("/caixa", async (c) => {
		const d = z.object({ numero: numeroSchema }).parse(await c.req.json());
		const tdb = c.get("tdb");
		const cmd = await tdb.first<ComandaRow>("SELECT * FROM comandas WHERE tenant_id = ?1 AND numero = ?2 AND status IN ('ABERTA', 'NO_CAIXA')", d.numero);
		if (!cmd) throw new HTTPException(404, { message: `Comanda ${d.numero} não está aberta` });
		const completa = await comItens(tdb, cmd);
		if (!completa.itens.some((i) => !i.cancelado_em && emAberto(i) > 0)) throw new HTTPException(409, { message: `A comanda ${d.numero} está sem itens em aberto` });
		await tdb.run("UPDATE comandas SET status = 'NO_CAIXA', no_caixa_em = ?3 WHERE tenant_id = ?1 AND id = ?2", cmd.id, agora());
		return c.json({ ...completa, status: "NO_CAIXA" });
	})

	/** Caixa desistiu (Esc) ou a tela fechou: a comanda volta a receber itens. */
	.post("/:id/reabrir", async (c) => {
		const tdb = c.get("tdb");
		const cmd = await carregar(tdb, c.req.param("id"));
		if (cmd.status === "NO_CAIXA") await tdb.run("UPDATE comandas SET status = 'ABERTA', no_caixa_em = NULL WHERE tenant_id = ?1 AND id = ?2", cmd.id);
		return c.json({ ok: true });
	})

	/** Cancela a comanda inteira (cliente foi embora sem consumir, aberta por engano). */
	.post("/:id/cancelar", requireGerente, async (c) => {
		const d = z.object({ motivo: z.string().trim().min(3, "Informe o motivo").max(200) }).parse(await c.req.json());
		const tdb = c.get("tdb");
		const cmd = await carregar(tdb, c.req.param("id"));
		if (cmd.status === "FECHADA" || cmd.status === "CANCELADA") throw new HTTPException(409, { message: "Comanda já encerrada" });
		await tdb.run(
			"UPDATE comandas SET status = 'CANCELADA', cancel_motivo = ?3, fechada_em = ?4 WHERE tenant_id = ?1 AND id = ?2",
			cmd.id, d.motivo, agora(),
		);
		return c.json({ ok: true });
	});
