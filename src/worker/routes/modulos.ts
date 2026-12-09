import { Hono, type Context } from "hono";
import { HTTPException } from "hono/http-exception";
import { z } from "zod";
import type { AppEnv } from "../types";
import { requireGerente } from "../middleware/auth";
import { asaas, asaasConfigurado } from "../lib/asaas";
import { hojeBrasilia, somaDias } from "../lib/cobranca";
import { prepararFinanceiro } from "../lib/financeiro";
import { fimDoTeste, moduloLiberado, modulosDaLoja, type LinhaModulo } from "../lib/modulos";
import { MODULOS_DISPONIVEIS, NOME_MODULO, tabelaPlanos, type CodigoModulo } from "../lib/planos";
import { garantirClienteAsaas } from "./planos";

const moduloParam = (c: Context<AppEnv>): CodigoModulo => {
	const m = c.req.param("modulo")?.toUpperCase() as CodigoModulo;
	if (!MODULOS_DISPONIVEIS.includes(m)) throw new HTTPException(404, { message: "Adicional não encontrado" });
	return m;
};

const descricao = (m: CodigoModulo) => `PDV SigaExpress - adicional ${NOME_MODULO[m]}`;

/** Prepara os dados iniciais do módulo (contas e categorias do Financeiro). */
async function preparar(db: D1Database, tenantId: string, m: CodigoModulo) {
	if (m === "FINANCEIRO") await prepararFinanceiro(db, tenantId);
}

/** A busca automática de notas na SEFAZ só funciona junto com o Compras (a tela das notas fica nele). */
async function exigirDependencia(db: D1Database, tenantId: string, m: CodigoModulo) {
	if (m === "SEFAZ_AUTO" && !(await modulosDaLoja(db, tenantId)).includes("COMPRAS")) {
		throw new HTTPException(409, { message: `A ${NOME_MODULO[m]} funciona junto com o adicional Compras. Teste ou contrate o Compras primeiro.` });
	}
}

async function linha(db: D1Database, tenantId: string, m: CodigoModulo) {
	return db.prepare("SELECT modulo, status, teste_ate, asaas_subscription_id, valor_cent FROM tenant_modulos WHERE tenant_id = ?1 AND modulo = ?2").bind(tenantId, m).first<LinhaModulo>();
}

async function cancelarAssinatura(env: Env, assinatura: string | null) {
	if (assinatura && asaasConfigurado(env)) await asaas(env, "DELETE", `/subscriptions/${encodeURIComponent(assinatura)}`).catch((e) => console.error("cancelar assinatura do adicional", e));
}

const auditoria = (db: D1Database, tenantId: string, userId: string, acao: string, dados: unknown) =>
	db.prepare("INSERT INTO audit_log (tenant_id, id, user_id, acao, alvo, dados_json) VALUES (?1, ?2, ?3, ?4, ?1, ?5)").bind(tenantId, crypto.randomUUID(), userId, acao, JSON.stringify(dados));

