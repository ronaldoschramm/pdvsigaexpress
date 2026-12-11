import { Hono, type Context } from "hono";
import { HTTPException } from "hono/http-exception";
import { z } from "zod";
import { INTERVALO_HORAS, INTERVALOS } from "../lib/sefaz-dist";
import type { AppEnv } from "../types";
import { requireGerente } from "../middleware/auth";
import { carregarPlanos, modulosDoPlano, CODIGOS_MODULO, CODIGOS_PLANO, MODULOS_DISPONIVEIS, NOME_MODULO, type CodigoModulo, PLANO_GRATIS, codigoPlano, contaDoMes, franquiaNfce, limiteUsuarios, resumoPlano, definirTabela, mesBrasilia, mesclarTabela, planoDe, SQL_NFCE_MES, tabelaPlanos, type CodigoPlano, type TabelaPlanos } from "../lib/planos";
import { hojeBrasilia, primeiroVencimento, proximoDia, situacao, somaDias, SQL_ATRASO, TESTE_DIAS, CARENCIA_DIAS } from "../lib/cobranca";
import { asaas, asaasConfigurado, gravarPagamento, sincronizarAssinatura, type AsaasPagamento } from "../lib/asaas";
import { cotaNfce, lerRefPacote } from "../lib/cota-nfce";
import { incluirModulosDoPlano } from "./modulos";
import { SQL_USUARIOS_ADICIONAIS, usuariosAdicionais } from "../lib/modulos";

/** Situação da cobrança da loja da sessão (teste, em dia, atrasada, bloqueada). */
export async function situacaoDaLoja(c: Context<AppEnv>) {
	const tdb = c.get("tdb");
	const hoje = hojeBrasilia();
	const [t, a] = await Promise.all([
		tdb.tenant<{ cobranca: string; teste_ate: string | null }>("cobranca, teste_ate"),
		tdb.first<{ desde: string | null }>(SQL_ATRASO, hoje),
	]);
	const s = situacao(t?.cobranca ?? "TESTE", t?.teste_ate ?? null, a?.desde ?? null, hoje);
	// sem Asaas configurado não há como pagar: ninguém é bloqueado
	return asaasConfigurado(c.env) ? s : { ...s, bloqueado: false };
}

type LojaCobranca = {
	cnpj: string; razao_social: string; telefone: string | null; plano: string; cobranca: string; teste_ate: string | null;
	asaas_customer_id: string | null; asaas_subscription_id: string | null; dia_vencimento: number | null; usuarios_custom?: number | null;
};

/** Troca o sufixo de regime do nome do perfil fiscal ("Revenda — Simples Nacional" → "Revenda — Regime Normal"). */
const renomear = (nome: string, regime: string) => {
	const base = nome.replace(/\s+—\s+(Simples Nacional|MEI|Regime Normal)$/, "");
	return base === nome ? nome : `${base} — ${regime}`;
};

const descricaoPlano = (p: CodigoPlano) => `PDV SigaExpress - plano ${planoDe(p).nome}`;

/**
 * Administradores da plataforma (quem muda o plano das lojas): e-mails no secret ADMIN_EMAILS,
 * separados por vírgula. Sem o secret, ninguém é administrador.
 */
export async function ehAdmin(c: Context<AppEnv>) {
	const lista = ((c.env as { ADMIN_EMAILS?: string }).ADMIN_EMAILS ?? "")
		.split(",")
		.map((e) => e.trim().toLowerCase())
		.filter(Boolean);
	if (!lista.length) return false;
	const u = await c.get("tdb").first<{ email: string | null }>("SELECT email FROM users WHERE tenant_id = ?1 AND id = ?2", c.get("auth").userId);
	return !!u?.email && lista.includes(u.email.toLowerCase());
}

const catalogo = () => ({ planos: CODIGOS_PLANO.map((codigo) => ({ codigo, ...planoDe(codigo), resumo: resumoPlano(planoDe(codigo).nfceMes, codigo), inclui: modulosDoPlano(codigo) })), notaExtraCent: tabelaPlanos().notaExtraCent });

/**
 * Assina (ou troca) o plano da loja no Asaas. Usado pelo gerente (tela Plano) e pelo administrador (aba Lojas).
 * 1ª vez: cria o cliente e a assinatura mensal, vencendo depois do teste (ou no dia fixo da loja).
 * Já assinante: muda o valor da assinatura, inclusive da mensalidade em aberto.
 * Todo SQL aqui filtra pela loja `tenantId` (o administrador age em outra loja que não a da sessão).
 */
/** Assinantes cuja assinatura no Asaas tem valor diferente do preço atual do plano (ou ainda não conferido). */
async function listarDesatualizadas(db: D1Database, t: TabelaPlanos) {
	const { results } = await db
		.prepare(
			`SELECT id, COALESCE(nome_fantasia, razao_social) AS nome, plano, asaas_subscription_id, assinatura_valor_cent FROM tenants
			  WHERE ativo = 1 AND cobranca = 'ASSINANTE' AND asaas_subscription_id IS NOT NULL ORDER BY criado_em DESC`,
		)
		.all<{ id: string; nome: string; plano: string; asaas_subscription_id: string; assinatura_valor_cent: number | null }>();
	return results.filter((l) => l.assinatura_valor_cent !== t.planos[codigoPlano(l.plano)].precoCent);
}

async function assinaturasDesatualizadas(db: D1Database, t: TabelaPlanos) {
	const l = await listarDesatualizadas(db, t);
	return { desatualizadas: l.length, naoConferidas: l.filter((x) => x.assinatura_valor_cent === null).length };
}

/** Cliente da loja no Asaas (cria na 1ª cobrança: assinatura ou pacote de notas). */
export async function garantirClienteAsaas(
	env: Env,
	tenantId: string,
	t: { cnpj: string; razao_social: string; telefone: string | null; asaas_customer_id: string | null },
	emailUserId?: string,
) {
	if (t.asaas_customer_id) return t.asaas_customer_id;
	const db = env.DB;
	// e-mail de cobrança: quem pediu, ou (pelo administrador) o gerente mais antigo da loja
	const g = emailUserId
		? await db.prepare("SELECT COALESCE(u.email, o.email) AS email FROM users u LEFT JOIN users o ON o.id = u.vinculo_user_id WHERE u.tenant_id = ?1 AND u.id = ?2").bind(tenantId, emailUserId).first<{ email: string | null }>()
		: await db
				.prepare("SELECT COALESCE(u.email, o.email) AS email FROM users u LEFT JOIN users o ON o.id = u.vinculo_user_id WHERE u.tenant_id = ?1 AND u.papel = 'GERENTE' AND u.ativo = 1 AND COALESCE(u.email, o.email) IS NOT NULL ORDER BY u.criado_em LIMIT 1")
				.bind(tenantId)
				.first<{ email: string | null }>();
	const novo = await asaas<{ id: string }>(env, "POST", "/customers", {
		name: t.razao_social, cpfCnpj: t.cnpj, email: g?.email ?? undefined, mobilePhone: t.telefone || undefined, externalReference: tenantId,
	});
	// grava já: se a cobrança falhar, a próxima tentativa reaproveita o cliente (o Asaas aceita duplicados)
	await db.prepare("UPDATE tenants SET asaas_customer_id = ?2 WHERE id = ?1").bind(tenantId, novo.id).run();
	return novo.id;
}

