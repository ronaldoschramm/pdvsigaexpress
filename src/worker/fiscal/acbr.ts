/**
 * ACBr API — https://dev.acbr.api.br  (compatível com a API da Nuvem Fiscal; NFC-e modelo 65, leiaute 4.00)
 *
 * Diferenças para a DevNota:
 * - A nota vai no leiaute da SEFAZ (infNFe em JSON): o PDV calcula totais, ICMS, PIS/COFINS e pagamentos.
 * - Autenticação OAuth2 (client_credentials). O token vale 30 dias e só pode ser pedido 4 vezes por hora:
 *   fica guardado (memória + D1) e é renovado um dia antes de vencer.
 * - Não existe "sandbox de mentira": o ambiente de testes da ACBr transmite para a SEFAZ de homologação
 *   e exige certificado ICP-Brasil verdadeiro. O modo treino do PDV continua usando o emissor simulado.
 * - Cada documento é identificado pelo `id` da ACBr (guardado em provider_nota_id / provider_ref).
 *
 * Este arquivo só importa tipos, para poder ser testado direto no Node (tests/acbr-adapter.test.mts).
 */
import type { Ambiente, CancelResultado, EmissaoResultado, FiscalProvider, InutilizacaoPedido, InutilizacaoResultado, NfcePayload, NfePayload } from "./provider";

export type AmbienteAcbr = "hom" | "prod";

export const ACBR_URLS = {
	auth: "https://auth.acbr.api.br/realms/ACBrAPI/protocol/openid-connect/token",
	hom: "https://hom.acbr.api.br",
	prod: "https://prod.acbr.api.br",
};

/** Permissões pedidas no token (a credencial precisa ter pelo menos estas no console da ACBr). */
export const ACBR_ESCOPO = "empresa nfce";
/** NF-e (adicional de notas): token separado, para uma credencial sem "nfe" não derrubar a NFC-e. */
export const ACBR_ESCOPO_NFE = "empresa nfe";

/** Ambiente da ACBr para cada ambiente do PDV. SANDBOX (modo treino) não usa a ACBr. */
export const ambienteAcbr = (a: Ambiente): AmbienteAcbr | null => (a === "PRODUCAO" ? "prod" : a === "HOMOLOGACAO" ? "hom" : null);
const tpAmbTexto = (a: AmbienteAcbr) => (a === "prod" ? "producao" : "homologacao");

// ---------------------------------------------------------------------------
// Token OAuth2
// ---------------------------------------------------------------------------

export interface AcbrCreds {
	clientId: string;
	clientSecret: string;
	baseUrl: string;
	authUrl: string;
	ambiente: AmbienteAcbr;
}

/** Credenciais da plataforma para o ambiente. Secrets: ACBR_CLIENT_ID/SECRET (homologação) e ACBR_PROD_CLIENT_ID/SECRET (produção). */
export function credenciaisAcbr(env: Env, ambiente: AmbienteAcbr): AcbrCreds | null {
	const e = env as Env & Record<string, string | undefined>;
	const id = ambiente === "prod" ? e.ACBR_PROD_CLIENT_ID : e.ACBR_CLIENT_ID;
	const secret = ambiente === "prod" ? e.ACBR_PROD_CLIENT_SECRET : e.ACBR_CLIENT_SECRET;
	if (!id || !secret) return null;
	return {
		clientId: id,
		clientSecret: secret,
		// URLs trocáveis só para testes locais (servidor falso)
		baseUrl: (ambiente === "prod" ? e.ACBR_PROD_URL : e.ACBR_HOM_URL) || ACBR_URLS[ambiente],
		authUrl: e.ACBR_AUTH_URL || ACBR_URLS.auth,
		ambiente,
	};
}

/** Onde o token fica guardado entre requisições (D1 em produção; memória nos testes). */
export interface CacheToken {
	ler(chave: string): Promise<{ valor: string; expiraEm: number } | null>;
	gravar(chave: string, valor: string, expiraEm: number): Promise<void>;
}

export function cacheD1(db: D1Database): CacheToken {
	return {
		ler: (chave) =>
			db.prepare("SELECT valor, expira_em AS expiraEm FROM plataforma_cache WHERE chave = ?1").bind(chave).first<{ valor: string; expiraEm: number }>(),
		gravar: async (chave, valor, expiraEm) => {
			await db
				.prepare("INSERT INTO plataforma_cache (chave, valor, expira_em) VALUES (?1, ?2, ?3) ON CONFLICT(chave) DO UPDATE SET valor = ?2, expira_em = ?3")
				.bind(chave, valor, expiraEm)
				.run();
		},
	};
}

const MARGEM_RENOVACAO = 24 * 3600e3; // renova com 1 dia de folga
const memoria = new Map<string, { valor: string; expiraEm: number }>();

// Sem "parameter properties" nas classes: o arquivo roda direto no Node (tipos apenas removidos) nos testes.
export class AcbrErro extends Error {
	readonly status: number;
	readonly codigo?: string;
	constructor(status: number, message: string, codigo?: string) {
		super(message);
		this.status = status;
		this.codigo = codigo;
	}
}

/** Token válido (memória → D1 → pede um novo). `renovar` descarta o guardado (ex.: a API respondeu 401). */
export async function tokenAcbr(c: AcbrCreds, cache: CacheToken, renovar = false, escopo = ACBR_ESCOPO): Promise<string> {
	const chave = `acbr_token:${c.ambiente}:${c.clientId}${escopo === ACBR_ESCOPO ? "" : `:${escopo}`}`;
	const agora = Date.now();
	if (!renovar) {
		const m = memoria.get(chave);
		if (m && m.expiraEm - agora > MARGEM_RENOVACAO) return m.valor;
		const d = await cache.ler(chave).catch(() => null);
		if (d && d.expiraEm - agora > MARGEM_RENOVACAO) {
			memoria.set(chave, d);
			return d.valor;
		}
	}
	const res = await fetch(c.authUrl, {
		method: "POST",
		headers: { "content-type": "application/x-www-form-urlencoded" },
		body: new URLSearchParams({ grant_type: "client_credentials", client_id: c.clientId, client_secret: c.clientSecret, scope: escopo }),
		signal: AbortSignal.timeout(10_000),
	});
	const j = (await res.json().catch(() => ({}))) as { access_token?: string; expires_in?: number; error?: string; error_description?: string };
	if (!res.ok || !j.access_token) {
		const msg =
			j.error === "invalid_client" ? "Credencial do ambiente criptografado inválida. Avise o suporte"
			: j.error === "invalid_scope" ? "Credencial do ambiente criptografado sem as permissões necessárias. Avise o suporte"
			: res.status === 429 ? "Limite de acessos ao ambiente criptografado atingido. Tente de novo em alguns minutos"
			: `Falha ao acessar o ambiente criptografado (HTTP ${res.status}${j.error_description ? `: ${j.error_description}` : ""})`;
		throw new AcbrErro(res.status, msg);
	}
	const valor = { valor: j.access_token, expiraEm: agora + (j.expires_in ?? 3600) * 1000 };
	memoria.set(chave, valor);
	await cache.gravar(chave, valor.valor, valor.expiraEm).catch(() => {});
	return valor.valor;
}

// ---------------------------------------------------------------------------
// Chamadas HTTP
// ---------------------------------------------------------------------------

interface Resposta {
	status: number;
	json: Record<string, unknown>;
	texto: string;
}

export class ClienteAcbr {
	readonly creds: AcbrCreds;
	private readonly cache: CacheToken;
	private readonly escopo: string;
	constructor(creds: AcbrCreds, cache: CacheToken, escopo = ACBR_ESCOPO) {
		this.creds = creds;
		this.cache = cache;
		this.escopo = escopo;
	}

	/** Arquivo binário (DANFE em PDF). null = não disponível. */
	async binario(path: string): Promise<ArrayBuffer | null> {
		const enviar = async (renovar: boolean) =>
			fetch(`${this.creds.baseUrl}${path}`, {
				headers: { Authorization: `Bearer ${await tokenAcbr(this.creds, this.cache, renovar, this.escopo)}`, Accept: "application/pdf" },
				signal: AbortSignal.timeout(20_000),
			});
		let res = await enviar(false);
		if (res.status === 401) res = await enviar(true);
		return res.ok ? res.arrayBuffer() : null;
	}

	async call(method: string, path: string, body?: unknown, accept = "application/json"): Promise<Resposta> {
		const enviar = async (renovar: boolean) => {
			const token = await tokenAcbr(this.creds, this.cache, renovar, this.escopo);
			return fetch(`${this.creds.baseUrl}${path}`, {
				method,
				headers: { Authorization: `Bearer ${token}`, Accept: accept, ...(body ? { "Content-Type": "application/json" } : {}) },
				body: body ? JSON.stringify(body) : undefined,
				signal: AbortSignal.timeout(15_000),
			});
		};
		let res = await enviar(false);
		if (res.status === 401) res = await enviar(true); // token revogado/expirado antes da hora: pede outro uma vez
		const texto = await res.text();
		let json: Record<string, unknown> = {};
		try {
			json = texto ? JSON.parse(texto) : {};
		} catch {
			/* XML ou texto puro */
		}
		return { status: res.status, json, texto };
	}

	/** Igual a call, mas lança AcbrErro com mensagem amigável quando a resposta não é 2xx. */
	async exigir<T>(method: string, path: string, body?: unknown): Promise<T> {
		const r = await this.call(method, path, body);
		if (r.status >= 200 && r.status < 300) return r.json as T;
		throw new AcbrErro(r.status, mensagemErro(r), codigoErro(r));
	}
}

const codigoErro = (r: Resposta) => (r.json.error as { code?: string } | undefined)?.code;

/** Mensagem de um erro HTTP da ACBr API ({ error: { code, message, errors? } }). */
export function mensagemErro(r: Resposta): string {
	const e = (r.json.error ?? {}) as { code?: string; message?: string; errors?: unknown };
	const detalhes = Array.isArray(e.errors)
		? e.errors.map((x) => (typeof x === "string" ? x : ((x as { message?: string }).message ?? JSON.stringify(x)))).join(" | ")
		: "";
	const amigavel: Record<number, string> = {
		401: "Credencial do ambiente criptografado inválida ou expirada. Avise o suporte",
		402: "Os créditos de emissão da plataforma acabaram. Avise o suporte",
		403: "Credencial do ambiente criptografado sem permissão para esta ação. Avise o suporte",
		429: "Muitas requisições por minuto no ambiente criptografado. Aguarde alguns segundos",
	};
	const base = amigavel[r.status] ?? e.message ?? `HTTP ${r.status}`;
	return detalhes ? `${base}: ${detalhes}` : base;
}

