import { modulosDaLoja } from "../lib/modulos";
import { Hono } from "hono";
import { HTTPException } from "hono/http-exception";
import { z } from "zod";
import type { AppEnv } from "../types";
import { requireGerente } from "../middleware/auth";
import { uuid } from "../lib/crypto";
import { lerNfeCompra, NfeInvalida, unidadePdv, type NfeCompra } from "../lib/nfe-compra";
import { entradaCompra, type ItemEntrada } from "./compras";
import { confirmarAoImportar } from "./compras-sefaz";
import { stmtValidade, validadeOpcional } from "./validade";

const XML_MAX = 2 * 1024 * 1024;
const milesimos = z.number().int().min(0).max(1_000_000_000);

async function lerXml(texto: string): Promise<NfeCompra> {
	if (!texto.trim()) throw new HTTPException(400, { message: "Envie o arquivo XML da NF-e" });
	if (texto.length > XML_MAX) throw new HTTPException(413, { message: "XML maior que 2 MB" });
	try {
		return lerNfeCompra(texto);
	} catch (e) {
		if (e instanceof NfeInvalida) throw new HTTPException(400, { message: e.message });
		throw e;
	}
}

const importarSchema = z.object({
	xml: z.string().min(1).max(XML_MAX),
	/** Adicional Compras: pedido que esta nota atende (conferência e baixa do pedido) */
	pedidoId: z.string().optional().nullable(),
	itens: z
		.array(
			z.object({
				n: z.number().int().positive(),
				/** Produto do cadastro que recebe a entrada. Sem ele, cadastra `novo`. */
				productId: z.string().uuid().optional().nullable(),
				novo: z
					.object({
						descricao: z.string().trim().min(2).max(120),
						precoCent: z.number().int().positive("Informe o preço de venda"),
						unidade: z.enum(["UN", "KG", "CX", "LT", "MT", "PC"]),
						ncm: z.string().regex(/^\d{8}$/, "NCM deve ter 8 dígitos"),
						cest: z.string().regex(/^\d{7}$/).optional().nullable(),
						ean: z.string().regex(/^\d{8,14}$/).optional().nullable(),
					})
					.optional(),
				/** Quantas unidades do PDV vêm em 1 unidade do fornecedor (ex.: caixa com 12 = 12). */
				fator: z.number().int().min(1).max(10_000).default(1),
				ignorar: z.boolean().default(false),
				/** Validade desta remessa (vem do XML quando o fornecedor informa; dá para digitar). */
				validade: validadeOpcional,
			}),
		)
		.min(1),
});

