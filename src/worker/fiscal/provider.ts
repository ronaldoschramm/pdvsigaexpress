/**
 * Adapter fiscal (FiscalProvider). O resto do sistema só conhece esta interface;
 * trocar de DevNota para outro emissor = escrever outro adapter.
 */

import { gtinValido } from "./acbr";

export type Ambiente = "SANDBOX" | "HOMOLOGACAO" | "PRODUCAO";

export interface NfceItem {
	seq: number;
	codigo: string;
	ean: string | null;
	descricao: string;
	ncm: string;
	cest: string | null;
	cfop: string;
	csosnCst: string;
	pisCofinsCst: string;
	origem: number;
	unidade: string;
	quantidade: number; // decimal (ex.: 0.350)
	valorUnitario: number; // reais
	desconto: number; // reais (já inclui o rateio do desconto no total)
	/** Grupo IBS/CBS da reforma tributária (formato DevNota); null = não informar. */
	ibsCbs?: Record<string, unknown> | null;
	/** Regime normal, CST 00: alíquota do ICMS próprio (%), do perfil fiscal. */
	icmsPct?: number | null;
}

export interface NfcePayload {
	ambiente: Ambiente;
	serie: number;
	numero: number;
	referencia: string; // id da venda (idempotência no provedor)
	emitente: { cnpj: string; ie: string | null; razaoSocial: string; uf: string; regime: string; crt: 1 | 3 | 4; endereco: unknown; codigoMunicipio?: string | null;
		/** Regime normal: alíquotas do PIS e da COFINS da loja (%). */
		pisPct?: number | null; cofinsPct?: number | null };
	destinatario: { documento: string } | null;
	itens: NfceItem[];
	pagamentos: { forma: string; valor: number; troco: number }[];
	/** Informações de interesse do contribuinte (infCpl), impressas no DANFE NFC-e. */
	informacoesComplementares?: string | null;
}

/** Endereço do destinatário (NF-e). */
export interface EnderecoNfe {
	logradouro: string; numero: string; complemento?: string | null; bairro: string;
	codigoIbge: string; municipio: string; uf: string; cep: string; fone?: string | null;
}

/** NF-e modelo 55 (tela Notas). Valores em reais, como na NFC-e. */
export interface NfePayload {
	ambiente: Ambiente;
	serie: number;
	numero: number;
	referencia: string; // id da NF-e no PDV (idempotência no emissor)
	emitente: NfcePayload["emitente"];
	natOp: string;
	/** 1 = consumidor final; 0 = revenda/industrialização (contribuinte). */
	indFinal: 0 | 1;
	/** 1 presencial, 2 internet, 9 outros (entrega, telefone…). */
	indPres: 1 | 2 | 9;
	destinatario: {
		documento: string; nome: string;
		/** 1 contribuinte com IE, 2 isento, 9 não contribuinte. */
		indIEDest: 1 | 2 | 9; ie?: string | null; email?: string | null;
		endereco: EnderecoNfe;
	};
	itens: NfceItem[];
	frete: number;
	/** 0 por conta do emitente, 1 do destinatário, 2 de terceiros, 9 sem frete. */
	modFrete: 0 | 1 | 2 | 9;
	transportadora?: { documento?: string | null; nome?: string | null; ie?: string | null; endereco?: string | null; municipio?: string | null; uf?: string | null } | null;
	volumes?: { quantidade?: number | null; especie?: string | null; pesoLiquido?: number | null; pesoBruto?: number | null } | null;
	pagamento: { tipo: "AVISTA" | "PRAZO" | "SEM_PAGAMENTO"; forma: string; duplicatas: { numero: string; vencimento: string; valor: number }[] };
	informacoesComplementares?: string | null;
	/**
	 * DIFAL (EC 87/2015): venda a consumidor final não contribuinte de outro estado, regime normal.
	 * Alíquota interna da UF de destino, FCP de lá e se o estado usa base dupla (LC 190/2022).
	 */
	difal?: { pICMSUFDest: number; pFCPUFDest: number; baseDupla: boolean } | null;
}

