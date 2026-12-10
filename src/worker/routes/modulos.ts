import { Hono, type Context } from "hono";
import { HTTPException } from "hono/http-exception";
import { z } from "zod";
import type { AppEnv } from "../types";
import { requireGerente } from "../middleware/auth";
import { asaas, asaasConfigurado } from "../lib/asaas";
import { hojeBrasilia, somaDias } from "../lib/cobranca";
import { prepararFinanceiro } from "../lib/financeiro";
import { fimDoTeste, moduloLiberado, type LinhaModulo } from "../lib/modulos";
import { CODIGOS_MODULO, MAX_USUARIOS_ADICIONAIS, MODULO_USUARIOS, MODULOS_DISPONIVEIS, NOME_MODULO, limiteUsuarios, modulosDoPlano, planoDe, tabelaPlanos, type CodigoModulo } from "../lib/planos";
import { garantirClienteAsaas } from "./planos";

/** `todos`: a administração também mexe em módulos fora de venda (ex.: OS antiga, hoje no pacote de Notas). */
const moduloParam = (c: Context<AppEnv>, todos = false): CodigoModulo => {
	const m = c.req.param("modulo")?.toUpperCase() as CodigoModulo;
	if (!(todos ? CODIGOS_MODULO : MODULOS_DISPONIVEIS).includes(m)) throw new HTTPException(404, { message: "Adicional não encontrado" });
	return m;
};

const descricao = (m: CodigoModulo, quantidade = 1) =>
	m === MODULO_USUARIOS ? `PDV SigaExpress - ${quantidade} usuário(s) adicional(is)` : `PDV SigaExpress - adicional ${NOME_MODULO[m]}`;

/** Prepara os dados iniciais do módulo (contas e categorias do Financeiro). */
async function preparar(db: D1Database, tenantId: string, m: CodigoModulo) {
	if (m === "FINANCEIRO") await prepararFinanceiro(db, tenantId);
}

async function linha(db: D1Database, tenantId: string, m: CodigoModulo) {
	return db.prepare("SELECT modulo, status, teste_ate, asaas_subscription_id, valor_cent, quantidade FROM tenant_modulos WHERE tenant_id = ?1 AND modulo = ?2").bind(tenantId, m).first<LinhaModulo>();
}

async function cancelarAssinatura(env: Env, assinatura: string | null) {
	if (assinatura && asaasConfigurado(env)) await asaas(env, "DELETE", `/subscriptions/${encodeURIComponent(assinatura)}`).catch((e) => console.error("cancelar assinatura do adicional", e));
}

/**
 * A loja entrou num plano que traz adicionais (ex.: Loja Completa): os que ela pagava à parte ou testava
 * são encerrados (assinatura do adicional cancelada no Asaas, para não cobrar duas vezes) e os dados
 * iniciais são preparados. Cortesia fica como está. Ao sair do plano, eles ficam desligados.
 */
export async function incluirModulosDoPlano(env: Env, tenantId: string, plano: string, userId: string, nome: string) {
	const inclui = modulosDoPlano(plano);
	if (!inclui.length) return;
	const db = env.DB;
	for (const m of inclui) {
		const atual = await linha(db, tenantId, m);
		if (atual && (atual.status === "ATIVO" || atual.status === "TESTE")) {
			await cancelarAssinatura(env, atual.asaas_subscription_id);
			await db.batch([
				db.prepare("UPDATE tenant_modulos SET status = 'CANCELADO', asaas_subscription_id = NULL, atualizado_em = strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE tenant_id = ?1 AND modulo = ?2").bind(tenantId, m),
				auditoria(db, tenantId, userId, "MODULO_INCLUIDO_NO_PLANO", { modulo: m, plano, antes: atual.status, assinaturaCancelada: atual.asaas_subscription_id, por: nome }),
			]);
		}
		await preparar(db, tenantId, m);
	}
}

/** Recusa testar ou contratar à parte um adicional que já vem no plano da loja. */
async function recusarSeIncluso(db: D1Database, tenantId: string, m: CodigoModulo) {
	const t = await db.prepare("SELECT plano FROM tenants WHERE id = ?1").bind(tenantId).first<{ plano: string | null }>();
	if (modulosDoPlano(t?.plano).includes(m)) throw new HTTPException(409, { message: `O ${NOME_MODULO[m]} já vem no seu plano ${planoDe(t?.plano).nome}.` });
}

/**
 * Usuário adicional: recusa deixar a loja com menos vagas do que usuários ativos
 * (ao diminuir a quantidade ou cancelar). `adicionais` é a quantidade que vai valer.
 */
