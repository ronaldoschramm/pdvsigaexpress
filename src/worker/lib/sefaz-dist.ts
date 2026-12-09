/**
 * Distribuição de NF-e (notas emitidas contra o CNPJ da loja) pela ACBr API.
 *
 * Fluxo da SEFAZ: a busca devolve primeiro o RESUMO da nota (resNFe). Com a Ciência da Operação
 * (a ACBr faz sozinha: `ciencia_automatica`), uma busca seguinte traz o XML completo (procNFe).
 * Cada busca continua do último NSU lido; sem novidade, a SEFAZ exige 1 hora até a próxima.
 *
 * Custos (créditos da ACBr): nota completa 1; resumo, evento, busca vazia e manifestação 0,1;
 * 1º download do XML grátis (por isso o XML fica guardado no R2).
 *
 * Este arquivo só importa tipos, para ser testado direto no Node (tests/sefaz-dist.test.mts).
 */
import type { AmbienteAcbr } from "../fiscal/acbr";

/** Permissões do token (a credencial da plataforma precisa ter "distribuicao-nfe" no console da ACBr). */
export const ESCOPO_DIST = "empresa distribuicao-nfe";

/** Busca automática padrão: 1x por dia (a ACBr cobra 0,1 crédito por busca vazia). */
export const INTERVALO_HORAS = 24;
/** Intervalos que a administração pode escolher por loja (Administração › Lojas). 0 = o padrão (24 h). */
export const INTERVALOS = [0, 1, 2, 4, 6, 12, 24] as const;

/**
 * Horas entre as buscas automáticas: só com o Compras contratado (no teste ou sem ele, 0 = só pelo botão).
 * O intervalo salvo na loja é o que a administração escolheu; 0 = o padrão.
 */
export const intervaloEfetivo = (temAdicional: boolean, salvo: number | null | undefined) => (temAdicional ? (salvo && salvo > 0 ? salvo : INTERVALO_HORAS) : 0);

export type Manifestacao = "CIENCIA" | "CONFIRMACAO" | "DESCONHECIMENTO" | "NAO_REALIZADA";
export const EVENTO: Record<Manifestacao, string> = { CONFIRMACAO: "210200", CIENCIA: "210210", DESCONHECIMENTO: "210220", NAO_REALIZADA: "210240" };
const MANIF_DO_EVENTO = Object.fromEntries(Object.entries(EVENTO).map(([k, v]) => [v, k])) as Record<string, Manifestacao>;

/** O que a busca precisa da ACBr (ClienteAcbr cumpre; nos testes, um falso). */
export interface ApiDist {
	readonly creds: { ambiente: AmbienteAcbr };
	call(method: string, path: string, body?: unknown, accept?: string): Promise<{ status: number; json: Record<string, unknown>; texto: string }>;
}

export class DistErro extends Error {
	readonly status: number;
	constructor(status: number, message: string) {
		super(message);
		this.status = status;
	}
}

const tpAmb = (a: AmbienteAcbr) => (a === "prod" ? "producao" : "homologacao");
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

function erroDe(r: { status: number; json: Record<string, unknown> }): DistErro {
	const e = (r.json.error ?? {}) as { message?: string; errors?: unknown };
	const det = Array.isArray(e.errors) ? e.errors.map((x) => (typeof x === "string" ? x : ((x as { message?: string }).message ?? ""))).filter(Boolean).join(" | ") : "";
	const amigavel: Record<number, string> = {
		401: "Credencial do ambiente criptografado inválida. Avise o suporte",
		402: "Os créditos do ambiente criptografado acabaram. Avise o suporte",
		403: "A credencial da plataforma não tem permissão para buscar notas na SEFAZ (distribuicao-nfe). Avise o suporte",
		429: "Muitas requisições ao ambiente criptografado. Tente de novo em alguns minutos",
	};
	const base = amigavel[r.status] ?? e.message ?? `HTTP ${r.status}`;
	return new DistErro(r.status, det ? `${base}: ${det}` : base);
}

/** Série e número da NF-e a partir da chave de acesso (44 dígitos). */
export function numeroDaChave(chave: string): { serie: string; numero: string } {
	if (!/^\d{44}$/.test(chave)) return { serie: "", numero: "" };
	return { serie: String(Number(chave.slice(22, 25))), numero: String(Number(chave.slice(25, 34))) };
}

