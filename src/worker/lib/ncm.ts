/**
 * Tabela NCM oficial (Siscomex): leitura do JSON publicado, busca e validação.
 * Fonte: https://portalunico.siscomex.gov.br/classif/api/publico/nomenclatura/download/json?perfil=PUBLICO
 * Sem imports de runtime: também usada pelo script de carga (scripts/ncm-sql.mts).
 */

export const NCM_URL = "https://portalunico.siscomex.gov.br/classif/api/publico/nomenclatura/download/json?perfil=PUBLICO";

/** NCM aceito sem estar na tabela: serviços e itens sem classificação (ex.: taxa de serviço, OS). */
export const NCM_SEM_CLASSIFICACAO = "00000000";

export interface ItemNcm { codigo: string; descricao: string; caminho: string; busca: string; buscaDesc: string }
export interface TabelaNcm { vigencia: string | null; ato: string | null; itens: ItemNcm[] }

/** Minúsculo, sem acento e só letras/números, para comparar descrições. */
export function normalizar(s: string): string {
	return s
		.normalize("NFD")
		.replace(/[̀-ͯ]/g, "")
		.toLowerCase()
		.replace(/[^a-z0-9]+/g, " ")
		.trim();
}

/** "-- Cerveja sem álcool" → "Cerveja sem álcool" (os traços marcam o nível na tabela; algumas descrições vêm com <i>). */
const limpar = (s: string) => s.replace(/<[^>]+>/g, "").replace(/^[\s\-–]+/, "").replace(/\s+/g, " ").trim();

/** Singular aproximado do português: "minerais" → "mineral", "sabões" → "sabao", "cervejas" → "cerveja". */
export function singular(p: string): string {
	if (p.length <= 3 || /^\d+$/.test(p)) return p;
	if (/(oes|aes)$/.test(p)) return p.slice(0, -3) + "ao";
	if (/ais$/.test(p)) return p.slice(0, -3) + "al";
	if (/eis$/.test(p)) return p.slice(0, -3) + "el";
	if (/ns$/.test(p)) return p.slice(0, -2) + "m";
	if (/[^s]s$/.test(p)) return p.slice(0, -1);
	return p;
}

/** Texto para a coluna `busca`: normalizado e com cada palavra no singular. */
export const indexar = (s: string) => normalizar(s).split(" ").map(singular).join(" ");

/**
 * Nomes do dia a dia que a tabela oficial não usa (já normalizados e no singular).
 * A busca aceita a palavra digitada OU o termo da tabela.
 */
const SINONIMOS: Record<string, string> = {
	refrigerante: "agua gaseificada",
	refri: "agua gaseificada",
	celular: "smartphone",
	salgadinho: "expansao",
	sabonete: "sabao",
	picole: "sorvete",
	chinelo: "calcado",
	sandalia: "calcado",
	tenis: "calcado",
};
const generico = (s: string) => /^(outros|outras)$/.test(normalizar(s));

/** "31/12/9999" → "9999-12-31". */
const iso = (d: unknown) => (typeof d === "string" && /^\d{2}\/\d{2}\/\d{4}$/.test(d) ? `${d.slice(6)}-${d.slice(3, 5)}-${d.slice(0, 2)}` : null);

/**
 * Lê o JSON do Siscomex e devolve só os códigos finais (8 dígitos) vigentes em `hoje` (AAAA-MM-DD),
 * cada um com o caminho dos níveis acima. Lança erro se o arquivo não tiver o formato esperado.
 */
export function montarTabela(json: unknown, hoje: string): TabelaNcm {
	const j = json as { Data_Ultima_Atualizacao_NCM?: string; Ato?: string; Nomenclaturas?: unknown };
	if (!j || !Array.isArray(j.Nomenclaturas)) throw new Error("O arquivo não é a tabela NCM do Siscomex (falta a lista \"Nomenclaturas\").");
	const nos = new Map<string, string>();
	const folhas: { codigo: string; descricao: string }[] = [];
	for (const n of j.Nomenclaturas as { Codigo?: unknown; Descricao?: unknown; Data_Inicio?: unknown; Data_Fim?: unknown }[]) {
		if (typeof n?.Codigo !== "string" || typeof n.Descricao !== "string") continue;
		const ini = iso(n.Data_Inicio);
		const fim = iso(n.Data_Fim);
		if ((ini && ini > hoje) || (fim && fim < hoje)) continue;
		const digitos = n.Codigo.replace(/\D/g, "");
		const descricao = limpar(n.Descricao);
		nos.set(digitos, descricao);
		if (digitos.length === 8) folhas.push({ codigo: digitos, descricao });
	}
	if (folhas.length < 5000) throw new Error(`A tabela veio com só ${folhas.length} códigos NCM; esperado mais de 10 mil. Nada foi alterado.`);
	const itens = folhas.map(({ codigo, descricao }) => {
		const niveis: string[] = [];
		for (const tam of [4, 5, 6, 7]) {
			const d = nos.get(codigo.slice(0, tam));
			if (d && !generico(d.replace(/:$/, "")) && niveis[niveis.length - 1] !== d) niveis.push(d.replace(/:$/, ""));
		}
		const caminho = niveis.join(" › ");
		return { codigo, descricao, caminho, busca: indexar(`${codigo} ${caminho} ${descricao}`), buscaDesc: indexar(descricao) };
	});
	return { vigencia: j.Data_Ultima_Atualizacao_NCM ?? null, ato: j.Ato ?? null, itens };
}

