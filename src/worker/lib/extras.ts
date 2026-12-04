import { asaas, asaasConfigurado, gravarPagamento, type AsaasPagamento } from "./asaas";
import { hojeBrasilia, somaDias } from "./cobranca";
import { carregarPlanos, contaDoMes, mesBrasilia, SQL_NFCE_MES } from "./planos";

/**
 * NFC-e acima da franquia no mês anterior viram uma cobrança avulsa no Asaas (vence em 5 dias).
 * Uma por loja por mês: billing_extras guarda o mês antes de chamar o Asaas, e o que falhar
 * (payment_id NULL) é tentado de novo no dia seguinte.
 */
export async function cobrarNotasExtras(env: Env, agora = new Date()) {
	if (!asaasConfigurado(env)) return;
	await carregarPlanos(env.DB, true);
	const anterior = mesBrasilia(new Date(Date.parse(mesBrasilia(agora).de) - 86400e3)); // mês anterior
	const { results: lojas } = await env.DB.prepare(
		"SELECT id, plano, nfce_mes_custom FROM tenants WHERE ativo = 1 AND cobranca = 'ASSINANTE' AND asaas_customer_id IS NOT NULL",
	).all<{ id: string; plano: string; nfce_mes_custom: number | null }>();
	for (const l of lojas) {
		const n = await env.DB.prepare(SQL_NFCE_MES).bind(l.id, anterior.de, anterior.ate).first<{ n: number }>();
		const conta = contaDoMes(l.plano, n?.n ?? 0, l.nfce_mes_custom);
		if (conta.extras > 0) {
			await env.DB.prepare("INSERT OR IGNORE INTO billing_extras (tenant_id, mes, notas, valor_cent) VALUES (?1, ?2, ?3, ?4)")
				.bind(l.id, anterior.mes, conta.extras, conta.extrasCent)
				.run();
		}
	}
	const { results: pendentes } = await env.DB.prepare(
		`SELECT e.tenant_id, e.mes, e.notas, e.valor_cent, t.asaas_customer_id FROM billing_extras e JOIN tenants t ON t.id = e.tenant_id
		  WHERE e.payment_id IS NULL AND t.asaas_customer_id IS NOT NULL LIMIT 50`,
	).all<{ tenant_id: string; mes: string; notas: number; valor_cent: number; asaas_customer_id: string }>();
	for (const e of pendentes) {
		try {
			const [ano, mes] = e.mes.split("-");
			const p = await asaas<AsaasPagamento>(env, "POST", "/payments", {
				customer: e.asaas_customer_id, billingType: "UNDEFINED", value: e.valor_cent / 100, dueDate: somaDias(hojeBrasilia(agora), 5),
				description: `PDV SigaExpress - ${e.notas} NFC-e além da franquia em ${mes}/${ano}`, externalReference: `${e.tenant_id}:extras:${e.mes}`,
			});
			await env.DB.batch([
				env.DB.prepare("UPDATE billing_extras SET payment_id = ?3 WHERE tenant_id = ?1 AND mes = ?2").bind(e.tenant_id, e.mes, p.id),
				gravarPagamento(env.DB, e.tenant_id, p),
			]);
		} catch (err) {
			console.error("extras", e.tenant_id, e.mes, err);
		}
	}
}
