import { Hono } from "hono";
import { HTTPException } from "hono/http-exception";
import { z } from "zod";
import type { AppEnv } from "../types";
import { requireGerente } from "../middleware/auth";
import { requireModulo } from "../lib/modulos";
import { hojeBrasilia, somaDias } from "../lib/cobranca";
import { encryptSecret, randomToken, uuid } from "../lib/crypto";
import type { TenantDb } from "../lib/tenant-db";
import { diasEntre, encargos, lerEtapas, linkWhatsapp, parcelar, situacaoTitulo, textoLembrete } from "../lib/financeiro";
import { asaasDaLoja, baseAsaas, cadastrarWebhookAsaas, chamarAsaas, emitirCobrancaAsaas } from "../lib/asaas-loja";

/**
 * Adicional Financeiro: contas a pagar e a receber, contas (caixa, bancos), fluxo de caixa,
 * cobrança pelo Asaas da loja e lembretes. Montado em /api/financeiro; só gerente, só loja com o módulo.
 */

const data = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Data no formato AAAA-MM-DD");
const cent = z.number().int().min(1, "Informe o valor").max(1_000_000_000);
const doc = z.string().trim().transform((s) => s.replace(/\D/g, "")).refine((s) => s === "" || s.length === 11 || s.length === 14, "CPF ou CNPJ inválido");
const texto = (max: number) => z.string().trim().max(max);
const opc = <T extends z.ZodTypeAny>(t: T) => t.nullable().optional();
const FORMAS = ["DINHEIRO", "PIX", "BOLETO", "CARTAO", "TRANSFERENCIA", "OUTRO"] as const;

const pessoaSchema = z.object({
	nome: opc(texto(120)),
	doc: opc(doc),
	email: opc(z.string().trim().max(120).email("E-mail inválido").or(z.literal(""))),
	telefone: opc(z.string().trim().transform((s) => s.replace(/\D/g, "")).refine((s) => s === "" || (s.length >= 10 && s.length <= 13), "Telefone com DDD")),
});

const tituloSchema = z.object({
	tipo: z.enum(["RECEBER", "PAGAR"]),
	descricao: texto(140).min(2, "Descreva a conta"),
	pessoa: pessoaSchema.optional(),
	customerId: opc(z.string().max(64)),
	categoriaId: opc(z.string().max(64)),
	contaId: opc(z.string().max(64)),
	valorCent: cent,
	vencimento: data,
	/** PARCELADO: o valor é o total, dividido em parcelas. REPETIR: o mesmo valor todo mês (aluguel, salário). */
	modo: z.enum(["UNICO", "PARCELADO", "REPETIR"]).default("UNICO"),
	parcelas: z.number().int().min(1).max(60).default(1),
	obs: opc(texto(500)),
});

const edicaoSchema = z.object({
	descricao: texto(140).min(2),
	pessoa: pessoaSchema.optional(),
	categoriaId: opc(z.string().max(64)),
	contaId: opc(z.string().max(64)),
	valorCent: cent,
	vencimento: data,
	obs: opc(texto(500)),
});

const baixaSchema = z.object({
	contaId: z.string().min(1, "Escolha a conta"),
	valorCent: cent,
	data,
	forma: z.enum(FORMAS).default("PIX"),
	/** Pagou menos: o que falta vira um novo título com o mesmo vencimento. */
	restanteEmAberto: z.boolean().default(false),
});

export type Titulo = {
	id: string; tipo: string; descricao: string; pessoa_nome: string | null; pessoa_doc: string | null; pessoa_email: string | null; pessoa_telefone: string | null;
	customer_id: string | null; categoria_id: string | null; conta_id: string | null; valor_cent: number; vencimento: string; parcela: number; parcelas: number;
	grupo_id: string | null; origem: string; origem_ref: string | null; status: string; pago_cent: number | null; pago_em: string | null;
	multa_pct: number | null; juros_mes_pct: number | null; obs: string | null; criado_em: string;
};

export const COLS_TITULO =
	"id, tipo, descricao, pessoa_nome, pessoa_doc, pessoa_email, pessoa_telefone, customer_id, categoria_id, conta_id, valor_cent, vencimento, parcela, parcelas, grupo_id, origem, origem_ref, status, pago_cent, pago_em, multa_pct, juros_mes_pct, obs, criado_em";

async function config(tdb: TenantDb) {
	return (
		(await tdb.first<{ multa_pct: number; juros_mes_pct: number; lembretes_ativos: number; etapas: string }>(
			"SELECT multa_pct, juros_mes_pct, lembretes_ativos, etapas FROM fin_config WHERE tenant_id = ?1",
		)) ?? { multa_pct: 2, juros_mes_pct: 1, lembretes_ativos: 1, etapas: "[-3,0,1,5]" }
	);
}

export async function titulo(tdb: TenantDb, id: string) {
	const t = await tdb.first<Titulo>(`SELECT ${COLS_TITULO} FROM fin_titulos WHERE tenant_id = ?1 AND id = ?2`, id);
	if (!t) throw new HTTPException(404, { message: "Conta não encontrada" });
	return t;
}

async function exigirConta(tdb: TenantDb, id: string | null | undefined) {
	if (!id) return;
	if (!(await tdb.first("SELECT 1 FROM fin_contas WHERE tenant_id = ?1 AND id = ?2", id))) throw new HTTPException(404, { message: "Conta (caixa/banco) não encontrada" });
}

async function exigirCategoria(tdb: TenantDb, id: string | null | undefined) {
	if (!id) return;
	if (!(await tdb.first("SELECT 1 FROM fin_categorias WHERE tenant_id = ?1 AND id = ?2", id))) throw new HTTPException(404, { message: "Categoria não encontrada" });
}

const comSituacao = (t: Titulo, hoje: string, cfg: { multa_pct: number; juros_mes_pct: number }) => ({
	...t,
	situacao: situacaoTitulo(t, hoje),
	atualizado: t.status === "ABERTO" && t.tipo === "RECEBER" ? encargos(t.valor_cent, t.vencimento, hoje, t.multa_pct ?? cfg.multa_pct, t.juros_mes_pct ?? cfg.juros_mes_pct) : null,
});

/**
 * Vendas do caixa do PDV entram no Financeiro sozinhas, um lançamento por dia e forma de pagamento
 * (dinheiro no caixa da loja; Pix e cartões na conta bancária). Recebimentos de fiado feitos no caixa
 * também. O id é fixo por dia e forma: rodar de novo só corrige o valor (ex.: venda cancelada).
 */
