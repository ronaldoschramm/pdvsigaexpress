import { Hono } from "hono";
import { createMiddleware } from "hono/factory";
import { deleteCookie, getCookie, setCookie } from "hono/cookie";
import { HTTPException } from "hono/http-exception";
import { z } from "zod";
import type { AppEnv } from "../types";
import { requireGerente } from "../middleware/auth";
import { modulosDaLoja, requireModulo } from "../lib/modulos";
import { randomToken, sha256, uuid } from "../lib/crypto";
import { TenantDb } from "../lib/tenant-db";

/**
 * Mesas e comandas: tela da cozinha (e do bar). O item lançado na comanda, se o produto tem "Preparo",
 * aparece na tela; a cozinha marca pronto e o garçom vê na comanda.
 *
 * O aparelho da cozinha NÃO é usuário (não conta no limite do plano): o gerente gera um código de
 * 6 dígitos, o aparelho troca o código por um cookie próprio e só consegue ver pedidos e marcar pronto.
 */

export const COOKIE_COZINHA = "pdv_cozinha";
const CAMINHO_COOKIE = "/api/cozinha-tela";
const SETORES = ["TUDO", "COZINHA", "BAR"] as const;
type Setor = (typeof SETORES)[number];
const CODIGO_MIN = 10;
const FALHAS_MAX = 10;
/** O que já ficou pronto continua na aba "Prontos" por este tempo (para desfazer). */
const PRONTOS_MIN = 30;
/** Pedido mais velho que isso some da tela (esquecido, dia anterior). */
const JANELA_H = 12;

const agora = () => new Date().toISOString();
const antes = (min: number) => new Date(Date.now() - min * 60_000).toISOString();

interface LinhaPedido {
	comanda_id: string; seq: number; descricao: string; unidade: string; qtd_milesimos: number; obs: string | null; preparo: string;
	user_nome: string | null; criado_em: string; cancelado_em: string | null; pronto_em: string | null; numero: number; nome: string | null;
}
export interface Cartao {
	id: string; comandaId: string; numero: number; nome: string | null; garcom: string | null; criadoEm: string; prontoEm: string | null;
	itens: { seq: number; descricao: string; qtdMilesimos: number; unidade: string; obs: string | null; preparo: string; canceladoEm: string | null; prontoEm: string | null }[];
}

/** Pedidos da tela: cada cartão é um lançamento (o que o garçom mandou de uma vez numa comanda). */
export async function pedidosDaCozinha(tdb: TenantDb, setor: Setor) {
	const linhas = await tdb.all<LinhaPedido>(
		`SELECT i.comanda_id, i.seq, i.descricao, i.unidade, i.qtd_milesimos, i.obs, i.preparo, i.user_nome, i.criado_em, i.cancelado_em, i.pronto_em, c.numero, c.nome
		   FROM comanda_itens i JOIN comandas c ON c.tenant_id = i.tenant_id AND c.id = i.comanda_id
		  WHERE i.tenant_id = ?1 AND i.preparo IS NOT NULL AND (?2 = 'TUDO' OR i.preparo = ?2)
		    AND i.criado_em > ?3 AND (i.pronto_em IS NULL OR i.pronto_em > ?4)
		  ORDER BY i.criado_em, i.comanda_id, i.seq
		  LIMIT 2000`,
		setor, antes(JANELA_H * 60), antes(PRONTOS_MIN),
	);
	const cartoes = new Map<string, Cartao>();
	for (const l of linhas) {
		const id = `${l.comanda_id}|${l.criado_em}`;
		let c = cartoes.get(id);
		if (!c) cartoes.set(id, (c = { id, comandaId: l.comanda_id, numero: l.numero, nome: l.nome, garcom: l.user_nome, criadoEm: l.criado_em, prontoEm: null, itens: [] }));
		c.itens.push({ seq: l.seq, descricao: l.descricao, qtdMilesimos: l.qtd_milesimos, unidade: l.unidade, obs: l.obs, preparo: l.preparo, canceladoEm: l.cancelado_em, prontoEm: l.pronto_em });
	}
	const todos = [...cartoes.values()];
	for (const c of todos) c.prontoEm = c.itens.every((i) => i.prontoEm) ? c.itens.reduce((m, i) => (i.prontoEm! > m ? i.prontoEm! : m), "") : null;
	return {
		pendentes: todos.filter((c) => !c.prontoEm),
		prontos: todos.filter((c) => c.prontoEm).sort((a, b) => (a.prontoEm! < b.prontoEm! ? 1 : -1)),
	};
}

