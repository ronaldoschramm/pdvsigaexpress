import { Hono } from "hono";
import { HTTPException } from "hono/http-exception";
import { z } from "zod";
import type { AppEnv } from "../types";
import { requireGerente } from "../middleware/auth";
import { modulosDaLoja, requireModulo } from "../lib/modulos";
import { decryptSecret, encryptSecret, uuid } from "../lib/crypto";
import type { TenantDb } from "../lib/tenant-db";
import { emiteNfce } from "../lib/planos";
import { hojeBrasilia } from "../lib/cobranca";
import { nfseDadosSchema } from "../lib/nfse";
import {
	dividirPagamentos, editavel, faturarSchema, NOME_STATUS_OS, osDadosSchema, osItensSchema, podeFaturar, podeIrPara, proximosStatus,
	ratear, STATUS_ABERTOS, STATUS_OS, STATUS_RESERVA, totaisOs, valorItem, type OsItem, type StatusOs,
} from "../lib/os";
import { nfeDeVenda } from "./nfe";
import { gravarNfse } from "./nfse";

/**
 * Adicional Ordem de Serviço. Operadores abrem e acompanham as OS (técnico = operador);
 * cancelar e configurar é do gerente. O faturamento vira venda do caixa (estoque, fiado e
 * fechamento do caixa como uma venda comum) e, com o adicional de Notas, NF-e/NFS-e em rascunho.
 */

interface OsRow {
	id: string; numero: number; status: StatusOs; customer_id: string; cliente_nome: string; cliente_fone: string | null; cliente_doc: string | null;
	objeto_tipo: string; marca: string | null; modelo: string | null; identificacao: string | null; km: number | null; acessorios: string | null;
	estado_entrada: string | null; senha_enc: string | null; defeito: string; laudo: string | null; obs_interna: string | null; prioridade: string;
	prazo: string | null; tecnico_id: string | null; tecnico_nome: string | null; garantia_dias: number; desconto_cent: number; servicos_cent: number;
	pecas_cent: number; total_cent: number; orcamento_validade: string | null; aprovado_em: string | null; aprovado_por: string | null;
	aprovacao_forma: string | null; recusa_motivo: string | null; pronto_em: string | null; entregue_em: string | null; sale_id: string | null;
	sale_pecas_id: string | null; nfe_id: string | null; nfse_id: string | null; cancel_motivo: string | null; cancelado_em: string | null;
	criado_em: string; atualizado_em: string;
}
interface ItemRow { seq: number; tipo: "SERVICO" | "PECA"; servico_id: string | null; product_id: string | null; descricao: string; qtd_milesimos: number; preco_cent: number; desconto_cent: number }

const agora = () => new Date().toISOString();
const so = (s: string | null | undefined) => (s ?? "").replace(/\D/g, "");

/** Sugestões do campo "Tipo" enquanto o gerente não monta a lista da loja. */
const TIPOS_PADRAO = ["Celular", "Notebook", "Computador", "Tablet", "Videogame", "TV", "Impressora", "Carro", "Moto", "Ar-condicionado", "Geladeira", "Máquina de lavar"];
function lerTipos(json: string | null): string[] {
	if (json === null) return TIPOS_PADRAO;
	try {
		const v = JSON.parse(json);
		return Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : TIPOS_PADRAO;
	} catch {
		return TIPOS_PADRAO;
	}
}
const ultimoNumero = async (tdb: TenantDb) =>
	(await tdb.first<{ n: number }>("SELECT COALESCE(MAX(numero), 0) AS n FROM os_ordens WHERE tenant_id = ?1"))?.n ?? 0;

async function carregar(tdb: TenantDb, id: string) {
	const os = await tdb.first<OsRow>("SELECT * FROM os_ordens WHERE tenant_id = ?1 AND id = ?2", id);
	if (!os) throw new HTTPException(404, { message: "OS não encontrada" });
	return os;
}
const itensDa = (tdb: TenantDb, id: string) =>
	tdb.all<ItemRow>("SELECT seq, tipo, servico_id, product_id, descricao, qtd_milesimos, preco_cent, desconto_cent FROM os_itens WHERE tenant_id = ?1 AND os_id = ?2 ORDER BY seq", id);
const comoItem = (i: ItemRow): OsItem => ({
	tipo: i.tipo, servicoId: i.servico_id, productId: i.product_id, descricao: i.descricao, qtdMilesimos: i.qtd_milesimos, precoCent: i.preco_cent, descontoCent: i.desconto_cent,
});
const publica = (os: OsRow) => {
	const r: Record<string, unknown> = { ...os, tem_senha: !!os.senha_enc, proximos: proximosStatus(os.status) };
	delete r.senha_enc;
	return r;
};

function evento(tdb: TenantDb, osId: string, auth: { userId: string; nome: string }, x: { de?: string | null; para?: string | null; texto?: string | null }) {
	return tdb.prepare(
		"INSERT INTO os_eventos (tenant_id, id, os_id, status_de, status_para, texto, user_id, user_nome) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)",
		uuid(), osId, x.de ?? null, x.para ?? null, x.texto ?? null, auth.userId, auth.nome,
	);
}