export type EmissaoResultado =
	| { status: "AUTORIZADA"; chave: string; numero?: number; protocolo?: string; qrcodeUrl?: string; danfeUrl?: string; xml?: string; providerRef?: string; notaId?: string }
	| { status: "REJEITADA"; codigo: string; motivo: string; correcao?: string }
	| { status: "PROCESSANDO"; providerRef?: string }
	| { status: "CONTINGENCIA"; chave: string; qrcodeUrl?: string; danfeUrl?: string; providerRef?: string; notaId?: string };

export interface FiscalProvider {
	readonly nome: string;
	emitir(p: NfcePayload): Promise<EmissaoResultado>;
	/** Consulta uma emissão em andamento pelo protocolo (providerRef) ou pela referência externa (id da venda). */
	consultar(ref: { protocolo?: string | null; referencia: string; ambiente: Ambiente }): Promise<EmissaoResultado>;
	/** Cancelamento é assíncrono na DevNota: pode voltar PROCESSANDO com o protocolo para consultar depois. */
	cancelar(notaId: string, justificativa: string, ambiente: Ambiente): Promise<CancelResultado>;
	consultarCancelamento(protocolo: string): Promise<CancelResultado>;
	/** XML autorizado (nfeProc) para guarda e envio ao contador. null = indisponível. */
	obterXml(ref: { notaId: string | null; chave: string }): Promise<string | null>;
	/** Inutiliza uma faixa de números (assíncrono na DevNota: pode voltar PROCESSANDO com o protocolo). */
	inutilizar(p: InutilizacaoPedido): Promise<InutilizacaoResultado>;
	consultarInutilizacao(protocolo: string): Promise<InutilizacaoResultado>;
}

export interface InutilizacaoPedido { ambiente: Ambiente; serie: number; numeroInicial: number; numeroFinal: number; justificativa: string }

export type InutilizacaoResultado =
	| { status: "INUTILIZADA"; protocoloSefaz?: string }
	| { status: "PROCESSANDO"; protocolo: string }
	| { status: "RECUSADA"; motivo: string };

/** Acha o XML numa resposta da DevNota: texto XML direto ou base64, em qualquer campo (xml, data, response…). */
export function extrairXml(v: unknown, prof = 0): string | null {
	if (prof > 4 || v == null) return null;
	if (typeof v === "string") {
		const s = v.trim();
		if (s.startsWith("<")) return s;
		if (s.length > 40 && /^[A-Za-z0-9+/=\s]+$/.test(s)) {
			try {
				const bin = atob(s.replace(/\s/g, ""));
				const txt = new TextDecoder().decode(Uint8Array.from(bin, (c) => c.charCodeAt(0))).trim();
				if (txt.startsWith("<")) return txt;
			} catch {
				/* não era base64 */
			}
		}
		return null;
	}
	if (typeof v === "object") {
		const o = v as Record<string, unknown>;
		for (const k of ["xml", "conteudo", "content", "arquivo", "data", "response"]) {
			const r = extrairXml(o[k], prof + 1);
			if (r) return r;
		}
	}
	return null;
}

export type CancelResultado =
	| { status: "CANCELADA"; protocolo?: string }
	| { status: "PROCESSANDO"; protocolo: string }
	| { status: "RECUSADO"; motivo: string };