// ---------------------------------------------------------------------------
// Montagem da NFC-e (leiaute 4.00)
// ---------------------------------------------------------------------------

/** Meios de pagamento da NFC-e (tPag). */
const TPAG: Record<string, string> = { DINHEIRO: "01", CREDITO: "03", DEBITO: "04", FIADO: "05", VALE: "05", PIX: "17" };

/** Fuso de cada UF (horário de Brasília = -03:00). */
const FUSO: Record<string, string> = { AC: "-05:00", AM: "-04:00", RO: "-04:00", RR: "-04:00", MT: "-04:00", MS: "-04:00" };

/** Data/hora no fuso da UF, no formato da SEFAZ (AAAA-MM-DDThh:mm:ss-03:00). */
export function dataHoraSefaz(uf: string, agora = new Date()): string {
	const fuso = FUSO[uf] ?? "-03:00";
	const horas = Number(fuso.slice(0, 3));
	return `${new Date(agora.getTime() + horas * 3600e3).toISOString().slice(0, 19)}${fuso}`;
}

const cent = (reais: number) => Math.round(reais * 100);
const reais = (c: number) => c / 100;
/** Total do item em centavos: preço (centavos) × quantidade (milésimos), como no resto do PDV. */
const totalItemCent = (valorUnitario: number, quantidade: number) => Math.round((cent(valorUnitario) * Math.round(quantidade * 1000)) / 1000);

/**
 * Código de barras aceito pela SEFAZ como GTIN (cEAN): 8, 12, 13 ou 14 números, dígito verificador certo
 * e prefixo GS1 de produto. Códigos de uso interno da loja (prefixo 2), restritos (020–029, 040–059)
 * e de cupons (980–999) são recusados pela SEFAZ (rejeições 611 e 882): nesses casos a nota vai com "SEM GTIN".
 */
export function gtinValido(codigo: string | null | undefined): boolean {
	const g = (codigo ?? "").trim();
	if (!/^(\d{8}|\d{12,14})$/.test(g) || /^0+$/.test(g)) return false;
	// Dígito verificador GS1: pesos 3 e 1 alternados a partir da direita (sem o próprio dígito)
	const corpo = g.slice(0, -1);
	let soma = 0;
	for (let k = 0; k < corpo.length; k++) soma += Number(corpo[corpo.length - 1 - k]) * (k % 2 === 0 ? 3 : 1);
	if ((10 - (soma % 10)) % 10 !== Number(g[g.length - 1])) return false;
	if (g.length === 8) return g[0] !== "0" && g[0] !== "2";
	// Prefixo no formato GTIN-13: GTIN-12 ganha um 0 na frente; GTIN-14 perde o indicador de embalagem
	const g13 = g.length === 12 ? `0${g}` : g.length === 14 ? g.slice(1) : g;
	const prefixo = Number(g13.slice(0, 3));
	return !((prefixo >= 20 && prefixo <= 29) || (prefixo >= 40 && prefixo <= 59) || (prefixo >= 200 && prefixo <= 299) || prefixo >= 980);
}

/** Valor em centavos de uma alíquota (%) sobre uma base em centavos. */
const sobre = (baseCent: number, pct: number) => Math.round((baseCent * pct) / 100);
/** Percentual com até 4 casas (evita 0.1 * 0.9 = 0.09000000000000001 no JSON). */
const pct4 = (n: number) => Math.round(n * 1e4) / 1e4;

/**
 * Grupo ICMS do item e o ICMS próprio em centavos.
 * Regime normal: CST 00 é tributado pela alíquota do perfil fiscal (base = valor do item menos desconto);
 * 40/41/50 sem ICMS; 60 = ICMS já recolhido por substituição tributária.
 */
export function grupoIcms(crt: number, cst: string, orig: number, baseCent: number, icmsPct: number | null | undefined): { grupo: Record<string, unknown>; vBC: number; vICMS: number } | { erro: string } {
	if (crt !== 3) {
		if (["102", "103", "300", "400"].includes(cst)) return { grupo: { ICMSSN102: { orig, CSOSN: cst } }, vBC: 0, vICMS: 0 };
		if (cst === "500") return { grupo: { ICMSSN500: { orig, CSOSN: cst } }, vBC: 0, vICMS: 0 };
		if (cst === "900") return { grupo: { ICMSSN900: { orig, CSOSN: cst } }, vBC: 0, vICMS: 0 };
		return { erro: `CSOSN ${cst} ainda não é aceito pelo ambiente criptografado (use 102, 103, 300, 400, 500 ou 900)` };
	}
	if (cst === "00") {
		if (icmsPct == null || !(icmsPct > 0)) return { erro: "CST 00 precisa da alíquota do ICMS no perfil fiscal (Configurações › Reforma tributária › ICMS)" };
		const vICMS = sobre(baseCent, icmsPct);
		return { grupo: { ICMS00: { orig, CST: cst, modBC: 3, vBC: reais(baseCent), pICMS: pct4(icmsPct), vICMS: reais(vICMS) } }, vBC: baseCent, vICMS };
	}
	if (["40", "41", "50"].includes(cst)) return { grupo: { ICMS40: { orig, CST: cst } }, vBC: 0, vICMS: 0 };
	if (cst === "60") return { grupo: { ICMS60: { orig, CST: cst } }, vBC: 0, vICMS: 0 };
	if (/^\d{3}$/.test(cst)) return { erro: `O perfil fiscal usa o CSOSN ${cst} (Simples Nacional), mas a loja é do regime normal: use CST 00, 40, 41 ou 60` };
	return { erro: `CST ${cst} do ICMS ainda não é aceito pelo ambiente criptografado (use 00, 40, 41, 50 ou 60)` };
}

/**
 * PIS/COFINS do item e o valor em centavos.
 * Simples/MEI: sem destaque (valor zero). Regime normal, CST 01/02: alíquota da loja (Presumido 0,65% e 3%;
 * Real 1,65% e 7,6%) sobre o valor do item sem o ICMS (Lei 14.592/2023).
 */
export function grupoPisCofins(cst: string, tributo: "PIS" | "COFINS", crt: number, baseCent: number, aliq: number | null | undefined): { grupo: Record<string, unknown>; valor: number } | { erro: string } {
	const n = Number(cst);
	const p = tributo === "PIS" ? "pPIS" : "pCOFINS";
	const v = tributo === "PIS" ? "vPIS" : "vCOFINS";
	if (n === 1 || n === 2) {
		if (crt !== 3) return { grupo: { [`${tributo}Aliq`]: { CST: cst, vBC: 0, [p]: 0, [v]: 0 } }, valor: 0 };
		if (aliq == null) return { erro: `Falta a alíquota do ${tributo} da loja (Configurações › Reforma tributária › PIS/COFINS)` };
		const valor = sobre(baseCent, aliq);
		return { grupo: { [`${tributo}Aliq`]: { CST: cst, vBC: reais(baseCent), [p]: pct4(aliq), [v]: reais(valor) } }, valor };
	}
	if (n >= 4 && n <= 9) return { grupo: { [`${tributo}NT`]: { CST: cst } }, valor: 0 };
	return { grupo: { [`${tributo}Outr`]: { CST: cst, vBC: 0, [p]: 0, [v]: 0 } }, valor: 0 };
}

/**
 * Alíquotas de referência do IBS/CBS no período de transição (LC 214/2025), usadas quando a loja não informa:
 * 2026: CBS 0,9% e IBS 0,1% (estadual); 2027–2028: IBS 0,05% estadual + 0,05% municipal (a CBS vem da loja).
 */
export function aliquotasIbsCbsReferencia(dia: string): { ibsUf: number; ibsMun: number; cbs: number | null } | null {
	const ano = Number(dia.slice(0, 4));
	if (ano <= 2026) return { ibsUf: 0.1, ibsMun: 0, cbs: 0.9 };
	if (ano <= 2028) return { ibsUf: 0.05, ibsMun: 0.05, cbs: null };
	return null;
}

/** Grupo IBSCBS (leiaute da SEFAZ) a partir do grupo da loja (formato DevNota, montado em ibscbs.ts). */
export function grupoIbsCbsSefaz(g: Record<string, unknown>, vBC: number, dia: string): { grupo: Record<string, unknown>; vIBSUF: number; vIBSMun: number; vCBS: number } | { erro: string } {
	const cst = String(g.situacaoTributaria ?? "");
	const cClassTrib = String(g.classificacaoTributaria ?? "");
	if (cst !== "000" && cst !== "200") return { erro: `CST ${cst} do IBS/CBS ainda não é aceito pelo ambiente criptografado (use 000 ou 200)` };
	const ref = aliquotasIbsCbsReferencia(dia);
	const num = (k: string) => (typeof g[k] === "number" ? (g[k] as number) : null);
	const pUF = num("aliquotaIBSEstadual") ?? ref?.ibsUf;
	const pMun = num("aliquotaIBSMunicipal") ?? ref?.ibsMun;
	const pCBS = num("aliquotaCBS") ?? ref?.cbs;
	if (pUF == null || pMun == null || pCBS == null) return { erro: "Informe as alíquotas do IBS e da CBS em Configurações › Reforma tributária (peça ao contador)" };
	const red = cst === "200" ? (num("percentualReducaoCBS") ?? 0) : 0;
	if (cst === "200" && !(red > 0)) return { erro: "CST 200 do IBS/CBS precisa do percentual de redução no perfil fiscal" };
	const parte = (p: number) => {
		const efetiva = pct4(p * (1 - red / 100));
		const valor = sobre(vBC, efetiva);
		return { p: pct4(p), efetiva, valor, ...(red > 0 ? { gRed: { pRedAliq: pct4(red), pAliqEfet: efetiva } } : {}) };
	};
	const uf = parte(pUF);
	const mun = parte(pMun);
	const cbs = parte(pCBS);
	return {
		grupo: {
			CST: cst,
			cClassTrib,
			gIBSCBS: {
				vBC: reais(vBC),
				gIBSUF: { pIBSUF: uf.p, ...(uf.gRed ? { gRed: uf.gRed } : {}), vIBSUF: reais(uf.valor) },
				gIBSMun: { pIBSMun: mun.p, ...(mun.gRed ? { gRed: mun.gRed } : {}), vIBSMun: reais(mun.valor) },
				vIBS: reais(uf.valor + mun.valor),
				gCBS: { pCBS: cbs.p, ...(cbs.gRed ? { gRed: cbs.gRed } : {}), vCBS: reais(cbs.valor) },
			},
		},
		vIBSUF: uf.valor,
		vIBSMun: mun.valor,
		vCBS: cbs.valor,
	};
}

