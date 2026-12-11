import { Hono } from "hono";
import { HTTPException } from "hono/http-exception";
import type { AppEnv } from "../types";
import { gravarTabelaNcm, metaNcm, montarTabela, NCM_SEM_CLASSIFICACAO, NCM_URL, termosBusca, type TabelaNcm } from "../lib/ncm";
import { hojeBrasilia } from "../lib/cobranca";

/**
 * Tabela NCM oficial: busca no cadastro de produtos (qualquer usuário) e carga pela administração
 * (Planos › Tabela NCM). A tabela é a mesma para todas as lojas.
 */


/**
 * Códigos que não existem na tabela vigente. Tabela ainda não carregada: não bloqueia nada.
 * "00000000" (sem classificação: serviços, taxa) é sempre aceito.
 */
export async function ncmInvalidos(db: D1Database, codigos: string[]): Promise<string[]> {
	const unicos = [...new Set(codigos.filter((c) => c && c !== NCM_SEM_CLASSIFICACAO))];
	if (!unicos.length) return [];
	const meta = await metaNcm(db);
	if (!meta) return [];
	const { results } = await db
		.prepare("SELECT codigo FROM ncm WHERE lote = ?1 AND codigo IN (SELECT value FROM json_each(?2))")
		.bind(meta.lote, JSON.stringify(unicos))
		.all<{ codigo: string }>();
	const achados = new Set(results.map((r) => r.codigo));
	return unicos.filter((c) => !achados.has(c));
}

export const mensagemNcmInvalido = (codigos: string[]) =>
	codigos.length === 1
		? `O NCM ${codigos[0]} não existe na tabela NCM vigente. Use a busca do campo NCM para achar o código certo.`
		: `Estes NCM não existem na tabela NCM vigente: ${codigos.join(", ")}. Use a busca do campo NCM para achar os códigos certos.`;

/** Lança 400 se algum NCM não existir (400 e não 422: o api() do front trata 422 como resposta normal). */
export async function exigirNcmValido(db: D1Database, ...codigos: (string | null | undefined)[]) {
	const ruins = await ncmInvalidos(db, codigos.filter((c): c is string => !!c));
	if (ruins.length) throw new HTTPException(400, { message: mensagemNcmInvalido(ruins) });
}

/** Busca no cadastro de produtos: por código (prefixo) ou palavras da descrição; e o NCM já usado em produtos parecidos da loja. */
export const ncmRoutes = new Hono<AppEnv>()
	.get("/", async (c) => {
		const q = (c.req.query("q") ?? "").trim().slice(0, 80);
		const meta = await metaNcm(c.env.DB);
		if (!meta) return c.json({ carregada: false, itens: [], daLoja: [] });
		const { codigo, palavras } = termosBusca(q);
		if (!codigo && !palavras.length) return c.json({ carregada: true, itens: [], daLoja: [] });

		const binds: string[] = [];
		const where = codigo
			? (binds.push(`${codigo}%`), "codigo LIKE ?2")
			: palavras
					.map((alts) => `(${alts.map((a) => (binds.push(`%${a}%`), `busca LIKE ?${binds.length + 1}`)).join(" OR ")})`)
					.join(" AND ");
		// palavra na descrição do próprio código vem antes de palavra só no caminho (níveis acima)
		const ordem = codigo ? "codigo" : `CASE WHEN busca_desc LIKE ?${binds.length + 2} THEN 0 ELSE 1 END, codigo`;
		const { results: itens } = await c.env.DB.prepare(
			`SELECT codigo, descricao, caminho FROM ncm WHERE lote = ?1 AND ${where} ORDER BY ${ordem} LIMIT 30`,
		)
			.bind(meta.lote, ...binds, ...(codigo ? [] : [`%${palavras[0].at(-1)}%`]))
			.all<{ codigo: string; descricao: string; caminho: string | null }>();

		// produtos da loja com descrição parecida: o NCM que a loja já usa
		let daLoja: { ncm: string; exemplo: string; n: number }[] = [];
		if (!codigo) {
			// descrição do produto como a loja escreveu: só a palavra digitada (sem o sinônimo da tabela)
			const like = palavras.map((_, i) => `lower(descricao) LIKE ?${i + 2}`).join(" AND ");
			daLoja = await c.get("tdb").all<{ ncm: string; exemplo: string; n: number }>(
				`SELECT ncm, MIN(descricao) AS exemplo, COUNT(*) AS n FROM products
				  WHERE tenant_id = ?1 AND ativo = 1 AND ncm IS NOT NULL AND ncm <> '${NCM_SEM_CLASSIFICACAO}' AND ${like}
				  GROUP BY ncm ORDER BY n DESC LIMIT 5`,
				...palavras.map((alts) => `%${alts[0]}%`),
			);
		}
		return c.json({ carregada: true, itens, daLoja });
	})

	/** Um código: descrição e caminho, para mostrar embaixo do campo. */
	.get("/:codigo{[0-9]{8}}", async (c) => {
		const codigo = c.req.param("codigo");
		if (codigo === NCM_SEM_CLASSIFICACAO) return c.json({ codigo, descricao: "Sem classificação (serviços)", caminho: null, valido: true });
		const meta = await metaNcm(c.env.DB);
		if (!meta) return c.json({ codigo, valido: null });
		const r = await c.env.DB.prepare("SELECT codigo, descricao, caminho FROM ncm WHERE lote = ?1 AND codigo = ?2")
			.bind(meta.lote, codigo)
			.first<{ codigo: string; descricao: string; caminho: string | null }>();
		return c.json(r ? { ...r, valido: true } : { codigo, valido: false });
	});

