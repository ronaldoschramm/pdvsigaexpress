import { parseCent, parseQtd } from "./api";

/**
 * Leitura da planilha de produtos (CSV) no navegador.
 * Aceita o CSV do Excel em português (separador ";", texto em Windows-1252) e o CSV comum (",", UTF-8).
 */

export interface LinhaProduto {
	linha: number; // número da linha na planilha (1 = cabeçalho)
	codigo: string | null;
	ean: string | null;
	descricao: string;
	precoCent: number;
	unidade: string;
	ncm: string;
	cest: string | null;
	estoqueMilesimos: number | null;
	custoCent: number | null;
}
export interface ErroLinha {
	linha: number;
	erro: string;
}

type Campo = "codigo" | "ean" | "descricao" | "preco" | "unidade" | "ncm" | "cest" | "estoque" | "custo";

/** Nomes de coluna reconhecidos (sem acento, minúsculas, só letras e números). */
const SINONIMOS: Record<Campo, string[]> = {
	descricao: ["descricao", "produto", "nome", "descricaodoproduto", "nomedoproduto", "item"],
	preco: ["preco", "precovenda", "precodevenda", "valor", "valorvenda", "valordevenda", "venda", "pvenda"],
	ean: ["ean", "gtin", "codigodebarras", "codbarras", "codigobarras", "barras", "ean13"],
	codigo: ["codigo", "cod", "codigointerno", "codinterno", "referencia", "ref", "sku"],
	unidade: ["unidade", "un", "und", "unid", "medida"],
	ncm: ["ncm", "codigoncm"],
	cest: ["cest"],
	estoque: ["estoque", "quantidade", "qtd", "qtde", "saldo", "estoqueatual"],
	custo: ["custo", "precocusto", "precodecusto", "valorcusto", "custounitario"],
};

const UNIDADES: Record<string, string> = {
	UN: "UN", UND: "UN", UNID: "UN", UNIDADE: "UN", U: "UN",
	KG: "KG", KILO: "KG", QUILO: "KG", KGS: "KG",
	LT: "LT", L: "LT", LITRO: "LT", LTS: "LT",
	CX: "CX", CAIXA: "CX",
	PC: "PC", PCT: "PC", PECA: "PC", PACOTE: "PC",
	MT: "MT", M: "MT", METRO: "MT",
};

const normalizar = (s: string) =>
	s
		.normalize("NFD")
		.replace(/[̀-ͯ]/g, "")
		.toLowerCase()
		.replace(/[^a-z0-9]/g, "");

/** Marca de ordem de bytes (BOM) que o Excel põe no começo do CSV em UTF-8. */
const BOM = String.fromCharCode(0xfeff);
const BOM_INICIO = new RegExp(`^${BOM}`);

/** Texto do arquivo: tenta UTF-8; se não for, é o Windows-1252 do Excel. */
export function decodificar(buf: ArrayBuffer) {
	try {
		return new TextDecoder("utf-8", { fatal: true }).decode(buf).replace(BOM_INICIO, "");
	} catch {
		return new TextDecoder("windows-1252").decode(buf);
	}
}

/** CSV com aspas ("a;b" e "" dentro de aspas). Separador detectado pela 1ª linha. */
export function lerCsv(texto: string): string[][] {
	const primeira = texto.split(/\r?\n/, 1)[0] ?? "";
	const sep = [";", ",", "\t"].map((s) => [s, primeira.split(s).length] as const).sort((a, b) => b[1] - a[1])[0][0];
	const linhas: string[][] = [];
	let campo = "";
	let linha: string[] = [];
	let aspas = false;
	for (let i = 0; i < texto.length; i++) {
		const ch = texto[i];
		if (aspas) {
			if (ch === '"' && texto[i + 1] === '"') {
				campo += '"';
				i++;
			} else if (ch === '"') aspas = false;
			else campo += ch;
		} else if (ch === '"') aspas = true;
		else if (ch === sep) {
			linha.push(campo);
			campo = "";
		}
		else if (ch === "\n" || ch === "\r") {
			if (ch === "\r" && texto[i + 1] === "\n") i++;
			linha.push(campo);
			linhas.push(linha);
			linha = [];
			campo = "";
		} else campo += ch;
	}
	if (campo || linha.length) linhas.push([...linha, campo]);
	return linhas.filter((l) => l.some((c) => c.trim()));
}

const digitos = (s: string) => s.replace(/\D/g, "");