/** Documento devolvido pela ACBr (DistribuicaoNfeDocumento). */
export interface DocDist {
	id: string; nsu?: number | null; schema: string; tipo_documento?: "nota" | "evento" | null; chave_acesso?: string | null; resumo?: boolean | null;
	tipo_evento?: string | null; data_recebimento?: string | null; numero_protocolo?: string | null; tipo_nfe?: number | null; valor_nfe?: number | null;
	emitente_cpf_cnpj?: string | null; emitente_nome_razao_social?: string | null; emitente_inscricao_estadual?: string | null;
}

/** Nota para gravar/atualizar (completa = XML completo disponível no documento acbrDocId). */
export interface NotaDist {
	chave: string; emitenteDoc: string | null; emitenteNome: string | null; emitenteIe: string | null; serie: string; numero: string;
	valorCent: number | null; autorizadaEm: string | null; protocolo: string | null; tipoNfe: number | null; completa: boolean; acbrDocId: string | null;
}
export interface EventoDist { chave: string; cancelada?: boolean; manifestacao?: Manifestacao }

/** Separa os documentos da distribuição em notas (resumo ou completas) e eventos (cancelamento, manifestações). */
export function interpretar(docs: DocDist[]): { notas: NotaDist[]; eventos: EventoDist[] } {
	const notas = new Map<string, NotaDist>();
	const eventos: EventoDist[] = [];
	for (const d of docs) {
		const chave = d.chave_acesso ?? "";
		if (!/^\d{44}$/.test(chave)) continue;
		const ehEvento = d.tipo_documento === "evento" || /evento/i.test(d.schema);
		if (ehEvento) {
			if (d.tipo_evento === "110111") eventos.push({ chave, cancelada: true });
			else if (d.tipo_evento && MANIF_DO_EVENTO[d.tipo_evento]) eventos.push({ chave, manifestacao: MANIF_DO_EVENTO[d.tipo_evento] });
			continue;
		}
		const completa = d.resumo === false || /^procNFe/i.test(d.schema);
		const antes = notas.get(chave);
		if (antes?.completa && !completa) continue; // o completo vale mais que o resumo
		notas.set(chave, {
			chave,
			emitenteDoc: (d.emitente_cpf_cnpj ?? "").replace(/\D/g, "") || null,
			emitenteNome: d.emitente_nome_razao_social ?? null,
			emitenteIe: d.emitente_inscricao_estadual ?? null,
			...numeroDaChave(chave),
			valorCent: typeof d.valor_nfe === "number" ? Math.round(d.valor_nfe * 100) : null,
			autorizadaEm: d.data_recebimento ?? null,
			protocolo: d.numero_protocolo ?? null,
			tipoNfe: d.tipo_nfe ?? null,
			completa,
			acbrDocId: completa ? d.id : null,
		});
	}
	return { notas: [...notas.values()], eventos };
}

interface RespDist { id: string; status: string; codigo_status?: number | null; motivo_status?: string | null; ultimo_nsu?: number | null; max_nsu?: number | null; documentos?: DocDist[] }

/**
 * Busca as novidades a partir do NSU informado (até `lotes` pedidos de 50 documentos).
 * Devolve os documentos e o NSU para continuar na próxima vez.
 */