export async function sincronizarVendas(tdb: TenantDb, desde: string, ate: string) {
	const contas = await tdb.all<{ id: string; tipo: string }>("SELECT id, tipo FROM fin_contas WHERE tenant_id = ?1 AND ativo = 1 ORDER BY criado_em");
	const caixa = contas.find((c) => c.tipo === "CAIXA")?.id ?? contas[0]?.id;
	const banco = contas.find((c) => c.tipo === "BANCO")?.id ?? caixa;
	if (!caixa) return;
	const cats = await tdb.all<{ id: string; nome: string }>("SELECT id, nome FROM fin_categorias WHERE tenant_id = ?1 AND tipo = 'RECEITA'");
	const catVendas = cats.find((c) => c.nome === "Vendas")?.id ?? null;
	const catFiado = cats.find((c) => c.nome === "Recebimento de fiado")?.id ?? catVendas;
	const vendas = await tdb.all<{ dia: string; forma: string; total: number }>(
		`SELECT date(s.criado_em, '-3 hours') AS dia, p.forma, SUM(p.valor_cent - p.troco_cent) AS total
		   FROM sales s JOIN sale_payments p ON p.tenant_id = s.tenant_id AND p.sale_id = s.id
		  WHERE s.tenant_id = ?1 AND s.status <> 'CANCELADA' AND p.forma NOT IN ('FIADO', 'VALE')
		    AND s.criado_em >= ?2 AND s.criado_em < ?3
		  GROUP BY 1, 2`,
		`${desde}T03:00:00.000Z`, `${somaDias(ate, 1)}T03:00:00.000Z`,
	);
	const fiado = await tdb.all<{ dia: string; forma: string; total: number }>(
		`SELECT date(criado_em, '-3 hours') AS dia, COALESCE(forma, 'DINHEIRO') AS forma, -SUM(valor_cent) AS total
		   FROM customer_moves
		  WHERE tenant_id = ?1 AND tipo = 'PAGAMENTO' AND session_id IS NOT NULL AND criado_em >= ?2 AND criado_em < ?3
		  GROUP BY 1, 2`,
		`${desde}T03:00:00.000Z`, `${somaDias(ate, 1)}T03:00:00.000Z`,
	);
	const devol = await tdb.all<{ dia: string; forma: string; total: number }>(
		`SELECT date(criado_em, '-3 hours') AS dia, destino AS forma, SUM(total_cent) AS total
		   FROM devolucoes
		  WHERE tenant_id = ?1 AND destino IN ('DINHEIRO', 'ESTORNO') AND criado_em >= ?2 AND criado_em < ?3
		  GROUP BY 1, 2`,
		`${desde}T03:00:00.000Z`, `${somaDias(ate, 1)}T03:00:00.000Z`,
	);
	const despesas = await tdb.all<{ id: string; nome: string }>("SELECT id, nome FROM fin_categorias WHERE tenant_id = ?1 AND tipo = 'DESPESA'");
	const catDevol = (despesas.find((c) => c.nome === "Devoluções a clientes") ?? despesas.find((c) => c.nome === "Outras despesas"))?.id ?? null;
	const NOME: Record<string, string> = { DINHEIRO: "dinheiro", PIX: "Pix", DEBITO: "cartão de débito", CREDITO: "cartão de crédito" };
	const linhas = [
		...vendas.map((v) => ({ ...v, id: `vendas:${v.dia}:${v.forma}`, desc: `Vendas no caixa (${NOME[v.forma] ?? v.forma.toLowerCase()})`, cat: catVendas })),
		...fiado.map((v) => ({ ...v, id: `fiado:${v.dia}:${v.forma}`, desc: `Fiado recebido no caixa (${NOME[v.forma] ?? v.forma.toLowerCase()})`, cat: catFiado })),
	].map((l) => ({ ...l, tipo: "ENTRADA" as "ENTRADA" | "SAIDA", conta: l.forma === "DINHEIRO" ? caixa : banco, meio: (l.forma === "DINHEIRO" ? "DINHEIRO" : l.forma === "PIX" ? "PIX" : "CARTAO") as string | null }));
	// Devoluções a clientes: dinheiro da gaveta (caixa) ou estorno no cartão/Pix (banco)
	for (const d of devol)
		linhas.push({
			...d, id: `devol:${d.dia}:${d.forma}`, desc: d.forma === "DINHEIRO" ? "Devoluções a clientes (dinheiro do caixa)" : "Devoluções a clientes (estorno no cartão/Pix)",
			cat: catDevol, tipo: "SAIDA" as const, conta: d.forma === "DINHEIRO" ? caixa : banco, meio: d.forma === "DINHEIRO" ? "DINHEIRO" : null,
		});
	const stmts = linhas.map((l) =>
		l.total > 0
			? tdb.prepare(
					`INSERT INTO fin_movimentos (tenant_id, id, conta_id, tipo, valor_cent, data, descricao, categoria_id, forma)
					 VALUES (?1, ?2, ?3, ?9, ?4, ?5, ?6, ?7, ?8)
					 ON CONFLICT(tenant_id, id) DO UPDATE SET valor_cent = excluded.valor_cent`,
					l.id, l.conta, l.total, l.dia, l.desc, l.cat, l.meio, l.tipo,
				)
			: tdb.prepare("DELETE FROM fin_movimentos WHERE tenant_id = ?1 AND id = ?2", l.id),
	);
	// dias em que tudo foi cancelado: o lançamento antigo sai
	stmts.push(
		tdb.prepare(
			`DELETE FROM fin_movimentos WHERE tenant_id = ?1 AND titulo_id IS NULL AND (id LIKE 'vendas:%' OR id LIKE 'fiado:%' OR id LIKE 'devol:%')
			   AND data >= ?2 AND data <= ?3 AND id NOT IN (SELECT value FROM json_each(?4))`,
			desde, ate, JSON.stringify(linhas.filter((l) => l.total > 0).map((l) => l.id)),
		),
	);
	await tdb.batch(stmts);
}

/** Desde quando sincronizar as vendas: início do módulo, no máximo 60 dias atrás. */
async function inicioVendas(tdb: TenantDb, hoje: string) {
	const m = await tdb.first<{ criado_em: string }>("SELECT criado_em FROM tenant_modulos WHERE tenant_id = ?1 AND modulo = 'FINANCEIRO'");
	const doModulo = m ? hojeBrasilia(new Date(m.criado_em)) : hoje;
	// mês corrente inteiro, para o painel do mês fazer sentido desde o 1º dia
	const doMes = `${hoje.slice(0, 7)}-01`;
	const ini = doModulo < doMes ? doModulo : doMes;
	const limite = somaDias(hoje, -60);
	return ini < limite ? limite : ini;
}

/** Registra a baixa: título pago, dinheiro na conta e, no fiado, a dívida do cliente diminui. */
export async function baixar(
	tdb: TenantDb,
	t: Titulo,
	b: { contaId: string; valorCent: number; data: string; forma: string; restanteEmAberto?: boolean },
	userId: string | null,
) {
	const mov = uuid();
	const stmts: D1PreparedStatement[] = [
		tdb.prepare(
			`UPDATE fin_titulos SET status = 'PAGO', pago_cent = ?3, pago_em = ?4, conta_id = COALESCE(conta_id, ?5), atualizado_em = strftime('%Y-%m-%dT%H:%M:%fZ','now')
			  WHERE tenant_id = ?1 AND id = ?2 AND status = 'ABERTO'`,
			t.id, b.valorCent, b.data, b.contaId,
		),
		tdb.prepare(
			`INSERT INTO fin_movimentos (tenant_id, id, conta_id, titulo_id, tipo, valor_cent, data, descricao, categoria_id, forma, user_id)
			 SELECT ?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11 FROM fin_titulos WHERE tenant_id = ?1 AND id = ?4 AND changes() > 0`,
			mov, b.contaId, t.id, t.tipo === "RECEBER" ? "ENTRADA" : "SAIDA", b.valorCent, b.data,
			`${t.descricao}${t.parcelas > 1 ? ` (${t.parcela}/${t.parcelas})` : ""}${t.pessoa_nome ? ` · ${t.pessoa_nome}` : ""}`.slice(0, 200), t.categoria_id, b.forma, userId,
		),
	];
	// os passos abaixo só valem se a baixa entrou agora (o movimento desta chamada existe)
	const entrou = "EXISTS (SELECT 1 FROM fin_movimentos WHERE tenant_id = ?1 AND id = '" + mov + "')";
	if (b.restanteEmAberto && b.valorCent < t.valor_cent) {
		stmts.push(
			tdb.prepare(
				`INSERT INTO fin_titulos (tenant_id, id, tipo, descricao, pessoa_nome, pessoa_doc, pessoa_email, pessoa_telefone, customer_id, categoria_id, conta_id,
				   valor_cent, vencimento, parcela, parcelas, grupo_id, origem, origem_ref, multa_pct, juros_mes_pct, obs, user_id)
				 SELECT tenant_id, ?3, tipo, descricao || ' (restante)', pessoa_nome, pessoa_doc, pessoa_email, pessoa_telefone, customer_id, categoria_id, conta_id,
				   ?4, vencimento, parcela, parcelas, grupo_id, origem, origem_ref, multa_pct, juros_mes_pct, obs, ?5
				   FROM fin_titulos WHERE tenant_id = ?1 AND id = ?2 AND ${entrou}`,
				t.id, uuid(), t.valor_cent - b.valorCent, userId,
			),
		);
	}
	if (t.origem === "FIADO" && t.customer_id && t.tipo === "RECEBER") {
		// Pagamento fora do caixa: abate da conta do cliente (até o que ele deve)
		stmts.push(
			tdb.prepare(
				`INSERT INTO customer_moves (tenant_id, id, customer_id, tipo, valor_cent, forma, user_id, obs)
				 SELECT ?1, ?2, ?3, 'PAGAMENTO', -MIN(?4, saldo_cent), ?5, ?6, 'Recebido pelo Financeiro'
				   FROM customers WHERE tenant_id = ?1 AND id = ?3 AND saldo_cent > 0 AND ${entrou}`,
				uuid(), t.customer_id, b.valorCent, b.forma, userId,
			),
			tdb.prepare(
				`UPDATE customers SET saldo_cent = MAX(0, saldo_cent - ?3), updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE tenant_id = ?1 AND id = ?2 AND ${entrou}`,
				t.customer_id, b.valorCent,
			),
		);
	}
	const r = await tdb.batch(stmts);
	if (!r[0].meta.changes) throw new HTTPException(409, { message: "Esta conta já foi baixada ou cancelada" });
}

