/**
 * Planos do PDV SigaExpress. Para mudar preço, usuários ou franquia, mude só esta tabela.
 * Notas do modo Treino e de Homologação não contam (não têm valor fiscal).
 */
export const PLANOS = {
	BASICO: { nome: "Básico", precoCent: 900, usuarios: 2, nfceMes: 0, descricao: "Cupom gerencial ilimitado. Não emite NFC-e." },
	ESSENCIAL: { nome: "Essencial", precoCent: 2900, usuarios: 3, nfceMes: 20, descricao: "20 NFC-e por mês e cupom gerencial ilimitado." },
	PRATA: { nome: "Prata", precoCent: 7900, usuarios: 6, nfceMes: 100, descricao: "100 NFC-e por mês e cupom gerencial ilimitado." },
} as const;

export type CodigoPlano = keyof typeof PLANOS;
export const CODIGOS_PLANO = Object.keys(PLANOS) as CodigoPlano[];

/** Cada NFC-e acima da franquia do mês. */
export const NOTA_EXTRA_CENT = 69;

export const codigoPlano = (p: string | null | undefined): CodigoPlano => (p && p in PLANOS ? (p as CodigoPlano) : "BASICO");
export const planoDe = (p: string | null | undefined) => PLANOS[codigoPlano(p)];

/** Plano sem NFC-e: só bloqueia fora do modo Treino (no Treino as notas são fictícias). */
export const emiteNfce = (plano: string | null | undefined, ambiente: string) => ambiente === "SANDBOX" || planoDe(plano).nfceMes > 0;

/** Mês corrente no horário de Brasília (AAAA-MM) e seu intervalo em UTC. */
export function mesBrasilia(agora = new Date()) {
	const br = new Date(agora.getTime() - 3 * 3600e3);
	const ano = br.getUTCFullYear();
	const mes = br.getUTCMonth();
	const iso = (a: number, m: number) => new Date(Date.UTC(a, m, 1, 3)).toISOString();
	return { mes: `${ano}-${String(mes + 1).padStart(2, "0")}`, de: iso(ano, mes), ate: iso(ano, mes + 1) };
}

/** Conta do mês: franquia, notas extras e valor. */
export function contaDoMes(plano: string | null | undefined, nfce: number) {
	const p = planoDe(plano);
	const extras = Math.max(nfce - p.nfceMes, 0);
	const extrasCent = extras * NOTA_EXTRA_CENT;
	return { extras, extrasCent, totalCent: p.precoCent + extrasCent };
}

/** SQL das NFC-e de produção autorizadas no intervalo (cancelada depois também conta: foi emitida). */
export const SQL_NFCE_MES = `SELECT COUNT(*) AS n FROM fiscal_docs
  WHERE tenant_id = ?1 AND ambiente = 'PRODUCAO' AND status IN ('AUTORIZADA','CANCELANDO','CANCELADA')
    AND autorizado_em >= ?2 AND autorizado_em < ?3`;
