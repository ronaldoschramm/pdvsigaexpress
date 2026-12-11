import { Hono } from "hono";
import { estoqueRoutes } from "./routes/estoque";
import { clienteRoutes } from "./routes/clientes";
import { webhookAsaas } from "./routes/webhook-asaas";
import { webhookFinanceiro } from "./routes/webhook-financeiro";
import { financeiroRoutes } from "./routes/financeiro";
import { adminModulos, modulosRoutes } from "./routes/modulos";
import { conciliacaoRoutes } from "./routes/conciliacao";
import { nfeRoutes } from "./routes/nfe";
import { nfseRoutes } from "./routes/nfse";
import { osRoutes } from "./routes/os";
import { comprasRoutes } from "./routes/compras";
import { comandasRoutes } from "./routes/comandas";
import { cozinhaRoutes, cozinhaTelaRoutes } from "./routes/cozinha";
import { trocasRoutes } from "./routes/trocas";
import { pixAutoRoutes } from "./routes/pix-auto";
import { orcamentosRoutes } from "./routes/orcamentos";
import { promocoesRoutes } from "./routes/promocoes";
import { exportarRoutes } from "./routes/exportar";
import { validadeRoutes } from "./routes/validade";
import { buscasAgendadas, comprasSefazRoutes } from "./routes/compras-sefaz";
import { enviarLembretes } from "./lib/lembretes";
import { cobrarNotasExtras } from "./lib/extras";
import { carregarPlanos, CODIGOS_PLANO, modulosDoPlano, resumoPlano, tabelaPlanos } from "./lib/planos";
import { TESTE_DIAS } from "./lib/cobranca";
import { cors } from "hono/cors";
import { adminRoutes, planoRoutes } from "./routes/planos";
import { creditosRoutes } from "./routes/creditos";
import { HTTPException } from "hono/http-exception";
import { ZodError } from "zod";
import { requireAuth } from "./middleware/auth";
import { authRoutes } from "./routes/auth";
import { productRoutes, tenantRoutes, userRoutes } from "./routes/cadastros";
import { fiscalProfileRoutes } from "./routes/perfis-fiscais";
import { salesRoutes } from "./routes/sales";
import { fiscalRoutes } from "./routes/fiscal";
import { caixaRoutes } from "./routes/caixa";
import { sincronizarTodas } from "./lib/grupo-cadastro";
import { cardapioPublicoRoutes, cardapioRoutes, servirCardapio } from "./routes/cardapio";
import { suporteRoutes } from "./routes/suporte";
import { nivelSuporte } from "./lib/suporte";
import { adminNcmRoutes, ncmRoutes } from "./routes/ncm";
import { adminCestRoutes, cestRoutes } from "./routes/cest";
import { transferenciasRoutes } from "./routes/transferencias";
import { grupoRoutes } from "./routes/grupo";
import { relatoriosRoutes } from "./routes/relatorios";
import { gerenciaisRoutes } from "./routes/gerenciais";
import { ibscbsRoutes } from "./routes/ibscbs";
import { cobrancaFiadoRoutes, cupomRoutes, numeracaoRoutes } from "./routes/cupom";
import { credenciaisDevNota, devnotaAdmin } from "./fiscal/devnota-admin";
import type { AppEnv } from "./types";

export { TenantDO } from "./durable/tenant-do";

const app = new Hono<AppEnv>().basePath("/api");

app.onError((err, c) => {
	if (err instanceof ZodError) {
		return c.json({ erro: "Dados inválidos", detalhes: err.issues.map((i) => `${i.path.join(".")}: ${i.message}`) }, 400);
	}
	if (err instanceof HTTPException) return c.json({ erro: err.message }, err.status);
	console.error(err);
	return c.json({ erro: "Erro interno" }, 500);
});

app.get("/health", (c) => c.json({ ok: true }));

