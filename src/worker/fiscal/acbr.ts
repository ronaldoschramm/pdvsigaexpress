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
import type { Ambiente, CancelResultado, EmissaoResultado, FiscalProvider, InutilizacaoPedido, InutilizacaoResultado, NfcePayload } from "./provider";

export type AmbienteAcbr = "hom" | "prod";

export const ACBR_URLS = {
	auth: "https://auth.acbr.api.br/realms/ACBrAPI/protocol/openid-connect/token",
	hom: "https://hom.acbr.api.br",
	prod: "https://prod.acbr.api.br",
};

/** Permissões pedidas no token (a credencial precisa ter pelo menos estas no console da ACBr). */
export const ACBR_ESCOPO = "empresa nfce";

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
export async function tokenAcbr(c: AcbrCreds, cache: CacheToken, renovar = false): Promise<string> {
	const chave = `acbr_token:${c.ambiente}:${c.clientId}`;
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
		body: new URLSearchParams({ grant_type: "client_credentials", client_id: c.clientId, client_secret: c.clientSecret, scope: ACBR_ESCOPO }),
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
	constructor(creds: AcbrCreds, cache: CacheToken) {
		this.creds = creds;
		this.cache = cache;
	}

	async call(method: string, path: string, body?: unknown, accept = "application/json"): Promise<Resposta> {
		const enviar = async (renovar: boolean) => {
			const token = await tokenAcbr(this.creds, this.cache, renovar);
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
const TPAG: Record<string, string> = { DINHEIRO: "01", CREDITO: "03", DEBITO: "04", FIADO: "05", PIX: "17" };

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

/** Grupo ICMS do item. Regime normal com ICMS próprio (CST 00, 20…) precisa de alíquota, que o PDV ainda não tem. */
function grupoIcms(crt: number, cst: string, orig: number): Record<string, unknown> | { erro: string } {
	if (crt !== 3) {
		if (["102", "103", "300", "400"].includes(cst)) return { ICMSSN102: { orig, CSOSN: cst } };
		if (cst === "500") return { ICMSSN500: { orig, CSOSN: cst } };
		if (cst === "900") return { ICMSSN900: { orig, CSOSN: cst } };
		return { erro: `CSOSN ${cst} ainda não é aceito pelo ambiente criptografado (use 102, 103, 300, 400, 500 ou 900)` };
	}
	if (["40", "41", "50"].includes(cst)) return { ICMS40: { orig, CST: cst } };
	if (cst === "60") return { ICMS60: { orig, CST: cst } };
	return { erro: `CST ${cst} do ICMS (regime normal) ainda não é aceito pelo ambiente criptografado: falta a alíquota do ICMS no perfil fiscal` };
}

/** PIS/COFINS. Simples/MEI e regime normal sem alíquota cadastrada saem com valor zero, como na DevNota. */
function grupoPisCofins(cst: string, tributo: "PIS" | "COFINS") {
	const n = Number(cst);
	const p = tributo === "PIS" ? "pPIS" : "pCOFINS";
	const v = tributo === "PIS" ? "vPIS" : "vCOFINS";
	if (n === 1 || n === 2) return { [`${tributo}Aliq`]: { CST: cst, vBC: 0, [p]: 0, [v]: 0 } };
	if (n >= 4 && n <= 9) return { [`${tributo}NT`]: { CST: cst } };
	return { [`${tributo}Outr`]: { CST: cst, vBC: 0, [p]: 0, [v]: 0 } };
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
	// Regime normal: desde 03/08/2026 a nota exige o grupo IBS/CBS com base, alíquotas e valores calculados,
	// e o ICMS próprio precisa de alíquota. O PDV ainda não monta isso para a ACBr: use a DevNota nessas lojas.
	if (crt === 3) return { erro: "Loja do regime normal (Lucro Presumido/Real) ainda não pode emitir neste ambiente criptografado. Fale com o suporte." };
	const homolog = ambiente === "hom";

	const det = [];
	let vProd = 0;
	let vDesc = 0;
	for (const [k, i] of p.itens.entries()) {
		const icms = grupoIcms(crt, i.csosnCst, i.origem);
		if ("erro" in icms) return { erro: `Item ${i.seq} (${i.descricao}): ${icms.erro}` };
		const bruto = totalItemCent(i.valorUnitario, i.quantidade);
		const desc = cent(i.desconto);
		vProd += bruto;
		vDesc += desc;
		const gtin = i.ean && /^\d{8}$|^\d{12,14}$/.test(i.ean) ? i.ean : "SEM GTIN";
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
			imposto: { ICMS: icms, PIS: grupoPisCofins(i.pisCofinsCst, "PIS"), COFINS: grupoPisCofins(i.pisCofinsCst, "COFINS") },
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
						vBC: 0, vICMS: 0, vICMSDeson: 0, vFCP: 0, vBCST: 0, vST: 0, vFCPST: 0, vFCPSTRet: 0,
						vProd: reais(vProd), vFrete: 0, vSeg: 0, vDesc: reais(vDesc), vII: 0, vIPI: 0, vIPIDevol: 0,
						vPIS: 0, vCOFINS: 0, vOutro: 0, vNF: reais(vNF),
					},
				},
				transp: { modFrete: 9 },
				pag: { detPag, ...(troco > 0 ? { vTroco: reais(troco) } : {}) },
				...(p.informacoesComplementares ? { infAdic: { infCpl: p.informacoesComplementares.slice(0, 5000) } } : {}),
			},
		},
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
	constructor(api: ClienteAcbr, cnpj: string, esperas = ESPERAS) {
		this.api = api;
		this.cnpj = cnpj;
		this.esperas = esperas;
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
		let r = await this.api.call("POST", "/nfce", m.pedido);
		if (r.status >= 500) throw new Error(`Ambiente criptografado indisponível (HTTP ${r.status})`);
		if (r.status >= 400) {
			const ja = await this.porReferencia(p.referencia);
			// Mesma venda já enviada e viva (autorizada ou na fila): continua por ela, sem emitir de novo
			if (ja.viva) return ja.viva.status === "PROCESSANDO" && ja.viva.providerRef ? this.aguardar(ja.viva.providerRef) : ja.viva;
			// Só tentativas rejeitadas com esta referência: reenvia a nota corrigida com referência nova
			if (ja.rejeitadas) {
				r = await this.api.call("POST", "/nfce", { ...m.pedido, referencia: `${p.referencia}-${Date.now().toString(36)}` });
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
		const r = await this.api.call("GET", `/nfce?${q}`);
		const lista = r.status === 200 && Array.isArray(r.json.data) ? (r.json.data as DfeAcbr[]) : [];
		const viva = lista.find((d) => d.status === "autorizado" || d.status === "pendente");
		return { viva: viva ? await this.resultado(viva) : null, rejeitadas: lista.length > 0 && !viva };
	}

	async consultar(ref: { protocolo?: string | null; referencia: string; ambiente: Ambiente }): Promise<EmissaoResultado> {
		if (!ref.protocolo) return (await this.porReferencia(ref.referencia)).viva ?? { status: "PROCESSANDO" };
		const r = await this.api.call("GET", `/nfce/${encodeURIComponent(ref.protocolo)}`);
		if (r.status >= 500 || r.status === 429) return { status: "PROCESSANDO", providerRef: ref.protocolo };
		if (r.status >= 400) return { status: "REJEITADA", codigo: String(r.status), motivo: mensagemErro(r) };
		return this.resultado(r.json as DfeAcbr);
	}

	/** XML autorizado (nfeProc). A 1ª leitura é grátis; o PDV guarda no R2 e não pede de novo. */
	async obterXml(ref: { notaId: string | null; chave: string }): Promise<string | null> {
		if (!ref.notaId) return null;
		const r = await this.api.call("GET", `/nfce/${encodeURIComponent(ref.notaId)}/xml`, undefined, "application/xml");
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
		const r = await this.api.call("GET", `/nfce/${encodeURIComponent(protocolo)}/cancelamento`);
		if (r.status >= 500 || r.status === 429) return { status: "PROCESSANDO", protocolo };
		if (r.status >= 400) return { status: "RECUSADO", motivo: mensagemErro(r) };
		return this.cancelamento(r.json as EventoAcbr, protocolo);
	}

	async cancelar(notaId: string, justificativa: string): Promise<CancelResultado> {
		const r = await this.api.call("POST", `/nfce/${encodeURIComponent(notaId)}/cancelamento`, { justificativa });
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
		const r = await this.api.call("GET", `/nfce/inutilizacoes/${encodeURIComponent(protocolo)}`);
		if (r.status >= 500 || r.status === 429) return { status: "PROCESSANDO", protocolo };
		if (r.status >= 400) return { status: "RECUSADA", motivo: mensagemErro(r) };
		return this.inutilizacao(r.json as EventoAcbr, protocolo);
	}

	async inutilizar(p: InutilizacaoPedido): Promise<InutilizacaoResultado> {
		const r = await this.api.call("POST", "/nfce/inutilizacoes", {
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
