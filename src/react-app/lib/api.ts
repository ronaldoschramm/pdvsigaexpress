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
		/** Pix com confirmação automática: liberado pela administração / e com o Asaas da loja ligado. */
		pix_auto_liberado?: number; pix_auto?: number;
		logo_versao: string | null; cupom_mensagem: string | null; cupom_msg_inicio: string | null; cupom_msg_fim: string | null;
		/** Texto da cobrança do fiado pelo WhatsApp; null = padrão. */
		fiado_msg_cobranca?: string | null;
		plano?: string;
		/** NFC-e por mês da loja (plano ou personalizada pela administração). */
		nfceMes?: number;
		/** Relatórios gerenciais liberados no plano da loja. */
		relatoriosGerenciais?: boolean;
		ie?: string | null; telefone?: string | null; logradouro?: string | null; numero?: string | null;
		complemento?: string | null; bairro?: string | null; cep?: string | null;
	};
	cobranca?: SituacaoCobranca;
	/** Adicionais liberados (contratados, em teste ou cortesia), ex.: ["FINANCEIRO"]. */
	modulos?: string[];
	/** Grupo de lojas (filiais). `lojas` só vem para o gerente da matriz (quem troca de loja). */
	grupo?: { nome: string; dono: boolean; lojas?: { id: string; nome: string; matriz: boolean }[] } | null;
	cadastroModo?: ModoCadastro;
}

/** Mesma forma de src/worker/lib/cobranca.ts (situacao). */
export interface SituacaoCobranca {
	estado: "GRATIS" | "ISENTA" | "TESTE" | "TESTE_ACABOU" | "EM_DIA" | "ATRASADA" | "BLOQUEADA";
	bloqueado: boolean; testeAte: string | null; diasTeste: number | null; atrasoDesde: string | null; bloqueiaEm: string | null;
}

/** Plano com franquia 0 não emite NFC-e fora do modo Treino (mesma regra do servidor: src/worker/lib/planos.ts). */
export const semNfce = (t: Pick<Me["tenant"], "nfceMes" | "ambiente">) => t.ambiente !== "SANDBOX" && !t.nfceMes;

export interface Product {
	id: string; codigo: string | null; ean: string | null; descricao: string; preco_cent: number; unidade: string;
	ncm: string; cest: string | null; fiscal_profile_id: string | null; favorito: number; ativo: number; updated_at: string;
	/** Quando o produto entrou ou o preço de venda mudou (etiquetas). */
	preco_alterado_em?: string | null;
	/** 1 = item "Taxa de serviço" (Mesas e comandas): não aparece na busca do caixa nem da comanda. */
	servico?: number;
	/** Grade: combinações do mesmo modelo têm o mesmo grade_id (null = produto simples). */
	grade_id?: string | null; grade_nome?: string | null; grade_tam?: string | null; grade_cor?: string | null; grade_ordem?: number | null;
	/** Filiais: produto que veio do cadastro da matriz (e, no modo misto, se esta loja mudou o preço). */
	origem_id?: string | null; preco_local?: number;
}

/** Como a loja cuida do cadastro de produtos no grupo (Filiais, Fase 2). */
export type ModoCadastro = "PROPRIO" | "RECEBE" | "MISTO";

/** Tamanhos e cores de uma grade, na ordem cadastrada. */
export function eixosGrade(vars: Product[]) {
	const o = (p: Product) => p.grade_ordem ?? 0;
	const tams = [...new Map([...vars].sort((a, b) => Math.floor(o(a) / 1000) - Math.floor(o(b) / 1000)).filter((p) => p.grade_tam != null).map((p) => [p.grade_tam!.toLowerCase(), p.grade_tam!])).values()];
	const cores = [...new Map([...vars].sort((a, b) => (o(a) % 1000) - (o(b) % 1000)).filter((p) => p.grade_cor != null).map((p) => [p.grade_cor!.toLowerCase(), p.grade_cor!])).values()];
	const achar = (t: string | null, c: string | null) =>
		vars.find((p) => (p.grade_tam ?? "").toLowerCase() === (t ?? "").toLowerCase() && (p.grade_cor ?? "").toLowerCase() === (c ?? "").toLowerCase());
	return { tams, cores, achar };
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