export const estoqueRoutes = new Hono<AppEnv>()
	.use("/*", requireGerente)

	/** Produtos ativos com o estoque (NULL = sem controle). */
	.get("/", async (c) => {
		const produtos = await c.get("tdb").all(
			`SELECT id, codigo, ean, descricao, unidade, preco_cent, custo_cent, estoque_milesimos, estoque_minimo_milesimos,
			        grade_id, grade_nome, grade_tam, grade_cor, grade_ordem
			   FROM products WHERE tenant_id = ?1 AND ativo = 1 ORDER BY COALESCE(grade_nome, descricao), grade_ordem`,
		);
		return c.json({ produtos });
	})

	/** Liga/desliga o controle, define o saldo (ajuste/inventário), o mínimo e o custo. */
	.put("/:id", async (c) => {
		const d = z
			.object({
				controlar: z.boolean(),
				quantidade: milesimos.optional(),
				minimo: milesimos.nullable().optional(),
				custoCent: z.number().int().min(0).nullable().optional(),
				motivo: z.string().trim().max(120).optional(),
			})
			.parse(await c.req.json());
		const tdb = c.get("tdb");
		const id = c.req.param("id");
		const p = await tdb.first<{ estoque_milesimos: number | null }>("SELECT estoque_milesimos FROM products WHERE tenant_id = ?1 AND id = ?2 AND ativo = 1", id);
		if (!p) throw new HTTPException(404, { message: "Produto não encontrado" });

		const stmts: D1PreparedStatement[] = [];
		if (!d.controlar) {
			stmts.push(tdb.prepare("UPDATE products SET estoque_milesimos = NULL, estoque_minimo_milesimos = NULL WHERE tenant_id = ?1 AND id = ?2", id));
		} else {
			const novo = d.quantidade ?? p.estoque_milesimos ?? 0;
			const diff = novo - (p.estoque_milesimos ?? 0);
			if (diff !== 0 || p.estoque_milesimos === null) {
				stmts.push(
					tdb.prepare(
						"INSERT INTO stock_moves (tenant_id, id, product_id, tipo, qtd_milesimos, motivo, user_id) VALUES (?1, ?2, ?3, 'AJUSTE', ?4, ?5, ?6)",
						uuid(), id, diff, d.motivo || (p.estoque_milesimos === null ? "Saldo inicial" : "Ajuste de estoque"), c.get("auth").userId,
					),
				);
			}
			stmts.push(
				tdb.prepare(
					`UPDATE products SET estoque_milesimos = ?3,
					        estoque_minimo_milesimos = CASE WHEN ?4 = 1 THEN ?5 ELSE estoque_minimo_milesimos END,
					        custo_cent = CASE WHEN ?6 = 1 THEN ?7 ELSE custo_cent END
					  WHERE tenant_id = ?1 AND id = ?2`,
					id, novo, d.minimo === undefined ? 0 : 1, d.minimo ?? null, d.custoCent === undefined ? 0 : 1, d.custoCent ?? null,
				),
			);
		}
		await tdb.batch(stmts);
		return c.json({ ok: true });
	})

	/** Entrada manual (mercadoria que chegou sem XML). */
	.post("/:id/entrada", async (c) => {
		const d = z
			.object({ qtdMilesimos: milesimos.refine((n) => n > 0, "Quantidade deve ser maior que zero"), motivo: z.string().trim().max(120).optional(), validade: validadeOpcional, lote: z.string().trim().max(60).optional().nullable() })
			.parse(await c.req.json());
		const tdb = c.get("tdb");
		const id = c.req.param("id");
		const p = await tdb.first("SELECT 1 FROM products WHERE tenant_id = ?1 AND id = ?2 AND ativo = 1", id);
		if (!p) throw new HTTPException(404, { message: "Produto não encontrado" });
		await tdb.batch([
			tdb.prepare(
				"INSERT INTO stock_moves (tenant_id, id, product_id, tipo, qtd_milesimos, motivo, user_id) VALUES (?1, ?2, ?3, 'ENTRADA', ?4, ?5, ?6)",
				uuid(), id, d.qtdMilesimos, d.motivo || "Entrada manual", c.get("auth").userId,
			),
			tdb.prepare("UPDATE products SET estoque_milesimos = COALESCE(estoque_milesimos, 0) + ?3 WHERE tenant_id = ?1 AND id = ?2", id, d.qtdMilesimos),
			...(d.validade ? [stmtValidade(tdb, { productId: id, validade: d.validade, qtdMilesimos: d.qtdMilesimos, origem: "ENTRADA", lote: d.lote, userId: c.get("auth").userId })] : []),
		]);
		return c.json({ ok: true });
	})

	/** Últimos movimentos de um produto. */
	.get("/:id/movimentos", async (c) => {
		const movimentos = await c.get("tdb").all(
			`SELECT m.tipo, m.qtd_milesimos, m.ref, m.motivo, m.criado_em, u.nome AS usuario
			   FROM stock_moves m LEFT JOIN users u ON u.tenant_id = m.tenant_id AND u.id = m.user_id
			  WHERE m.tenant_id = ?1 AND m.product_id = ?2 ORDER BY m.criado_em DESC LIMIT 50`,
			c.req.param("id"),
		);
		return c.json({ movimentos });
	})

	/** Lê o XML da NF-e de compra e sugere o produto do cadastro para cada item (pelo código de barras). */
	.post("/nfe/previa", async (c) => {
		const nfe = await lerXml(await c.req.text());
		const tdb = c.get("tdb");
		const [loja, ja, produtos] = await Promise.all([
			tdb.tenant<{ cnpj: string }>("cnpj"),
			tdb.first<{ importado_em: string }>("SELECT importado_em FROM purchase_imports WHERE tenant_id = ?1 AND chave = ?2", nfe.chave),
			tdb.all<{ id: string; ean: string | null; descricao: string; unidade: string }>(
				"SELECT id, ean, descricao, unidade FROM products WHERE tenant_id = ?1 AND ativo = 1 AND ean IN (SELECT value FROM json_each(?2))",
				JSON.stringify(nfe.itens.map((i) => i.ean).filter(Boolean)),
			),
		]);
		const porEan = new Map(produtos.map((p) => [p.ean, p]));
		// Adicional Compras: o fornecedor já conhecido "lembra" qual produto é cada código dele, e a nota pode atender um pedido
		let compras: { fornecedorId: string | null; pedidos: unknown[] } | null = null;
		const porCodigo = new Map<string, { id: string; descricao: string; unidade: string; fator: number }>();
		if ((await modulosDaLoja(c.env.DB, tdb.tenantId)).includes("COMPRAS")) {
			const f = nfe.fornecedor.cnpj ? await tdb.first<{ id: string }>("SELECT id FROM compras_fornecedores WHERE tenant_id = ?1 AND documento = ?2", nfe.fornecedor.cnpj) : null;
			let pedidos: unknown[] = [];
			if (f) {
				const [vinc, peds] = await Promise.all([
					tdb.all<{ codigo_fornecedor: string; id: string; descricao: string; unidade: string; fator: number }>(
						`SELECT pf.codigo_fornecedor, p.id, p.descricao, p.unidade, pf.fator FROM compras_produto_fornecedor pf JOIN products p ON p.tenant_id = pf.tenant_id AND p.id = pf.product_id AND p.ativo = 1
						  WHERE pf.tenant_id = ?1 AND pf.fornecedor_id = ?2 AND pf.codigo_fornecedor IN (SELECT value FROM json_each(?3))`,
						f.id, JSON.stringify(nfe.itens.map((i) => i.codigo)),
					),
					tdb.all<{ id: string; numero: number; status: string; previsao: string | null }>(
						"SELECT id, numero, status, previsao FROM compras_pedidos WHERE tenant_id = ?1 AND fornecedor_id = ?2 AND status IN ('RASCUNHO','ENVIADO','PARCIAL') ORDER BY numero DESC",
						f.id,
					),
				]);
				for (const v of vinc) porCodigo.set(v.codigo_fornecedor, { id: v.id, descricao: v.descricao, unidade: v.unidade, fator: v.fator });
				pedidos = await Promise.all(
					peds.map(async (p) => ({
						...p,
						itens: await tdb.all(
							"SELECT product_id, descricao, qtd_milesimos - recebido_milesimos AS pendente, custo_cent FROM compras_pedido_itens WHERE tenant_id = ?1 AND pedido_id = ?2 AND recebido_milesimos < qtd_milesimos ORDER BY seq",
							p.id,
						),
					})),
				);
			}
			compras = { fornecedorId: f?.id ?? null, pedidos };
		}
		return c.json({
			nfe: { ...nfe, itens: undefined },
			jaImportadaEm: ja?.importado_em ?? null,
			outroDestinatario: !!nfe.destinatarioDoc && !!loja && nfe.destinatarioDoc !== loja.cnpj,
			compras,
			itens: nfe.itens.map((i) => {
				const v = porCodigo.get(i.codigo);
				return { ...i, unidadePdv: unidadePdv(i.unidade), sugestao: (i.ean && porEan.get(i.ean)) || (v ? { id: v.id, descricao: v.descricao, unidade: v.unidade } : null), fatorSugerido: v?.fator ?? null };
			}),
		});
	})

	/** Dá entrada dos itens da NF-e: cadastra os novos, soma o estoque e atualiza o custo. */
	.post("/nfe/importar", async (c) => {
		const d = importarSchema.parse(await c.req.json());
		const nfe = await lerXml(d.xml);
		const tdb = c.get("tdb");
		const { userId } = c.get("auth");
		const itensNfe = new Map(nfe.itens.map((i) => [i.n, i]));
		const usados = d.itens.filter((i) => !i.ignorar);
		if (!usados.length) throw new HTTPException(400, { message: "Escolha pelo menos um item para dar entrada" });

		const ids = usados.map((i) => i.productId).filter((x): x is string => !!x);
		const existentes = new Set(
			(await tdb.all<{ id: string }>("SELECT id FROM products WHERE tenant_id = ?1 AND ativo = 1 AND id IN (SELECT value FROM json_each(?2))", JSON.stringify(ids))).map((p) => p.id),
		);
		const perfil = await tdb.first<{ id: string }>("SELECT id FROM fiscal_profiles WHERE tenant_id = ?1 AND padrao = 1 LIMIT 1");

		// 1º a nota: se já foi importada, a chave repetida derruba o lote inteiro (nada entra duas vezes)
		const stmts: D1PreparedStatement[] = [
			tdb.prepare(
				"INSERT INTO purchase_imports (tenant_id, chave, fornecedor_cnpj, fornecedor_nome, numero, total_cent, itens, user_id) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)",
				nfe.chave, nfe.fornecedor.cnpj, nfe.fornecedor.nome, nfe.numero, nfe.totalCent, usados.length, userId,
			),
		];
		let criados = 0;
		const temCompras = (await modulosDaLoja(c.env.DB, tdb.tenantId)).includes("COMPRAS");
		const entradas: ItemEntrada[] = [];
		const novos = new Map<string, { preco_cent: number; unidade: string }>();
		for (const item of usados) {
			const x = itensNfe.get(item.n);
			if (!x) throw new HTTPException(400, { message: `Item ${item.n} não existe nesta NF-e` });
			let productId = item.productId ?? null;
			if (productId && !existentes.has(productId)) throw new HTTPException(404, { message: `Produto do item ${item.n} não encontrado` });
			if (!productId) {
				if (!item.novo) throw new HTTPException(400, { message: `Item ${item.n} (${x.descricao}): escolha um produto ou cadastre um novo` });
				productId = uuid();
				criados++;
				stmts.push(
					tdb.prepare(
						`INSERT INTO products (tenant_id, id, codigo, ean, descricao, preco_cent, unidade, ncm, cest, fiscal_profile_id, estoque_milesimos)
						 VALUES (?1, ?2, NULL, ?3, ?4, ?5, ?6, ?7, ?8, ?9, 0)`,
						productId, item.novo.ean ?? null, item.novo.descricao, item.novo.precoCent, item.novo.unidade, item.novo.ncm, item.novo.cest ?? null, perfil?.id ?? null,
					),
				);
				novos.set(productId, { preco_cent: item.novo.precoCent, unidade: item.novo.unidade });
			}
			const qtd = x.qtdMilesimos * item.fator;
			const custo = Math.round(x.custoUnitCent / item.fator);
			const validade = item.validade === undefined ? x.validade : item.validade;
			if (validade) stmts.push(stmtValidade(tdb, { productId, validade, qtdMilesimos: qtd, origem: "NFE", ref: nfe.chave, lote: x.lote, userId }));
			if (temCompras) {
				// estoque, custo médio, fornecedor, pedido e preço ficam com o adicional Compras
				entradas.push({ productId, descricao: item.novo?.descricao ?? x.descricao, qtdMilesimos: qtd, custoCent: custo, fator: item.fator, codigoFornecedor: x.codigo || null });
				continue;
			}
			stmts.push(
				tdb.prepare(
					"INSERT INTO stock_moves (tenant_id, id, product_id, tipo, qtd_milesimos, ref, motivo, user_id) VALUES (?1, ?2, ?3, 'COMPRA', ?4, ?5, ?6, ?7)",
					uuid(), productId, qtd, nfe.chave, `NF-e ${nfe.numero} · ${nfe.fornecedor.nome}`.slice(0, 120), userId,
				),
				tdb.prepare(
					"UPDATE products SET estoque_milesimos = COALESCE(estoque_milesimos, 0) + ?3, custo_cent = ?4, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE tenant_id = ?1 AND id = ?2",
					productId, qtd, custo,
				),
			);
		}
		let compra: Awaited<ReturnType<typeof entradaCompra>> | null = null;
		if (temCompras) {
			compra = await entradaCompra(tdb, c.get("auth"), {
				origem: "XML", pedidoId: d.pedidoId, fornecedorNovo: { documento: nfe.fornecedor.cnpj || null, nome: nfe.fornecedor.nome || "Fornecedor" },
				nfeChave: nfe.chave, numeroNota: nfe.numero, freteCent: 0, itens: entradas, novos,
			});
			stmts.push(...compra.stmts);
		} else if (d.pedidoId) throw new HTTPException(400, { message: "Pedido de compra: precisa do adicional Compras" });
		// Financeiro: as duplicatas da nota viram contas a pagar ao fornecedor (na mesma transação)
		let contasPagar = 0;
		if (nfe.duplicatas.length && (await modulosDaLoja(c.env.DB, tdb.tenantId)).includes("FINANCEIRO")) {
			const cat = await tdb.first<{ id: string }>("SELECT id FROM fin_categorias WHERE tenant_id = ?1 AND nome = 'Mercadorias (fornecedores)'");
			const grupo = nfe.duplicatas.length > 1 ? uuid() : null;
			for (const [k, dup] of nfe.duplicatas.entries()) {
				stmts.push(
					tdb.prepare(
						`INSERT INTO fin_titulos (tenant_id, id, tipo, descricao, pessoa_nome, pessoa_doc, categoria_id, valor_cent, vencimento, parcela, parcelas, grupo_id, origem, origem_ref, obs, user_id)
						 VALUES (?1, ?2, 'PAGAR', ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, 'NFE_COMPRA', ?12, ?13, ?14)`,
						uuid(), `NF-e ${nfe.numero} · duplicata ${dup.numero}`.slice(0, 140), nfe.fornecedor.nome || null, nfe.fornecedor.cnpj || null, cat?.id ?? null,
						dup.valorCent, dup.vencimento, k + 1, nfe.duplicatas.length, grupo, nfe.chave, `Lançada ao importar a NF-e de compra`, userId,
					),
				);
				contasPagar++;
			}
		}
		try {
			await tdb.batch(stmts);
		} catch (e) {
			if (/UNIQUE/i.test(String(e))) {
				if (/purchase_imports/i.test(String(e))) throw new HTTPException(409, { message: "Esta NF-e já foi importada" });
				throw new HTTPException(409, { message: "Já existe produto com o mesmo código de barras. Escolha o produto existente em vez de cadastrar novo." });
			}
			throw e;
		}
		// Nota que veio da busca na SEFAZ (adicional Compras): confirma a operação para a SEFAZ
		if (temCompras) c.executionCtx.waitUntil(confirmarAoImportar(c.env, tdb.tenantId, nfe.chave, userId));
		return c.json({ ok: true, itens: usados.length, criados, contasPagar, ...(compra ? { divergencias: compra.divergencias, precos: compra.precos, pedidoNumero: compra.pedidoNumero } : {}) });
	});
