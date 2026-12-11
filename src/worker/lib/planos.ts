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
	/** Texto extra opcional para o cliente (o resumo com usuários e NFC-e é montado sozinho: resumoPlano). */
	descricao: string;
	/**
	 * Relatórios gerenciais (estoque valorizado, devedores, reposição, lucro), sem cobrança à parte.
	 * A administração liga em qualquer plano; enquanto não definir, vale a regra do preço (RELATORIOS_PRECO_MIN_CENT).
	 */
	relatoriosGerenciais?: boolean;
}

/** Padrão dos relatórios gerenciais: liberados nos planos a partir de R$ 29. */
export const RELATORIOS_PRECO_MIN_CENT = 2900;

export type CodigoPlano = "GRATIS" | "BASICO" | "ESSENCIAL" | "COMPLETO" | "PRATA";
export const CODIGOS_PLANO: CodigoPlano[] = ["GRATIS", "BASICO", "ESSENCIAL", "COMPLETO", "PRATA"];
/** Plano Grátis: igual ao MEI (BASICO), sem mensalidade e sem NFC-e (só cupom gerencial). Preço e NFC-e são sempre 0. */
export const PLANO_GRATIS: CodigoPlano = "GRATIS";

export interface TabelaPlanos {
	planos: Record<CodigoPlano, Plano>;
	/** Preço de cada nota avulsa (pacotes comprados por Pix depois que a franquia do mês acaba). */
	notaExtraCent: number;
	/** Tamanhos de pacote de notas avulsas oferecidos à loja. */
	pacotesNfce: number[];
	/** Dias de validade das notas avulsas (compradas ou cortesia), contados da liberação. */
	validadeCreditosDias: number;
	/** Adicionais opcionais (cobrados à parte do plano, em assinatura própria no Asaas). */
	modulos: Record<CodigoModulo, ConfigModulo>;
	/** O que a administração editou nos adicionais (Administração › Planos). Ausente: valem os padrões do código. */
	adicionais?: Partial<Record<CodigoModulo, Partial<ConfigModulo>>>;
}

export interface ConfigModulo {
	precoCent: number;
	testeDias: number;
	/** Só no Compras: notas de fornecedor por mês incluídas. */
	notasMes?: number;
}

export type CodigoModulo = "FINANCEIRO" | "NOTAS" | "OS" | "COMPRAS" | "COMANDAS" | "ORCAMENTOS" | "USUARIOS" | "CARDAPIO";
export const CODIGOS_MODULO: CodigoModulo[] = ["FINANCEIRO", "NOTAS", "OS", "COMPRAS", "COMANDAS", "ORCAMENTOS", "USUARIOS", "CARDAPIO"];
export const NOME_MODULO: Record<CodigoModulo, string> = { FINANCEIRO: "Financeiro", NOTAS: "Notas fiscais (NF-e e NFS-e) e Ordem de serviço", OS: "Ordem de serviço", COMPRAS: "Compras", COMANDAS: "Mesas e comandas", ORCAMENTOS: "Orçamentos", USUARIOS: "Usuário adicional", CARDAPIO: "Cardápio digital" };
/** Usuário adicional: vendido por quantidade (cada um soma 1 ao limite de usuários do plano), em qualquer plano, sem teste grátis. */
export const MODULO_USUARIOS: CodigoModulo = "USUARIOS";
export const MAX_USUARIOS_ADICIONAIS = 50;
/** Adicionais que vêm dentro do plano (combo): liberados enquanto a loja estiver nele, sem assinatura própria. */
export const MODULOS_DO_PLANO: Partial<Record<CodigoPlano, CodigoModulo[]>> = { COMPLETO: ["FINANCEIRO", "NOTAS", "COMPRAS"] };
export const modulosDoPlano = (p: string | null | undefined): CodigoModulo[] => MODULOS_DO_PLANO[codigoPlano(p)] ?? [];
/** Planos (códigos) que trazem o adicional. */
export const planosComModulo = (m: CodigoModulo) => CODIGOS_PLANO.filter((p) => MODULOS_DO_PLANO[p]?.includes(m));

/** Adicionais à venda. A Ordem de serviço vem no pacote de Notas (não é vendida separada; cortesias antigas de OS continuam valendo). */
export const MODULOS_DISPONIVEIS: CodigoModulo[] = ["FINANCEIRO", "NOTAS", "COMPRAS", "COMANDAS", "CARDAPIO", "ORCAMENTOS", "USUARIOS"];