export async function distribuir(api: ApiDist, cnpj: string, desdeNsu: number, lotes = 5, espera = sleep): Promise<{ documentos: DocDist[]; ultimoNsu: number; maxNsu: number; vazio: boolean; motivo: string | null }> {
	const documentos: DocDist[] = [];
	let nsu = desdeNsu;
	let max = desdeNsu;
	let motivo: string | null = null;
	for (let i = 0; i < lotes; i++) {
		const r = await api.call("POST", "/distribuicao/nfe", { cpf_cnpj: cnpj, ambiente: tpAmb(api.creds.ambiente), tipo_consulta: "dist-nsu", dist_nsu: nsu });
		if (r.status < 200 || r.status >= 300) throw erroDe(r);
		let d = r.json as unknown as RespDist;
		for (let k = 0; d.status === "processando" && k < 5; k++) {
			await espera(1500);
			const g = await api.call("GET", `/distribuicao/nfe/${d.id}`);
			if (g.status !== 200) throw erroDe(g);
			d = g.json as unknown as RespDist;
		}
		if (d.status === "processando") break; // fica para a próxima busca (o NSU não andou)
		motivo = d.motivo_status ?? null;
		if (d.status === "erro") throw new DistErro(502, `SEFAZ: ${d.codigo_status ?? ""} ${d.motivo_status ?? "erro na distribuição"}`.trim());
		// 656 = consumo indevido (buscou cedo demais): a SEFAZ bloqueia por 1 hora
		if (d.codigo_status === 656) throw new DistErro(429, "A SEFAZ pediu para aguardar 1 hora antes da próxima busca (consumo indevido).");
		documentos.push(...(d.documentos ?? []));
		nsu = Math.max(nsu, d.ultimo_nsu ?? nsu);
		max = Math.max(max, d.max_nsu ?? nsu);
		if (d.codigo_status === 137 || !(d.documentos ?? []).length || nsu >= max) break; // 137 = nenhum documento novo
	}
	return { documentos, ultimoNsu: nsu, maxNsu: max, vazio: !documentos.length, motivo };
}

/** XML completo da nota (1º download grátis na ACBr). null = ainda não disponível. */
export async function baixarXml(api: ApiDist, acbrDocId: string): Promise<string | null> {
	const r = await api.call("GET", `/distribuicao/nfe/documentos/${encodeURIComponent(acbrDocId)}/xml`, undefined, "application/xml");
	if (r.status !== 200 || !r.texto.includes("<")) return null;
	return r.texto;
}

/** Liga a Ciência da Operação automática (a busca é feita pelo PDV, não pela ACBr). */
export async function configurar(api: ApiDist, cnpj: string, ligar: boolean) {
	const r = await api.call("PUT", `/empresas/${cnpj}/distnfe`, { distribuicao_automatica: false, ciencia_automatica: ligar, ambiente: tpAmb(api.creds.ambiente) });
	if (r.status < 200 || r.status >= 300) throw erroDe(r);
}

export interface ResultadoManifestacao { id: string | null; status: "PENDENTE" | "REGISTRADO" | "REJEITADO"; motivo: string | null }

/** Registra a manifestação do destinatário. Rejeição da SEFAZ volta como REJEITADO (com o motivo), não como erro. */
export async function manifestar(api: ApiDist, cnpj: string, chave: string, tipo: Manifestacao, justificativa?: string | null, espera = sleep): Promise<ResultadoManifestacao> {
	const r = await api.call("POST", "/distribuicao/nfe/manifestacoes", {
		cpf_cnpj: cnpj, ambiente: tpAmb(api.creds.ambiente), chave_acesso: chave, tipo_evento: EVENTO[tipo], ...(justificativa ? { justificativa } : {}),
	});
	if (r.status < 200 || r.status >= 300) throw erroDe(r);
	let e = r.json as { id?: string; status?: string; codigo_status?: number | null; motivo_status?: string | null };
	for (let k = 0; e.status === "pendente" && e.id && k < 4; k++) {
		await espera(1500);
		const g = await api.call("GET", `/distribuicao/nfe/manifestacoes/${e.id}`);
		if (g.status === 200) e = g.json as typeof e;
	}
	return statusManifestacao(e);
}

/** Situação atual de uma manifestação que ficou pendente. */
export async function consultarManifestacao(api: ApiDist, id: string): Promise<ResultadoManifestacao | null> {
	const g = await api.call("GET", `/distribuicao/nfe/manifestacoes/${encodeURIComponent(id)}`);
	return g.status === 200 ? statusManifestacao(g.json as { id?: string; status?: string; codigo_status?: number | null; motivo_status?: string | null }) : null;
}

function statusManifestacao(e: { id?: string; status?: string; codigo_status?: number | null; motivo_status?: string | null }): ResultadoManifestacao {
	// 135/136 = evento registrado; 573 = duplicidade (já estava registrado)
	const registrado = e.status === "registrado" || e.codigo_status === 573;
	return {
		id: e.id ?? null,
		status: registrado ? "REGISTRADO" : e.status === "pendente" ? "PENDENTE" : "REJEITADO",
		motivo: e.motivo_status ? `${e.codigo_status ?? ""} ${e.motivo_status}`.trim() : null,
	};
}
