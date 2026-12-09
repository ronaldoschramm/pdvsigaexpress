import { Hono } from "hono";
import { HTTPException } from "hono/http-exception";
import { z } from "zod";
import type { AppEnv } from "../types";
import { requireGerente } from "../middleware/auth";
import { buscaAutomatica, lojasComBuscaAutomatica, requireModulo } from "../lib/modulos";
import { cotaNfce, gastarAvulsas } from "../lib/cota-nfce";
import { mesBrasilia, tabelaPlanos } from "../lib/planos";
import { uuid } from "../lib/crypto";
import { TenantDb } from "../lib/tenant-db";
import { AcbrErro, ambienteAcbr, cacheD1, ClienteAcbr, credenciaisAcbr } from "../fiscal/acbr";
import type { Ambiente } from "../fiscal/provider";
import {
	baixarXml, configurar, consultarManifestacao, distribuir, DistErro, ESCOPO_DIST, interpretar, intervaloEfetivo, manifestar, type Manifestacao,
} from "../lib/sefaz-dist";

/**
 * Adicional Compras › Notas na SEFAZ: NF-e emitidas contra o CNPJ da loja.
 * Busca pelo botão (padrão) ou automática no intervalo escolhido em Compras › Configuração (cron) ou pelo botão (no máximo 1x por hora, regra da SEFAZ);
 * o XML completo vira "Dar entrada" (mesma importação de Estoque › Importar NF-e). Só o gerente.
 */

const iso = (ms: number) => new Date(ms).toISOString();
const HORA = 3600e3;

type LojaDist = {
	cnpj: string; ambiente: Ambiente; razao_social: string; nome_fantasia: string | null; ie: string | null; email_fiscal: string | null; telefone: string | null;
	logradouro: string | null; numero: string | null; complemento: string | null; bairro: string | null; codigo_ibge: string | null; municipio: string | null;
	uf: string; cep: string | null; sefaz_dist_ativo: number; sefaz_dist_nsu: number; sefaz_dist_ultima: string | null; sefaz_dist_proxima: string | null;
	sefaz_dist_erro: string | null; sefaz_dist_intervalo: number;
};
const COLS_LOJA =
	"cnpj, ambiente, razao_social, nome_fantasia, ie, email_fiscal, telefone, logradouro, numero, complemento, bairro, codigo_ibge, municipio, uf, cep, sefaz_dist_ativo, sefaz_dist_nsu, sefaz_dist_ultima, sefaz_dist_proxima, sefaz_dist_erro, sefaz_dist_intervalo";

/** Cliente da ACBr no ambiente da loja (homologação/produção). null = modo treino ou plataforma sem credencial. */
function clienteDist(env: Env, ambiente: Ambiente): ClienteAcbr | null {
	const amb = ambienteAcbr(ambiente);
	const base = amb ? credenciaisAcbr(env, amb) : null;
	if (!base) return null;
	// Credencial própria da Distribuição NF-e (opcional); sem ela, usa a mesma da emissão.
	const e = env as Env & Record<string, string | undefined>;
	const id = amb === "prod" ? e.ACBR_PROD_DIST_CLIENT_ID : e.ACBR_DIST_CLIENT_ID;
	const secret = amb === "prod" ? e.ACBR_PROD_DIST_CLIENT_SECRET : e.ACBR_DIST_CLIENT_SECRET;
	const cred = id && secret ? { ...base, clientId: id, clientSecret: secret } : base;
	return new ClienteAcbr(cred, cacheD1(env.DB), ESCOPO_DIST);
}

const falhou = (e: unknown): never => {
	if (e instanceof DistErro || e instanceof AcbrErro) throw new HTTPException(e.status === 429 ? 429 : e.status === 400 || e.status === 422 ? 422 : 502, { message: `Ambiente criptografado: ${e.message}` });
	throw new HTTPException(502, { message: `Não foi possível falar com o ambiente criptografado: ${(e as Error).message}` });
};

