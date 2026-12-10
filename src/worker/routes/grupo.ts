import { Hono, type Context } from "hono";
import { HTTPException } from "hono/http-exception";
import { z } from "zod";
import { sha256, uuid } from "../lib/crypto";
import { requireGerente } from "../middleware/auth";
import type { AppEnv } from "../types";
import { openSession, stmtsNovaLoja } from "./auth";
import { MODOS_CADASTRO, sincronizarFilial, type ModoCadastro } from "../lib/grupo-cadastro";

/**
 * Filiais, Fase 1: grupo de lojas (grátis).
 *
 * Cada filial é uma loja completa (CNPJ, plano, adicionais, estoque, caixa e cadastro próprios).
 * O grupo só liga as lojas: o gerente da MATRIZ ("dono do grupo") troca de loja sem novo login
 * e vê o painel somado. Dentro de uma filial ele age por um usuário "espelho" (users.vinculo_user_id),
 * sem e-mail, senha nem PIN, que não conta no limite de usuários da filial.
 *
 * As consultas daqui cruzam lojas de propósito e por isso usam c.env.DB: TODAS se limitam
 * às lojas do grupo do usuário de origem, conferido em donoDoGrupo().
 */

const FUSO = "-3 hours";
const ATIVA = "status NOT IN ('CANCELADA','CANCELANDO')";
const MAX_LOJAS = 50;
const CONVITE_DIAS = 7;
const ALFABETO = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"; // sem 0/O e 1/I

type Origem = { userId: string; tenantId: string; papel: string; nome: string };
type Grupo = { id: string; nome: string; matriz_tenant_id: string };

/** Usuário "de verdade" por trás da sessão (o espelho aponta para o gerente da matriz). */
async function origem(c: Context<AppEnv>): Promise<Origem & { espelho: boolean }> {
	const a = c.get("auth");
	const r = await c.env.DB.prepare(
		`SELECT COALESCE(o.id, u.id) AS userId, COALESCE(o.tenant_id, u.tenant_id) AS tenantId, COALESCE(o.papel, u.papel) AS papel,
		        COALESCE(o.nome, u.nome) AS nome, (u.vinculo_user_id IS NOT NULL) AS espelho
		   FROM users u LEFT JOIN users o ON o.id = u.vinculo_user_id AND o.ativo = 1
		  WHERE u.id = ?1 AND u.tenant_id = ?2`,
	)
		.bind(a.userId, a.tenantId)
		.first<Origem & { espelho: number }>();
	if (!r) throw new HTTPException(401, { message: "Sessão expirada" });
	return { ...r, espelho: !!r.espelho };
}

async function grupoDaLoja(db: D1Database, tenantId: string) {
	return db
		.prepare("SELECT g.id, g.nome, g.matriz_tenant_id FROM tenants t JOIN grupos g ON g.id = t.grupo_id WHERE t.id = ?1")
		.bind(tenantId)
		.first<Grupo>();
}

/** Dono do grupo: gerente ativo da matriz (direto ou pelo espelho). Devolve null se não for. */
async function donoDoGrupo(c: Context<AppEnv>) {
	const o = await origem(c);
	const g = await grupoDaLoja(c.env.DB, c.get("auth").tenantId);
	if (!g || o.papel !== "GERENTE" || o.tenantId !== g.matriz_tenant_id) return null;
	return { o, g };
}
async function exigirDono(c: Context<AppEnv>) {
	const d = await donoDoGrupo(c);
	if (!d) throw new HTTPException(403, { message: "Só o gerente da matriz administra o grupo de lojas" });
	return d;
}

