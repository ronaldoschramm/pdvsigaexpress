/**
 * NF-e modelo 55 (adicional de notas): o que o usuário digita na tela Notas e a montagem do pedido
 * a partir do cadastro de produtos e do perfil fiscal. Sem imports de runtime além do zod,
 * para ser testado direto no Node.
 */
import { z } from "zod";
import type { NfceItem, NfePayload } from "../fiscal/provider";

const so = (s: string | null | undefined) => (s ?? "").replace(/\D/g, "");
const dataIso = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Data inválida");

/** Rascunho: tudo opcional que o usuário ainda pode estar preenchendo; a validação completa é na emissão. */
export const nfeDadosSchema = z.object({
	natureza: z.string().trim().max(60).default("VENDA DE MERCADORIA"),
	consumidorFinal: z.boolean().default(true),
	presenca: z.enum(["PRESENCIAL", "INTERNET", "OUTROS"]).default("PRESENCIAL"),
	destinatario: z.object({
		customerId: z.string().max(64).nullish(),
		documento: z.string().max(20).default(""),
		nome: z.string().trim().max(60).default(""),
		contribuinte: z.enum(["CONTRIBUINTE", "ISENTO", "NAO_CONTRIBUINTE"]).default("NAO_CONTRIBUINTE"),
		ie: z.string().max(20).nullish(),
		email: z.string().trim().max(60).nullish(),
		telefone: z.string().max(20).nullish(),
		cep: z.string().max(10).default(""),
		logradouro: z.string().trim().max(60).default(""),
		numero: z.string().trim().max(60).default(""),
		complemento: z.string().trim().max(60).nullish(),
		bairro: z.string().trim().max(60).default(""),
		municipio: z.string().trim().max(60).default(""),
		codigoIbge: z.string().max(7).default(""),
		uf: z.string().max(2).default(""),
	}),
	itens: z
		.array(
			z.object({
				productId: z.string().min(1).max(64),
				quantidade: z.number().positive().max(9_999_999),
				precoCent: z.number().int().min(0).max(1e11),
				descontoCent: z.number().int().min(0).max(1e11).default(0),
			}),
		)
		.max(990)
		.default([]),
	freteCent: z.number().int().min(0).max(1e11).default(0),
	modFrete: z.union([z.literal(0), z.literal(1), z.literal(2), z.literal(9)]).default(9),
	transportadora: z
		.object({
			documento: z.string().max(20).nullish(), nome: z.string().trim().max(60).nullish(), ie: z.string().max(20).nullish(),
			endereco: z.string().trim().max(60).nullish(), municipio: z.string().trim().max(60).nullish(), uf: z.string().max(2).nullish(),
		})
		.nullish(),
	volumes: z
		.object({ quantidade: z.number().int().min(0).nullish(), especie: z.string().trim().max(60).nullish(), pesoLiquido: z.number().min(0).nullish(), pesoBruto: z.number().min(0).nullish() })
		.nullish(),
	pagamento: z
		.object({
			tipo: z.enum(["AVISTA", "PRAZO", "SEM_PAGAMENTO"]).default("AVISTA"),
			forma: z.string().max(20).default("DINHEIRO"),
			parcelas: z.array(z.object({ vencimento: dataIso, valorCent: z.number().int().min(1) })).max(120).default([]),
		})
		.default({ tipo: "AVISTA", forma: "DINHEIRO", parcelas: [] }),
	informacoes: z.string().trim().max(2000).nullish(),
	/** DIFAL (consumidor final de outro estado, regime normal): alíquota interna e FCP da UF de destino. */
	difal: z.object({ pICMSUFDest: z.number().min(0).max(40), pFCPUFDest: z.number().min(0).max(5).default(0), baseDupla: z.boolean().default(false) }).nullish(),
	/** Baixa os produtos do estoque quando a nota é autorizada (devolve se cancelar). */
	baixarEstoque: z.boolean().default(true),
	/** Venda a prazo: lança as parcelas em Contas a receber (adicional Financeiro). */
	lancarFinanceiro: z.boolean().default(true),
	/** CFOP de todos os itens no lugar do perfil fiscal do produto (ex.: 5152/6152 na transferência entre filiais). */
	cfop: z.string().regex(/^[1-7]\d{3}$/, "CFOP com 4 dígitos").nullish(),
});
export type NfeDados = z.infer<typeof nfeDadosSchema>;

/** Formas de pagamento oferecidas na tela. */
export const FORMAS_NFE = ["DINHEIRO", "PIX", "BOLETO", "TRANSFERENCIA", "CREDITO", "DEBITO", "CREDITO_LOJA", "OUTROS"] as const;

export const totalItemCent = (precoCent: number, quantidade: number) => Math.round((precoCent * Math.round(quantidade * 1000)) / 1000);

/** Total da nota em centavos: produtos − descontos + frete. */
export function totalNfeCent(d: Pick<NfeDados, "itens" | "freteCent">): number {
	return d.itens.reduce((a, i) => a + totalItemCent(i.precoCent, i.quantidade) - i.descontoCent, 0) + d.freteCent;
}

