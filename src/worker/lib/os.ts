import { z } from "zod";

/** Adicional Ordem de Serviço: regras puras (sem banco), usadas pelas rotas e pelos testes. */

export const STATUS_OS = [
	"ABERTA", "DIAGNOSTICO", "ORCAMENTO", "APROVADA", "RECUSADA", "EXECUCAO", "AGUARDANDO_PECA", "PRONTA", "ENTREGUE", "CANCELADA",
] as const;
export type StatusOs = (typeof STATUS_OS)[number];

export const NOME_STATUS_OS: Record<StatusOs, string> = {
	ABERTA: "Aberta", DIAGNOSTICO: "Em diagnóstico", ORCAMENTO: "Orçamento enviado", APROVADA: "Aprovada", RECUSADA: "Recusada",
	EXECUCAO: "Em execução", AGUARDANDO_PECA: "Aguardando peça", PRONTA: "Pronta", ENTREGUE: "Entregue", CANCELADA: "Cancelada",
};

/**
 * Mudanças de situação pela tela (botões). APROVADA/RECUSADA vêm de aprovar/recusar; ENTREGUE só pelo
 * "Entregar e faturar"; CANCELADA só pelo cancelamento (gerente).
 */
const PROXIMOS: Record<StatusOs, StatusOs[]> = {
	ABERTA: ["DIAGNOSTICO", "ORCAMENTO", "EXECUCAO"],
	DIAGNOSTICO: ["ORCAMENTO", "EXECUCAO"],
	ORCAMENTO: ["DIAGNOSTICO"],
	APROVADA: ["EXECUCAO", "AGUARDANDO_PECA", "PRONTA"],
	RECUSADA: ["ORCAMENTO"],
	EXECUCAO: ["AGUARDANDO_PECA", "PRONTA"],
	AGUARDANDO_PECA: ["EXECUCAO", "PRONTA"],
	PRONTA: ["EXECUCAO"],
	ENTREGUE: [],
	CANCELADA: [],
};
export const podeIrPara = (de: StatusOs, para: StatusOs) => PROXIMOS[de].includes(para);
export const proximosStatus = (de: StatusOs) => PROXIMOS[de];

/** Situações em que as peças ficam reservadas no estoque (aprovou e ainda não entregou). */
export const STATUS_RESERVA: StatusOs[] = ["APROVADA", "EXECUCAO", "AGUARDANDO_PECA", "PRONTA"];
/** Situações em que a OS ainda está "na loja" (painel, atrasadas). */
export const STATUS_ABERTOS: StatusOs[] = ["ABERTA", "DIAGNOSTICO", "ORCAMENTO", "APROVADA", "EXECUCAO", "AGUARDANDO_PECA", "PRONTA", "RECUSADA"];
/** Itens e dados do orçamento só mudam antes de entregar/cancelar. */
export const editavel = (s: StatusOs) => s !== "ENTREGUE" && s !== "CANCELADA";
/** Pode entregar e faturar: pronta, ou recusada (devolve sem conserto, com ou sem taxa). */
export const podeFaturar = (s: StatusOs) => s === "PRONTA" || s === "RECUSADA";

const texto = (max: number) => z.string().trim().max(max).optional().nullable().transform((s) => s || null);
const data = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Data inválida").optional().nullable().transform((s) => s || null);

export const osDadosSchema = z.object({
	customerId: z.string().min(1, "Escolha o cliente"),
	objetoTipo: z.string().trim().min(1, "Informe o que entrou (ex.: celular, notebook, carro)").max(60),
	marca: texto(60),
	modelo: texto(80),
	identificacao: texto(60),
	km: z.number().int().nonnegative().max(9_999_999).optional().nullable(),
	acessorios: texto(500),
	estadoEntrada: texto(1000),
	/** undefined = não mexe; "" = apaga; texto = grava (criptografado) */
	senha: z.string().max(100).optional(),
	defeito: z.string().trim().min(3, "Descreva o defeito relatado pelo cliente").max(2000),
	laudo: texto(4000),
	obsInterna: texto(2000),
	prioridade: z.enum(["NORMAL", "URGENTE"]).default("NORMAL"),
	prazo: data,
	tecnicoId: z.string().optional().nullable().transform((s) => s || null),
	garantiaDias: z.number().int().min(0).max(3650).optional(),
	orcamentoValidade: data,
});
export type OsDados = z.infer<typeof osDadosSchema>;

export const osItemSchema = z
	.object({
		tipo: z.enum(["SERVICO", "PECA"]),
		servicoId: z.string().optional().nullable(),
		productId: z.string().optional().nullable(),
		descricao: z.string().trim().min(1, "Descrição do item").max(200),
		qtdMilesimos: z.number().int().positive(),
		precoCent: z.number().int().nonnegative(),
		descontoCent: z.number().int().nonnegative().default(0),
	})
	.refine((i) => i.tipo !== "PECA" || !!i.productId, "Peça precisa ser um produto do cadastro")
	.refine((i) => valorItem(i) >= 0, "Desconto maior que o valor do item");
export type OsItem = z.infer<typeof osItemSchema>;

export const osItensSchema = z.object({ itens: z.array(osItemSchema).max(200), descontoCent: z.number().int().nonnegative().default(0) });