/** Provedor falso para desenvolvimento: autoriza tudo, rejeita NCM 00000000. */
export class MockProvider implements FiscalProvider {
	readonly nome = "simulado";
	async emitir(p: NfcePayload): Promise<EmissaoResultado> {
		const semIbsCbs = p.emitente.crt === 3 && p.itens.find((i) => !i.ibsCbs);
		if (semIbsCbs) return { status: "REJEITADA", codigo: "1115", motivo: `Grupo IBSCBS não informado [nItem:${semIbsCbs.seq}]` };
		const ruim = p.itens.find((i) => i.ncm === "00000000");
		if (ruim) return { status: "REJEITADA", codigo: "778", motivo: `Informado NCM inexistente [nItem:${ruim.seq}]` };
		const chave = `35${new Date().toISOString().slice(2, 7).replace("-", "")}${p.emitente.cnpj}65${String(p.serie).padStart(3, "0")}${String(p.numero).padStart(9, "0")}1${String(p.numero).padStart(8, "0")}`.padEnd(44, "0").slice(0, 44);
		return { status: "AUTORIZADA", chave, protocolo: `MOCK${Date.now()}`, qrcodeUrl: `https://www.homologacao.nfce.fazenda.sp.gov.br/qrcode?p=${chave}` };
	}
	/** NF-e do modo treino: autoriza na hora (NCM 00000000 simula uma rejeição). */
	async emitirNfe(p: NfePayload): Promise<EmissaoResultado> {
		const ruim = p.itens.find((i) => i.ncm === "00000000");
		if (ruim) return { status: "REJEITADA", codigo: "778", motivo: `Informado NCM inexistente [nItem:${ruim.seq}]` };
		const chave = `35${new Date().toISOString().slice(2, 7).replace("-", "")}${p.emitente.cnpj}55${String(p.serie).padStart(3, "0")}${String(p.numero).padStart(9, "0")}1${String(p.numero).padStart(8, "0")}`.padEnd(44, "0").slice(0, 44);
		const xml = `<?xml version="1.0" encoding="UTF-8"?>
<!-- NF-e SIMULADA (modo treino): sem valor fiscal -->
<nfeProc simulado="true"><chNFe>${chave}</chNFe></nfeProc>`;
		return { status: "AUTORIZADA", chave, numero: p.numero, protocolo: `MOCK${Date.now()}`, xml };
	}
	async cartaCorrecao(): Promise<{ status: "REGISTRADA"; protocolo?: string }> {
		return { status: "REGISTRADA", protocolo: `MOCKCCE${Date.now()}` };
	}
	async obterXml(ref: { notaId: string | null; chave: string }): Promise<string | null> {
		return `<?xml version="1.0" encoding="UTF-8"?>
<!-- NFC-e SIMULADA (modo treino): sem valor fiscal -->
<nfeProc simulado="true"><chNFe>${ref.chave}</chNFe></nfeProc>`;
	}
	async consultar(): Promise<EmissaoResultado> {
		return { status: "PROCESSANDO" };
	}
	async cancelar(): Promise<CancelResultado> {
		return { status: "CANCELADA", protocolo: `MOCKCANC${Date.now()}` };
	}
	async consultarCancelamento(protocolo: string): Promise<CancelResultado> {
		return { status: "CANCELADA", protocolo };
	}
	async inutilizar(): Promise<InutilizacaoResultado> {
		return { status: "INUTILIZADA", protocoloSefaz: `MOCKINUT${Date.now()}` };
	}
	async consultarInutilizacao(): Promise<InutilizacaoResultado> {
		return { status: "INUTILIZADA" };
	}
}

// ---------------------------------------------------------------------------
// DevNota — https://app.devnota.com.br/docs/  (API v2, NFC-e modelo 65)
// ---------------------------------------------------------------------------

const AMBIENTE_DEVNOTA: Record<Ambiente, string> = { SANDBOX: "sandbox", HOMOLOGACAO: "homologacao", PRODUCAO: "producao" };

const FORMA_DEVNOTA: Record<string, string> = {
	DINHEIRO: "Dinheiro",
	PIX: "Pix",
	CREDITO: "CartaoCredito",
	DEBITO: "CartaoDebito",
	FIADO: "CreditoLoja", // tPag 05: crédito loja (conta do cliente)
	VALE: "CreditoLoja", // vale-troca também é crédito loja
};

interface DevNotaErro {
	codigo?: string | number;
	mensagem?: string;
	correcao?: string;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const r2 = (n: number) => Math.round(n * 100) / 100;

export class DevNotaProvider implements FiscalProvider {
	readonly nome = "DevNota";

	constructor(
		private readonly baseUrl: string,
		private readonly token: string,
		/** Empresa da loja na DevNota. Pode faltar só no sandbox (usa o perfil de testes da conta). */
		private readonly companyUuid: string | null,
	) {}

	private async call(method: "GET" | "POST", path: string, body?: unknown) {
		const headers: Record<string, string> = {
			Authorization: `Bearer ${this.token}`,
			Accept: "application/json",
			"Content-Type": "application/json",
		};
		if (this.companyUuid) headers["Company-uuid"] = this.companyUuid;
		const res = await fetch(`${this.baseUrl}${path}`, {
			method,
			headers,
			body: body ? JSON.stringify(body) : undefined,
			signal: AbortSignal.timeout(10_000),
		});
		const json = (await res.json().catch(() => ({}))) as Record<string, unknown>;
		return { status: res.status, json };
	}