/** Notas de fornecedor recebidas no mês (franquia do Compras) e notas avulsas para passar dela. */
export async function cotaCompras(db: D1Database, tenantId: string) {
	const { de, ate } = mesBrasilia();
	const [u, nfce] = await Promise.all([
		db.prepare("SELECT COUNT(*) AS n FROM compras_sefaz_notas WHERE tenant_id = ?1 AND criado_em >= ?2 AND criado_em < ?3").bind(tenantId, de, ate).first<{ n: number }>(),
		cotaNfce(db, tenantId),
	]);
	const franquia = tabelaPlanos().modulos.COMPRAS.notasMes ?? 120;
	const usadas = u?.n ?? 0;
	return { franquia, usadas, avulsas: nfce.saldo, bloqueada: usadas >= franquia && nfce.saldo <= 0 };
}

export const msgLimiteCompras = (franquia: number) =>
	`As ${franquia} notas de fornecedor do mês acabaram. A busca volta sozinha no dia 1º; para continuar agora, compre notas avulsas em engrenagem › Plano e adicionais (cada nota de fornecedor usa 1).`;

/**
 * Busca as novidades na SEFAZ e grava as notas. Usada pelo cron e pelo botão "Buscar agora".
 * `manual`: respeita 1 hora desde a última busca; o cron respeita a próxima busca agendada e só roda
 * com o Compras contratado (pago ou cortesia; no teste grátis a busca é só pelo botão).
 */
