/** Mensagem do cupom vale hoje? (datas AAAA-MM-DD no horário de Brasília; sem data = sem limite) */
export function mensagemVigente(
	t: { cupom_mensagem: string | null; cupom_msg_inicio: string | null; cupom_msg_fim: string | null },
	dia: string,
): string | null {
	const m = t.cupom_mensagem?.trim();
	if (!m) return null;
	if (t.cupom_msg_inicio && dia < t.cupom_msg_inicio) return null;
	if (t.cupom_msg_fim && dia > t.cupom_msg_fim) return null;
	return m;
}

/** Tamanho máximo do logotipo (já convertido no aparelho para preto e branco). */
export const LOGO_MAX_BYTES = 200 * 1024;

export const chaveLogo = (tenantId: string) => `${tenantId}/cupom/logo.png`;

/** Versão colorida do logotipo, mostrada na tela do caixa livre (a do cupom é preto e branco). */
export const chaveLogoTela = (tenantId: string) => `${tenantId}/cupom/logo-tela`;
export const LOGO_TELA_MAX_BYTES = 400 * 1024;