async function conferirVagas(db: D1Database, tenantId: string, adicionais: number) {
	const t = await db.prepare("SELECT plano, usuarios_custom FROM tenants WHERE id = ?1").bind(tenantId).first<{ plano: string | null; usuarios_custom: number | null }>();
	const ativos = (await db.prepare("SELECT COUNT(*) AS n FROM users WHERE tenant_id = ?1 AND ativo = 1 AND vinculo_user_id IS NULL").bind(tenantId).first<{ n: number }>())?.n ?? 0;
	const limite = limiteUsuarios(t?.plano, t?.usuarios_custom, adicionais);
	if (ativos > limite) {
		throw new HTTPException(409, { message: `A loja tem ${ativos} usuários ativos e ficaria com ${limite} vagas. Desative ${ativos - limite} usuário(s) em Operadores antes.` });
	}
}

/** Quantidade pedida: só o Usuário adicional aceita mais de 1. */
async function lerQuantidade(c: Context<AppEnv>, m: CodigoModulo) {
	if (m !== MODULO_USUARIOS) return 1;
	const b = await c.req.json().catch(() => ({}));
	return z
		.object({ quantidade: z.number().int().min(1, "Pelo menos 1 usuário").max(MAX_USUARIOS_ADICIONAIS, `No máximo ${MAX_USUARIOS_ADICIONAIS} usuários adicionais`).default(1) })
		.parse(b ?? {}).quantidade;
}

const auditoria = (db: D1Database, tenantId: string, userId: string, acao: string, dados: unknown) =>
	db.prepare("INSERT INTO audit_log (tenant_id, id, user_id, acao, alvo, dados_json) VALUES (?1, ?2, ?3, ?4, ?1, ?5)").bind(tenantId, crypto.randomUUID(), userId, acao, JSON.stringify(dados));

