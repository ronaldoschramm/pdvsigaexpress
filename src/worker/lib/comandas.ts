/** Mesas e comandas: taxa de serviço, dividir a conta e repasse da taxa aos garçons. Puro (servidor, caixa e testes). */

/** Percentual permitido para a taxa de serviço, em centésimos de % (1% a 20%). */
export const SERVICO_MIN_BP = 100;
export const SERVICO_MAX_BP = 2000;

/** Taxa de serviço sobre o consumo (já com descontos e promoções). */
export const servicoDe = (baseCent: number, bp: number | null | undefined) => (bp && baseCent > 0 ? Math.round((baseCent * bp) / 10000) : 0);

/** Divide um valor em n partes que somam o total; os centavos que sobram vão para as primeiras. */
export function partes(totalCent: number, n: number): number[] {
	const k = Math.max(1, Math.floor(n));
	const base = Math.floor(totalCent / k);
	const sobra = totalCent - base * k;
	return Array.from({ length: k }, (_, i) => base + (i < sobra ? 1 : 0));
}

/**
 * Reparte a taxa de serviço entre quem lançou os itens, proporcional ao valor lançado por cada um.
 * Os centavos que sobram do arredondamento vão para quem lançou mais.
 */
export function repartir(servicoCent: number, porPessoa: Map<string, number>): Map<string, number> {
	const total = [...porPessoa.values()].reduce((a, v) => a + v, 0);
	const out = new Map<string, number>();
	if (!total || servicoCent <= 0) return out;
	let usado = 0;
	for (const [k, v] of porPessoa) {
		const x = Math.floor((servicoCent * v) / total);
		out.set(k, x);
		usado += x;
	}
	const ordem = [...porPessoa].sort((a, b) => b[1] - a[1]).map(([k]) => k);
	for (let i = 0; usado < servicoCent; i++, usado++) out.set(ordem[i % ordem.length], out.get(ordem[i % ordem.length])! + 1);
	return out;
}

/** Quanto ainda falta pagar de um item da comanda. */
export const emAberto = (i: { qtd_milesimos: number; pago_milesimos?: number | null }) => Math.max(0, i.qtd_milesimos - (i.pago_milesimos ?? 0));
