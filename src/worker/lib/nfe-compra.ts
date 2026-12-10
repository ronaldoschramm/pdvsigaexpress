/**
 * Leitura do XML da NF-e de compra (modelo 55, o arquivo que o fornecedor envia).
 * Sem DOMParser no Worker: o XML da NF-e é regular, então a leitura é por tags.
 */

export interface ItemCompra {
	n: number;
	codigo: string;
	ean: string | null;
	descricao: string;
	ncm: string;
	cest: string | null;
	unidade: string;
	/** Quantidade na unidade do fornecedor (uCom), em milésimos. */
	qtdMilesimos: number;
	/** Valor unitário na unidade do fornecedor, em centavos. */
	custoUnitCent: number;
	totalCent: number;
	/** Validade do produto (grupo rastro, dVal; a mais próxima se houver vários lotes) e o lote. */
	validade: string | null;
	lote: string | null;
}

export interface NfeCompra {
	chave: string;
	modelo: string;
	numero: string;
	serie: string;
	emissao: string | null;
	fornecedor: { cnpj: string; nome: string };
	destinatarioDoc: string | null;
	totalCent: number;
	itens: ItemCompra[];
	/** Duplicatas (grupo cobr/dup): parcelas a pagar ao fornecedor. Vazio = à vista ou não informado. */
	duplicatas: { numero: string; vencimento: string; valorCent: number }[];
}

/** Primeiro conteúdo da tag (sem atributos), a partir de `de`. */
function tag(xml: string, nome: string, de = 0): string | null {
	const re = new RegExp(`<(?:\\w+:)?${nome}(?:\\s[^>]*)?>([^<]*)</(?:\\w+:)?${nome}>`, "g");
	re.lastIndex = de;
	const m = re.exec(xml);
	return m ? decodificar(m[1].trim()) : null;
}

/** Trecho entre <nome ...> e </nome>. */
function bloco(xml: string, nome: string): string | null {
	const ini = xml.search(new RegExp(`<(?:\\w+:)?${nome}[\\s>]`));
	if (ini < 0) return null;
	const fimRe = new RegExp(`</(?:\\w+:)?${nome}>`, "g");
	fimRe.lastIndex = ini;
	const fim = fimRe.exec(xml);
	return fim ? xml.slice(ini, fim.index) : null;
}

const decodificar = (s: string) =>
	s.replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, "&");

const num = (s: string | null) => (s ? Number(s) : NaN);
const centavos = (s: string | null) => Math.round(num(s) * 100);

export class NfeInvalida extends Error {}

export function lerNfeCompra(xml: string): NfeCompra {
	const inf = bloco(xml, "infNFe");
	if (!inf) throw new NfeInvalida("Este arquivo não é o XML de uma NF-e (falta o grupo infNFe).");
	const id = /Id="NFe(\d{44})"/.exec(inf)?.[1];
	if (!id) throw new NfeInvalida("Não encontrei a chave de acesso da NF-e no arquivo.");

	const ide = bloco(inf, "ide") ?? "";
	const emit = bloco(inf, "emit") ?? "";
	const dest = bloco(inf, "dest") ?? "";
	const total = bloco(inf, "ICMSTot") ?? "";

	const itens: ItemCompra[] = [];
	const detRe = /<(?:\w+:)?det\s+nItem="(\d+)"[^>]*>([\s\S]*?)<\/(?:\w+:)?det>/g;
	for (let m = detRe.exec(inf); m; m = detRe.exec(inf)) {
		const prod = bloco(m[2], "prod") ?? "";
		const ean = tag(prod, "cEAN") ?? tag(prod, "cEANTrib");
		const qtd = num(tag(prod, "qCom"));
		// rastro (alimentos, bebidas, remédios): pode haver um por lote
		const rastros = [...prod.matchAll(/<(?:\w+:)?rastro>([\s\S]*?)<\/(?:\w+:)?rastro>/g)].map((r) => ({ val: tag(r[1], "dVal") ?? "", lote: tag(r[1], "nLote") }));
		const vals = rastros.map((r) => r.val.slice(0, 10)).filter((v) => /^\d{4}-\d{2}-\d{2}$/.test(v)).sort();
		itens.push({
			n: Number(m[1]),
			codigo: tag(prod, "cProd") ?? "",
			ean: ean && /^\d{8,14}$/.test(ean) ? ean : null, // "SEM GTIN" e vazios ficam de fora
			descricao: tag(prod, "xProd") ?? "",
			ncm: tag(prod, "NCM") ?? "",
			cest: tag(prod, "CEST"),
			unidade: (tag(prod, "uCom") ?? "UN").toUpperCase(),
			qtdMilesimos: Number.isFinite(qtd) ? Math.round(qtd * 1000) : 0,
			custoUnitCent: centavos(tag(prod, "vUnCom")) || 0,
			totalCent: centavos(tag(prod, "vProd")) || 0,
			validade: vals[0] ?? null,
			lote: rastros.map((r) => r.lote).filter(Boolean).join(", ").slice(0, 60) || null,
		});
	}
	if (!itens.length) throw new NfeInvalida("A NF-e não tem itens.");

	const duplicatas: NfeCompra["duplicatas"] = [];
	const cobr = bloco(inf, "cobr") ?? "";
	const dupRe = /<(?:\w+:)?dup>([\s\S]*?)<\/(?:\w+:)?dup>/g;
	for (let m = dupRe.exec(cobr); m; m = dupRe.exec(cobr)) {
		const venc = tag(m[1], "dVenc") ?? "";
		const valorCent = centavos(tag(m[1], "vDup"));
		if (/^\d{4}-\d{2}-\d{2}$/.test(venc) && valorCent > 0) duplicatas.push({ numero: tag(m[1], "nDup") ?? String(duplicatas.length + 1), vencimento: venc, valorCent });
	}

	return {
		chave: id,
		modelo: tag(ide, "mod") ?? "",
		numero: tag(ide, "nNF") ?? "",
		serie: tag(ide, "serie") ?? "",
		emissao: tag(ide, "dhEmi") ?? tag(ide, "dEmi"),
		fornecedor: { cnpj: tag(emit, "CNPJ") ?? tag(emit, "CPF") ?? "", nome: tag(emit, "xFant") ?? tag(emit, "xNome") ?? "" },
		destinatarioDoc: tag(dest, "CNPJ") ?? tag(dest, "CPF"),
		totalCent: centavos(tag(total, "vNF")) || itens.reduce((a, i) => a + i.totalCent, 0),
		itens,
		duplicatas,
	};
}

/** Unidade do fornecedor → unidade do cadastro do PDV. */
export function unidadePdv(u: string): "UN" | "KG" | "CX" | "LT" | "MT" | "PC" {
	const x = u.toUpperCase().replace(/[^A-Z]/g, "");
	if (["KG", "KGS", "QUILO"].includes(x)) return "KG";
	if (["CX", "CXA", "CAIXA"].includes(x)) return "CX";
	if (["LT", "L", "LITRO", "LTS"].includes(x)) return "LT";
	if (["MT", "M", "METRO"].includes(x)) return "MT";
	if (["PC", "PCT", "PCTE", "PACOTE", "PECA"].includes(x)) return "PC";
	return "UN";
}
