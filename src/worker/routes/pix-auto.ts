import { Hono } from "hono";
import { HTTPException } from "hono/http-exception";
import { z } from "zod";
import type { AppEnv } from "../types";
import { requireGerente } from "../middleware/auth";
import { uuid } from "../lib/crypto";
import type { TenantDb } from "../lib/tenant-db";
import { asaasDaLoja, chamarAsaas, criarQrPixAsaas, ligarAsaasLoja, pagamentoDoQrPix, type CobrancaAsaas } from "../lib/asaas-loja";

/**
 * Pix com confirmação automática no caixa: cada cobrança é um QR Code com o valor, de uso único, na conta Asaas
 * da loja. A venda fecha sozinha quando o Asaas avisa (webhook) ou quando a consulta direta acha o pagamento.
 * A administração da plataforma libera por loja (tenants.pix_auto_liberado); a loja liga o Asaas dela.
 * Montado em /api/pix-auto.
 */
const EXPIRA_SEG = 30 * 60;
/** Consulta direta ao Asaas no máximo a cada tantos ms por cobrança (o aviso costuma chegar antes). */
const INTERVALO_CONSULTA_MS = 4000;

interface Cobranca { id: string; externo_id: string; valor_cent: number; payload: string; status: string; pago_cent: number | null; pago_em: string | null; verificado_em: string | null; sale_id: string | null; criado_em: string }

async function liberado(c: { env: Env; get: (k: "tdb") => TenantDb }) {
	const t = await c.env.DB.prepare("SELECT pix_auto_liberado FROM tenants WHERE id = ?1").bind(c.get("tdb").tenantId).first<{ pix_auto_liberado: number }>();
	return !!t?.pix_auto_liberado;
}

/** Marca paga (idempotente). Usado pela consulta direta e pelo aviso do Asaas. */
export async function marcarPixPago(tdb: TenantDb, id: string, p: Pick<CobrancaAsaas, "id" | "value" | "paymentDate" | "clientPaymentDate">) {
	await tdb.run(
		`UPDATE pix_cobrancas SET status = 'PAGO', pagamento_externo_id = ?3, pago_cent = ?4, pago_em = strftime('%Y-%m-%dT%H:%M:%fZ','now')
		  WHERE tenant_id = ?1 AND id = ?2 AND status <> 'PAGO'`,
		id, p.id, Math.round(p.value * 100),
	);
}

const resposta = (cb: Cobranca) => ({
	id: cb.id, status: cb.status, valorCent: cb.valor_cent, payload: cb.payload, pagoCent: cb.pago_cent, pagoEm: cb.pago_em,
	expiraEm: new Date(Date.parse(cb.criado_em) + EXPIRA_SEG * 1000).toISOString(),
});