// Planos (preço, usuários, franquia) vêm do D1, editados em Administração › Planos; cache de 30 s por isolate
app.use("*", async (c, next) => {
	await carregarPlanos(c.env.DB);
	await next();
});
app.route("/auth", authRoutes);
app.route("/webhooks/asaas", webhookAsaas);
app.route("/webhooks/financeiro", webhookFinanceiro);
// Tela da cozinha: o aparelho entra com cookie próprio (não é usuário), antes da sessão
app.route("/cozinha-tela", cozinhaTelaRoutes);

/**
 * Planos para o site (sigacerto.com.br/pdv): sem login, só dados públicos de preço.
 * Sai da mesma tabela da Administração › Planos, então o site acompanha as mudanças.
 */
app.use(
	"/publico/*",
	cors({ origin: ["https://sigacerto.com.br", "https://www.sigacerto.com.br", "http://localhost:8080"], allowMethods: ["GET"], maxAge: 86400 }),
);
app.get("/publico/planos", (c) => {
	const t = tabelaPlanos();
	c.header("Cache-Control", "public, max-age=300");
	return c.json({
		planos: CODIGOS_PLANO.map((codigo) => ({ codigo, ...t.planos[codigo], resumo: resumoPlano(t.planos[codigo].nfceMes, codigo), inclui: modulosDoPlano(codigo), suporte: nivelSuporte(t.planos[codigo].precoCent) })),
		notaAvulsaCent: t.notaExtraCent,
		pacotesNfce: t.pacotesNfce,
		validadeAvulsasDias: t.validadeCreditosDias,
		testeDias: TESTE_DIAS,
	});
});

// Cardápio digital: fotos e logotipo da página pública /c/<slug> (sem login)
app.route("/publico/cardapio", cardapioPublicoRoutes);

// Tudo abaixo exige sessão e roda preso ao tenant da sessão.
app.use("/*", requireAuth);

// Loja sem pagar: só a tela do plano (para assinar/pagar), o envio de vendas já feitas e a administração.
// /api/grupo: o dono do grupo sai de uma filial bloqueada voltando para outra loja. /api/suporte: pedir ajuda.
const LIBERADO_SEM_PAGAR = ["/api/tenant/plano", "/api/admin", "/api/sales/sync", "/api/grupo", "/api/suporte"];
app.use("/*", async (c, next) => {
	if (c.get("auth").bloqueado && !LIBERADO_SEM_PAGAR.some((p) => c.req.path.startsWith(p))) {
		throw new HTTPException(402, { message: "Loja bloqueada por falta de pagamento. O gerente regulariza em engrenagem › Plano e adicionais." });
	}
	await next();
});
app.route("/tenant/fiscal/ibscbs", ibscbsRoutes);
app.route("/tenant/cupom", cupomRoutes);
app.route("/tenant/cobranca-fiado", cobrancaFiadoRoutes);
app.route("/tenant/numeracao", numeracaoRoutes);
app.route("/tenant/plano", planoRoutes);
app.route("/tenant/modulos", modulosRoutes);
app.route("/nfe", nfeRoutes);
app.route("/nfse", nfseRoutes);
app.route("/os", osRoutes);
app.route("/compras/sefaz", comprasSefazRoutes); // antes de /compras
app.route("/compras", comprasRoutes);
app.route("/comandas", comandasRoutes);
app.route("/cozinha", cozinhaRoutes);
app.route("/trocas", trocasRoutes);
app.route("/pix-auto", pixAutoRoutes);
app.route("/orcamentos", orcamentosRoutes);
app.route("/promocoes", promocoesRoutes);
app.route("/exportar", exportarRoutes);
app.route("/validade", validadeRoutes);
app.route("/financeiro/conciliacao", conciliacaoRoutes);
app.route("/financeiro", financeiroRoutes);
app.route("/tenant/nfce-creditos", creditosRoutes);
// adicionais pela administração (montado aqui: planos.ts e modulos.ts se importam)
adminRoutes.route("/lojas/:id/modulos", adminModulos);
adminRoutes.route("/ncm", adminNcmRoutes);
adminRoutes.route("/cest", adminCestRoutes);
app.route("/admin", adminRoutes);
app.route("/tenant/fiscal", fiscalRoutes);
app.route("/tenant", tenantRoutes);
app.route("/estoque", estoqueRoutes);
app.route("/clientes", clienteRoutes);
app.route("/products", productRoutes);
app.route("/fiscal-profiles", fiscalProfileRoutes);
app.route("/users", userRoutes);
app.route("/sales", salesRoutes);
app.route("/caixa", caixaRoutes);
app.route("/relatorios/gerenciais", gerenciaisRoutes);
app.route("/relatorios", relatoriosRoutes);
app.route("/grupo", grupoRoutes);
app.route("/transferencias", transferenciasRoutes);
app.route("/cardapio", cardapioRoutes);
app.route("/suporte", suporteRoutes);
app.route("/ncm", ncmRoutes);
app.route("/cest", cestRoutes);

