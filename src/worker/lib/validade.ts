/**
 * Controle de validade por remessa. Quanto resta de cada remessa sai do estoque atual: o que vende primeiro é
 * o que vence antes, então o estoque atual é formado pelas remessas que vencem por último.
 * Puro (sem banco), usado pelo servidor e pelos testes.
 */

export interface Remessa {
	id: string;
	product_id: string;
	validade: string;
	qtd_milesimos: number;
	criado_em: string;
}

/**
 * Quanto ainda resta de cada remessa. `estoque` null = produto sem controle de estoque (aí vale o que entrou).
 * Remessa com 0 restante já foi vendida.
 */
export function restantes<T extends Remessa>(estoque: number | null, remessas: T[]): (T & { restante: number })[] {
	if (estoque === null) return remessas.map((r) => ({ ...r, restante: r.qtd_milesimos }));
	let sobra = Math.max(0, estoque);
	const ordem = [...remessas].sort((a, b) => (a.validade === b.validade ? b.criado_em.localeCompare(a.criado_em) : b.validade.localeCompare(a.validade)));
	const porId = new Map<string, number>();
	for (const r of ordem) {
		const q = Math.min(r.qtd_milesimos, sobra);
		porId.set(r.id, q);
		sobra -= q;
	}
	return remessas.map((r) => ({ ...r, restante: porId.get(r.id) ?? 0 }));
}

/** Dias até vencer (0 = vence hoje, negativo = vencido). Datas AAAA-MM-DD. */
export function diasPara(validade: string, hoje: string) {
	return Math.round((Date.parse(`${validade}T00:00:00Z`) - Date.parse(`${hoje}T00:00:00Z`)) / 864e5);
}

/** Hoje em Brasília (AAAA-MM-DD). */
export const hojeBrasilia = (agora = new Date()) => new Date(agora.getTime() - 3 * 3600e3).toISOString().slice(0, 10);

/** Remessas ativas com o restante, agrupando por produto. */
export function comRestante<T extends Remessa>(remessas: T[], estoques: Map<string, number | null>) {
	const porProduto = new Map<string, T[]>();
	for (const r of remessas) porProduto.set(r.product_id, [...(porProduto.get(r.product_id) ?? []), r]);
	return [...porProduto].flatMap(([id, rs]) => restantes(estoques.get(id) ?? null, rs));
}

/** Validade lida do XML (grupo rastro, dVal) ou digitada: AAAA-MM-DD válida. */
export const dataValida = (s: string | null | undefined) => !!s && /^\d{4}-\d{2}-\d{2}$/.test(s) && !Number.isNaN(Date.parse(`${s}T00:00:00Z`)) && new Date(`${s}T00:00:00Z`).toISOString().startsWith(s);
