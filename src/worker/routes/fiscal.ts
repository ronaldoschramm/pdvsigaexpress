import { Hono } from "hono";
import { HTTPException } from "hono/http-exception";
import { z } from "zod";
import { uuid } from "../lib/crypto";
import { requireGerente } from "../middleware/auth";
import {
	credenciaisDevNota, devnotaAdmin, DevNotaErro, prontidaoNfce,
	type DadosEmpresa, type EmpresaDevNota,
} from "../fiscal/devnota-admin";
import { AcbrErro, acbrAdmin, cacheD1, ClienteAcbr, credenciaisAcbr, type AmbienteAcbr } from "../fiscal/acbr";
import { CRT, type Regime } from "../lib/fiscal-templates";
import type { AppEnv } from "../types";

const so = (s: string) => s.replace(/\D/g, "");

const cadastroSchema = z.object({
	razaoSocial: z.string().trim().min(2).max(120),
	nomeFantasia: z.string().trim().max(60).optional().nullable(),
	ie: z.string().transform(so).pipe(z.string().min(2, "Informe a Inscrição Estadual").max(14)),
	email: z.union([z.email("E-mail inválido"), z.literal("")]).optional().nullable(),
	cnae: z.string().transform(so).pipe(z.string().regex(/^(\d{7})?$/, "CNAE com 7 dígitos")).optional().nullable(),
	cep: z.string().transform(so).pipe(z.string().length(8, "CEP com 8 dígitos")),
	logradouro: z.string().trim().min(2),
	numero: z.string().trim().min(1).max(10),
	complemento: z.string().trim().max(60).optional().nullable(),
	bairro: z.string().trim().min(1),
	municipio: z.string().trim().min(2),
	codigoIbge: z.string().regex(/^\d{7}$/, "Código IBGE do município com 7 dígitos"),
	regimeNormal: z.enum(["REAL", "PRESUMIDO"]).optional().nullable(),
	csc: z
		.object({
			id: z.string().trim().regex(/^\d{1,6}$/, "ID do CSC: só números (ex.: 1 ou 000001)"),
			homologacao: z.string().trim().max(36).optional(),
			producao: z.string().trim().max(36).optional(),
		})
		.optional()
		.nullable(),
});

const certSchema = z.object({
	arquivoBase64: z.string().min(100, "Arquivo do certificado vazio").max(200_000, "Arquivo grande demais para um certificado A1"),
	senha: z.string().min(1, "Informe a senha do certificado").max(100),
});

type TenantCad = {
	cnpj: string; razao_social: string; nome_fantasia: string | null; ie: string | null; regime: string; regime_normal: string | null;
	email_fiscal: string | null; cnae: string | null; cep: string | null; logradouro: string | null; numero: string | null;
	complemento: string | null; bairro: string | null; municipio: string | null; codigo_ibge: string | null;
	devnota_company_uuid: string | null; devnota_token_enc: string | null; csc_configurado: number;
	certificado_validade: string | null; uf: string; emissor: string; telefone: string | null;
};

const COLS =
	"cnpj, razao_social, nome_fantasia, ie, uf, regime, regime_normal, email_fiscal, cnae, cep, logradouro, numero, complemento, bairro, municipio, codigo_ibge, devnota_company_uuid, devnota_token_enc, csc_configurado, certificado_validade, emissor, telefone";

const devnotaFalhou = (e: unknown): never => {
	if (e instanceof DevNotaErro) throw new HTTPException(e.status === 422 ? 422 : 502, { message: `Ambiente criptografado: ${e.message}` });
	throw new HTTPException(502, { message: `Não foi possível falar com o ambiente criptografado: ${(e as Error).message}` });
};

const acbrFalhou = (e: unknown): never => {
	if (e instanceof AcbrErro) throw new HTTPException(e.status === 400 || e.status === 422 ? 422 : 502, { message: `Ambiente criptografado: ${e.message}` });
	throw new HTTPException(502, { message: `Não foi possível falar com o ambiente criptografado: ${(e as Error).message}` });
};

/** Ambientes da ACBr com credencial na plataforma (a empresa é cadastrada em cada um). */
function clientesAcbr(env: Env) {
	return (["hom", "prod"] as AmbienteAcbr[]).flatMap((a) => {
		const cred = credenciaisAcbr(env, a);
		return cred ? [new ClienteAcbr(cred, cacheD1(env.DB))] : [];
	});
}

