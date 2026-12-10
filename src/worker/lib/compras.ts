import { z } from "zod";

/** Regras puras do adicional Compras (testadas em tests/compras.test.mts). */

export const STATUS_PEDIDO = ["RASCUNHO", "ENVIADO", "PARCIAL", "RECEBIDO", "CANCELADO"] as const;
export type StatusPedido = (typeof STATUS_PEDIDO)[number];
/** Pedidos que ainda esperam mercadoria (contam como "já pedido" na sugestão). */
export const PEDIDO_ABERTO: StatusPedido[] = ["RASCUNHO", "ENVIADO", "PARCIAL"];

/**
 * Custo médio ponderado depois de uma entrada. Sem estoque positivo ou sem custo anterior,
 * vale o custo da compra (estoque negativo não "puxa" a média).
 */
export function custoMedio(estoqueAnt: number | null, custoAnt: number | null, qtd: number, custoNovo: number) {
	const e = estoqueAnt ?? 0;
	if (custoAnt == null || e <= 0) return custoNovo;
	return Math.round((e * custoAnt + qtd * custoNovo) / (e + qtd));
}

/** Expressão SQL equivalente a `custoMedio` (lê os valores antigos da linha no próprio UPDATE). ?Q = qtd, ?C = custo novo. */
export const sqlCustoMedio = (q: string, c: string) =>
	`CASE WHEN custo_cent IS NULL OR COALESCE(estoque_milesimos, 0) <= 0 THEN ${c} ELSE CAST(ROUND((estoque_milesimos * custo_cent + ${q} * ${c}) * 1.0 / (estoque_milesimos + ${q})) AS INTEGER) END`;

/**
 * Custo unitário de cada item com o frete/despesas rateados pelo valor dos itens.
 * itens: total de cada linha (custo × qtd) e a quantidade em milésimos.
 */
export function custosComFrete(itens: { totalCent: number; qtdMilesimos: number }[], freteCent: number) {
	const partes = ratearProporcional(freteCent, itens.map((i) => (i.totalCent > 0 ? i.totalCent : 0)));
	return itens.map((i, k) => (i.qtdMilesimos > 0 ? Math.round(((i.totalCent + partes[k]) * 1000) / i.qtdMilesimos) : 0));
}

/** Divide um valor proporcionalmente aos pesos, sem perder centavo (o resto vai para os maiores pesos). Sem peso, divide igual. */
export function ratearProporcional(valorCent: number, pesos: number[]) {
	if (!pesos.length) return [];
	const soma = pesos.reduce((a, v) => a + v, 0);
	const p = soma > 0 ? pesos : pesos.map(() => 1);
	const s = soma > 0 ? soma : pesos.length;
	const r = p.map((v) => Math.floor((v * valorCent) / s));
	let resto = valorCent - r.reduce((a, v) => a + v, 0);
	const ordem = p.map((_, k) => k).sort((a, b) => p[b] - p[a]);
	for (let k = 0; resto > 0; k = (k + 1) % ordem.length, resto--) r[ordem[k]]++;
	return r;
}

/** Preço de venda pela margem sobre o custo, arredondado para cima em 10 centavos. */
export const precoPelaMargem = (custoCent: number, margemBp: number) => Math.ceil((custoCent * (10000 + margemBp)) / 10000 / 10) * 10;

/** Só sugere preço novo quando a margem caiu abaixo da desejada (preço atual menor que o da margem). */
export function precoSugerido(custoCent: number, margemBp: number, precoAtual: number) {
	const p = precoPelaMargem(custoCent, margemBp);
	return p > precoAtual ? p : null;
}

/** Margem atual sobre o custo, em pontos-base (5000 = 50%). */
export const margemAtualBp = (precoCent: number, custoCent: number | null) => (custoCent && custoCent > 0 ? Math.round(((precoCent - custoCent) * 10000) / custoCent) : null);

/**
 * Quanto comprar: cobrir `cobertura` dias de venda + o estoque mínimo, descontando o estoque
 * e o que já está pedido. Unidade inteira (UN, CX, PC) arredonda para cima em unidades.
 */
export function quantidadeSugerida(x: {
	vendidoMilesimos: number; diasBase: number; cobertura: number; minimoMilesimos: number | null; estoqueMilesimos: number; pendenteMilesimos: number; inteiro: boolean;
}) {
	const porDia = Math.max(x.vendidoMilesimos, 0) / Math.max(x.diasBase, 1);
	const falta = porDia * x.cobertura + (x.minimoMilesimos ?? 0) - x.estoqueMilesimos - x.pendenteMilesimos;
	if (falta <= 0) return { qtd: 0, porDia, diasRestantes: porDia > 0 ? Math.max(x.estoqueMilesimos, 0) / porDia : null };
	const qtd = x.inteiro ? Math.ceil(falta / 1000) * 1000 : Math.ceil(falta);
	return { qtd, porDia, diasRestantes: porDia > 0 ? Math.max(x.estoqueMilesimos, 0) / porDia : null };
}