export const pixAutoRoutes = new Hono<AppEnv>()
	/** Situação para o caixa e para Configurações. */
	.get("/", async (c) => {
		const integ = await c.env.DB.prepare("SELECT ambiente, webhook_ok, ativo FROM fin_integracoes WHERE tenant_id = ?1 AND provedor = 'ASAAS'")
			.bind(c.get("tdb").tenantId)
			.first<{ ambiente: string; webhook_ok: number; ativo: number }>();
		const ok = integ?.ativo === 1;
		return c.json({ liberado: await liberado(c), ligado: ok, ambiente: ok ? integ!.ambiente : null, webhookOk: ok ? !!integ!.webhook_ok : null });
	})

	/** Gerente liga o Asaas da loja (a mesma integração do Financeiro, se já existir é substituída). */
	.put("/integracao", requireGerente, async (c) => {
		if (!(await liberado(c))) throw new HTTPException(403, { message: "O Pix com confirmação automática ainda não foi liberado para esta loja. Fale com o suporte." });
		const d = z
			.object({ chave: z.string().trim().min(20, "Cole a chave de API completa do Asaas").max(300), ambiente: z.enum(["PRODUCAO", "SANDBOX"]) })
			.parse(await c.req.json());
		return c.json(await ligarAsaasLoja(c.env, c.get("tdb"), new URL(c.req.url).origin, c.get("auth").userId, { ...d, manterConta: true }));
	})

	/** Gera o QR Code do valor da venda. */
	.post("/cobrancas", async (c) => {
		const { valorCent } = z.object({ valorCent: z.number().int().min(1).max(100_000_000) }).parse(await c.req.json());
		if (!(await liberado(c))) throw new HTTPException(403, { message: "Pix com confirmação automática não liberado para esta loja." });
		const tdb = c.get("tdb");
		const cli = await asaasDaLoja(c.env, c.env.DB, tdb.tenantId);
		if (!cli) throw new HTTPException(409, { message: "Ligue o Asaas da loja em Configurações › Pix automático." });
		const loja = await c.env.DB.prepare("SELECT COALESCE(nome_fantasia, razao_social) AS nome FROM tenants WHERE id = ?1").bind(tdb.tenantId).first<{ nome: string }>();
		const id = uuid();
		const qr = await criarQrPixAsaas(cli, { valorCent, descricao: loja?.nome ?? "Venda", ref: `pdv:${id}`, expiraSeg: EXPIRA_SEG });
		await tdb.run(
			"INSERT INTO pix_cobrancas (tenant_id, id, externo_id, valor_cent, payload, user_id) VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
			id, qr.id, valorCent, qr.payload, c.get("auth").userId,
		);
		const cb = await tdb.first<Cobranca>("SELECT * FROM pix_cobrancas WHERE tenant_id = ?1 AND id = ?2", id);
		return c.json(resposta(cb!), 201);
	})

	/** O caixa pergunta a cada poucos segundos. Se o aviso não chegou, confere direto no Asaas. */
	.get("/cobrancas/:id", async (c) => {
		const tdb = c.get("tdb");
		const id = c.req.param("id");
		let cb = await tdb.first<Cobranca>("SELECT * FROM pix_cobrancas WHERE tenant_id = ?1 AND id = ?2", id);
		if (!cb) throw new HTTPException(404, { message: "Cobrança Pix não encontrada" });
		if (cb.status === "PENDENTE" && (!cb.verificado_em || Date.now() - Date.parse(cb.verificado_em) >= INTERVALO_CONSULTA_MS)) {
			await tdb.run("UPDATE pix_cobrancas SET verificado_em = strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE tenant_id = ?1 AND id = ?2", id);
			const cli = await asaasDaLoja(c.env, c.env.DB, tdb.tenantId);
			const pg = cli ? await pagamentoDoQrPix(cli, cb.externo_id).catch(() => null) : null;
			if (pg) {
				await marcarPixPago(tdb, id, pg);
				cb = (await tdb.first<Cobranca>("SELECT * FROM pix_cobrancas WHERE tenant_id = ?1 AND id = ?2", id))!;
			}
		}
		return c.json(resposta(cb));
	})

	/** Operador desistiu do Pix: apaga o QR no Asaas. Se já foi pago, avisa em vez de cancelar. */
	.delete("/cobrancas/:id", async (c) => {
		const tdb = c.get("tdb");
		const id = c.req.param("id");
		const cb = await tdb.first<Cobranca>("SELECT * FROM pix_cobrancas WHERE tenant_id = ?1 AND id = ?2", id);
		if (!cb) throw new HTTPException(404, { message: "Cobrança Pix não encontrada" });
		if (cb.status !== "PENDENTE") return c.json(resposta(cb));
		const cli = await asaasDaLoja(c.env, c.env.DB, tdb.tenantId);
		if (cli) {
			const pg = await pagamentoDoQrPix(cli, cb.externo_id).catch(() => null);
			if (pg) {
				await marcarPixPago(tdb, id, pg);
				return c.json(resposta((await tdb.first<Cobranca>("SELECT * FROM pix_cobrancas WHERE tenant_id = ?1 AND id = ?2", id))!));
			}
			await chamarAsaas(cli, "DELETE", `/pix/qrCodes/static/${encodeURIComponent(cb.externo_id)}`).catch((e) => console.error("apagar QR Pix", cb.externo_id, e));
		}
		await tdb.run("UPDATE pix_cobrancas SET status = 'CANCELADO' WHERE tenant_id = ?1 AND id = ?2 AND status = 'PENDENTE'", id);
		return c.json(resposta({ ...cb, status: "CANCELADO" }));
	});