/**
 * Pedido de emissão no formato da ACBr API (NfePedidoEmissao).
 * Totais em centavos para não acumular erro de arredondamento; desconto do item já inclui o rateio do total.
 */
export function montarNfceAcbr(p: NfcePayload, ambiente: AmbienteAcbr, agora = new Date()) {
	const cMun = p.emitente.codigoMunicipio ?? "";
	if (!/^\d{7}$/.test(cMun)) return { erro: "Falta o código IBGE do município da loja: preencha o Cadastro fiscal" };
	if (!p.emitente.ie) return { erro: "Falta a Inscrição Estadual da loja: preencha o Cadastro fiscal" };
	const crt = p.emitente.crt;
	const homolog = ambiente === "hom";
	// Dia da emissão em Brasília: define as alíquotas de referência do IBS/CBS
	const dia = new Date(agora.getTime() - 3 * 3600e3).toISOString().slice(0, 10);

	const det = [];
	let vProd = 0;
	let vDesc = 0;
	const t = { vBC: 0, vICMS: 0, vPIS: 0, vCOFINS: 0, vBCIBSCBS: 0, vIBSUF: 0, vIBSMun: 0, vCBS: 0 };
	let temIbsCbs = false;
	for (const [k, i] of p.itens.entries()) {
		const bruto = totalItemCent(i.valorUnitario, i.quantidade);
		const desc = cent(i.desconto);
		const falha = (e: string) => ({ erro: `Item ${i.seq} (${i.descricao}): ${e}` });
		const icms = grupoIcms(crt, i.csosnCst, i.origem, bruto - desc, i.icmsPct);
		if ("erro" in icms) return falha(icms.erro);
		// PIS/COFINS sobre o valor do item sem o ICMS; IBS/CBS sobre o valor sem ICMS, PIS e COFINS (NT 2025.002)
		const basePis = bruto - desc - icms.vICMS;
		const pis = grupoPisCofins(i.pisCofinsCst, "PIS", crt, basePis, p.emitente.pisPct);
		if ("erro" in pis) return falha(pis.erro);
		const cofins = grupoPisCofins(i.pisCofinsCst, "COFINS", crt, basePis, p.emitente.cofinsPct);
		if ("erro" in cofins) return falha(cofins.erro);
		let ibsCbs: Record<string, unknown> | null = null;
		if (crt === 3) {
			// Regime normal: grupo IBS/CBS obrigatório desde 03/08/2026
			if (!i.ibsCbs) return falha("perfil fiscal sem CST/cClassTrib do IBS/CBS (Configurações › Reforma tributária)");
			const vBCIbs = basePis - pis.valor - cofins.valor;
			const g = grupoIbsCbsSefaz(i.ibsCbs, vBCIbs, dia);
			if ("erro" in g) return falha(g.erro);
			ibsCbs = g.grupo;
			temIbsCbs = true;
			t.vBCIBSCBS += vBCIbs;
			t.vIBSUF += g.vIBSUF;
			t.vIBSMun += g.vIBSMun;
			t.vCBS += g.vCBS;
		}
		t.vBC += icms.vBC;
		t.vICMS += icms.vICMS;
		t.vPIS += pis.valor;
		t.vCOFINS += cofins.valor;
		vProd += bruto;
		vDesc += desc;
		const gtin = gtinValido(i.ean) ? i.ean!.trim() : "SEM GTIN";
		det.push({
			nItem: k + 1,
			prod: {
				cProd: i.codigo.slice(0, 60),
				cEAN: gtin,
				// Na homologação a SEFAZ exige este texto no 1º item
				xProd: homolog && k === 0 ? "NOTA FISCAL EMITIDA EM AMBIENTE DE HOMOLOGACAO - SEM VALOR FISCAL" : i.descricao.slice(0, 120),
				NCM: i.ncm,
				...(i.cest ? { CEST: i.cest } : {}),
				CFOP: i.cfop,
				uCom: i.unidade,
				qCom: i.quantidade,
				vUnCom: i.valorUnitario,
				vProd: reais(bruto),
				cEANTrib: gtin,
				uTrib: i.unidade,
				qTrib: i.quantidade,
				vUnTrib: i.valorUnitario,
				...(desc > 0 ? { vDesc: reais(desc) } : {}),
				indTot: 1,
			},
			imposto: { ICMS: icms.grupo, PIS: pis.grupo, COFINS: cofins.grupo, ...(ibsCbs ? { IBSCBS: ibsCbs } : {}) },
		});
	}
	const vNF = vProd - vDesc;

	// vPag = valor entregue em cada forma (o troco sai do dinheiro); soma(vPag) − vTroco = vNF
	const troco = p.pagamentos.reduce((a, f) => a + cent(f.troco), 0);
	const detPag = p.pagamentos.map((f) => {
		const tPag = TPAG[f.forma] ?? "99";
		return {
			indPag: 0,
			tPag,
			...(tPag === "99" ? { xPag: f.forma.slice(0, 60) } : {}),
			vPag: reais(cent(f.valor) + cent(f.troco)),
			// Cartão e Pix sem integração com a maquininha: tpIntegra 2 (pagamento não integrado)
			...(["03", "04", "17"].includes(tPag) ? { card: { tpIntegra: 2 } } : {}),
		};
	});

	const doc = p.destinatario?.documento.replace(/\D/g, "");
	return {
		pedido: {
			ambiente: tpAmbTexto(ambiente),
			referencia: p.referencia,
			infNFe: {
				versao: "4.00",
				ide: {
					cUF: Number(cMun.slice(0, 2)),
					natOp: "VENDA",
					mod: 65,
					serie: p.serie,
					nNF: p.numero,
					dhEmi: dataHoraSefaz(p.emitente.uf, agora),
					tpNF: 1,
					idDest: 1,
					cMunFG: cMun,
					tpImp: 4,
					tpEmis: 1,
					tpAmb: homolog ? 2 : 1,
					finNFe: 1,
					indFinal: 1,
					indPres: 1,
					procEmi: 0,
					verProc: "PDV SigaExpress",
				},
				emit: { CNPJ: p.emitente.cnpj, IE: p.emitente.ie.replace(/\D/g, ""), CRT: crt },
				...(doc ? { dest: { ...(doc.length === 11 ? { CPF: doc } : { CNPJ: doc }), indIEDest: 9 } } : {}),
				det,
				total: {
					ICMSTot: {
						vBC: reais(t.vBC), vICMS: reais(t.vICMS), vICMSDeson: 0, vFCP: 0, vBCST: 0, vST: 0, vFCPST: 0, vFCPSTRet: 0,
						vProd: reais(vProd), vFrete: 0, vSeg: 0, vDesc: reais(vDesc), vII: 0, vIPI: 0, vIPIDevol: 0,
						vPIS: reais(t.vPIS), vCOFINS: reais(t.vCOFINS), vOutro: 0, vNF: reais(vNF),
					},
					// IBS/CBS: em 2026 é informativo e não soma no vNF
					...(temIbsCbs
						? {
								IBSCBSTot: {
									vBCIBSCBS: reais(t.vBCIBSCBS),
									gIBS: {
										gIBSUF: { vDif: 0, vDevTrib: 0, vIBSUF: reais(t.vIBSUF) },
										gIBSMun: { vDif: 0, vDevTrib: 0, vIBSMun: reais(t.vIBSMun) },
										vIBS: reais(t.vIBSUF + t.vIBSMun),
										vCredPres: 0,
										vCredPresCondSus: 0,
									},
									gCBS: { vDif: 0, vDevTrib: 0, vCBS: reais(t.vCBS), vCredPres: 0, vCredPresCondSus: 0 },
								},
							}
						: {}),
				},
				transp: { modFrete: 9 },
				pag: { detPag, ...(troco > 0 ? { vTroco: reais(troco) } : {}) },
				...(p.informacoesComplementares ? { infAdic: { infCpl: p.informacoesComplementares.slice(0, 5000) } } : {}),
			},
		},
	};
}

// ---------------------------------------------------------------------------
// Montagem da NF-e (modelo 55, leiaute 4.00) — adicional de notas
// ---------------------------------------------------------------------------

/** Meios de pagamento da NF-e (tPag). */
const TPAG_NFE: Record<string, string> = {
	DINHEIRO: "01", CREDITO: "03", DEBITO: "04", CREDITO_LOJA: "05", FIADO: "05", BOLETO: "15", PIX: "17", TRANSFERENCIA: "18", SEM_PAGAMENTO: "90",
};

/** Texto obrigatório no DANFE das empresas do Simples Nacional (ME/EPP). */
export const TEXTO_SIMPLES = "DOCUMENTO EMITIDO POR ME OU EPP OPTANTE PELO SIMPLES NACIONAL. NAO GERA DIREITO A CREDITO FISCAL DE IPI.";

/**
 * CFOP da venda dentro do estado (5xxx) → para outro estado (6xxx). 5405 (ST já retido) vira 6404.
 * Não contribuinte de outro estado: 6107 (produção própria) ou 6108 (revenda).
 */
export function cfopInterestadual(cfop: string, naoContribuinte = false): string {
	if (naoContribuinte) return cfop === "5101" || cfop === "6101" ? "6107" : "6108";
	if (cfop === "5405") return "6404";
	return /^5\d{3}$/.test(cfop) ? `6${cfop.slice(1)}` : cfop;
}

const SUL_SUDESTE_SEM_ES = new Set(["PR", "SC", "RS", "SP", "RJ", "MG"]);
/**
 * Alíquota interestadual do ICMS: 4% para importados (origem 1, 2, 3 e 8; Res. Senado 13/2012);
 * 7% do Sul/Sudeste (menos ES) para Norte, Nordeste, Centro-Oeste e ES; 12% nos demais casos.
 */
export function aliquotaInterestadual(ufOrigem: string, ufDestino: string, origem: number): number {
	if ([1, 2, 3, 8].includes(origem)) return 4;
	return SUL_SUDESTE_SEM_ES.has(ufOrigem) && !SUL_SUDESTE_SEM_ES.has(ufDestino) ? 7 : 12;
}

