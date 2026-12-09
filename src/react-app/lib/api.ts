export class ApiError extends Error {
	constructor(
		readonly status: number,
		message: string,
		readonly body: unknown,
	) {
		super(message);
	}
}

export async function api<T = unknown>(path: string, init: { method?: string; body?: unknown } = {}): Promise<T> {
	const res = await fetch(`/api${path}`, {
		method: init.method ?? (init.body ? "POST" : "GET"),
		headers: init.body ? { "Content-Type": init.body instanceof Blob ? init.body.type || "application/octet-stream" : "application/json" } : undefined,
		body: init.body instanceof Blob ? init.body : init.body ? JSON.stringify(init.body) : undefined,
		credentials: "same-origin",
	});
	const json = await res.json().catch(() => ({}));
	if (!res.ok && res.status !== 202 && res.status !== 422) {
		const msg = (json as { erro?: string; detalhes?: string[] }).detalhes?.join("\n") || (json as { erro?: string }).erro || res.statusText;
		throw new ApiError(res.status, msg, json);
	}
	return json as T;
}

export interface Me {
	user: { id: string; nome: string; papel: "GERENTE" | "OPERADOR"; limiteDescontoPct: number; admin?: boolean };
	tenant: {
		id: string; slug: string; cnpj: string; razao_social: string; nome_fantasia: string | null; uf: string;
		regime: string; ambiente: "SANDBOX" | "HOMOLOGACAO" | "PRODUCAO"; devnota_company_uuid: string | null; certificado_validade: string | null; serie_nfce: number; chave_pix: string | null; municipio: string | null; devnota_configurado: number;
		logo_versao: string | null; cupom_mensagem: string | null; cupom_msg_inicio: string | null; cupom_msg_fim: string | null;
		plano?: string;
		/** NFC-e por mês da loja (plano ou personalizada pela administração). */
		nfceMes?: number;
		ie?: string | null; telefone?: string | null; logradouro?: string | null; numero?: string | null;
		complemento?: string | null; bairro?: string | null; cep?: string | null;
	};
	cobranca?: SituacaoCobranca;
	/** Adicionais liberados (contratados, em teste ou cortesia), ex.: ["FINANCEIRO"]. */
	modulos?: string[];
}

/** Mesma forma de src/worker/lib/cobranca.ts (situacao). */
export interface SituacaoCobranca {
	estado: "ISENTA" | "TESTE" | "TESTE_ACABOU" | "EM_DIA" | "ATRASADA" | "BLOQUEADA";
	bloqueado: boolean; testeAte: string | null; diasTeste: number | null; atrasoDesde: string | null; bloqueiaEm: string | null;
}

/** Plano com franquia 0 não emite NFC-e fora do modo Treino (mesma regra do servidor: src/worker/lib/planos.ts). */
export const semNfce = (t: Pick<Me["tenant"], "nfceMes" | "ambiente">) => t.ambiente !== "SANDBOX" && !t.nfceMes;

export interface Product {
	id: string; codigo: string | null; ean: string | null; descricao: string; preco_cent: number; unidade: string;
	ncm: string; cest: string | null; fiscal_profile_id: string | null; favorito: number; ativo: number; updated_at: string;
}

export const brl = (cent: number) => (cent / 100).toLocaleString("pt-BR", { style: "currency", currency: "BRL" });

/** "12,50" | "R$ 1.234,50" | "12.50" | "12" → centavos. Vazio ou inválido → NaN. */
export const parseCent = (s: string) => {
	const limpo = s.replace(/R\$|\s/gi, "");
	if (!limpo) return NaN;
	// Com vírgula: padrão BR (ponto = milhar). Sem vírgula: ponto é decimal.
	const n = Number(limpo.includes(",") ? limpo.replace(/\./g, "").replace(",", ".") : limpo);
	return Number.isFinite(n) ? Math.round(n * 100) : NaN;
};

/** "2,350" | "10" → milésimos. Vazio ou inválido → NaN. */
export const parseQtd = (s: string) => {
	const n = Number(s.trim().replace(/\./g, "").replace(",", "."));
	return s.trim() && Number.isFinite(n) ? Math.round(n * 1000) : NaN;
};
