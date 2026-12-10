/**
 * Códigos de barras para etiquetas, sem dependências: EAN-13, EAN-8 (e UPC-A como EAN-13) e Code 128 (subconjunto B).
 * `modulos` devolve a sequência de barras (true = barra) de largura 1 módulo cada; `svg` desenha.
 */

const L = ["0001101", "0011001", "0010011", "0111101", "0100011", "0110001", "0101111", "0111011", "0110111", "0001011"];
const R = L.map((p) => [...p].map((b) => (b === "0" ? "1" : "0")).join(""));
const G = R.map((p) => [...p].reverse().join(""));
const PARIDADE = ["LLLLLL", "LLGLGG", "LLGGLG", "LLGGGL", "LGLLGG", "LGGLLG", "LGGGLL", "LGLGLG", "LGLGGL", "LGGLGL"];

/** Dígito verificador GTIN (EAN-8, UPC-A, EAN-13, GTIN-14) do número sem o dígito. */
export function digitoGtin(semDv: string) {
	let s = 0;
	for (let i = 0; i < semDv.length; i++) s += Number(semDv[semDv.length - 1 - i]) * (i % 2 === 0 ? 3 : 1);
	return String((10 - (s % 10)) % 10);
}
export const gtinValido = (c: string) => /^(\d{8}|\d{12}|\d{13})$/.test(c) && digitoGtin(c.slice(0, -1)) === c.slice(-1);

export type Simbologia = "EAN13" | "EAN8" | "CODE128";

/** Escolhe a simbologia: GTIN válido vira EAN; outro texto (código interno) vira Code 128. */
export function simbologiaPara(codigo: string): Simbologia | null {
	if (!codigo) return null;
	if (gtinValido(codigo)) return codigo.length === 8 ? "EAN8" : "EAN13";
	return /^[\x20-\x7e]{1,40}$/.test(codigo) ? "CODE128" : null;
}

function ean13Bits(c13: string) {
	const par = PARIDADE[Number(c13[0])];
	let b = "101";
	for (let i = 1; i <= 6; i++) b += (par[i - 1] === "L" ? L : G)[Number(c13[i])];
	b += "01010";
	for (let i = 7; i <= 12; i++) b += R[Number(c13[i])];
	return b + "101";
}
function ean8Bits(c8: string) {
	let b = "101";
	for (let i = 0; i < 4; i++) b += L[Number(c8[i])];
	b += "01010";
	for (let i = 4; i < 8; i++) b += R[Number(c8[i])];
	return b + "101";
}

/** Larguras (barra, espaço, barra…) dos 107 símbolos do Code 128; 106 = parada (7 elementos). */
export const CODE128 = [
	"212222", "222122", "222221", "121223", "121322", "131222", "122213", "122312", "132212", "221213", "221312", "231212", "112232", "122132", "122231", "113222",
	"123122", "123221", "223211", "221132", "221231", "213212", "223112", "312131", "311222", "321122", "321221", "312212", "322112", "322211", "212123", "212321",
	"232121", "111323", "131123", "131321", "112313", "132113", "132311", "211313", "231113", "231311", "112133", "112331", "132131", "113123", "113321", "133121",
	"313121", "211331", "231131", "213113", "213311", "213131", "311123", "311321", "331121", "312113", "312311", "332111", "314111", "221411", "431111", "111224",
	"111422", "121124", "121421", "141122", "141221", "112214", "112412", "122114", "122411", "142112", "142211", "241211", "221114", "413111", "241112", "134111",
	"111242", "121142", "121241", "114212", "124112", "124211", "411212", "421112", "421211", "212141", "214121", "412121", "111143", "111341", "131141", "114113",
	"114311", "411113", "411311", "113141", "114131", "311141", "411131", "211412", "211214", "211232", "2331112",
];

function code128Bits(texto: string) {
	const valores = [104, ...[...texto].map((ch) => ch.charCodeAt(0) - 32)];
	const soma = valores.reduce((a, v, i) => a + v * (i === 0 ? 1 : i), 0);
	valores.push(soma % 103, 106);
	let b = "";
	for (const v of valores) [...CODE128[v]].forEach((w, i) => (b += (i % 2 === 0 ? "1" : "0").repeat(Number(w))));
	return b;
}

/** Barras do código (sem zona de silêncio). UPC-A (12 dígitos) sai como EAN-13 com 0 na frente. */
export function modulos(codigo: string, s: Simbologia): string {
	if (s === "EAN13") return ean13Bits(codigo.length === 12 ? `0${codigo}` : codigo);
	if (s === "EAN8") return ean8Bits(codigo);
	return code128Bits(codigo);
}

/** SVG do código (largura e altura em unidades de módulo; o CSS dá o tamanho real). Zona de silêncio de 10 módulos dos dois lados. */
export function svgCodigo(codigo: string, s: Simbologia, alturaModulos = 50): string {
	const bits = modulos(codigo, s);
	const q = 10;
	let rects = "";
	for (let i = 0; i < bits.length; ) {
		if (bits[i] === "1") {
			let j = i;
			while (bits[j] === "1") j++;
			rects += `<rect x="${i + q}" y="0" width="${j - i}" height="${alturaModulos}"/>`;
			i = j;
		} else i++;
	}
	return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${bits.length + 2 * q} ${alturaModulos}" preserveAspectRatio="none" shape-rendering="crispEdges">${rects}</svg>`;
}
