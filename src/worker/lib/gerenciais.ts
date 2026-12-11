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
	const desde = parcelasEmAberto(ordem)[0]?.criado_em ?? null;
	const ultimo = (f: (m: MovFiado) => boolean) => ordem.filter(f).at(-1)?.criado_em ?? null;
	return {
		desde,
		ultimaCompra: ultimo((m) => m.tipo === "COMPRA"),
		ultimoPagamento: ultimo((m) => m.tipo === "PAGAMENTO"),
	};
}

/**
 * O que ainda está em aberto de cada lançamento que aumentou a dívida, pagando sempre o mais antigo primeiro.
 * Ex.: compras de 50 e 20 e pagamento de 40 → em aberto 10 da primeira e 20 da segunda.
 */
export function parcelasEmAberto(movs: MovFiado[]) {
	const ordem = [...movs].sort((a, b) => a.criado_em.localeCompare(b.criado_em));
	let creditos = ordem.reduce((s, m) => s + (m.valor_cent < 0 ? -m.valor_cent : 0), 0);
	const abertas: { criado_em: string; valor_cent: number }[] = [];
	for (const m of ordem) {
		if (m.valor_cent <= 0) continue;
		const quitado = Math.min(creditos, m.valor_cent);
		creditos -= quitado;
		if (m.valor_cent > quitado) abertas.push({ criado_em: m.criado_em, valor_cent: m.valor_cent - quitado });
	}
	return abertas;
}

export interface FaixasIdade { ate30: number; de31a60: number; de61a90: number; mais90: number }
export const FAIXAS_VAZIAS: FaixasIdade = { ate30: 0, de31a60: 0, de61a90: 0, mais90: 0 };

/**
 * Dívida de um cliente por idade (dias desde cada compra em aberto). saldoCent é o saldo do cadastro:
 * se o extrato não fechar com ele (lançamento antigo sem extrato), a diferença entra na faixa mais recente.
 */
export function idadeDaDivida(movs: MovFiado[], saldoCent: number, agora = new Date()): FaixasIdade {
	const f = { ...FAIXAS_VAZIAS };
	let soma = 0;
	for (const p of parcelasEmAberto(movs)) {
		const d = diasDesde(p.criado_em, agora) ?? 0;
		const k: keyof FaixasIdade = d <= 30 ? "ate30" : d <= 60 ? "de31a60" : d <= 90 ? "de61a90" : "mais90";
		f[k] += p.valor_cent;
		soma += p.valor_cent;
	}
	const dif = saldoCent - soma;
	if (dif > 0) f.ate30 += dif;
	else if (dif < 0) {
		// extrato com mais dívida que o saldo: tira das faixas mais recentes primeiro
		let resta = -dif;
		for (const k of ["ate30", "de31a60", "de61a90", "mais90"] as const) {
			const t = Math.min(resta, f[k]);
			f[k] -= t;
			resta -= t;
		}
	}
	return f;
}

/** Curva ABC: A = itens que somam os primeiros 80% do faturamento, B = até 95%, C = o resto. */
export const ABC_A_BP = 8000;
export const ABC_B_BP = 9500;
export function classificarAbc<T extends { receita: number }>(linhas: T[]) {
	const ordenadas = [...linhas].sort((a, b) => b.receita - a.receita);
	const total = ordenadas.reduce((s, l) => s + Math.max(l.receita, 0), 0);
	let antes = 0;
	return ordenadas.map((l) => {
		const r = Math.max(l.receita, 0);
		// a classe vem do acumulado ANTES do item: quem cruza os 80% ainda é A
		const classe: "A" | "B" | "C" = total === 0 ? "C" : (antes / total) * 10000 < ABC_A_BP ? "A" : (antes / total) * 10000 < ABC_B_BP ? "B" : "C";
		antes += r;
		return { ...l, participacaoBp: total ? Math.round((r / total) * 10000) : 0, acumuladoBp: total ? Math.round((antes / total) * 10000) : 0, classe };
	});
}

/** Dias inteiros entre a data e agora (0 se for hoje ou futura). */
export const diasDesde = (iso: string | null, agora = new Date()) => (iso ? Math.max(Math.floor((agora.getTime() - Date.parse(iso)) / 864e5), 0) : null);

/** Margem sobre a venda em pontos-base (1 ponto-base = 0,01%). null sem receita. */
export const margemBp = (receitaCent: number, custoCent: number) => (receitaCent > 0 ? Math.round(((receitaCent - custoCent) / receitaCent) * 10000) : null);

/** Unidades vendidas inteiras (a sugestão arredonda para cima). */
export const UNIDADES_INTEIRAS = new Set(["UN", "CX", "PC"]);