async function cores(db: D1Database, tenantId: string) {
	const t = await db
		.prepare("SELECT nome_fantasia, razao_social, cozinha_amarelo_min, cozinha_vermelho_min FROM tenants WHERE id = ?1")
		.bind(tenantId)
		.first<{ nome_fantasia: string | null; razao_social: string; cozinha_amarelo_min: number; cozinha_vermelho_min: number }>();
	return { loja: t?.nome_fantasia || t?.razao_social || "", amareloMin: t?.cozinha_amarelo_min ?? 10, vermelhoMin: t?.cozinha_vermelho_min ?? 20 };
}

type CozinhaEnv = { Bindings: AppEnv["Bindings"]; Variables: { tdb: TenantDb; aparelho: { id: string; nome: string; setor: Setor } } };

/** Aparelho da cozinha: cookie próprio, preso à loja que o ligou. */
const requireAparelho = createMiddleware<CozinhaEnv>(async (c, next) => {
	const token = getCookie(c, COOKIE_COZINHA);
	if (!token) throw new HTTPException(401, { message: "Aparelho não ligado" });
	const a = await c.env.DB.prepare(
		`SELECT a.tenant_id, a.id, a.nome, a.setor FROM cozinha_aparelhos a JOIN tenants t ON t.id = a.tenant_id AND t.ativo = 1
		  WHERE a.token_hash = ?1 AND a.ativo = 1`,
	)
		.bind(await sha256(token))
		.first<{ tenant_id: string; id: string; nome: string; setor: Setor }>();
	if (!a) throw new HTTPException(401, { message: "Este aparelho foi desligado pelo gerente. Peça um código novo." });
	if (!(await modulosDaLoja(c.env.DB, a.tenant_id)).includes("COMANDAS")) throw new HTTPException(403, { message: "O adicional Mesas e comandas não está ativo nesta loja." });
	// "visto por último": no máximo uma escrita por minuto por aparelho
	await c.env.DB.prepare("UPDATE cozinha_aparelhos SET visto_em = ?3 WHERE tenant_id = ?1 AND id = ?2 AND (visto_em IS NULL OR visto_em < ?4)")
		.bind(a.tenant_id, a.id, agora(), antes(1))
		.run();
	c.set("tdb", new TenantDb(c.env.DB, a.tenant_id));
	c.set("aparelho", { id: a.id, nome: a.nome, setor: a.setor });
	await next();
});

/** Rotas do aparelho da cozinha (sem sessão de usuário). */
export const cozinhaTelaRoutes = new Hono<CozinhaEnv>()
	/** Troca o código de 6 dígitos pelo cookie do aparelho. */
	.post("/parear", async (c) => {
		const d = z.object({ codigo: z.string().trim().regex(/^\d{6}$/, "O código tem 6 números") }).parse(await c.req.json());
		const ip = c.req.header("CF-Connecting-IP") ?? "local";
		const janela = new Date(Math.floor(Date.now() / 600_000) * 600_000).toISOString();
		const falhas = await c.env.DB.prepare("SELECT n FROM cozinha_falhas WHERE ip = ?1 AND janela = ?2").bind(ip, janela).first<{ n: number }>();
		if ((falhas?.n ?? 0) >= FALHAS_MAX) throw new HTTPException(429, { message: "Muitas tentativas. Espere 10 minutos e peça um código novo ao gerente." });
		const cod = await c.env.DB.prepare("SELECT tenant_id, nome, setor FROM cozinha_codigos WHERE codigo = ?1 AND expira_em > ?2")
			.bind(d.codigo, agora())
			.first<{ tenant_id: string; nome: string; setor: Setor }>();
		if (!cod) {
			await c.env.DB.batch([
				c.env.DB.prepare("INSERT INTO cozinha_falhas (ip, janela, n) VALUES (?1, ?2, 1) ON CONFLICT (ip, janela) DO UPDATE SET n = n + 1").bind(ip, janela),
				c.env.DB.prepare("DELETE FROM cozinha_falhas WHERE janela < ?1").bind(antes(60)),
			]);
			throw new HTTPException(400, { message: "Código errado ou vencido. Peça um código novo ao gerente." });
		}
		const token = randomToken();
		const id = uuid();
		await c.env.DB.batch([
			c.env.DB.prepare("INSERT INTO cozinha_aparelhos (tenant_id, id, nome, setor, token_hash, criado_em, visto_em) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?6)").bind(
				cod.tenant_id, id, cod.nome, cod.setor, await sha256(token), agora(),
			),
			c.env.DB.prepare("DELETE FROM cozinha_codigos WHERE codigo = ?1 OR expira_em < ?2").bind(d.codigo, agora()),
		]);
		setCookie(c, COOKIE_COZINHA, token, {
			httpOnly: true, secure: new URL(c.req.url).protocol === "https:", sameSite: "Lax", path: CAMINHO_COOKIE, maxAge: 400 * 86400,
		});
		return c.json({ ok: true, nome: cod.nome, setor: cod.setor });
	})

	.get("/pedidos", requireAparelho, async (c) => {
		const ap = c.get("aparelho");
		const tdb = c.get("tdb");
		return c.json({ aparelho: ap, ...(await cores(c.env.DB, tdb.tenantId)), agora: agora(), ...(await pedidosDaCozinha(tdb, ap.setor)) });
	})

	/** Marca pronto (ou desfaz). Item cancelado marcado = a cozinha deu ciência e ele sai da tela. */
	.post("/pronto", requireAparelho, async (c) => {
		const d = z.object({ comandaId: z.string().uuid(), seqs: z.array(z.number().int().positive()).min(1).max(100), desfazer: z.boolean().default(false) }).parse(await c.req.json());
		const ap = c.get("aparelho");
		await c.get("tdb").run(
			`UPDATE comanda_itens SET pronto_em = ?4, entregue_em = CASE WHEN ?4 IS NULL THEN NULL ELSE entregue_em END
			  WHERE tenant_id = ?1 AND comanda_id = ?2 AND seq IN (SELECT value FROM json_each(?3))
			    AND preparo IS NOT NULL AND (?5 = 'TUDO' OR preparo = ?5)`,
			d.comandaId, JSON.stringify(d.seqs), d.desfazer ? null : agora(), ap.setor,
		);
		return c.json({ ok: true });
	})

	.post("/sair", async (c) => {
		const token = getCookie(c, COOKIE_COZINHA);
		if (token) await c.env.DB.prepare("UPDATE cozinha_aparelhos SET ativo = 0 WHERE token_hash = ?1").bind(await sha256(token)).run();
		deleteCookie(c, COOKIE_COZINHA, { path: CAMINHO_COOKIE });
		return c.json({ ok: true });
	});

