/**
 * Impressão do cupom (área #cupom) no papel escolhido para ESTE computador.
 *
 * O tamanho da página vai em @page com largura E altura em mm: o Chrome ignora
 * `size: 80mm auto` (valor inválido) e cai no A4. Por isso a altura do cupom é medida
 * antes de imprimir e a página fica exatamente do tamanho dele.
 */

export type Papel = "80" | "58" | "A4";

export const PAPEIS: Record<Papel, { nome: string; detalhe: string; pagina: number; largura: number; margem: number; fonte: number }> = {
	"80": { nome: "Bobina térmica 80 mm", detalhe: "A mais comum em mercados e padarias (Elgin i9, Epson TM-T20, Bematech MP-4200, Daruma…)", pagina: 80, largura: 72, margem: 2, fonte: 11 },
	"58": { nome: "Bobina térmica 58 mm", detalhe: "Impressoras pequenas e portáteis", pagina: 58, largura: 48, margem: 1, fonte: 9 },
	A4: { nome: "Folha A4", detalhe: "Impressora comum (jato de tinta ou laser): o cupom sai centralizado no alto da folha", pagina: 210, largura: 90, margem: 0, fonte: 12 },
};

const CHAVE = "pdv:papel";

/** Papel deste computador (cada caixa pode ter uma impressora diferente). Padrão: 80 mm. */
export function papelAtual(): Papel {
	const p = localStorage.getItem(CHAVE);
	return p === "58" || p === "A4" || p === "80" ? p : "80";
}

export function definirPapel(p: Papel) {
	localStorage.setItem(CHAVE, p);
}

const pxParaMm = (px: number) => (px * 25.4) / 96;

/** CSS de impressão para o papel (altura em mm só nas bobinas). Exportado para teste. */
export function cssImpressao(papel: Papel, alturaMm: number) {
	const p = PAPEIS[papel];
	const comum = `#cupom{width:${p.largura}mm!important;padding:${p.margem}mm!important;font-size:${p.fonte}px!important}#cupom img{max-width:${Math.round(p.largura * 0.66)}mm!important}`;
	if (papel === "A4") {
		return `@media print{@page{size:A4 portrait;margin:12mm}${comum}#cupom{left:0!important;right:0!important;margin:0 auto!important}}`;
	}
	return `@media print{@page{size:${p.pagina}mm ${alturaMm}mm;margin:0}${comum}#cupom{left:${(p.pagina - p.largura) / 2}mm!important}}`;
}

/** Espera o #cupom aparecer na tela (React) e as imagens (logotipo) carregarem, mede e imprime. */
export async function imprimirCupom() {
	await new Promise((ok) => requestAnimationFrame(() => requestAnimationFrame(ok)));
	const el = document.getElementById("cupom");
	if (!el) return;
	await Promise.all([...el.querySelectorAll("img")].map((i) => i.decode().catch(() => undefined)));

	const papel = papelAtual();
	const p = PAPEIS[papel];
	// mede fora da tela, com a largura e a fonte da impressão
	const antes = el.getAttribute("style");
	el.style.cssText = `display:block;position:absolute;left:-10000px;top:0;width:${p.largura}mm;padding:${p.margem}mm;font:${p.fonte}px/1.3 "Courier New",monospace`;
	const alturaMm = Math.ceil(pxParaMm(el.getBoundingClientRect().height)) + 8; // + folga para o corte
	if (antes === null) el.removeAttribute("style");
	else el.setAttribute("style", antes);

	let estilo = document.getElementById("estilo-impressao") as HTMLStyleElement | null;
	if (!estilo) {
		estilo = document.createElement("style");
		estilo.id = "estilo-impressao";
		document.head.appendChild(estilo);
	}
	estilo.textContent = cssImpressao(papel, alturaMm);
	window.print();
}