export const brutoItem = (i: { qtdMilesimos: number; precoCent: number }) => Math.round((i.precoCent * i.qtdMilesimos) / 1000);
export const valorItem = (i: { qtdMilesimos: number; precoCent: number; descontoCent: number }) => brutoItem(i) - i.descontoCent;

/** Totais da OS: serviços e peças (já com o desconto por item) e o total com o desconto geral. */
export function totaisOs(itens: OsItem[], descontoCent: number) {
	const servicos = itens.filter((i) => i.tipo === "SERVICO").reduce((a, i) => a + valorItem(i), 0);
	const pecas = itens.filter((i) => i.tipo === "PECA").reduce((a, i) => a + valorItem(i), 0);
	const bruto = itens.reduce((a, i) => a + brutoItem(i), 0);
	const total = servicos + pecas - descontoCent;
	return { servicos, pecas, bruto, total, descontoPct: bruto ? ((bruto - total) / bruto) * 100 : 0 };
}

/** Desconto geral da OS dividido entre as partes (ex.: peças e serviços), proporcional ao valor. */
export function ratear(totalCent: number, partes: number[]) {
	const soma = partes.reduce((a, v) => a + v, 0);
	const r = partes.map((v) => (soma ? Math.floor((v * totalCent) / soma) : 0));
	// centavos que sobraram do arredondamento: um para cada parte que ainda comporta, em rodízio
	let resto = totalCent - r.reduce((a, v) => a + v, 0);
	for (let volta = 0; resto > 0 && volta < 1000; volta++) {
		for (let k = 0; k < partes.length && resto > 0; k++) {
			if (partes[k] > r[k]) {
				r[k]++;
				resto--;
			}
		}
	}
	return r;
}

export const FORMAS_OS = ["DINHEIRO", "PIX", "CREDITO", "DEBITO", "FIADO"] as const;
export type PagamentoOs = { forma: (typeof FORMAS_OS)[number]; valorCent: number; trocoCent: number };

/**
 * Divide os pagamentos entre as vendas (ex.: peças com NFC-e e mão de obra), na ordem: a 1ª venda
 * consome os primeiros pagamentos. Grava o valor líquido (sem troco), que é o que o caixa soma.
 */
export function dividirPagamentos(pagamentos: PagamentoOs[], valores: number[]) {
	const fila = pagamentos.map((p) => ({ forma: p.forma, resta: p.valorCent - p.trocoCent })).filter((p) => p.resta > 0);
	return valores.map((alvo) => {
		const parte: { forma: PagamentoOs["forma"]; valorCent: number }[] = [];
		let falta = alvo;
		while (falta > 0 && fila.length) {
			const p = fila[0];
			const usa = Math.min(p.resta, falta);
			const igual = parte.find((x) => x.forma === p.forma);
			if (igual) igual.valorCent += usa;
			else parte.push({ forma: p.forma, valorCent: usa });
			p.resta -= usa;
			falta -= usa;
			if (p.resta === 0) fila.shift();
		}
		return parte;
	});
}

export const faturarSchema = z.object({
	pagamentos: z
		.array(z.object({ forma: z.enum(FORMAS_OS), valorCent: z.number().int().positive(), trocoCent: z.number().int().nonnegative().default(0) }))
		.max(10)
		.default([]),
	/** Documento das peças: só a venda (gerencial), NFC-e ou NF-e */
	docPecas: z.enum(["NENHUM", "NFCE", "NFE"]).default("NENHUM"),
	/** Rascunho de NFS-e da mão de obra (adicional de Notas) */
	gerarNfse: z.boolean().default(false),
	recebidoPor: texto(100),
});

/** Mensagens prontas do WhatsApp (wa.me) para cada momento da OS. */
export function mensagemWhats(tipo: "ORCAMENTO" | "PRONTA" | "LEMBRETE", os: { numero: number; cliente_nome: string; objeto_tipo: string; marca?: string | null; modelo?: string | null; total_cent: number; orcamento_validade?: string | null }, loja: string, itens: { descricao: string; valor: number }[] = []) {
	const nome = os.cliente_nome.split(/\s+/)[0];
	const objeto = [os.objeto_tipo, os.marca, os.modelo].filter(Boolean).join(" ");
	const brl = (c: number) => (c / 100).toLocaleString("pt-BR", { style: "currency", currency: "BRL" });
	if (tipo === "ORCAMENTO") {
		const linhas = itens.map((i) => `• ${i.descricao}: ${brl(i.valor)}`).join("\n");
		const val = os.orcamento_validade ? `\nOrçamento válido até ${os.orcamento_validade.split("-").reverse().join("/")}.` : "";
		return `Olá, ${nome}! Aqui é da ${loja}.\nO orçamento da OS ${os.numero} (${objeto}) ficou assim:\n${linhas}\n*Total: ${brl(os.total_cent)}*${val}\nPodemos fazer o serviço? Responda SIM para aprovar.`;
	}
	if (tipo === "PRONTA") return `Olá, ${nome}! Aqui é da ${loja}.\nSeu ${objeto} (OS ${os.numero}) está pronto para retirar. Total: ${brl(os.total_cent)}.\nEstamos te esperando!`;
	return `Olá, ${nome}! Aqui é da ${loja}.\nLembrete: seu ${objeto} (OS ${os.numero}) está pronto e aguardando retirada. Total: ${brl(os.total_cent)}.`;
}