/** Produto com o perfil fiscal, como vem do banco. */
export interface ProdutoNfe {
	id: string;
	codigo: string | null;
	descricao: string;
	ean: string | null;
	ncm: string | null;
	cest: string | null;
	unidade: string | null;
	cfop: string | null;
	csosn_cst: string | null;
	pis_cofins_cst: string | null;
	origem: number | null;
	icms_pct: number | null;
	ibscbs_cst: string | null;
	ibscbs_cclasstrib: string | null;
	ibscbs_reducao_pct: number | null;
}

/** Itens da nota. `ibsCbs[k]` é o grupo IBS/CBS já calculado do item k. Erro amigável quando falta cadastro. */
export function itensNfe(d: NfeDados, produtos: Map<string, ProdutoNfe>, ibsCbs: (Record<string, unknown> | null)[]): NfceItem[] | { erro: string } {
	const out: NfceItem[] = [];
	for (const [k, i] of d.itens.entries()) {
		const p = produtos.get(i.productId);
		if (!p) return { erro: `Item ${k + 1}: produto não encontrado (foi excluído?)` };
		const nome = `Item ${k + 1} (${p.descricao})`;
		if (!/^\d{8}$/.test(p.ncm ?? "")) return { erro: `${nome}: produto sem NCM válido no cadastro` };
		if (!p.cfop || !p.csosn_cst) return { erro: `${nome}: produto sem perfil fiscal (CFOP/CSOSN). Defina um perfil padrão em Configurações` };
		if (i.descontoCent > totalItemCent(i.precoCent, i.quantidade)) return { erro: `${nome}: desconto maior que o valor do item` };
		out.push({
			seq: k + 1, codigo: p.codigo || p.id, ean: p.ean, descricao: p.descricao, ncm: p.ncm!, cest: p.cest, cfop: d.cfop || p.cfop, csosnCst: p.csosn_cst,
			pisCofinsCst: p.pis_cofins_cst ?? "49", origem: p.origem ?? 0, unidade: p.unidade || "UN",
			quantidade: i.quantidade, valorUnitario: i.precoCent / 100, desconto: i.descontoCent / 100, ibsCbs: ibsCbs[k] ?? null, icmsPct: p.icms_pct,
		});
	}
	return out;
}

/** Monta o pedido do emissor (sem chamar ninguém). */
export function payloadNfe(
	d: NfeDados,
	base: Pick<NfePayload, "ambiente" | "serie" | "numero" | "referencia" | "emitente">,
	itens: NfceItem[],
): NfePayload {
	const dest = d.destinatario;
	const doc = so(dest.documento);
	const indIEDest = doc.length === 11 ? 9 : dest.contribuinte === "CONTRIBUINTE" ? 1 : dest.contribuinte === "ISENTO" ? 2 : 9;
	return {
		...base,
		natOp: d.natureza || "VENDA DE MERCADORIA",
		indFinal: d.consumidorFinal ? 1 : 0,
		indPres: d.presenca === "PRESENCIAL" ? 1 : d.presenca === "INTERNET" ? 2 : 9,
		destinatario: {
			documento: doc, nome: dest.nome, indIEDest: indIEDest as 1 | 2 | 9, ie: dest.ie ?? null, email: dest.email ?? null,
			endereco: {
				logradouro: dest.logradouro, numero: dest.numero, complemento: dest.complemento ?? null, bairro: dest.bairro, codigoIbge: so(dest.codigoIbge),
				municipio: dest.municipio, uf: dest.uf.toUpperCase(), cep: so(dest.cep), fone: dest.telefone ?? null,
			},
		},
		itens,
		frete: d.freteCent / 100,
		modFrete: d.freteCent > 0 && d.modFrete === 9 ? 0 : d.modFrete,
		transportadora: d.transportadora ?? null,
		volumes: d.volumes ?? null,
		pagamento: {
			tipo: d.pagamento.tipo,
			forma: d.pagamento.forma,
			duplicatas: d.pagamento.parcelas.map((p, k) => ({ numero: String(k + 1).padStart(3, "0"), vencimento: p.vencimento, valor: p.valorCent / 100 })),
		},
		informacoesComplementares: d.informacoes ?? null,
		difal: d.difal ?? null,
	};
}

/** Prazo do cancelamento da NF-e: 24 horas depois da autorização. */
export const PRAZO_CANCELAMENTO_NFE_H = 24;
export const podeCancelarNfe = (autorizadoEm: string | null, agora = Date.now()) =>
	!!autorizadoEm && agora - Date.parse(autorizadoEm) <= PRAZO_CANCELAMENTO_NFE_H * 3600e3;

export const MSG_SEM_NOTAS_NFE =
	"As notas do plano deste mês acabaram (NFC-e, NF-e e NFS-e somam na mesma franquia) e não há notas avulsas. O gerente compra mais notas em engrenagem › Plano e adicionais (Pix, liberação na hora) e depois emite esta NF-e.";
