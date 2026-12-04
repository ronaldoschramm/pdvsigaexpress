/**
 * Cadastro da empresa e do certificado A1 na DevNota, feito pelo PDV
 * para o lojista não precisar ter conta lá. Exige token com permissão "administrar".
 *
 * Segurança: o certificado (.pfx) e a senha só passam pela memória do Worker,
 * a caminho da DevNota. Nunca são gravados no D1, no R2 nem em logs.
 */
import { decryptSecret } from "../lib/crypto";

export interface DevNotaCreds {
	token: string;
	baseUrl: string;
}

/** Token da loja (se tiver) ou da plataforma. null = DevNota não configurada. */
export async function credenciaisDevNota(env: Env, tokenEnc: string | null): Promise<DevNotaCreds | null> {
	if ((env.FISCAL_PROVIDER as string) === "mock") return null;
	const token = tokenEnc ? await decryptSecret(env, tokenEnc) : (env as Env & { DEVNOTA_TOKEN?: string }).DEVNOTA_TOKEN;
	return token ? { token, baseUrl: env.DEVNOTA_BASE_URL } : null;
}

export interface EmpresaDevNota {
	uuid: string;
	cnpj: string;
	status_certificado?: { tipo: string; validade: string | null };
	situacao_cadastro?: string;
	prontidao?: Record<string, { sandbox: boolean; homologacao: true | string[]; producao: true | string[] }>;
	tipos_emissao?: string[];
}

export class DevNotaErro extends Error {
	constructor(
		readonly status: number,
		message: string,
	) {
		super(message);
	}
}

async function chamar<T>(c: DevNotaCreds, method: string, path: string, body?: unknown): Promise<T> {
	const res = await fetch(`${c.baseUrl}${path}`, {
		method,
		headers: { Authorization: `Bearer ${c.token}`, Accept: "application/json", "Content-Type": "application/json" },
		body: body ? JSON.stringify(body) : undefined,
		signal: AbortSignal.timeout(15_000),
	});
	const json = (await res.json().catch(() => ({}))) as Record<string, unknown>;
	if (res.ok) return json as T;
	let msg = (json.message as string) || `HTTP ${res.status}`;
	if (json.errors && typeof json.errors === "object") {
		msg = Object.values(json.errors as Record<string, string[]>).flat().join(" | ");
	}
	if (res.status === 401) msg = "Token do ambiente criptografado inválido";
	if (res.status === 403) msg = "O token do ambiente criptografado não tem a permissão 'administrar' (necessária para cadastrar empresa e certificado)";
	throw new DevNotaErro(res.status, msg);
}

export interface DadosEmpresa {
	cnpj: string;
	nome: string;
	nomeFantasia: string | null;
	email: string | null;
	cnae: string | null;
	codigoIbge: string;
	cep: string;
	logradouro: string;
	numero: string;
	bairro: string;
	complemento: string | null;
	regime: "MEI" | "SIMPLES" | "REAL" | "PRESUMIDO";
	ie: string;
	csc?: { id: string; homologacao?: string; producao?: string };
}

function corpoEmpresa(d: DadosEmpresa, novo: boolean) {
	return {
		natureza: d.cnpj.length === 11 ? "PF" : "PJ",
		nome: d.nome,
		nome_fantasia: d.nomeFantasia || undefined,
		email: d.email || undefined,
		cnae: d.cnae || undefined,
		...(novo ? { cnpj: d.cnpj } : {}),
		codigo_ibge: d.codigoIbge,
		cep: d.cep,
		endereco: d.logradouro,
		numero: d.numero,
		bairro: d.bairro,
		complemento: d.complemento || undefined,
		regime: d.regime,
		tipos_emissao: ["nfce"],
		ie: d.ie,
		...(d.csc?.id ? { csc_id: d.csc.id } : {}),
		...(d.csc?.homologacao ? { csc_homologacao: d.csc.homologacao } : {}),
		...(d.csc?.producao ? { csc_producao: d.csc.producao } : {}),
	};
}

export const devnotaAdmin = {
	listar: (c: DevNotaCreds) => chamar<EmpresaDevNota[]>(c, "GET", "/v2/empresas"),

	async buscar(c: DevNotaCreds, uuid: string): Promise<EmpresaDevNota | null> {
		const lista = await this.listar(c);
		return Array.isArray(lista) ? (lista.find((e) => e.uuid === uuid) ?? null) : null;
	},

	criar: (c: DevNotaCreds, d: DadosEmpresa) => chamar<EmpresaDevNota>(c, "POST", "/v2/empresas", corpoEmpresa(d, true)),

	atualizar: (c: DevNotaCreds, uuid: string, d: DadosEmpresa) =>
		chamar<EmpresaDevNota>(c, "PUT", `/v2/empresas/${encodeURIComponent(uuid)}`, corpoEmpresa(d, false)),

	enviarCertificado: (c: DevNotaCreds, uuid: string, arquivoBase64: string, senha: string) =>
		chamar<{ validade: string; ativo: boolean }>(c, "POST", `/v2/empresas/${encodeURIComponent(uuid)}/certificado`, {
			cert_file: arquivoBase64,
			cert_pass: senha,
		}),
};

/** Resumo legível da prontidão para NFC-e, a partir da resposta da DevNota. */
export function prontidaoNfce(e: EmpresaDevNota | null) {
	const p = e?.prontidao?.nfce;
	const falta = (v: true | string[] | undefined) => (v === true ? [] : Array.isArray(v) ? v : ["cadastro"]);
	return {
		sandbox: p?.sandbox ?? true,
		homologacao: falta(p?.homologacao),
		producao: falta(p?.producao),
	};
}
