import { brl, type Product } from "./api";
import { modulos, simbologiaPara, svgCodigo } from "./codigobarras";
import { momentoBrasilia, type Promocao } from "./promocoes";

/**
 * Etiquetas de gôndola e de código de barras: formatos de papel e o HTML de impressão (medidas em mm).
 * Puro (sem React), para a tela Etiquetas e para os testes.
 */

export type Modelo = "gondola" | "codigo";
export interface Formato {
	id: string; nome: string; grupo: "Papel A4 comum (recortar)" | "Folha adesiva A4" | "Impressora de etiquetas (rolo)";
	w: number; h: number; cols?: number; linhas?: number; topo?: number; esq?: number; passoH?: number; passoV?: number;
}
export const FORMATOS: Formato[] = [
	{ id: "a4-8", nome: "8 por folha (99 × 67 mm)", grupo: "Papel A4 comum (recortar)", w: 99, h: 67, cols: 2, linhas: 4, topo: 14.5, esq: 6, passoH: 99, passoV: 67 },
	{ id: "a4-21", nome: "21 por folha (63,5 × 38,1 mm)", grupo: "Papel A4 comum (recortar)", w: 63.5, h: 38.1, cols: 3, linhas: 7, topo: 15.15, esq: 9.75, passoH: 63.5, passoV: 38.1 },
	{ id: "a4256", nome: "Pimaco A4256 / A4356: 21 por folha (63,5 × 38,1 mm)", grupo: "Folha adesiva A4", w: 63.5, h: 38.1, cols: 3, linhas: 7, topo: 15.15, esq: 7.21, passoH: 66.04, passoV: 38.1 },
	{ id: "a4262", nome: "Pimaco A4262 / A4362: 16 por folha (99,1 × 33,9 mm)", grupo: "Folha adesiva A4", w: 99.1, h: 33.9, cols: 2, linhas: 8, topo: 12.9, esq: 4.65, passoH: 101.6, passoV: 33.9 },
	{ id: "a4251", nome: "Pimaco A4251 / A4351: 65 por folha (38,1 × 21,2 mm)", grupo: "Folha adesiva A4", w: 38.1, h: 21.2, cols: 5, linhas: 13, topo: 10.7, esq: 4.75, passoH: 40.6, passoV: 21.2 },
	{ id: "r40x25", nome: "40 × 25 mm", grupo: "Impressora de etiquetas (rolo)", w: 40, h: 25 },
	{ id: "r50x30", nome: "50 × 30 mm", grupo: "Impressora de etiquetas (rolo)", w: 50, h: 30 },
	{ id: "r60x40", nome: "60 × 40 mm", grupo: "Impressora de etiquetas (rolo)", w: 60, h: 40 },
	{ id: "r100x50", nome: "100 × 50 mm", grupo: "Impressora de etiquetas (rolo)", w: 100, h: 50 },
];

export interface Config { modelo: Modelo; formato: string; preco: boolean; codigo: boolean; promo: boolean; ajusteX: number; ajusteY: number }
export const PADRAO: Config = { modelo: "gondola", formato: "a4-8", preco: true, codigo: true, promo: true, ajusteX: 0, ajusteY: 0 };
export const CHAVE = "etiquetas:config";

export interface Linha { p: Product; qtd: number }

const esc = (s: unknown) => String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);
const reais = (c: number) => (c / 100).toFixed(2).replace(".", ",");
const dataBr = (d: string) => d.split("-").reverse().slice(0, 2).join("/");
const porUnidade = (un: string) => (["UN", "PC", "CX"].includes(un) ? "" : `/${un.toLowerCase()}`);
const DIAS = ["dom", "seg", "ter", "qua", "qui", "sex", "sáb"];