export async function buscarNotasSefaz(env: Env, tenantId: string, manual = false): Promise<{ novas: number; completas: number; vazio: boolean; aguardandoXml?: boolean }> {
	const tdb = new TenantDb(env.DB, tenantId);
	const agora = Date.now();
	const auto = await buscaAutomatica(env.DB, tenantId);
	if (!manual && !auto) return { novas: 0, completas: 0, vazio: true };
	// franquia de notas de fornecedor do mês: acabou e sem avulsas → não busca (não gasta crédito)
	const cota = await cotaCompras(env.DB, tenantId);
	if (cota.bloqueada) {
		const msg = msgLimiteCompras(cota.franquia);
		if (manual) throw new HTTPException(409, { message: msg });
		// cron: tenta de novo em 1 dia (virada do mês ou avulsas compradas)
		await env.DB.prepare("UPDATE tenants SET sefaz_dist_proxima = ?2, sefaz_dist_erro = ?3 WHERE id = ?1").bind(tenantId, iso(agora + 24 * HORA), msg).run();
		return { novas: 0, completas: 0, vazio: true };
	}
	// reserva a busca (cron e botão ao mesmo tempo não buscam duas vezes); a reserva vira a próxima busca em caso de queda
	const reserva = await env.DB.prepare(
		`UPDATE tenants SET sefaz_dist_proxima = ?2 WHERE id = ?1 AND sefaz_dist_ativo = 1
		    AND (sefaz_dist_ultima IS NULL OR sefaz_dist_ultima <= ?3)${manual ? "" : " AND (sefaz_dist_proxima IS NULL OR sefaz_dist_proxima <= ?4)"}`,
	).bind(tenantId, iso(agora + HORA), iso(agora - HORA), iso(agora)).run();
	if (!reserva.meta.changes) {
		if (manual) throw new HTTPException(429, { message: "A SEFAZ só permite uma busca por hora. A próxima é feita sozinha; tente de novo mais tarde." });
		return { novas: 0, completas: 0, vazio: true };
	}
	const loja = (await tdb.tenant<LojaDist>(COLS_LOJA))!;
	const api = clienteDist(env, loja.ambiente);
	if (!api) {
		await env.DB.prepare("UPDATE tenants SET sefaz_dist_erro = ?2 WHERE id = ?1").bind(tenantId, "Busca indisponível neste ambiente").run();
		return { novas: 0, completas: 0, vazio: true };
	}
	try {
		const r = await distribuir(api, loja.cnpj, loja.sefaz_dist_nsu);
		const { notas, eventos } = interpretar(r.documentos);
		const antes = new Set(
			(await tdb.all<{ chave: string }>("SELECT chave FROM compras_sefaz_notas WHERE tenant_id = ?1 AND chave IN (SELECT value FROM json_each(?2))", JSON.stringify(notas.map((n) => n.chave)))).map((x) => x.chave),
		);
		const stmts: D1PreparedStatement[] = notas.map((n) =>
			tdb.prepare(
				`INSERT INTO compras_sefaz_notas (tenant_id, chave, emitente_doc, emitente_nome, emitente_ie, serie, numero, valor_cent, autorizada_em, protocolo, tipo_nfe, completa, acbr_doc_id, manifestacao)
				 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, CASE WHEN ?12 = 1 THEN 'CIENCIA' END)
				 ON CONFLICT (tenant_id, chave) DO UPDATE SET
				   emitente_doc = COALESCE(excluded.emitente_doc, emitente_doc), emitente_nome = COALESCE(excluded.emitente_nome, emitente_nome),
				   emitente_ie = COALESCE(excluded.emitente_ie, emitente_ie), valor_cent = COALESCE(excluded.valor_cent, valor_cent),
				   autorizada_em = COALESCE(excluded.autorizada_em, autorizada_em), protocolo = COALESCE(excluded.protocolo, protocolo),
				   tipo_nfe = COALESCE(excluded.tipo_nfe, tipo_nfe), completa = MAX(completa, excluded.completa),
				   acbr_doc_id = COALESCE(excluded.acbr_doc_id, acbr_doc_id), manifestacao = COALESCE(manifestacao, excluded.manifestacao),
				   atualizado_em = strftime('%Y-%m-%dT%H:%M:%fZ','now')`,
				n.chave, n.emitenteDoc, n.emitenteNome, n.emitenteIe, n.serie, n.numero, n.valorCent, n.autorizadaEm, n.protocolo, n.tipoNfe, n.completa ? 1 : 0, n.acbrDocId,
			),
		);
		for (const e of eventos) {
			if (e.cancelada) stmts.push(tdb.prepare("UPDATE compras_sefaz_notas SET cancelada = 1, atualizado_em = strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE tenant_id = ?1 AND chave = ?2", e.chave));
			// manifestação feita por fora (ciência automática ou outro sistema): só preenche se ainda não há uma
			if (e.manifestacao) {
				stmts.push(tdb.prepare(
					"UPDATE compras_sefaz_notas SET manifestacao = COALESCE(manifestacao, ?3), manifestacao_status = COALESCE(manifestacao_status, 'REGISTRADO') WHERE tenant_id = ?1 AND chave = ?2",
					e.chave, e.manifestacao,
				));
			}
		}
		if (stmts.length) await tdb.batch(stmts);
		// notas novas além da franquia do mês gastam notas avulsas
		const novas = notas.filter((n) => !antes.has(n.chave)).length;
		const excedente = Math.max(0, cota.usadas + novas - Math.max(cota.usadas, cota.franquia));
		if (excedente) {
			const gastas = await gastarAvulsas(env.DB, tenantId, excedente);
			await tdb.run("INSERT INTO audit_log (tenant_id, id, user_id, acao, alvo, dados_json) VALUES (?1, ?2, NULL, 'COMPRAS_NOTAS_AVULSAS', ?1, ?3)", uuid(), JSON.stringify({ excedente, gastas }));
		}

		// XML completo guardado no R2 (o 1º download na ACBr é grátis, os seguintes não)
		const semXml = await tdb.all<{ chave: string; acbr_doc_id: string; autorizada_em: string | null }>(
			"SELECT chave, acbr_doc_id, autorizada_em FROM compras_sefaz_notas WHERE tenant_id = ?1 AND completa = 1 AND acbr_doc_id IS NOT NULL AND xml_r2_key IS NULL LIMIT 20",
		);
		for (const n of semXml) {
			const xml = await baixarXml(api, n.acbr_doc_id).catch(() => null);
			if (!xml) continue;
			const key = `${tenantId}/compras-sefaz/${(n.autorizada_em ?? iso(agora)).slice(0, 7)}/${n.chave}.xml`;
			await env.FILES.put(key, xml, { httpMetadata: { contentType: "application/xml" } });
			await tdb.run("UPDATE compras_sefaz_notas SET xml_r2_key = ?3 WHERE tenant_id = ?1 AND chave = ?2", n.chave, key);
		}

		// Resumo novo (sem XML ainda): a Ciência já foi dada; o XML completo costuma chegar na busca seguinte
		const aguardando = notas.some((n) => !n.completa);
		// sem busca automática (Compras em teste): nada agendado; o gerente clica de novo para trazer o XML
		const horas = intervaloEfetivo(auto, loja.sefaz_dist_intervalo);
		const proxima = !horas ? null : iso(agora + (aguardando ? 1 : horas) * HORA);
		await env.DB.prepare("UPDATE tenants SET sefaz_dist_nsu = ?2, sefaz_dist_ultima = ?3, sefaz_dist_proxima = ?4, sefaz_dist_erro = NULL WHERE id = ?1")
			.bind(tenantId, r.ultimoNsu, iso(agora), proxima)
			.run();
		return { novas, completas: notas.filter((n) => n.completa).length, vazio: r.vazio, aguardandoXml: aguardando };
	} catch (e) {
		const msg = e instanceof Error ? e.message : String(e);
		await env.DB.prepare("UPDATE tenants SET sefaz_dist_ultima = ?2, sefaz_dist_erro = ?3 WHERE id = ?1").bind(tenantId, iso(agora), msg.slice(0, 300)).run();
		throw e;
	}
}