/** Muda a situação só se ela ainda for a esperada (dois aparelhos ao mesmo tempo não atropelam). */
async function mudarStatus(tdb: TenantDb, os: OsRow, para: StatusOs, auth: { userId: string; nome: string }, texto: string | null, extras: Record<string, unknown> = {}) {
	const cols = Object.keys(extras);
	const sets = cols.map((k, n) => `${k} = ?${n + 5}`).join(", ");
	const r = await tdb.batch([
		tdb.prepare(
			`UPDATE os_ordens SET status = ?3, atualizado_em = ?4${sets ? `, ${sets}` : ""} WHERE tenant_id = ?1 AND id = ?2 AND status = '${os.status}'`,
			os.id, para, agora(), ...cols.map((k) => extras[k]),
		),
		evento(tdb, os.id, auth, { de: os.status, para, texto }),
	]);
	if (!r[0].meta.changes) throw new HTTPException(409, { message: "A OS mudou enquanto você mexia nela. Abra de novo." });
}

async function tecnico(tdb: TenantDb, id: string | null) {
	if (!id) return null;
	const u = await tdb.first<{ nome: string }>("SELECT nome FROM users WHERE tenant_id = ?1 AND id = ?2 AND ativo = 1", id);
	if (!u) throw new HTTPException(400, { message: "Técnico não encontrado" });
	return u.nome;
}