/** Linhas por INSERT: 6 parâmetros cada, dentro do limite de 100 do D1 (~660 comandos para 10,5 mil códigos). */
export const LINHAS_POR_INSERT = 16;

/**
 * Termos da busca: se for número, o prefixo do código; senão, grupos de alternativas por palavra
 * (a palavra no singular e, se houver, o sinônimo da tabela). Cada grupo precisa bater.
 */
export function termosBusca(q: string): { codigo: string | null; palavras: string[][] } {
	const digitos = q.replace(/[.\s]/g, "");
	if (/^\d{2,8}$/.test(digitos)) return { codigo: digitos, palavras: [] };
	const palavras = normalizar(q)
		.split(" ")
		.filter((p) => p.length >= 2 && !["de", "da", "do", "em", "com", "para", "sem"].includes(p))
		.map(singular)
		.map((p) => (SINONIMOS[p] ? [p, SINONIMOS[p]] : [p]))
		.slice(0, 6);
	return { codigo: null, palavras };
}

// ---------- D1 ----------

export interface MetaNcm { lote: string; vigencia: string | null; ato: string | null; total: number; origem: string | null; atualizado_em: string; atualizado_por: string | null }

export const metaNcm = (db: D1Database) => db.prepare("SELECT * FROM ncm_meta WHERE id = 1").first<MetaNcm>();

/** Grava uma carga nova inteira e só então troca o lote vigente (a busca nunca vê tabela pela metade). */
export async function gravarTabelaNcm(db: D1Database, t: TabelaNcm, origem: "SISCOMEX" | "ARQUIVO", quem: string) {
	const atual = await metaNcm(db);
	const lote = new Date().toISOString();
	// sobras de uma carga que falhou no meio
	await db.prepare("DELETE FROM ncm WHERE lote <> ?1").bind(atual?.lote ?? "").run();
	const stmts: D1PreparedStatement[] = [];
	for (let i = 0; i < t.itens.length; i += LINHAS_POR_INSERT) {
		const parte = t.itens.slice(i, i + LINHAS_POR_INSERT);
		stmts.push(
			db
				.prepare(`INSERT INTO ncm (lote, codigo, descricao, caminho, busca, busca_desc) VALUES ${parte.map(() => "(?, ?, ?, ?, ?, ?)").join(", ")}`)
				.bind(...parte.flatMap((x) => [lote, x.codigo, x.descricao, x.caminho || null, x.busca, x.buscaDesc])),
		);
	}
	for (let i = 0; i < stmts.length; i += 100) await db.batch(stmts.slice(i, i + 100));
	await db.batch([
		db
			.prepare(
				`INSERT INTO ncm_meta (id, lote, vigencia, ato, total, origem, atualizado_em, atualizado_por) VALUES (1, ?1, ?2, ?3, ?4, ?5, strftime('%Y-%m-%dT%H:%M:%fZ','now'), ?6)
				 ON CONFLICT (id) DO UPDATE SET lote = excluded.lote, vigencia = excluded.vigencia, ato = excluded.ato, total = excluded.total,
				   origem = excluded.origem, atualizado_em = excluded.atualizado_em, atualizado_por = excluded.atualizado_por`,
			)
			.bind(lote, t.vigencia, t.ato, t.itens.length, origem, quem),
		db.prepare("DELETE FROM ncm WHERE lote <> ?1").bind(lote),
	]);
	return { total: t.itens.length, vigencia: t.vigencia, ato: t.ato, anterior: atual?.total ?? null };
}