const agoraCron = (c: ScheduledController) => new Date(c.scheduledTime);

export default {
	/** /c/<slug>: página pública do cardápio (HTML do servidor); o resto é a API. */
	fetch: (req: Request, env: Env, ctx: ExecutionContext) =>
		new URL(req.url).pathname.startsWith("/c/") ? servirCardapio(req, env) : app.fetch(req, env, ctx),

	/** Cron: reenvia vendas fiscais pendentes/processando de cada loja ao seu Durable Object. */
	async scheduled(_ctrl, env, ctx) {
		const { results } = await env.DB.prepare(
			`SELECT tenant_id, id FROM sales
			  WHERE status IN ('FISCAL_PENDENTE','FISCAL_PROCESSANDO')
			    AND criado_em > strftime('%Y-%m-%dT%H:%M:%fZ','now','-1 day')
			  LIMIT 50`,
		).all<{ tenant_id: string; id: string }>();
		for (const s of results) {
			const stub = env.TENANT.get(env.TENANT.idFromName(s.tenant_id));
			ctx.waitUntil(stub.emitir(s.tenant_id, s.id).catch((e) => console.error("cron emitir", s.id, e)));
		}
		// Cancelamentos que ficaram aguardando a SEFAZ
		const canc = await env.DB.prepare(
			"SELECT tenant_id, id FROM sales WHERE status = 'CANCELANDO' AND criado_em > strftime('%Y-%m-%dT%H:%M:%fZ','now','-2 day') LIMIT 50",
		).all<{ tenant_id: string; id: string }>();
		for (const s of canc.results) {
			const stub = env.TENANT.get(env.TENANT.idFromName(s.tenant_id));
			ctx.waitUntil(stub.cancelar(s.tenant_id, s.id, null, "").catch((e) => console.error("cron cancelar", s.id, e)));
		}

		// NF-e (adicional de notas) aguardando a SEFAZ: emissão ou cancelamento
		const nfes = await env.DB.prepare(
			`SELECT tenant_id, id, status FROM nfe_docs WHERE status IN ('PROCESSANDO','CANCELANDO') AND numero IS NOT NULL
			    AND atualizado_em > strftime('%Y-%m-%dT%H:%M:%fZ','now','-3 day') LIMIT 50`,
		).all<{ tenant_id: string; id: string; status: string }>();
		for (const n of nfes.results) {
			const stub = env.TENANT.get(env.TENANT.idFromName(n.tenant_id));
			const p = n.status === "PROCESSANDO" ? stub.emitirNfe(n.tenant_id, n.id) : stub.cancelarNfe(n.tenant_id, n.id, "");
			ctx.waitUntil(p.catch((e) => console.error("cron nfe", n.id, e)));
		}
		// NFS-e aguardando a prefeitura
		const nfses = await env.DB.prepare(
			`SELECT tenant_id, id, status FROM nfse_docs WHERE status IN ('PROCESSANDO','CANCELANDO') AND provider_ref IS NOT NULL
			    AND atualizado_em > strftime('%Y-%m-%dT%H:%M:%fZ','now','-3 day') LIMIT 50`,
		).all<{ tenant_id: string; id: string; status: string }>();
		for (const n of nfses.results) {
			const stub = env.TENANT.get(env.TENANT.idFromName(n.tenant_id));
			const p = n.status === "PROCESSANDO" ? stub.emitirNfse(n.tenant_id, n.id) : stub.cancelarNfse(n.tenant_id, n.id, "1", "");
			ctx.waitUntil(p.catch((e) => console.error("cron nfse", n.id, e)));
		}

		// Inutilizações que ficaram aguardando a SEFAZ
		const inut = await env.DB.prepare(
			"SELECT DISTINCT tenant_id FROM nfce_inutilizacoes WHERE status = 'PROCESSANDO' AND criado_em > strftime('%Y-%m-%dT%H:%M:%fZ','now','-3 day') LIMIT 20",
		).all<{ tenant_id: string }>();
		for (const i of inut.results) {
			const stub = env.TENANT.get(env.TENANT.idFromName(i.tenant_id));
			ctx.waitUntil(stub.consultarInutilizacoes(i.tenant_id).catch((e) => console.error("cron inutilizacao", i.tenant_id, e)));
		}

		// Compras: notas contra o CNPJ da loja na SEFAZ (a cada 6 horas por loja) e manifestações pendentes
		ctx.waitUntil(buscasAgendadas(env, ctx).catch((e) => console.error("cron sefaz-dist", e)));

		// Financeiro: lembretes de cobrança 1x por dia, às 09:00 em Brasília (horário comercial)
		if (agoraCron(_ctrl).getUTCHours() === 12 && agoraCron(_ctrl).getUTCMinutes() < 5) {
			ctx.waitUntil(enviarLembretes(env, agoraCron(_ctrl)).catch((e) => console.error("cron lembretes", e)));
		}

		// 1x por dia (06:00 em Brasília): atualiza a validade dos certificados A1 das lojas que usam o token da plataforma.
		// Filiais que recebem o cadastro de produtos da matriz
		ctx.waitUntil(sincronizarTodas(env.DB).catch((e) => console.error("cron cadastro do grupo", e)));
		const agora = new Date(_ctrl.scheduledTime);
		if (agora.getUTCHours() === 9 && agora.getUTCMinutes() < 5) {
			ctx.waitUntil(atualizarCertificados(env));
			// notas extras do mês anterior (idempotente: roda todo dia e só cria o que falta)
			ctx.waitUntil(cobrarNotasExtras(env, agora).catch((e) => console.error("cron extras", e)));
			// limpeza: tentativas de login e links de nova senha antigos
			ctx.waitUntil(
				env.DB.batch([
					env.DB.prepare("DELETE FROM login_falhas WHERE em < strftime('%Y-%m-%dT%H:%M:%fZ','now','-1 day')"),
					env.DB.prepare("DELETE FROM password_resets WHERE criado_em < strftime('%Y-%m-%dT%H:%M:%fZ','now','-7 day')"),
				]).catch((e) => console.error("cron limpeza", e)),
			);
		}
	},
} satisfies ExportedHandler<Env>;

async function atualizarCertificados(env: Env) {
	const cred = await credenciaisDevNota(env, null);
	if (!cred) return;
	try {
		const empresas = await devnotaAdmin.listar(cred);
		const stmts = empresas
			.filter((e) => e.status_certificado?.validade)
			.map((e) =>
				env.DB.prepare("UPDATE tenants SET certificado_validade = ?2 WHERE devnota_company_uuid = ?1 AND devnota_token_enc IS NULL").bind(
					e.uuid, e.status_certificado!.validade!.slice(0, 10),
				),
			);
		if (stmts.length) await env.DB.batch(stmts);
	} catch (e) {
		console.error("cron certificados", e);
	}
}