/** Administração (montada em /admin/ncm, já exige administrador da plataforma). */
export const adminNcmRoutes = new Hono<AppEnv>()
	.get("/", async (c) => c.json({ meta: await metaNcm(c.env.DB), fonte: NCM_URL }))

	/** Baixa a tabela vigente direto do Siscomex. */
	.post("/atualizar", async (c) => {
		let json: unknown;
		try {
			// o Siscomex às vezes não responde a servidores fora do Brasil: sem limite, o botão ficaria girando para sempre
			const r = await fetch(NCM_URL, {
				headers: { Accept: "application/json", "User-Agent": "Mozilla/5.0 (PDV SigaExpress; tabela NCM)" },
				signal: AbortSignal.timeout(30_000),
			});
			if (!r.ok) throw new Error(`o Siscomex respondeu ${r.status}`);
			json = await r.json();
		} catch (e) {
			const motivo = (e as Error).name === "TimeoutError" ? "o Siscomex não respondeu em 30 segundos" : (e as Error).message;
			console.error("ncm: download do Siscomex falhou:", motivo);
			throw new HTTPException(502, {
				message: `Não foi possível baixar a tabela do Siscomex (${motivo}). Clique em "baixar arquivo oficial" (vai para a pasta Downloads) e depois em "Enviar arquivo .json".`,
			});
		}
		return c.json(await carregar(c.env.DB, json, "SISCOMEX", c.get("auth").nome));
	})

	/** Plano B: o administrador envia o JSON baixado no navegador. */
	.post("/arquivo", async (c) => {
		let json: unknown;
		try {
			json = JSON.parse(await c.req.text());
		} catch {
			throw new HTTPException(400, { message: "O arquivo não é um JSON válido. Envie o arquivo .json da tabela NCM baixado do Siscomex." });
		}
		return c.json(await carregar(c.env.DB, json, "ARQUIVO", c.get("auth").nome));
	});

async function carregar(db: D1Database, json: unknown, origem: "SISCOMEX" | "ARQUIVO", quem: string) {
	let t: TabelaNcm;
	try {
		t = montarTabela(json, hojeBrasilia());
	} catch (e) {
		throw new HTTPException(400, { message: (e as Error).message });
	}
	return gravarTabelaNcm(db, t, origem, quem);
}

