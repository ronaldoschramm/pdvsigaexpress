/**
 * IBS/CBS da reforma tributária na NFC-e (LC 214/2025; NT 2025.002-RTC e NT 2026.005),
 * no formato do grupo `itens[].impostos.ibsCbs` da DevNota.
 *
 * Quando o grupo é obrigatório (conforme a documentação da DevNota):
 * - Regime normal (CRT 3): desde 03/08/2026.
 * - Simples Nacional (CRT 1): a partir de 01/01/2027, com as alíquotas efetivas do DAS (gTribSN).
 * - MEI (CRT 4): não informa (o grupo seria ignorado).
 *
 * Alíquotas: com CST 000 + cClassTrib 000001 o emissor aplica as de referência do ano,
 * exceto a CBS a partir de 2027, que ainda não tem padrão e precisa vir da loja.
 */

export const INICIO_NORMAL = "2026-08-03";
export const INICIO_SIMPLES = "2027-01-01";

export interface PerfilIbsCbs {
	ibscbs_cst: string | null;
	ibscbs_cclasstrib: string | null;
	ibscbs_reducao_pct: number | null;
}

export interface LojaIbsCbs {
	regime: string; // MEI | SIMPLES | NORMAL
	ibs_simples_pct: number | null;
	cbs_simples_pct: number | null;
	cbs_pct: number | null;
	ibs_uf_pct: number | null;
	ibs_mun_pct: number | null;
}

export type GrupoIbsCbs = Record<string, unknown>;

/** Dia da emissão no horário de Brasília (AAAA-MM-DD). */
export const hojeBrasilia = (agora = new Date()) => new Date(agora.getTime() - 3 * 3600e3).toISOString().slice(0, 10);

export function validarClassificacao(cst: string, cclass: string): string | null {
	if (!/^\d{3}$/.test(cst)) return "CST do IBS/CBS deve ter 3 números (ex.: 000)";
	if (!/^\d{6}$/.test(cclass)) return "cClassTrib deve ter 6 números (ex.: 000001)";
	if (cclass.slice(0, 3) !== cst) return `cClassTrib ${cclass} não pertence ao CST ${cst} (os 3 primeiros números devem ser iguais ao CST)`;
	return null;
}

/**
 * Monta o grupo ibsCbs de um item, ou explica por que a nota seria rejeitada.
 * `null` = não enviar o grupo (MEI, ou Simples antes de 2027 sem alíquotas configuradas).
 */
export function grupoIbsCbs(
	loja: LojaIbsCbs,
	perfil: PerfilIbsCbs,
	dia: string,
): { grupo: GrupoIbsCbs | null } | { erro: string } {
	if (loja.regime === "MEI") return { grupo: null };

	const simples = loja.regime === "SIMPLES";
	const obrigatorio = dia >= (simples ? INICIO_SIMPLES : INICIO_NORMAL);
	const temAliqSimples = loja.ibs_simples_pct != null && loja.cbs_simples_pct != null;
	if (simples && !obrigatorio && !temAliqSimples) return { grupo: null };

	const cst = perfil.ibscbs_cst ?? "";
	const cclass = perfil.ibscbs_cclasstrib ?? "";
	if (!cst || !cclass) {
		return { erro: "Perfil fiscal sem CST/cClassTrib do IBS/CBS. Configure em Configurações › Reforma tributária." };
	}
	const invalido = validarClassificacao(cst, cclass);
	if (invalido) return { erro: `${invalido}. Corrija em Configurações › Reforma tributária.` };

	const grupo: GrupoIbsCbs = { situacaoTributaria: cst, classificacaoTributaria: cclass };

	if (simples) {
		// CRT 1: o IBS/CBS é pago no DAS; a nota informa as alíquotas efetivas (gTribSN).
		if (temAliqSimples) grupo.simplesNacional = { aliquotaIBS: loja.ibs_simples_pct, aliquotaCBS: loja.cbs_simples_pct };
		return { grupo };
	}

	// Regime normal
	if (loja.ibs_uf_pct != null) grupo.aliquotaIBSEstadual = loja.ibs_uf_pct;
	if (loja.ibs_mun_pct != null) grupo.aliquotaIBSMunicipal = loja.ibs_mun_pct;
	if (loja.cbs_pct != null) grupo.aliquotaCBS = loja.cbs_pct;
	else if (dia >= "2027-01-01") {
		return { erro: "A partir de 2027 a CBS não tem alíquota padrão: informe a alíquota da CBS em Configurações › Reforma tributária (peça ao contador)." };
	}
	const red = perfil.ibscbs_reducao_pct;
	if (red != null && red > 0) {
		grupo.percentualReducaoIBSEstadual = red;
		grupo.percentualReducaoIBSMunicipal = red;
		grupo.percentualReducaoCBS = red;
	}
	return { grupo };
}

/** Situação da loja para a tela de configurações: o que falta para emitir em 2027. */
export function prontidaoIbsCbs(
	loja: LojaIbsCbs & { pis_pct?: number | null; cofins_pct?: number | null },
	perfis: (PerfilIbsCbs & { nome: string; csosn_cst?: string; icms_pct?: number | null })[],
) {
	const pendencias: string[] = [];
	if (loja.regime === "MEI") return { aplicavel: false, pendencias };
	for (const p of perfis) {
		const e = !p.ibscbs_cst || !p.ibscbs_cclasstrib ? "sem CST/cClassTrib" : validarClassificacao(p.ibscbs_cst, p.ibscbs_cclasstrib);
		if (e) pendencias.push(`Perfil "${p.nome}": ${e}`);
	}
	if (loja.regime === "SIMPLES" && (loja.ibs_simples_pct == null || loja.cbs_simples_pct == null)) {
		pendencias.push("Informe as alíquotas efetivas do IBS e da CBS no DAS (a partir de 01/01/2027), ou configure o padrão no ambiente criptografado");
	}
	if (loja.regime === "NORMAL") {
		for (const p of perfis) {
			if (p.csosn_cst && /^\d{3}$/.test(p.csosn_cst)) pendencias.push(`Perfil "${p.nome}": usa CSOSN ${p.csosn_cst} do Simples; escolha o CST do ICMS`);
			else if (p.csosn_cst === "00" && p.icms_pct == null) pendencias.push(`Perfil "${p.nome}": CST 00 sem alíquota do ICMS`);
		}
		if (loja.pis_pct == null || loja.cofins_pct == null) pendencias.push("Informe as alíquotas do PIS e da COFINS (Presumido: 0,65% e 3%)");
		if (loja.cbs_pct == null) pendencias.push("Informe a alíquota da CBS (obrigatória a partir de 01/01/2027)");
	}
	return { aplicavel: true, pendencias };
}