/**
 * DIFAL do item (centavos). Base única: (base) × (interna − interestadual). Base dupla (LC 190/2022):
 * tira o ICMS da origem, "põe por dentro" a alíquota do destino e desconta o ICMS da origem.
 */
export function calcularDifal(baseCent: number, pInter: number, pDest: number, pFcp: number, baseDupla: boolean) {
	const icmsOrigem = sobre(baseCent, pInter);
	if (!baseDupla) {
		return { vBC: baseCent, vICMSUFDest: Math.max(sobre(baseCent, pDest - pInter), 0), vFCP: sobre(baseCent, pFcp) };
	}
	const base = Math.round((baseCent - icmsOrigem) / (1 - (pDest + pFcp) / 100));
	return { vBC: base, vICMSUFDest: Math.max(sobre(base, pDest) - icmsOrigem, 0), vFCP: sobre(base, pFcp) };
}

/** Divide um valor (centavos) entre os itens, proporcional ao valor de cada um; os centavos que sobram vão para os maiores. */
export function ratear(valores: number[], total: number): number[] {
	const soma = valores.reduce((a, v) => a + v, 0);
	if (!total || !soma) return valores.map(() => 0);
	const partes = valores.map((v) => Math.floor((v * total) / soma));
	let resto = total - partes.reduce((a, v) => a + v, 0);
	const ordem = valores.map((v, i) => [v, i] as const).sort((a, b) => b[0] - a[0]);
	for (let k = 0; resto > 0; k = (k + 1) % ordem.length, resto--) partes[ordem[k][1]]++;
	return partes;
}

const so = (s: string | null | undefined) => (s ?? "").replace(/\D/g, "");

/**
 * Pedido de emissão da NF-e no formato da ACBr API. Mesmos cálculos de ICMS, PIS/COFINS e IBS/CBS da NFC-e;
 * a mais: destinatário com endereço, frete (rateado nos itens), cobrança (duplicatas) e operação interestadual.
 */
export function montarNfeAcbr(p: NfePayload, ambiente: AmbienteAcbr, agora = new Date()) {
	const cMun = p.emitente.codigoMunicipio ?? "";
	if (!/^\d{7}$/.test(cMun)) return { erro: "Falta o código IBGE do município da loja: preencha o Cadastro fiscal" };
	if (!p.emitente.ie) return { erro: "Falta a Inscrição Estadual da loja: preencha o Cadastro fiscal" };
	if (!p.itens.length) return { erro: "Inclua pelo menos um item" };
	if (p.itens.length > 990) return { erro: "A NF-e aceita no máximo 990 itens" };
	const crt = p.emitente.crt;
	const homolog = ambiente === "hom";
	const dia = new Date(agora.getTime() - 3 * 3600e3).toISOString().slice(0, 10);

	// Destinatário
	const d = p.destinatario;
	const doc = so(d.documento);
	if (doc.length !== 11 && doc.length !== 14) return { erro: "CPF ou CNPJ do destinatário inválido" };
	if (!d.nome?.trim()) return { erro: "Informe o nome do destinatário" };
	const e = d.endereco;
	if (!e?.logradouro?.trim() || !e.numero?.trim() || !e.bairro?.trim() || !e.municipio?.trim()) return { erro: "Endereço do destinatário incompleto (rua, número, bairro e cidade)" };
	if (!/^\d{7}$/.test(e.codigoIbge ?? "")) return { erro: "Falta o código IBGE da cidade do destinatário (preencha pelo CEP)" };
	if (!/^[A-Z]{2}$/.test(e.uf ?? "")) return { erro: "UF do destinatário inválida" };
	if (so(e.cep).length !== 8) return { erro: "CEP do destinatário inválido" };
	// CPF nunca é contribuinte de ICMS: consumidor final
	const indIEDest = doc.length === 11 ? 9 : d.indIEDest;
	const ie = so(d.ie);
	if (indIEDest === 1 && !ie) return { erro: "Destinatário contribuinte do ICMS: informe a Inscrição Estadual (ou marque isento/não contribuinte)" };
	const indFinal = indIEDest === 9 ? 1 : p.indFinal;
	const interestadual = e.uf !== p.emitente.uf;
	// Não contribuinte de outro estado: DIFAL. Regime normal destaca o grupo ICMSUFDest em cada item;
	// Simples/MEI não informam o grupo (recolhem o DIFAL por guia, quando o estado cobra).
	const temDifal = interestadual && indFinal === 1 && indIEDest === 9 && crt === 3;
	if (temDifal && !(p.difal && p.difal.pICMSUFDest > 0)) {
		return { erro: `Venda para consumidor final de outro estado (${e.uf}): informe a alíquota interna do ICMS de lá para o cálculo do DIFAL (confira com o contador)` };
	}

	// Frete rateado nos itens (entra no vNF e nas bases)
	const freteCent = cent(p.frete || 0);
	if (freteCent < 0) return { erro: "Frete inválido" };
	const brutos = p.itens.map((i) => totalItemCent(i.valorUnitario, i.quantidade));
	const fretes = ratear(brutos.map((b, k) => b - cent(p.itens[k].desconto)), freteCent);

	const det = [];
	let vProd = 0;
	let vDesc = 0;
	const t = { vBC: 0, vICMS: 0, vPIS: 0, vCOFINS: 0, vBCIBSCBS: 0, vIBSUF: 0, vIBSMun: 0, vCBS: 0, vICMSUFDest: 0, vFCPUFDest: 0 };
	let temIbsCbs = false;
	for (const [k, i] of p.itens.entries()) {
		const bruto = brutos[k];
		// Para outro estado o ICMS próprio usa a alíquota interestadual, não a interna do perfil
		const pInter = interestadual ? aliquotaInterestadual(p.emitente.uf, e.uf, i.origem) : null;
		const desc = cent(i.desconto);
		if (desc > bruto) return { erro: `Item ${i.seq} (${i.descricao}): desconto maior que o valor do item` };
		const frete = fretes[k];
		const falha = (x: string) => ({ erro: `Item ${i.seq} (${i.descricao}): ${x}` });
		const icms = grupoIcms(crt, i.csosnCst, i.origem, bruto - desc + frete, pInter ?? i.icmsPct);
		if ("erro" in icms) return falha(icms.erro);
		let icmsUfDest: Record<string, unknown> | null = null;
		if (temDifal) {
			const dif = p.difal!;
			const c = calcularDifal(bruto - desc + frete, pInter!, dif.pICMSUFDest, dif.pFCPUFDest || 0, dif.baseDupla);
			icmsUfDest = {
				vBCUFDest: reais(c.vBC),
				...(dif.pFCPUFDest > 0 ? { vBCFCPUFDest: reais(c.vBC), pFCPUFDest: pct4(dif.pFCPUFDest) } : {}),
				pICMSUFDest: pct4(dif.pICMSUFDest),
				pICMSInter: pInter,
				pICMSInterPart: 100,
				...(dif.pFCPUFDest > 0 ? { vFCPUFDest: reais(c.vFCP) } : {}),
				vICMSUFDest: reais(c.vICMSUFDest),
				vICMSUFRemet: 0,
			};
			t.vICMSUFDest += c.vICMSUFDest;
			if (dif.pFCPUFDest > 0) t.vFCPUFDest += c.vFCP;
		}
		const basePis = bruto - desc + frete - icms.vICMS;
		const pis = grupoPisCofins(i.pisCofinsCst, "PIS", crt, basePis, p.emitente.pisPct);
		if ("erro" in pis) return falha(pis.erro);
		const cofins = grupoPisCofins(i.pisCofinsCst, "COFINS", crt, basePis, p.emitente.cofinsPct);
		if ("erro" in cofins) return falha(cofins.erro);
		let ibsCbs: Record<string, unknown> | null = null;
		if (crt === 3) {
			if (!i.ibsCbs) return falha("perfil fiscal sem CST/cClassTrib do IBS/CBS (Configurações › Reforma tributária)");
			const vBCIbs = basePis - pis.valor - cofins.valor;
			const g = grupoIbsCbsSefaz(i.ibsCbs, vBCIbs, dia);
			if ("erro" in g) return falha(g.erro);
			ibsCbs = g.grupo;
			temIbsCbs = true;
			t.vBCIBSCBS += vBCIbs;
			t.vIBSUF += g.vIBSUF;
			t.vIBSMun += g.vIBSMun;
			t.vCBS += g.vCBS;
		}
		t.vBC += icms.vBC;
		t.vICMS += icms.vICMS;
		t.vPIS += pis.valor;
		t.vCOFINS += cofins.valor;
		vProd += bruto;
		vDesc += desc;
		const gtin = gtinValido(i.ean) ? i.ean!.trim() : "SEM GTIN";
		const cfop = interestadual ? cfopInterestadual(i.cfop, indFinal === 1 && indIEDest === 9) : i.cfop;
		det.push({
			nItem: k + 1,
			prod: {
				cProd: i.codigo.slice(0, 60),
				cEAN: gtin,
				xProd: i.descricao.slice(0, 120),
				NCM: i.ncm,
				...(i.cest ? { CEST: i.cest } : {}),
				CFOP: cfop,
				uCom: i.unidade,
				qCom: i.quantidade,
				vUnCom: i.valorUnitario,
				vProd: reais(bruto),
				cEANTrib: gtin,
				uTrib: i.unidade,
				qTrib: i.quantidade,
				vUnTrib: i.valorUnitario,
				...(frete > 0 ? { vFrete: reais(frete) } : {}),
				...(desc > 0 ? { vDesc: reais(desc) } : {}),
				indTot: 1,
			},
			imposto: { ICMS: icms.grupo, ...(icmsUfDest ? { ICMSUFDest: icmsUfDest } : {}), PIS: pis.grupo, COFINS: cofins.grupo, ...(ibsCbs ? { IBSCBS: ibsCbs } : {}) },
		});
	}
	const vNF = vProd - vDesc + freteCent;

	// Pagamento e cobrança
	const pg = p.pagamento;
	let pag: Record<string, unknown>;
	let cobr: Record<string, unknown> | null = null;
	if (pg.tipo === "SEM_PAGAMENTO") {
		pag = { detPag: [{ indPag: 0, tPag: "90", vPag: 0 }] };
	} else {
		const tPag = TPAG_NFE[pg.forma] ?? "99";
		const card = ["03", "04", "17"].includes(tPag) ? { card: { tpIntegra: 2 } } : {};
		pag = { detPag: [{ indPag: pg.tipo === "PRAZO" ? 1 : 0, tPag, ...(tPag === "99" ? { xPag: "Outros" } : {}), vPag: reais(vNF), ...card }] };
		if (pg.tipo === "PRAZO") {
			if (!pg.duplicatas.length) return { erro: "Venda a prazo: informe as parcelas (vencimento e valor)" };
			if (pg.duplicatas.length > 120) return { erro: "No máximo 120 parcelas" };
			const soma = pg.duplicatas.reduce((a, x) => a + cent(x.valor), 0);
			if (soma !== vNF) return { erro: `A soma das parcelas (${(soma / 100).toFixed(2)}) precisa ser igual ao total da nota (${(vNF / 100).toFixed(2)})` };
			const antes = pg.duplicatas.find((x) => !/^\d{4}-\d{2}-\d{2}$/.test(x.vencimento) || x.vencimento < dia);
			if (antes) return { erro: "Vencimento das parcelas precisa ser hoje ou depois" };
			cobr = {
				fat: { nFat: String(p.numero), vOrig: reais(vNF), vDesc: 0, vLiq: reais(vNF) },
				dup: pg.duplicatas.map((x, k) => ({ nDup: String(k + 1).padStart(3, "0"), dVenc: x.vencimento, vDup: reais(cent(x.valor)) })),
			};
		}
	}

	// Transporte
	const tr = p.transportadora;
	const trDoc = so(tr?.documento);
	const transporta = tr && (tr.nome || trDoc)
		? {
				...(trDoc.length === 14 ? { CNPJ: trDoc } : trDoc.length === 11 ? { CPF: trDoc } : {}),
				...(tr.nome ? { xNome: tr.nome.slice(0, 60) } : {}),
				...(so(tr.ie) ? { IE: so(tr.ie) } : {}),
				...(tr.endereco ? { xEnder: tr.endereco.slice(0, 60) } : {}),
				...(tr.municipio ? { xMun: tr.municipio.slice(0, 60) } : {}),
				...(tr.uf ? { UF: tr.uf } : {}),
			}
		: null;
	const v = p.volumes;
	const vol = v && (v.quantidade || v.pesoBruto || v.pesoLiquido)
		? [{
				...(v.quantidade ? { qVol: Math.round(v.quantidade) } : {}),
				...(v.especie ? { esp: v.especie.slice(0, 60) } : {}),
				...(v.pesoLiquido ? { pesoL: Math.round(v.pesoLiquido * 1000) / 1000 } : {}),
				...(v.pesoBruto ? { pesoB: Math.round(v.pesoBruto * 1000) / 1000 } : {}),
			}]
		: null;

	const infCpl = [crt !== 3 ? TEXTO_SIMPLES : "", p.informacoesComplementares?.trim() ?? ""].filter(Boolean).join(" ").slice(0, 5000);
	const fone = so(e.fone);
	return {
		pedido: {
			ambiente: tpAmbTexto(ambiente),
			referencia: p.referencia,
			infNFe: {
				versao: "4.00",
				ide: {
					cUF: Number(cMun.slice(0, 2)),
					natOp: (p.natOp || "VENDA DE MERCADORIA").slice(0, 60),
					mod: 55,
					serie: p.serie,
					nNF: p.numero,
					dhEmi: dataHoraSefaz(p.emitente.uf, agora),
					dhSaiEnt: dataHoraSefaz(p.emitente.uf, agora),
					tpNF: 1,
					idDest: interestadual ? 2 : 1,
					cMunFG: cMun,
					tpImp: 1,
					tpEmis: 1,
					tpAmb: homolog ? 2 : 1,
					finNFe: 1,
					indFinal,
					indPres: p.indPres,
					// Fora da loja (internet, entrega): venda sem intermediador (marketplace)
					...(p.indPres !== 1 ? { indIntermed: 0 } : {}),
					procEmi: 0,
					verProc: "PDV SigaExpress",
				},
				emit: { CNPJ: p.emitente.cnpj, IE: p.emitente.ie.replace(/\D/g, ""), CRT: crt },
				dest: {
					...(doc.length === 11 ? { CPF: doc } : { CNPJ: doc }),
					// Na homologação a SEFAZ exige este texto no nome do destinatário
					xNome: homolog ? "NF-E EMITIDA EM AMBIENTE DE HOMOLOGACAO - SEM VALOR FISCAL" : d.nome.trim().slice(0, 60),
					enderDest: {
						xLgr: e.logradouro.trim().slice(0, 60), nro: e.numero.trim().slice(0, 60), ...(e.complemento?.trim() ? { xCpl: e.complemento.trim().slice(0, 60) } : {}),
						xBairro: e.bairro.trim().slice(0, 60), cMun: e.codigoIbge, xMun: e.municipio.trim().slice(0, 60), UF: e.uf, CEP: so(e.cep),
						cPais: "1058", xPais: "Brasil", ...(fone.length >= 10 ? { fone } : {}),
					},
					indIEDest,
					...(indIEDest === 1 ? { IE: ie } : {}),
					...(d.email?.trim() ? { email: d.email.trim().slice(0, 60) } : {}),
				},
				det,
				total: {
					ICMSTot: {
						vBC: reais(t.vBC), vICMS: reais(t.vICMS), vICMSDeson: 0,
						// DIFAL: pago pela loja à UF de destino, não entra no total da nota
						...(temDifal ? { vFCPUFDest: reais(t.vFCPUFDest), vICMSUFDest: reais(t.vICMSUFDest), vICMSUFRemet: 0 } : {}),
						vFCP: 0, vBCST: 0, vST: 0, vFCPST: 0, vFCPSTRet: 0,
						vProd: reais(vProd), vFrete: reais(freteCent), vSeg: 0, vDesc: reais(vDesc), vII: 0, vIPI: 0, vIPIDevol: 0,
						vPIS: reais(t.vPIS), vCOFINS: reais(t.vCOFINS), vOutro: 0, vNF: reais(vNF),
					},
					...(temIbsCbs
						? {
								IBSCBSTot: {
									vBCIBSCBS: reais(t.vBCIBSCBS),
									gIBS: {
										gIBSUF: { vDif: 0, vDevTrib: 0, vIBSUF: reais(t.vIBSUF) },
										gIBSMun: { vDif: 0, vDevTrib: 0, vIBSMun: reais(t.vIBSMun) },
										vIBS: reais(t.vIBSUF + t.vIBSMun),
										vCredPres: 0,
										vCredPresCondSus: 0,
									},
									gCBS: { vDif: 0, vDevTrib: 0, vCBS: reais(t.vCBS), vCredPres: 0, vCredPresCondSus: 0 },
								},
							}
						: {}),
				},
				transp: { modFrete: p.modFrete, ...(transporta ? { transporta } : {}), ...(vol ? { vol } : {}) },
				...(cobr ? { cobr } : {}),
				pag,
				...(infCpl ? { infAdic: { infCpl } } : {}),
			},
		},
		totalCent: vNF,
		difalCent: temDifal ? t.vICMSUFDest + t.vFCPUFDest : 0,
	};
}