export const PLANOS_PADRAO: TabelaPlanos = {
	planos: {
		GRATIS: { nome: "Plano Grátis", precoCent: 0, usuarios: 1, nfceMes: 0, descricao: "" },
		BASICO: { nome: "Básico", precoCent: 900, usuarios: 2, nfceMes: 0, descricao: "" },
		ESSENCIAL: { nome: "Essencial", precoCent: 2900, usuarios: 3, nfceMes: 20, descricao: "" },
		/** Combo: o Plano Loja com Financeiro, Notas (com OS) e Compras incluídos, numa mensalidade só (MODULOS_DO_PLANO). */
		COMPLETO: { nome: "Loja Completa", precoCent: 6900, usuarios: 3, nfceMes: 50, descricao: "" },
		PRATA: { nome: "Prata", precoCent: 7900, usuarios: 6, nfceMes: 100, descricao: "" },
	},
	notaExtraCent: 69,
	pacotesNfce: [5, 10, 25, 50, 100],
	validadeCreditosDias: 90,
	modulos: {
		FINANCEIRO: { precoCent: 1900, testeDias: 7 },
		/** Pacote: NF-e, NFS-e e Ordem de serviço. */
		NOTAS: { precoCent: 2900, testeDias: 7 },
		OS: { precoCent: 2900, testeDias: 7 },
		/** Inclui a busca automática das notas de entrada na SEFAZ (1x por dia), só depois de contratado: no teste, só pelo botão. */
		/** notasMes: notas de fornecedor recebidas da SEFAZ por mês; passou disso, cada uma gasta 1 nota avulsa. */
		COMPRAS: { precoCent: 3900, testeDias: 7, notasMes: 120 },
		/** Mesas e comandas (bar, lanchonete, padaria): fechadas no caixa como venda comum. */
		COMANDAS: { precoCent: 1900, testeDias: 7 },
		/** Orçamento / pré-venda (depósitos, material de construção, autopeças…): finalizado no caixa com O + número. */
		ORCAMENTOS: { precoCent: 900, testeDias: 7 },
		/** Cardápio digital: página pública da loja com fotos, categorias e preços (Fase 1: só consulta). */
		CARDAPIO: { precoCent: 1900, testeDias: 7 },
		/** Preço de cada usuário a mais (quantidade em tenant_modulos.quantidade). Sem teste grátis. */
		USUARIOS: { precoCent: 990, testeDias: 0 },
	},
};

/** Tabela em uso neste isolate. Relida do D1 a cada 30 s (carregarPlanos), então uma mudança vale em até meio minuto. */
let tabela: TabelaPlanos = PLANOS_PADRAO;
let lidaEm = 0;
const VALIDADE_MS = 30_000;

export const tabelaPlanos = () => tabela;

/** Completa com o padrão o que faltar (ex.: configuração gravada antes de um campo novo existir). */
/** Resumo do plano para o cliente, sempre com os números atuais (não fica desatualizado como um texto digitado). */
export const resumoPlano = (nfceMes: number, plano?: string) => {
	const inclui = plano ? modulosDoPlano(plano) : [];
	if (inclui.length) return `${nfceMes} notas fiscais por mês (NFC-e, NF-e ou NFS-e), cupom gerencial ilimitado e os adicionais ${listaNomes(inclui)} incluídos.`;
	return nfceMes > 0 ? `${nfceMes} NFC-e por mês e cupom gerencial ilimitado.` : "Cupom gerencial ilimitado. Não emite NFC-e.";
};
const listaNomes = (ms: CodigoModulo[]) => {
	const n = ms.map((m) => (m === "NOTAS" ? "Notas (NF-e, NFS-e e OS)" : NOME_MODULO[m]));
	return n.length > 1 ? `${n.slice(0, -1).join(", ")} e ${n[n.length - 1]}` : n[0];
};

/** Descrições antigas que repetiam os números (viraram o resumo automático): descartadas. */
const DESCRICAO_ANTIGA = /^\s*(\d+ NFC-e por mês e cupom gerencial ilimitado\.|Cupom gerencial ilimitado\. Não emite NFC-e\.)\s*$/;