export const osRoutes = new Hono<AppEnv>()
	.use("*", requireModulo("OS"))

	// ----- Listas e apoio ------------------------------------------------------------------
	.get("/", async (c) => {
		const q = (c.req.query("q") ?? "").trim();
		const status = c.req.query("status") ?? "";
		const tecnicoId = c.req.query("tecnico") ?? "";
		const filtroStatus = status === "ABERTAS" ? `AND status IN (${STATUS_ABERTOS.map((s) => `'${s}'`).join(",")})` : status ? "AND status = ?2" : "";
		const ordens = await c.get("tdb").all(
			`SELECT id, numero, status, cliente_nome, cliente_fone, objeto_tipo, marca, modelo, identificacao, prioridade, prazo, tecnico_id, tecnico_nome,
			        total_cent, criado_em, atualizado_em, entregue_em
			   FROM os_ordens WHERE tenant_id = ?1 ${filtroStatus}
			    AND (?3 = '' OR tecnico_id = ?3)
			    AND (?4 = '' OR cliente_nome LIKE '%' || ?4 || '%' OR identificacao LIKE '%' || ?4 || '%' OR modelo LIKE '%' || ?4 || '%'
			         OR CAST(numero AS TEXT) = ?4 OR cliente_fone LIKE '%' || ?5 || '%')
			  ORDER BY CASE WHEN status IN ('ENTREGUE','CANCELADA') THEN 1 ELSE 0 END, prioridade = 'URGENTE' DESC, COALESCE(prazo, '9999') , numero DESC
			  LIMIT 300`,
			status, tecnicoId, q, so(q) || "#",
		);
		return c.json({ ordens, hoje: hojeBrasilia() });
	})

	/** Números do painel: abertas, prontas para retirar e atrasadas. */
	.get("/resumo", async (c) => {
		const hoje = hojeBrasilia();
		const r = await c.get("tdb").first<{ abertas: number; prontas: number; atrasadas: number; orcamentos: number }>(
			`SELECT SUM(status IN (${STATUS_ABERTOS.map((s) => `'${s}'`).join(",")})) AS abertas,
			        SUM(status = 'PRONTA') AS prontas,
			        SUM(status IN ('ABERTA','DIAGNOSTICO','APROVADA','EXECUCAO','AGUARDANDO_PECA') AND prazo IS NOT NULL AND prazo < ?2) AS atrasadas,
			        SUM(status = 'ORCAMENTO') AS orcamentos
			   FROM os_ordens WHERE tenant_id = ?1`,
			hoje,
		);
		return c.json({ abertas: r?.abertas ?? 0, prontas: r?.prontas ?? 0, atrasadas: r?.atrasadas ?? 0, orcamentos: r?.orcamentos ?? 0 });
	})

	.get("/tecnicos", async (c) => c.json({ tecnicos: await c.get("tdb").all("SELECT id, nome, papel FROM users WHERE tenant_id = ?1 AND ativo = 1 AND vinculo_user_id IS NULL ORDER BY nome") }))

	/** Serviços (mesmo cadastro da NFS-e). O código nacional é opcional aqui; a NFS-e cobra na emissão. */
	.get("/servicos", async (c) =>
		c.json({ servicos: await c.get("tdb").all("SELECT id, descricao, ctrib_nac, valor_cent FROM servicos WHERE tenant_id = ?1 AND ativo = 1 ORDER BY descricao") }),
	)
	.post("/servicos", requireGerente, async (c) => {
		const d = z
			.object({
				descricao: z.string().trim().min(2).max(200),
				valorCent: z.number().int().nonnegative().optional().nullable(),
				ctribNac: z.string().optional().nullable().transform((s) => so(s)).pipe(z.string().regex(/^(\d{6})?$/, "Código nacional: 6 números (ou deixe em branco)")),
			})
			.parse(await c.req.json());
		const id = uuid();
		await c.get("tdb").run("INSERT INTO servicos (tenant_id, id, descricao, ctrib_nac, valor_cent) VALUES (?1, ?2, ?3, ?4, ?5)", id, d.descricao, d.ctribNac, d.valorCent ?? null);
		return c.json({ ok: true, id }, 201);
	})

	/** Peças reservadas em OS aprovadas e ainda não entregues (por produto). */
	.get("/reservas", async (c) => {
		const reservas = await c.get("tdb").all<{ product_id: string; qtd: number }>(
			`SELECT i.product_id, SUM(i.qtd_milesimos) AS qtd FROM os_itens i JOIN os_ordens o ON o.tenant_id = i.tenant_id AND o.id = i.os_id
			  WHERE i.tenant_id = ?1 AND i.tipo = 'PECA' AND o.status IN (${STATUS_RESERVA.map((s) => `'${s}'`).join(",")}) GROUP BY i.product_id`,
		);
		// estoque dos produtos controlados (o técnico não tem a tela de estoque)
		const estoque = await c.get("tdb").all<{ id: string; estoque_milesimos: number }>(
			"SELECT id, estoque_milesimos FROM products WHERE tenant_id = ?1 AND ativo = 1 AND estoque_milesimos IS NOT NULL",
		);
		return c.json({ reservas: Object.fromEntries(reservas.map((r) => [r.product_id, r.qtd])), estoque: Object.fromEntries(estoque.map((p) => [p.id, p.estoque_milesimos])) });
	})

	.get("/config", async (c) => {
		const tdb = c.get("tdb");
		const [t, ult] = await Promise.all([
			tdb.tenant<{ os_termos: string | null; os_garantia_dias: number; os_tipos: string | null; os_proximo_numero: number | null }>(
				"os_termos, os_garantia_dias, os_tipos, os_proximo_numero",
			),
			ultimoNumero(tdb),
		]);
		return c.json({
			termos: t?.os_termos ?? "", garantiaDias: t?.os_garantia_dias ?? 90, tipos: lerTipos(t?.os_tipos ?? null),
			proximoNumero: Math.max(ult + 1, t?.os_proximo_numero ?? 1), ultimoNumero: ult,
			status: NOME_STATUS_OS, modulos: await modulosDaLoja(c.env.DB, tdb.tenantId),
		});
	})
	.put("/config", requireGerente, async (c) => {
		const d = z.object({
			termos: z.string().max(3000).default(""),
			garantiaDias: z.number().int().min(0).max(3650),
			tipos: z.array(z.string().trim().min(1).max(40)).max(100).optional(),
			proximoNumero: z.number().int().min(1).max(99_999_999).optional(),
		}).parse(await c.req.json());
		const tdb = c.get("tdb");
		const ult = await ultimoNumero(tdb);
		if (d.proximoNumero !== undefined && d.proximoNumero <= ult) {
			throw new HTTPException(422, { message: `O próximo número tem que ser maior que o da última OS (${ult}).` });
		}
		// sem repetir ("celular" = "Celular"; fica o primeiro escrito)
		const tipos = d.tipos?.filter((x, i, l) => l.findIndex((y) => y.toLocaleLowerCase("pt-BR") === x.toLocaleLowerCase("pt-BR")) === i);
		await c.env.DB.prepare(
			`UPDATE tenants SET os_termos = ?2, os_garantia_dias = ?3,
			        os_tipos = CASE WHEN ?4 THEN ?5 ELSE os_tipos END,
			        os_proximo_numero = CASE WHEN ?6 THEN ?7 ELSE os_proximo_numero END
			  WHERE id = ?1`,
		).bind(tdb.tenantId, d.termos.trim() || null, d.garantiaDias, tipos ? 1 : 0, tipos ? JSON.stringify(tipos) : null, d.proximoNumero !== undefined ? 1 : 0, d.proximoNumero ?? null).run();
		return c.json({ ok: true });
	})

	/** Relatório do período: entregues, faturamento, técnicos, tempo médio, peças mais usadas. */
	.get("/relatorio", async (c) => {
		const de = c.req.query("de") ?? hojeBrasilia().slice(0, 8) + "01";
		const ate = c.req.query("ate") ?? hojeBrasilia();
		const tdb = c.get("tdb");
		// entregue_em em UTC; o período é em datas de Brasília (-3h)
		const periodo = "date(o.entregue_em, '-3 hours') BETWEEN ?2 AND ?3";
		const [tot, tecnicos, pecas, situacoes] = await Promise.all([
			tdb.first<{ qtd: number; servicos: number; pecas: number; total: number; dias: number | null }>(
				`SELECT COUNT(*) AS qtd, COALESCE(SUM(servicos_cent),0) AS servicos, COALESCE(SUM(pecas_cent),0) AS pecas, COALESCE(SUM(total_cent),0) AS total,
				        AVG(julianday(entregue_em) - julianday(criado_em)) AS dias
				   FROM os_ordens o WHERE tenant_id = ?1 AND status = 'ENTREGUE' AND ${periodo}`, de, ate,
			),
			tdb.all(
				`SELECT COALESCE(tecnico_nome, 'Sem técnico') AS tecnico, COUNT(*) AS qtd, SUM(servicos_cent) AS servicos, SUM(total_cent) AS total
				   FROM os_ordens o WHERE tenant_id = ?1 AND status = 'ENTREGUE' AND ${periodo} GROUP BY 1 ORDER BY total DESC`, de, ate,
			),
			tdb.all(
				`SELECT i.descricao, SUM(i.qtd_milesimos) AS qtd, SUM(CAST(i.preco_cent * i.qtd_milesimos / 1000.0 AS INTEGER) - i.desconto_cent) AS total
				   FROM os_itens i JOIN os_ordens o ON o.tenant_id = i.tenant_id AND o.id = i.os_id
				  WHERE i.tenant_id = ?1 AND i.tipo = 'PECA' AND o.status = 'ENTREGUE' AND ${periodo} GROUP BY i.product_id, i.descricao ORDER BY qtd DESC LIMIT 15`, de, ate,
			),
			tdb.all("SELECT status, COUNT(*) AS qtd FROM os_ordens WHERE tenant_id = ?1 GROUP BY status"),
		]);
		return c.json({
			de, ate,
			entregues: tot?.qtd ?? 0, servicosCent: tot?.servicos ?? 0, pecasCent: tot?.pecas ?? 0, totalCent: tot?.total ?? 0,
			ticketMedioCent: tot?.qtd ? Math.round((tot.total ?? 0) / tot.qtd) : 0, diasMedios: tot?.dias == null ? null : Math.round(tot.dias * 10) / 10,
			tecnicos, pecas, situacoes,
		});
	})

	// ----- Uma OS --------------------------------------------------------------------------
	.get("/:id", async (c) => {
		const tdb = c.get("tdb");
		const os = await carregar(tdb, c.req.param("id"));
		const [itens, eventos] = await Promise.all([
			itensDa(tdb, os.id),
			tdb.all("SELECT status_de, status_para, texto, user_nome, criado_em FROM os_eventos WHERE tenant_id = ?1 AND os_id = ?2 ORDER BY criado_em", os.id),
		]);
		return c.json({ os: publica(os), itens, eventos });
	})

	/** Senha/padrão de desbloqueio: só quando o técnico pede (fica no histórico). */
	.get("/:id/senha", async (c) => {
		const tdb = c.get("tdb");
		const os = await carregar(tdb, c.req.param("id"));
		if (!os.senha_enc) return c.json({ senha: null });
		await evento(tdb, os.id, c.get("auth"), { texto: "Viu a senha do aparelho" }).run();
		return c.json({ senha: await decryptSecret(c.env, os.senha_enc) });
	})

	/** Abre a OS (número sequencial da loja). */
	.post("/", async (c) => {
		const d = osDadosSchema.parse(await c.req.json());
		const tdb = c.get("tdb");
		const auth = c.get("auth");
		const cli = await tdb.first<{ nome: string; telefone: string | null; documento: string | null }>(
			"SELECT nome, telefone, documento FROM customers WHERE tenant_id = ?1 AND id = ?2", d.customerId,
		);
		if (!cli) throw new HTTPException(400, { message: "Cliente não encontrado" });
		const tec = await tecnico(tdb, d.tecnicoId);
		const t = await tdb.tenant<{ os_garantia_dias: number }>("os_garantia_dias");
		const senha = d.senha ? await encryptSecret(c.env, d.senha) : null;
		const id = uuid();
		for (let tentativa = 0; tentativa < 5; tentativa++) {
			try {
				await tdb.batch([
					tdb.prepare(
						`INSERT INTO os_ordens (tenant_id, id, numero, customer_id, cliente_nome, cliente_fone, cliente_doc, objeto_tipo, marca, modelo, identificacao, km,
						        acessorios, estado_entrada, senha_enc, defeito, laudo, obs_interna, prioridade, prazo, tecnico_id, tecnico_nome, garantia_dias, orcamento_validade, user_id)
						 SELECT ?1, ?2, MAX(COALESCE(MAX(numero), 0) + 1, COALESCE((SELECT os_proximo_numero FROM tenants WHERE id = ?1), 1)), ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16, ?17, ?18, ?19, ?20, ?21, ?22, ?23, ?24
						   FROM os_ordens WHERE tenant_id = ?1`,
						id, d.customerId, cli.nome, cli.telefone, cli.documento, d.objetoTipo, d.marca, d.modelo, d.identificacao, d.km ?? null,
						d.acessorios, d.estadoEntrada, senha, d.defeito, d.laudo, d.obsInterna, d.prioridade, d.prazo, d.tecnicoId, tec,
						d.garantiaDias ?? t?.os_garantia_dias ?? 90, d.orcamentoValidade, auth.userId,
					),
					evento(tdb, id, auth, { para: "ABERTA", texto: "OS aberta" }),
				]);
				break;
			} catch (e) {
				// dois aparelhos abrindo OS no mesmo instante: tenta o próximo número
				if (!/UNIQUE/i.test(String(e)) || tentativa === 4) throw e;
			}
		}
		const os = await carregar(tdb, id);
		return c.json({ ok: true, id, numero: os.numero }, 201);
	})

	/** Altera os dados da OS (cliente, aparelho, defeito, laudo, prazo, técnico…). */
	.put("/:id", async (c) => {
		const tdb = c.get("tdb");
		const os = await carregar(tdb, c.req.param("id"));
		if (!editavel(os.status)) throw new HTTPException(409, { message: "OS entregue ou cancelada não pode ser alterada" });
		const d = osDadosSchema.parse(await c.req.json());
		const cli = await tdb.first<{ nome: string; telefone: string | null; documento: string | null }>(
			"SELECT nome, telefone, documento FROM customers WHERE tenant_id = ?1 AND id = ?2", d.customerId,
		);
		if (!cli) throw new HTTPException(400, { message: "Cliente não encontrado" });
		const tec = await tecnico(tdb, d.tecnicoId);
		const senha = d.senha === undefined ? os.senha_enc : d.senha ? await encryptSecret(c.env, d.senha) : null;
		await tdb.batch([
			tdb.prepare(
				`UPDATE os_ordens SET customer_id = ?3, cliente_nome = ?4, cliente_fone = ?5, cliente_doc = ?6, objeto_tipo = ?7, marca = ?8, modelo = ?9, identificacao = ?10,
				        km = ?11, acessorios = ?12, estado_entrada = ?13, senha_enc = ?14, defeito = ?15, laudo = ?16, obs_interna = ?17, prioridade = ?18, prazo = ?19,
				        tecnico_id = ?20, tecnico_nome = ?21, garantia_dias = COALESCE(?22, garantia_dias), orcamento_validade = ?23, atualizado_em = ?24
				  WHERE tenant_id = ?1 AND id = ?2`,
				os.id, d.customerId, cli.nome, cli.telefone, cli.documento, d.objetoTipo, d.marca, d.modelo, d.identificacao, d.km ?? null, d.acessorios,
				d.estadoEntrada, senha, d.defeito, d.laudo, d.obsInterna, d.prioridade, d.prazo, d.tecnicoId, tec, d.garantiaDias ?? null, d.orcamentoValidade, agora(),
			),
			...(os.tecnico_id !== d.tecnicoId ? [evento(tdb, os.id, c.get("auth"), { texto: tec ? `Técnico: ${tec}` : "Sem técnico" })] : []),
		]);
		return c.json({ ok: true });
	})

	/** Orçamento: troca todos os itens (serviços e peças) e o desconto geral. */
	.put("/:id/itens", async (c) => {
		const tdb = c.get("tdb");
		const auth = c.get("auth");
		const os = await carregar(tdb, c.req.param("id"));
		if (!editavel(os.status)) throw new HTTPException(409, { message: "OS entregue ou cancelada não pode ser alterada" });
		const d = osItensSchema.parse(await c.req.json());
		const tot = totaisOs(d.itens, d.descontoCent);
		if (tot.total < 0) throw new HTTPException(400, { message: "Desconto maior que o total da OS" });
		if (tot.descontoPct > auth.limiteDescontoPct + 1e-9) throw new HTTPException(400, { message: `Desconto de ${tot.descontoPct.toFixed(1)}% acima do seu limite (${auth.limiteDescontoPct}%). Peça ao gerente.` });
		const prodIds = [...new Set(d.itens.filter((i) => i.productId).map((i) => i.productId!))];
		if (prodIds.length) {
			const achados = await tdb.all<{ id: string }>("SELECT id FROM products WHERE tenant_id = ?1 AND id IN (SELECT value FROM json_each(?2))", JSON.stringify(prodIds));
			if (achados.length !== prodIds.length) throw new HTTPException(400, { message: "Peça não encontrada no cadastro de produtos" });
		}
		const mudouTotal = tot.total !== os.total_cent;
		await tdb.batch([
			tdb.prepare("DELETE FROM os_itens WHERE tenant_id = ?1 AND os_id = ?2", os.id),
			...d.itens.map((i, n) =>
				tdb.prepare(
					`INSERT INTO os_itens (tenant_id, os_id, seq, tipo, servico_id, product_id, descricao, qtd_milesimos, preco_cent, desconto_cent)
					 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10)`,
					os.id, n + 1, i.tipo, i.tipo === "SERVICO" ? (i.servicoId ?? null) : null, i.tipo === "PECA" ? i.productId : null, i.descricao,
					i.qtdMilesimos, i.precoCent, i.descontoCent,
				),
			),
			tdb.prepare(
				"UPDATE os_ordens SET desconto_cent = ?3, servicos_cent = ?4, pecas_cent = ?5, total_cent = ?6, atualizado_em = ?7 WHERE tenant_id = ?1 AND id = ?2",
				os.id, d.descontoCent, tot.servicos, tot.pecas, tot.total, agora(),
			),
			...(mudouTotal ? [evento(tdb, os.id, auth, { texto: `Orçamento alterado: total ${(tot.total / 100).toFixed(2).replace(".", ",")}` })] : []),
		]);
		// aprovou e depois aumentou: precisa de nova aprovação do cliente
		const precisaAprovar = !!os.aprovado_em && tot.total > os.total_cent && STATUS_RESERVA.includes(os.status);
		return c.json({ ok: true, totais: tot, precisaAprovar });
	})

	/** Muda a situação pelos botões (diagnóstico, orçamento enviado, execução, aguardando peça, pronta). */
	.post("/:id/status", async (c) => {
		const d = z.object({ status: z.enum(STATUS_OS), texto: z.string().trim().max(500).optional() }).parse(await c.req.json());
		const tdb = c.get("tdb");
		const os = await carregar(tdb, c.req.param("id"));
		if (!podeIrPara(os.status, d.status)) throw new HTTPException(409, { message: `Não dá para passar de "${NOME_STATUS_OS[os.status]}" para "${NOME_STATUS_OS[d.status]}"` });
		if (d.status === "ORCAMENTO" && !(await itensDa(tdb, os.id)).length) throw new HTTPException(400, { message: "Monte o orçamento (serviços e peças) antes de enviar" });
		const extras: Record<string, unknown> = {};
		if (d.status === "PRONTA") extras.pronto_em = agora();
		if (d.status === "ORCAMENTO") Object.assign(extras, { aprovado_em: null, aprovado_por: null, aprovacao_forma: null, recusa_motivo: null });
		await mudarStatus(tdb, os, d.status, c.get("auth"), d.texto || null, extras);
		return c.json({ ok: true });
	})

	/** Cliente aprovou o orçamento (balcão, telefone ou WhatsApp). As peças ficam reservadas. */
	.post("/:id/aprovar", async (c) => {
		const d = z.object({ por: z.string().trim().min(2, "Quem aprovou?").max(100), forma: z.enum(["BALCAO", "TELEFONE", "WHATSAPP"]) }).parse(await c.req.json());
		const tdb = c.get("tdb");
		const os = await carregar(tdb, c.req.param("id"));
		if (!["ABERTA", "DIAGNOSTICO", "ORCAMENTO", "APROVADA", "EXECUCAO", "AGUARDANDO_PECA", "PRONTA"].includes(os.status)) {
			throw new HTTPException(409, { message: "Esta OS não está esperando aprovação" });
		}
		if (!(await itensDa(tdb, os.id)).length) throw new HTTPException(400, { message: "Monte o orçamento antes de aprovar" });
		const forma = { BALCAO: "no balcão", TELEFONE: "por telefone", WHATSAPP: "pelo WhatsApp" }[d.forma];
		const texto = `Aprovado por ${d.por} ${forma} (total ${(os.total_cent / 100).toFixed(2).replace(".", ",")})`;
		const extras = { aprovado_em: agora(), aprovado_por: d.por, aprovacao_forma: d.forma, recusa_motivo: null };
		// reaprovação de um orçamento alterado: mantém a situação (execução/pronta…)
		if (STATUS_RESERVA.includes(os.status)) {
			await tdb.batch([
				tdb.prepare("UPDATE os_ordens SET aprovado_em = ?3, aprovado_por = ?4, aprovacao_forma = ?5, atualizado_em = ?3 WHERE tenant_id = ?1 AND id = ?2", os.id, extras.aprovado_em, d.por, d.forma),
				evento(tdb, os.id, c.get("auth"), { texto }),
			]);
		} else await mudarStatus(tdb, os, "APROVADA", c.get("auth"), texto, extras);
		return c.json({ ok: true });
	})

	.post("/:id/recusar", async (c) => {
		const d = z.object({ motivo: z.string().trim().max(500).optional() }).parse(await c.req.json());
		const tdb = c.get("tdb");
		const os = await carregar(tdb, c.req.param("id"));
		if (!["ABERTA", "DIAGNOSTICO", "ORCAMENTO"].includes(os.status)) throw new HTTPException(409, { message: "Só um orçamento em aberto pode ser recusado" });
		await mudarStatus(tdb, os, "RECUSADA", c.get("auth"), `Orçamento recusado${d.motivo ? `: ${d.motivo}` : ""}`, { recusa_motivo: d.motivo || null });
		return c.json({ ok: true });
	})

	/** Anotação no histórico (ex.: "Aviso enviado pelo WhatsApp", "Cliente ligou"). */
	.post("/:id/evento", async (c) => {
		const d = z.object({ texto: z.string().trim().min(2).max(500) }).parse(await c.req.json());
		const tdb = c.get("tdb");
		const os = await carregar(tdb, c.req.param("id"));
		await evento(tdb, os.id, c.get("auth"), { texto: d.texto }).run();
		return c.json({ ok: true });
	})

	.post("/:id/cancelar", requireGerente, async (c) => {
		const d = z.object({ motivo: z.string().trim().min(5, "Explique o motivo (mínimo 5 letras)").max(500) }).parse(await c.req.json());
		const tdb = c.get("tdb");
		const os = await carregar(tdb, c.req.param("id"));
		if (!editavel(os.status)) throw new HTTPException(409, { message: "OS já entregue ou cancelada. Para desfazer uma entrega, cancele a venda em Últimas vendas." });
		await mudarStatus(tdb, os, "CANCELADA", c.get("auth"), `Cancelada: ${d.motivo}`, { cancel_motivo: d.motivo, cancelado_em: agora() });
		return c.json({ ok: true });
	})

	/**
	 * Entregar e faturar. Vira venda do caixa (gerencial): peças baixam o estoque, o pagamento entra no
	 * caixa aberto do operador e o fiado vai para a conta do cliente. Peças com NFC-e ou NF-e saem numa
	 * venda separada da mão de obra; com o adicional de Notas, a NFS-e da mão de obra fica em rascunho.
	 */
	.post("/:id/faturar", async (c) => {
		const d = faturarSchema.parse(await c.req.json());
		const tdb = c.get("tdb");
		const auth = c.get("auth");
		const os = await carregar(tdb, c.req.param("id"));
		if (!podeFaturar(os.status)) throw new HTTPException(409, { message: os.status === "ENTREGUE" ? "Esta OS já foi entregue" : "Marque a OS como pronta antes de entregar" });
		const itens = (await itensDa(tdb, os.id)).map(comoItem);
		const tot = totaisOs(itens, os.desconto_cent);
		const pago = d.pagamentos.reduce((a, p) => a + p.valorCent - p.trocoCent, 0);
		if (pago !== tot.total) throw new HTTPException(400, { message: `Pagamentos (${(pago / 100).toFixed(2)}) diferentes do total da OS (${(tot.total / 100).toFixed(2)})` });
		if (d.pagamentos.some((p) => p.forma !== "DINHEIRO" && p.trocoCent > 0)) throw new HTTPException(400, { message: "Só dinheiro tem troco" });
		if (tot.descontoPct > auth.limiteDescontoPct + 1e-9) throw new HTTPException(400, { message: `Desconto acima do seu limite (${auth.limiteDescontoPct}%). Peça ao gerente para entregar.` });

		const modulos = await modulosDaLoja(c.env.DB, tdb.tenantId);
		const temNotas = modulos.includes("NOTAS");
		const pecas = itens.filter((i) => i.tipo === "PECA");
		const servicos = itens.filter((i) => i.tipo === "SERVICO");
		const docPecas = pecas.length ? d.docPecas : "NENHUM";
		if (docPecas === "NFE" && (!temNotas || auth.papel !== "GERENTE")) throw new HTTPException(403, { message: "NF-e das peças: precisa do adicional de Notas e de um gerente" });
		if (d.gerarNfse && (!temNotas || auth.papel !== "GERENTE")) throw new HTTPException(403, { message: "NFS-e: precisa do adicional de Notas e de um gerente" });
		if (docPecas === "NFCE") {
			const loja = await tdb.tenant<{ plano: string; ambiente: string; nfce_mes_custom: number | null }>("plano, ambiente, nfce_mes_custom");
			if (!emiteNfce(loja?.plano, loja?.ambiente ?? "SANDBOX", loja?.nfce_mes_custom)) throw new HTTPException(409, { message: "O plano da loja não emite NFC-e" });
		}

		// Vendas: uma só (sem nota nas peças) ou peças + mão de obra separadas
		type Venda = { id: string; tipo: "GERENCIAL" | "FISCAL"; itens: OsItem[]; bruto: number };
		const vendas: Venda[] = [];
		if (!itens.length) {
			// devolvida sem conserto e sem taxa: só entrega
		} else if (docPecas === "NENHUM") {
			vendas.push({ id: uuid(), tipo: "GERENCIAL", itens, bruto: tot.servicos + tot.pecas });
		} else {
			vendas.push({ id: uuid(), tipo: docPecas === "NFCE" ? "FISCAL" : "GERENCIAL", itens: pecas, bruto: tot.pecas });
			if (servicos.length) vendas.push({ id: uuid(), tipo: "GERENCIAL", itens: servicos, bruto: tot.servicos });
		}
		const descontos = ratear(os.desconto_cent, vendas.map((v) => v.bruto));
		const valores = vendas.map((v, k) => v.bruto - descontos[k]);
		if (valores.some((v) => v <= 0) && vendas.length > 1) throw new HTTPException(400, { message: "Desconto zera uma das partes (peças ou mão de obra): ajuste o desconto" });
		const pags = dividirPagamentos(d.pagamentos, valores);
		if (pags.some((p) => p.some((x) => x.forma === "FIADO")) && !os.customer_id) throw new HTTPException(400, { message: "Fiado precisa de cliente" });

		const vendaServ = vendas.find((v) => v.itens.some((i) => i.tipo === "SERVICO")) ?? vendas[0];
		const vendaPecas = docPecas !== "NENHUM" ? vendas[0] : null;
		const entregue = agora();
		const prods = pecas.length
			? new Map(
					(
						await tdb.all<{ id: string; unidade: string; ncm: string; cfop: string | null; csosn_cst: string | null }>(
							`SELECT p.id, p.unidade, p.ncm, f.cfop, f.csosn_cst FROM products p
							   LEFT JOIN fiscal_profiles f ON f.tenant_id = p.tenant_id AND f.id = COALESCE(p.fiscal_profile_id,
							        (SELECT id FROM fiscal_profiles WHERE tenant_id = p.tenant_id AND padrao = 1 LIMIT 1))
							  WHERE p.tenant_id = ?1 AND p.id IN (SELECT value FROM json_each(?2))`,
							JSON.stringify(pecas.map((i) => i.productId)),
						)
					).map((p) => [p.id, p]),
				)
			: new Map();
		if (pecas.some((i) => !prods.has(i.productId!))) throw new HTTPException(400, { message: "Peça da OS não existe mais no cadastro de produtos" });

		// Tudo num lote só: a OS é "pega" (status + vendas) primeiro; as vendas só entram se a OS foi pega por este pedido
		const marca = vendaServ?.id ?? `sem-venda:${uuid()}`;
		const stmts: D1PreparedStatement[] = [
			tdb.prepare(
				`UPDATE os_ordens SET status = 'ENTREGUE', entregue_em = ?3, sale_id = ?4, sale_pecas_id = ?5, servicos_cent = ?6, pecas_cent = ?7, total_cent = ?8, atualizado_em = ?3
				  WHERE tenant_id = ?1 AND id = ?2 AND status = ?9 AND sale_id IS NULL`,
				os.id, entregue, marca, vendaPecas && vendaPecas !== vendaServ ? vendaPecas.id : null, tot.servicos, tot.pecas, tot.total, os.status,
			),
			evento(tdb, os.id, auth, { de: os.status, para: "ENTREGUE", texto: `Entregue${d.recebidoPor ? ` a ${d.recebidoPor}` : ""}. Total ${(tot.total / 100).toFixed(2).replace(".", ",")}` }),
		];
		const pegou = `EXISTS (SELECT 1 FROM os_ordens WHERE tenant_id = ?1 AND id = '${os.id}' AND sale_id = '${marca}')`;
		vendas.forEach((v, k) => {
			stmts.push(
				tdb.prepare(
					`INSERT INTO sales (tenant_id, id, user_id, tipo, status, total_cent, desconto_cent, customer_doc, pediu_nota, criado_em, session_id, customer_id)
					 SELECT ?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, (SELECT id FROM cash_sessions WHERE tenant_id = ?1 AND user_id = ?3 AND fechado_em IS NULL), ?11
					  WHERE ${pegou}`,
					v.id, auth.userId, v.tipo, v.tipo === "FISCAL" ? "FISCAL_PENDENTE" : "GERENCIAL_CONCLUIDA", valores[k], descontos[k],
					v.tipo === "FISCAL" ? so(os.cliente_doc) || null : null, v.tipo === "FISCAL" ? 1 : 0, entregue, os.customer_id,
				),
				...v.itens.map((i, n) => {
					const p = i.productId ? prods.get(i.productId) : null;
					return tdb.prepare(
						`INSERT INTO sale_items (tenant_id, sale_id, seq, product_id, descricao, qtd_milesimos, preco_cent, desconto_cent, unidade, ncm, cfop, csosn_cst)
						 SELECT ?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12 WHERE EXISTS (SELECT 1 FROM sales WHERE tenant_id = ?1 AND id = ?2)`,
						v.id, n + 1, p?.id ?? null, i.tipo === "SERVICO" ? `${i.descricao} (OS ${os.numero})`.slice(0, 120) : i.descricao, i.qtdMilesimos, i.precoCent, i.descontoCent,
						p?.unidade ?? "UN", p?.ncm ?? "00000000", p?.cfop ?? (i.tipo === "SERVICO" ? "5933" : "5102"), p?.csosn_cst ?? "102",
					);
				}),
				...pags[k].map((p, n) =>
					tdb.prepare(
						`INSERT INTO sale_payments (tenant_id, sale_id, seq, forma, valor_cent, troco_cent)
						 SELECT ?1, ?2, ?3, ?4, ?5, 0 WHERE EXISTS (SELECT 1 FROM sales WHERE tenant_id = ?1 AND id = ?2)`,
						v.id, n + 1, p.forma, p.valorCent,
					),
				),
			);
		});
		await tdb.batch(stmts);
		const depois = await carregar(tdb, os.id);
		if (depois.sale_id !== marca) throw new HTTPException(409, { message: "Esta OS já foi entregue por outro aparelho" });

		// Notas fiscais (depois da venda gravada; falha aqui não desfaz a entrega)
		const avisos: string[] = [];
		const resultado: Record<string, unknown> = { ok: true, vendas: vendas.map((v) => v.id) };
		if (vendaPecas && docPecas === "NFCE") {
			const r = await c.env.TENANT.get(c.env.TENANT.idFromName(tdb.tenantId)).emitir(tdb.tenantId, vendaPecas.id);
			resultado.nfce = r;
			if (!r.ok) avisos.push(`NFC-e das peças: ${"mensagem" in r && r.mensagem ? r.mensagem : r.status}. Veja em Últimas vendas.`);
		}
		if (vendaPecas && docPecas === "NFE") {
			try {
				const nfe = await nfeDeVenda(tdb, vendaPecas.id, auth.userId, `Peças da OS ${os.numero} (${[os.objeto_tipo, os.marca, os.modelo].filter(Boolean).join(" ")}).`);
				await tdb.run("UPDATE os_ordens SET nfe_id = ?3 WHERE tenant_id = ?1 AND id = ?2", os.id, nfe);
				resultado.nfeId = nfe;
			} catch (e) {
				avisos.push(`NF-e das peças: ${(e as Error).message}`);
			}
		}
		if (d.gerarNfse && servicos.length) {
			try {
				const cli = await tdb.first<Record<string, string | null>>("SELECT * FROM customers WHERE tenant_id = ?1 AND id = ?2", os.customer_id);
				const servComCodigo = servicos.find((i) => i.servicoId);
				const descricao = [
					...servicos.map((i) => `${i.descricao}${i.qtdMilesimos !== 1000 ? ` (${i.qtdMilesimos / 1000}x)` : ""}`),
					os.laudo ? `Laudo: ${os.laudo}` : null,
				].filter(Boolean).join("\n").slice(0, 2000);
				const dados = nfseDadosSchema.parse({
					tomador: {
						customerId: os.customer_id, documento: so(cli?.documento), nome: cli?.nome ?? os.cliente_nome, email: cli?.email ?? null, telefone: cli?.telefone ?? null,
						cep: cli?.cep ?? "", logradouro: cli?.logradouro ?? "", numero: cli?.numero ?? "", complemento: cli?.complemento ?? null, bairro: cli?.bairro ?? "",
						municipio: cli?.municipio ?? "", codigoIbge: cli?.codigo_ibge ?? "", uf: cli?.uf ?? "",
					},
					servicoId: servComCodigo?.servicoId ?? null,
					descricao,
					valorCent: servicos.reduce((a, i) => a + valorItem(i), 0),
					// parte da mão de obra no desconto geral da OS
					descontoCent: ratear(os.desconto_cent, [tot.pecas, tot.servicos])[1],
					pedido: `OS ${os.numero}`,
					informacoes: `Ordem de serviço ${os.numero}. ${[os.objeto_tipo, os.marca, os.modelo, os.identificacao].filter(Boolean).join(" ")}`.slice(0, 2000),
					lancarFinanceiro: false,
				});
				const t = await tdb.tenant<{ ambiente: string }>("ambiente");
				const nfse = await gravarNfse(tdb, dados, null, auth.userId, t?.ambiente);
				await tdb.run("UPDATE os_ordens SET nfse_id = ?3 WHERE tenant_id = ?1 AND id = ?2", os.id, nfse);
				resultado.nfseId = nfse;
				if (new Set(servicos.map((i) => i.servicoId)).size > 1) avisos.push("A NFS-e tem um código de serviço só: confira o rascunho antes de emitir.");
			} catch (e) {
				avisos.push(`NFS-e: ${(e as Error).message}`);
			}
		}
		return c.json({ ...resultado, avisos });
	});
