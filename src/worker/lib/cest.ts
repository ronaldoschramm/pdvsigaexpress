/**
 * Tabela CEST (Convênio ICMS 142/2018, anexos II a XXVII): leitura da página do CONFAZ ou de uma planilha CSV,
 * ligação CEST ↔ NCM e carga no D1. Sem imports de runtime: também usada pelos testes em Node.
 *
 * Como a página do CONFAZ marca as coisas:
 * - linha normal (classe A7-…): redação vigente; descrição "REVOGADO" = item revogado;
 * - linha verde (classe …verde): redação anterior, vale só se a nota "efeitos até DD.MM.AA" ainda não passou;
 * - nota "Acrescido/Nova redação … efeitos a partir de DD.MM.AA" com data futura: as linhas seguintes ainda não valem.
 */

export const CEST_URL = "https://www.confaz.fazenda.gov.br/legislacao/convenios/2018/CV142_18";

export interface ItemCest {
	cest: string; // 7 dígitos
	/** Prefixos de NCM (2 a 8 dígitos) a que o CEST se aplica. */
	ncms: string[];
	descricao: string;
	segmento: string | null;
}
export interface TabelaCest { itens: ItemCest[] }

const texto = (h: string) =>
	h
		.replace(/<[^>]+>/g, " ")
		.replace(/&nbsp;|&#160;/g, " ")
		.replace(/&amp;/g, "&")
		.replace(/&lt;/g, "<")
		.replace(/&gt;/g, ">")
		.replace(/&quot;/g, '"')
		.replace(/&#(\d+);/g, (_, n) => String.fromCharCode(Number(n)))
		.replace(/\s+/g, " ")
		.trim();

/** "01.11.26" ou "01.11.2026" → "2026-11-01". */
function data(d: string): string | null {
	const m = /^(\d{2})\.(\d{2})\.(\d{2}|\d{4})$/.exec(d);
	if (!m) return null;
	const ano = m[3].length === 2 ? `20${m[3]}` : m[3];
	return `${ano}-${m[2]}-${m[1]}`;
}
const DATA = String.raw`(\d{2}\.\d{2}\.(?:\d{4}|\d{2}))`;

/** Célula NCM/SH → prefixos. "3815.12.10 3815.12.90" · "4010.3" · "Capítulos 13 e 15 a 23". */
export function prefixosNcm(celula: string): string[] {
	const t = celula.replace(/ /g, " ").trim();
	if (/cap[ií]tulo/i.test(t)) {
		const caps: string[] = [];
		const nums = t.replace(/cap[ií]tulos?/gi, " ");
		for (const m of nums.matchAll(/(\d{1,2})(?:\s*a\s*(\d{1,2}))?/g)) {
			const de = Number(m[1]);
			const ate = m[2] ? Number(m[2]) : de;
			for (let c = de; c <= ate && c <= 99; c++) caps.push(String(c).padStart(2, "0"));
		}
		return [...new Set(caps)];
	}
	return [...new Set(t.split(/[\s,;]+/).map((x) => x.replace(/\D/g, "")).filter((x) => x.length >= 2 && x.length <= 8))];
}

/** Lê a página do Convênio ICMS 142/2018 (HTML do CONFAZ). */
export function lerPaginaConfaz(html: string, hoje: string): TabelaCest {
	if (!/A7-2Tabelajustificado/.test(html) || !/\d{2}\.\d{3}\.\d{2}/.test(html)) {
		throw new Error("A página não tem as tabelas do Convênio ICMS 142/2018 (o CONFAZ pode ter mudado o formato). Use a planilha CSV.");
	}
	const itens = new Map<string, ItemCest>();
	let segmento: string | null = null;
	let anexoAberto = false;
	let futuro = false; // linhas normais depois de nota com vigência futura
	let verdeVale = false; // linhas verdes depois de "efeitos até" ainda não vencido

	for (const m of html.matchAll(/<p class="A6-1Subtitulo"[^>]*>([\s\S]*?)<\/p>|<tr[^>]*>([\s\S]*?)<\/tr>/g)) {
		if (m[1] !== undefined) {
			const t = texto(m[1]);
			if (/^ANEXO [IVXL]+$/.test(t)) anexoAberto = true;
			else if (anexoAberto) {
				segmento = t;
				anexoAberto = false;
			}
			continue;
		}
		const linha = m[2];
		// algumas linhas têm células vazias sobrando: trabalha só com as preenchidas
		const celulas = [...linha.matchAll(/<td[^>]*>([\s\S]*?)<\/td>/g)].map((c) => texto(c[1])).filter(Boolean);
		if (/A8-1Remissao|A8-2RemissaoAnt/.test(linha) && celulas.length === 1) {
			const t = celulas[0];
			if (/A8-1Remissao/.test(linha)) {
				const desde = new RegExp(`efeitos a partir de ${DATA}`, "i").exec(t);
				const d = desde ? data(desde[1]) : null;
				futuro = !!d && d > hoje;
			} else {
				// "efeitos até 31.12.19" ou "efeitos de 01.12.20 a 31.05.21": vale a última data citada
				const datas = [...t.matchAll(new RegExp(DATA, "g"))].map((x) => data(x[1]));
				const d = datas.at(-1) ?? null;
				verdeVale = !!d && d >= hoje;
			}
			continue;
		}
		const i = celulas.findIndex((c) => /^\d{2}\.\d{3}\.\d{2}$/.test(c));
		if (i < 0 || celulas.length < i + 2) continue;
		const cest = celulas[i];
		const ncmTxt = celulas[i + 1];
		const descricao = celulas[i + 2] ?? "";
		const verde = /verde/.test(linha);
		if (verde ? !verdeVale : futuro) continue;
		if (!descricao || /^revogad/i.test(descricao) || /^revogad/i.test(ncmTxt)) continue;
		const codigo = cest.replace(/\D/g, "");
		if (itens.has(codigo)) continue; // anexo XXVII repete CEST dos outros anexos: vale o primeiro
		// célula NCM vazia faria a descrição "subir" para o lugar do NCM: só aceita números ou "Capítulos …"
		if (!/^[\d.\s,;]+$|cap[ií]tulo/i.test(ncmTxt)) continue;
		const ncms = prefixosNcm(ncmTxt);
		if (!ncms.length) continue;
		itens.set(codigo, { cest: codigo, ncms, descricao, segmento });
	}
	if (itens.size < 500) throw new Error(`A página veio com só ${itens.size} CEST; esperado mais de mil. Nada foi alterado.`);
	return { itens: [...itens.values()] };
}

/**
 * Planilha CSV (plano B): CEST; NCM; descrição [; segmento]. Aceita ";" ou "," e cabeçalho.
 * NCM pode ter vários códigos separados por espaço ou barra.
 */
export function lerCsvCest(csv: string): TabelaCest {
	const linhas = csv.replace(/^﻿/, "").split(/\r?\n/).filter((l) => l.trim());
	const sep = (linhas[0] ?? "").split(";").length >= 3 ? ";" : ",";
	const itens = new Map<string, ItemCest>();
	for (const l of linhas) {
		const c = l.split(sep).map((x) => x.trim().replace(/^"|"$/g, ""));
		const codigo = (c[0] ?? "").replace(/\D/g, "");
		if (codigo.length !== 7) continue; // cabeçalho ou linha ruim
		const ncms = prefixosNcm((c[1] ?? "").replace(/\//g, " "));
		const descricao = (c[2] ?? "").trim();
		if (!ncms.length || !descricao) continue;
		if (!itens.has(codigo)) itens.set(codigo, { cest: codigo, ncms, descricao, segmento: c[3]?.trim() || null });
	}
	if (itens.size < 100) throw new Error(`A planilha veio com só ${itens.size} CEST válidos. Use colunas: CEST; NCM; descrição. Nada foi alterado.`);
	return { itens: [...itens.values()] };
}

/** Página do CONFAZ (salva pelo navegador) ou CSV: decide pelo conteúdo. */
export function lerArquivoCest(conteudo: string, hoje: string): TabelaCest {
	return /<html|<table/i.test(conteudo) ? lerPaginaConfaz(conteudo, hoje) : lerCsvCest(conteudo);
}

/** "2106901" ou "21.069.01" → "21.069.01". */
export const fmtCest = (c: string) => (c.length === 7 ? `${c.slice(0, 2)}.${c.slice(2, 5)}.${c.slice(5)}` : c);

// ---------- D1 ----------

export interface MetaCest { lote: string; total: number; origem: string | null; atualizado_em: string; atualizado_por: string | null }

export const metaCest = (db: D1Database) => db.prepare("SELECT * FROM cest_meta WHERE id = 1").first<MetaCest>();

/** Grava a carga inteira e só então troca o lote vigente. */
export async function gravarTabelaCest(db: D1Database, t: TabelaCest, origem: "CONFAZ" | "ARQUIVO", quem: string) {
	const atual = await metaCest(db);
	const lote = new Date().toISOString();
	await db.batch([
		db.prepare("DELETE FROM cest WHERE lote <> ?1").bind(atual?.lote ?? ""),
		db.prepare("DELETE FROM cest_ncm WHERE lote <> ?1").bind(atual?.lote ?? ""),
	]);
	const stmts: D1PreparedStatement[] = [];
	for (let i = 0; i < t.itens.length; i += 20) {
		const parte = t.itens.slice(i, i + 20); // 5 parâmetros por linha
		stmts.push(
			db
				.prepare(`INSERT INTO cest (lote, cest, descricao, segmento, ncms) VALUES ${parte.map(() => "(?, ?, ?, ?, ?)").join(", ")}`)
				.bind(...parte.flatMap((x) => [lote, x.cest, x.descricao, x.segmento, x.ncms.join(" ")])),
		);
	}
	const pares = t.itens.flatMap((x) => x.ncms.map((n) => [x.cest, n] as const));
	for (let i = 0; i < pares.length; i += 33) {
		const parte = pares.slice(i, i + 33); // 3 parâmetros por linha
		stmts.push(
			db.prepare(`INSERT OR IGNORE INTO cest_ncm (lote, cest, prefixo) VALUES ${parte.map(() => "(?, ?, ?)").join(", ")}`).bind(...parte.flatMap(([c, n]) => [lote, c, n])),
		);
	}
	for (let i = 0; i < stmts.length; i += 100) await db.batch(stmts.slice(i, i + 100));
	await db.batch([
		db
			.prepare(
				`INSERT INTO cest_meta (id, lote, total, origem, atualizado_em, atualizado_por) VALUES (1, ?1, ?2, ?3, strftime('%Y-%m-%dT%H:%M:%fZ','now'), ?4)
				 ON CONFLICT (id) DO UPDATE SET lote = excluded.lote, total = excluded.total, origem = excluded.origem,
				   atualizado_em = excluded.atualizado_em, atualizado_por = excluded.atualizado_por`,
			)
			.bind(lote, t.itens.length, origem, quem),
		db.prepare("DELETE FROM cest WHERE lote <> ?1").bind(lote),
		db.prepare("DELETE FROM cest_ncm WHERE lote <> ?1").bind(lote),
	]);
	return { total: t.itens.length, anterior: atual?.total ?? null };
}

/** CEST possíveis para um NCM de 8 dígitos (prefixo do CEST casa com o começo do NCM). */
export async function cestsDoNcm(db: D1Database, ncm: string) {
	const meta = await metaCest(db);
	if (!meta) return null;
	const { results } = await db
		.prepare(
			`SELECT c.cest, c.descricao, c.segmento FROM cest_ncm n JOIN cest c ON c.lote = n.lote AND c.cest = n.cest
			  WHERE n.lote = ?1 AND substr(?2, 1, length(n.prefixo)) = n.prefixo
			  GROUP BY c.cest ORDER BY MAX(length(n.prefixo)) DESC, c.cest LIMIT 60`,
		)
		.bind(meta.lote, ncm)
		.all<{ cest: string; descricao: string; segmento: string | null }>();
	return results;
}

/**
 * Confere o par NCM + CEST. Devolve a mensagem de erro, ou null se está certo
 * (ou se a tabela ainda não foi carregada, ou se não há CEST).
 */
export async function problemaCest(db: D1Database, ncm: string, cest: string | null | undefined): Promise<string | null> {
	if (!cest) return null;
	const meta = await metaCest(db);
	if (!meta) return null;
	const item = await db.prepare("SELECT ncms FROM cest WHERE lote = ?1 AND cest = ?2").bind(meta.lote, cest).first<{ ncms: string }>();
	if (!item) return `O CEST ${fmtCest(cest)} não existe na tabela do Convênio ICMS 142/2018. Deixe em branco se o produto não tem substituição tributária.`;
	const prefixos = item.ncms.split(" ");
	if (!prefixos.some((p) => ncm.startsWith(p))) {
		return `O CEST ${fmtCest(cest)} não corresponde ao NCM ${ncm} (ele vale para NCM começando com ${prefixos.slice(0, 6).join(", ")}${prefixos.length > 6 ? "…" : ""}). Escolha o CEST na lista do campo.`;
	}
	return null;
}