// ---------------------------------------------------------------------------
// Provider
// ---------------------------------------------------------------------------

interface DfeAcbr {
	id?: string;
	status?: string; // pendente | autorizado | rejeitado | denegado | encerrado | cancelado | erro
	numero?: number;
	chave?: string;
	autorizacao?: { status?: string; codigo_status?: number; motivo_status?: string; numero_protocolo?: string; mensagem?: string };
}

interface EventoAcbr {
	id?: string;
	status?: string; // pendente | registrado | rejeitado | erro
	codigo_status?: number;
	motivo_status?: string;
	numero_protocolo?: string;
	mensagem?: string;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const ESPERAS = [800, 1200, 1500, 2000, 2500];

export class AcbrProvider implements FiscalProvider {
	readonly nome = "ACBr";

	private readonly api: ClienteAcbr;
	private readonly cnpj: string;
	private readonly esperas: number[];
	/** "nfce" (modelo 65, caixa) ou "nfe" (modelo 55, adicional de notas): mesmos caminhos na ACBr. */
	readonly doc: "nfce" | "nfe";
	constructor(api: ClienteAcbr, cnpj: string, esperas = ESPERAS, doc: "nfce" | "nfe" = "nfce") {
		this.api = api;
		this.cnpj = cnpj;
		this.esperas = esperas;
		this.doc = doc;
	}

	private get ambiente() {
		return this.api.creds.ambiente;
	}

	/** Converte o documento da ACBr no resultado do PDV. Autorizada: já baixa o XML (1º download é grátis). */
	private async resultado(d: DfeAcbr): Promise<EmissaoResultado> {
		const st = d.status ?? "";
		if (st === "pendente") return { status: "PROCESSANDO", providerRef: d.id };
		if (st === "autorizado") {
			const xml = d.id ? await this.obterXml({ notaId: d.id, chave: d.chave ?? "" }).catch(() => null) : null;
			return {
				status: "AUTORIZADA",
				chave: d.chave ?? "",
				numero: d.numero,
				protocolo: d.autorizacao?.numero_protocolo,
				providerRef: d.id,
				notaId: d.id,
				...(xml ? { xml } : {}),
			};
		}
		const a = d.autorizacao ?? {};
		return {
			status: "REJEITADA",
			codigo: String(a.codigo_status ?? (st || "erro")),
			motivo: a.motivo_status || a.mensagem || (st === "denegado" ? "Uso denegado pela SEFAZ" : "Erro na emissão pelo ambiente criptografado"),
		};
	}

	private async aguardar(id: string): Promise<EmissaoResultado> {
		for (const espera of this.esperas) {
			await sleep(espera);
			const r = await this.consultar({ protocolo: id, referencia: "", ambiente: "HOMOLOGACAO" });
			if (r.status !== "PROCESSANDO") return r;
		}
		return { status: "PROCESSANDO", providerRef: id };
	}

	async emitir(p: NfcePayload): Promise<EmissaoResultado> {
		const m = montarNfceAcbr(p, this.ambiente);
		if ("erro" in m) return { status: "REJEITADA", codigo: "PDV", motivo: m.erro! };
		return this.enviar(m.pedido, p.referencia);
	}

	/** NF-e modelo 55 (use com doc = "nfe"). */
	async emitirNfe(p: NfePayload): Promise<EmissaoResultado> {
		const m = montarNfeAcbr(p, this.ambiente);
		if ("erro" in m) return { status: "REJEITADA", codigo: "PDV", motivo: m.erro! };
		return this.enviar(m.pedido, p.referencia);
	}

