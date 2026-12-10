/**
 * Cota de NFC-e da loja: franquia do plano no mês + notas avulsas (pacotes por Pix ou cortesia).
 * - A franquia é usada primeiro e zera todo mês (horário de Brasília).
 * - Acabou a franquia: usa as notas avulsas que vencem primeiro (validade em dias, não zeram no mês).
 * - Sem franquia e sem avulsas: a próxima NFC-e de produção é bloqueada.
 * Só notas de PRODUÇÃO contam (Treino e homologação não têm valor fiscal).
 */
import { franquiaNfce, mesBrasilia } from "./planos";

/** Franquia usada no mês: notas de produção (NFC-e, NF-e e NFS-e) sem nota avulsa, inclusive as ainda em processamento. */
const SQL_FRANQUIA_USADA = `SELECT COUNT(*) AS n FROM notas_fiscais
  WHERE tenant_id = ?1 AND ambiente = 'PRODUCAO' AND credito_id IS NULL AND id <> ?4
    AND status IN ('AUTORIZADA','CANCELANDO','CANCELADA','CONTINGENCIA','PROCESSANDO')
    AND COALESCE(autorizado_em, criado_em) >= ?2 AND COALESCE(autorizado_em, criado_em) < ?3`;

const SQL_SALDO = `SELECT COALESCE(SUM(quantidade - usados), 0) AS n, MIN(expira_em) AS vence
  FROM nfce_creditos WHERE tenant_id = ?1 AND status = 'ATIVO' AND usados < quantidade AND expira_em > ?2`;

export interface Cota {
	franquia: number;
	usadas: number;
	/** Notas avulsas disponíveis (não vencidas). */
	saldo: number;
	/** Validade do lote que vence primeiro. */
	venceEm: string | null;
	/** Quantas NFC-e de produção a loja ainda pode emitir agora (0 no teste grátis). */
	disponivel: number;
	/** Loja no teste grátis: nota em produção só depois de assinar um plano. */
	emTeste: boolean;
}

export async function cotaNfce(db: D1Database, tenantId: string, excetoDoc = ""): Promise<Cota> {
	const { de, ate } = mesBrasilia();
	const agora = new Date().toISOString();
	const [t, u, s] = await Promise.all([
		db.prepare("SELECT plano, nfce_mes_custom, cobranca FROM tenants WHERE id = ?1").bind(tenantId).first<{ plano: string; nfce_mes_custom: number | null; cobranca: string | null }>(),
		db.prepare(SQL_FRANQUIA_USADA).bind(tenantId, de, ate, excetoDoc).first<{ n: number }>(),
		db.prepare(SQL_SALDO).bind(tenantId, agora).first<{ n: number; vence: string | null }>(),
	]);
	const franquia = franquiaNfce(t?.plano, t?.nfce_mes_custom);
	const usadas = u?.n ?? 0;
	const saldo = s?.n ?? 0;
	const emTeste = t?.cobranca === "TESTE";
	return { franquia, usadas, saldo, venceEm: s?.vence ?? null, disponivel: emTeste ? 0 : Math.max(franquia - usadas, 0) + saldo, emTeste };
}

/**
 * Na autorização de uma nota de produção: franquia ainda tem vaga → null; senão gasta 1 nota avulsa
 * (a que vence primeiro) e devolve o id do lote. Sem nenhuma (duas vendas ao mesmo tempo na última nota) → null.
 */
export async function consumirNota(db: D1Database, tenantId: string, docId: string): Promise<string | null> {
	const c = await cotaNfce(db, tenantId, docId);
	if (c.usadas < c.franquia) return null;
	return gastarAvulsa(db, tenantId);
}

/** Gasta 1 nota avulsa (o lote que vence primeiro). Sem nenhuma → null. */
async function gastarAvulsa(db: D1Database, tenantId: string): Promise<string | null> {
	const r = await db
		.prepare(
			`UPDATE nfce_creditos SET usados = usados + 1
			  WHERE id = (SELECT id FROM nfce_creditos WHERE tenant_id = ?1 AND status = 'ATIVO' AND usados < quantidade AND expira_em > ?2
			              ORDER BY expira_em, criado_em LIMIT 1)
			    AND usados < quantidade
			 RETURNING id`,
		)
		.bind(tenantId, new Date().toISOString())
		.first<{ id: string }>();
	return r?.id ?? null;
}

/** Gasta até `n` notas avulsas (notas de fornecedor do Compras além da franquia). Devolve quantas gastou. */
export async function gastarAvulsas(db: D1Database, tenantId: string, n: number): Promise<number> {
	let gastas = 0;
	while (gastas < n && (await gastarAvulsa(db, tenantId))) gastas++;
	return gastas;
}

/** Libera um lote pago (webhook do Asaas ou consulta da tela). Idempotente. */
export async function ativarLote(db: D1Database, tenantId: string, loteId: string) {
	const r = await db
		.prepare(
			`UPDATE nfce_creditos SET status = 'ATIVO', ativado_em = strftime('%Y-%m-%dT%H:%M:%fZ','now'),
			        expira_em = strftime('%Y-%m-%dT%H:%M:%fZ','now', '+' || validade_dias || ' days')
			  WHERE tenant_id = ?1 AND id = ?2 AND status = 'AGUARDANDO_PAGAMENTO'`,
		)
		.bind(tenantId, loteId)
		.run();
	return r.meta.changes > 0;
}

/** Teste grátis: só Treino e Homologação. */
export const MSG_TESTE_PRODUCAO =
	"Loja em teste grátis: notas fiscais em produção só depois de assinar um plano (engrenagem › Plano e adicionais). Durante o teste, use o modo Treino ou Homologação.";

/** Plano Grátis: sem nota fiscal; Treino e Homologação continuam para aprender e testar. */
export const MSG_GRATIS_PRODUCAO =
	"O Plano Grátis não emite nota fiscal. Para emitir NFC-e em produção, assine um plano em engrenagem › Plano e adicionais. Enquanto isso, use o modo Treino (notas fictícias).";

export const MSG_SEM_NOTAS =
	"As NFC-e do plano deste mês acabaram e não há notas avulsas: a venda ficou registrada como GERENCIAL (sem valor fiscal). O gerente compra mais notas em engrenagem › Plano e adicionais (Pix, liberação na hora); depois, emita a nota em Últimas vendas (F10) › Pendências › Converter em NFC-e.";

/** Referência do Asaas para a cobrança de um pacote (o webhook reconhece por ela). */
export const refPacote = (tenantId: string, loteId: string) => `${tenantId}:nfce:${loteId}`;
export function lerRefPacote(ref: string | null | undefined) {
	const m = /^([^:]+):nfce:([^:]+)$/.exec(ref ?? "");
	return m ? { tenantId: m[1], loteId: m[2] } : null;
}