/** Promoção de produto a mostrar na gôndola: ligada e não encerrada (a de preço, se houver, vem primeiro). */
export function promoDoProduto(p: Product, promos: Promocao[]) {
	const hoje = momentoBrasilia(new Date()).dia;
	const doProduto = promos.filter((x) => x.ativo && x.tipo !== "PAGAMENTO" && x.produtos.includes(p.id) && (!x.fim || x.fim >= hoje));
	return doProduto.find((x) => x.tipo === "PRECO" && (x.precoCent ?? 0) < p.preco_cent) ?? doProduto.find((x) => x.tipo !== "PRECO") ?? null;
}
function quando(x: Promocao) {
	const partes: string[] = [];
	if (x.dias?.length) partes.push(x.dias.map((d) => DIAS[d]).join(", "));
	if (x.horaIni && x.horaFim) partes.push(`${x.horaIni}–${x.horaFim}`);
	if (x.inicio && x.inicio > momentoBrasilia(new Date()).dia) partes.push(`a partir de ${dataBr(x.inicio)}`);
	if (x.fim) partes.push(`até ${dataBr(x.fim)}`);
	return partes.join(" · ");
}

/** HTML de uma etiqueta (medidas em mm; fontes proporcionais à altura). */
function etiquetaHtml(p: Product, cfg: Config, f: Formato, promos: Promocao[]) {
	const { w, h } = f;
	const codigo = p.ean || p.codigo || "";
	const simb = simbologiaPara(codigo);
	// Largura do módulo até 0,5 mm (código curto não fica com barras gigantes); a zona de silêncio (10 módulos de cada lado) vai junto
	const larguraBarras = simb ? Math.min(w * 0.92, (modulos(codigo, simb).length + 20) * 0.5) : 0;
	const barras = (alt: number, frac = 1) => (simb ? `<div class="bc" style="height:${alt}mm;width:${larguraBarras * frac}mm">${svgCodigo(codigo, simb)}</div>` : "");
	if (cfg.modelo === "codigo") {
		const fs = Math.min(h * 0.11, w * 0.07);
		const altBarras = h * (cfg.preco ? 0.42 : 0.52);
		return `<div class="et" style="width:${w}mm;height:${h}mm;padding:${h * 0.05}mm ${w * 0.04}mm">
<div class="desc" style="font-size:${fs}mm;-webkit-line-clamp:${h >= 30 ? 2 : 1}">${esc(p.descricao)}</div>
${simb ? barras(altBarras) + `<div class="dig" style="font-size:${fs * 0.85}mm">${esc(codigo)}</div>` : `<div class="sem" style="font-size:${fs}mm">sem código de barras</div>`}
${cfg.preco ? `<div class="pc" style="font-size:${fs * 1.5}mm">${brl(p.preco_cent)}${porUnidade(p.unidade)}</div>` : ""}
</div>`;
	}
	// Gôndola
	const promo = cfg.promo ? promoDoProduto(p, promos) : null;
	const preco = promo?.tipo === "PRECO" ? promo.precoCent! : p.preco_cent;
	const [int, cent] = reais(preco).split(",");
	const fsDesc = Math.min(h * 0.1, w * 0.065);
	const fsPreco = Math.min(h * (promo ? 0.34 : 0.4), (w * 0.85) / Math.max(int.length * 0.62 + 1.6, 2.4));
	const extra =
		promo?.tipo === "LEVE_PAGUE" ? `LEVE ${promo.leve} PAGUE ${promo.pague}`
		: promo?.tipo === "QUANTIDADE" ? (promo.faixas ?? []).slice().sort((a, b) => a.qtd - b.qtd).map((x) => `${x.qtd}+ un.: ${brl(x.precoCent)} cada`).join(" · ")
		: "";
	const temRodape = cfg.codigo && h >= 30;
	return `<div class="et g${promo ? " promo" : ""}" style="width:${w}mm;height:${h}mm;padding:${h * 0.05}mm ${w * 0.04}mm">
${promo ? `<div class="faixa" style="font-size:${fsDesc * 0.8}mm">OFERTA${quando(promo) ? ` · ${esc(quando(promo))}` : ""}</div>` : ""}
<div class="desc" style="font-size:${fsDesc}mm;-webkit-line-clamp:2">${esc(p.descricao)}</div>
${promo?.tipo === "PRECO" ? `<div class="de" style="font-size:${fsDesc * 0.95}mm">de <s>${brl(p.preco_cent)}</s> por</div>` : ""}
<div class="preco" style="font-size:${fsPreco}mm"><span class="rs" style="font-size:${fsPreco * 0.35}mm">R$</span>${int}<span class="ct" style="font-size:${fsPreco * 0.45}mm">,${cent}${porUnidade(p.unidade)}</span></div>
${extra ? `<div class="extra" style="font-size:${fsDesc * 0.95}mm">${esc(extra)}</div>` : ""}
${temRodape ? `<div class="rod" style="font-size:${fsDesc * 0.6}mm">${simb && h >= 45 ? barras(h * 0.13, 0.7) : ""}<span>${esc(codigo)}</span></div>` : ""}
</div>`;
}