/** Cron: lojas com a busca ligada, o Compras contratado e a próxima busca vencida (algumas por vez). */
export async function buscasAgendadas(env: Env, ctx: ExecutionContext) {
	const comAuto = await lojasComBuscaAutomatica(env.DB);
	const { results } = comAuto.length
		? await env.DB.prepare(
				`SELECT id FROM tenants WHERE sefaz_dist_ativo = 1 AND id IN (SELECT value FROM json_each(?2))
				    AND (sefaz_dist_proxima IS NULL OR sefaz_dist_proxima <= ?1) ORDER BY sefaz_dist_proxima LIMIT 5`,
			).bind(new Date().toISOString(), JSON.stringify(comAuto)).all<{ id: string }>()
		: { results: [] as { id: string }[] };
	for (const t of results) {
		// buscarNotasSefaz confere de novo o Compras (cancelado: para de buscar e não gasta crédito)
		ctx.waitUntil(buscarNotasSefaz(env, t.id).catch((e) => console.error("cron sefaz-dist", t.id, e)));
	}
	// manifestações que ficaram pendentes na SEFAZ
	const pend = await env.DB.prepare(
		"SELECT tenant_id, chave, manifestacao_id FROM compras_sefaz_notas WHERE manifestacao_status = 'PENDENTE' AND manifestacao_id IS NOT NULL AND manifestado_em > ?1 LIMIT 20",
	).bind(new Date(Date.now() - 3 * 86400e3).toISOString()).all<{ tenant_id: string; chave: string; manifestacao_id: string }>();
	for (const p of pend.results) {
		ctx.waitUntil((async () => {
			const loja = await env.DB.prepare("SELECT ambiente FROM tenants WHERE id = ?1").bind(p.tenant_id).first<{ ambiente: Ambiente }>();
			const api = loja && clienteDist(env, loja.ambiente);
			const r = api && (await consultarManifestacao(api, p.manifestacao_id));
			if (r && r.status !== "PENDENTE") {
				await env.DB.prepare("UPDATE compras_sefaz_notas SET manifestacao_status = ?3, manifestacao_motivo = ?4 WHERE tenant_id = ?1 AND chave = ?2")
					.bind(p.tenant_id, p.chave, r.status, r.motivo).run();
			}
		})().catch((e) => console.error("cron manifestacao", p.chave, e)));
	}
}

/** Registra a manifestação e grava o resultado na nota. */
async function registrarManifestacao(env: Env, tdb: TenantDb, loja: { cnpj: string; ambiente: Ambiente }, chave: string, tipo: Manifestacao, justificativa: string | null, userId: string) {
	const api = clienteDist(env, loja.ambiente);
	if (!api) throw new HTTPException(409, { message: "Manifestação indisponível neste ambiente" });
	const r = await manifestar(api, loja.cnpj, chave, tipo, justificativa).catch(falhou);
	await tdb.batch([
		tdb.prepare(
			`UPDATE compras_sefaz_notas SET manifestacao = CASE WHEN ?4 = 'REJEITADO' THEN manifestacao ELSE ?3 END, manifestacao_status = ?4, manifestacao_id = ?5,
			        manifestacao_motivo = ?6, manifestado_em = strftime('%Y-%m-%dT%H:%M:%fZ','now'), atualizado_em = strftime('%Y-%m-%dT%H:%M:%fZ','now')
			  WHERE tenant_id = ?1 AND chave = ?2`,
			chave, tipo, r.status, r.id, r.motivo,
		),
		tdb.prepare("INSERT INTO audit_log (tenant_id, id, user_id, acao, alvo, dados_json) VALUES (?1, ?2, ?3, 'NFE_MANIFESTACAO', ?4, ?5)", uuid(), userId, chave, JSON.stringify({ tipo, status: r.status, motivo: r.motivo })),
	]);
	return r;
}

