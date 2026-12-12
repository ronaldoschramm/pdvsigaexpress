/** Estoque › Ver Kardex completo: guarda o produto e leva para Relatórios › Gerenciais › Kardex. */
export const CHAVE_KARDEX = "pdv-kardex-produto";

export function abrirKardex(p: { id: string; descricao: string; unidade: string }) {
	sessionStorage.setItem(CHAVE_KARDEX, JSON.stringify(p));
	window.dispatchEvent(new CustomEvent("abrir-kardex"));
}

export const kardexPendente = () => sessionStorage.getItem(CHAVE_KARDEX) !== null;
