/**
 * Regras do Financeiro que não dependem do banco de dados (testadas em tests/financeiro.test.mts).
 * Datas sempre no formato AAAA-MM-DD, no horário de Brasília; valores em centavos.
 */

/** Soma meses mantendo o dia; quando o mês não tem o dia (ex.: 31), usa o último dia do mês. */
export function somaMeses(data: string, meses: number): string {
	const [a, m, d] = data.split("-").map(Number);
	const total = a * 12 + (m - 1) + meses;
	const ano = Math.floor(total / 12);
	const mes = (total % 12) + 1;
	const ultimo = new Date(Date.UTC(ano, mes, 0)).getUTCDate();
	return `${ano}-${String(mes).padStart(2, "0")}-${String(Math.min(d, ultimo)).padStart(2, "0")}`;
}

/** Diferença em dias entre duas datas (b − a). */
export const diasEntre = (a: string, b: string) => Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 86400e3);

/**
 * Divide um valor em parcelas mensais. Os centavos que sobram da divisão vão para a 1ª parcela,
 * para a soma bater exatamente com o total.
 */
export function parcelar(totalCent: number, parcelas: number, primeiroVencimento: string, intervaloMeses = 1) {
	const n = Math.max(1, Math.floor(parcelas));
	const base = Math.floor(totalCent / n);
	const resto = totalCent - base * n;
	return Array.from({ length: n }, (_, k) => ({
		parcela: k + 1,
		valorCent: base + (k === 0 ? resto : 0),
		vencimento: somaMeses(primeiroVencimento, k * intervaloMeses),
	}));
}

/**
 * Valor atualizado de um título vencido: multa (uma vez) + juros simples ao mês, por dia de atraso
 * (juros do mês ÷ 30 por dia), como nos boletos. Em dia: só o valor.
 */
export function encargos(valorCent: number, vencimento: string, hoje: string, multaPct: number, jurosMesPct: number) {
	const diasAtraso = Math.max(0, diasEntre(vencimento, hoje));
	if (!diasAtraso) return { diasAtraso, multaCent: 0, jurosCent: 0, totalCent: valorCent };
	const multaCent = Math.round((valorCent * multaPct) / 100);
	const jurosCent = Math.round((valorCent * jurosMesPct * diasAtraso) / 3000);
	return { diasAtraso, multaCent, jurosCent, totalCent: valorCent + multaCent + jurosCent };
}

/** Situação para mostrar na tela. */
export function situacaoTitulo(t: { status: string; vencimento: string }, hoje: string): "PAGO" | "CANCELADO" | "VENCIDO" | "VENCE_HOJE" | "A_VENCER" {
	if (t.status === "PAGO") return "PAGO";
	if (t.status === "CANCELADO") return "CANCELADO";
	if (t.vencimento < hoje) return "VENCIDO";
	if (t.vencimento === hoje) return "VENCE_HOJE";
	return "A_VENCER";
}

/**
 * Etapa da régua de lembretes que cai hoje para um título (−3 = três dias antes do vencimento,
 * 0 = no dia, 1 = um dia depois). null = nenhum lembrete hoje.
 */
export function etapaDeHoje(vencimento: string, hoje: string, etapas: number[]): number | null {
	const d = diasEntre(vencimento, hoje);
	return etapas.includes(d) ? d : null;
}

/** Lê a régua gravada (JSON) aceitando só dias inteiros entre −30 e 60, sem repetição, em ordem. */
export function lerEtapas(json: string | null | undefined): number[] {
	try {
		const a = JSON.parse(json ?? "[]");
		if (!Array.isArray(a)) return [];
		return [...new Set(a.filter((n) => Number.isInteger(n) && n >= -30 && n <= 60))].sort((x, y) => x - y);
	} catch {
		return [];
	}
}

const brl = (cent: number) => (cent / 100).toLocaleString("pt-BR", { style: "currency", currency: "BRL" });
const dataBr = (d: string) => d.split("-").reverse().join("/");