/** Recusa a troca se a loja tem mais usuários ativos do que o plano novo permite. */
async function conferirUsuarios(db: D1Database, tenantId: string, plano: CodigoPlano, custom: number | null | undefined) {
	const [ativos, adicionais] = await Promise.all([
		db.prepare("SELECT COUNT(*) AS n FROM users WHERE tenant_id = ?1 AND ativo = 1 AND vinculo_user_id IS NULL").bind(tenantId).first<{ n: number }>(),
		usuariosAdicionais(db, tenantId),
	]);
	const limite = limiteUsuarios(plano, custom, adicionais);
	if ((ativos?.n ?? 0) > limite) {
		const com = adicionais ? ` (com ${adicionais} usuário(s) adicional(is))` : "";
		throw new HTTPException(409, { message: `O plano ${planoDe(plano).nome}${com} permite ${limite} usuários e a loja tem ${ativos?.n} ativos. Desative usuários em Operadores ou contrate usuários adicionais antes de trocar.` });
	}
}

export async function assinarLoja(env: Env, tenantId: string, plano: CodigoPlano, quem: { userId: string; nome: string; emailUserId?: string; admin?: boolean }) {
	const db = env.DB;
	const t = await db
		.prepare("SELECT cnpj, razao_social, telefone, plano, cobranca, teste_ate, asaas_customer_id, asaas_subscription_id, dia_vencimento, usuarios_custom FROM tenants WHERE id = ?1")
		.bind(tenantId)
		.first<LojaCobranca>();
	if (!t) throw new HTTPException(404, { message: "Loja não encontrada" });
	if (t.cobranca === "ISENTA") throw new HTTPException(409, { message: quem.admin ? "Loja isenta: dê um período de teste antes de assinar." : "O plano desta loja é definido pela administração da plataforma." });
	if ((t.cobranca === "ASSINANTE" || t.cobranca === "GRATIS") && codigoPlano(t.plano) === plano) throw new HTTPException(409, { message: "A loja já está neste plano." });
	if (plano === PLANO_GRATIS) return mudarParaGratis(env, tenantId, t, quem);
	await conferirUsuarios(db, tenantId, plano, t.usuarios_custom);
	const valorCent = planoDe(plano).precoCent;
	const valor = valorCent / 100;

	const cliente = await garantirClienteAsaas(env, tenantId, t, quem.emailUserId);

	let assinatura = t.asaas_subscription_id;
	if (!assinatura) {
		const sub = await asaas<{ id: string }>(env, "POST", "/subscriptions", {
			customer: cliente, billingType: "UNDEFINED", value: valor, nextDueDate: primeiroVencimento(t.teste_ate, hojeBrasilia(), t.dia_vencimento), cycle: "MONTHLY",
			description: descricaoPlano(plano), externalReference: tenantId,
		});
		assinatura = sub.id;
	} else {
		await asaas(env, "PUT", `/subscriptions/${encodeURIComponent(assinatura)}`, { value: valor, description: descricaoPlano(plano), updatePendingPayments: true });
	}
	await db.batch([
		db.prepare("UPDATE tenants SET plano = ?2, cobranca = 'ASSINANTE', asaas_subscription_id = ?3, assinatura_valor_cent = ?4 WHERE id = ?1").bind(tenantId, plano, assinatura, valorCent),
		db.prepare("INSERT INTO audit_log (tenant_id, id, user_id, acao, alvo, dados_json) VALUES (?1, ?2, ?3, 'PLANO_ALTERADO', ?1, ?4)").bind(
			tenantId, crypto.randomUUID(), quem.userId, JSON.stringify({ plano, de: t.plano, por: quem.nome, admin: !!quem.admin, assinatura }),
		),
	]);
	await incluirModulosDoPlano(env, tenantId, plano, quem.userId, quem.nome);
	await sincronizarAssinatura(env, tenantId, assinatura).catch((e) => console.error("sincronizar após assinar", e));
}

/**
 * Plano Grátis: sem mensalidade e sem NFC-e. Assinante em dia tem a assinatura cancelada no Asaas
 * (o Asaas remove junto as mensalidades ainda não pagas). Com mensalidade vencida, precisa pagar antes.
 */
async function mudarParaGratis(env: Env, tenantId: string, t: LojaCobranca, quem: { userId: string; nome: string; admin?: boolean }) {
	const db = env.DB;
	const atraso = t.cobranca === "ASSINANTE" ? await db.prepare(SQL_ATRASO).bind(tenantId, hojeBrasilia()).first<{ desde: string | null }>() : null;
	if (atraso?.desde) throw new HTTPException(409, { message: "Há mensalidade vencida. Pague a mensalidade em aberto antes de mudar para o Plano Grátis." });
	await conferirUsuarios(db, tenantId, PLANO_GRATIS, t.usuarios_custom);
	if (t.cobranca === "ASSINANTE") {
		if (t.asaas_subscription_id) await asaas(env, "DELETE", `/subscriptions/${encodeURIComponent(t.asaas_subscription_id)}`);
	}
	await db.batch([
		db.prepare("UPDATE tenants SET plano = 'GRATIS', cobranca = 'GRATIS', asaas_subscription_id = NULL, assinatura_valor_cent = NULL WHERE id = ?1").bind(tenantId),
		db.prepare("UPDATE billing_payments SET status = 'DELETED' WHERE tenant_id = ?1 AND status = 'PENDING' AND ?2 = 1").bind(tenantId, t.asaas_subscription_id ? 1 : 0),
		db.prepare("INSERT INTO audit_log (tenant_id, id, user_id, acao, alvo, dados_json) VALUES (?1, ?2, ?3, 'PLANO_ALTERADO', ?1, ?4)").bind(
			tenantId, crypto.randomUUID(), quem.userId, JSON.stringify({ plano: "GRATIS", de: t.plano, por: quem.nome, admin: !!quem.admin, assinaturaCancelada: t.asaas_subscription_id }),
		),
	]);
}

