/**
 * Promoções do caixa (todos os planos). Regras puras, usadas no aparelho (PDV, funciona sem internet)
 * e no servidor (orçamentos e conferência da venda). Sem dependências de Worker ou de navegador.
 *
 * Tipos:
 * - PRECO: preço promocional ("de / por") por produto.
 * - LEVE_PAGUE: leve X, pague Y do mesmo produto (a cada X unidades, X - Y saem de graça).
 * - QUANTIDADE: preço por quantidade (atacado), em faixas: a partir de N unidades, R$ P cada.
 * - PAGAMENTO: % de desconto na venda toda quando ela é paga inteira nas formas escolhidas.
 *
 * Regras: promoções de produto não se somam (vale a que dá o menor preço ao cliente); o desconto por
 * forma de pagamento entra por cima. Datas, dias da semana e horários no horário de Brasília.
 */

export type TipoPromocao = "PRECO" | "LEVE_PAGUE" | "QUANTIDADE" | "PAGAMENTO";
export const TIPOS_PROMOCAO: TipoPromocao[] = ["PRECO", "LEVE_PAGUE", "QUANTIDADE", "PAGAMENTO"];

export interface Promocao {
	id: string;
	nome: string;
	tipo: TipoPromocao;
	ativo: boolean;
	/** AAAA-MM-DD, inclusive. null = sem limite. */
	inicio: string | null;
	fim: string | null;
	/** Dias da semana (0 = domingo ... 6 = sábado). null/vazio = todos. */
	dias: number[] | null;
	/** "HH:MM". Os dois preenchidos = só nesse horário (fim exclusivo; pode passar da meia-noite). */
	horaIni: string | null;
	horaFim: string | null;
	/** Produtos da promoção (não usado em PAGAMENTO). */
	produtos: string[];
	precoCent?: number | null;
	leve?: number | null;
	pague?: number | null;
	/** Faixas de atacado: a partir de `qtd` unidades, `precoCent` cada. */
	faixas?: { qtd: number; precoCent: number }[] | null;
	/** Desconto por forma de pagamento, em centésimos de % (500 = 5%). */
	pctBp?: number | null;
	formas?: string[] | null;
}

/** Item da venda para o cálculo. `fixo`: preço já combinado (orçamento dentro da validade), não recebe promoção. */
export interface ItemPromo {
	productId: string;
	qtdMilesimos: number;
	precoCent: number;
	/** Desconto manual já dado no item (a promoção nunca zera o item). */
	descontoCent?: number;
	fixo?: boolean;
}

export interface DescontoPromo {
	descontoCent: number;
	promocaoId: string | null;
	nome: string | null;
}

/** Data (AAAA-MM-DD), dia da semana e hora (HH:MM) no horário de Brasília. */
export function momentoBrasilia(agora: Date) {
	const br = new Date(agora.getTime() - 3 * 3600e3);
	const iso = br.toISOString();
	return { dia: iso.slice(0, 10), semana: br.getUTCDay(), hora: iso.slice(11, 16) };
}

/** A promoção vale neste momento? */
export function vigente(p: Promocao, agora: Date): boolean {
	if (!p.ativo) return false;
	const m = momentoBrasilia(agora);
	if (p.inicio && m.dia < p.inicio) return false;
	if (p.fim && m.dia > p.fim) return false;
	if (p.dias && p.dias.length && !p.dias.includes(m.semana)) return false;
	if (p.horaIni && p.horaFim) {
		const dentro = p.horaIni <= p.horaFim ? m.hora >= p.horaIni && m.hora < p.horaFim : m.hora >= p.horaIni || m.hora < p.horaFim;
		if (!dentro) return false;
	}
	return true;
}

const bruto = (i: ItemPromo) => Math.round((i.precoCent * i.qtdMilesimos) / 1000);
/** Teto do desconto da promoção no item: o item nunca fica com valor zero. */
const teto = (i: ItemPromo) => Math.max(bruto(i) - (i.descontoCent ?? 0) - 1, 0);