/** Converte as linhas da planilha em produtos, com a lista de erros por linha. */
export function interpretarPlanilha(linhas: string[][]): { produtos: LinhaProduto[]; erros: ErroLinha[]; faltando: string[] } {
	const [cab = [], ...corpo] = linhas;
	const col: Partial<Record<Campo, number>> = {};
	cab.forEach((nome, i) => {
		const n = normalizar(nome);
		for (const [campo, nomes] of Object.entries(SINONIMOS) as [Campo, string[]][]) {
			if (col[campo] === undefined && nomes.includes(n)) col[campo] = i;
		}
	});
	const faltando = (["descricao", "preco", "ncm"] as const).filter((c) => col[c] === undefined).map((c) => ({ descricao: "Descrição", preco: "Preço", ncm: "NCM" })[c]);
	if (faltando.length) return { produtos: [], erros: [], faltando };

	const produtos: LinhaProduto[] = [];
	const erros: ErroLinha[] = [];
	const vistos = new Map<string, number>();
	corpo.forEach((cells, idx) => {
		const linha = idx + 2;
		const v = (c: Campo) => (col[c] === undefined ? "" : (cells[col[c]!] ?? "").trim());
		const falha = (erro: string) => erros.push({ linha, erro });

		const descricao = v("descricao");
		if (descricao.length < 2) return falha("sem descrição");
		if (descricao.length > 120) return falha("descrição com mais de 120 letras");

		const precoCent = parseCent(v("preco"));
		if (!Number.isFinite(precoCent) || precoCent < 0) return falha(`preço inválido (${v("preco") || "vazio"})`);

		let ncm = digitos(v("ncm"));
		if (ncm.length === 7) ncm = `0${ncm}`; // o Excel corta o zero da frente
		if (ncm.length !== 8) return falha(`NCM deve ter 8 dígitos (${v("ncm") || "vazio"})`);

		const eanBruto = v("ean");
		if (/e\+/i.test(eanBruto)) return falha("código de barras virou número científico no Excel: formate a coluna como Texto e salve de novo");
		const ean = digitos(eanBruto) || null;
		if (ean && (ean.length < 8 || ean.length > 14)) return falha(`código de barras com ${ean.length} dígitos (precisa de 8 a 14)`);

		const codigo = v("codigo") || null;
		if (codigo && codigo.length > 30) return falha("código interno com mais de 30 caracteres");

		const unBruto = normalizar(v("unidade")).toUpperCase();
		const unidade = unBruto ? UNIDADES[unBruto] : "UN";
		if (!unidade) return falha(`unidade "${v("unidade")}" não reconhecida (use UN, KG, LT, CX, PC ou MT)`);

		const cest = digitos(v("cest")) || null;
		if (cest && cest.length !== 7) return falha("CEST deve ter 7 dígitos");

		const estoqueTxt = v("estoque");
		const estoqueMilesimos = estoqueTxt ? parseQtd(estoqueTxt) : null;
		if (estoqueMilesimos !== null && (!Number.isFinite(estoqueMilesimos) || estoqueMilesimos < 0)) return falha(`estoque inválido (${estoqueTxt})`);

		const custoTxt = v("custo");
		const custoCent = custoTxt ? parseCent(custoTxt) : null;
		if (custoCent !== null && (!Number.isFinite(custoCent) || custoCent < 0)) return falha(`custo inválido (${custoTxt})`);

		for (const chave of [ean && `ean:${ean}`, codigo && `cod:${codigo}`]) {
			if (!chave) continue;
			const outra = vistos.get(chave);
			if (outra) return falha(`${chave.startsWith("ean") ? "código de barras" : "código interno"} repetido (já está na linha ${outra})`);
		}
		if (ean) vistos.set(`ean:${ean}`, linha);
		if (codigo) vistos.set(`cod:${codigo}`, linha);

		produtos.push({ linha, codigo, ean, descricao, precoCent, unidade, ncm, cest, estoqueMilesimos, custoCent });
	});
	return { produtos, erros, faltando };
}

/** Modelo para o lojista preencher no Excel (separador ";" e BOM para o Excel abrir com acentos). */
export const MODELO_CSV =
	BOM + "Código;Código de barras;Descrição;Preço;Unidade;NCM;CEST;Estoque;Custo\r\n" +
	"001;7891000100103;Arroz Tipo 1 5kg;27,90;UN;10063021;;20;21,50\r\n" +
	"002;;Pão francês;15,99;KG;19059090;;;\r\n";
