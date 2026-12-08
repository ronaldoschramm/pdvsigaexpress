/** Regras da conciliação bancária (funções puras, sem imports: testadas direto no Node). */

const diasEntre = (a: string, b: string) => Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 86400e3);

export interface LinhaBanco { id: string; data: string; valorCent: number }
export interface Lancamento { id: string; data: string; tipo: string; valorCent: number }
export interface TituloAberto { id: string; tipo: string; valorCent: number; vencimento: string }

/** Lançamento do sistema que pode ser esta linha do banco: mesmo sentido, mesmo valor, poucos dias de diferença. */
export const combina = (l: LinhaBanco, m: Lancamento, folgaDias = 3) =>
	m.tipo === (l.valorCent > 0 ? "ENTRADA" : "SAIDA") && m.valorCent === Math.abs(l.valorCent) && Math.abs(diasEntre(m.data, l.data)) <= folgaDias;

/**
 * Pares que dá para conciliar sozinho: a linha só combina com um lançamento e esse lançamento
 * só combina com essa linha (dois Pix de R$ 50 no mesmo dia ficam para o lojista escolher).
 */
export function paresAutomaticos(linhas: LinhaBanco[], lancamentos: Lancamento[], folgaDias = 3) {
	const porLinha = new Map(linhas.map((l) => [l.id, lancamentos.filter((m) => combina(l, m, folgaDias))]));
	const porLanc = new Map<string, number>();
	for (const cands of porLinha.values()) for (const m of cands) porLanc.set(m.id, (porLanc.get(m.id) ?? 0) + 1);
	const pares: { linhaId: string; lancamentoId: string }[] = [];
	for (const [linhaId, cands] of porLinha) if (cands.length === 1 && porLanc.get(cands[0].id) === 1) pares.push({ linhaId, lancamentoId: cands[0].id });
	return pares;
}

/** Sugestões para uma linha pendente: lançamentos parecidos e contas em aberto do mesmo valor, as mais próximas primeiro. */
export function sugestoes(l: LinhaBanco, lancamentos: Lancamento[], titulos: TituloAberto[]) {
	const perto = <T>(arr: T[], data: (x: T) => string) => arr.sort((a, b) => Math.abs(diasEntre(data(a), l.data)) - Math.abs(diasEntre(data(b), l.data))).slice(0, 3);
	return {
		lancamentos: perto(lancamentos.filter((m) => combina(l, m, 7)), (m) => m.data),
		titulos: perto(
			titulos.filter((t) => t.tipo === (l.valorCent > 0 ? "RECEBER" : "PAGAR") && t.valorCent === Math.abs(l.valorCent) && Math.abs(diasEntre(t.vencimento, l.data)) <= 45),
			(t) => t.vencimento,
		),
	};
}