async function lojasDoGrupo(db: D1Database, grupoId: string) {
	const { results } = await db
		.prepare(
			`SELECT t.id, COALESCE(t.nome_fantasia, t.razao_social) AS nome, t.razao_social, t.cnpj, t.uf, t.plano, t.cobranca, t.ativo,
			        (t.id = g.matriz_tenant_id) AS matriz, t.cadastro_modo, t.cadastro_sync_em,
			        (SELECT COUNT(*) FROM products p WHERE p.tenant_id = t.id AND p.origem_id IS NOT NULL AND p.ativo = 1) AS produtos_da_matriz,
			        (SELECT COUNT(*) FROM products p WHERE p.tenant_id = t.id AND p.origem_id IS NULL AND p.ativo = 1 AND p.servico = 0) AS produtos_proprios
			   FROM tenants t JOIN grupos g ON g.id = t.grupo_id
			  WHERE t.grupo_id = ?1 ORDER BY matriz DESC, nome`,
		)
		.bind(grupoId)
		.all<{
			id: string; nome: string; razao_social: string; cnpj: string; uf: string; plano: string; cobranca: string; ativo: number; matriz: number;
			cadastro_modo: ModoCadastro; cadastro_sync_em: string | null; produtos_da_matriz: number; produtos_proprios: number;
		}>();
	return results;
}

/** Para o /auth/me: grupo da loja e, para o dono, as lojas para trocar. */
export async function grupoDoMe(c: Context<AppEnv>) {
	const g = await grupoDaLoja(c.env.DB, c.get("auth").tenantId);
	if (!g) return null;
	const dono = await donoDoGrupo(c);
	const lojas = dono ? (await lojasDoGrupo(c.env.DB, g.id)).filter((l) => l.ativo).map((l) => ({ id: l.id, nome: l.nome, matriz: !!l.matriz })) : undefined;
	return { nome: g.nome, dono: !!dono, lojas };
}

function gerarCodigo() {
	const b = crypto.getRandomValues(new Uint8Array(8));
	const s = Array.from(b, (x) => ALFABETO[x % ALFABETO.length]).join("");
	return `${s.slice(0, 4)}-${s.slice(4)}`;
}
const normalizarCodigo = (s: string) => s.toUpperCase().replace(/[^A-Z0-9]/g, "").replace(/^(.{4})(.{4})$/, "$1-$2");

/** Garante o espelho do usuário de origem na loja e devolve o id (null se a loja desativou o acesso). */
async function espelhoNaLoja(db: D1Database, o: Origem, tenantId: string): Promise<string | null> {
	const ex = await db.prepare("SELECT id, ativo FROM users WHERE tenant_id = ?1 AND vinculo_user_id = ?2").bind(tenantId, o.userId).first<{ id: string; ativo: number }>();
	if (ex) return ex.ativo ? ex.id : null;
	const id = uuid();
	await db
		.prepare("INSERT INTO users (id, tenant_id, nome, papel, limite_desconto_pct, vinculo_user_id) VALUES (?1, ?2, ?3, 'GERENTE', 100, ?4)")
		.bind(id, tenantId, o.nome, o.userId)
		.run();
	return id;
}

/** Tira a loja do grupo: some o acesso dos espelhos (e as sessões deles) nela. */
function stmtsSairDoGrupo(db: D1Database, tenantId: string) {
	return [
		db.prepare("DELETE FROM sessions WHERE tenant_id = ?1 AND user_id IN (SELECT id FROM users WHERE tenant_id = ?1 AND vinculo_user_id IS NOT NULL)").bind(tenantId),
		db.prepare("UPDATE users SET ativo = 0 WHERE tenant_id = ?1 AND vinculo_user_id IS NOT NULL").bind(tenantId),
		db.prepare("UPDATE tenants SET grupo_id = NULL WHERE id = ?1").bind(tenantId),
	];
}
const audit = (db: D1Database, tenantId: string, userId: string, acao: string, dados: unknown) =>
	db.prepare("INSERT INTO audit_log (tenant_id, id, user_id, acao, dados_json) VALUES (?1, ?2, ?3, ?4, ?5)").bind(tenantId, uuid(), userId, acao, JSON.stringify(dados));

const dia = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Data no formato AAAA-MM-DD");
const filialSchema = z.object({
	cnpj: z.string().transform((s) => s.replace(/\D/g, "")).pipe(z.string().length(14, "CNPJ deve ter 14 dígitos")),
	razaoSocial: z.string().trim().min(2, "Informe a razão social"),
	nomeFantasia: z.string().trim().optional(),
	uf: z.string().length(2, "UF com 2 letras").toUpperCase(),
	regime: z.enum(["MEI", "SIMPLES", "NORMAL"]).default("SIMPLES"),
});

