import { Hono, type Context } from "hono";
import { ehAdmin, situacaoDaLoja } from "./planos";
import { modulosDaLoja } from "../lib/modulos";
import { grupoDoMe } from "./grupo";
import { modoCadastro } from "../lib/grupo-cadastro";
import { franquiaNfce, temRelatoriosGerenciais } from "../lib/planos";
import { deleteCookie, getCookie, setCookie } from "hono/cookie";
import { HTTPException } from "hono/http-exception";
import { z } from "zod";
import { hashSecret, randomToken, sha256, uuid, verifySecret } from "../lib/crypto";
import { PERFIS_MEI, PERFIS_NORMAL, PERFIS_SIMPLES } from "../lib/fiscal-templates";
import { requireAuth, SESSION_COOKIE } from "../middleware/auth";
import type { AppEnv } from "../types";
import { emailRedefinirSenha, enviarEmail } from "../lib/email";

/** Versão dos Termos de Uso e da Política de Privacidade (mude junto com src/react-app/pages/Termos.tsx). */
export const TERMOS_VERSAO = "2026-12-09";

const SESSION_DAYS = 14;

const signupSchema = z.object({
	cnpj: z.string().transform((s) => s.replace(/\D/g, "")).pipe(z.string().length(14, "CNPJ deve ter 14 dígitos")),
	razaoSocial: z.string().min(2),
	nomeFantasia: z.string().optional(),
	uf: z.string().length(2).toUpperCase(),
	regime: z.enum(["MEI", "SIMPLES", "NORMAL"]).default("SIMPLES"),
	nome: z.string().min(2),
	email: z.email().toLowerCase(),
	senha: z.string().min(8, "Senha com no mínimo 8 caracteres"),
	pin: z.string().regex(/^\d{4,6}$/, "PIN de 4 a 6 números"),
	aceiteTermos: z.literal(true, { error: "Para criar a loja, aceite os Termos de Uso e a Política de Privacidade" }),
});

const loginSchema = z.object({ email: z.email().toLowerCase(), senha: z.string().min(1) });
const pinSchema = z.object({ userId: z.string().uuid(), pin: z.string().regex(/^\d{4,6}$/, "PIN de 4 a 6 números") });
/** PIN curto: depois de 5 erros em 15 minutos o usuário fica bloqueado para PIN nesse período. */
const PIN_MAX_ERROS = 5;
const PIN_JANELA_MIN = 15;
/** Login por e-mail: depois de 10 senhas erradas em 15 minutos, aquele e-mail espera o fim da janela. */
const LOGIN_MAX_ERROS = 10;
const LOGIN_JANELA_MIN = 15;
/** Link de nova senha: vale 1 hora; no máximo 3 pedidos por hora para o mesmo usuário. */
const RESET_VALIDADE_MIN = 60;
const RESET_MAX_POR_HORA = 3;

export async function openSession(c: Context<AppEnv>, tenantId: string, userId: string) {
	const token = randomToken();
	const expira = new Date(Date.now() + SESSION_DAYS * 864e5).toISOString();
	await c.env.DB.prepare("INSERT INTO sessions (id, tenant_id, user_id, expira_em) VALUES (?1, ?2, ?3, ?4)")
		.bind(await sha256(token), tenantId, userId, expira)
		.run();
	setCookie(c, SESSION_COOKIE, token, {
		httpOnly: true,
		secure: new URL(c.req.url).protocol === "https:",
		sameSite: "Lax",
		path: "/",
		maxAge: SESSION_DAYS * 86400,
	});
}

const slugify = (s: string) =>
	s
		.normalize("NFD")
		.replace(/[̀-ͯ]/g, "")
		.toLowerCase()
		.replace(/[^a-z0-9]+/g, "-")
		.replace(/^-|-$/g, "")
		.slice(0, 40);

/**
 * Comandos (para um db.batch) que criam uma loja nova no Plano Grátis com os perfis fiscais padrão.
 * Usado pelo cadastro e pela criação de filial do grupo (que passa grupoId).
 */