/** Desfaz a baixa (pagamento lançado errado, boleto estornado). */
async function estornar(tdb: TenantDb, t: Titulo) {
	if (t.status !== "PAGO") throw new HTTPException(409, { message: "Só dá para estornar uma conta paga" });
	const stmts: D1PreparedStatement[] = [
		tdb.prepare("UPDATE fin_titulos SET status = 'ABERTO', pago_cent = NULL, pago_em = NULL, atualizado_em = strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE tenant_id = ?1 AND id = ?2", t.id),
		tdb.prepare("DELETE FROM fin_movimentos WHERE tenant_id = ?1 AND titulo_id = ?2", t.id),
	];
	if (t.origem === "FIADO" && t.customer_id && t.pago_cent) {
		stmts.push(
			tdb.prepare(
				"INSERT INTO customer_moves (tenant_id, id, customer_id, tipo, valor_cent, obs) VALUES (?1, ?2, ?3, 'ESTORNO', ?4, 'Pagamento estornado no Financeiro')",
				uuid(), t.customer_id, t.pago_cent,
			),
			tdb.prepare("UPDATE customers SET saldo_cent = saldo_cent + ?3, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE tenant_id = ?1 AND id = ?2", t.customer_id, t.pago_cent),
		);
	}
	await tdb.batch(stmts);
}

/** Conta onde caem os recebimentos do Asaas: a escolhida na integração, ou uma carteira "Asaas" criada na hora. */
async function contaDoAsaas(tdb: TenantDb, escolhida: string | null) {
	if (escolhida && (await tdb.first("SELECT 1 FROM fin_contas WHERE tenant_id = ?1 AND id = ?2", escolhida))) return escolhida;
	const ja = await tdb.first<{ id: string }>("SELECT id FROM fin_contas WHERE tenant_id = ?1 AND nome = 'Asaas' AND tipo = 'CARTEIRA'");
	if (ja) return ja.id;
	const id = uuid();
	await tdb.run("INSERT INTO fin_contas (tenant_id, id, nome, tipo) VALUES (?1, ?2, 'Asaas', 'CARTEIRA')", id);
	return id;
}

/** Emite boleto/Pix de um título no Asaas da loja e guarda a cobrança. */
async function emitirETravar(
	tdb: TenantDb,
	cli: NonNullable<Awaited<ReturnType<typeof asaasDaLoja>>>,
	t: Titulo,
	cfg: { multa_pct: number; juros_mes_pct: number },
	customerId?: string,
) {
	const r = await emitirCobrancaAsaas(cli, {
		id: t.id, descricao: `${t.descricao}${t.parcelas > 1 ? ` (${t.parcela}/${t.parcelas})` : ""}`, valorCent: t.valor_cent, vencimento: t.vencimento,
		nome: t.pessoa_nome!, doc: t.pessoa_doc!, email: t.pessoa_email, telefone: t.pessoa_telefone,
		multaPct: t.multa_pct ?? cfg.multa_pct, jurosMesPct: t.juros_mes_pct ?? cfg.juros_mes_pct, customerId,
	});
	const id = uuid();
	await tdb.run(
		`INSERT INTO fin_cobrancas (tenant_id, id, titulo_id, provedor, externo_id, valor_cent, vencimento, link, boleto_url, linha_digitavel, pix_copia_cola)
		 VALUES (?1, ?2, ?3, 'ASAAS', ?4, ?5, ?6, ?7, ?8, ?9, ?10)`,
		id, t.id, r.cobranca.id, t.valor_cent, t.vencimento, r.cobranca.invoiceUrl ?? null, r.cobranca.bankSlipUrl ?? null, r.linha, r.pix,
	);
	return { id, link: r.cobranca.invoiceUrl ?? null, boletoUrl: r.cobranca.bankSlipUrl ?? null, linha: r.linha, pix: r.pix, customerId: r.customerId };
}

/** Usado pelo webhook: baixa o título de uma cobrança paga (idempotente). */
export async function baixarPorCobranca(tdb: TenantDb, cobrancaId: string, valorCent: number, dataPg: string, forma: string, contaEscolhida: string | null) {
	const cob = await tdb.first<{ titulo_id: string; status: string }>("SELECT titulo_id, status FROM fin_cobrancas WHERE tenant_id = ?1 AND id = ?2", cobrancaId);
	if (!cob) return;
	await tdb.run("UPDATE fin_cobrancas SET status = 'PAGA', atualizado_em = strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE tenant_id = ?1 AND id = ?2", cobrancaId);
	const t = await tdb.first<Titulo>(`SELECT ${COLS_TITULO} FROM fin_titulos WHERE tenant_id = ?1 AND id = ?2`, cob.titulo_id);
	if (!t || t.status !== "ABERTO") return;
	await baixar(tdb, t, { contaId: await contaDoAsaas(tdb, contaEscolhida), valorCent, data: dataPg, forma }, null).catch((e) => {
		if (!(e instanceof HTTPException && e.status === 409)) throw e;
	});
}

/** Usado pelo webhook: cobrança estornada ou apagada no Asaas. */
export async function desfazerCobranca(tdb: TenantDb, cobrancaId: string) {
	const cob = await tdb.first<{ titulo_id: string; status: string }>("SELECT titulo_id, status FROM fin_cobrancas WHERE tenant_id = ?1 AND id = ?2", cobrancaId);
	if (!cob) return;
	await tdb.run("UPDATE fin_cobrancas SET status = 'CANCELADA', atualizado_em = strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE tenant_id = ?1 AND id = ?2", cobrancaId);
	if (cob.status !== "PAGA") return;
	const t = await tdb.first<Titulo>(`SELECT ${COLS_TITULO} FROM fin_titulos WHERE tenant_id = ?1 AND id = ?2`, cob.titulo_id);
	if (t?.status === "PAGO") await estornar(tdb, t);
}

/**
 * Fiado pago no caixa: abate os títulos de fiado em aberto do cliente, do mais antigo para o mais novo
 * (para a régua não cobrar o que já foi pago). Devolve as cobranças do Asaas que ficaram sem efeito.
 */
export async function abaterFiado(tdb: TenantDb, customerId: string, valorCent: number): Promise<string[]> {
	const abertos = await tdb.all<{ id: string; valor_cent: number }>(
		"SELECT id, valor_cent FROM fin_titulos WHERE tenant_id = ?1 AND customer_id = ?2 AND origem = 'FIADO' AND status = 'ABERTO' ORDER BY vencimento, criado_em",
		customerId,
	);
	if (!abertos.length) return [];
	let resta = valorCent;
	const hoje = hojeBrasilia();
	const stmts: D1PreparedStatement[] = [];
	const quitados: string[] = [];
	for (const t of abertos) {
		if (resta <= 0) break;
		if (resta >= t.valor_cent) {
			stmts.push(tdb.prepare("UPDATE fin_titulos SET status = 'PAGO', pago_cent = valor_cent, pago_em = ?3, obs = COALESCE(obs || ' · ', '') || 'Pago no caixa', atualizado_em = strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE tenant_id = ?1 AND id = ?2", t.id, hoje));
			quitados.push(t.id);
			resta -= t.valor_cent;
		} else {
			stmts.push(tdb.prepare("UPDATE fin_titulos SET valor_cent = valor_cent - ?3, obs = COALESCE(obs || ' · ', '') || 'Parte paga no caixa', atualizado_em = strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE tenant_id = ?1 AND id = ?2", t.id, resta));
			resta = 0;
		}
	}
	await tdb.batch(stmts);
	if (!quitados.length) return [];
	const cobs = await tdb.all<{ id: string; externo_id: string }>(
		"SELECT id, externo_id FROM fin_cobrancas WHERE tenant_id = ?1 AND status = 'PENDENTE' AND provedor = 'ASAAS' AND titulo_id IN (SELECT value FROM json_each(?2))",
		JSON.stringify(quitados),
	);
	if (cobs.length) await tdb.batch(cobs.map((c) => tdb.prepare("UPDATE fin_cobrancas SET status = 'CANCELADA' WHERE tenant_id = ?1 AND id = ?2", c.id)));
	return cobs.map((c) => c.externo_id);
}