	private async enviar(pedido: { referencia: string }, referencia: string): Promise<EmissaoResultado> {
		const p = { referencia };
		let r = await this.api.call("POST", `/${this.doc}`, pedido);
		if (r.status >= 500) throw new Error(`Ambiente criptografado indisponível (HTTP ${r.status})`);
		if (r.status >= 400) {
			const ja = await this.porReferencia(p.referencia);
			// Mesma venda já enviada e viva (autorizada ou na fila): continua por ela, sem emitir de novo
			if (ja.viva) return ja.viva.status === "PROCESSANDO" && ja.viva.providerRef ? this.aguardar(ja.viva.providerRef) : ja.viva;
			// Só tentativas rejeitadas com esta referência: reenvia a nota corrigida com referência nova
			if (ja.rejeitadas) {
				r = await this.api.call("POST", `/${this.doc}`, { ...pedido, referencia: `${p.referencia}-${Date.now().toString(36)}` });
				if (r.status >= 500) throw new Error(`Ambiente criptografado indisponível (HTTP ${r.status})`);
			}
			if (r.status >= 400) return { status: "REJEITADA", codigo: codigoErro(r) ?? String(r.status), motivo: mensagemErro(r) };
		}
		const d = r.json as DfeAcbr;
		return d.status === "pendente" && d.id ? this.aguardar(d.id) : this.resultado(d);
	}

	/** Notas já enviadas com esta referência (id da venda): a viva (autorizada ou na fila), se houver. */
	private async porReferencia(referencia: string): Promise<{ viva: EmissaoResultado | null; rejeitadas: boolean }> {
		const q = new URLSearchParams({ cpf_cnpj: this.cnpj, ambiente: tpAmbTexto(this.ambiente), referencia, $top: "10" });
		const r = await this.api.call("GET", `/${this.doc}?${q}`);
		const lista = r.status === 200 && Array.isArray(r.json.data) ? (r.json.data as DfeAcbr[]) : [];
		const viva = lista.find((d) => d.status === "autorizado" || d.status === "pendente");
		return { viva: viva ? await this.resultado(viva) : null, rejeitadas: lista.length > 0 && !viva };
	}

	async consultar(ref: { protocolo?: string | null; referencia: string; ambiente: Ambiente }): Promise<EmissaoResultado> {
		if (!ref.protocolo) return (await this.porReferencia(ref.referencia)).viva ?? { status: "PROCESSANDO" };
		const r = await this.api.call("GET", `/${this.doc}/${encodeURIComponent(ref.protocolo)}`);
		if (r.status >= 500 || r.status === 429) return { status: "PROCESSANDO", providerRef: ref.protocolo };
		if (r.status >= 400) return { status: "REJEITADA", codigo: String(r.status), motivo: mensagemErro(r) };
		return this.resultado(r.json as DfeAcbr);
	}

	/** XML autorizado (nfeProc). A 1ª leitura é grátis; o PDV guarda no R2 e não pede de novo. */
	async obterXml(ref: { notaId: string | null; chave: string }): Promise<string | null> {
		if (!ref.notaId) return null;
		const r = await this.api.call("GET", `/${this.doc}/${encodeURIComponent(ref.notaId)}/xml`, undefined, "application/xml");
		const t = r.texto.trim();
		return r.status === 200 && t.startsWith("<") ? t : null;
	}

	private cancelamento(e: EventoAcbr, notaId: string): CancelResultado {
		if (e.status === "registrado") return { status: "CANCELADA", protocolo: e.numero_protocolo ?? notaId };
		if (e.status === "pendente") return { status: "PROCESSANDO", protocolo: notaId };
		return { status: "RECUSADO", motivo: [e.codigo_status, e.motivo_status || e.mensagem].filter(Boolean).join(" - ") || "Cancelamento recusado pela SEFAZ" };
	}

	/** O "protocolo" do cancelamento em andamento é o id da nota: GET /nfce/{id}/cancelamento. */
	async consultarCancelamento(protocolo: string): Promise<CancelResultado> {
		const r = await this.api.call("GET", `/${this.doc}/${encodeURIComponent(protocolo)}/cancelamento`);
		if (r.status >= 500 || r.status === 429) return { status: "PROCESSANDO", protocolo };
		if (r.status >= 400) return { status: "RECUSADO", motivo: mensagemErro(r) };
		return this.cancelamento(r.json as EventoAcbr, protocolo);
	}

	async cancelar(notaId: string, justificativa: string): Promise<CancelResultado> {
		const r = await this.api.call("POST", `/${this.doc}/${encodeURIComponent(notaId)}/cancelamento`, { justificativa });
		if (r.status >= 500) throw new Error(`Ambiente criptografado indisponível (HTTP ${r.status})`);
		if (r.status >= 400) return { status: "RECUSADO", motivo: mensagemErro(r) };
		let res = this.cancelamento(r.json as EventoAcbr, notaId);
		for (const espera of this.esperas) {
			if (res.status !== "PROCESSANDO") break;
			await sleep(espera);
			res = await this.consultarCancelamento(notaId);
		}
		return res;
	}

	private inutilizacao(e: EventoAcbr, id: string): InutilizacaoResultado {
		if (e.status === "registrado") return { status: "INUTILIZADA", protocoloSefaz: e.numero_protocolo };
		if (e.status === "pendente") return { status: "PROCESSANDO", protocolo: id };
		const motivo = [e.codigo_status, e.motivo_status].filter(Boolean).join(" - ");
		return { status: "RECUSADA", motivo: [motivo, e.mensagem].filter(Boolean).join(". ") || "Inutilização recusada pela SEFAZ" };
	}

	async consultarInutilizacao(protocolo: string): Promise<InutilizacaoResultado> {
		const r = await this.api.call("GET", `/${this.doc}/inutilizacoes/${encodeURIComponent(protocolo)}`);
		if (r.status >= 500 || r.status === 429) return { status: "PROCESSANDO", protocolo };
		if (r.status >= 400) return { status: "RECUSADA", motivo: mensagemErro(r) };
		return this.inutilizacao(r.json as EventoAcbr, protocolo);
	}

	async inutilizar(p: InutilizacaoPedido): Promise<InutilizacaoResultado> {
		const r = await this.api.call("POST", `/${this.doc}/inutilizacoes`, {
			ambiente: tpAmbTexto(this.ambiente),
			cnpj: this.cnpj,
			ano: Number(new Date().toISOString().slice(2, 4)),
			serie: p.serie,
			numero_inicial: p.numeroInicial,
			numero_final: p.numeroFinal,
			justificativa: p.justificativa,
		});
		if (r.status >= 500) throw new Error(`Ambiente criptografado indisponível (HTTP ${r.status})`);
		if (r.status >= 400) return { status: "RECUSADA", motivo: mensagemErro(r) };
		const e = r.json as EventoAcbr;
		let res = this.inutilizacao(e, e.id ?? "");
		for (const espera of this.esperas) {
			if (res.status !== "PROCESSANDO" || !e.id) break;
			await sleep(espera);
			res = await this.consultarInutilizacao(e.id);
		}
		return res;
	}

	/** DANFE em PDF (NF-e). */
	async obterPdf(notaId: string): Promise<ArrayBuffer | null> {
		return this.api.binario(`/${this.doc}/${encodeURIComponent(notaId)}/pdf`);
	}

	/** Carta de correção (NF-e): registra o texto e espera a SEFAZ. */
	async cartaCorrecao(notaId: string, correcao: string): Promise<{ status: "REGISTRADA"; protocolo?: string } | { status: "PROCESSANDO" } | { status: "RECUSADA"; motivo: string }> {
		const r = await this.api.call("POST", `/${this.doc}/${encodeURIComponent(notaId)}/carta-correcao`, { correcao });
		if (r.status >= 500) throw new Error(`Ambiente criptografado indisponível (HTTP ${r.status})`);
		if (r.status >= 400) return { status: "RECUSADA", motivo: mensagemErro(r) };
		let e = r.json as EventoAcbr;
		for (const espera of this.esperas) {
			if (e.status !== "pendente") break;
			await sleep(espera);
			const c = await this.api.call("GET", `/${this.doc}/${encodeURIComponent(notaId)}/carta-correcao`);
			if (c.status === 200) e = c.json as EventoAcbr;
		}
		if (e.status === "registrado") return { status: "REGISTRADA", protocolo: e.numero_protocolo };
		if (e.status === "pendente") return { status: "PROCESSANDO" };
		return { status: "RECUSADA", motivo: [e.codigo_status, e.motivo_status || e.mensagem].filter(Boolean).join(" - ") || "Carta de correção recusada pela SEFAZ" };
	}

