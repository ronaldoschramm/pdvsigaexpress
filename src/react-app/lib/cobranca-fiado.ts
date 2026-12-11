/**
 * Mensagem de cobrança do fiado pelo WhatsApp, com texto da loja (tenants.fiado_msg_cobranca).
 * Campos trocados na hora de enviar: {nome} {nome_completo} {loja} {saldo} {chave_pix} {pix} {telefone_loja}.
 * Se a loja não tem chave Pix (ou telefone), o parágrafo que usa esse campo sai inteiro da mensagem.
 */

export const FIADO_MSG_MAX = 1000;

export const MODELO_COBRANCA_PADRAO =
	"Olá, {nome}! Aqui é da {loja}. Passando para lembrar do seu saldo em aberto no fiado: {saldo}.\n\n" +
	"Se quiser pagar pelo Pix, a chave é {chave_pix}.\n\n" +
	"Qualquer dúvida, é só chamar. Obrigado!";

export const CAMPOS_COBRANCA: { campo: string; descricao: string }[] = [
	{ campo: "{nome}", descricao: "primeiro nome do cliente" },
	{ campo: "{nome_completo}", descricao: "nome completo do cliente" },
	{ campo: "{loja}", descricao: "nome da loja" },
	{ campo: "{saldo}", descricao: "quanto o cliente deve" },
	{ campo: "{chave_pix}", descricao: "chave Pix da loja" },
	{ campo: "{pix}", descricao: "Pix copia e cola com o valor exato da dívida" },
	{ campo: "{telefone_loja}", descricao: "telefone da loja" },
];

export interface DadosCobranca {
	nome: string;
	loja: string;
	saldo: string;
	chavePix?: string | null;
	pixCopiaECola?: string | null;
	telefoneLoja?: string | null;
}

export function montarMensagemCobranca(modelo: string | null | undefined, d: DadosCobranca): string {
	const texto = modelo?.trim() ? modelo : MODELO_COBRANCA_PADRAO;
	const valores: Record<string, string> = {
		nome: d.nome.trim().split(/\s+/)[0] ?? "",
		nome_completo: d.nome.trim(),
		loja: d.loja,
		saldo: d.saldo,
		chave_pix: d.chavePix?.trim() ?? "",
		pix: d.pixCopiaECola?.trim() ?? "",
		telefone_loja: d.telefoneLoja?.trim() ?? "",
	};
	return texto
		.replace(/\r\n/g, "\n")
		.split(/\n[ \t]*\n/)
		.filter((par) => !/\{(chave_pix|pix|telefone_loja)\}/.test(par) || [...par.matchAll(/\{(chave_pix|pix|telefone_loja)\}/g)].every((m) => valores[m[1]]))
		.map((par) => par.replace(/\{(nome_completo|nome|loja|saldo|chave_pix|pix|telefone_loja)\}/g, (_, k: string) => valores[k]))
		.join("\n\n")
		.trim();
}

/** Link do WhatsApp com o texto pronto (telefone guardado só com DDD e número). */
export const linkWhatsApp = (telefone: string, texto: string) => `https://wa.me/55${telefone.replace(/\D/g, "")}?text=${encodeURIComponent(texto)}`;