/** Plano da loja e uso do mês (tela engrenagem › Plano e adicionais). */
export const planoRoutes = new Hono<AppEnv>().get("/", requireGerente, async (c) => {
	const tdb = c.get("tdb");
	const { mes, de, ate } = mesBrasilia();
	const t = await tdb.tenant<{ plano: string; dia_vencimento: number | null; nfce_mes_custom: number | null; usuarios_custom: number | null }>(
		"plano, dia_vencimento, nfce_mes_custom, usuarios_custom",
	);
	const [nfce, usuarios, adicionais] = await Promise.all([
		tdb.first<{ n: number }>(SQL_NFCE_MES, de, ate),
		tdb.first<{ n: number }>("SELECT COUNT(*) AS n FROM users WHERE tenant_id = ?1 AND ativo = 1 AND vinculo_user_id IS NULL"),
		tdb.first<{ n: number }>(SQL_USUARIOS_ADICIONAIS),
	]);
	const plano = codigoPlano(t?.plano);
	const [sit, pagamentos] = await Promise.all([
		situacaoDaLoja(c),
		tdb.all("SELECT id, descricao, valor_cent, vencimento, status, link, pago_em FROM billing_payments WHERE tenant_id = ?1 AND status <> 'DELETED' ORDER BY vencimento DESC LIMIT 12"),
	]);
	return c.json({
		plano, ...catalogo(), nfceMes: franquiaNfce(plano, t?.nfce_mes_custom), nfcePersonalizada: t?.nfce_mes_custom != null,
		usuariosMax: limiteUsuarios(plano, t?.usuarios_custom, adicionais?.n ?? 0), usuariosPersonalizado: t?.usuarios_custom != null, usuariosAdicionais: adicionais?.n ?? 0,
		uso: { mes, nfce: nfce?.n ?? 0, usuarios: usuarios?.n ?? 0 }, conta: contaDoMes(plano, nfce?.n ?? 0, t?.nfce_mes_custom),
		cobranca: { ...sit, diaVencimento: t?.dia_vencimento ?? null, carenciaDias: CARENCIA_DIAS, testeDias: TESTE_DIAS, configurada: asaasConfigurado(c.env), pagamentos },
	});
})
	/**
	 * Assina (ou troca) o plano. 1ª vez: cria o cliente e a assinatura mensal no Asaas, vencendo no dia
	 * seguinte ao fim do teste. Já assinante: muda o valor da assinatura (inclusive a cobrança em aberto).
	 */
	.post("/assinar", requireGerente, async (c) => {
		const { plano } = z.object({ plano: z.enum(CODIGOS_PLANO as [CodigoPlano, ...CodigoPlano[]]) }).parse(await c.req.json());
		const { tenantId, userId, nome } = c.get("auth");
		await assinarLoja(c.env, tenantId, plano, { userId, nome, emailUserId: userId });
		return c.json({ ok: true, plano });
	})

	/** "Já paguei": busca no Asaas a situação das cobranças (não depende do webhook). */
	.post("/sincronizar", requireGerente, async (c) => {
		const t = await c.get("tdb").tenant<LojaCobranca>("asaas_subscription_id, asaas_customer_id");
		if (t?.asaas_subscription_id) await sincronizarAssinatura(c.env, c.get("auth").tenantId, t.asaas_subscription_id);
		// assinaturas dos adicionais (Financeiro…)
		for (const m of await c.get("tdb").all<{ s: string }>("SELECT asaas_subscription_id AS s FROM tenant_modulos WHERE tenant_id = ?1 AND status = 'ATIVO' AND asaas_subscription_id IS NOT NULL")) {
			await sincronizarAssinatura(c.env, c.get("auth").tenantId, m.s);
		}
		if (t?.asaas_customer_id) {
			// cobranças avulsas (notas extras) desta loja
			const r = await asaas<{ data: AsaasPagamento[] }>(c.env, "GET", `/payments?customer=${encodeURIComponent(t.asaas_customer_id)}&limit=20`);
			const avulsas = (r.data ?? []).filter((p) => !p.subscription && !lerRefPacote(p.externalReference));
			if (avulsas.length) await c.env.DB.batch(avulsas.map((p) => gravarPagamento(c.env.DB, c.get("auth").tenantId, p)));
		}
		return c.json({ ok: true, cobranca: await situacaoDaLoja(c) });
	});

/**
 * Administração da plataforma: todas as lojas. Único lugar que lê o D1 sem filtro de loja,
 * por isso exige administrador (ADMIN_EMAILS).
 */