export function mesclarTabela(salva: Partial<TabelaPlanos> | null | undefined): TabelaPlanos {
	const planos = { ...PLANOS_PADRAO.planos };
	for (const c of CODIGOS_PLANO) {
		planos[c] = { ...PLANOS_PADRAO.planos[c], ...(salva?.planos?.[c] ?? {}) };
		if (DESCRICAO_ANTIGA.test(planos[c].descricao ?? "")) planos[c] = { ...planos[c], descricao: "" };
	}
	// Grátis: os usuários acompanham o MEI até a administração definir outro número; preço e NFC-e ficam em 0
	planos.GRATIS = { ...planos.GRATIS, usuarios: salva?.planos?.GRATIS?.usuarios ?? planos.BASICO.usuarios, precoCent: 0, nfceMes: 0 };
	// Relatórios gerenciais: o que a administração marcou; sem marcação, pela mensalidade
	for (const c of CODIGOS_PLANO) {
		const marcado = salva?.planos?.[c]?.relatoriosGerenciais;
		planos[c] = { ...planos[c], relatoriosGerenciais: typeof marcado === "boolean" ? marcado : planos[c].precoCent >= RELATORIOS_PRECO_MIN_CENT };
	}
	return {
		planos,
		notaExtraCent: salva?.notaExtraCent ?? PLANOS_PADRAO.notaExtraCent,
		pacotesNfce: salva?.pacotesNfce?.length ? [...salva.pacotesNfce].sort((a, b) => a - b) : PLANOS_PADRAO.pacotesNfce,
		validadeCreditosDias: salva?.validadeCreditosDias ?? PLANOS_PADRAO.validadeCreditosDias,
		// adicionais: padrão do código + o que a administração editou (o campo "modulos" salvo antes desta edição existir é cópia antiga e é ignorado)
		modulos: Object.fromEntries(
			CODIGOS_MODULO.map((m) => {
				const e = salva?.adicionais?.[m] ?? {};
				const v: ConfigModulo = { ...PLANOS_PADRAO.modulos[m] };
				if (Number.isInteger(e.precoCent) && e.precoCent! >= 0) v.precoCent = e.precoCent!;
				if (Number.isInteger(e.testeDias) && e.testeDias! >= 0) v.testeDias = e.testeDias!;
				if (v.notasMes !== undefined && Number.isInteger(e.notasMes) && e.notasMes! >= 0) v.notasMes = e.notasMes!;
				return [m, v];
			}),
		) as Record<CodigoModulo, ConfigModulo>,
		...(salva?.adicionais ? { adicionais: salva.adicionais } : {}),
	};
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

/** A loja neste plano vê os relatórios gerenciais. */
export const temRelatoriosGerenciais = (p: string | null | undefined) => planoDe(p).relatoriosGerenciais === true;

/** NFC-e por mês da loja: a personalizada pela administração (tenants.nfce_mes_custom) ou a do plano. */
export const franquiaNfce = (plano: string | null | undefined, custom?: number | null) => (codigoPlano(plano) === PLANO_GRATIS ? 0 : custom ?? planoDe(plano).nfceMes);

/**
 * Usuários ativos permitidos na loja: o personalizado pela administração (tenants.usuarios_custom) ou o do plano,
 * mais os usuários adicionais contratados (usuariosAdicionais).
 */
export const limiteUsuarios = (plano: string | null | undefined, custom?: number | null, adicionais = 0) => (custom ?? planoDe(plano).usuarios) + adicionais;

/** Loja sem franquia de NFC-e: só bloqueia fora do modo Treino (no Treino as notas são fictícias). */
export const emiteNfce = (plano: string | null | undefined, ambiente: string, custom?: number | null) => ambiente === "SANDBOX" || franquiaNfce(plano, custom) > 0;

/** Mês corrente no horário de Brasília (AAAA-MM) e seu intervalo em UTC. */
export function mesBrasilia(agora = new Date()) {
	const br = new Date(agora.getTime() - 3 * 3600e3);
	const ano = br.getUTCFullYear();
	const mes = br.getUTCMonth();
	const iso = (a: number, m: number) => new Date(Date.UTC(a, m, 1, 3)).toISOString();
	return { mes: `${ano}-${String(mes + 1).padStart(2, "0")}`, de: iso(ano, mes), ate: iso(ano, mes + 1) };
}

/**
 * Conta do mês: mensalidade e, só para notas antigas, o que passou da franquia sem nota avulsa
 * (antes dos pacotes por Pix; hoje a nota é bloqueada quando a franquia e as avulsas acabam).
 */
export function contaDoMes(plano: string | null | undefined, nfce: number, custom?: number | null) {
	const p = planoDe(plano);
	const extras = Math.max(nfce - franquiaNfce(plano, custom), 0);
	const extrasCent = extras * tabela.notaExtraCent;
	return { extras, extrasCent, totalCent: p.precoCent + extrasCent };
}

/**
 * Notas de produção (NFC-e e NF-e) autorizadas no intervalo que saíram da FRANQUIA do plano (cancelada depois também conta:
 * foi emitida). As pagas com nota avulsa (credito_id) não entram.
 */
export const SQL_NFCE_MES = `SELECT COUNT(*) AS n FROM notas_fiscais
  WHERE tenant_id = ?1 AND ambiente = 'PRODUCAO' AND status IN ('AUTORIZADA','CANCELANDO','CANCELADA') AND credito_id IS NULL
    AND autorizado_em >= ?2 AND autorizado_em < ?3`;