	/** Diagnóstico para a tela de configuração: token válido? empresa cadastrada com certificado? */
	async diagnostico(): Promise<{ ok: boolean; mensagem: string }> {
		const onde = this.ambiente === "prod" ? "produção" : "homologação";
		try {
			const emp = await this.api.call("GET", `/empresas/${this.cnpj}`);
			if (emp.status === 404) return { ok: false, mensagem: `Ambiente criptografado (${onde}) conectado, mas a loja ainda não foi cadastrada: salve o Cadastro fiscal` };
			if (emp.status !== 200) return { ok: false, mensagem: mensagemErro(emp) };
			const cert = await this.api.call("GET", `/empresas/${this.cnpj}/certificado`);
			if (cert.status !== 200) return { ok: false, mensagem: `Ambiente criptografado (${onde}): loja cadastrada, mas falta enviar o certificado digital` };
			const validade = String((cert.json as { not_valid_after?: string }).not_valid_after ?? "").slice(0, 10);
			return { ok: true, mensagem: `Conectado ao ambiente criptografado (${onde})${validade ? ` · certificado válido até ${validade.split("-").reverse().join("/")}` : ""}` };
		} catch (e) {
			return { ok: false, mensagem: (e as Error).message };
		}
	}
}

// ---------------------------------------------------------------------------
// NFS-e (DPS do padrão nacional) — adicional de notas
// ---------------------------------------------------------------------------

/** NFS-e: token separado (escopo "nfse"). */
/** Acesso ao sistema da prefeitura (só nas cidades que pedem). */
export interface LoginPrefeitura { login?: string | null; senha?: string | null; token?: string | null }

export const ACBR_ESCOPO_NFSE = "empresa nfse";

/** Situação perante o Simples para a configuração da NFS-e: 1 não optante, 2 MEI, 3 ME/EPP. */
export const opSimpNac = (regime: string) => (regime === "MEI" ? 2 : regime === "SIMPLES" ? 3 : 1);

export interface NfsePayload {
	referencia: string;
	emitente: { cnpj: string; uf: string; codigoMunicipio: string | null; im?: string | null };
	tomador: {
		documento: string; nome: string; email?: string | null; fone?: string | null; im?: string | null;
		endereco?: { logradouro: string; numero: string; complemento?: string | null; bairro: string; codigoIbge: string; cep: string } | null;
	} | null;
	servico: { descricao: string; cTribNac: string; cTribMun?: string | null; cnae?: string | null; cnbs?: string | null; aliquotaIss?: number | null };
	/** Valores em reais. */
	valor: number;
	desconto: number;
	issRetido: boolean;
	/** Município onde o serviço foi prestado (padrão: o da loja). */
	municipioPrestacao?: string | null;
	pedido?: string | null;
	informacoesComplementares?: string | null;
}

/** Pedido de emissão da DPS (POST /nfse/dps). Sem chamar ninguém: testável no Node. */
export function montarDpsAcbr(p: NfsePayload, ambiente: AmbienteAcbr, agora = new Date()) {
	const cMun = p.emitente.codigoMunicipio ?? "";
	if (!/^\d{7}$/.test(cMun)) return { erro: "Falta o código IBGE do município da loja: preencha o Cadastro fiscal" };
	const s = p.servico;
	if (!/^\d{6}$/.test(s.cTribNac)) return { erro: "Código de tributação nacional do serviço precisa ter 6 números (item, subitem e desdobro da LC 116; ex.: 140101)" };
	if (!s.descricao.trim()) return { erro: "Descreva o serviço prestado" };
	const valor = cent(p.valor);
	const desconto = cent(p.desconto || 0);
	if (!(valor > 0)) return { erro: "Informe o valor do serviço" };
	if (desconto < 0 || desconto >= valor) return { erro: "Desconto precisa ser menor que o valor do serviço" };
	const t = p.tomador;
	const doc = (t?.documento ?? "").replace(/\D/g, "");
	if (t && doc && doc.length !== 11 && doc.length !== 14) return { erro: "CPF ou CNPJ do tomador inválido" };
	if (t && doc && !t.nome.trim()) return { erro: "Informe o nome do tomador" };
	if (doc.length === 14 && !t?.endereco) return { erro: "Tomador com CNPJ: informe o endereço" };
	if (p.issRetido && doc.length !== 14) return { erro: "ISS retido só quando o tomador é empresa (CNPJ)" };
	const e = t?.endereco;
	if (e && (!/^\d{7}$/.test(e.codigoIbge) || e.cep.replace(/\D/g, "").length !== 8 || !e.logradouro.trim() || !e.numero.trim() || !e.bairro.trim())) {
		return { erro: "Endereço do tomador incompleto (CEP, rua, número, bairro e cidade)" };
	}
	const fone = (t?.fone ?? "").replace(/\D/g, "");
	const compl = [p.informacoesComplementares?.trim()].filter(Boolean).join(" ").slice(0, 2000);
	return {
		pedido: {
			provedor: "padrao",
			ambiente: tpAmbTexto(ambiente),
			referencia: p.referencia,
			infDPS: {
				tpAmb: ambiente === "prod" ? 1 : 2,
				dhEmi: dataHoraSefaz(p.emitente.uf, agora),
				verAplic: "PDV SigaExpress",
				prest: { CNPJ: p.emitente.cnpj },
				...(doc
					? {
							toma: {
								...(doc.length === 11 ? { CPF: doc } : { CNPJ: doc }),
								xNome: t!.nome.trim().slice(0, 150),
								...(t!.im ? { IM: t!.im.replace(/\D/g, "") } : {}),
								...(e
									? { end: { endNac: { cMun: e.codigoIbge, CEP: e.cep.replace(/\D/g, "") }, xLgr: e.logradouro.trim().slice(0, 255), nro: e.numero.trim().slice(0, 60), ...(e.complemento?.trim() ? { xCpl: e.complemento.trim().slice(0, 156) } : {}), xBairro: e.bairro.trim().slice(0, 60) } }
									: {}),
								...(fone.length >= 10 ? { fone } : {}),
								...(t!.email?.trim() ? { email: t!.email.trim().slice(0, 80) } : {}),
							},
						}
					: {}),
				serv: {
					locPrest: { cLocPrestacao: p.municipioPrestacao && /^\d{7}$/.test(p.municipioPrestacao) ? p.municipioPrestacao : cMun },
					cServ: {
						cTribNac: s.cTribNac,
						...(s.cTribMun ? { cTribMun: s.cTribMun } : {}),
						...(s.cnae ? { CNAE: s.cnae.replace(/\D/g, "") } : {}),
						...(s.cnbs ? { cNBS: s.cnbs.replace(/\D/g, "") } : {}),
						xDescServ: s.descricao.trim().slice(0, 2000),
					},
					...(compl || p.pedido ? { infoCompl: { ...(p.pedido ? { xPed: p.pedido.slice(0, 15) } : {}), ...(compl ? { xInfComp: compl } : {}) } } : {}),
				},
				valores: {
					vServPrest: { vServ: reais(valor) },
					...(desconto > 0 ? { vDescCondIncond: { vDescIncond: reais(desconto) } } : {}),
					trib: {
						tribMun: {
							tribISSQN: 1,
							tpRetISSQN: p.issRetido ? 2 : 1,
							...(s.aliquotaIss != null && s.aliquotaIss > 0 ? { pAliq: pct4(s.aliquotaIss) } : {}),
						},
						// Decreto 8.264/2014: sem valor estimado de tributos
						totTrib: { indTotTrib: 0 },
					},
				},
			},
		},
		totalCent: valor - desconto,
	};
}

interface NfseAcbr {
	id?: string;
	status?: string; // processando | autorizada | negada | cancelada | substituida | erro
	numero?: string;
	codigo_verificacao?: string;
	link_url?: string;
	mensagens?: { codigo?: string; descricao?: string; correcao?: string }[];
	cancelamento?: { status?: string; mensagens?: { codigo?: string; descricao?: string }[] };
}

export type NfseResultado =
	| { status: "AUTORIZADA"; id: string; numero: string | null; codigoVerificacao: string | null; link: string | null; xml?: string }
	| { status: "PROCESSANDO"; id?: string }
	| { status: "REJEITADA"; codigo: string; motivo: string };

const msgs = (m: NfseAcbr["mensagens"]) => (m ?? []).map((x) => [x.codigo, x.descricao, x.correcao ? `Como corrigir: ${x.correcao}` : ""].filter(Boolean).join(" - ")).join("\n");

export class AcbrNfseProvider {
	readonly nome = "ACBr";
	private readonly api: ClienteAcbr;
	private readonly cnpj: string;
	private readonly esperas: number[];
	constructor(api: ClienteAcbr, cnpj: string, esperas = ESPERAS) {
		this.api = api;
		this.cnpj = cnpj;
		this.esperas = esperas;
	}

	private async resultado(d: NfseAcbr): Promise<NfseResultado> {
		if (d.status === "processando" || !d.status) return { status: "PROCESSANDO", id: d.id };
		if (d.status === "autorizada") {
			const xml = d.id ? await this.obterXml(d.id).catch(() => null) : null;
			return { status: "AUTORIZADA", id: d.id ?? "", numero: d.numero ?? null, codigoVerificacao: d.codigo_verificacao ?? null, link: d.link_url ?? null, ...(xml ? { xml } : {}) };
		}
		return { status: "REJEITADA", codigo: d.mensagens?.[0]?.codigo ?? d.status, motivo: msgs(d.mensagens) || (d.status === "negada" ? "NFS-e negada pela prefeitura" : "Erro na emissão da NFS-e") };
	}

	async emitir(p: NfsePayload): Promise<NfseResultado> {
		const m = montarDpsAcbr(p, this.api.creds.ambiente);
		if ("erro" in m) return { status: "REJEITADA", codigo: "PDV", motivo: m.erro! };
		let r = await this.api.call("POST", "/nfse/dps", m.pedido);
		if (r.status >= 500) throw new Error(`Ambiente criptografado indisponível (HTTP ${r.status})`);
		if (r.status >= 400) {
			// Mesma nota já enviada (referência repetida): continua pela que está viva
			const q = new URLSearchParams({ cpf_cnpj: this.cnpj, ambiente: tpAmbTexto(this.api.creds.ambiente), referencia: p.referencia, $top: "10" });
			const l = await this.api.call("GET", `/nfse?${q}`);
			const lista = l.status === 200 && Array.isArray(l.json.data) ? (l.json.data as NfseAcbr[]) : [];
			const viva = lista.find((d) => d.status === "autorizada" || d.status === "processando");
			if (viva) return this.aguardar(await this.resultado(viva));
			if (lista.length) r = await this.api.call("POST", "/nfse/dps", { ...m.pedido, referencia: `${p.referencia}-${Date.now().toString(36)}` });
			if (r.status >= 500) throw new Error(`Ambiente criptografado indisponível (HTTP ${r.status})`);
			if (r.status >= 400) return { status: "REJEITADA", codigo: codigoErro(r) ?? String(r.status), motivo: mensagemErro(r) };
		}
		return this.aguardar(await this.resultado(r.json as NfseAcbr));
	}

	private async aguardar(r: NfseResultado): Promise<NfseResultado> {
		for (const espera of this.esperas) {
			if (r.status !== "PROCESSANDO" || !r.id) break;
			await sleep(espera);
			r = await this.consultar(r.id);
		}
		return r;
	}

	async consultar(id: string): Promise<NfseResultado> {
		const r = await this.api.call("GET", `/nfse/${encodeURIComponent(id)}`);
		if (r.status >= 500 || r.status === 429) return { status: "PROCESSANDO", id };
		if (r.status >= 400) return { status: "REJEITADA", codigo: String(r.status), motivo: mensagemErro(r) };
		return this.resultado(r.json as NfseAcbr);
	}

	async obterXml(id: string): Promise<string | null> {
		const r = await this.api.call("GET", `/nfse/${encodeURIComponent(id)}/xml`, undefined, "application/xml");
		const t = r.texto.trim();
		return r.status === 200 && t.startsWith("<") ? t : null;
	}

