/**
 * Regras da cobrança dos planos: teste grátis, carência e bloqueio.
 * Funções puras (sem D1/Asaas) para poder testar.
 */

export const TESTE_DIAS = 14;
/** Dias depois do vencimento em que a loja ainda usa normalmente. */
export const CARENCIA_DIAS = 5;

export type Cobranca = "TESTE" | "ASSINANTE" | "ISENTA" | "GRATIS";
export type Estado = "GRATIS" | "ISENTA" | "TESTE" | "TESTE_ACABOU" | "EM_DIA" | "ATRASADA" | "BLOQUEADA";

/** Data de hoje em Brasília (AAAA-MM-DD). */
export const hojeBrasilia = (agora = new Date()) => new Date(agora.getTime() - 3 * 3600e3).toISOString().slice(0, 10);

export function somaDias(data: string, dias: number) {
	const d = new Date(`${data}T12:00:00Z`);
	d.setUTCDate(d.getUTCDate() + dias);
	return d.toISOString().slice(0, 10);
}

const diasEntre = (de: string, ate: string) => Math.round((Date.parse(`${ate}T12:00:00Z`) - Date.parse(`${de}T12:00:00Z`)) / 86400e3);

export interface Situacao {
	estado: Estado;
	bloqueado: boolean;
	/** Último dia do teste grátis (quando houver). */
	testeAte: string | null;
	diasTeste: number | null;
	/** Vencimento da cobrança em atraso mais antiga. */
	atrasoDesde: string | null;
	/** Dia em que a loja será bloqueada se não pagar. */
	bloqueiaEm: string | null;
}

/**
 * @param atrasoDesde vencimento mais antigo entre as cobranças vencidas e não pagas (NULL = em dia)
 */
export function situacao(cobranca: string | null, testeAte: string | null, atrasoDesde: string | null, hoje = hojeBrasilia()): Situacao {
	const base = { testeAte, diasTeste: null as number | null, atrasoDesde: null as string | null, bloqueiaEm: null as string | null };
	if (cobranca === "ISENTA") return { ...base, estado: "ISENTA", bloqueado: false, testeAte: null };
	// Plano Grátis: sem mensalidade, nunca bloqueia por cobrança
	if (cobranca === "GRATIS") return { ...base, estado: "GRATIS", bloqueado: false, testeAte: null };
	const diasTeste = testeAte ? diasEntre(hoje, testeAte) + 1 : null; // inclui o dia de hoje
	if (cobranca !== "ASSINANTE") {
		if (testeAte && hoje <= testeAte) return { ...base, estado: "TESTE", bloqueado: false, diasTeste };
		return { ...base, estado: "TESTE_ACABOU", bloqueado: true, diasTeste: 0 };
	}
	const emTeste = testeAte && hoje <= testeAte ? diasTeste : null;
	if (!atrasoDesde) return { ...base, estado: "EM_DIA", bloqueado: false, diasTeste: emTeste };
	const bloqueiaEm = somaDias(atrasoDesde, CARENCIA_DIAS + 1);
	const bloqueado = hoje >= bloqueiaEm;
	return { ...base, estado: bloqueado ? "BLOQUEADA" : "ATRASADA", bloqueado, diasTeste: emTeste, atrasoDesde, bloqueiaEm };
}

/** Primeira data com o dia do mês `dia` (1 a 28) a partir de `de`, inclusive. */
export function proximoDia(dia: number, de: string) {
	const [a, m, d] = de.split("-").map(Number);
	const alvo = new Date(Date.UTC(a, m - 1 + (d > dia ? 1 : 0), dia, 12));
	return alvo.toISOString().slice(0, 10);
}

/**
 * Primeiro vencimento da assinatura: o dia seguinte ao fim do teste (ou hoje, se o teste já acabou).
 * Com dia fixo, o primeiro dia fixo a partir daí.
 */
export function primeiroVencimento(testeAte: string | null, hoje = hojeBrasilia(), diaFixo: number | null = null) {
	const base = testeAte && testeAte >= hoje ? somaDias(testeAte, 1) : hoje;
	return diaFixo ? proximoDia(diaFixo, base) : base;
}

/** Status do Asaas que significam "pago". Um evento atrasado não pode desfazer o pagamento. */
export const PAGO = ["RECEIVED", "CONFIRMED", "RECEIVED_IN_CASH", "DUNNING_RECEIVED"];

/**
 * SQL do vencimento mais antigo em atraso (?1 = loja, ?2 = hoje).
 * PENDING já vencida também conta: não depende do webhook de "vencida" chegar.
 */
export const SQL_ATRASO = `SELECT MIN(vencimento) AS desde FROM billing_payments
  WHERE tenant_id = ?1 AND (status = 'OVERDUE' OR (status = 'PENDING' AND vencimento < ?2))`;

/** Compara o token do webhook sem vazar tempo. */
export function tokenConfere(recebido: string | undefined, esperado: string | undefined) {
	if (!recebido || !esperado || recebido.length !== esperado.length) return false;
	let d = 0;
	for (let i = 0; i < esperado.length; i++) d |= recebido.charCodeAt(i) ^ esperado.charCodeAt(i);
	return d === 0;
}