export const grupoRoutes = new Hono<AppEnv>()
	.use("*", requireGerente)

	/** Situação do grupo para a tela engrenagem › Filiais. */
	.get("/", async (c) => {
		const db = c.env.DB;
		const a = c.get("auth");
		const o = await origem(c);
		const g = await grupoDaLoja(db, a.tenantId);
		if (!g) return c.json({ grupo: null, podeCriar: !o.espelho });
		const dono = o.papel === "GERENTE" && o.tenantId === g.matriz_tenant_id;
		const lojas = await lojasDoGrupo(db, g.id);
		const matriz = lojas.find((l) => l.matriz);
		return c.json({
			grupo: { nome: g.nome, matrizId: g.matriz_tenant_id, matrizNome: matriz?.nome ?? "" },
			dono,
			lojaAtual: a.tenantId,
			lojas: dono ? lojas : lojas.filter((l) => l.id === a.tenantId || l.matriz),
		});
	})

	/** Cria o grupo com esta loja como matriz. */
	.post("/", async (c) => {
		const { nome } = z.object({ nome: z.string().trim().min(2, "Dê um nome ao grupo (ex.: Rede Silva)").max(60) }).parse(await c.req.json());
		const db = c.env.DB;
		const a = c.get("auth");
		const o = await origem(c);
		if (o.espelho) throw new HTTPException(403, { message: "Crie o grupo entrando com o gerente desta loja" });
		if (await grupoDaLoja(db, a.tenantId)) throw new HTTPException(409, { message: "Esta loja já está num grupo" });
		const id = uuid();
		await db.batch([
			db.prepare("INSERT INTO grupos (id, nome, matriz_tenant_id) VALUES (?1, ?2, ?3)").bind(id, nome, a.tenantId),
			db.prepare("UPDATE tenants SET grupo_id = ?2 WHERE id = ?1 AND grupo_id IS NULL").bind(a.tenantId, id),
			audit(db, a.tenantId, a.userId, "GRUPO_CRIADO", { grupoId: id, nome }),
		]);
		return c.json({ ok: true }, 201);
	})

	.patch("/", async (c) => {
		const { nome } = z.object({ nome: z.string().trim().min(2).max(60) }).parse(await c.req.json());
		const { g } = await exigirDono(c);
		await c.env.DB.prepare("UPDATE grupos SET nome = ?2 WHERE id = ?1").bind(g.id, nome).run();
		return c.json({ ok: true });
	})

	/** Código para uma loja que já usa o PDV entrar no grupo (uso único, 7 dias). */
	.post("/convite", async (c) => {
		const { o, g } = await exigirDono(c);
		const codigo = gerarCodigo();
		const expira = new Date(Date.now() + CONVITE_DIAS * 864e5).toISOString();
		await c.env.DB.prepare("INSERT INTO grupo_convites (id, grupo_id, criado_por, expira_em) VALUES (?1, ?2, ?3, ?4)")
			.bind(await sha256(codigo), g.id, o.userId, expira)
			.run();
		return c.json({ codigo, expiraEm: expira }, 201);
	})

	/** O gerente de uma loja sem grupo entra no grupo com o código recebido da matriz. */
	.post("/aceitar", async (c) => {
		const { codigo } = z.object({ codigo: z.string().min(8).max(20) }).parse(await c.req.json());
		const db = c.env.DB;
		const a = c.get("auth");
		const o = await origem(c);
		if (o.espelho) throw new HTTPException(403, { message: "Use o gerente desta loja para entrar num grupo" });
		if (await grupoDaLoja(db, a.tenantId)) throw new HTTPException(409, { message: "Esta loja já está num grupo. Saia dele antes de entrar em outro." });
		const id = await sha256(normalizarCodigo(codigo));
		const cv = await db
			.prepare("SELECT grupo_id FROM grupo_convites WHERE id = ?1 AND usado_em IS NULL AND expira_em > ?2")
			.bind(id, new Date().toISOString())
			.first<{ grupo_id: string }>();
		if (!cv) throw new HTTPException(400, { message: "Código inválido, vencido ou já usado. Peça um novo à matriz." });
		const n = await db.prepare("SELECT COUNT(*) AS n FROM tenants WHERE grupo_id = ?1").bind(cv.grupo_id).first<{ n: number }>();
		if ((n?.n ?? 0) >= MAX_LOJAS) throw new HTTPException(409, { message: `O grupo já tem ${MAX_LOJAS} lojas` });
		const r = await db.batch([
			db.prepare("UPDATE grupo_convites SET usado_em = strftime('%Y-%m-%dT%H:%M:%fZ','now'), usado_por = ?2 WHERE id = ?1 AND usado_em IS NULL").bind(id, a.tenantId),
			db.prepare("UPDATE tenants SET grupo_id = ?2 WHERE id = ?1 AND grupo_id IS NULL AND changes() > 0").bind(a.tenantId, cv.grupo_id),
			audit(db, a.tenantId, a.userId, "GRUPO_ENTROU", { grupoId: cv.grupo_id }),
		]);
		if (!r[1].meta.changes) throw new HTTPException(409, { message: "Este código acabou de ser usado. Peça um novo à matriz." });
		return c.json({ ok: true });
	})

	/** Nova filial já dentro do grupo: loja nova no Plano Grátis, acessada pelo dono pela troca de loja. */
	.post("/filial", async (c) => {
		const d = filialSchema.parse(await c.req.json());
		const db = c.env.DB;
		const { o, g } = await exigirDono(c);
		const [dup, n] = await Promise.all([
			db.prepare("SELECT 1 AS x FROM tenants WHERE cnpj = ?1").bind(d.cnpj).first(),
			db.prepare("SELECT COUNT(*) AS n FROM tenants WHERE grupo_id = ?1").bind(g.id).first<{ n: number }>(),
		]);
		if (dup) throw new HTTPException(409, { message: "Este CNPJ já tem loja no PDV. Se ela já usa o sistema, gere um código de convite e entre com ele na loja." });
		if ((n?.n ?? 0) >= MAX_LOJAS) throw new HTTPException(409, { message: `O grupo já tem ${MAX_LOJAS} lojas` });
		const tenantId = uuid();
		const { stmts } = stmtsNovaLoja(db, tenantId, { ...d, grupoId: g.id });
		await db.batch([
			...stmts,
			db.prepare("INSERT INTO users (id, tenant_id, nome, papel, limite_desconto_pct, vinculo_user_id) VALUES (?1, ?2, ?3, 'GERENTE', 100, ?4)").bind(uuid(), tenantId, o.nome, o.userId),
			audit(db, tenantId, o.userId, "FILIAL_CRIADA", { grupoId: g.id, por: o.userId, matriz: g.matriz_tenant_id }),
			audit(db, g.matriz_tenant_id, o.userId, "FILIAL_CRIADA", { tenantId, cnpj: d.cnpj }),
		]);
		return c.json({ tenantId }, 201);
	})

	/** Troca de loja: abre a sessão do dono (ou do espelho dele) na loja escolhida do grupo. */
	.post("/entrar", async (c) => {
		const { tenantId } = z.object({ tenantId: z.string().uuid() }).parse(await c.req.json());
		const db = c.env.DB;
		const { o, g } = await exigirDono(c);
		const alvo = await db.prepare("SELECT id, ativo FROM tenants WHERE id = ?1 AND grupo_id = ?2").bind(tenantId, g.id).first<{ id: string; ativo: number }>();
		if (!alvo || !alvo.ativo) throw new HTTPException(404, { message: "Loja não encontrada no grupo" });
		const userId = tenantId === o.tenantId ? o.userId : await espelhoNaLoja(db, o, tenantId);
		if (!userId) throw new HTTPException(403, { message: "O gerente desta loja desativou o seu acesso em Operadores." });
		await db.batch([
			db.prepare("DELETE FROM sessions WHERE id = ?1").bind(c.get("auth").sessionId),
			audit(db, tenantId, userId, "GRUPO_TROCOU_LOJA", { de: c.get("auth").tenantId, origem: o.userId }),
		]);
		await openSession(c, tenantId, userId);
		return c.json({ ok: true });
	})

	/**
	 * Fase 2: como a filial cuida do cadastro de produtos. PROPRIO (padrão), RECEBE (só da matriz)
	 * ou MISTO (da matriz, com preço e produtos próprios). Ao ligar, envia o cadastro inteiro na hora:
	 * produto que a filial já tinha com o mesmo código de barras (ou código interno) é ligado, sem perder o estoque.
	 */
	.put("/lojas/:id/cadastro", async (c) => {
		const { modo } = z.object({ modo: z.enum(MODOS_CADASTRO as [ModoCadastro, ...ModoCadastro[]]) }).parse(await c.req.json());
		const db = c.env.DB;
		const id = c.req.param("id");
		const { o, g } = await exigirDono(c);
		if (id === g.matriz_tenant_id) throw new HTTPException(409, { message: "A matriz é quem envia o cadastro" });
		const r = await db.prepare("UPDATE tenants SET cadastro_modo = ?3, cadastro_sync_em = NULL WHERE id = ?1 AND grupo_id = ?2").bind(id, g.id, modo).run();
		if (!r.meta.changes) throw new HTTPException(404, { message: "Loja não encontrada no grupo" });
		await audit(db, id, o.userId, "GRUPO_CADASTRO_MODO", { modo }).run();
		const envio = modo === "PROPRIO" ? null : await sincronizarFilial(db, id, true);
		return c.json({ ok: true, envio });
	})

	/** Envia agora o cadastro inteiro da matriz para a filial (confere e corrige tudo). */
	.post("/lojas/:id/enviar", async (c) => {
		const db = c.env.DB;
		const id = c.req.param("id");
		const { g } = await exigirDono(c);
		const ok = await db.prepare("SELECT 1 AS x FROM tenants WHERE id = ?1 AND grupo_id = ?2 AND cadastro_modo <> 'PROPRIO'").bind(id, g.id).first();
		if (!ok) throw new HTTPException(409, { message: "Esta loja tem cadastro próprio: escolha \"Recebe da matriz\" ou \"Misto\" antes" });
		return c.json({ envio: await sincronizarFilial(db, id, true) });
	})

	/** O dono tira uma filial do grupo. A filial precisa ter um gerente próprio com e-mail (senão ninguém entra nela). */
	.post("/remover", async (c) => {
		const { tenantId } = z.object({ tenantId: z.string().uuid() }).parse(await c.req.json());
		const db = c.env.DB;
		const { o, g } = await exigirDono(c);
		if (tenantId === g.matriz_tenant_id) throw new HTTPException(409, { message: "A matriz não sai do grupo. Para desfazer o grupo, tire as filiais e use \"Desfazer grupo\"." });
		if (tenantId === c.get("auth").tenantId) throw new HTTPException(409, { message: "Você está dentro desta loja. Volte para a matriz antes de tirá-la do grupo." });
		const alvo = await db.prepare("SELECT id FROM tenants WHERE id = ?1 AND grupo_id = ?2").bind(tenantId, g.id).first();
		if (!alvo) throw new HTTPException(404, { message: "Loja não encontrada no grupo" });
		const gerente = await db
			.prepare("SELECT 1 AS x FROM users WHERE tenant_id = ?1 AND papel = 'GERENTE' AND ativo = 1 AND email IS NOT NULL AND vinculo_user_id IS NULL")
			.bind(tenantId)
			.first();
		if (!gerente) {
			throw new HTTPException(409, {
				message: "Esta filial não tem gerente próprio com e-mail: fora do grupo ninguém conseguiria entrar nela. Entre na filial, cadastre um gerente com e-mail em Operadores e tente de novo.",
			});
		}
		await db.batch([...stmtsSairDoGrupo(db, tenantId), audit(db, tenantId, o.userId, "GRUPO_SAIU", { grupoId: g.id, pela: "MATRIZ" }), audit(db, g.matriz_tenant_id, o.userId, "GRUPO_REMOVEU_FILIAL", { tenantId })]);
		return c.json({ ok: true });
	})

	/** A própria filial sai do grupo (gerente dela), ou a matriz desfaz o grupo quando não há mais filiais. */
	.post("/sair", async (c) => {
		const db = c.env.DB;
		const a = c.get("auth");
		const o = await origem(c);
		if (o.espelho) throw new HTTPException(403, { message: "Só o gerente da própria loja pode tirá-la do grupo" });
		const g = await grupoDaLoja(db, a.tenantId);
		if (!g) throw new HTTPException(409, { message: "Esta loja não está em grupo" });
		if (a.tenantId === g.matriz_tenant_id) {
			const n = await db.prepare("SELECT COUNT(*) AS n FROM tenants WHERE grupo_id = ?1 AND id <> ?2").bind(g.id, a.tenantId).first<{ n: number }>();
			if (n?.n) throw new HTTPException(409, { message: "O grupo ainda tem filiais. Tire as filiais antes de desfazer o grupo." });
			await db.batch([
				db.prepare("UPDATE tenants SET grupo_id = NULL WHERE id = ?1").bind(a.tenantId),
				db.prepare("DELETE FROM grupo_convites WHERE grupo_id = ?1").bind(g.id),
				db.prepare("DELETE FROM grupos WHERE id = ?1").bind(g.id),
				audit(db, a.tenantId, a.userId, "GRUPO_DESFEITO", { grupoId: g.id }),
			]);
			return c.json({ ok: true });
		}
		await db.batch([...stmtsSairDoGrupo(db, a.tenantId), audit(db, a.tenantId, a.userId, "GRUPO_SAIU", { grupoId: g.id, pela: "FILIAL" })]);
		return c.json({ ok: true });
	})

	/** Painel da rede: o período somado e loja por loja (só o dono). */
	.get("/painel", async (c) => {
		const { de, ate } = z.object({ de: dia, ate: dia }).refine((p) => p.de <= p.ate, "A data inicial é depois da final").parse(c.req.query());
		const ini = new Date(`${de}T03:00:00.000Z`);
		const fim = new Date(`${ate}T03:00:00.000Z`);
		fim.setUTCDate(fim.getUTCDate() + 1);
		if ((fim.getTime() - ini.getTime()) / 864e5 > 400) throw new HTTPException(409, { message: "Período máximo de 400 dias" });
		const db = c.env.DB;
		const { g } = await exigirDono(c);
		const lojas = (await lojasDoGrupo(db, g.id)).filter((l) => l.ativo);
		const ids = lojas.map((l) => l.id);
		const ph = ids.map((_, i) => `?${i + 3}`).join(",");
		const P = [ini.toISOString(), fim.toISOString(), ...ids];
		const todos = <T>(sql: string) =>
			db
				.prepare(sql)
				.bind(...P)
				.all<T>()
				.then((r) => r.results);
		const [porLoja, porForma, porDia, produtos, caixas, fiado] = await Promise.all([
			todos<{ tenant_id: string; vendas: number; total: number; descontos: number; canceladas: number }>(
				`SELECT tenant_id, COUNT(*) FILTER (WHERE ${ATIVA}) AS vendas, COALESCE(SUM(total_cent) FILTER (WHERE ${ATIVA}), 0) AS total,
				        COALESCE(SUM(desconto_cent) FILTER (WHERE ${ATIVA}), 0) AS descontos, COUNT(*) FILTER (WHERE status IN ('CANCELADA','CANCELANDO')) AS canceladas
				   FROM sales WHERE criado_em >= ?1 AND criado_em < ?2 AND tenant_id IN (${ph}) GROUP BY tenant_id`,
			),
			todos<{ tenant_id: string; forma: string; total: number }>(
				`SELECT p.tenant_id, p.forma, SUM(p.valor_cent - p.troco_cent) AS total
				   FROM sale_payments p JOIN sales s ON s.tenant_id = p.tenant_id AND s.id = p.sale_id
				  WHERE s.criado_em >= ?1 AND s.criado_em < ?2 AND p.tenant_id IN (${ph}) AND s.${ATIVA}
				  GROUP BY p.tenant_id, p.forma`,
			),
			todos<{ tenant_id: string; dia: string; total: number }>(
				`SELECT tenant_id, date(criado_em, '${FUSO}') AS dia, SUM(total_cent) AS total
				   FROM sales WHERE criado_em >= ?1 AND criado_em < ?2 AND tenant_id IN (${ph}) AND ${ATIVA}
				  GROUP BY tenant_id, dia ORDER BY dia`,
			),
			// Mais vendidos da rede: cada loja tem cadastro próprio, então junta pelo código de barras,
			// depois pelo código interno e, por último, pela descrição.
			todos<{ chave: string; descricao: string; unidade: string; qtd_milesimos: number; total: number; lojas: number }>(
				`SELECT COALESCE('E' || NULLIF(p.ean, ''), 'C' || NULLIF(p.codigo, ''), 'D' || lower(i.descricao)) AS chave,
				        MAX(COALESCE(p.grade_nome, i.descricao)) AS descricao, MAX(i.unidade) AS unidade, SUM(i.qtd_milesimos) AS qtd_milesimos,
				        SUM(ROUND(i.preco_cent * i.qtd_milesimos / 1000.0) - i.desconto_cent) AS total, COUNT(DISTINCT i.tenant_id) AS lojas
				   FROM sale_items i JOIN sales s ON s.tenant_id = i.tenant_id AND s.id = i.sale_id
				   LEFT JOIN products p ON p.tenant_id = i.tenant_id AND p.id = i.product_id
				  WHERE s.criado_em >= ?1 AND s.criado_em < ?2 AND i.tenant_id IN (${ph}) AND s.${ATIVA}
				  GROUP BY chave ORDER BY total DESC LIMIT 15`,
			),
			// caixas abertos agora (não depende do período: ?1 e ?2 ficam sem uso)
			todos<{ tenant_id: string; abertos: number }>(
				`SELECT tenant_id, COUNT(*) AS abertos FROM cash_sessions WHERE fechado_em IS NULL AND ?1 <> ?2 AND tenant_id IN (${ph}) GROUP BY tenant_id`,
			),
			todos<{ tenant_id: string; clientes: number; total: number }>(
				`SELECT tenant_id, COUNT(*) AS clientes, COALESCE(SUM(saldo_cent), 0) AS total FROM customers
				  WHERE saldo_cent > 0 AND ?1 <> ?2 AND tenant_id IN (${ph}) GROUP BY tenant_id`,
			),
		]);
		const de_ = <T extends { tenant_id: string }>(l: T[], id: string) => l.filter((x) => x.tenant_id === id);
		return c.json({
			de,
			ate,
			grupo: g.nome,
			lojas: lojas.map((l) => {
				const v = porLoja.find((x) => x.tenant_id === l.id);
				return {
					id: l.id,
					nome: l.nome,
					matriz: !!l.matriz,
					plano: l.plano,
					vendas: v?.vendas ?? 0,
					total: v?.total ?? 0,
					descontos: v?.descontos ?? 0,
					canceladas: v?.canceladas ?? 0,
					caixasAbertos: caixas.find((x) => x.tenant_id === l.id)?.abertos ?? 0,
					fiado: fiado.find((x) => x.tenant_id === l.id) ?? { clientes: 0, total: 0 },
					porForma: de_(porForma, l.id).map(({ forma, total }) => ({ forma, total })),
				};
			}),
			porDia: porDia,
			produtos: produtos.map((p) => ({ descricao: p.descricao, unidade: p.unidade, qtd_milesimos: p.qtd_milesimos, total: p.total, lojas: p.lojas })),
		});
	});
