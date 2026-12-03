/**
 * Adapter fiscal (FiscalProvider). O resto do sistema só conhece esta interface;
 * trocar de DevNota para outro emissor = escrever outro adapter.
 */

export interface NfceItem {
	seq: number;
	codigo: string;
	descricao: string;
	ncm: string;
	cfop: string;
	csosnCst: string;
	unidade: string;
	quantidade: number; // decimal (ex.: 0.350)
	valorUnitario: number; // reais
	desconto: number; // reais
}

export interface NfcePayload {
	ambiente: "HOMOLOGACAO" | "PRODUCAO";
	serie: number;
	numero: number;
	referencia: string; // id da venda (idempotência no provedor)
	emitente: { cnpj: string; ie: string | null; razaoSocial: string; uf: string; regime: string; crt: 1 | 3 | 4; endereco: unknown };
	destinatario: { documento: string } | null;
	itens: NfceItem[];
	pagamentos: { forma: string; valor: number; troco: number }[];
}

export type EmissaoResultado =
	| { status: "AUTORIZADA"; chave: string; protocolo: string; qrcodeUrl: string; xml?: string; pdfUrl?: string; providerRef?: string }
	| { status: "REJEITADA"; codigo: string; motivo: string }
	| { status: "PROCESSANDO"; providerRef?: string }
	| { status: "CONTINGENCIA"; chave: string; qrcodeUrl: string; providerRef?: string };

export interface FiscalProvider {
	emitir(p: NfcePayload): Promise<EmissaoResultado>;
	consultar(referencia: string): Promise<EmissaoResultado>;
	cancelar(chave: string, justificativa: string): Promise<{ ok: boolean; motivo?: string }>;
}

/** Provedor falso para desenvolvimento: autoriza tudo, rejeita NCM 00000000. */
export class MockProvider implements FiscalProvider {
	async emitir(p: NfcePayload): Promise<EmissaoResultado> {
		const ruim = p.itens.find((i) => i.ncm === "00000000");
		if (ruim) return { status: "REJEITADA", codigo: "778", motivo: `Informado NCM inexistente [nItem:${ruim.seq}]` };
		const chave = `${"35"}${new Date().toISOString().slice(2, 7).replace("-", "")}${p.emitente.cnpj}65${String(p.serie).padStart(3, "0")}${String(p.numero).padStart(9, "0")}1${String(p.numero).padStart(8, "0")}`.padEnd(44, "0").slice(0, 44);
		return { status: "AUTORIZADA", chave, protocolo: `MOCK${Date.now()}`, qrcodeUrl: `https://www.homologacao.nfce.fazenda.sp.gov.br/qrcode?p=${chave}` };
	}
	async consultar(): Promise<EmissaoResultado> {
		return { status: "PROCESSANDO" };
	}
	async cancelar() {
		return { ok: true };
	}
}

/**
 * Adapter DevNota — ESQUELETO.
 * TODO(Sprint 1): confirmar endpoints, autenticação e formato do JSON na documentação da DevNota
 * e mapear NfcePayload -> payload deles e a resposta -> EmissaoResultado.
 */
export class DevNotaProvider implements FiscalProvider {
	constructor(
		private readonly baseUrl: string,
		private readonly token: string,
	) {}

	private async call(path: string, body?: unknown) {
		const res = await fetch(`${this.baseUrl}${path}`, {
			method: body ? "POST" : "GET",
			headers: { Authorization: `Bearer ${this.token}`, "Content-Type": "application/json" },
			body: body ? JSON.stringify(body) : undefined,
			signal: AbortSignal.timeout(8000),
		});
		return { status: res.status, json: (await res.json().catch(() => ({}))) as Record<string, unknown> };
	}

	async emitir(p: NfcePayload): Promise<EmissaoResultado> {
		void this.call;
		void p;
		throw new Error("DevNotaProvider.emitir ainda não implementado — mapear a API DevNota (ver ESCOPO.md, Sprint 1)");
	}
	async consultar(referencia: string): Promise<EmissaoResultado> {
		void referencia;
		throw new Error("DevNotaProvider.consultar ainda não implementado");
	}
	async cancelar(chave: string, justificativa: string): Promise<{ ok: boolean; motivo?: string }> {
		void chave;
		void justificativa;
		throw new Error("DevNotaProvider.cancelar ainda não implementado");
	}
}