/** Texto do lembrete de cobrança (e-mail). Sem dados da plataforma: fala em nome da loja. */
export function textoLembrete(p: {
	loja: string;
	cliente: string;
	descricao: string;
	valorCent: number;
	vencimento: string;
	etapa: number;
	link?: string | null;
	pix?: string | null;
	linha?: string | null;
}) {
	const quando =
		p.etapa < 0 ? `vence em ${-p.etapa} dia${p.etapa === -1 ? "" : "s"}, no dia ${dataBr(p.vencimento)}` : p.etapa === 0 ? "vence hoje" : `venceu em ${dataBr(p.vencimento)}`;
	const assunto = p.etapa > 0 ? `${p.loja}: pagamento em atraso` : `${p.loja}: lembrete de pagamento`;
	const linhas = [
		`Olá, ${p.cliente}!`,
		"",
		`Sua conta "${p.descricao}" de ${brl(p.valorCent)} ${quando}.`,
		p.link ? `Pague por Pix ou boleto neste link: ${p.link}` : "",
		p.pix ? `Pix copia e cola: ${p.pix}` : "",
		p.linha ? `Linha digitável do boleto: ${p.linha}` : "",
		"",
		p.etapa > 0 ? "Se já pagou, desconsidere esta mensagem." : "Se já pagou, pode ignorar esta mensagem.",
		"",
		p.loja,
	].filter((l, i, a) => l !== "" || a[i - 1] !== "");
	return { assunto, texto: linhas.join("\n") };
}

/**
 * Link "clique para conversar" do WhatsApp com a mensagem pronta (sem API da Meta: abre o WhatsApp
 * do próprio lojista e ele só toca em enviar). Telefone brasileiro com DDD; devolve null se inválido.
 */
export function linkWhatsapp(telefone: string | null | undefined, texto: string): string | null {
	let n = (telefone ?? "").replace(/\D/g, "").replace(/^0+/, "");
	if (n.length === 10 || n.length === 11) n = `55${n}`;
	if (!/^55\d{10,11}$/.test(n)) return null;
	return `https://wa.me/${n}?text=${encodeURIComponent(texto)}`;
}

/** Plano de contas e contas iniciais de uma loja que liga o Financeiro. */
export const CATEGORIAS_PADRAO: { nome: string; tipo: "RECEITA" | "DESPESA" }[] = [
	{ nome: "Vendas", tipo: "RECEITA" },
	{ nome: "Serviços", tipo: "RECEITA" },
	{ nome: "Recebimento de fiado", tipo: "RECEITA" },
	{ nome: "Outras receitas", tipo: "RECEITA" },
	{ nome: "Mercadorias (fornecedores)", tipo: "DESPESA" },
	{ nome: "Aluguel e condomínio", tipo: "DESPESA" },
	{ nome: "Salários e encargos", tipo: "DESPESA" },
	{ nome: "Impostos", tipo: "DESPESA" },
	{ nome: "Energia, água e internet", tipo: "DESPESA" },
	{ nome: "Taxas de banco e cartão", tipo: "DESPESA" },
	{ nome: "Devoluções a clientes", tipo: "DESPESA" },
	{ nome: "Outras despesas", tipo: "DESPESA" },
];
export const CONTAS_PADRAO: { nome: string; tipo: "CAIXA" | "BANCO" | "CARTEIRA" }[] = [
	{ nome: "Caixa da loja", tipo: "CAIXA" },
	{ nome: "Conta bancária", tipo: "BANCO" },
];

/** Cria contas, categorias e configuração na 1ª vez que a loja liga o Financeiro (não repete). */
export async function prepararFinanceiro(db: D1Database, tenantId: string) {
	const ja = await db.prepare("SELECT 1 FROM fin_config WHERE tenant_id = ?1").bind(tenantId).first();
	if (ja) return;
	await db.batch([
		db.prepare("INSERT OR IGNORE INTO fin_config (tenant_id) VALUES (?1)").bind(tenantId),
		...CONTAS_PADRAO.map((c) => db.prepare("INSERT INTO fin_contas (tenant_id, id, nome, tipo) VALUES (?1, ?2, ?3, ?4)").bind(tenantId, crypto.randomUUID(), c.nome, c.tipo)),
		...CATEGORIAS_PADRAO.map((c) =>
			db.prepare("INSERT INTO fin_categorias (tenant_id, id, nome, tipo) VALUES (?1, ?2, ?3, ?4)").bind(tenantId, crypto.randomUUID(), c.nome, c.tipo),
		),
	]);
}