export function stmtsNovaLoja(
	db: D1Database,
	tenantId: string,
	d: { cnpj: string; razaoSocial: string; nomeFantasia?: string | null; uf: string; regime: "MEI" | "SIMPLES" | "NORMAL"; grupoId?: string | null },
) {
	// 12 primeiros dígitos do CNPJ: únicos por estabelecimento (os 2 últimos são verificadores).
	const slug = `${slugify(d.nomeFantasia || d.razaoSocial)}-${d.cnpj.slice(0, 12)}`;
	const perfis = { MEI: PERFIS_MEI, SIMPLES: PERFIS_SIMPLES, NORMAL: PERFIS_NORMAL }[d.regime];
	const stmts = [
		db
			.prepare(
				`INSERT INTO tenants (id, slug, cnpj, razao_social, nome_fantasia, uf, regime, ambiente, plano, cobranca, teste_ate, termos_versao, termos_aceito_em, grupo_id, emissor)
				 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, 'SANDBOX', 'GRATIS', 'GRATIS', NULL, ?8, strftime('%Y-%m-%dT%H:%M:%fZ','now'), ?9, 'ACBR')`,
			)
			// emissor padrão: ACBr API (a DevNota fica como opção na tela Lojas da administração)
			// loja nova começa no Plano Grátis (sem mensalidade, sem NFC-e); para emitir nota, assina um plano
			.bind(tenantId, slug, d.cnpj, d.razaoSocial, d.nomeFantasia || null, d.uf, d.regime, TERMOS_VERSAO, d.grupoId ?? null),
		...perfis.map((p) =>
			db
				.prepare("INSERT INTO fiscal_profiles (id, tenant_id, nome, cfop, csosn_cst, pis_cofins_cst, padrao, ibscbs_cst, ibscbs_cclasstrib) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, '000', '000001')")
				.bind(uuid(), tenantId, p.nome, p.cfop, p.csosn_cst, p.pis_cofins_cst, p.padrao),
		),
	];
	return { slug, stmts };
}