export const adminRoutes = new Hono<AppEnv>()
	.use("/*", async (c, next) => {
		if (!(await ehAdmin(c))) throw new HTTPException(403, { message: "Apenas administrador da plataforma" });
		await next();
	})
	.get("/lojas", async (c) => {
		const { mes, de, ate } = mesBrasilia();
		const { results } = await c.env.DB.prepare(
			`SELECT t.id, t.cnpj, t.razao_social, t.nome_fantasia, t.uf, t.plano, t.cortesia_motivo, t.nfce_mes_custom, t.usuarios_custom, t.sefaz_dist_intervalo, t.pix_auto_liberado,
			        EXISTS (SELECT 1 FROM fin_integracoes i WHERE i.tenant_id = t.id AND i.provedor = 'ASAAS' AND i.ativo = 1) AS asaas_ligado, t.ambiente, t.emissor, t.regime, t.regime_normal, t.criado_em, t.cobranca, t.teste_ate, t.dia_vencimento,
			        (SELECT MIN(b.vencimento) FROM billing_payments b WHERE b.tenant_id = t.id
			            AND (b.status = 'OVERDUE' OR (b.status = 'PENDING' AND b.vencimento < ?3))) AS atraso,
			        (SELECT COUNT(*) FROM users u WHERE u.tenant_id = t.id AND u.ativo = 1 AND u.vinculo_user_id IS NULL) AS usuarios,
			        (SELECT COALESCE(SUM(a.quantidade), 0) FROM tenant_modulos a WHERE a.tenant_id = t.id AND a.modulo = 'USUARIOS' AND a.status IN ('ATIVO','CORTESIA')) AS usuarios_adicionais,
			        (SELECT COUNT(*) FROM notas_fiscais f WHERE f.tenant_id = t.id AND f.ambiente = 'PRODUCAO'
			            AND f.status IN ('AUTORIZADA','CANCELANDO','CANCELADA') AND f.credito_id IS NULL AND f.autorizado_em >= ?1 AND f.autorizado_em < ?2) AS nfce,
			        (SELECT COALESCE(SUM(k.quantidade - k.usados), 0) FROM nfce_creditos k WHERE k.tenant_id = t.id AND k.status = 'ATIVO'
			            AND k.usados < k.quantidade AND k.expira_em > strftime('%Y-%m-%dT%H:%M:%fZ','now')) AS avulsas,
			        (SELECT MAX(s.criado_em) FROM sales s WHERE s.tenant_id = t.id) AS ultima_venda,
			        (SELECT json_group_array(json_object('modulo', m.modulo, 'status', m.status, 'teste_ate', m.teste_ate)) FROM tenant_modulos m WHERE m.tenant_id = t.id) AS modulos_json
			   FROM tenants t WHERE t.ativo = 1 ORDER BY t.criado_em DESC`,
		)
			.bind(de, ate, hojeBrasilia())
			.all<{ id: string; plano: string; nfce_mes_custom: number | null; usuarios_custom: number | null; usuarios_adicionais: number; nfce: number; cobranca: string; teste_ate: string | null; atraso: string | null }>();
		const lojas = results.map((l) => ({
			...l, plano: codigoPlano(l.plano), nfceMes: franquiaNfce(l.plano, l.nfce_mes_custom), usuariosMax: limiteUsuarios(l.plano, l.usuarios_custom, l.usuarios_adicionais), conta: contaDoMes(l.plano, l.nfce, l.nfce_mes_custom), situacao: situacao(l.cobranca, l.teste_ate, l.atraso),
			modulos: JSON.parse((l as { modulos_json?: string }).modulos_json ?? "[]") as { modulo: string; status: string; teste_ate: string | null }[],
		}));
		// lojas em cortesia (isentas) não entram no total a receber
		return c.json({ mes, ...catalogo(), lojas, totalCent: lojas.reduce((a, l) => a + (l.cobranca === "ISENTA" ? 0 : l.conta.totalCent), 0) });
	})
	/**
	 * Plano da loja escolhido pelo administrador.
	 * - assinante: troca o plano e a assinatura no Asaas acompanha;
	 * - em teste com `assinar: true`: assina pela loja no Asaas (o cliente recebe a fatura);
	 * - em teste sem `assinar`, ou isenta: só libera os recursos do plano, sem cobrança.
	 */
	.put("/lojas/:id/plano", async (c) => {
		const { plano, assinar } = z
			.object({ plano: z.enum(CODIGOS_PLANO as [CodigoPlano, ...CodigoPlano[]]), assinar: z.boolean().default(false) })
			.parse(await c.req.json());
		const id = c.req.param("id");
		const t = await c.env.DB.prepare("SELECT cobranca FROM tenants WHERE id = ?1").bind(id).first<{ cobranca: string }>();
		if (!t) throw new HTTPException(404, { message: "Loja não encontrada" });
		if (t.cobranca === "ASSINANTE" || assinar || (plano === PLANO_GRATIS && t.cobranca !== "ISENTA")) {
			await assinarLoja(c.env, id, plano, { userId: c.get("auth").userId, nome: c.get("auth").nome, admin: true });
			return c.json({ ok: true, assinou: true });
		}
		// loja no Grátis: o administrador libera o plano pago em teste de 14 dias, sem cobrança (depois a loja assina)
		if (t.cobranca === "GRATIS") await c.env.DB.prepare("UPDATE tenants SET plano = ?2, cobranca = 'TESTE', teste_ate = ?3 WHERE id = ?1").bind(id, plano, somaDias(hojeBrasilia(), TESTE_DIAS - 1)).run();
		else await c.env.DB.prepare("UPDATE tenants SET plano = ?2 WHERE id = ?1").bind(id, plano).run();
		await incluirModulosDoPlano(c.env, id, plano, c.get("auth").userId, c.get("auth").nome);
		// registro na auditoria da PRÓPRIA loja alterada (quem mudou e para qual plano)
		await c.env.DB.prepare("INSERT INTO audit_log (tenant_id, id, user_id, acao, alvo, dados_json) VALUES (?1, ?2, ?3, 'PLANO_ALTERADO', ?1, ?4)")
			.bind(id, crypto.randomUUID(), c.get("auth").userId, JSON.stringify({ plano, por: c.get("auth").nome }))
			.run();
		return c.json({ ok: true });
	})
	/**
	 * Emissor da NFC-e da loja (DevNota ou ACBr API). Vale para as próximas notas; as já emitidas
	 * continuam sendo canceladas e consultadas no emissor que as emitiu. A loja precisa refazer o
	 * Cadastro fiscal e enviar o certificado no emissor novo antes de emitir fora do modo treino.
	 */
	.put("/lojas/:id/emissor", async (c) => {
		const { emissor } = z.object({ emissor: z.enum(["DEVNOTA", "ACBR"]) }).parse(await c.req.json());
		const id = c.req.param("id");
		const t = await c.env.DB.prepare("SELECT emissor FROM tenants WHERE id = ?1").bind(id).first<{ emissor: string }>();
		if (!t) throw new HTTPException(404, { message: "Loja não encontrada" });
		if (t.emissor === emissor) return c.json({ ok: true });
		await c.env.DB.batch([
			// o certificado fica no emissor: no emissor novo a loja ainda não enviou nenhum
			c.env.DB.prepare("UPDATE tenants SET emissor = ?2, certificado_validade = NULL, csc_configurado = 0 WHERE id = ?1").bind(id, emissor),
			c.env.DB.prepare("INSERT INTO audit_log (tenant_id, id, user_id, acao, alvo, dados_json) VALUES (?1, ?2, ?3, 'EMISSOR_ALTERADO', ?1, ?4)").bind(
				id, crypto.randomUUID(), c.get("auth").userId, JSON.stringify({ de: t.emissor, para: emissor, por: c.get("auth").nome }),
			),
		]);
		return c.json({ ok: true });
	})
	/**
	 * Regime tributário da loja (correção do cadastro: ex.: empresa excluída do Simples).
	 * Converte os perfis fiscais para o regime novo (CSOSN ⇄ CST e PIS/COFINS), com o mesmo id,
	 * para os produtos continuarem ligados a eles. O contador revisa depois (alíquota do ICMS no CST 00).
	 * A loja precisa salvar de novo o Cadastro fiscal (o emissor guarda o regime da empresa).
	 */
	.put("/lojas/:id/regime", async (c) => {
		const d = z
			.object({ regime: z.enum(["MEI", "SIMPLES", "NORMAL"]), regimeNormal: z.enum(["PRESUMIDO", "REAL"]).nullable().optional() })
			.refine((x) => x.regime !== "NORMAL" || x.regimeNormal, { message: "Informe se é Lucro Presumido ou Lucro Real" })
			.parse(await c.req.json());
		const id = c.req.param("id");
		const t = await c.env.DB.prepare("SELECT regime, regime_normal FROM tenants WHERE id = ?1").bind(id).first<{ regime: string; regime_normal: string | null }>();
		if (!t) throw new HTTPException(404, { message: "Loja não encontrada" });
		const normal = d.regime === "NORMAL";
		const regimeNormal = normal ? d.regimeNormal! : null;
		if (t.regime === d.regime && t.regime_normal === regimeNormal) return c.json({ ok: true, perfis: 0 });
		const [pis, cofins] = regimeNormal === "PRESUMIDO" ? [0.65, 3] : regimeNormal === "REAL" ? [1.65, 7.6] : [null, null];
		const nomeRegime = { MEI: "MEI", SIMPLES: "Simples Nacional", NORMAL: "Regime Normal" }[d.regime];

		const { results: perfis } = await c.env.DB.prepare("SELECT id, nome, csosn_cst, pis_cofins_cst FROM fiscal_profiles WHERE tenant_id = ?1")
			.bind(id).all<{ id: string; nome: string; csosn_cst: string; pis_cofins_cst: string }>();
		const eraNormal = t.regime === "NORMAL";
		const stmts = perfis.flatMap((p) => {
			if (eraNormal === normal) {
				// MEI ⇄ Simples: mesmos CSOSN, só o nome muda
				return [c.env.DB.prepare("UPDATE fiscal_profiles SET nome = ?3 WHERE tenant_id = ?1 AND id = ?2").bind(id, p.id, renomear(p.nome, nomeRegime))];
			}
			const icms = normal
				? (["500", "201", "202", "203"].includes(p.csosn_cst) ? "60" : ["300", "400"].includes(p.csosn_cst) ? "40" : "00")
				: (["60", "10", "30", "70"].includes(p.csosn_cst) ? "500" : ["40", "41", "50"].includes(p.csosn_cst) ? "300" : "102");
			// PIS/COFINS: 49 (Simples) ⇄ 01 (tributável); CST não tributados (04–09) ficam
			const pc = normal ? (p.pis_cofins_cst === "49" ? "01" : p.pis_cofins_cst) : ["01", "02"].includes(p.pis_cofins_cst) ? "49" : p.pis_cofins_cst;
			return [
				c.env.DB.prepare("UPDATE fiscal_profiles SET nome = ?3, csosn_cst = ?4, pis_cofins_cst = ?5, icms_pct = NULL WHERE tenant_id = ?1 AND id = ?2")
					.bind(id, p.id, renomear(p.nome, nomeRegime), icms, pc),
			];
		});
		await c.env.DB.batch([
			c.env.DB.prepare("UPDATE tenants SET regime = ?2, regime_normal = ?3, pis_pct = ?4, cofins_pct = ?5 WHERE id = ?1").bind(id, d.regime, regimeNormal, pis, cofins),
			...stmts,
			c.env.DB.prepare("INSERT INTO audit_log (tenant_id, id, user_id, acao, alvo, dados_json) VALUES (?1, ?2, ?3, 'REGIME_ALTERADO', ?1, ?4)").bind(
				id, crypto.randomUUID(), c.get("auth").userId,
				JSON.stringify({ de: t.regime, deNormal: t.regime_normal, para: d.regime, paraNormal: regimeNormal, perfis: perfis.length, por: c.get("auth").nome }),
			),
		]);
		return c.json({ ok: true, perfis: perfis.length });
	})
	/** Notas avulsas da loja (saldo e lotes), para a tela Lojas. */
	.get("/lojas/:id/nfce-creditos", async (c) => {
		const id = c.req.param("id");
		const t = await c.env.DB.prepare("SELECT plano FROM tenants WHERE id = ?1").bind(id).first<{ plano: string }>();
		if (!t) throw new HTTPException(404, { message: "Loja não encontrada" });
		await carregarPlanos(c.env.DB);
		const { results } = await c.env.DB.prepare(
			`SELECT id, origem, quantidade, usados, valor_cent, status, validade_dias, expira_em, criado_em, criado_por, observacao
			   FROM nfce_creditos WHERE tenant_id = ?1 AND status <> 'AGUARDANDO_PAGAMENTO' ORDER BY criado_em DESC LIMIT 30`,
		).bind(id).all();
		return c.json({ cota: await cotaNfce(c.env.DB, id), lotes: results, validadeDias: tabelaPlanos().validadeCreditosDias });
	})
	/** Cortesia: notas avulsas liberadas na hora, sem cobrança. */
	.post("/lojas/:id/nfce-cortesia", async (c) => {
		const d = z
			.object({
				quantidade: z.number().int().min(1, "Quantidade mínima: 1 nota").max(10_000),
				validadeDias: z.number().int().min(1).max(3650).optional(),
				observacao: z.string().trim().max(200).optional(),
			})
			.parse(await c.req.json());
		const id = c.req.param("id");
		const t = await c.env.DB.prepare("SELECT plano FROM tenants WHERE id = ?1").bind(id).first<{ plano: string }>();
		if (!t) throw new HTTPException(404, { message: "Loja não encontrada" });
		await carregarPlanos(c.env.DB);
		const dias = d.validadeDias ?? tabelaPlanos().validadeCreditosDias;
		const loteId = crypto.randomUUID();
		const { userId, nome } = c.get("auth");
		await c.env.DB.batch([
			c.env.DB.prepare(
				`INSERT INTO nfce_creditos (tenant_id, id, origem, quantidade, valor_cent, status, validade_dias, expira_em, ativado_em, criado_por, observacao)
				 VALUES (?1, ?2, 'CORTESIA', ?3, 0, 'ATIVO', ?4, strftime('%Y-%m-%dT%H:%M:%fZ','now', '+' || ?4 || ' days'), strftime('%Y-%m-%dT%H:%M:%fZ','now'), ?5, ?6)`,
			).bind(id, loteId, d.quantidade, dias, nome, d.observacao || null),
			c.env.DB.prepare("INSERT INTO audit_log (tenant_id, id, user_id, acao, alvo, dados_json) VALUES (?1, ?2, ?3, 'NFCE_CORTESIA', ?4, ?5)").bind(
				id, crypto.randomUUID(), userId, loteId, JSON.stringify({ quantidade: d.quantidade, validadeDias: dias, observacao: d.observacao ?? null, por: nome }),
			),
		]);
		return c.json({ ok: true, id: loteId, cota: await cotaNfce(c.env.DB, id) }, 201);
	})
	/** Franquia mensal de NFC-e só desta loja (null = volta à do plano). Vale já para o mês corrente. */
	.put("/lojas/:id/nfce-franquia", async (c) => {
		const { nfceMes } = z.object({ nfceMes: z.number().int().min(0).max(100_000).nullable() }).parse(await c.req.json());
		const id = c.req.param("id");
		const t = await c.env.DB.prepare("SELECT plano, nfce_mes_custom FROM tenants WHERE id = ?1").bind(id).first<{ plano: string; nfce_mes_custom: number | null }>();
		if (!t) throw new HTTPException(404, { message: "Loja não encontrada" });
		await carregarPlanos(c.env.DB);
		await c.env.DB.batch([
			c.env.DB.prepare("UPDATE tenants SET nfce_mes_custom = ?2 WHERE id = ?1").bind(id, nfceMes),
			c.env.DB.prepare("INSERT INTO audit_log (tenant_id, id, user_id, acao, alvo, dados_json) VALUES (?1, ?2, ?3, 'NFCE_FRANQUIA_ALTERADA', ?1, ?4)").bind(
				id, crypto.randomUUID(), c.get("auth").userId,
				JSON.stringify({ de: t.nfce_mes_custom, para: nfceMes, doPlano: planoDe(t.plano).nfceMes, por: c.get("auth").nome }),
			),
		]);
		return c.json({ ok: true, cota: await cotaNfce(c.env.DB, id) });
	})
	/**
	 * Intervalo da busca automática de notas na SEFAZ desta loja (vem com o Compras contratado). Só a administração muda.
	 * 0 = o padrão (24 h). A próxima busca passa a contar do novo intervalo, desde a última busca e nunca no passado.
	 */
	.put("/lojas/:id/sefaz-intervalo", async (c) => {
		const { horas } = z.object({ horas: z.number().int().refine((h) => (INTERVALOS as readonly number[]).includes(h), "Intervalo de busca inválido") }).parse(await c.req.json());
		const id = c.req.param("id");
		const t = await c.env.DB.prepare("SELECT sefaz_dist_intervalo, sefaz_dist_ultima FROM tenants WHERE id = ?1").bind(id).first<{ sefaz_dist_intervalo: number; sefaz_dist_ultima: string | null }>();
		if (!t) throw new HTTPException(404, { message: "Loja não encontrada" });
		const efetivas = horas || INTERVALO_HORAS;
		const base = t.sefaz_dist_ultima ? Date.parse(t.sefaz_dist_ultima) : Date.now();
		const proxima = new Date(Math.max(base + efetivas * 3600e3, Date.now())).toISOString();
		await c.env.DB.batch([
			c.env.DB.prepare("UPDATE tenants SET sefaz_dist_intervalo = ?2, sefaz_dist_proxima = CASE WHEN sefaz_dist_ativo = 1 THEN ?3 ELSE sefaz_dist_proxima END WHERE id = ?1").bind(id, horas, proxima),
			c.env.DB.prepare("INSERT INTO audit_log (tenant_id, id, user_id, acao, alvo, dados_json) VALUES (?1, ?2, ?3, 'SEFAZ_INTERVALO_ALTERADO', ?1, ?4)").bind(
				id, crypto.randomUUID(), c.get("auth").userId, JSON.stringify({ de: t.sefaz_dist_intervalo, para: horas, por: c.get("auth").nome }),
			),
		]);
		return c.json({ ok: true });
	})
	/** Pix com confirmação automática: só a administração libera (a loja depois liga o Asaas dela). */
	.put("/lojas/:id/pix-auto", async (c) => {
		const { liberado } = z.object({ liberado: z.boolean() }).parse(await c.req.json());
		const id = c.req.param("id");
		const r = await c.env.DB.prepare("UPDATE tenants SET pix_auto_liberado = ?2 WHERE id = ?1").bind(id, liberado ? 1 : 0).run();
		if (!r.meta.changes) throw new HTTPException(404, { message: "Loja não encontrada" });
		await c.env.DB.prepare("INSERT INTO audit_log (tenant_id, id, user_id, acao, alvo, dados_json) VALUES (?1, ?2, ?3, 'PIX_AUTO_LIBERADO', ?1, ?4)")
			.bind(id, crypto.randomUUID(), c.get("auth").userId, JSON.stringify({ liberado, por: c.get("auth").nome }))
			.run();
		return c.json({ ok: true });
	})
	/** Limite de usuários ativos só desta loja (null = volta ao do plano). Não muda o preço. */
	.put("/lojas/:id/usuarios", async (c) => {
		const { usuarios } = z.object({ usuarios: z.number().int().min(1, "Pelo menos 1 usuário").max(100).nullable() }).parse(await c.req.json());
		const id = c.req.param("id");
		const t = await c.env.DB.prepare("SELECT plano, usuarios_custom FROM tenants WHERE id = ?1").bind(id).first<{ plano: string; usuarios_custom: number | null }>();
		if (!t) throw new HTTPException(404, { message: "Loja não encontrada" });
		await carregarPlanos(c.env.DB);
		const ativos = await c.env.DB.prepare("SELECT COUNT(*) AS n FROM users WHERE tenant_id = ?1 AND ativo = 1 AND vinculo_user_id IS NULL").bind(id).first<{ n: number }>();
		await c.env.DB.batch([
			c.env.DB.prepare("UPDATE tenants SET usuarios_custom = ?2 WHERE id = ?1").bind(id, usuarios),
			c.env.DB.prepare("INSERT INTO audit_log (tenant_id, id, user_id, acao, alvo, dados_json) VALUES (?1, ?2, ?3, 'USUARIOS_LIMITE_ALTERADO', ?1, ?4)").bind(
				id, crypto.randomUUID(), c.get("auth").userId,
				JSON.stringify({ de: t.usuarios_custom, para: usuarios, doPlano: planoDe(t.plano).usuarios, por: c.get("auth").nome }),
			),
		]);
		return c.json({ ok: true, limite: limiteUsuarios(t.plano, usuarios, await usuariosAdicionais(c.env.DB, id)), ativos: ativos?.n ?? 0 });
	})
	/**
	 * Saldo de notas avulsas desta loja definido direto (para mais ou para menos).
	 * Para mais: lote de AJUSTE com a diferença (validade padrão ou a informada). Para menos: tira dos lotes
	 * que vencem por último (as notas já usadas continuam registradas).
	 */
	.put("/lojas/:id/nfce-saldo", async (c) => {
		const d = z
			.object({
				saldo: z.number().int().min(0, "Saldo não pode ser negativo").max(100_000),
				validadeDias: z.number().int().min(1).max(3650).optional(),
				observacao: z.string().trim().max(200).optional(),
			})
			.parse(await c.req.json());
		const id = c.req.param("id");
		if (!(await c.env.DB.prepare("SELECT 1 FROM tenants WHERE id = ?1").bind(id).first())) throw new HTTPException(404, { message: "Loja não encontrada" });
		await carregarPlanos(c.env.DB);
		const antes = (await cotaNfce(c.env.DB, id)).saldo;
		const dif = d.saldo - antes;
		if (!dif) return c.json({ ok: true, cota: await cotaNfce(c.env.DB, id) });
		const { userId, nome } = c.get("auth");
		const stmts: D1PreparedStatement[] = [];
		if (dif > 0) {
			const dias = d.validadeDias ?? tabelaPlanos().validadeCreditosDias;
			stmts.push(
				c.env.DB.prepare(
					`INSERT INTO nfce_creditos (tenant_id, id, origem, quantidade, valor_cent, status, validade_dias, expira_em, ativado_em, criado_por, observacao)
					 VALUES (?1, ?2, 'AJUSTE', ?3, 0, 'ATIVO', ?4, strftime('%Y-%m-%dT%H:%M:%fZ','now', '+' || ?4 || ' days'), strftime('%Y-%m-%dT%H:%M:%fZ','now'), ?5, ?6)`,
				).bind(id, crypto.randomUUID(), dif, dias, nome, d.observacao || null),
			);
		} else {
			let tirar = -dif;
			const { results: lotes } = await c.env.DB.prepare(
				`SELECT id, quantidade - usados AS resta FROM nfce_creditos
				  WHERE tenant_id = ?1 AND status = 'ATIVO' AND usados < quantidade AND expira_em > strftime('%Y-%m-%dT%H:%M:%fZ','now')
				  ORDER BY expira_em DESC`,
			).bind(id).all<{ id: string; resta: number }>();
			for (const l of lotes) {
				if (!tirar) break;
				const n = Math.min(tirar, l.resta);
				tirar -= n;
				stmts.push(c.env.DB.prepare("UPDATE nfce_creditos SET quantidade = quantidade - ?3 WHERE tenant_id = ?1 AND id = ?2 AND quantidade - usados >= ?3").bind(id, l.id, n));
			}
		}
		stmts.push(
			c.env.DB.prepare("INSERT INTO audit_log (tenant_id, id, user_id, acao, alvo, dados_json) VALUES (?1, ?2, ?3, 'NFCE_SALDO_AJUSTADO', ?1, ?4)").bind(
				id, crypto.randomUUID(), userId, JSON.stringify({ de: antes, para: d.saldo, observacao: d.observacao ?? null, por: nome }),
			),
		);
		await c.env.DB.batch(stmts);
		return c.json({ ok: true, cota: await cotaNfce(c.env.DB, id) });
	})
	/** Tira o saldo restante de uma cortesia dada por engano. */
	.delete("/lojas/:id/nfce-creditos/:lote", async (c) => {
		const id = c.req.param("id");
		const r = await c.env.DB.prepare(
			"UPDATE nfce_creditos SET status = 'CANCELADO' WHERE tenant_id = ?1 AND id = ?2 AND origem = 'CORTESIA' AND status = 'ATIVO'",
		).bind(id, c.req.param("lote")).run();
		if (!r.meta.changes) throw new HTTPException(404, { message: "Cortesia não encontrada ou já encerrada" });
		await c.env.DB.prepare("INSERT INTO audit_log (tenant_id, id, user_id, acao, alvo, dados_json) VALUES (?1, ?2, ?3, 'NFCE_CORTESIA_CANCELADA', ?4, ?5)")
			.bind(id, crypto.randomUUID(), c.get("auth").userId, c.req.param("lote"), JSON.stringify({ por: c.get("auth").nome }))
			.run();
		return c.json({ ok: true });
	})
	/** Tabela de planos (Administração › Planos) e quantas assinaturas no Asaas estão com valor diferente do plano. */
	.get("/planos", async (c) => {
		const t = await carregarPlanos(c.env.DB, true);
		const cfg = await c.env.DB.prepare("SELECT atualizado_em, atualizado_por FROM plataforma_config WHERE chave = 'planos'").first<{ atualizado_em: string; atualizado_por: string | null }>();
		return c.json({
			planos: CODIGOS_PLANO.map((codigo) => ({ codigo, ...t.planos[codigo], resumo: resumoPlano(t.planos[codigo].nfceMes, codigo), inclui: modulosDoPlano(codigo) })),
			notaExtraCent: t.notaExtraCent,
			pacotesNfce: t.pacotesNfce,
			validadeCreditosDias: t.validadeCreditosDias,
			adicionais: MODULOS_DISPONIVEIS.map((codigo) => ({ codigo, nome: NOME_MODULO[codigo], ...t.modulos[codigo] })),
			atualizadoEm: cfg?.atualizado_em ?? null,
			atualizadoPor: cfg?.atualizado_por ?? null,
			...(await assinaturasDesatualizadas(c.env.DB, t)),
		});
	})
	/** Salva preços, franquias, usuários e textos dos planos. Vale para todo o sistema em até 30 segundos. */
	.put("/planos", async (c) => {
		const plano = z.object({
			nome: z.string().trim().min(2, "Nome do plano muito curto").max(30),
			precoCent: z.number().int().min(0).max(10_000_00),
			usuarios: z.number().int().min(1, "Pelo menos 1 usuário").max(100),
			nfceMes: z.number().int().min(0).max(100_000),
			descricao: z.string().trim().max(200),
			relatoriosGerenciais: z.boolean().optional(),
		});
		const d = z
			.object({
				planos: z.object({ GRATIS: plano.optional(), BASICO: plano, ESSENCIAL: plano, COMPLETO: plano.optional(), PRATA: plano }),
				notaExtraCent: z.number().int().min(1, "Preço da nota avulsa deve ser maior que zero").max(10_000),
				pacotesNfce: z
					.array(z.number().int().min(1).max(10_000))
					.min(1, "Informe ao menos um pacote de notas")
					.max(8, "No máximo 8 pacotes")
					.transform((a) => [...new Set(a)].sort((x, y) => x - y)),
				validadeCreditosDias: z.number().int().min(1, "Validade mínima de 1 dia").max(3650),
				adicionais: z
					.partialRecord(
						z.enum(CODIGOS_MODULO as [CodigoModulo, ...CodigoModulo[]]),
						z.object({
							precoCent: z.number().int().min(100, "Preço do adicional: mínimo R$ 1,00").max(10_000_00),
							testeDias: z.number().int().min(0).max(90, "Teste do adicional: no máximo 90 dias"),
							notasMes: z.number().int().min(0).max(100_000).optional(),
						}),
					)
					.optional(),
			})
			.parse(await c.req.json());
		const antes = await carregarPlanos(c.env.DB, true);
		// adicionais não enviados continuam como estavam
		const nova = mesclarTabela({ ...(d as Partial<TabelaPlanos>), adicionais: { ...(antes.adicionais ?? {}), ...(d.adicionais ?? {}) } });
		const { userId, nome } = c.get("auth");
		await c.env.DB.batch([
			c.env.DB.prepare(
				`INSERT INTO plataforma_config (chave, valor, atualizado_por) VALUES ('planos', ?1, ?2)
				 ON CONFLICT(chave) DO UPDATE SET valor = ?1, atualizado_por = ?2, atualizado_em = strftime('%Y-%m-%dT%H:%M:%fZ','now')`,
			).bind(JSON.stringify(nova), nome),
			c.env.DB.prepare("INSERT INTO audit_log (tenant_id, id, user_id, acao, alvo, dados_json) VALUES (?1, ?2, ?3, 'PLANOS_ALTERADOS', 'planos', ?4)").bind(
				c.get("auth").tenantId, crypto.randomUUID(), userId, JSON.stringify({ antes, depois: nova, por: nome }),
			),
		]);
		definirTabela(nova);
		return c.json({ ok: true, ...(await assinaturasDesatualizadas(c.env.DB, nova)) });
	})
	/**
	 * Leva o preço atual de cada plano às assinaturas do Asaas que estão com outro valor.
	 * Só as próximas mensalidades mudam (a que já foi gerada fica como está). Até 40 por vez
	 * (limite de chamadas por requisição): a tela repete enquanto faltar.
	 */
	.post("/planos/aplicar-assinaturas", async (c) => {
		if (!asaasConfigurado(c.env)) throw new HTTPException(409, { message: "O Asaas não está configurado na plataforma" });
		const t = await carregarPlanos(c.env.DB, true);
		const lista = await listarDesatualizadas(c.env.DB, t);
		let atualizadas = 0;
		const falhas: string[] = [];
		for (const l of lista.slice(0, 40)) {
			const p = codigoPlano(l.plano);
			const valorCent = t.planos[p].precoCent;
			try {
				await asaas(c.env, "PUT", `/subscriptions/${encodeURIComponent(l.asaas_subscription_id)}`, {
					value: valorCent / 100, description: descricaoPlano(p), updatePendingPayments: false,
				});
				await c.env.DB.batch([
					c.env.DB.prepare("UPDATE tenants SET assinatura_valor_cent = ?2 WHERE id = ?1").bind(l.id, valorCent),
					c.env.DB.prepare("INSERT INTO audit_log (tenant_id, id, user_id, acao, alvo, dados_json) VALUES (?1, ?2, ?3, 'ASSINATURA_REAJUSTADA', ?1, ?4)").bind(
						l.id, crypto.randomUUID(), c.get("auth").userId, JSON.stringify({ plano: p, de: l.assinatura_valor_cent, para: valorCent, por: c.get("auth").nome }),
					),
				]);
				atualizadas++;
			} catch (e) {
				falhas.push(`${l.nome}: ${(e as Error).message}`);
			}
		}
		return c.json({ atualizadas, falhas, ...(await assinaturasDesatualizadas(c.env.DB, t)) });
	})
	/**
	 * Plano em cortesia (ISENTA: cliente estratégico, não cobra mensalidade nem notas extras) ou dar/estender
	 * o teste grátis. Loja assinante só vira cortesia com `cancelarAssinatura`: a assinatura no Asaas é
	 * removida (o Asaas remove junto as mensalidades em aberto).
	 */
	.put("/lojas/:id/cobranca", async (c) => {
		const d = z
			.object({
				cobranca: z.enum(["ISENTA", "TESTE"]),
				testeAte: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
				motivo: z.string().trim().max(200).optional(),
				cancelarAssinatura: z.boolean().optional(),
			})
			.refine((x) => x.cobranca !== "TESTE" || !!x.testeAte, "Informe até quando vai o teste")
			.parse(await c.req.json());
		const id = c.req.param("id");
		const t = await c.env.DB.prepare("SELECT cobranca, asaas_subscription_id FROM tenants WHERE id = ?1").bind(id).first<{ cobranca: string; asaas_subscription_id: string | null }>();
		if (!t) throw new HTTPException(404, { message: "Loja não encontrada" });
		if (t.cobranca === "ASSINANTE") {
			if (d.cobranca !== "ISENTA" || !d.cancelarAssinatura) throw new HTTPException(409, { message: "Loja com assinatura no Asaas: para dar cortesia, confirme o cancelamento da assinatura." });
			if (t.asaas_subscription_id) await asaas(c.env, "DELETE", `/subscriptions/${encodeURIComponent(t.asaas_subscription_id)}`);
			await c.env.DB.prepare("UPDATE tenants SET asaas_subscription_id = NULL WHERE id = ?1").bind(id).run();
		}
		await c.env.DB.batch([
			c.env.DB.prepare("UPDATE tenants SET cobranca = ?2, teste_ate = COALESCE(?3, teste_ate), cortesia_motivo = ?4 WHERE id = ?1").bind(
				id, d.cobranca, d.testeAte ?? null, d.cobranca === "ISENTA" ? d.motivo || null : null,
			),
			c.env.DB.prepare("INSERT INTO audit_log (tenant_id, id, user_id, acao, alvo, dados_json) VALUES (?1, ?2, ?3, 'COBRANCA_ALTERADA', ?1, ?4)").bind(
				id, crypto.randomUUID(), c.get("auth").userId, JSON.stringify({ ...d, por: c.get("auth").nome }),
			),
		]);
		return c.json({ ok: true });
	})
	/**
	 * Dia fixo de vencimento (1 a 28) da loja; null volta ao automático (dia seguinte ao fim do teste).
	 * Loja já assinante: a assinatura no Asaas passa a gerar as próximas mensalidades nesse dia,
	 * a partir do dia seguinte à última mensalidade já gerada (não cobra duas vezes no mesmo período).
	 */
	.put("/lojas/:id/vencimento", async (c) => {
		const { dia } = z.object({ dia: z.number().int().min(1).max(28).nullable() }).parse(await c.req.json());
		const id = c.req.param("id");
		const t = await c.env.DB.prepare("SELECT asaas_subscription_id FROM tenants WHERE id = ?1").bind(id).first<{ asaas_subscription_id: string | null }>();
		if (!t) throw new HTTPException(404, { message: "Loja não encontrada" });
		let proximo: string | null = null;
		if (t.asaas_subscription_id && dia) {
			const ult = await c.env.DB.prepare("SELECT MAX(vencimento) AS v FROM billing_payments WHERE tenant_id = ?1 AND status <> 'DELETED'")
				.bind(id)
				.first<{ v: string | null }>();
			const amanha = somaDias(hojeBrasilia(), 1);
			const de = ult?.v && somaDias(ult.v, 1) > amanha ? somaDias(ult.v, 1) : amanha;
			proximo = proximoDia(dia, de);
			await asaas(c.env, "PUT", `/subscriptions/${encodeURIComponent(t.asaas_subscription_id)}`, { nextDueDate: proximo });
		}
		await c.env.DB.batch([
			c.env.DB.prepare("UPDATE tenants SET dia_vencimento = ?2 WHERE id = ?1").bind(id, dia),
			c.env.DB.prepare("INSERT INTO audit_log (tenant_id, id, user_id, acao, alvo, dados_json) VALUES (?1, ?2, ?3, 'VENCIMENTO_ALTERADO', ?1, ?4)").bind(
				id, crypto.randomUUID(), c.get("auth").userId, JSON.stringify({ dia, proximo, por: c.get("auth").nome }),
			),
		]);
		return c.json({ ok: true, proximoVencimento: proximo });
	});