/** Arredonda para embalagens inteiras do fornecedor (fator 12 → múltiplos de 12 unidades). */
export const emEmbalagens = (qtdMilesimos: number, fator: number) => (fator > 1 ? Math.ceil(qtdMilesimos / (fator * 1000)) * fator * 1000 : qtdMilesimos);

export interface Divergencia { productId: string; descricao: string; pedido: number; recebido: number; custoPedido: number | null; custoNota: number | null }

/**
 * Conferência pedido × recebido: falta, sobra, produto fora do pedido e preço diferente
 * (diferença acima de 1 centavo por unidade). `pedido` já desconta o que chegou antes.
 */
export function conferir(
	pedido: { productId: string; descricao: string; pendente: number; custoCent: number }[],
	recebido: { productId: string; descricao: string; qtdMilesimos: number; custoCent: number }[],
): Divergencia[] {
	const r = new Map<string, { descricao: string; qtd: number; custo: number }>();
	for (const i of recebido) {
		const x = r.get(i.productId);
		r.set(i.productId, { descricao: i.descricao, qtd: (x?.qtd ?? 0) + i.qtdMilesimos, custo: i.custoCent });
	}
	const out: Divergencia[] = [];
	const vistos = new Set<string>();
	for (const p of pedido) {
		vistos.add(p.productId);
		const x = r.get(p.productId);
		const qtd = x?.qtd ?? 0;
		const precoDif = !!x && Math.abs(x.custo - p.custoCent) > 1;
		if (qtd !== p.pendente || precoDif) out.push({ productId: p.productId, descricao: p.descricao, pedido: p.pendente, recebido: qtd, custoPedido: p.custoCent, custoNota: x?.custo ?? null });
	}
	for (const [id, x] of r) if (!vistos.has(id)) out.push({ productId: id, descricao: x.descricao, pedido: 0, recebido: x.qtd, custoPedido: null, custoNota: x.custo });
	return out;
}

const qtdTxt = (m: number) => String(m / 1000).replace(".", ",");

/** Texto do pedido para o WhatsApp do fornecedor. */
export function mensagemPedido(
	p: { numero: number; previsao?: string | null; condicao?: string | null; obs?: string | null },
	itens: { descricao: string; qtdMilesimos: number; fator: number; codigoFornecedor?: string | null; custoCent?: number | null }[],
	loja: { nome: string; cnpj?: string | null },
	mostrarPreco: boolean,
) {
	const brl = (c: number) => (c / 100).toLocaleString("pt-BR", { style: "currency", currency: "BRL" });
	const linhas = itens.map((i) => {
		const emb = i.fator > 1 && i.qtdMilesimos % (i.fator * 1000) === 0 ? `${i.qtdMilesimos / (i.fator * 1000)} cx c/ ${i.fator}` : qtdTxt(i.qtdMilesimos);
		const cod = i.codigoFornecedor ? ` (cód. ${i.codigoFornecedor})` : "";
		const preco = mostrarPreco && i.custoCent ? ` — ${brl(i.custoCent * (i.fator > 1 ? i.fator : 1))}${i.fator > 1 ? "/cx" : ""}` : "";
		return `• ${emb} × ${i.descricao}${cod}${preco}`;
	});
	return [
		`Olá! Aqui é da ${loja.nome}${loja.cnpj ? ` (CNPJ ${loja.cnpj})` : ""}.`,
		`Segue o pedido de compra nº ${p.numero}:`,
		...linhas,
		p.condicao ? `Pagamento: ${p.condicao}` : "",
		p.previsao ? `Entrega até: ${p.previsao.split("-").reverse().join("/")}` : "",
		p.obs ? `Obs.: ${p.obs}` : "",
		"Pode confirmar, por favor?",
	]
		.filter(Boolean)
		.join("\n");
}

// ----- validação das entradas -----

const texto = (max: number) => z.string().trim().max(max).optional().nullable().transform((v) => v || null);

export const fornecedorSchema = z.object({
	documento: z.string().optional().nullable().transform((v) => (v ?? "").replace(/\D/g, "") || null).refine((v) => !v || v.length === 11 || v.length === 14, "CPF/CNPJ inválido"),
	nome: z.string().trim().min(2, "Informe o nome do fornecedor").max(120),
	contato: texto(80),
	telefone: z.string().optional().nullable().transform((v) => (v ?? "").replace(/\D/g, "") || null),
	email: z.string().trim().email("E-mail inválido").max(120).optional().nullable().or(z.literal("")).transform((v) => v || null),
	prazoDias: z.number().int().min(0).max(365).optional().nullable(),
	condicao: texto(80),
	obs: texto(500),
	ativo: z.boolean().default(true),
});