export const authRoutes = new Hono<AppEnv>()
	/** Cria uma loja (tenant) + o gerente + perfis fiscais padrão, numa transação. */
	.post("/signup", async (c) => {
		const d = signupSchema.parse(await c.req.json());
		const db = c.env.DB;

		const dup = await db
			.prepare("SELECT (SELECT 1 FROM tenants WHERE cnpj = ?1) AS cnpj, (SELECT 1 FROM users WHERE email = ?2) AS email")
			.bind(d.cnpj, d.email)
			.first<{ cnpj: number | null; email: number | null }>();
		if (dup?.cnpj) throw new HTTPException(409, { message: "CNPJ já cadastrado" });
		if (dup?.email) throw new HTTPException(409, { message: "E-mail já cadastrado" });

		const tenantId = uuid();
		const userId = uuid();
		const { slug, stmts } = stmtsNovaLoja(db, tenantId, d);

		await db.batch([
			...stmts,
			db
				.prepare("INSERT INTO users (id, tenant_id, nome, email, senha_hash, pin_hash, papel, limite_desconto_pct) VALUES (?1, ?2, ?3, ?4, ?5, ?6, 'GERENTE', 100)")
				.bind(userId, tenantId, d.nome, d.email, await hashSecret(d.senha), await hashSecret(d.pin)),
			db
				.prepare("INSERT INTO audit_log (tenant_id, id, user_id, acao, dados_json) VALUES (?1, ?2, ?3, 'TERMOS_ACEITOS', ?4)")
				.bind(tenantId, uuid(), userId, JSON.stringify({ versao: TERMOS_VERSAO, ip: c.req.header("CF-Connecting-IP") ?? null, email: d.email })),
		]);

		await openSession(c, tenantId, userId);
		return c.json({ tenantId, slug }, 201);
	})

	.post("/login", async (c) => {
		const d = loginSchema.parse(await c.req.json());
		const janela = `-${LOGIN_JANELA_MIN} minutes`;
		const falhas = await c.env.DB.prepare("SELECT COUNT(*) AS n FROM login_falhas WHERE email = ?1 AND em > strftime('%Y-%m-%dT%H:%M:%fZ','now', ?2)")
			.bind(d.email, janela)
			.first<{ n: number }>();
		if ((falhas?.n ?? 0) >= LOGIN_MAX_ERROS) {
			throw new HTTPException(429, { message: `Muitas tentativas com senha errada. Espere ${LOGIN_JANELA_MIN} minutos ou use "Esqueci minha senha".` });
		}
		const u = await c.env.DB.prepare(
			`SELECT u.id, u.tenant_id, u.senha_hash FROM users u JOIN tenants t ON t.id = u.tenant_id
			  WHERE u.email = ?1 AND u.ativo = 1 AND t.ativo = 1`,
		)
			.bind(d.email)
			.first<{ id: string; tenant_id: string; senha_hash: string }>();
		if (!u || !(await verifySecret(d.senha, u.senha_hash))) {
			await c.env.DB.prepare("INSERT INTO login_falhas (email) VALUES (?1)").bind(d.email).run();
			throw new HTTPException(401, { message: "E-mail ou senha inválidos" });
		}
		await c.env.DB.prepare("DELETE FROM login_falhas WHERE email = ?1").bind(d.email).run();
		await openSession(c, u.tenant_id, u.id);
		return c.json({ ok: true });
	})

	/**
	 * Esqueci minha senha: manda por e-mail um link de uso único.
	 * A resposta é sempre a mesma, exista ou não o e-mail (não revela quem tem conta).
	 */
	.post("/esqueci", async (c) => {
		const { email } = z.object({ email: z.email("E-mail inválido").toLowerCase() }).parse(await c.req.json());
		const db = c.env.DB;
		const resposta: { ok: true; devLink?: string } = { ok: true };
		const u = await db
			.prepare(
				`SELECT u.id, u.tenant_id, u.nome,
				        (SELECT COUNT(*) FROM password_resets r WHERE r.user_id = u.id AND r.criado_em > strftime('%Y-%m-%dT%H:%M:%fZ','now','-1 hour')) AS pedidos
				   FROM users u JOIN tenants t ON t.id = u.tenant_id
				  WHERE u.email = ?1 AND u.ativo = 1 AND t.ativo = 1 AND u.senha_hash IS NOT NULL`,
			)
			.bind(email)
			.first<{ id: string; tenant_id: string; nome: string; pedidos: number }>();
		if (!u || u.pedidos >= RESET_MAX_POR_HORA) return c.json(resposta);

		const token = randomToken();
		const expira = new Date(Date.now() + RESET_VALIDADE_MIN * 60_000).toISOString();
		await db.batch([
			db.prepare("INSERT INTO password_resets (id, user_id, expira_em) VALUES (?1, ?2, ?3)").bind(await sha256(token), u.id, expira),
			db.prepare("INSERT INTO audit_log (tenant_id, id, user_id, acao, alvo) VALUES (?1, ?2, ?3, 'SENHA_PEDIDO_REDEFINIR', ?3)").bind(u.tenant_id, uuid(), u.id),
		]);
		const url = new URL(c.req.url);
		const link = `${url.origin}/?redefinir=${token}`;
		const m = emailRedefinirSenha(u.nome, link);
		c.executionCtx.waitUntil(enviarEmail(c.env, email, "Criar nova senha — PDV SigaExpress", m.texto, m.html));
		// Só no computador do desenvolvedor (o e-mail é simulado): devolve o link para testar.
		if (url.hostname === "localhost" || url.hostname === "127.0.0.1") resposta.devLink = link;
		return c.json(resposta);
	})

	/** Cria a nova senha com o link do e-mail. Derruba as sessões abertas do usuário e libera o login. */
	.post("/redefinir", async (c) => {
		const d = z
			.object({ token: z.string().min(20).max(200), senha: z.string().min(8, "Senha com no mínimo 8 caracteres") })
			.parse(await c.req.json());
		const db = c.env.DB;
		const id = await sha256(d.token);
		const r = await db
			.prepare(
				`SELECT r.user_id, u.tenant_id, u.email FROM password_resets r JOIN users u ON u.id = r.user_id
				  WHERE r.id = ?1 AND r.usado_em IS NULL AND r.expira_em > ?2 AND u.ativo = 1`,
			)
			.bind(id, new Date().toISOString())
			.first<{ user_id: string; tenant_id: string; email: string | null }>();
		if (!r) throw new HTTPException(400, { message: "Link inválido ou vencido. Peça um novo em \"Esqueci minha senha\"." });
		const res = await db.batch([
			db.prepare("UPDATE password_resets SET usado_em = strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id = ?1 AND usado_em IS NULL").bind(id),
			db.prepare("UPDATE users SET senha_hash = ?2 WHERE id = ?1 AND changes() > 0").bind(r.user_id, await hashSecret(d.senha)),
			// os outros links pendentes deste usuário deixam de valer
			db.prepare("UPDATE password_resets SET usado_em = strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE user_id = ?1 AND usado_em IS NULL").bind(r.user_id),
			db.prepare("DELETE FROM sessions WHERE user_id = ?1").bind(r.user_id),
			// e as sessões dele nas filiais do grupo
			db.prepare("DELETE FROM sessions WHERE user_id IN (SELECT id FROM users WHERE vinculo_user_id = ?1)").bind(r.user_id),
			db.prepare("DELETE FROM login_falhas WHERE email = ?1").bind(r.email ?? ""),
			db.prepare("INSERT INTO audit_log (tenant_id, id, user_id, acao, alvo) VALUES (?1, ?2, ?3, 'SENHA_REDEFINIDA', ?3)").bind(r.tenant_id, uuid(), r.user_id),
		]);
		if (!res[1].meta.changes) throw new HTTPException(400, { message: "Este link já foi usado. Peça um novo em \"Esqueci minha senha\"." });
		await openSession(c, r.tenant_id, r.user_id);
		return c.json({ ok: true });
	})

	.post("/logout", async (c) => {
		const token = getCookie(c, SESSION_COOKIE);
		if (token) await c.env.DB.prepare("DELETE FROM sessions WHERE id = ?1").bind(await sha256(token)).run();
		deleteCookie(c, SESSION_COOKIE, { path: "/" });
		return c.json({ ok: true });
	})

	.use("/me", requireAuth)
	.get("/me", async (c) => {
		const a = c.get("auth");
		const tenant = await c
			.get("tdb")
			.tenant(
				"id, slug, cnpj, razao_social, nome_fantasia, uf, regime, ambiente, serie_nfce, chave_pix, municipio, devnota_company_uuid, certificado_validade, (devnota_token_enc IS NOT NULL) AS devnota_configurado, logo_versao, cupom_mensagem, cupom_msg_inicio, cupom_msg_fim, fiado_msg_cobranca, plano, nfce_mes_custom, ie, telefone, logradouro, numero, complemento, bairro, cep, pix_auto_liberado, (pix_auto_liberado = 1 AND EXISTS (SELECT 1 FROM fin_integracoes i WHERE i.tenant_id = tenants.id AND i.provedor = 'ASAAS' AND i.ativo = 1)) AS pix_auto",
			);
		const t = tenant as { plano?: string; nfce_mes_custom?: number | null } | null;
		const comFranquia = tenant && { ...tenant, nfceMes: franquiaNfce(t?.plano, t?.nfce_mes_custom), relatoriosGerenciais: temRelatoriosGerenciais(t?.plano) };
		return c.json({ user: { id: a.userId, nome: a.nome, papel: a.papel, limiteDescontoPct: a.limiteDescontoPct, admin: await ehAdmin(c) }, tenant: comFranquia, cobranca: await situacaoDaLoja(c), modulos: await modulosDaLoja(c.env.DB, a.tenantId), grupo: await grupoDoMe(c), cadastroModo: await modoCadastro(c.env.DB, a.tenantId) });
	})

	/** Troca de operador no caixa: sessão continua na mesma loja, só muda o usuário. */
	.use("/pin", requireAuth)
	.post("/pin", async (c) => {
		const { userId, pin } = pinSchema.parse(await c.req.json());
		const tdb = c.get("tdb");
		// Só usuários da MESMA loja da sessão atual podem assumir o caixa.
		const u = await tdb.first<{ id: string; pin_hash: string }>(
			"SELECT id, pin_hash FROM users WHERE tenant_id = ?1 AND id = ?2 AND ativo = 1",
			userId,
		);
		if (!u || !u.pin_hash) throw new HTTPException(401, { message: "PIN inválido" });
		const erros = await tdb.first<{ n: number }>(
			`SELECT COUNT(*) AS n FROM audit_log
			  WHERE tenant_id = ?1 AND acao = 'PIN_INVALIDO' AND alvo = ?2
			    AND em > MAX(strftime('%Y-%m-%dT%H:%M:%fZ','now', ?3),
			                 COALESCE((SELECT MAX(em) FROM audit_log WHERE tenant_id = ?1 AND acao = 'PIN_REDEFINIDO' AND alvo = ?2), ''))`,
			u.id, `-${PIN_JANELA_MIN} minutes`,
		);
		if ((erros?.n ?? 0) >= PIN_MAX_ERROS) {
			throw new HTTPException(429, { message: `PIN bloqueado por ${PIN_JANELA_MIN} minutos depois de ${PIN_MAX_ERROS} tentativas erradas. O gerente pode trocar o PIN em Operadores.` });
		}
		if (!(await verifySecret(pin, u.pin_hash))) {
			await tdb.run("INSERT INTO audit_log (tenant_id, id, user_id, acao, alvo) VALUES (?1, ?2, ?3, 'PIN_INVALIDO', ?4)", uuid(), c.get("auth").userId, u.id);
			const resta = PIN_MAX_ERROS - (erros?.n ?? 0) - 1;
			throw new HTTPException(401, { message: resta > 0 ? `PIN incorreto. ${resta} tentativa(s) restante(s).` : `PIN bloqueado por ${PIN_JANELA_MIN} minutos.` });
		}
		await c.env.DB.prepare("DELETE FROM sessions WHERE id = ?1").bind(c.get("auth").sessionId).run();
		await openSession(c, tdb.tenantId, u.id);
		return c.json({ ok: true });
	});
