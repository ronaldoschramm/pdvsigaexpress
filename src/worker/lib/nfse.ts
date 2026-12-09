/**
 * NFS-e (adicional de notas): o que o usuário digita na tela e a montagem do pedido.
 * Sem imports de runtime além do zod, para ser testado direto no Node.
 */
import { z } from "zod";
import type { NfsePayload } from "../fiscal/acbr";

const so = (s: string | null | undefined) => (s ?? "").replace(/\D/g, "");

export const servicoSchema = z.object({
	descricao: z.string().trim().min(3, "Descreva o serviço").max(255),
	ctribNac: z.string().transform(so).pipe(z.string().regex(/^\d{6}$/, "Código de tributação nacional com 6 números (ex.: 140101)")),
	ctribMun: z.string().trim().max(20).nullish(),
	cnae: z.string().transform(so).pipe(z.string().max(9)).nullish(),
	cnbs: z.string().transform(so).pipe(z.string().max(9)).nullish(),
	aliquotaIss: z.number().min(0).max(5).nullish(),
	valorCent: z.number().int().min(0).max(1e11).nullish(),
});

/** Rascunho: tudo que ainda pode estar em preenchimento; a validação completa é na emissão. */
export const nfseDadosSchema = z.object({
	tomador: z
		.object({
			customerId: z.string().max(64).nullish(),
			documento: z.string().max(20).default(""),
			nome: z.string().trim().max(150).default(""),
			email: z.string().trim().max(80).nullish(),
			telefone: z.string().max(20).nullish(),
			im: z.string().max(20).nullish(),
			cep: z.string().max(10).default(""),
			logradouro: z.string().trim().max(255).default(""),
			numero: z.string().trim().max(60).default(""),
			complemento: z.string().trim().max(156).nullish(),
			bairro: z.string().trim().max(60).default(""),
			municipio: z.string().trim().max(60).default(""),
			codigoIbge: z.string().max(7).default(""),
			uf: z.string().max(2).default(""),
		})
		.default({ documento: "", nome: "", cep: "", logradouro: "", numero: "", bairro: "", municipio: "", codigoIbge: "", uf: "" }),
	servicoId: z.string().max(64).nullish(),
	descricao: z.string().trim().max(2000).default(""),
	valorCent: z.number().int().min(0).max(1e11).default(0),
	descontoCent: z.number().int().min(0).max(1e11).default(0),
	issRetido: z.boolean().default(false),
	pedido: z.string().trim().max(15).nullish(),
	informacoes: z.string().trim().max(2000).nullish(),
	/** A prazo: vencimento da parcela única em Contas a receber (adicional Financeiro). */
	vencimento: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullish(),
	lancarFinanceiro: z.boolean().default(true),
});
export type NfseDados = z.infer<typeof nfseDadosSchema>;

export const totalNfseCent = (d: Pick<NfseDados, "valorCent" | "descontoCent">) => Math.max(d.valorCent - d.descontoCent, 0);

export interface ServicoRow {
	id: string; descricao: string; ctrib_nac: string; ctrib_mun: string | null; cnae: string | null; cnbs: string | null; aliquota_iss: number | null;
}

/** Monta o pedido do emissor. Tomador sem CPF/CNPJ = consumidor não identificado (permitido para pessoa física). */
export function payloadNfse(d: NfseDados, servico: ServicoRow, base: Pick<NfsePayload, "referencia" | "emitente">): NfsePayload {
	const t = d.tomador;
	const doc = so(t.documento);
	const temEndereco = !!(so(t.cep) || t.logradouro);
	return {
		...base,
		tomador: doc
			? {
					documento: doc, nome: t.nome, email: t.email ?? null, fone: t.telefone ?? null, im: t.im ?? null,
					endereco: temEndereco
						? { logradouro: t.logradouro, numero: t.numero, complemento: t.complemento ?? null, bairro: t.bairro, codigoIbge: so(t.codigoIbge), cep: so(t.cep) }
						: null,
				}
			: null,
		servico: {
			descricao: d.descricao || servico.descricao, cTribNac: servico.ctrib_nac, cTribMun: servico.ctrib_mun, cnae: servico.cnae, cnbs: servico.cnbs,
			aliquotaIss: servico.aliquota_iss,
		},
		valor: d.valorCent / 100,
		desconto: d.descontoCent / 100,
		issRetido: d.issRetido,
		pedido: d.pedido ?? null,
		informacoesComplementares: d.informacoes ?? null,
	};
}

/** Motivos de cancelamento do padrão nacional. */
export const MOTIVOS_CANCELAMENTO_NFSE: Record<string, string> = { "1": "Erro na emissão", "2": "Serviço não prestado", "4": "Duplicidade da nota", "9": "Outros" };

/** O ambiente criptografado ainda não emite NFS-e na prefeitura da loja. */
export const MSG_CIDADE_NAO_ATENDIDA = (municipio: string | null) =>
	`A NFS-e ainda não está disponível para ${municipio || "a sua cidade"}: o ambiente criptografado não atende a prefeitura dessa cidade. A NF-e e a NFC-e continuam funcionando normalmente.`;

export const MSG_SEM_NOTAS_NFSE =
	"As notas do plano deste mês acabaram (NFC-e, NF-e e NFS-e somam na mesma franquia) e não há notas avulsas. O gerente compra mais notas em engrenagem › Plano e adicionais (Pix, liberação na hora) e depois emite esta NFS-e.";