	/** Converte qualquer formato de erro da DevNota (lista, objeto, 422 do Laravel) em codigo/motivo/correcao. */
	private erro(status: number, json: Record<string, unknown>): EmissaoResultado {
		const lista = (Array.isArray(json) ? json : Array.isArray(json.response) ? json.response : json.response ? [json.response] : []) as DevNotaErro[];
		if (lista.length && (lista[0].mensagem || lista[0].codigo)) {
			return {
				status: "REJEITADA",
				codigo: String(lista[0].codigo ?? status),
				motivo: lista.map((e) => e.mensagem).filter(Boolean).join(" | ") || "Erro na emissão",
				correcao: lista.map((e) => e.correcao).filter((c) => c && c !== "Correção não fornecida pelo provedor").join(" | ") || undefined,
			};
		}
		if (json.errors && typeof json.errors === "object") {
			const msgs = Object.entries(json.errors as Record<string, string[]>).map(([campo, m]) => `${campo}: ${m.join(", ")}`);
			return { status: "REJEITADA", codigo: String(status), motivo: msgs.join(" | ") };
		}
		const msg = (json.message as string) || (json.mensagem as string) || `HTTP ${status}`;
		const amigavel: Record<number, string> = {
			401: "Token do ambiente criptografado inválido ou expirado. Avise o suporte",
			402: "Limite de notas da plataforma atingido neste mês. Avise o suporte",
			403: "Ambiente criptografado sem permissão de emitir, ou empresa bloqueada. Avise o suporte",
			429: "Muitas emissões por minuto no ambiente criptografado. Aguarde alguns segundos",
		};
		return { status: "REJEITADA", codigo: String(status), motivo: amigavel[status] ?? msg };
	}

	private montar(p: NfcePayload) {
		const simples = p.emitente.crt !== 3;
		return {
			ambiente: AMBIENTE_DEVNOTA[p.ambiente],
			referencia_externa: p.referencia,
			numero: p.numero,
			serie: p.serie,
			...(p.destinatario ? { cliente: { cpfCnpj: p.destinatario.documento } } : {}),
			pedido: {
				...(p.informacoesComplementares ? { informacoesComplementares: p.informacoesComplementares.slice(0, 5000) } : {}),
				pagamento: {
					formas: p.pagamentos.map((f) => ({ tipo: FORMA_DEVNOTA[f.forma] ?? "Outros", valor: r2(f.valor) })),
				},
			},
			itens: p.itens.map((i) => ({
				codigo: i.codigo,
				descricao: i.descricao,
				ncm: i.ncm,
				// Código de barras inválido (interno da loja, prefixo restrito, dígito errado) vai sem GTIN
				...(gtinValido(i.ean) ? { ean: i.ean!.trim() } : {}),
				...(i.cest ? { cest: i.cest } : {}),
				cfop: i.cfop,
				unidadeMedida: i.unidade,
				quantidade: i.quantidade,
				valorUnitario: r2(i.valorUnitario),
				...(i.desconto > 0 ? { desconto: r2(i.desconto) } : {}),
				impostos: {
					icms: { situacaoTributaria: i.csosnCst, origem: i.origem },
					// Simples/MEI: PIS/COFINS sem destaque (valor 0). Regime normal com alíquota fica para quando houver loja piloto nesse regime.
					pis: { situacaoTributaria: i.pisCofinsCst, ...(simples ? { valor: 0 } : { baseCalculo: 0, aliquota: 0 }) },
					cofins: { situacaoTributaria: i.pisCofinsCst, ...(simples ? { valor: 0 } : { baseCalculo: 0, aliquota: 0 }) },
					...(i.ibsCbs ? { ibsCbs: i.ibsCbs } : {}),
				},
			})),
		};
	}

	/** Lê o resultado de um protocolo. */
	private async protocolo(protocolo: string, ambiente: Ambiente): Promise<EmissaoResultado> {
		const { status, json } = await this.call("GET", `/v2/consulta/protocolo/${encodeURIComponent(protocolo)}`);
		if (status >= 400) return status >= 500 ? { status: "PROCESSANDO", providerRef: protocolo } : this.erro(status, json);
		const st = String(json.status ?? "");
		if (st === "criado" || st === "processando") return { status: "PROCESSANDO", providerRef: protocolo };
		if (st === "processado") {
			const r = (json.response ?? {}) as { id?: string; numero?: string; chave?: string; status?: string };
			const nota = r.id ? await this.nota(r.id) : null;
			return {
				status: "AUTORIZADA",
				chave: r.chave ?? nota?.chave ?? "",
				numero: r.numero ? Number(r.numero) : undefined,
				providerRef: protocolo,
				notaId: r.id,
				danfeUrl: nota?.link,
			};
		}
		void ambiente;
		return this.erro(status, json); // processado_com_erro | erro
	}