/** Adicionais da loja (tela Meu plano). Montado em /api/tenant/modulos. */
export const modulosRoutes = new Hono<AppEnv>()
	.get("/", requireGerente, async (c) => {
		const tdb = c.get("tdb");
		const hoje = hojeBrasilia();
		const linhas = await tdb.all<LinhaModulo>("SELECT modulo, status, teste_ate, asaas_subscription_id, valor_cent FROM tenant_modulos WHERE tenant_id = ?1");
		// Notas: antes de contratar, avisa se a loja não emite pela ACBr ou se a cidade não tem NFS-e
		const avisos: Record<string, string[]> = { NOTAS: [], SEFAZ_AUTO: [] };
		if (!linhas.some((x) => x.modulo === "COMPRAS" && moduloLiberado(x, hoje))) avisos.SEFAZ_AUTO.push("Funciona junto com o adicional Compras: teste ou contrate o Compras primeiro.");
		const t = await tdb.tenant<{ ambiente: string; emissor: string | null; municipio: string | null }>("ambiente, emissor, municipio");
		if (t && t.ambiente !== "SANDBOX" && t.emissor !== "ACBR") {
			avisos.NOTAS.push("Esta loja emite por outro emissor: a NF-e e a NFS-e só funcionam pelo ambiente criptografado. Fale com o suporte antes de contratar.");
		} else if (t) {
			const cidade = await c.env.TENANT.get(c.env.TENANT.idFromName(tdb.tenantId)).cidadeNfse(tdb.tenantId).catch(() => null);
			if (cidade?.atendida === false) avisos.NOTAS.push(`NFS-e (nota de serviço) ainda não disponível em ${t.municipio || "sua cidade"}. A NF-e funciona normalmente.`);
		}
		return c.json({
			cobrancaConfigurada: asaasConfigurado(c.env),
			modulos: MODULOS_DISPONIVEIS.map((m) => {
				const l = linhas.find((x) => x.modulo === m);
				return {
					modulo: m,
					nome: NOME_MODULO[m],
					...tabelaPlanos().modulos[m],
					status: l?.status ?? null,
					testeAte: l?.teste_ate ?? null,
					liberado: l ? moduloLiberado(l, hoje) : false,
					// o teste grátis vale uma vez por loja
					podeTestar: !l,
					avisos: avisos[m] ?? [],
				};
			}),
		});
	})

	/** Teste grátis (uma vez por loja). */
	.post("/:modulo/experimentar", requireGerente, async (c) => {
		const m = moduloParam(c);
		const { tenantId, userId, nome } = c.get("auth");
		await exigirDependencia(c.env.DB, tenantId, m);
		if (await linha(c.env.DB, tenantId, m)) throw new HTTPException(409, { message: `O teste grátis do ${NOME_MODULO[m]} já foi usado nesta loja. Contrate para continuar.` });
		const ate = fimDoTeste(m);
		await c.env.DB.batch([
			c.env.DB.prepare("INSERT INTO tenant_modulos (tenant_id, modulo, status, teste_ate) VALUES (?1, ?2, 'TESTE', ?3)").bind(tenantId, m, ate),
			auditoria(c.env.DB, tenantId, userId, "MODULO_TESTE", { modulo: m, ate, por: nome }),
		]);
		await preparar(c.env.DB, tenantId, m);
		return c.json({ ok: true, testeAte: ate });
	})

	/**
	 * Contrata: assinatura mensal própria no Asaas (separada da do plano), vencendo no dia seguinte
	 * ao fim do teste (ou hoje, se o teste já acabou ou não houve).
	 */
	.post("/:modulo/contratar", requireGerente, async (c) => {
		const m = moduloParam(c);
		const { tenantId, userId, nome } = c.get("auth");
		if (!asaasConfigurado(c.env)) throw new HTTPException(409, { message: "A cobrança da plataforma não está configurada. Fale com o suporte." });
		const atual = await linha(c.env.DB, tenantId, m);
		if (atual?.status === "ATIVO" || atual?.status === "CORTESIA") throw new HTTPException(409, { message: `O ${NOME_MODULO[m]} já está contratado.` });
		await exigirDependencia(c.env.DB, tenantId, m);
		const t = await c.env.DB.prepare("SELECT cnpj, razao_social, telefone, asaas_customer_id FROM tenants WHERE id = ?1").bind(tenantId).first<{
			cnpj: string; razao_social: string; telefone: string | null; asaas_customer_id: string | null;
		}>();
		if (!t) throw new HTTPException(404, { message: "Loja não encontrada" });
		const hoje = hojeBrasilia();
		const vence = atual?.status === "TESTE" && atual.teste_ate && atual.teste_ate >= hoje ? somaDias(atual.teste_ate, 1) : hoje;
		const valorCent = tabelaPlanos().modulos[m].precoCent;
		const cliente = await garantirClienteAsaas(c.env, tenantId, t, userId);
		const sub = await asaas<{ id: string }>(c.env, "POST", "/subscriptions", {
			customer: cliente, billingType: "UNDEFINED", value: valorCent / 100, nextDueDate: vence, cycle: "MONTHLY",
			description: descricao(m), externalReference: `${tenantId}:modulo:${m}`,
		});
		await c.env.DB.batch([
			c.env.DB.prepare(
				`INSERT INTO tenant_modulos (tenant_id, modulo, status, asaas_subscription_id, valor_cent) VALUES (?1, ?2, 'ATIVO', ?3, ?4)
				 ON CONFLICT(tenant_id, modulo) DO UPDATE SET status = 'ATIVO', asaas_subscription_id = ?3, valor_cent = ?4, atualizado_em = strftime('%Y-%m-%dT%H:%M:%fZ','now')`,
			).bind(tenantId, m, sub.id, valorCent),
			auditoria(c.env.DB, tenantId, userId, "MODULO_CONTRATADO", { modulo: m, assinatura: sub.id, valorCent, vence, por: nome }),
		]);
		await preparar(c.env.DB, tenantId, m);
		return c.json({ ok: true, primeiroVencimento: vence });
	})

	/** Cancela: para de cobrar e esconde o módulo. Os dados ficam guardados (voltam se contratar de novo). */
	.post("/:modulo/cancelar", requireGerente, async (c) => {
		const m = moduloParam(c);
		const { tenantId, userId, nome } = c.get("auth");
		const atual = await linha(c.env.DB, tenantId, m);
		if (!atual || atual.status === "CANCELADO") return c.json({ ok: true });
		if (atual.status === "CORTESIA") throw new HTTPException(409, { message: "Este adicional foi liberado pela administração. Fale com o suporte para desligar." });
		await cancelarAssinatura(c.env, atual.asaas_subscription_id);
		await c.env.DB.batch([
			c.env.DB.prepare("UPDATE tenant_modulos SET status = 'CANCELADO', atualizado_em = strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE tenant_id = ?1 AND modulo = ?2").bind(tenantId, m),
			auditoria(c.env.DB, tenantId, userId, "MODULO_CANCELADO", { modulo: m, por: nome }),
		]);
		return c.json({ ok: true });
	});