export const financeiroRoutes = new Hono<AppEnv>()
	.use("*", requireGerente)
	.use("*", requireModulo("FINANCEIRO"))

	/** Painel: o mês em números, saldos e o que vence nos próximos dias. */
	.get("/resumo", async (c) => {
		const tdb = c.get("tdb");
		const hoje = hojeBrasilia();
		await sincronizarVendas(tdb, await inicioVendas(tdb, hoje), hoje);
		const mes = hoje.slice(0, 7);
		const [ini, fim] = [`${mes}-01`, `${mes}-31`];
		const cfg = await config(tdb);
		const [abertos, realizado, contas, proximos, fiado] = await Promise.all([
			tdb.all<{ tipo: string; vencidos: number; mes: number; total: number }>(
				`SELECT tipo, SUM(CASE WHEN vencimento < ?2 THEN valor_cent ELSE 0 END) AS vencidos,
				        SUM(CASE WHEN vencimento BETWEEN ?3 AND ?4 THEN valor_cent ELSE 0 END) AS mes, SUM(valor_cent) AS total
				   FROM fin_titulos WHERE tenant_id = ?1 AND status = 'ABERTO' GROUP BY tipo`,
				hoje, ini, fim,
			),
			tdb.all<{ tipo: string; total: number }>(
				"SELECT tipo, SUM(valor_cent) AS total FROM fin_movimentos WHERE tenant_id = ?1 AND transferencia_id IS NULL AND data BETWEEN ?2 AND ?3 GROUP BY tipo",
				ini, hoje,
			),
			saldosDasContas(tdb),
			tdb.all<Titulo>(`SELECT ${COLS_TITULO} FROM fin_titulos WHERE tenant_id = ?1 AND status = 'ABERTO' AND vencimento <= ?2 ORDER BY vencimento, tipo LIMIT 30`, somaDias(hoje, 7)),
			tdb.first<{ n: number; total: number }>("SELECT COUNT(*) AS n, COALESCE(SUM(saldo_cent), 0) AS total FROM customers WHERE tenant_id = ?1 AND saldo_cent > 0"),
		]);
		const a = (tipo: string) => abertos.find((x) => x.tipo === tipo);
		const r = (tipo: string) => realizado.find((x) => x.tipo === tipo)?.total ?? 0;
		const saldo = contas.reduce((s, x) => s + x.saldo_cent, 0);
		return c.json({
			hoje, mes,
			receber: { mes: a("RECEBER")?.mes ?? 0, vencidos: a("RECEBER")?.vencidos ?? 0, total: a("RECEBER")?.total ?? 0 },
			pagar: { mes: a("PAGAR")?.mes ?? 0, vencidos: a("PAGAR")?.vencidos ?? 0, total: a("PAGAR")?.total ?? 0 },
			realizado: { entradas: r("ENTRADA"), saidas: r("SAIDA") },
			saldo, saldoPrevisto: saldo + (a("RECEBER")?.total ?? 0) - (a("PAGAR")?.total ?? 0),
			contas,
			proximos: proximos.map((t) => comSituacao(t, hoje, cfg)),
			fiado: { clientes: fiado?.n ?? 0, total: fiado?.total ?? 0 },
		});
	})

	// ----- Títulos -----------------------------------------------------------------
	.get("/titulos", async (c) => {
		const tdb = c.get("tdb");
		const hoje = hojeBrasilia();
		const tipo = c.req.query("tipo") === "PAGAR" ? "PAGAR" : "RECEBER";
		const sit = c.req.query("situacao") ?? "abertos";
		const q = (c.req.query("q") ?? "").trim().toLowerCase();
		const de = c.req.query("de") ?? "0000-01-01";
		const ate = c.req.query("ate") ?? "9999-12-31";
		const filtro =
			sit === "pagos" ? "status = 'PAGO'" : sit === "vencidos" ? "status = 'ABERTO' AND vencimento < ?5" : sit === "todos" ? "status <> 'CANCELADO'" : sit === "cancelados" ? "status = 'CANCELADO'" : "status = 'ABERTO'";
		const ordem = sit === "pagos" ? "pago_em DESC" : "vencimento, criado_em";
		const lista = await tdb.all<Titulo>(
			`SELECT ${COLS_TITULO} FROM fin_titulos
			  WHERE tenant_id = ?1 AND tipo = ?2 AND ${filtro} AND ${sit === "pagos" ? "pago_em" : "vencimento"} BETWEEN ?3 AND ?4
			    AND (?6 = '' OR lower(descricao) LIKE '%' || ?6 || '%' OR lower(COALESCE(pessoa_nome, '')) LIKE '%' || ?6 || '%')
			  ORDER BY ${ordem} LIMIT 500`,
			tipo, de, ate, hoje, q,
		);
		const cobs = await tdb.all<{ titulo_id: string; status: string; link: string | null }>(
			"SELECT titulo_id, status, link FROM fin_cobrancas WHERE tenant_id = ?1 AND status <> 'CANCELADA' AND titulo_id IN (SELECT value FROM json_each(?2))",
			JSON.stringify(lista.map((t) => t.id)),
		);
		const cfg = await config(tdb);
		return c.json({
			hoje,
			titulos: lista.map((t) => ({ ...comSituacao(t, hoje, cfg), cobranca: cobs.find((x) => x.titulo_id === t.id) ?? null })),
			total: lista.reduce((s, t) => s + (t.status === "PAGO" ? (t.pago_cent ?? 0) : t.valor_cent), 0),
		});
	})

	.get("/titulos/:id", async (c) => {
		const tdb = c.get("tdb");
		const t = await titulo(tdb, c.req.param("id"));
		const [cobrancas, lembretes, movimentos] = await Promise.all([
			tdb.all("SELECT id, provedor, status, valor_cent, vencimento, link, boleto_url, linha_digitavel, pix_copia_cola, criado_em FROM fin_cobrancas WHERE tenant_id = ?1 AND titulo_id = ?2 ORDER BY criado_em DESC", t.id),
			tdb.all("SELECT etapa, canal, destino, status, erro, criado_em FROM fin_lembretes WHERE tenant_id = ?1 AND titulo_id = ?2 ORDER BY criado_em DESC", t.id),
			tdb.all("SELECT id, conta_id, valor_cent, data, forma FROM fin_movimentos WHERE tenant_id = ?1 AND titulo_id = ?2", t.id),
		]);
		return c.json({ titulo: comSituacao(t, hojeBrasilia(), await config(tdb)), cobrancas, lembretes, movimentos });
	})

	.post("/titulos", async (c) => {
		const d = tituloSchema.parse(await c.req.json());
		const tdb = c.get("tdb");
		await exigirConta(tdb, d.contaId);
		await exigirCategoria(tdb, d.categoriaId);
		let pessoa = d.pessoa ?? {};
		if (d.customerId) {
			const cli = await tdb.first<{ nome: string; documento: string | null; telefone: string | null }>("SELECT nome, documento, telefone FROM customers WHERE tenant_id = ?1 AND id = ?2", d.customerId);
			if (!cli) throw new HTTPException(404, { message: "Cliente não encontrado" });
			pessoa = { nome: pessoa.nome || cli.nome, doc: pessoa.doc || cli.documento, telefone: pessoa.telefone || cli.telefone, email: pessoa.email };
		}
		const partes =
			d.modo === "PARCELADO"
				? parcelar(d.valorCent, d.parcelas, d.vencimento)
				: d.modo === "REPETIR"
					? parcelar(d.valorCent * d.parcelas, d.parcelas, d.vencimento)
					: parcelar(d.valorCent, 1, d.vencimento);
		const grupo = partes.length > 1 ? uuid() : null;
		const ids = partes.map(() => uuid());
		await tdb.batch(
			partes.map((p, k) =>
				tdb.prepare(
					`INSERT INTO fin_titulos (tenant_id, id, tipo, descricao, pessoa_nome, pessoa_doc, pessoa_email, pessoa_telefone, customer_id, categoria_id, conta_id,
					   valor_cent, vencimento, parcela, parcelas, grupo_id, obs, user_id)
					 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16, ?17, ?18)`,
					ids[k], d.tipo, d.descricao, pessoa.nome || null, pessoa.doc || null, pessoa.email || null, pessoa.telefone || null, d.customerId ?? null,
					d.categoriaId ?? null, d.contaId ?? null, p.valorCent, p.vencimento, p.parcela, partes.length, grupo, d.obs || null, c.get("auth").userId,
				),
			),
		);
		return c.json({ ok: true, ids }, 201);
	})

	.put("/titulos/:id", async (c) => {
		const d = edicaoSchema.parse(await c.req.json());
		const tdb = c.get("tdb");
		const t = await titulo(tdb, c.req.param("id"));
		if (t.status !== "ABERTO") throw new HTTPException(409, { message: "Só dá para editar uma conta em aberto" });
		await exigirConta(tdb, d.contaId);
		await exigirCategoria(tdb, d.categoriaId);
		const pend = await tdb.first("SELECT 1 FROM fin_cobrancas WHERE tenant_id = ?1 AND titulo_id = ?2 AND status = 'PENDENTE'", t.id);
		if (pend && (d.valorCent !== t.valor_cent || d.vencimento !== t.vencimento)) {
			throw new HTTPException(409, { message: "Esta conta tem boleto/Pix emitido. Cancele a cobrança antes de mudar valor ou vencimento." });
		}
		const p = d.pessoa ?? {};
		await tdb.run(
			`UPDATE fin_titulos SET descricao = ?3, pessoa_nome = ?4, pessoa_doc = ?5, pessoa_email = ?6, pessoa_telefone = ?7, categoria_id = ?8, conta_id = ?9,
			   valor_cent = ?10, vencimento = ?11, obs = ?12, atualizado_em = strftime('%Y-%m-%dT%H:%M:%fZ','now')
			  WHERE tenant_id = ?1 AND id = ?2`,
			t.id, d.descricao, p.nome || t.pessoa_nome, p.doc || t.pessoa_doc, p.email ?? t.pessoa_email, p.telefone || t.pessoa_telefone,
			d.categoriaId ?? null, d.contaId ?? null, d.valorCent, d.vencimento, d.obs || null,
		);
		return c.json({ ok: true });
	})

	.post("/titulos/:id/baixar", async (c) => {
		const d = baixaSchema.parse(await c.req.json());
		const tdb = c.get("tdb");
		const t = await titulo(tdb, c.req.param("id"));
		if (t.status !== "ABERTO") throw new HTTPException(409, { message: "Esta conta já foi baixada ou cancelada" });
		await exigirConta(tdb, d.contaId);
		await baixar(tdb, t, d, c.get("auth").userId);
		// cobrança em aberto no Asaas para um título pago por fora: cancela lá também
		await cancelarCobrancas(c.env, tdb, t.id);
		return c.json({ ok: true });
	})

	.post("/titulos/:id/estornar", async (c) => {
		const tdb = c.get("tdb");
		await estornar(tdb, await titulo(tdb, c.req.param("id")));
		return c.json({ ok: true });
	})

	.post("/titulos/:id/cancelar", async (c) => {
		const tdb = c.get("tdb");
		const t = await titulo(tdb, c.req.param("id"));
		if (t.status !== "ABERTO") throw new HTTPException(409, { message: "Só dá para cancelar uma conta em aberto" });
		await cancelarCobrancas(c.env, tdb, t.id);
		await tdb.run("UPDATE fin_titulos SET status = 'CANCELADO', atualizado_em = strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE tenant_id = ?1 AND id = ?2", t.id);
		return c.json({ ok: true });
	})

	/** Boleto + Pix pelo Asaas da loja. */
	.post("/titulos/:id/cobranca", async (c) => {
		const tdb = c.get("tdb");
		const t = await titulo(tdb, c.req.param("id"));
		if (t.tipo !== "RECEBER" || t.status !== "ABERTO") throw new HTTPException(409, { message: "Só dá para cobrar uma conta a receber em aberto" });
		if (!t.pessoa_nome || !t.pessoa_doc) throw new HTTPException(422, { message: "Para emitir boleto/Pix informe o nome e o CPF/CNPJ do cliente nesta conta." });
		const hoje = hojeBrasilia();
		if (t.vencimento < hoje) throw new HTTPException(422, { message: "A conta está vencida: mude o vencimento para hoje ou depois antes de emitir o boleto." });
		const ja = await tdb.first("SELECT 1 FROM fin_cobrancas WHERE tenant_id = ?1 AND titulo_id = ?2 AND status = 'PENDENTE'", t.id);
		if (ja) throw new HTTPException(409, { message: "Esta conta já tem boleto/Pix emitido" });
		const cli = await asaasDaLoja(c.env, c.env.DB, tdb.tenantId);
		if (!cli) throw new HTTPException(409, { message: "Ligue o Asaas da loja em Financeiro › Configurar para emitir boleto e Pix." });
		const r = await emitirETravar(tdb, cli, t, await config(tdb));
		return c.json({ ok: true, cobranca: r }, 201);
	})

	/**
	 * Lembrete pelo WhatsApp do lojista: devolve o link wa.me com a mensagem pronta
	 * (mesmo texto da régua, com link/Pix do boleto se houver) e registra no histórico.
	 */
	.post("/titulos/:id/whatsapp", async (c) => {
		const tdb = c.get("tdb");
		const t = await titulo(tdb, c.req.param("id"));
		if (t.tipo !== "RECEBER" || t.status !== "ABERTO") throw new HTTPException(409, { message: "Só dá para lembrar uma conta a receber em aberto" });
		const hoje = hojeBrasilia();
		const loja = await tdb.tenant<{ razao_social: string; nome_fantasia: string | null }>("razao_social, nome_fantasia");
		const cob = await tdb.first<{ link: string | null; pix_copia_cola: string | null }>(
			"SELECT link, pix_copia_cola FROM fin_cobrancas WHERE tenant_id = ?1 AND titulo_id = ?2 AND status = 'PENDENTE' ORDER BY criado_em DESC LIMIT 1", t.id,
		);
		const cfg = await config(tdb);
		const atraso = encargos(t.valor_cent, t.vencimento, hoje, t.multa_pct ?? cfg.multa_pct, t.juros_mes_pct ?? cfg.juros_mes_pct);
		const etapa = diasEntre(t.vencimento, hoje);
		const msg = textoLembrete({
			loja: loja?.nome_fantasia || loja?.razao_social || "Loja", cliente: t.pessoa_nome || "cliente",
			descricao: `${t.descricao}${t.parcelas > 1 ? ` (${t.parcela}/${t.parcelas})` : ""}`,
			// sem boleto emitido, o atraso já vai com multa e juros; com boleto, o banco calcula
			valorCent: cob ? t.valor_cent : atraso.totalCent, vencimento: t.vencimento, etapa, link: cob?.link, pix: cob?.pix_copia_cola,
		});
		const link = linkWhatsapp(t.pessoa_telefone, msg.texto);
		if (!link) throw new HTTPException(422, { message: "Informe o celular do cliente com DDD nesta conta (Editar) para mandar pelo WhatsApp." });
		await tdb.run(
			`INSERT INTO fin_lembretes (tenant_id, id, titulo_id, etapa, canal, destino, status) VALUES (?1, ?2, ?3, ?4, 'WHATSAPP', ?5, 'ENVIADO')
			 ON CONFLICT(tenant_id, titulo_id, etapa, canal) DO UPDATE SET destino = excluded.destino, criado_em = strftime('%Y-%m-%dT%H:%M:%fZ','now')`,
			uuid(), t.id, etapa, t.pessoa_telefone,
		);
		return c.json({ ok: true, link, texto: msg.texto });
	})

	.post("/titulos/:id/cobranca/cancelar", async (c) => {
		const tdb = c.get("tdb");
		const t = await titulo(tdb, c.req.param("id"));
		await cancelarCobrancas(c.env, tdb, t.id);
		return c.json({ ok: true });
	})

	// ----- Carnê (todas as parcelas de uma venda parcelada) ------------------------------------
	/** Parcelas do grupo com o boleto/Pix de cada uma, para imprimir o carnê. */
	.get("/grupos/:grupoId", async (c) => {
		const tdb = c.get("tdb");
		const titulos = await tdb.all<Titulo>(`SELECT ${COLS_TITULO} FROM fin_titulos WHERE tenant_id = ?1 AND grupo_id = ?2 AND status <> 'CANCELADO' ORDER BY parcela, vencimento`, c.req.param("grupoId"));
		if (!titulos.length) throw new HTTPException(404, { message: "Parcelamento não encontrado" });
		const cobs = await tdb.all<{ titulo_id: string; link: string | null; boleto_url: string | null; linha_digitavel: string | null; pix_copia_cola: string | null }>(
			"SELECT titulo_id, link, boleto_url, linha_digitavel, pix_copia_cola FROM fin_cobrancas WHERE tenant_id = ?1 AND status = 'PENDENTE' AND titulo_id IN (SELECT value FROM json_each(?2))",
			JSON.stringify(titulos.map((t) => t.id)),
		);
		const loja = await tdb.tenant<{ razao_social: string; nome_fantasia: string | null; cnpj: string; telefone: string | null }>("razao_social, nome_fantasia, cnpj, telefone");
		return c.json({ loja, titulos: titulos.map((t) => ({ ...t, cobranca: cobs.find((x) => x.titulo_id === t.id) ?? null })) });
	})

	/** Emite o boleto/Pix de todas as parcelas em aberto que ainda não têm (o carnê). */
	.post("/grupos/:grupoId/cobrancas", async (c) => {
		const tdb = c.get("tdb");
		const titulos = await tdb.all<Titulo>(
			`SELECT ${COLS_TITULO} FROM fin_titulos t WHERE tenant_id = ?1 AND grupo_id = ?2 AND tipo = 'RECEBER' AND status = 'ABERTO'
			    AND NOT EXISTS (SELECT 1 FROM fin_cobrancas b WHERE b.tenant_id = t.tenant_id AND b.titulo_id = t.id AND b.status = 'PENDENTE')
			  ORDER BY parcela`,
			c.req.param("grupoId"),
		);
		if (!titulos.length) return c.json({ ok: true, emitidas: 0, puladas: [] });
		const sem = titulos.find((t) => !t.pessoa_nome || !t.pessoa_doc);
		if (sem) throw new HTTPException(422, { message: "Para emitir o carnê informe o nome e o CPF/CNPJ do cliente nas parcelas (Editar)." });
		const cli = await asaasDaLoja(c.env, c.env.DB, tdb.tenantId);
		if (!cli) throw new HTTPException(409, { message: "Ligue o Asaas da loja em Financeiro › Configurar para emitir boleto e Pix." });
		const cfg = await config(tdb);
		const hoje = hojeBrasilia();
		let customerId: string | undefined;
		let emitidas = 0;
		const puladas: { parcela: number; motivo: string }[] = [];
		for (const t of titulos) {
			if (t.vencimento < hoje) {
				puladas.push({ parcela: t.parcela, motivo: "vencida (mude o vencimento para emitir)" });
				continue;
			}
			try {
				customerId = (await emitirETravar(tdb, cli, t, cfg, customerId)).customerId;
				emitidas++;
			} catch (e) {
				puladas.push({ parcela: t.parcela, motivo: (e as Error).message });
			}
		}
		return c.json({ ok: true, emitidas, puladas });
	})

	// ----- Resultado (DRE simples, pelo caixa) ----------------------------------------------
	/**
	 * Receitas e despesas por categoria, mês a mês (o que efetivamente entrou e saiu; transferências fora).
	 * À parte, a margem das vendas pelo custo cadastrado nos produtos (estimativa).
	 */
	.get("/dre", async (c) => {
		const tdb = c.get("tdb");
		const hoje = hojeBrasilia();
		const ate = /^\d{4}-\d{2}$/.test(c.req.query("ate") ?? "") ? c.req.query("ate")! : hoje.slice(0, 7);
		const n = Math.min(12, Math.max(1, Number(c.req.query("meses")) || 6));
		const meses: string[] = [];
		for (let k = n - 1; k >= 0; k--) {
			const [a, m] = ate.split("-").map(Number);
			const d = new Date(Date.UTC(a, m - 1 - k, 1));
			meses.push(d.toISOString().slice(0, 7));
		}
		const ini = `${meses[0]}-01`;
		const fim = `${ate}-31`;
		await sincronizarVendas(tdb, await inicioVendas(tdb, hoje), hoje);
		const [movs, vendas] = await Promise.all([
			tdb.all<{ mes: string; tipo: string; nome: string; total: number }>(
				`SELECT substr(m.data, 1, 7) AS mes, m.tipo, COALESCE(cat.nome, 'Sem categoria') AS nome, SUM(m.valor_cent) AS total
				   FROM fin_movimentos m LEFT JOIN fin_categorias cat ON cat.tenant_id = m.tenant_id AND cat.id = m.categoria_id
				  WHERE m.tenant_id = ?1 AND m.transferencia_id IS NULL AND m.data BETWEEN ?2 AND ?3 GROUP BY 1, 2, 3`,
				ini, fim,
			),
			tdb.all<{ mes: string; vendido: number; custo: number; sem_custo: number }>(
				`SELECT substr(date(s.criado_em, '-3 hours'), 1, 7) AS mes,
				        SUM(i.qtd_milesimos * i.preco_cent / 1000.0 - i.desconto_cent) AS vendido,
				        SUM(CASE WHEN p.custo_cent IS NOT NULL THEN i.qtd_milesimos * p.custo_cent / 1000.0 ELSE 0 END) AS custo,
				        SUM(CASE WHEN p.custo_cent IS NULL THEN i.qtd_milesimos * i.preco_cent / 1000.0 - i.desconto_cent ELSE 0 END) AS sem_custo
				   FROM sales s JOIN sale_items i ON i.tenant_id = s.tenant_id AND i.sale_id = s.id
				   LEFT JOIN products p ON p.tenant_id = i.tenant_id AND p.id = i.product_id
				  WHERE s.tenant_id = ?1 AND s.status <> 'CANCELADA' AND s.criado_em >= ?2 AND s.criado_em < ?3
				  GROUP BY 1`,
				`${ini}T03:00:00.000Z`, `${somaDias(`${ate}-28`, 5).slice(0, 7)}-01T03:00:00.000Z`,
			),
		]);
		const grupo = (tipo: string) => {
			const nomes = [...new Set(movs.filter((m) => m.tipo === tipo).map((m) => m.nome))];
			return nomes
				.map((nome) => {
					const valores = Object.fromEntries(meses.map((mes) => [mes, movs.find((m) => m.tipo === tipo && m.nome === nome && m.mes === mes)?.total ?? 0]));
					return { nome, valores, total: Object.values(valores).reduce((a, b) => a + b, 0) };
				})
				.sort((a, b) => b.total - a.total);
		};
		const receitas = grupo("ENTRADA");
		const despesas = grupo("SAIDA");
		const soma = (g: typeof receitas) => Object.fromEntries(meses.map((mes) => [mes, g.reduce((s, x) => s + x.valores[mes], 0)]));
		const totalReceitas = soma(receitas);
		const totalDespesas = soma(despesas);
		return c.json({
			meses, receitas, despesas, totalReceitas, totalDespesas,
			resultado: Object.fromEntries(meses.map((mes) => [mes, totalReceitas[mes] - totalDespesas[mes]])),
			margem: Object.fromEntries(
				meses.map((mes) => {
					const v = vendas.find((x) => x.mes === mes);
					return [mes, { vendidoCent: Math.round(v?.vendido ?? 0), custoCent: Math.round(v?.custo ?? 0), semCustoCent: Math.round(v?.sem_custo ?? 0) }];
				}),
			),
		});
	})

	// ----- Fiado --------------------------------------------------------------------
	/** Clientes devendo no fiado e se já há conta a receber aberta para eles. */
	.get("/fiado", async (c) => {
		const tdb = c.get("tdb");
		const lista = await tdb.all(
			`SELECT c.id, c.nome, c.documento, c.telefone, c.saldo_cent,
			        (SELECT COALESCE(SUM(t.valor_cent), 0) FROM fin_titulos t WHERE t.tenant_id = c.tenant_id AND t.customer_id = c.id AND t.origem = 'FIADO' AND t.status = 'ABERTO') AS cobrando_cent,
			        (SELECT MAX(m.criado_em) FROM customer_moves m WHERE m.tenant_id = c.tenant_id AND m.customer_id = c.id AND m.tipo = 'COMPRA') AS ultima_compra
			   FROM customers c WHERE c.tenant_id = ?1 AND c.saldo_cent > 0 ORDER BY c.saldo_cent DESC`,
		);
		return c.json({ clientes: lista });
	})

	/** Transforma o que o cliente deve no fiado numa conta a receber (com lembrete e boleto/Pix). */
	.post("/fiado/:customerId/cobrar", async (c) => {
		const d = z.object({ vencimento: data, valorCent: cent.optional(), email: opc(z.string().trim().email("E-mail inválido").or(z.literal(""))) }).parse(await c.req.json());
		const tdb = c.get("tdb");
		const id = c.req.param("customerId");
		const cli = await tdb.first<{ nome: string; documento: string | null; telefone: string | null; saldo_cent: number }>(
			"SELECT nome, documento, telefone, saldo_cent FROM customers WHERE tenant_id = ?1 AND id = ?2", id,
		);
		if (!cli) throw new HTTPException(404, { message: "Cliente não encontrado" });
		const cobrando = await tdb.first<{ s: number }>("SELECT COALESCE(SUM(valor_cent), 0) AS s FROM fin_titulos WHERE tenant_id = ?1 AND customer_id = ?2 AND origem = 'FIADO' AND status = 'ABERTO'", id);
		const livre = cli.saldo_cent - (cobrando?.s ?? 0);
		const valor = d.valorCent ?? livre;
		if (valor <= 0) throw new HTTPException(409, { message: "Todo o fiado deste cliente já está em contas a receber" });
		if (valor > livre) throw new HTTPException(422, { message: `O cliente deve ${(livre / 100).toFixed(2).replace(".", ",")} que ainda não estão em cobrança` });
		const cat = await tdb.first<{ id: string }>("SELECT id FROM fin_categorias WHERE tenant_id = ?1 AND nome = 'Recebimento de fiado'");
		const tid = uuid();
		await tdb.run(
			`INSERT INTO fin_titulos (tenant_id, id, tipo, descricao, pessoa_nome, pessoa_doc, pessoa_email, pessoa_telefone, customer_id, categoria_id, valor_cent, vencimento, origem, origem_ref, user_id)
			 VALUES (?1, ?2, 'RECEBER', 'Fiado', ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, 'FIADO', ?7, ?11)`,
			tid, cli.nome, cli.documento, d.email || null, cli.telefone, id, cat?.id ?? null, valor, d.vencimento, c.get("auth").userId,
		);
		return c.json({ ok: true, id: tid }, 201);
	})

	// ----- Contas (caixa, bancos) e movimentos -----------------------------------------
	.get("/contas", async (c) => c.json({ contas: await saldosDasContas(c.get("tdb")) }))

	.post("/contas", async (c) => {
		const d = z.object({ nome: texto(60).min(2), tipo: z.enum(["CAIXA", "BANCO", "CARTEIRA"]), saldoInicialCent: z.number().int().default(0), saldoInicialEm: opc(data) }).parse(await c.req.json());
		const id = uuid();
		await c.get("tdb").run(
			"INSERT INTO fin_contas (tenant_id, id, nome, tipo, saldo_inicial_cent, saldo_inicial_em) VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
			id, d.nome, d.tipo, d.saldoInicialCent, d.saldoInicialEm ?? hojeBrasilia(),
		);
		return c.json({ ok: true, id }, 201);
	})

	.put("/contas/:id", async (c) => {
		const d = z.object({ nome: texto(60).min(2), saldoInicialCent: z.number().int(), saldoInicialEm: opc(data), ativo: z.boolean().default(true) }).parse(await c.req.json());
		const r = await c.get("tdb").run(
			"UPDATE fin_contas SET nome = ?3, saldo_inicial_cent = ?4, saldo_inicial_em = COALESCE(?5, saldo_inicial_em), ativo = ?6 WHERE tenant_id = ?1 AND id = ?2",
			c.req.param("id"), d.nome, d.saldoInicialCent, d.saldoInicialEm ?? null, d.ativo ? 1 : 0,
		);
		if (!r.meta.changes) throw new HTTPException(404, { message: "Conta não encontrada" });
		return c.json({ ok: true });
	})

	/** Entrada ou saída sem conta a pagar/receber (ex.: retirada do dono, depósito, tarifa). */
	.post("/movimentos", async (c) => {
		const d = z
			.object({ contaId: z.string().min(1), tipo: z.enum(["ENTRADA", "SAIDA"]), valorCent: cent, data, descricao: texto(140).min(2), categoriaId: opc(z.string()), forma: z.enum(FORMAS).optional() })
			.parse(await c.req.json());
		const tdb = c.get("tdb");
		await exigirConta(tdb, d.contaId);
		await exigirCategoria(tdb, d.categoriaId);
		const id = uuid();
		await tdb.run(
			"INSERT INTO fin_movimentos (tenant_id, id, conta_id, tipo, valor_cent, data, descricao, categoria_id, forma, user_id) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10)",
			id, d.contaId, d.tipo, d.valorCent, d.data, d.descricao, d.categoriaId ?? null, d.forma ?? null, c.get("auth").userId,
		);
		return c.json({ ok: true, id }, 201);
	})

	.post("/transferencias", async (c) => {
		const d = z.object({ de: z.string().min(1), para: z.string().min(1), valorCent: cent, data, descricao: opc(texto(140)) }).refine((x) => x.de !== x.para, "Escolha contas diferentes").parse(await c.req.json());
		const tdb = c.get("tdb");
		await exigirConta(tdb, d.de);
		await exigirConta(tdb, d.para);
		const tr = uuid();
		const desc = d.descricao || "Transferência entre contas";
		await tdb.batch([
			tdb.prepare("INSERT INTO fin_movimentos (tenant_id, id, conta_id, tipo, valor_cent, data, descricao, forma, transferencia_id, user_id) VALUES (?1, ?2, ?3, 'SAIDA', ?4, ?5, ?6, 'TRANSFERENCIA', ?7, ?8)", uuid(), d.de, d.valorCent, d.data, desc, tr, c.get("auth").userId),
			tdb.prepare("INSERT INTO fin_movimentos (tenant_id, id, conta_id, tipo, valor_cent, data, descricao, forma, transferencia_id, user_id) VALUES (?1, ?2, ?3, 'ENTRADA', ?4, ?5, ?6, 'TRANSFERENCIA', ?7, ?8)", uuid(), d.para, d.valorCent, d.data, desc, tr, c.get("auth").userId),
		]);
		return c.json({ ok: true }, 201);
	})

	/** Extrato: movimentos de um período (todas as contas ou uma). */
	.get("/movimentos", async (c) => {
		const tdb = c.get("tdb");
		const hoje = hojeBrasilia();
		const de = c.req.query("de") ?? `${hoje.slice(0, 7)}-01`;
		const ate = c.req.query("ate") ?? hoje;
		const conta = c.req.query("conta") ?? "";
		await sincronizarVendas(tdb, await inicioVendas(tdb, hoje), hoje);
		const movimentos = await tdb.all(
			`SELECT m.id, m.conta_id, m.titulo_id, m.tipo, m.valor_cent, m.data, m.descricao, m.categoria_id, m.forma, m.transferencia_id,
			        (m.titulo_id IS NULL AND m.transferencia_id IS NULL AND m.id NOT LIKE 'vendas:%' AND m.id NOT LIKE 'fiado:%') AS manual
			   FROM fin_movimentos m WHERE m.tenant_id = ?1 AND m.data BETWEEN ?2 AND ?3 AND (?4 = '' OR m.conta_id = ?4)
			  ORDER BY m.data DESC, m.criado_em DESC LIMIT 1000`,
			de, ate, conta,
		);
		return c.json({ de, ate, movimentos });
	})

	.delete("/movimentos/:id", async (c) => {
		const tdb = c.get("tdb");
		const id = c.req.param("id");
		const m = await tdb.first<{ titulo_id: string | null; transferencia_id: string | null }>("SELECT titulo_id, transferencia_id FROM fin_movimentos WHERE tenant_id = ?1 AND id = ?2", id);
		if (!m) throw new HTTPException(404, { message: "Lançamento não encontrado" });
		if (m.titulo_id) throw new HTTPException(409, { message: "Este lançamento é o pagamento de uma conta: use Estornar na conta" });
		if (id.startsWith("vendas:") || id.startsWith("fiado:")) throw new HTTPException(409, { message: "As vendas do caixa entram sozinhas e não podem ser apagadas aqui" });
		if (m.transferencia_id) await tdb.run("DELETE FROM fin_movimentos WHERE tenant_id = ?1 AND transferencia_id = ?2", m.transferencia_id);
		else await tdb.run("DELETE FROM fin_movimentos WHERE tenant_id = ?1 AND id = ?2", id);
		return c.json({ ok: true });
	})

	/**
	 * Fluxo de caixa por dia ou mês: realizado (movimentos) e previsto (contas em aberto pelo vencimento;
	 * as vencidas entram no dia de hoje, porque ainda podem ser pagas).
	 */
	.get("/fluxo", async (c) => {
		const tdb = c.get("tdb");
		const hoje = hojeBrasilia();
		const de = c.req.query("de") ?? `${hoje.slice(0, 7)}-01`;
		const ate = c.req.query("ate") ?? somaDias(de, 59);
		const porMes = c.req.query("agrupar") === "mes";
		await sincronizarVendas(tdb, await inicioVendas(tdb, hoje), hoje);
		const chave = porMes ? "substr(data, 1, 7)" : "data";
		const [real, prev, antes, cats] = await Promise.all([
			tdb.all<{ k: string; tipo: string; total: number }>(
				`SELECT ${chave} AS k, tipo, SUM(valor_cent) AS total FROM fin_movimentos
				  WHERE tenant_id = ?1 AND transferencia_id IS NULL AND data BETWEEN ?2 AND ?3 GROUP BY 1, 2`,
				de, ate,
			),
			tdb.all<{ k: string; tipo: string; total: number }>(
				`SELECT ${porMes ? "substr(MAX(vencimento, ?4), 1, 7)" : "MAX(vencimento, ?4)"} AS k, tipo, SUM(valor_cent) AS total FROM fin_titulos
				  WHERE tenant_id = ?1 AND status = 'ABERTO' AND MAX(vencimento, ?4) BETWEEN ?2 AND ?3 GROUP BY 1, 2`,
				de, ate, hoje,
			),
			saldosDasContas(tdb, somaDias(de, -1)),
			tdb.all<{ nome: string; tipo: string; total: number }>(
				`SELECT COALESCE(cat.nome, 'Sem categoria') AS nome, m.tipo, SUM(m.valor_cent) AS total
				   FROM fin_movimentos m LEFT JOIN fin_categorias cat ON cat.tenant_id = m.tenant_id AND cat.id = m.categoria_id
				  WHERE m.tenant_id = ?1 AND m.transferencia_id IS NULL AND m.data BETWEEN ?2 AND ?3 GROUP BY 1, 2 ORDER BY 3 DESC`,
				de, ate,
			),
		]);
		const chaves = new Set<string>();
		for (let d = de; d <= ate; d = somaDias(d, 1)) chaves.add(porMes ? d.slice(0, 7) : d);
		const v = (arr: { k: string; tipo: string; total: number }[], k: string, tipo: string) => arr.find((x) => x.k === k && x.tipo === tipo)?.total ?? 0;
		let saldo = antes.reduce((s, x) => s + x.saldo_cent, 0);
		const saldoInicial = saldo;
		const linhas = [...chaves].map((k) => {
			const entradas = v(real, k, "ENTRADA");
			const saidas = v(real, k, "SAIDA");
			const aReceber = v(prev, k, "RECEBER");
			const aPagar = v(prev, k, "PAGAR");
			saldo += entradas - saidas + aReceber - aPagar;
			return { periodo: k, entradas, saidas, aReceber, aPagar, saldo };
		});
		return c.json({ de, ate, hoje, agrupar: porMes ? "mes" : "dia", saldoInicial, linhas, categorias: cats });
	})

	// ----- Categorias ---------------------------------------------------------------
	.get("/categorias", async (c) =>
		c.json({ categorias: await c.get("tdb").all("SELECT id, nome, tipo, ativo FROM fin_categorias WHERE tenant_id = ?1 ORDER BY tipo DESC, nome") }),
	)
	.post("/categorias", async (c) => {
		const d = z.object({ nome: texto(60).min(2), tipo: z.enum(["RECEITA", "DESPESA"]) }).parse(await c.req.json());
		const id = uuid();
		await c.get("tdb").run("INSERT INTO fin_categorias (tenant_id, id, nome, tipo) VALUES (?1, ?2, ?3, ?4)", id, d.nome, d.tipo);
		return c.json({ ok: true, id }, 201);
	})
	.put("/categorias/:id", async (c) => {
		const d = z.object({ nome: texto(60).min(2), ativo: z.boolean() }).parse(await c.req.json());
		const r = await c.get("tdb").run("UPDATE fin_categorias SET nome = ?3, ativo = ?4 WHERE tenant_id = ?1 AND id = ?2", c.req.param("id"), d.nome, d.ativo ? 1 : 0);
		if (!r.meta.changes) throw new HTTPException(404, { message: "Categoria não encontrada" });
		return c.json({ ok: true });
	})

	// ----- Configuração: encargos, lembretes e Asaas da loja -----------------------------------
	.get("/config", async (c) => {
		const tdb = c.get("tdb");
		const cfg = await config(tdb);
		const integ = await tdb.first<{ ambiente: string; webhook_ok: number; conta_id: string | null; atualizado_em: string }>(
			"SELECT ambiente, webhook_ok, conta_id, atualizado_em FROM fin_integracoes WHERE tenant_id = ?1 AND provedor = 'ASAAS' AND ativo = 1",
		);
		const url = new URL(c.req.url);
		return c.json({
			multaPct: cfg.multa_pct, jurosMesPct: cfg.juros_mes_pct, lembretesAtivos: !!cfg.lembretes_ativos, etapas: lerEtapas(cfg.etapas),
			asaas: integ ? { ambiente: integ.ambiente, webhookOk: !!integ.webhook_ok, contaId: integ.conta_id, desde: integ.atualizado_em } : null,
			webhookUrl: `${url.origin}/api/webhooks/financeiro/asaas/${tdb.tenantId}`,
		});
	})

	.put("/config", async (c) => {
		const d = z
			.object({
				multaPct: z.number().min(0).max(2, "A multa por atraso é limitada a 2% (Código de Defesa do Consumidor)"),
				jurosMesPct: z.number().min(0).max(10),
				lembretesAtivos: z.boolean(),
				etapas: z.array(z.number().int().min(-30).max(60)).max(8),
			})
			.parse(await c.req.json());
		await c.get("tdb").run(
			`INSERT INTO fin_config (tenant_id, multa_pct, juros_mes_pct, lembretes_ativos, etapas) VALUES (?1, ?2, ?3, ?4, ?5)
			 ON CONFLICT(tenant_id) DO UPDATE SET multa_pct = ?2, juros_mes_pct = ?3, lembretes_ativos = ?4, etapas = ?5, atualizado_em = strftime('%Y-%m-%dT%H:%M:%fZ','now')`,
			d.multaPct, d.jurosMesPct, d.lembretesAtivos ? 1 : 0, JSON.stringify(lerEtapas(JSON.stringify(d.etapas))),
		);
		return c.json({ ok: true });
	})

	/** Liga o Asaas da loja: confere a chave, cadastra o aviso de pagamento e guarda tudo criptografado. */
	.put("/integracoes/asaas", async (c) => {
		const d = z
			.object({ chave: z.string().trim().min(20, "Cole a chave de API completa do Asaas").max(300), ambiente: z.enum(["PRODUCAO", "SANDBOX"]), contaId: opc(z.string()) })
			.parse(await c.req.json());
		const tdb = c.get("tdb");
		await exigirConta(tdb, d.contaId);
		const cli = { chave: d.chave, base: baseAsaas(c.env, d.ambiente) };
		await chamarAsaas(cli, "GET", "/customers?limit=1"); // chave errada → 422 com mensagem clara
		const token = randomToken(32);
		const url = `${new URL(c.req.url).origin}/api/webhooks/financeiro/asaas/${tdb.tenantId}`;
		const email = await tdb.first<{ email: string | null }>("SELECT email FROM users WHERE tenant_id = ?1 AND id = ?2", c.get("auth").userId);
		let webhookOk = 1;
		let aviso: string | null = null;
		try {
			await cadastrarWebhookAsaas(cli, url, token, email?.email ?? null);
		} catch (e) {
			webhookOk = 0;
			aviso = `A chave funciona, mas não consegui cadastrar o aviso de pagamento no Asaas (${(e as Error).message}). Cadastre à mão em Integrações › Webhooks com a URL e o token mostrados nesta tela, ou os pagamentos não vão baixar sozinhos.`;
		}
		await tdb.run(
			`INSERT INTO fin_integracoes (tenant_id, provedor, ambiente, credencial_enc, webhook_token, webhook_ok, conta_id) VALUES (?1, 'ASAAS', ?2, ?3, ?4, ?5, ?6)
			 ON CONFLICT(tenant_id, provedor) DO UPDATE SET ambiente = ?2, credencial_enc = ?3, webhook_token = ?4, webhook_ok = ?5, conta_id = ?6, ativo = 1,
			   atualizado_em = strftime('%Y-%m-%dT%H:%M:%fZ','now')`,
			d.ambiente, await encryptSecret(c.env, d.chave), token, webhookOk, d.contaId ?? null,
		);
		await tdb.run(
			"INSERT INTO audit_log (tenant_id, id, user_id, acao, alvo, dados_json) VALUES (?1, ?2, ?3, 'FIN_ASAAS_LIGADO', 'ASAAS', ?4)",
			uuid(), c.get("auth").userId, JSON.stringify({ ambiente: d.ambiente, webhookOk: !!webhookOk }),
		);
		// token só aparece agora, para o cadastro manual quando o automático falhar
		return c.json({ ok: true, webhookOk: !!webhookOk, aviso, ...(webhookOk ? {} : { webhookUrl: url, webhookToken: token }) });
	})

	.delete("/integracoes/asaas", async (c) => {
		await c.get("tdb").run("UPDATE fin_integracoes SET ativo = 0, atualizado_em = strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE tenant_id = ?1 AND provedor = 'ASAAS'");
		return c.json({ ok: true });
	});