/** Adicionais da loja (tela Meu plano). Montado em /api/tenant/modulos. */
export const modulosRoutes = new Hono<AppEnv>()
	.get("/", requireGerente, async (c) => {
		const tdb = c.get("tdb");
		const hoje = hojeBrasilia();
		const linhas = await tdb.all<LinhaModulo>("SELECT modulo, status, teste_ate, asaas_subscription_id, valor_cent, quantidade FROM tenant_modulos WHERE tenant_id = ?1");
		const planoLoja = (await tdb.tenant<{ plano: string | null }>("plano"))?.plano ?? null;
		const doPlano = modulosDoPlano(planoLoja);
		// Notas: antes de contratar, avisa se a loja não emite pela ACBr ou se a cidade não tem NFS-e
		const avisos: Record<string, string[]> = { NOTAS: [] };
		const t = await tdb.tenant<{ ambiente: string; emissor: string | null; municipio: string | null }>("ambiente, emissor, municipio");
		if (t && t.ambiente !== "SANDBOX" && t.emissor !== "ACBR") {
			avisos.NOTAS.push("Esta loja emite por outro emissor: a NF-e e a NFS-e só funcionam pelo ambiente criptografado (a Ordem de serviço funciona normalmente). Fale com o suporte antes de contratar.");
		} else if (t) {
			const cidade = await c.env.TENANT.get(c.env.TENANT.idFromName(tdb.tenantId)).cidadeNfse(tdb.tenantId).catch(() => null);
			if (cidade?.atendida === false) avisos.NOTAS.push(`NFS-e (nota de serviço) ainda não disponível em ${t.municipio || "sua cidade"}. A NF-e funciona normalmente.`);
		}
		return c.json({
			cobrancaConfigurada: asaasConfigurado(c.env),
			modulos: MODULOS_DISPONIVEIS.map((m) => {
				const l = linhas.find((x) => x.modulo === m);
				const incluso = doPlano.includes(m);
				return {
					modulo: m,
					nome: NOME_MODULO[m],
					...tabelaPlanos().modulos[m],
					status: l?.status ?? null,
					testeAte: l?.teste_ate ?? null,
					liberado: incluso || (l ? moduloLiberado(l, hoje) : false),
					/** Vem dentro do plano da loja (combo): sem contratar, testar nem cancelar à parte. */
					incluso,
					planoNome: incluso ? planoDe(planoLoja).nome : null,
					// o teste grátis vale uma vez por loja (o Usuário adicional não tem teste)
					podeTestar: !l && !incluso && tabelaPlanos().modulos[m].testeDias > 0,
					/** Usuário adicional: quantos a loja contratou (nos outros, 1). */
					quantidade: l?.quantidade ?? 1,
					porQuantidade: m === MODULO_USUARIOS,
					avisos: avisos[m] ?? [],
				};
			}),
		});
	})

	/** Teste grátis (uma vez por loja). */
	.post("/:modulo/experimentar", requireGerente, async (c) => {
		const m = moduloParam(c);
		const { tenantId, userId, nome } = c.get("auth");
		await recusarSeIncluso(c.env.DB, tenantId, m);
		if (tabelaPlanos().modulos[m].testeDias <= 0) throw new HTTPException(409, { message: `O ${NOME_MODULO[m]} não tem teste grátis: contrate quando precisar.` });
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
		await recusarSeIncluso(c.env.DB, tenantId, m);
		const atual = await linha(c.env.DB, tenantId, m);
		if (atual?.status === "ATIVO" || atual?.status === "CORTESIA") throw new HTTPException(409, { message: `O ${NOME_MODULO[m]} já está contratado.` });
		const t = await c.env.DB.prepare("SELECT cnpj, razao_social, telefone, asaas_customer_id FROM tenants WHERE id = ?1").bind(tenantId).first<{
			cnpj: string; razao_social: string; telefone: string | null; asaas_customer_id: string | null;
		}>();
		if (!t) throw new HTTPException(404, { message: "Loja não encontrada" });
		const hoje = hojeBrasilia();
		const vence = atual?.status === "TESTE" && atual.teste_ate && atual.teste_ate >= hoje ? somaDias(atual.teste_ate, 1) : hoje;
		const quantidade = await lerQuantidade(c, m);
		const valorCent = tabelaPlanos().modulos[m].precoCent * quantidade;
		const cliente = await garantirClienteAsaas(c.env, tenantId, t, userId);
		const sub = await asaas<{ id: string }>(c.env, "POST", "/subscriptions", {
			customer: cliente, billingType: "UNDEFINED", value: valorCent / 100, nextDueDate: vence, cycle: "MONTHLY",
			description: descricao(m, quantidade), externalReference: `${tenantId}:modulo:${m}`,
		});
		await c.env.DB.batch([
			c.env.DB.prepare(
				`INSERT INTO tenant_modulos (tenant_id, modulo, status, asaas_subscription_id, valor_cent, quantidade) VALUES (?1, ?2, 'ATIVO', ?3, ?4, ?5)
				 ON CONFLICT(tenant_id, modulo) DO UPDATE SET status = 'ATIVO', asaas_subscription_id = ?3, valor_cent = ?4, quantidade = ?5, atualizado_em = strftime('%Y-%m-%dT%H:%M:%fZ','now')`,
			).bind(tenantId, m, sub.id, valorCent, quantidade),
			auditoria(c.env.DB, tenantId, userId, "MODULO_CONTRATADO", { modulo: m, assinatura: sub.id, valorCent, quantidade, vence, por: nome }),
		]);
		await preparar(c.env.DB, tenantId, m);
		return c.json({ ok: true, primeiroVencimento: vence });
	})

	/**
	 * Usuário adicional: muda a quantidade contratada. A assinatura no Asaas passa ao valor novo,
	 * inclusive a mensalidade em aberto. Para diminuir, a loja precisa caber nas vagas que sobram.
	 */
	.post("/:modulo/quantidade", requireGerente, async (c) => {
		const m = moduloParam(c);
		if (m !== MODULO_USUARIOS) throw new HTTPException(404, { message: "Adicional não encontrado" });
		const { tenantId, userId, nome } = c.get("auth");
		const atual = await linha(c.env.DB, tenantId, m);
		if (atual?.status !== "ATIVO") throw new HTTPException(409, { message: "Contrate o Usuário adicional primeiro." });
		const quantidade = await lerQuantidade(c, m);
		const antes = atual.quantidade ?? 1;
		if (quantidade === antes) return c.json({ ok: true, quantidade });
		if (quantidade < antes) await conferirVagas(c.env.DB, tenantId, quantidade);
		const valorCent = tabelaPlanos().modulos[m].precoCent * quantidade;
		if (atual.asaas_subscription_id) {
			await asaas(c.env, "PUT", `/subscriptions/${encodeURIComponent(atual.asaas_subscription_id)}`, { value: valorCent / 100, description: descricao(m, quantidade), updatePendingPayments: true });
		}
		await c.env.DB.batch([
			c.env.DB.prepare("UPDATE tenant_modulos SET quantidade = ?3, valor_cent = ?4, atualizado_em = strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE tenant_id = ?1 AND modulo = ?2").bind(tenantId, m, quantidade, valorCent),
			auditoria(c.env.DB, tenantId, userId, "MODULO_QUANTIDADE", { modulo: m, de: antes, para: quantidade, valorCent, por: nome }),
		]);
		return c.json({ ok: true, quantidade, valorCent });
	})

	/** Cancela: para de cobrar e esconde o módulo. Os dados ficam guardados (voltam se contratar de novo). */
	.post("/:modulo/cancelar", requireGerente, async (c) => {
		const m = moduloParam(c);
		const { tenantId, userId, nome } = c.get("auth");
		const atual = await linha(c.env.DB, tenantId, m);
		if (!atual || atual.status === "CANCELADO") return c.json({ ok: true });
		if (atual.status === "CORTESIA") throw new HTTPException(409, { message: "Este adicional foi liberado pela administração. Fale com o suporte para desligar." });
		if (m === MODULO_USUARIOS) await conferirVagas(c.env.DB, tenantId, 0);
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
	const m = moduloParam(c, true);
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

