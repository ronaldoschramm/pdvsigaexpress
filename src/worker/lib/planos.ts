/**
 * Planos do PDV SigaExpress. Preço, usuários, franquia e descrição são editados pela administração
 * (Administração › Planos) e ficam em plataforma_config; estes são só os valores padrão.
 * Notas do modo Treino e de Homologação não contam (não têm valor fiscal).
 */
export interface Plano {
	nome: string;
	precoCent: number;
	usuarios: number;
	nfceMes: number;
	descricao: string;
}

export type CodigoPlano = "BASICO" | "ESSENCIAL" | "PRATA";
export const CODIGOS_PLANO: CodigoPlano[] = ["BASICO", "ESSENCIAL", "PRATA"];

export interface TabelaPlanos {
	planos: Record<CodigoPlano, Plano>;
	/** Cada NFC-e acima da franquia do mês. */
	notaExtraCent: number;
}

export const PLANOS_PADRAO: TabelaPlanos = {
	planos: {
		BASICO: { nome: "Básico", precoCent: 900, usuarios: 2, nfceMes: 0, descricao: "Cupom gerencial ilimitado. Não emite NFC-e." },
		ESSENCIAL: { nome: "Essencial", precoCent: 2900, usuarios: 3, nfceMes: 20, descricao: "20 NFC-e por mês e cupom gerencial ilimitado." },
		PRATA: { nome: "Prata", precoCent: 7900, usuarios: 6, nfceMes: 100, descricao: "100 NFC-e por mês e cupom gerencial ilimitado." },
	},
	notaExtraCent: 69,
};

/** Tabela em uso neste isolate. Relida do D1 a cada 30 s (carregarPlanos), então uma mudança vale em até meio minuto. */
let tabela: TabelaPlanos = PLANOS_PADRAO;
let lidaEm = 0;
const VALIDADE_MS = 30_000;

export const tabelaPlanos = () => tabela;

/** Completa com o padrão o que faltar (ex.: configuração gravada antes de um campo novo existir). */
export function mesclarTabela(salva: Partial<TabelaPlanos> | null | undefined): TabelaPlanos {
	const planos = { ...PLANOS_PADRAO.planos };
	for (const c of CODIGOS_PLANO) planos[c] = { ...PLANOS_PADRAO.planos[c], ...(salva?.planos?.[c] ?? {}) };
	return { planos, notaExtraCent: salva?.notaExtraCent ?? PLANOS_PADRAO.notaExtraCent };
}

export async function carregarPlanos(db: D1Database, forcar = false): Promise<TabelaPlanos> {
	if (!forcar && Date.now() - lidaEm < VALIDADE_MS) return tabela;
	try {
		const row = await db.prepare("SELECT valor FROM plataforma_config WHERE chave = 'planos'").first<{ valor: string }>();
		tabela = mesclarTabela(row ? (JSON.parse(row.valor) as Partial<TabelaPlanos>) : null);
		lidaEm = Date.now();
	} catch (e) {
		console.error("carregarPlanos", e); // mantém a tabela anterior e tenta de novo na próxima requisição
	}
	return tabela;
}

/** Usado pela administração logo depois de salvar (e pelos testes). */
export function definirTabela(t: TabelaPlanos) {
	tabela = t;
	lidaEm = Date.now();
}

export const codigoPlano = (p: string | null | undefined): CodigoPlano => (p && (CODIGOS_PLANO as string[]).includes(p) ? (p as CodigoPlano) : "BASICO");
export const planoDe = (p: string | null | undefined) => tabela.planos[codigoPlano(p)];

/** Plano sem NFC-e: só bloqueia fora do modo Treino (no Treino as notas são fictícias). */
export const emiteNfce = (plano: string | null | undefined, ambiente: string) => ambiente === "SANDBOX" || planoDe(plano).nfceMes > 0;

/** Mês corrente no horário de Brasília (AAAA-MM) e seu intervalo em UTC. */
export function mesBrasilia(agora = new Date()) {
	const br = new Date(agora.getTime() - 3 * 3600e3);
	const ano = br.getUTCFullYear();
	const mes = br.getUTCMonth();
	const iso = (a: number, m: number) => new Date(Date.UTC(a, m, 1, 3)).toISOString();
	return { mes: `${ano}-${String(mes + 1).padStart(2, "0")}`, de: iso(ano, mes), ate: iso(ano, mes + 1) };
}

/** Conta do mês: franquia, notas extras e valor. */
export function contaDoMes(plano: string | null | undefined, nfce: number) {
	const p = planoDe(plano);
	const extras = Math.max(nfce - p.nfceMes, 0);
	const extrasCent = extras * tabela.notaExtraCent;
	return { extras, extrasCent, totalCent: p.precoCent + extrasCent };
}

/** SQL das NFC-e de produção autorizadas no intervalo (cancelada depois também conta: foi emitida). */
export const SQL_NFCE_MES = `SELECT COUNT(*) AS n FROM fiscal_docs
  WHERE tenant_id = ?1 AND ambiente = 'PRODUCAO' AND status IN ('AUTORIZADA','CANCELANDO','CANCELADA')
    AND autorizado_em >= ?2 AND autorizado_em < ?3`;