const CSS = `*{box-sizing:border-box;margin:0;padding:0}body{font-family:Arial,Helvetica,sans-serif;color:#000;background:#fff}
.et{position:absolute;overflow:hidden;display:flex;flex-direction:column;align-items:center;justify-content:center;text-align:center;gap:0.4mm}
.desc{font-weight:700;line-height:1.1;display:-webkit-box;-webkit-box-orient:vertical;overflow:hidden;width:100%;word-break:break-word}
.bc{flex:none;max-width:100%}.bc svg{width:100%;height:100%;display:block}.dig{font-family:'Courier New',monospace;letter-spacing:0.3mm;line-height:1}
.pc{font-weight:800;line-height:1}.sem{color:#888}
.g{justify-content:space-between}.g .preco{font-weight:800;line-height:0.95;white-space:nowrap;letter-spacing:-0.02em}
.g .rs{vertical-align:top;margin-right:0.6mm;font-weight:700}.g .ct{vertical-align:top;font-weight:800}
.g .de{line-height:1}.faixa{background:#000;color:#fff;font-weight:800;width:100%;padding:0.4mm 0;letter-spacing:0.2mm;line-height:1.1}
.extra{font-weight:800;line-height:1.05}.rod{width:100%;display:flex;flex-direction:column;align-items:center;line-height:1;color:#333}`;

/** Documento HTML com todas as etiquetas (páginas A4 ou uma etiqueta por página no rolo). */
export function documentoEtiquetas(linhas: Linha[], cfg: Config, promos: Promocao[], inicio = 1, recorte = true) {
	const f = FORMATOS.find((x) => x.id === cfg.formato) ?? FORMATOS[0];
	const lista = linhas.flatMap((l) => Array.from({ length: Math.max(0, l.qtd) }, () => l.p));
	let corpo = "";
	let pagina = "";
	if (f.cols) {
		const porFolha = f.cols * f.linhas!;
		let pos = Math.min(Math.max(inicio, 1), porFolha) - 1;
		const paginas: string[] = [];
		for (const p of lista) {
			const c = pos % f.cols, r = Math.floor(pos / f.cols);
			pagina += `<div style="position:absolute;left:${f.esq! + cfg.ajusteX + c * f.passoH!}mm;top:${f.topo! + cfg.ajusteY + r * f.passoV!}mm">${etiquetaHtml(p, cfg, f, promos).replace('class="et', `class="et${recorte && f.grupo.startsWith("Papel") ? " cut" : ""}`)}</div>`;
			pos++;
			if (pos === porFolha) {
				paginas.push(pagina);
				pagina = "";
				pos = 0;
			}
		}
		if (pagina) paginas.push(pagina);
		corpo = paginas.map((x) => `<div class="pg">${x}</div>`).join("");
		pagina = `@page{size:A4;margin:0}.pg{position:relative;width:210mm;height:297mm;page-break-after:always;overflow:hidden}.cut{outline:0.2mm dashed #999}`;
	} else {
		corpo = lista.map((p) => `<div class="pg"><div style="position:absolute;left:${cfg.ajusteX}mm;top:${cfg.ajusteY}mm">${etiquetaHtml(p, cfg, f, promos)}</div></div>`).join("");
		pagina = `@page{size:${f.w}mm ${f.h}mm;margin:0}.pg{position:relative;width:${f.w}mm;height:${f.h}mm;page-break-after:always;overflow:hidden}`;
	}
	return { html: `<!doctype html><html><head><meta charset="utf-8"><title>Etiquetas</title><style>${CSS}${pagina}</style></head><body>${corpo}</body></html>`, total: lista.length };
}