export const fiscalRoutes = new Hono<AppEnv>()
	/** Dados do cadastro fiscal + situação no emissor (certificado, prontidão para NFC-e). */
	.get("/", requireGerente, async (c) => {
		const t = await c.get("tdb").tenant<TenantCad>(COLS);
		if (!t) throw new HTTPException(404);
		const { devnota_token_enc, ...dados } = t;
		if (t.emissor === "ACBR") {
			const clientes = clientesAcbr(c.env);
			const pend: Record<AmbienteAcbr, string[]> = { hom: ["credencial"], prod: ["credencial"] };
			let validade: string | null = null;
			let erro: string | null = null;
			for (const api of clientes) {
				try {
					const r = await acbrAdmin.pendencias(api, t.cnpj);
					pend[api.creds.ambiente] = r.pendencias;
					validade ??= r.validade;
				} catch (e) {
					erro = (e as Error).message;
				}
			}
			if (validade && validade !== t.certificado_validade) {
				await c.env.DB.prepare("UPDATE tenants SET certificado_validade = ?2 WHERE id = ?1").bind(c.get("auth").tenantId, validade).run();
				dados.certificado_validade = validade;
			}
			return c.json({
				cadastro: dados,
				devnota: {
					emissor: "ACBr",
					configurada: clientes.length > 0,
					cadastrado: clientes.some((a) => !pend[a.creds.ambiente].includes("cadastro")),
					erro,
					certificado: validade ? { tipo: "A1", validade } : null,
					situacao: null,
					prontidao: { sandbox: true, homologacao: pend.hom, producao: pend.prod },
				},
			});
		}
		const cred = await credenciaisDevNota(c.env, devnota_token_enc);
		let empresa: EmpresaDevNota | null = null;
		let erroDevnota: string | null = null;
		if (cred && t.devnota_company_uuid) {
			try {
				empresa = await devnotaAdmin.buscar(cred, t.devnota_company_uuid);
				const validade = empresa?.status_certificado?.validade?.slice(0, 10) ?? null;
				if (validade && validade !== t.certificado_validade) {
					await c.env.DB.prepare("UPDATE tenants SET certificado_validade = ?2 WHERE id = ?1").bind(c.get("auth").tenantId, validade).run();
					dados.certificado_validade = validade;
				}
			} catch (e) {
				erroDevnota = (e as Error).message;
			}
		}
		return c.json({
			cadastro: dados,
			devnota: {
				emissor: "DevNota",
				cadastrado: !!t.devnota_company_uuid,
				configurada: !!cred,
				erro: erroDevnota,
				certificado: empresa?.status_certificado ?? null,
				situacao: empresa?.situacao_cadastro ?? null,
				prontidao: empresa ? prontidaoNfce(empresa) : null,
			},
		});
	})

	/** Salva o cadastro fiscal e cria/atualiza a empresa na DevNota (o UUID volta preenchido). */
	.put("/", requireGerente, async (c) => {
		const d = cadastroSchema.parse(await c.req.json());
		const { tenantId, userId } = c.get("auth");
		const tdb = c.get("tdb");
		const t = (await tdb.tenant<TenantCad>(COLS))!;
		if (t.regime === "NORMAL" && !d.regimeNormal) throw new HTTPException(422, { message: "Informe se a loja é Lucro Presumido ou Lucro Real" });

		await c.env.DB.prepare(
			`UPDATE tenants SET razao_social = ?2, nome_fantasia = ?3, ie = ?4, email_fiscal = ?5, cnae = ?6, cep = ?7, logradouro = ?8,
			   numero = ?9, complemento = ?10, bairro = ?11, municipio = ?12, codigo_ibge = ?13, regime_normal = ?14
			 WHERE id = ?1`,
		)
			.bind(tenantId, d.razaoSocial, d.nomeFantasia || null, d.ie, d.email || null, d.cnae || null, d.cep, d.logradouro, d.numero,
				d.complemento || null, d.bairro, d.municipio, d.codigoIbge, d.regimeNormal ?? null)
			.run();

		if (t.emissor === "ACBR") {
			const clientes = clientesAcbr(c.env);
			if (!clientes.length) return c.json({ ok: true, enviadoDevnota: false, aviso: "Dados salvos no PDV. O ambiente criptografado ainda não está configurado na plataforma, então nada foi enviado." });
			if (!d.email) throw new HTTPException(422, { message: "Informe o e-mail da empresa (o ambiente criptografado exige)" });
			let csc = !!t.csc_configurado;
			try {
				for (const api of clientes) {
					const codigo = api.creds.ambiente === "prod" ? d.csc?.producao : d.csc?.homologacao;
					const r = await acbrAdmin.salvarEmpresa(api, {
						cnpj: t.cnpj, nome: d.razaoSocial, nomeFantasia: d.nomeFantasia ?? null, email: d.email, ie: d.ie, fone: t.telefone,
						logradouro: d.logradouro, numero: d.numero, complemento: d.complemento ?? null, bairro: d.bairro, codigoIbge: d.codigoIbge,
						municipio: d.municipio, uf: t.uf, cep: d.cep, crt: CRT[t.regime as Regime] ?? 1,
						csc: d.csc?.id && codigo ? { id: Number(d.csc.id), codigo } : null,
					});
					csc ||= r.cscConfigurado;
				}
			} catch (e) {
				return acbrFalhou(e);
			}
			await c.env.DB.prepare("UPDATE tenants SET csc_configurado = ?2 WHERE id = ?1").bind(tenantId, csc ? 1 : 0).run();
			await tdb.run("INSERT INTO audit_log (tenant_id, id, user_id, acao, alvo) VALUES (?1, ?2, ?3, 'CADASTRO_FISCAL_ACBR', ?4)", uuid(), userId, t.cnpj);
			return c.json({ ok: true, enviadoDevnota: true, emissor: "ACBr" });
		}

		const cred = await credenciaisDevNota(c.env, t.devnota_token_enc);
		if (!cred) {
			return c.json({ ok: true, enviadoDevnota: false, aviso: "Dados salvos no PDV. O ambiente criptografado ainda não está configurado na plataforma, então nada foi enviado." });
		}

		const dados: DadosEmpresa = {
			cnpj: t.cnpj, nome: d.razaoSocial, nomeFantasia: d.nomeFantasia ?? null, email: d.email || null, cnae: d.cnae || null,
			codigoIbge: d.codigoIbge, cep: d.cep, logradouro: d.logradouro, numero: d.numero, bairro: d.bairro, complemento: d.complemento ?? null,
			regime: t.regime === "NORMAL" ? d.regimeNormal! : (t.regime as "MEI" | "SIMPLES"),
			ie: d.ie, csc: d.csc ?? undefined,
		};

		let empresa: EmpresaDevNota;
		try {
			if (t.devnota_company_uuid) {
				empresa = await devnotaAdmin.atualizar(cred, t.devnota_company_uuid, dados);
			} else {
				try {
					empresa = await devnotaAdmin.criar(cred, dados);
				} catch (e) {
					// CNPJ já cadastrado na conta (ex.: loja criada antes pelo painel): reaproveita a empresa existente.
					const existente = (await devnotaAdmin.listar(cred).catch(() => [])).find((x) => x.cnpj === t.cnpj);
					if (!existente) throw e;
					empresa = await devnotaAdmin.atualizar(cred, existente.uuid, dados);
				}
			}
		} catch (e) {
			return devnotaFalhou(e);
		}

		const cscOk = d.csc?.id && (d.csc.homologacao || d.csc.producao) ? 1 : t.csc_configurado;
		await c.env.DB.prepare("UPDATE tenants SET devnota_company_uuid = ?2, csc_configurado = ?3 WHERE id = ?1").bind(tenantId, empresa.uuid, cscOk).run();
		await tdb.run(
			"INSERT INTO audit_log (tenant_id, id, user_id, acao, alvo) VALUES (?1, ?2, ?3, 'CADASTRO_FISCAL_DEVNOTA', ?4)",
			uuid(), userId, empresa.uuid,
		);
		return c.json({ ok: true, enviadoDevnota: true, devnotaCompanyUuid: empresa.uuid, prontidao: prontidaoNfce(empresa) });
	})

	/** Repassa o certificado A1 para a DevNota. Nada do certificado é gravado no PDV. */
	.post("/certificado", requireGerente, async (c) => {
		const { arquivoBase64, senha } = certSchema.parse(await c.req.json());
		const { tenantId, userId } = c.get("auth");
		const t = (await c.get("tdb").tenant<TenantCad>(COLS))!;
		if (t.emissor === "ACBR") {
			const clientes = clientesAcbr(c.env);
			if (!clientes.length) throw new HTTPException(409, { message: "O ambiente criptografado ainda não está configurado na plataforma" });
			let validade: string | null = null;
			try {
				for (const api of clientes) {
					const r = await acbrAdmin.enviarCertificado(api, t.cnpj, arquivoBase64.replace(/^data:[^,]+,/, ""), senha);
					validade ??= r.validade;
				}
			} catch (e) {
				if (e instanceof AcbrErro && e.status === 404) throw new HTTPException(409, { message: "Salve o cadastro fiscal antes de enviar o certificado" });
				return acbrFalhou(e);
			}
			await c.env.DB.prepare("UPDATE tenants SET certificado_validade = ?2 WHERE id = ?1").bind(tenantId, validade).run();
			await c
				.get("tdb")
				.run("INSERT INTO audit_log (tenant_id, id, user_id, acao, dados_json) VALUES (?1, ?2, ?3, 'CERTIFICADO_ENVIADO', ?4)", uuid(), userId, JSON.stringify({ validade, emissor: "ACBR" }));
			return c.json({ ok: true, validade });
		}
		const cred = await credenciaisDevNota(c.env, t.devnota_token_enc);
		if (!cred) throw new HTTPException(409, { message: "O ambiente criptografado ainda não está configurado na plataforma" });
		if (!t.devnota_company_uuid) throw new HTTPException(409, { message: "Salve o cadastro fiscal antes de enviar o certificado" });

		let r: { validade: string; ativo: boolean };
		try {
			r = await devnotaAdmin.enviarCertificado(cred, t.devnota_company_uuid, arquivoBase64.replace(/^data:[^,]+,/, ""), senha);
		} catch (e) {
			return devnotaFalhou(e);
		}
		const validade = r.validade?.slice(0, 10) ?? null;
		await c.env.DB.prepare("UPDATE tenants SET certificado_validade = ?2 WHERE id = ?1").bind(tenantId, validade).run();
		await c
			.get("tdb")
			.run("INSERT INTO audit_log (tenant_id, id, user_id, acao, dados_json) VALUES (?1, ?2, ?3, 'CERTIFICADO_ENVIADO', ?4)", uuid(), userId, JSON.stringify({ validade }));
		return c.json({ ok: true, validade });
	});
