/**
 * Regras dos relatórios gerenciais que não são só SQL (testadas em tests/gerenciais.test.mts).
 */

export interface MovFiado {
	valor_cent: number; // positivo = aumenta a dívida (compra, ajuste), negativo = diminui (pagamento, estorno)
	tipo: string;
	criado_em: string;
}

/**
 * Dívida em aberto de um cliente, pela ordem das compras (o pagamento quita primeiro a compra mais antiga).
 * desde: data do lançamento mais antigo ainda não quitado; null se não deve nada.
 */
export function dividaAberta(movs: MovFiado[]) {
	const ordem = [...movs].sort((a, b) => a.criado_em.localeCompare(b.criado_em));
	const creditos = ordem.reduce((s, m) => s + (m.valor_cent < 0 ? -m.valor_cent : 0), 0);
	let acumulado = 0;
	let desde: string | null = null;
	for (const m of ordem) {
		if (m.valor_cent <= 0) continue;
		acumulado += m.valor_cent;
		if (acumulado > creditos) {
			desde = m.criado_em;
			break;
		}
	}
	const ultimo = (f: (m: MovFiado) => boolean) => ordem.filter(f).at(-1)?.criado_em ?? null;
	return {
		desde,
		ultimaCompra: ultimo((m) => m.tipo === "COMPRA"),
		ultimoPagamento: ultimo((m) => m.tipo === "PAGAMENTO"),
	};
}

/** Dias inteiros entre a data e agora (0 se for hoje ou futura). */
export const diasDesde = (iso: string | null, agora = new Date()) => (iso ? Math.max(Math.floor((agora.getTime() - Date.parse(iso)) / 864e5), 0) : null);

/** Margem sobre a venda em pontos-base (1 ponto-base = 0,01%). null sem receita. */
export const margemBp = (receitaCent: number, custoCent: number) => (receitaCent > 0 ? Math.round(((receitaCent - custoCent) / receitaCent) * 10000) : null);

/** Unidades vendidas inteiras (a sugestão arredonda para cima). */
export const UNIDADES_INTEIRAS = new Set(["UN", "CX", "PC"]);