/**
 * Depois de "Dar entrada" numa nota que veio da SEFAZ: confirma a operação (manifestação conclusiva),
 * se ninguém manifestou ainda de forma conclusiva. Falha não atrapalha a importação.
 */
export async function confirmarAoImportar(env: Env, tenantId: string, chave: string, userId: string) {
	const tdb = new TenantDb(env.DB, tenantId);
	const n = await tdb.first<{ manifestacao: string | null; manifestacao_status: string | null }>(
		"SELECT manifestacao, manifestacao_status FROM compras_sefaz_notas WHERE tenant_id = ?1 AND chave = ?2 AND cancelada = 0", chave,
	);
	if (!n || (n.manifestacao && n.manifestacao !== "CIENCIA" && n.manifestacao_status !== "REJEITADO")) return;
	const loja = (await tdb.tenant<{ cnpj: string; ambiente: Ambiente }>("cnpj, ambiente"))!;
	await registrarManifestacao(env, tdb, loja, chave, "CONFIRMACAO", null, userId).catch((e) => console.error("confirmar ao importar", chave, e));
}

/** Mês no formato AAAA-MM (pacote de XML). */
function mesValido(m: string | undefined): string {
	if (!m || !/^\d{4}-(0[1-9]|1[0-2])$/.test(m)) throw new HTTPException(400, { message: "Informe o mês (AAAA-MM)" });
	return m;
}

const certSchema = z.object({
	arquivoBase64: z.string().min(100, "Arquivo do certificado vazio").max(200_000, "Arquivo grande demais para um certificado A1"),
	senha: z.string().min(1, "Informe a senha do certificado").max(100),
});