/**
 * Administração: liga um adicional como cortesia, dá (ou estende) um teste, ou desliga.
 * Montado em /api/admin/lojas/:id/modulos (o adminRoutes já exige administrador).
 */
export const adminModulos = new Hono<AppEnv>().put("/:modulo", async (c) => {
	const m = moduloParam(c);
	const id = c.req.param("id")!;
	const d = z
		.object({ acao: z.enum(["CORTESIA", "TESTE", "DESLIGAR"]), dias: z.number().int().min(1).max(365).optional(), cancelarAssinatura: z.boolean().optional() })
		.parse(await c.req.json());
	const t = await c.env.DB.prepare("SELECT 1 FROM tenants WHERE id = ?1").bind(id).first();
	if (!t) throw new HTTPException(404, { message: "Loja não encontrada" });
	const atual = await linha(c.env.DB, id, m);
	const { userId, nome } = c.get("auth");
	if (d.acao === "DESLIGAR") {
		await cancelarAssinatura(c.env, atual?.asaas_subscription_id ?? null);
		await c.env.DB.batch([
			c.env.DB.prepare("UPDATE tenant_modulos SET status = 'CANCELADO', atualizado_em = strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE tenant_id = ?1 AND modulo = ?2").bind(id, m),
			auditoria(c.env.DB, id, userId, "MODULO_DESLIGADO_ADMIN", { modulo: m, por: nome }),
		]);
		return c.json({ ok: true });
	}
	if (atual?.status === "ATIVO") {
		// Pago → cortesia/teste: só confirmando; a assinatura do adicional no Asaas é cancelada
		if (!d.cancelarAssinatura) throw new HTTPException(409, { message: "A loja já paga este adicional: confirme o cancelamento da assinatura dele para liberar como cortesia ou teste." });
		if (atual.asaas_subscription_id && asaasConfigurado(c.env)) await asaas(c.env, "DELETE", `/subscriptions/${encodeURIComponent(atual.asaas_subscription_id)}`);
		await c.env.DB.prepare("UPDATE tenant_modulos SET asaas_subscription_id = NULL WHERE tenant_id = ?1 AND modulo = ?2").bind(id, m).run();
	}
	const ate = d.acao === "TESTE" ? somaDias(hojeBrasilia(), (d.dias ?? tabelaPlanos().modulos[m].testeDias) - 1) : null;
	await c.env.DB.batch([
		c.env.DB.prepare(
			`INSERT INTO tenant_modulos (tenant_id, modulo, status, teste_ate) VALUES (?1, ?2, ?3, ?4)
			 ON CONFLICT(tenant_id, modulo) DO UPDATE SET status = ?3, teste_ate = ?4, atualizado_em = strftime('%Y-%m-%dT%H:%M:%fZ','now')`,
		).bind(id, m, d.acao, ate),
		auditoria(c.env.DB, id, userId, `MODULO_${d.acao}_ADMIN`, { modulo: m, ate, por: nome }),
	]);
	await preparar(c.env.DB, id, m);
	return c.json({ ok: true, testeAte: ate });
});

