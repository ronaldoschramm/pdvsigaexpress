import { Hono } from "hono";
import { HTTPException } from "hono/http-exception";
import type { AppEnv } from "../types";
import { CEST_URL, cestsDoNcm, gravarTabelaCest, lerArquivoCest, lerPaginaConfaz, metaCest, problemaCest, type TabelaCest } from "../lib/cest";
import { hojeBrasilia } from "../lib/cobranca";

/**
 * Tabela CEST: sugestão no cadastro de produtos (qualquer usuário) e carga pela administração
 * (Planos › Tabela CEST). A tabela é a mesma para todas as lojas.
 */

/** Lança 400 se o CEST não existir ou não combinar com o NCM (400: o api() do front trata 422 como resposta normal). */
export async function exigirCestValido(db: D1Database, ncm: string, cest: string | null | undefined) {
	const p = await problemaCest(db, ncm, cest);
	if (p) throw new HTTPException(400, { message: p });
}

export const cestRoutes = new Hono<AppEnv>()
	/** CEST possíveis para um NCM. carregada=false: tabela ainda não carregada. */
	.get("/", async (c) => {
		const ncm = (c.req.query("ncm") ?? "").replace(/\D/g, "");
		if (!/^\d{8}$/.test(ncm)) return c.json({ carregada: true, itens: [] });
		const itens = await cestsDoNcm(c.env.DB, ncm);
		return c.json(itens === null ? { carregada: false, itens: [] } : { carregada: true, itens });
	})

	/** Um CEST: descrição, para mostrar embaixo do campo; com ?ncm= confere o par. */
	.get("/:cest{[0-9]{7}}", async (c) => {
		const cest = c.req.param("cest");
		const meta = await metaCest(c.env.DB);
		if (!meta) return c.json({ cest, valido: null });
		const r = await c.env.DB.prepare("SELECT cest, descricao, segmento FROM cest WHERE lote = ?1 AND cest = ?2")
			.bind(meta.lote, cest)
			.first<{ cest: string; descricao: string; segmento: string | null }>();
		if (!r) return c.json({ cest, valido: false, problema: await problemaCest(c.env.DB, "00000000", cest) });
		const ncm = (c.req.query("ncm") ?? "").replace(/\D/g, "");
		const problema = /^\d{8}$/.test(ncm) ? await problemaCest(c.env.DB, ncm, cest) : null;
		return c.json({ ...r, valido: !problema, problema });
	});

/** Administração (montada em /admin/cest, já exige administrador da plataforma). */
export const adminCestRoutes = new Hono<AppEnv>()
	.get("/", async (c) => c.json({ meta: await metaCest(c.env.DB), fonte: CEST_URL }))

	/** Lê a página do convênio direto do CONFAZ. */
	.post("/atualizar", async (c) => {
		let html: string;
		try {
			const r = await fetch(CEST_URL, { headers: { "User-Agent": "Mozilla/5.0 (PDV SigaExpress; tabela CEST)" }, signal: AbortSignal.timeout(30_000) });
			if (!r.ok) throw new Error(`o CONFAZ respondeu ${r.status}`);
			html = await r.text();
		} catch (e) {
			const motivo = (e as Error).name === "TimeoutError" ? "o CONFAZ não respondeu em 30 segundos" : (e as Error).message;
			console.error("cest: download do CONFAZ falhou:", motivo);
			throw new HTTPException(502, {
				message: `Não foi possível ler a página do CONFAZ (${motivo}). Abra a página do convênio pelo link, salve com Ctrl+S ("Página da Web, somente HTML") e use "Enviar arquivo".`,
			});
		}
		return c.json(await carregar(c.env.DB, () => lerPaginaConfaz(html, hojeBrasilia()), "CONFAZ", c.get("auth").nome));
	})

	/** Plano B: a página salva pelo navegador (.html) ou uma planilha CSV (CEST; NCM; descrição). */
	.post("/arquivo", async (c) => {
		const conteudo = await c.req.text();
		return c.json(await carregar(c.env.DB, () => lerArquivoCest(conteudo, hojeBrasilia()), "ARQUIVO", c.get("auth").nome));
	});

async function carregar(db: D1Database, ler: () => TabelaCest, origem: "CONFAZ" | "ARQUIVO", quem: string) {
	let t: TabelaCest;
	try {
		t = ler();
	} catch (e) {
		throw new HTTPException(400, { message: (e as Error).message });
	}
	return gravarTabelaCest(db, t, origem, quem);
}