export const comprasSefazRoutes = new Hono<AppEnv>()
	.use("/*", requireModulo("COMPRAS"), requireGerente)

	/** Situação da busca e as notas recebidas (mais recentes primeiro). */
	.get("/", async (c) => {
		const tdb = c.get("tdb");
		const loja = (await tdb.tenant<LojaDist>(COLS_LOJA))!;
		const [auto, cota] = await Promise.all([buscaAutomatica(c.env.DB, tdb.tenantId), cotaCompras(c.env.DB, tdb.tenantId)]);
		const notas = await tdb.all(
			`SELECT n.chave, n.emitente_doc, n.emitente_nome, n.serie, n.numero, n.valor_cent, n.autorizada_em, n.tipo_nfe, n.completa, n.cancelada,
			        (n.xml_r2_key IS NOT NULL OR n.acbr_doc_id IS NOT NULL) AS tem_xml, n.manifestacao, n.manifestacao_status, n.manifestacao_motivo, n.manifestado_em,
			        p.importado_em
			   FROM compras_sefaz_notas n LEFT JOIN purchase_imports p ON p.tenant_id = n.tenant_id AND p.chave = n.chave
			  WHERE n.tenant_id = ?1 ORDER BY COALESCE(n.autorizada_em, n.criado_em) DESC LIMIT 300`,
		);
		return c.json({
			ativo: !!loja.sefaz_dist_ativo,
			disponivel: !!clienteDist(c.env, loja.ambiente),
			ambiente: loja.ambiente,
			ultimaBusca: loja.sefaz_dist_ultima,
			proximaBusca: loja.sefaz_dist_ativo && auto ? loja.sefaz_dist_proxima : null,
			erro: loja.sefaz_dist_erro,
			// 0 = sem busca automática (Compras em teste: só pelo botão)
			intervaloHoras: intervaloEfetivo(auto, loja.sefaz_dist_intervalo),
			cota: { ...cota, mensagem: cota.bloqueada ? msgLimiteCompras(cota.franquia) : null },
			notas,
		});
	})

	/**
	 * Liga a busca: garante a loja e o certificado no ambiente criptografado (lojas que emitem pela DevNota
	 * ainda não estão lá) e liga a Ciência automática. Sem certificado lá: { precisaCertificado: true }.
	 */
	.post("/ativar", async (c) => {
		const body = (await c.req.json().catch(() => ({}))) as { certificado?: unknown };
		const cert = body.certificado ? certSchema.parse(body.certificado) : null;
		const tdb = c.get("tdb");
		const { tenantId, userId } = c.get("auth");
		const loja = (await tdb.tenant<LojaDist>(COLS_LOJA))!;
		if (loja.ambiente === "SANDBOX") throw new HTTPException(409, { message: "A busca de notas na SEFAZ não funciona no modo treino. Passe a loja para homologação ou produção." });
		const api = clienteDist(c.env, loja.ambiente);
		if (!api) throw new HTTPException(409, { message: "O ambiente criptografado ainda não está configurado na plataforma" });
		try {
			// 1) a loja precisa existir lá
			const emp = await api.call("GET", `/empresas/${loja.cnpj}`);
			if (emp.status === 404) {
				if (!loja.ie || !loja.logradouro || !loja.codigo_ibge || !loja.cep || !loja.bairro || !loja.numero || !loja.municipio) {
					throw new HTTPException(409, { message: "Complete o Cadastro fiscal da loja (Configurações) antes de ligar a busca de notas" });
				}
				if (!loja.email_fiscal) throw new HTTPException(409, { message: "Informe o e-mail da empresa no Cadastro fiscal (Configurações) antes de ligar a busca de notas" });
				await api.exigir("POST", "/empresas", {
					cpf_cnpj: loja.cnpj, nome_razao_social: loja.razao_social, ...(loja.nome_fantasia ? { nome_fantasia: loja.nome_fantasia } : {}),
					email: loja.email_fiscal, inscricao_estadual: loja.ie, ...(loja.telefone ? { fone: loja.telefone } : {}),
					endereco: {
						logradouro: loja.logradouro, numero: loja.numero, ...(loja.complemento ? { complemento: loja.complemento } : {}), bairro: loja.bairro,
						codigo_municipio: loja.codigo_ibge, cidade: loja.municipio, uf: loja.uf, cep: loja.cep, codigo_pais: "1058", pais: "Brasil",
					},
				});
			} else if (emp.status !== 200) throw new AcbrErro(emp.status, `HTTP ${emp.status}`);
			// 2) o certificado A1 (a SEFAZ só entrega as notas a quem prova ser a empresa)
			if (cert) await api.exigir("PUT", `/empresas/${loja.cnpj}/certificado`, { certificado: cert.arquivoBase64.replace(/^data:[^,]+,/, ""), password: cert.senha });
			else if ((await api.call("GET", `/empresas/${loja.cnpj}/certificado`)).status !== 200) return c.json({ ok: false, precisaCertificado: true });
			// 3) Ciência automática ligada
			await configurar(api, loja.cnpj, true);
		} catch (e) {
			if (e instanceof HTTPException) throw e;
			return falhou(e);
		}
		await c.env.DB.prepare("UPDATE tenants SET sefaz_dist_ativo = 1, sefaz_dist_proxima = NULL, sefaz_dist_erro = NULL WHERE id = ?1").bind(tenantId).run();
		await tdb.run("INSERT INTO audit_log (tenant_id, id, user_id, acao, alvo) VALUES (?1, ?2, ?3, 'SEFAZ_DIST_ATIVAR', ?4)", uuid(), userId, loja.cnpj);
		// primeira busca já (se a SEFAZ deixar); o resultado aparece ao recarregar a lista
		c.executionCtx.waitUntil(buscarNotasSefaz(c.env, tenantId, true).catch((e) => console.error("1a busca sefaz", tenantId, e)));
		return c.json({ ok: true });
	})

	/** Desliga a busca (para de gastar créditos). As notas já baixadas continuam na lista. */
	.post("/desativar", async (c) => {
		const tdb = c.get("tdb");
		const { tenantId, userId } = c.get("auth");
		const loja = (await tdb.tenant<LojaDist>(COLS_LOJA))!;
		const api = clienteDist(c.env, loja.ambiente);
		if (api) await configurar(api, loja.cnpj, false).catch(() => {}); // sem Ciência automática
		await c.env.DB.prepare("UPDATE tenants SET sefaz_dist_ativo = 0, sefaz_dist_proxima = NULL WHERE id = ?1").bind(tenantId).run();
		await tdb.run("INSERT INTO audit_log (tenant_id, id, user_id, acao, alvo) VALUES (?1, ?2, ?3, 'SEFAZ_DIST_DESATIVAR', ?4)", uuid(), userId, loja.cnpj);
		return c.json({ ok: true });
	})

	/** Busca agora (no máximo 1x por hora). */
	.post("/buscar", async (c) => {
		const loja = (await c.get("tdb").tenant<LojaDist>(COLS_LOJA))!;
		if (!loja.sefaz_dist_ativo) throw new HTTPException(409, { message: "Ligue a busca de notas primeiro" });
		const r = await buscarNotasSefaz(c.env, c.get("auth").tenantId, true).catch((e) => (e instanceof HTTPException ? Promise.reject(e) : falhou(e)));
		return c.json({ ok: true, ...r });
	})

	/** XML completo da nota (do R2; se ainda não estiver lá, baixa do ambiente criptografado e guarda). */
	.get("/notas/:chave/xml", async (c) => {
		const tdb = c.get("tdb");
		const chave = c.req.param("chave");
		const n = await tdb.first<{ xml_r2_key: string | null; acbr_doc_id: string | null; autorizada_em: string | null }>(
			"SELECT xml_r2_key, acbr_doc_id, autorizada_em FROM compras_sefaz_notas WHERE tenant_id = ?1 AND chave = ?2", chave,
		);
		if (!n) throw new HTTPException(404, { message: "Nota não encontrada" });
		if (n.xml_r2_key) {
			const obj = await c.env.FILES.get(n.xml_r2_key);
			if (obj) return new Response(obj.body, { headers: { "content-type": "application/xml; charset=utf-8", "content-disposition": `attachment; filename="${chave}.xml"` } });
		}
		if (!n.acbr_doc_id) throw new HTTPException(409, { message: "O XML completo desta nota ainda não chegou da SEFAZ. Ele costuma vir na próxima busca." });
		const loja = (await tdb.tenant<LojaDist>(COLS_LOJA))!;
		const api = clienteDist(c.env, loja.ambiente);
		const xml = api ? await baixarXml(api, n.acbr_doc_id).catch(falhou) : null;
		if (!xml) throw new HTTPException(409, { message: "O XML completo desta nota ainda não está disponível" });
		const key = `${c.get("auth").tenantId}/compras-sefaz/${(n.autorizada_em ?? new Date().toISOString()).slice(0, 7)}/${chave}.xml`;
		await c.env.FILES.put(key, xml, { httpMetadata: { contentType: "application/xml" } });
		await tdb.run("UPDATE compras_sefaz_notas SET xml_r2_key = ?3 WHERE tenant_id = ?1 AND chave = ?2", chave, key);
		return new Response(xml, { headers: { "content-type": "application/xml; charset=utf-8", "content-disposition": `attachment; filename="${chave}.xml"` } });
	})

	// ----- pacote do mês (Baixar todos os XML) -----
	/** Garante a cópia no R2 dos XML completos do mês (em lotes; o 1º download na ACBr é grátis). */
	.post("/xmls/preparar", async (c) => {
		const mes = mesValido(c.req.query("mes"));
		const tdb = c.get("tdb");
		const faltando = await tdb.all<{ chave: string; acbr_doc_id: string; autorizada_em: string | null }>(
			`SELECT chave, acbr_doc_id, autorizada_em FROM compras_sefaz_notas
			  WHERE tenant_id = ?1 AND substr(autorizada_em, 1, 7) = ?2 AND completa = 1 AND acbr_doc_id IS NOT NULL AND xml_r2_key IS NULL`,
			mes,
		);
		if (!faltando.length) return c.json({ baixados: 0, faltam: 0, falhas: [] });
		const loja = (await tdb.tenant<LojaDist>(COLS_LOJA))!;
		const api = clienteDist(c.env, loja.ambiente);
		if (!api) return c.json({ baixados: 0, faltam: faltando.length, falhas: faltando.map((n) => n.chave) });
		let baixados = 0;
		const falhas: string[] = [];
		for (const n of faltando.slice(0, 15)) {
			const xml = await baixarXml(api, n.acbr_doc_id).catch(() => null);
			if (!xml) {
				falhas.push(n.chave);
				continue;
			}
			const key = `${c.get("auth").tenantId}/compras-sefaz/${(n.autorizada_em ?? new Date().toISOString()).slice(0, 7)}/${n.chave}.xml`;
			await c.env.FILES.put(key, xml, { httpMetadata: { contentType: "application/xml" } });
			await tdb.run("UPDATE compras_sefaz_notas SET xml_r2_key = ?3 WHERE tenant_id = ?1 AND chave = ?2", n.chave, key);
			baixados++;
		}
		return c.json({ baixados, faltam: Math.max(faltando.length - baixados - falhas.length, 0), falhas });
	})

	/** Os XML guardados do mês, 50 por página. */
	.get("/xmls", async (c) => {
		const mes = mesValido(c.req.query("mes"));
		const pagina = Math.max(0, Number(c.req.query("pagina") ?? 0) || 0);
		const tdb = c.get("tdb");
		const notas = await tdb.all<{ chave: string; cancelada: number; xml_r2_key: string }>(
			`SELECT chave, cancelada, xml_r2_key FROM compras_sefaz_notas
			  WHERE tenant_id = ?1 AND substr(autorizada_em, 1, 7) = ?2 AND xml_r2_key IS NOT NULL ORDER BY autorizada_em, chave LIMIT 51 OFFSET ?3`,
			mes, pagina * 50,
		);
		const arquivos = [];
		for (const n of notas.slice(0, 50)) {
			const obj = await c.env.FILES.get(n.xml_r2_key);
			if (obj) arquivos.push({ chave: n.chave, cancelada: n.cancelada, xml: await obj.text() });
		}
		return c.json({ arquivos, proxima: notas.length > 50 ? pagina + 1 : null });
	})

	/** Todas as notas do mês (para a planilha-resumo e o LEIA-ME do pacote). */
	.get("/xmls/notas", async (c) => {
		const mes = mesValido(c.req.query("mes"));
		const notas = await c.get("tdb").all(
			`SELECT n.chave, n.emitente_doc, n.emitente_nome, n.serie, n.numero, n.valor_cent, n.autorizada_em, n.tipo_nfe, n.completa, n.cancelada,
			        (n.xml_r2_key IS NOT NULL OR n.acbr_doc_id IS NOT NULL) AS tem_xml, n.manifestacao, n.manifestacao_status, n.manifestacao_motivo, n.manifestado_em,
			        p.importado_em
			   FROM compras_sefaz_notas n LEFT JOIN purchase_imports p ON p.tenant_id = n.tenant_id AND p.chave = n.chave
			  WHERE n.tenant_id = ?1 AND substr(n.autorizada_em, 1, 7) = ?2 ORDER BY n.autorizada_em, n.chave`,
			mes,
		);
		return c.json({ notas });
	})

	/** Manifestação conclusiva: confirmar, desconhecer ou "operação não realizada" (com justificativa). */
	.post("/notas/:chave/manifestar", async (c) => {
		const d = z.object({
			tipo: z.enum(["CONFIRMACAO", "DESCONHECIMENTO", "NAO_REALIZADA"]),
			justificativa: z.string().trim().max(255).optional().nullable(),
		}).parse(await c.req.json());
		if (d.tipo === "NAO_REALIZADA" && (d.justificativa ?? "").length < 15) throw new HTTPException(422, { message: "Explique em pelo menos 15 letras por que a operação não foi realizada" });
		const tdb = c.get("tdb");
		const chave = c.req.param("chave");
		const n = await tdb.first("SELECT chave FROM compras_sefaz_notas WHERE tenant_id = ?1 AND chave = ?2", chave);
		if (!n) throw new HTTPException(404, { message: "Nota não encontrada" });
		const loja = (await tdb.tenant<{ cnpj: string; ambiente: Ambiente }>("cnpj, ambiente"))!;
		const r = await registrarManifestacao(c.env, tdb, loja, chave, d.tipo, d.tipo === "NAO_REALIZADA" ? d.justificativa! : null, c.get("auth").userId);
		if (r.status === "REJEITADO") throw new HTTPException(422, { message: `A SEFAZ recusou a manifestação${r.motivo ? `: ${r.motivo}` : ""}` });
		return c.json({ ok: true, status: r.status });
	});