export const pedidoSchema = z.object({
	fornecedorId: z.string().min(1, "Escolha o fornecedor"),
	previsao: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional().nullable(),
	condicao: texto(80),
	freteCent: z.number().int().min(0).max(100_000_000).default(0),
	obs: texto(500),
	itens: z
		.array(
			z.object({
				productId: z.string().min(1),
				qtdMilesimos: z.number().int().positive("Quantidade deve ser maior que zero").max(1_000_000_000),
				/** Por unidade do PDV. Ausente (operador sem acesso ao custo) = custo atual do produto. */
				custoCent: z.number().int().min(0).max(100_000_000).optional().nullable(),
				fator: z.number().int().min(1).max(10_000).default(1),
			}),
		)
		.min(1, "Inclua pelo menos um produto")
		.max(300),
});

export const recebimentoSchema = z.object({
	pedidoId: z.string().optional().nullable(),
	fornecedorId: z.string().optional().nullable(),
	numeroNota: texto(20),
	freteCent: z.number().int().min(0).max(100_000_000).default(0),
	obs: texto(500),
	itens: z
		.array(
			z.object({
				productId: z.string().min(1),
				qtdMilesimos: z.number().int().positive().max(1_000_000_000),
				custoCent: z.number().int().min(0).max(100_000_000).optional().nullable(),
				/** Validade desta remessa (opcional; AAAA-MM-DD) */
				validade: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Data de validade inválida").optional().nullable(),
			}),
		)
		.min(1, "Inclua pelo menos um produto")
		.max(300),
	/** Contas a pagar (com o Financeiro, só gerente) */
	parcelas: z.array(z.object({ vencimento: z.string().regex(/^\d{4}-\d{2}-\d{2}$/), valorCent: z.number().int().positive() })).max(24).default([]),
});

export const configComprasSchema = z.object({
	margemPct: z.number().min(0).max(1000),
	diasCobertura: z.number().int().min(1).max(365),
	operadorVeCusto: z.boolean(),
	/** Notas na SEFAZ: buscar a cada quantas horas (1, 2, 4, 6, 12 ou 24); 0 = só pelo botão "Buscar agora". */
});

// ----- busca do fornecedor pelo CNPJ -----

/** Confere os dígitos verificadores do CNPJ. */
export function cnpjValido(c: string) {
	const d = c.replace(/\D/g, "");
	if (d.length !== 14 || /^(\d)\1{13}$/.test(d)) return false;
	const dv = (base: string) => {
		const pesos = base.length === 12 ? [5, 4, 3, 2, 9, 8, 7, 6, 5, 4, 3, 2] : [6, 5, 4, 3, 2, 9, 8, 7, 6, 5, 4, 3, 2];
		const r = [...base].reduce((a, n, k) => a + Number(n) * pesos[k], 0) % 11;
		return r < 2 ? 0 : 11 - r;
	};
	return dv(d.slice(0, 12)) === Number(d[12]) && dv(d.slice(0, 13)) === Number(d[13]);
}

export interface DadosCnpj { razaoSocial: string; nomeFantasia: string | null; situacao: string | null; telefone: string | null; email: string | null; endereco: string | null; municipio: string | null; uf: string | null }

const limpo = (s: unknown) => (typeof s === "string" && s.trim() ? s.trim() : null);
const fone = (s: unknown) => { const d = String(s ?? "").replace(/\D/g, ""); return d.length >= 10 ? d : null; };
const juntar = (...p: unknown[]) => p.map(limpo).filter(Boolean).join(", ") || null;

/** Resposta da BrasilAPI (/api/cnpj/v1). */
export function lerBrasilApi(j: Record<string, unknown>): DadosCnpj | null {
	const razao = limpo(j.razao_social);
	if (!razao) return null;
	return {
		razaoSocial: razao, nomeFantasia: limpo(j.nome_fantasia), situacao: limpo(j.descricao_situacao_cadastral), telefone: fone(j.ddd_telefone_1) ?? fone(j.ddd_telefone_2),
		email: limpo(j.email)?.toLowerCase() ?? null, endereco: juntar(j.logradouro, j.numero, j.bairro), municipio: limpo(j.municipio), uf: limpo(j.uf),
	};
}

/** Resposta do publica.cnpj.ws (reserva, se a BrasilAPI falhar). */
export function lerCnpjWs(j: Record<string, unknown>): DadosCnpj | null {
	const razao = limpo(j.razao_social);
	const e = (j.estabelecimento ?? {}) as Record<string, unknown>;
	if (!razao) return null;
	return {
		razaoSocial: razao, nomeFantasia: limpo(e.nome_fantasia), situacao: limpo(e.situacao_cadastral)?.toUpperCase() ?? null,
		telefone: fone(`${e.ddd1 ?? ""}${e.telefone1 ?? ""}`), email: limpo(e.email)?.toLowerCase() ?? null, endereco: juntar(e.logradouro, e.numero, e.bairro),
		municipio: limpo((e.cidade as Record<string, unknown> | undefined)?.nome), uf: limpo((e.estado as Record<string, unknown> | undefined)?.sigla),
	};
}