/** Reparte um desconto entre as linhas proporcionalmente ao valor de cada uma (centavos que sobram vão para as maiores). */
function repartir(total: number, linhas: ItemPromo[]): number[] {
	const valores = linhas.map(bruto);
	const soma = valores.reduce((a, v) => a + v, 0);
	if (!soma || total <= 0) return linhas.map(() => 0);
	const partes = valores.map((v) => Math.floor((total * v) / soma));
	let resto = total - partes.reduce((a, v) => a + v, 0);
	const ordem = valores.map((v, k) => [v, k] as const).sort((a, b) => b[0] - a[0]);
	for (let n = 0; resto > 0 && n < ordem.length; n++, resto--) partes[ordem[n][1]]++;
	return partes;
}

/** Desconto de uma promoção de produto sobre as linhas desse produto (mesma ordem das linhas). */
function descontosDe(p: Promocao, linhas: ItemPromo[]): number[] {
	if (p.tipo === "PRECO") {
		const preco = p.precoCent ?? -1;
		if (preco < 0) return linhas.map(() => 0);
		return linhas.map((i) => Math.max(0, Math.round(((i.precoCent - preco) * i.qtdMilesimos) / 1000)));
	}
	if (p.tipo === "QUANTIDADE") {
		const qtd = linhas.reduce((a, i) => a + i.qtdMilesimos, 0) / 1000;
		const faixa = (p.faixas ?? []).filter((f) => qtd >= f.qtd).sort((a, b) => a.precoCent - b.precoCent)[0];
		if (!faixa) return linhas.map(() => 0);
		return linhas.map((i) => Math.max(0, Math.round(((i.precoCent - faixa.precoCent) * i.qtdMilesimos) / 1000)));
	}
	if (p.tipo === "LEVE_PAGUE") {
		const leve = p.leve ?? 0, pague = p.pague ?? 0;
		if (!(leve > pague && pague >= 1)) return linhas.map(() => 0);
		const unidades = Math.floor(linhas.reduce((a, i) => a + i.qtdMilesimos, 0) / 1000);
		const gratis = Math.floor(unidades / leve) * (leve - pague);
		if (!gratis) return linhas.map(() => 0);
		const unit = Math.min(...linhas.map((i) => i.precoCent));
		return repartir(gratis * unit, linhas);
	}
	return linhas.map(() => 0);
}

/**
 * Desconto de promoção de cada linha da venda (mesma ordem de `itens`). Para cada produto, entre as
 * promoções que valem agora, fica a que dá o maior desconto (as promoções de produto não se somam).
 */
export function aplicarPromocoes(itens: ItemPromo[], promocoes: Promocao[], agora: Date): DescontoPromo[] {
	const res: DescontoPromo[] = itens.map(() => ({ descontoCent: 0, promocaoId: null, nome: null }));
	const valendo = promocoes.filter((p) => p.tipo !== "PAGAMENTO" && vigente(p, agora));
	if (!valendo.length) return res;
	const grupos = new Map<string, number[]>();
	itens.forEach((i, k) => {
		if (i.fixo || i.qtdMilesimos <= 0) return;
		grupos.set(i.productId, [...(grupos.get(i.productId) ?? []), k]);
	});
	for (const [produto, idx] of grupos) {
		const linhas = idx.map((k) => itens[k]);
		let melhor: { p: Promocao; d: number[]; soma: number } | null = null;
		for (const p of valendo) {
			if (!p.produtos.includes(produto)) continue;
			const d = descontosDe(p, linhas).map((v, n) => Math.min(v, teto(linhas[n])));
			const soma = d.reduce((a, v) => a + v, 0);
			if (soma > 0 && (!melhor || soma > melhor.soma)) melhor = { p, d, soma };
		}
		if (melhor) idx.forEach((k, n) => (res[k] = { descontoCent: melhor!.d[n], promocaoId: melhor!.d[n] ? melhor!.p.id : null, nome: melhor!.d[n] ? melhor!.p.nome : null }));
	}
	return res;
}