	private async nota(id: string): Promise<{ chave?: string; link?: string } | null> {
		const { status, json } = await this.call("GET", `/v2/nfc/${encodeURIComponent(id)}`);
		return status === 200 ? (json as { chave?: string; link?: string }) : null;
	}

	/** Espera o resultado por alguns segundos; se não vier, devolve PROCESSANDO e o cron consulta depois. */
	private async aguardar(protocolo: string, ambiente: Ambiente): Promise<EmissaoResultado> {
		for (const espera of [800, 1200, 1500, 2000, 2500]) {
			await sleep(espera);
			const r = await this.protocolo(protocolo, ambiente);
			if (r.status !== "PROCESSANDO") return r;
		}
		return { status: "PROCESSANDO", providerRef: protocolo };
	}

	async emitir(p: NfcePayload): Promise<EmissaoResultado> {
		const { status, json } = await this.call("POST", "/v2/nfc/gerar", this.montar(p));
		if (status >= 500) throw new Error(`Ambiente criptografado indisponível (HTTP ${status})`);
		if (status !== 200 && status !== 201) return this.erro(status, json);
		const protocolo = String(json.protocolo ?? "");
		if (!protocolo) return this.erro(status, json);
		// 200 = replay idempotente (mesma referencia_externa): já pode estar processado
		return this.aguardar(protocolo, p.ambiente);
	}

	async consultar(ref: { protocolo?: string | null; referencia: string; ambiente: Ambiente }): Promise<EmissaoResultado> {
		if (ref.protocolo) return this.protocolo(ref.protocolo, ref.ambiente);
		const { status, json } = await this.call("GET", `/v2/consulta/referencia/${encodeURIComponent(ref.referencia)}`);
		const protocolo = status === 200 ? String((json as { protocolo?: unknown }).protocolo ?? "") : "";
		return protocolo ? this.protocolo(protocolo, ref.ambiente) : { status: "PROCESSANDO" };
	}

	private motivoErro(status: number, json: Record<string, unknown>, padrao: string) {
		const e = this.erro(status, json);
		return e.status === "REJEITADA" ? e.motivo : padrao;
	}

	async consultarCancelamento(protocolo: string): Promise<CancelResultado> {
		const { status, json } = await this.call("GET", `/v2/consulta/protocolo/${encodeURIComponent(protocolo)}`);
		if (status >= 500) return { status: "PROCESSANDO", protocolo };
		if (status >= 400) return { status: "RECUSADO", motivo: this.motivoErro(status, json, `HTTP ${status}`) };
		const st = String(json.status ?? "");
		if (st === "criado" || st === "processando") return { status: "PROCESSANDO", protocolo };
		if (st === "processado") return { status: "CANCELADA", protocolo };
		return { status: "RECUSADO", motivo: this.motivoErro(status, json, "Cancelamento recusado pela SEFAZ") };
	}

	/** GET /v2/nfc/{id}/xml: a DevNota guarda o XML por 5 anos e devolve em base64. */
	async obterXml(ref: { notaId: string | null; chave: string }): Promise<string | null> {
		if (!ref.notaId) return null;
		const { status, json } = await this.call("GET", `/v2/nfc/${encodeURIComponent(ref.notaId)}/xml`);
		if (status !== 200 || (json as { success?: unknown }).success === false) return null;
		return extrairXml(json);
	}