	async obterPdf(id: string): Promise<ArrayBuffer | null> {
		return this.api.binario(`/nfse/${encodeURIComponent(id)}/pdf`);
	}

	/** Cancelamento: código do motivo do padrão nacional (1 erro na emissão, 2 serviço não prestado, 4 duplicidade, 9 outros). */
	async cancelar(id: string, codigo: string, motivo: string): Promise<CancelResultado> {
		const r = await this.api.call("POST", `/nfse/${encodeURIComponent(id)}/cancelamento`, { codigo, motivo });
		if (r.status >= 500) throw new Error(`Ambiente criptografado indisponível (HTTP ${r.status})`);
		if (r.status >= 400) return { status: "RECUSADO", motivo: mensagemErro(r) };
		let c = r.json as { status?: string; mensagens?: { codigo?: string; descricao?: string }[] };
		for (const espera of this.esperas) {
			if (c.status !== "pendente") break;
			await sleep(espera);
			const g = await this.api.call("GET", `/nfse/${encodeURIComponent(id)}/cancelamento`);
			if (g.status === 200) c = g.json as typeof c;
		}
		return this.cancelamento(c, id);
	}

	async consultarCancelamento(id: string): Promise<CancelResultado> {
		const g = await this.api.call("GET", `/nfse/${encodeURIComponent(id)}/cancelamento`);
		if (g.status >= 500 || g.status === 429) return { status: "PROCESSANDO", protocolo: id };
		if (g.status >= 400) return { status: "RECUSADO", motivo: mensagemErro(g) };
		return this.cancelamento(g.json as { status?: string; mensagens?: { codigo?: string; descricao?: string }[] }, id);
	}

	private cancelamento(c: { status?: string; mensagens?: { codigo?: string; descricao?: string }[] }, id: string): CancelResultado {
		if (c.status === "concluido") return { status: "CANCELADA", protocolo: id };
		if (c.status === "pendente") return { status: "PROCESSANDO", protocolo: id };
		return { status: "RECUSADO", motivo: msgs(c.mensagens) || "Cancelamento recusado pela prefeitura" };
	}
}

/** NFS-e do modo treino: autoriza na hora. Código 000000 simula uma rejeição. */
export class MockNfseProvider {
	readonly nome = "simulado";
	async emitir(p: NfsePayload): Promise<NfseResultado> {
		const m = montarDpsAcbr(p, "hom");
		if ("erro" in m) return { status: "REJEITADA", codigo: "PDV", motivo: m.erro! };
		if (p.servico.cTribNac === "000000") return { status: "REJEITADA", codigo: "E0310", motivo: "Código de tributação nacional inexistente" };
		const id = `sim_${Date.now().toString(36)}`;
		return { status: "AUTORIZADA", id, numero: null, codigoVerificacao: id.slice(-8).toUpperCase(), link: null, xml: `<?xml version="1.0" encoding="UTF-8"?>\n<!-- NFS-e SIMULADA (modo treino): sem valor fiscal -->\n<NFSe simulado="true"><id>${id}</id></NFSe>` };
	}
	async consultar(): Promise<NfseResultado> {
		return { status: "PROCESSANDO" };
	}
	async cancelar(): Promise<CancelResultado> {
		return { status: "CANCELADA", protocolo: `MOCKCANC${Date.now()}` };
	}
	async consultarCancelamento(id: string): Promise<CancelResultado> {
		return { status: "CANCELADA", protocolo: id };
	}
	async obterPdf(): Promise<ArrayBuffer | null> {
		return null;
	}
}

// ---------------------------------------------------------------------------
// Cadastro da empresa, configuração da NFC-e (CSC) e certificado
// ---------------------------------------------------------------------------

export interface EmpresaAcbrDados {
	cnpj: string;
	nome: string;
	nomeFantasia: string | null;
	email: string;
	ie: string;
	fone: string | null;
	logradouro: string;
	numero: string;
	complemento: string | null;
	bairro: string;
	codigoIbge: string;
	municipio: string;
	uf: string;
	cep: string;
	crt: 1 | 3 | 4;
	/** CSC do ambiente (homologação e produção têm CSCs diferentes). */
	csc?: { id: number; codigo: string } | null;
}

export const acbrAdmin = {
	/** Cria ou atualiza a empresa e, se veio CSC, a configuração da NFC-e deste ambiente. */
	async salvarEmpresa(api: ClienteAcbr, d: EmpresaAcbrDados) {
		const corpo = {
			cpf_cnpj: d.cnpj,
			nome_razao_social: d.nome,
			...(d.nomeFantasia ? { nome_fantasia: d.nomeFantasia } : {}),
			email: d.email,
			inscricao_estadual: d.ie,
			...(d.fone ? { fone: d.fone } : {}),
			endereco: {
				logradouro: d.logradouro, numero: d.numero, ...(d.complemento ? { complemento: d.complemento } : {}), bairro: d.bairro,
				codigo_municipio: d.codigoIbge, cidade: d.municipio, uf: d.uf, cep: d.cep, codigo_pais: "1058", pais: "Brasil",
			},
		};
		const existe = await api.call("GET", `/empresas/${d.cnpj}`);
		await (existe.status === 200 ? api.exigir("PUT", `/empresas/${d.cnpj}`, corpo) : api.exigir("POST", "/empresas", corpo));
		const atual = await api.call("GET", `/empresas/${d.cnpj}/nfce`);
		const sefazAtual = atual.status === 200 ? (atual.json as { sefaz?: { id_csc?: number; csc?: string } }).sefaz : undefined;
		const sefaz = d.csc ? { id_csc: d.csc.id, csc: d.csc.codigo } : sefazAtual;
		await api.exigir("PUT", `/empresas/${d.cnpj}/nfce`, { CRT: d.crt, ambiente: tpAmbTexto(api.creds.ambiente), sefaz: sefaz ?? {} });
		return { cscConfigurado: !!sefaz?.csc };
	},

	/** Liga a NF-e da empresa neste ambiente (regime tributário). Não precisa de CSC. */
	async configurarNfe(api: ClienteAcbr, cnpj: string, crt: 1 | 3 | 4) {
		await api.exigir("PUT", `/empresas/${cnpj}/nfe`, { CRT: crt, ambiente: tpAmbTexto(api.creds.ambiente) });
	},

	/**
	 * Liga a NFS-e da empresa neste ambiente (situação no Simples), com numeração automática pela ACBr.
	 * `prefeitura`: login/senha/token do sistema da prefeitura, nas cidades que exigem (o PUT substitui tudo,
	 * por isso é reenviado a cada configuração).
	 */
	async configurarNfse(api: ClienteAcbr, cnpj: string, opSimp: number, prefeitura?: LoginPrefeitura | null) {
		const pref = prefeitura ? Object.fromEntries(Object.entries(prefeitura).filter(([, v]) => !!v)) : {};
		await api.exigir("PUT", `/empresas/${cnpj}/nfse`, {
			ambiente: tpAmbTexto(api.creds.ambiente),
			numeracao_automatica: true,
			regTrib: { opSimpNac: opSimp, ...(opSimp === 3 ? { regApTribSN: 1 } : {}), regEspTrib: 0 },
			...(Object.keys(pref).length ? { prefeitura: pref } : {}),
		});
	},

	/**
	 * A ACBr emite NFS-e nesta cidade? Lista de cidades atendidas, guardada por 1 dia.
	 * null = não deu para saber agora (não bloqueia nada).
	 */
	async cidadeAtendidaNfse(api: ClienteAcbr, cache: CacheToken, codigoIbge: string): Promise<boolean | null> {
		const chave = `acbr:nfse:cidades:${api.creds.ambiente}`;
		let lista: string[] | null = null;
		const guardado = await cache.ler(chave).catch(() => null);
		if (guardado && guardado.expiraEm > Date.now()) lista = JSON.parse(guardado.valor) as string[];
		if (!lista) {
			const r = await api.call("GET", "/nfse/cidades").catch(() => null);
			const dados = r?.status === 200 ? (r.json as { data?: unknown }).data : null;
			if (!Array.isArray(dados) || !dados.length) return null;
			lista = dados.map(String);
			await cache.gravar(chave, JSON.stringify(lista), Date.now() + 24 * 3600e3).catch(() => {});
		}
		return lista.includes(codigoIbge);
	},

	/** A prefeitura da cidade: provedor e se exige login próprio. */
	async cidadeNfse(api: ClienteAcbr, codigoIbge: string) {
		const r = await api.call("GET", `/nfse/cidades/${codigoIbge}`);
		if (r.status !== 200) return null;
		const j = r.json as { municipio?: string; provedor?: string; ambientes?: string[]; credenciais?: unknown[] };
		return { municipio: j.municipio ?? "", provedor: j.provedor ?? "", ambientes: j.ambientes ?? [], credenciais: (j.credenciais ?? []).map((c) => (typeof c === "string" ? c : JSON.stringify(c))) };
	},

	/** Envia o certificado A1 (base64 + senha). Devolve a validade (AAAA-MM-DD). */
	async enviarCertificado(api: ClienteAcbr, cnpj: string, arquivoBase64: string, senha: string) {
		const r = await api.exigir<{ not_valid_after?: string }>("PUT", `/empresas/${cnpj}/certificado`, { certificado: arquivoBase64, password: senha });
		return { validade: r.not_valid_after?.slice(0, 10) ?? null };
	},

	/** O que falta para emitir neste ambiente: certificado e/ou CSC. Lista vazia = pronto. */
	async pendencias(api: ClienteAcbr, cnpj: string): Promise<{ pendencias: string[]; validade: string | null }> {
		const emp = await api.call("GET", `/empresas/${cnpj}`);
		if (emp.status === 404) return { pendencias: ["cadastro"], validade: null };
		if (emp.status !== 200) throw new AcbrErro(emp.status, mensagemErro(emp));
		const [cert, nfce] = await Promise.all([api.call("GET", `/empresas/${cnpj}/certificado`), api.call("GET", `/empresas/${cnpj}/nfce`)]);
		const pend: string[] = [];
		if (cert.status !== 200) pend.push("certificado");
		if (nfce.status !== 200 || !(nfce.json as { sefaz?: { csc?: string } }).sefaz?.csc) pend.push("csc");
		const validade = cert.status === 200 ? (String((cert.json as { not_valid_after?: string }).not_valid_after ?? "").slice(0, 10) || null) : null;
		return { pendencias: pend, validade };
	},
};