/** Saldo de cada conta (até a data, inclusive; sem data = hoje). */
export async function saldosDasContas(tdb: TenantDb, ate = "9999-12-31") {
	return tdb.all<{ id: string; nome: string; tipo: string; ativo: number; saldo_inicial_cent: number; saldo_inicial_em: string | null; saldo_cent: number }>(
		`SELECT c.id, c.nome, c.tipo, c.ativo, c.saldo_inicial_cent, c.saldo_inicial_em,
		        c.saldo_inicial_cent + COALESCE((SELECT SUM(CASE WHEN m.tipo = 'ENTRADA' THEN m.valor_cent ELSE -m.valor_cent END)
		                                           FROM fin_movimentos m WHERE m.tenant_id = c.tenant_id AND m.conta_id = c.id AND m.data <= ?2), 0) AS saldo_cent
		   FROM fin_contas c WHERE c.tenant_id = ?1 ORDER BY c.ativo DESC, c.criado_em`,
		ate,
	);
}

/** Cancela no Asaas (e aqui) as cobranças pendentes de um título. */
export async function cancelarCobrancas(env: Env, tdb: TenantDb, tituloId: string) {
	const cobs = await tdb.all<{ id: string; externo_id: string; provedor: string }>(
		"SELECT id, externo_id, provedor FROM fin_cobrancas WHERE tenant_id = ?1 AND titulo_id = ?2 AND status = 'PENDENTE'", tituloId,
	);
	if (!cobs.length) return;
	const cli = await asaasDaLoja(env, env.DB, tdb.tenantId);
	for (const cb of cobs) {
		if (cli && cb.provedor === "ASAAS") await chamarAsaas(cli, "DELETE", `/payments/${encodeURIComponent(cb.externo_id)}`).catch((e) => console.error("cancelar cobrança", cb.externo_id, e));
		await tdb.run("UPDATE fin_cobrancas SET status = 'CANCELADA', atualizado_em = strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE tenant_id = ?1 AND id = ?2", cb.id);
	}
}

/** Cancela no Asaas cobranças que ficaram sem efeito (fiado pago no caixa). */
export async function cancelarNoAsaas(env: Env, tenantId: string, externos: string[]) {
	if (!externos.length) return;
	const cli = await asaasDaLoja(env, env.DB, tenantId);
	if (!cli) return;
	for (const id of externos) await chamarAsaas(cli, "DELETE", `/payments/${encodeURIComponent(id)}`).catch((e) => console.error("cancelar cobrança", id, e));
}