const dataSchema = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
/** Dia de Brasília (UTC-3) em instante UTC. */
const inicioDia = (d: string) => `${d}T03:00:00.000Z`;
const diaSeguinte = (d: string) => new Date(Date.parse(`${d}T00:00:00Z`) + 86400_000).toISOString().slice(0, 10);
const diaBrasilia = (iso: string) => new Date(Date.parse(iso) - 3 * 3600_000).toISOString().slice(0, 10);
const horaBrasilia = (iso: string) => new Date(Date.parse(iso) - 3 * 3600_000).getUTCHours();

/** Gerente: aparelhos, cores, o que vai para a tela e o relatório de tempo. */
export const cozinhaRoutes = new Hono<AppEnv>()
	.use("*", requireModulo("COMANDAS"))
	.use("*", requireGerente)

	.get("/config", async (c) => {
		const tdb = c.get("tdb");
		const aparelhos = await tdb.all<{ id: string; nome: string; setor: Setor; criado_em: string; visto_em: string | null }>(
			"SELECT id, nome, setor, criado_em, visto_em FROM cozinha_aparelhos WHERE tenant_id = ?1 AND ativo = 1 ORDER BY criado_em",
		);
		const marcados = await tdb.first<{ n: number }>("SELECT COUNT(*) AS n FROM products WHERE tenant_id = ?1 AND ativo = 1 AND preparo IS NOT NULL");
		const { amareloMin, vermelhoMin } = await cores(c.env.DB, tdb.tenantId);
		return c.json({ amareloMin, vermelhoMin, aparelhos, produtosNaTela: marcados?.n ?? 0 });
	})

	.put("/config", async (c) => {
		const d = z
			.object({ amareloMin: z.number().int().min(1).max(240), vermelhoMin: z.number().int().min(2).max(480) })
			.refine((v) => v.vermelhoMin > v.amareloMin, { message: "O vermelho precisa vir depois do amarelo" })
			.parse(await c.req.json());
		await c.env.DB.prepare("UPDATE tenants SET cozinha_amarelo_min = ?2, cozinha_vermelho_min = ?3 WHERE id = ?1").bind(c.get("tdb").tenantId, d.amareloMin, d.vermelhoMin).run();
		return c.json({ ok: true });
	})

	/** Código de 6 dígitos para ligar um aparelho (vale 10 minutos, uma vez). */
	.post("/codigo", async (c) => {
		const d = z.object({ nome: z.string().trim().min(1).max(40).default("Cozinha"), setor: z.enum(SETORES).default("TUDO") }).parse(await c.req.json());
		const expiraEm = new Date(Date.now() + CODIGO_MIN * 60_000).toISOString();
		for (let t = 0; t < 5; t++) {
			const n = crypto.getRandomValues(new Uint32Array(1))[0] % 1_000_000;
			const codigo = String(n).padStart(6, "0");
			const r = await c.env.DB.prepare("INSERT OR IGNORE INTO cozinha_codigos (codigo, tenant_id, nome, setor, expira_em) VALUES (?1, ?2, ?3, ?4, ?5)")
				.bind(codigo, c.get("tdb").tenantId, d.nome, d.setor, expiraEm)
				.run();
			if (r.meta.changes) return c.json({ codigo, expiraEm });
		}
		throw new HTTPException(503, { message: "Tente de novo em instantes" });
	})

	.delete("/aparelhos/:id", async (c) => {
		await c.get("tdb").run("UPDATE cozinha_aparelhos SET ativo = 0 WHERE tenant_id = ?1 AND id = ?2", c.req.param("id"));
		return c.json({ ok: true });
	})

	/** O que vai para a tela: produtos ativos (fora a taxa de serviço) e o preparo de cada um. */
	.get("/produtos", async (c) => {
		const produtos = await c
			.get("tdb")
			.all<{ id: string; codigo: string | null; descricao: string; preparo: string | null }>(
				"SELECT id, codigo, descricao, preparo FROM products WHERE tenant_id = ?1 AND ativo = 1 AND servico = 0 ORDER BY descricao LIMIT 5000",
			);
		return c.json({ produtos });
	})
	.put("/produtos", async (c) => {
		const d = z.object({ ids: z.array(z.string().uuid()).min(1).max(1000), preparo: z.enum(["COZINHA", "BAR"]).nullable() }).parse(await c.req.json());
		const r = await c
			.get("tdb")
			.run(
				"UPDATE products SET preparo = ?3 WHERE tenant_id = ?1 AND servico = 0 AND id IN (SELECT value FROM json_each(?2))",
				JSON.stringify(d.ids), d.preparo,
			);
		return c.json({ ok: true, alterados: r.meta.changes });
	})

	/** Tempo de preparo: do lançamento ao "pronto" (itens cancelados ficam de fora). */
	.get("/relatorio", async (c) => {
		const de = dataSchema.parse(c.req.query("de"));
		const ate = dataSchema.parse(c.req.query("ate"));
		const tdb = c.get("tdb");
		const linhas = await tdb.all<{ descricao: string; criado_em: string; pronto_em: string; comanda_id: string }>(
			`SELECT descricao, criado_em, pronto_em, comanda_id FROM comanda_itens
			  WHERE tenant_id = ?1 AND preparo IS NOT NULL AND pronto_em IS NOT NULL AND cancelado_em IS NULL
			    AND criado_em >= ?2 AND criado_em < ?3 LIMIT 50000`,
			inicioDia(de), inicioDia(diaSeguinte(ate)),
		);
		const { vermelhoMin } = await cores(c.env.DB, tdb.tenantId);
		const min = (l: { criado_em: string; pronto_em: string }) => Math.max(0, (Date.parse(l.pronto_em) - Date.parse(l.criado_em)) / 60_000);
		const media = (xs: number[]) => (xs.length ? Math.round((xs.reduce((a, v) => a + v, 0) / xs.length) * 10) / 10 : 0);
		const agrupar = <K extends string | number>(f: (l: (typeof linhas)[number]) => K) => {
			const m = new Map<K, number[]>();
			for (const l of linhas) m.set(f(l), [...(m.get(f(l)) ?? []), min(l)]);
			return [...m.entries()].map(([k, xs]) => ({ k, mediaMin: media(xs), itens: xs.length }));
		};
		// "pedido" atrasado = lançamento (cartão) que levou mais que o vermelho para ficar todo pronto
		const cartoes = new Map<string, number>();
		for (const l of linhas) {
			const k = `${l.comanda_id}|${l.criado_em}`;
			cartoes.set(k, Math.max(cartoes.get(k) ?? 0, min(l)));
		}
		return c.json({
			mediaMin: media(linhas.map(min)),
			itens: linhas.length,
			pedidos: cartoes.size,
			atrasados: [...cartoes.values()].filter((m) => m > vermelhoMin).length,
			vermelhoMin,
			porDia: agrupar((l) => diaBrasilia(l.criado_em)).map(({ k, ...r }) => ({ dia: k, ...r })).sort((a, b) => (a.dia < b.dia ? -1 : 1)),
			porHora: agrupar((l) => horaBrasilia(l.criado_em)).map(({ k, ...r }) => ({ hora: k, ...r })).sort((a, b) => a.hora - b.hora),
			maisDemorados: agrupar((l) => l.descricao).map(({ k, ...r }) => ({ descricao: k, ...r })).sort((a, b) => b.mediaMin - a.mediaMin).slice(0, 10),
		});
	});