/** Promoção por forma de pagamento que vale para a venda paga inteira nas `formas` (a de maior %). */
export function promocaoPagamento(promocoes: Promocao[], formas: string[], agora: Date): Promocao | null {
	if (!formas.length) return null;
	const ok = promocoes
		.filter((p) => p.tipo === "PAGAMENTO" && (p.pctBp ?? 0) > 0 && vigente(p, agora) && formas.every((f) => (p.formas ?? []).includes(f)))
		.sort((a, b) => (b.pctBp ?? 0) - (a.pctBp ?? 0));
	return ok[0] ?? null;
}

/** Valor do desconto por forma de pagamento sobre `baseCent` (sempre deixa ao menos 1 centavo a pagar). */
export const descontoPagamento = (p: Promocao | null, baseCent: number) =>
	p && baseCent > 1 ? Math.min(Math.round((baseCent * (p.pctBp ?? 0)) / 10000), baseCent - 1) : 0;

/** Confere uma promoção antes de gravar. Devolve a mensagem de erro, ou null. */
export function validarPromocao(p: Omit<Promocao, "id" | "ativo">): string | null {
	if (!p.nome.trim()) return "Dê um nome à promoção";
	if (p.inicio && p.fim && p.fim < p.inicio) return "A data de fim é antes do início";
	if ((p.horaIni && !p.horaFim) || (!p.horaIni && p.horaFim)) return "Informe o horário de início e de fim (ou deixe os dois em branco)";
	if (p.horaIni && p.horaIni === p.horaFim) return "O horário de início e de fim são iguais";
	if (p.tipo !== "PAGAMENTO" && !p.produtos.length) return "Escolha pelo menos um produto";
	if (p.tipo === "PRECO" && !((p.precoCent ?? 0) > 0)) return "Informe o preço promocional";
	if (p.tipo === "LEVE_PAGUE" && !((p.leve ?? 0) > (p.pague ?? 0) && (p.pague ?? 0) >= 1)) return "Em \"leve X, pague Y\", X deve ser maior que Y, e Y pelo menos 1";
	if (p.tipo === "QUANTIDADE") {
		const f = p.faixas ?? [];
		if (!f.length) return "Informe pelo menos uma faixa de quantidade";
		if (f.some((x) => !(x.qtd >= 2) || !(x.precoCent > 0))) return "Cada faixa precisa de quantidade (2 ou mais) e preço";
		if (new Set(f.map((x) => x.qtd)).size !== f.length) return "Há duas faixas com a mesma quantidade";
	}
	if (p.tipo === "PAGAMENTO") {
		if (!((p.pctBp ?? 0) > 0 && (p.pctBp ?? 0) <= 5000)) return "O desconto deve ser entre 0,01% e 50%";
		if (!(p.formas ?? []).length) return "Escolha pelo menos uma forma de pagamento";
	}
	return null;
}

/** Texto curto da regra, para listas e para o caixa. */
export function descreverPromocao(p: Promocao, brl: (c: number) => string): string {
	if (p.tipo === "PRECO") return `por ${brl(p.precoCent ?? 0)}`;
	if (p.tipo === "LEVE_PAGUE") return `leve ${p.leve}, pague ${p.pague}`;
	if (p.tipo === "QUANTIDADE") return (p.faixas ?? []).slice().sort((a, b) => a.qtd - b.qtd).map((f) => `${f.qtd}+ un. = ${brl(f.precoCent)}`).join(" · ");
	const nomes: Record<string, string> = { DINHEIRO: "dinheiro", PIX: "Pix", DEBITO: "débito", CREDITO: "crédito", FIADO: "fiado", VALE: "vale-troca" };
	return `${((p.pctBp ?? 0) / 100).toLocaleString("pt-BR")}% no ${(p.formas ?? []).map((f) => nomes[f] ?? f).join(" ou ")}`;
}