	/** POST /v2/nfc/{id}/cancelar devolve um protocolo; espera alguns segundos pelo resultado da SEFAZ. */
	async cancelar(notaId: string, justificativa: string, ambiente: Ambiente): Promise<CancelResultado> {
		const { status, json } = await this.call("POST", `/v2/nfc/${encodeURIComponent(notaId)}/cancelar`, {
			ambiente: AMBIENTE_DEVNOTA[ambiente],
			justificativa,
		});
		if (status >= 500) throw new Error(`Ambiente criptografado indisponível (HTTP ${status})`);
		if (status !== 200 && status !== 201) return { status: "RECUSADO", motivo: this.motivoErro(status, json, `HTTP ${status}`) };
		const protocolo = String(json.protocolo ?? "");
		if (!protocolo) return { status: "RECUSADO", motivo: "O ambiente criptografado não devolveu o protocolo do cancelamento" };
		for (const espera of [800, 1200, 1500, 2000, 2500]) {
			await sleep(espera);
			const r = await this.consultarCancelamento(protocolo);
			if (r.status !== "PROCESSANDO") return r;
		}
		return { status: "PROCESSANDO", protocolo };
	}

	/** GET /v2/consulta/protocolo/{protocolo} de um pedido de inutilização. */
	async consultarInutilizacao(protocolo: string): Promise<InutilizacaoResultado> {
		const { status, json } = await this.call("GET", `/v2/consulta/protocolo/${encodeURIComponent(protocolo)}`);
		if (status >= 500) return { status: "PROCESSANDO", protocolo };
		if (status >= 400) return { status: "RECUSADA", motivo: this.motivoErro(status, json, `HTTP ${status}`) };
		const st = String(json.status ?? "");
		if (st === "criado" || st === "processando") return { status: "PROCESSANDO", protocolo };
		if (st === "processado") {
			const r = (json.response ?? {}) as { protocoloSefaz?: unknown };
			return { status: "INUTILIZADA", protocoloSefaz: r.protocoloSefaz ? String(r.protocoloSefaz) : undefined };
		}
		return { status: "RECUSADA", motivo: this.motivoErro(status, json, "Inutilização recusada pela SEFAZ") };
	}

	/** POST /v2/nfc/inutilizar (até 1000 números por pedido); espera alguns segundos pelo resultado da SEFAZ. */
	async inutilizar(p: InutilizacaoPedido): Promise<InutilizacaoResultado> {
		const { status, json } = await this.call("POST", "/v2/nfc/inutilizar", {
			ambiente: AMBIENTE_DEVNOTA[p.ambiente],
			serie: p.serie,
			numeroInicial: p.numeroInicial,
			numeroFinal: p.numeroFinal,
			justificativa: p.justificativa,
		});
		if (status >= 500) throw new Error(`Ambiente criptografado indisponível (HTTP ${status})`);
		if (status !== 200 && status !== 201) return { status: "RECUSADA", motivo: this.motivoErro(status, json, `HTTP ${status}`) };
		const protocolo = String(json.protocolo ?? "");
		if (!protocolo) return { status: "RECUSADA", motivo: "O ambiente criptografado não devolveu o protocolo da inutilização" };
		for (const espera of [800, 1200, 1500, 2000, 2500]) {
			await sleep(espera);
			const r = await this.consultarInutilizacao(protocolo);
			if (r.status !== "PROCESSANDO") return r;
		}
		return { status: "PROCESSANDO", protocolo };
	}

	/** Diagnóstico para a tela de configuração: token válido? empresa encontrada e pronta para NFC-e? */
	async diagnostico(): Promise<{ ok: boolean; mensagem: string; empresa?: unknown }> {
		const { status, json } = await this.call("GET", "/v2/empresas");
		if (status === 401) return { ok: false, mensagem: "Token do ambiente criptografado inválido" };
		if (status === 403) return { ok: true, mensagem: "Token aceito (sem permissão 'administrar' para listar empresas; a emissão pode funcionar mesmo assim)" };
		if (status !== 200 || !Array.isArray(json)) return { ok: false, mensagem: `Resposta inesperada do ambiente criptografado (HTTP ${status})` };
		if (!this.companyUuid) return { ok: true, mensagem: `Token válido. ${json.length} empresa(s) na conta. Informe o UUID da empresa desta loja para sair do sandbox.` };
		const emp = (json as { uuid: string }[]).find((e) => e.uuid === this.companyUuid);
		if (!emp) return { ok: false, mensagem: "Token válido, mas a empresa (UUID) não foi encontrada no ambiente criptografado" };
		return { ok: true, mensagem: "Conectado ao ambiente criptografado", empresa: emp };
	}
}
