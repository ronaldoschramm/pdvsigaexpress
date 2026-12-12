import { useEffect, useState } from "react";
import { api, brl, type SituacaoCobranca } from "../lib/api";
import NotasAvulsas from "../components/NotasAvulsas";

export interface Plano { codigo: string; nome: string; precoCent: number; usuarios: number; nfceMes: number; descricao: string; inclui?: string[]; relatoriosGerenciais?: boolean }

const NOME_INCLUSO: Record<string, string> = { FINANCEIRO: "Financeiro", NOTAS: "Notas (NF-e, NFS-e e OS)", COMPRAS: "Compras" };
/** Os relatórios gerenciais (Relatórios › Gerenciais), liberados por plano em Administração › Planos. */
const RELATORIOS_GERENCIAIS: [string, string][] = [
	["Estoque valorizado", "quanto vale o estoque a custo e a preço de venda"],
	["Kardex do produto", "cada entrada e saída, com o saldo depois de cada uma"],
	["Produtos para repor", "lista de compras pela média de vendas"],
	["Produtos parados", "o que não vende há 30, 60, 90 dias ou mais"],
	["Curva ABC", "os produtos que fazem 80% do faturamento"],
	["Devedores do fiado", "quem deve, quanto e desde quando"],
	["Idade da dívida", "fiado separado em até 30, 60, 90 e mais de 90 dias"],
	["Melhores clientes", "quem mais compra, com ticket médio"],
	["Clientes sumidos", "quem parou de comprar, com convite pelo WhatsApp"],
	["Lucro bruto", "lucro e margem por produto e por categoria"],
];

/** "a partir do Plano MEI Básico" quando todos os planos acima do mais barato com relatórios também têm; senão, a lista. */
function planosComRelatorios(planos: Plano[]): string {
	const com = planos.filter((p) => p.relatoriosGerenciais);
	const min = Math.min(...com.map((p) => p.precoCent));
	const contiguo = planos.every((p) => (p.precoCent >= min) === !!p.relatoriosGerenciais);
	if (contiguo) return `a partir do ${com.find((p) => p.precoCent === min)!.nome}`;
	const nomes = com.map((p) => p.nome);
	return `no${nomes.length > 1 ? "s planos" : ""} ${nomes.length > 1 ? nomes.slice(0, -1).join(", ") + " e " + nomes[nomes.length - 1] : nomes[0]}`;
}

/** Funções que vêm em todos os planos (o que muda entre eles é usuários e notas fiscais por mês). */
const EM_TODOS = [
	"Caixa (PDV) rápido pelo teclado: dinheiro, Pix, débito, crédito e fiado",
	"Cupom gerencial (não fiscal) ilimitado",
	"Continua vendendo sem internet; as vendas sobem sozinhas quando ela volta",
	"Vários caixas e app instalável no computador",
	"Cupom pelo WhatsApp e reimpressão das últimas vendas",
	"Produtos com grade (tamanho e cor), importação por planilha e estoque",
	"Entrada de nota de compra pelo XML, ilimitada",
	"Clientes e fiado, com extrato e cobrança pelo WhatsApp",
	"Troca e devolução, com vale para o cliente",
	"Operadores com usuário próprio, permissões e limite de desconto",
	"Fechamento de caixa, relatórios e painel do dono no celular",
	"Pacote do contador com os XMLs do mês",
	"Modo Treino: NFC-e de demonstração, sem valor fiscal",
];

const listaInclusos = (ms: string[]) => {
	const n = ms.map((m) => NOME_INCLUSO[m] ?? m);
	return n.length > 1 ? `${n.slice(0, -1).join(", ")} e ${n[n.length - 1]}` : n[0];
};
interface Resposta {
	plano: string; planos: Plano[]; notaExtraCent: number; nfceMes: number; nfcePersonalizada: boolean; usuariosMax: number; usuariosPersonalizado: boolean; usuariosAdicionais?: number;
	uso: { mes: string; nfce: number; usuarios: number };
	conta: { extras: number; extrasCent: number; totalCent: number };
	cobranca: SituacaoCobranca & { diaVencimento: number | null; carenciaDias: number; testeDias: number; configurada: boolean; pagamentos: Pagamento[] };
}
interface Pagamento { id: string; descricao: string | null; valor_cent: number; vencimento: string; status: string; link: string | null; pago_em: string | null }

const dataBr = (d: string | null) => (d ? new Date(`${d.slice(0, 10)}T12:00:00Z`).toLocaleDateString("pt-BR", { timeZone: "UTC" }) : "");
const PAGO = ["RECEIVED", "CONFIRMED", "RECEIVED_IN_CASH", "DUNNING_RECEIVED"];
const STATUS: Record<string, [string, string]> = {
	PENDING: ["Aguardando pagamento", "text-slate-700"],
	OVERDUE: ["Vencida", "text-red-700 font-semibold"],
	RECEIVED: ["Paga", "text-emerald-700 font-semibold"],
	CONFIRMED: ["Paga", "text-emerald-700 font-semibold"],
	RECEIVED_IN_CASH: ["Paga", "text-emerald-700 font-semibold"],
	DUNNING_RECEIVED: ["Paga", "text-emerald-700 font-semibold"],
	REFUNDED: ["Estornada", "text-slate-500"],
};

/** Faixa com a situação da cobrança (teste, em dia, atrasada, bloqueada). */
export function AvisoCobranca({ c }: { c: SituacaoCobranca }) {
	const [cor, texto] =
		c.estado === "TESTE"
			? ["bg-sky-50 text-sky-900 ring-sky-200", `Teste grátis: ${c.diasTeste === 1 ? "hoje é o último dia" : `faltam ${c.diasTeste} dias`} (até ${dataBr(c.testeAte)}). Escolha um plano abaixo para continuar usando depois do teste.`]
			: c.estado === "TESTE_ACABOU"
				? ["bg-red-50 text-red-900 ring-red-200", "O teste grátis acabou. Escolha um plano abaixo para voltar a usar o PDV."]
				: c.estado === "ATRASADA"
					? ["bg-amber-50 text-amber-900 ring-amber-300", `Mensalidade vencida em ${dataBr(c.atrasoDesde)}. Pague até ${dataBr(c.bloqueiaEm ? addDia(c.bloqueiaEm, -1) : null)} para o PDV não ser bloqueado.`]
					: c.estado === "BLOQUEADA"
						? ["bg-red-50 text-red-900 ring-red-200", `PDV bloqueado: mensalidade vencida em ${dataBr(c.atrasoDesde)}. Assim que o pagamento for confirmado, tudo volta a funcionar.`]
						: c.estado === "EM_DIA"
							? ["bg-emerald-50 text-emerald-900 ring-emerald-200", c.diasTeste ? `Assinatura feita. Você ainda está no teste grátis (até ${dataBr(c.testeAte)}); a 1ª mensalidade vence depois dele.` : "Assinatura em dia."]
							: c.estado === "GRATIS"
								? ["bg-emerald-50 text-emerald-900 ring-emerald-200", "Plano Grátis: sem mensalidade, com cupom gerencial ilimitado. Precisa emitir NFC-e? Escolha um plano pago abaixo."]
								: ["bg-slate-50 text-slate-700 ring-slate-200", "Plano definido pela administração da plataforma."];
	return <p className={`rounded-xl px-3 py-2.5 text-sm ring-1 ${cor}`}>{texto}</p>;
}
/** Mesma regra do servidor (src/worker/lib/cobranca.ts): primeira data com o dia `dia` a partir de `de`. */
const proximoDia = (dia: number, de: string) => {
	const [a, m, d] = de.split("-").map(Number);
	return new Date(Date.UTC(a, m - 1 + (d > dia ? 1 : 0), dia, 12)).toISOString().slice(0, 10);
};
const addDia = (d: string, n: number) => {
	const x = new Date(`${d}T12:00:00Z`);
	x.setUTCDate(x.getUTCDate() + n);
	return x.toISOString().slice(0, 10);
};

export const nomeMes = (mes: string) => new Date(`${mes}-15T12:00:00Z`).toLocaleDateString("pt-BR", { month: "long", year: "numeric" });

function Barra({ usado, limite, rotulo }: { usado: number; limite: number; rotulo: string }) {
	const pct = limite ? Math.min((usado / limite) * 100, 100) : 0;
	const cor = usado > limite ? "bg-amber-500" : pct >= 80 ? "bg-amber-400" : "bg-emerald-500";
	return (
		<div>
			<div className="flex justify-between text-sm">
				<span className="text-slate-600">{rotulo}</span>
				<span className="font-semibold tabular-nums">{usado} de {limite}</span>
			</div>
			<div className="mt-1 h-2 overflow-hidden rounded-full bg-slate-100">
				<div className={`h-full rounded-full ${cor}`} style={{ width: `${pct}%` }} />
			</div>
		</div>
	);
}

/** engrenagem › Plano e adicionais: plano atual, uso do mês e comparação dos planos. */
export default function PlanoLoja({ onMudou }: { onMudou?: () => void }) {
	const [d, setD] = useState<Resposta | null>(null);
	const [erro, setErro] = useState("");
	const [escolhido, setEscolhido] = useState<Plano | null>(null);
	const [ocupado, setOcupado] = useState(false);
	const [aviso, setAviso] = useState("");
	const carregar = () => api<Resposta>("/tenant/plano").then(setD).catch((e) => setErro((e as Error).message));
	useEffect(() => {
		carregar();
	}, []);
	if (erro && !d) return <p className="rounded-xl bg-red-50 p-4 text-sm text-red-800">{erro}</p>;
	if (!d) return null;
	const atual = d.planos.find((p) => p.codigo === d.plano)!;
	const cob = d.cobranca;
	const assinante = cob.estado === "EM_DIA" || cob.estado === "ATRASADA" || cob.estado === "BLOQUEADA";
	const gratis = cob.estado === "GRATIS";
	const podeEscolher = (p: Plano) => cob.estado !== "ISENTA" && (cob.configurada || p.precoCent === 0) && !((assinante || gratis) && p.codigo === d.plano);
	const baseVenc = cob.testeAte && cob.diasTeste ? addDia(cob.testeAte, 1) : new Date(Date.now() - 3 * 3600e3).toISOString().slice(0, 10);
	const primeiroVenc = cob.diaVencimento ? proximoDia(cob.diaVencimento, baseVenc) : baseVenc;

	async function acao(fn: () => Promise<unknown>, ok: string) {
		setErro("");
		setAviso("");
		setOcupado(true);
		try {
			await fn();
			setEscolhido(null);
			setAviso(ok);
			await carregar();
			onMudou?.();
		} catch (e) {
			setErro((e as Error).message);
		} finally {
			setOcupado(false);
		}
	}
	const aberta = cob.pagamentos.find((p) => p.link && (p.status === "OVERDUE" || p.status === "PENDING"));

	return (
		<section className="space-y-4 rounded-xl bg-white p-5 shadow">
			<div className="flex flex-wrap items-baseline justify-between gap-2">
				<h2 className="text-lg font-semibold">Plano</h2>
				<span className="text-sm text-slate-500">{nomeMes(d.uso.mes)}</span>
			</div>

			<AvisoCobranca c={cob} />
			{aberta && (
				<div className="flex flex-wrap items-center justify-between gap-2 rounded-xl bg-slate-50 p-3 ring-1 ring-slate-200">
					<div className="text-sm">
						<div className="font-semibold">
							{brl(aberta.valor_cent)} · vence em {dataBr(aberta.vencimento)}
						</div>
						<div className="text-slate-500">Pix, boleto ou cartão, na página segura do Asaas.</div>
					</div>
					<div className="flex gap-2">
						<a href={aberta.link!} target="_blank" rel="noopener noreferrer" className="rounded-xl bg-emerald-600 px-4 py-2 font-semibold text-white hover:bg-emerald-500">
							Pagar agora
						</a>
						<button disabled={ocupado} onClick={() => acao(() => api("/tenant/plano/sincronizar", { method: "POST" }), "Situação atualizada com o Asaas.")} className="rounded-xl bg-white px-3 py-2 font-medium ring-1 ring-slate-300 hover:bg-slate-100 disabled:opacity-50">
							Já paguei
						</button>
					</div>
				</div>
			)}
			{aviso && <p className="rounded-lg bg-emerald-50 px-3 py-2 text-sm text-emerald-800">{aviso}</p>}
			{erro && <p className="rounded-lg bg-red-50 px-3 py-2 text-sm text-red-800">{erro}</p>}

			<div className="rounded-xl bg-slate-900 p-4 text-white">
				<div className="flex items-baseline justify-between gap-3">
					<div>
						<div className="text-xs font-medium uppercase tracking-[0.2em] text-emerald-300/80">Seu plano</div>
						<div className="text-2xl font-bold">{atual.nome}</div>
					</div>
					<div className="text-right">
						<div className="text-2xl font-bold tabular-nums">{brl(atual.precoCent)}</div>
						<div className="text-xs text-slate-400">por mês</div>
					</div>
				</div>
				<p className="mt-1 text-sm text-slate-300">
					{d.nfceMes > 0 ? `${d.nfceMes} ${atual.inclui?.length ? "notas fiscais (NFC-e, NF-e ou NFS-e)" : "NFC-e"} por mês e cupom gerencial ilimitado.` : "Cupom gerencial ilimitado. Não emite NFC-e."}
					{atual.inclui?.length ? ` Inclui ${listaInclusos(atual.inclui)}.` : ""}
					{atual.descricao ? ` ${atual.descricao}` : ""}
				</p>
			</div>

			<div className="space-y-3">
				<Barra rotulo={`Usuários ativos${d.usuariosPersonalizado ? " (limite especial da sua loja)" : ""}${d.usuariosAdicionais ? ` (com ${d.usuariosAdicionais} usuário${d.usuariosAdicionais > 1 ? "s" : ""} adicional${d.usuariosAdicionais > 1 ? "is" : ""})` : ""}`} usado={d.uso.usuarios} limite={d.usuariosMax} />
				{d.nfceMes > 0 ? (
					<Barra rotulo={`NFC-e do plano usadas neste mês${d.nfcePersonalizada ? " (franquia especial da sua loja)" : ""}`} usado={d.uso.nfce} limite={d.nfceMes} />
				) : (
					<p className="rounded-lg bg-slate-50 px-3 py-2 text-sm text-slate-600">
						Este plano não emite NFC-e (no modo Treino as notas fictícias continuam liberadas).
					</p>
				)}
				<p className="text-xs text-slate-500">Só contam as NFC-e de produção. Notas do Treino e de homologação não entram na franquia.</p>
			</div>
			{d.nfceMes > 0 && <NotasAvulsas />}

			<div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
				{d.planos.map((p) => (
					<div key={p.codigo} className={`rounded-xl p-3 ring-1 ${p.codigo === d.plano ? "bg-emerald-50 ring-2 ring-emerald-500" : "ring-slate-200"}`}>
						<div className="flex items-baseline justify-between">
							<span className="font-semibold">{p.nome}</span>
							{p.codigo === d.plano && <span className="text-xs font-semibold text-emerald-700">atual</span>}
						</div>
						<div className="mt-1 text-xl font-bold tabular-nums">
							{brl(p.precoCent)}
							<span className="text-xs font-normal text-slate-500">/mês</span>
						</div>
						<ul className="mt-2 space-y-0.5 text-sm text-slate-600">
							<li>✓ {p.usuarios} {p.usuarios === 1 ? "usuário" : "usuários"}</li>
							<li>✓ {p.nfceMes ? `${p.nfceMes} ${p.inclui?.length ? "notas fiscais (NFC-e, NF-e ou NFS-e)" : "NFC-e"} por mês` : "Sem NFC-e (só cupom gerencial e Treino)"}</li>
							{p.nfceMes > 0 && <li>✓ Notas avulsas por Pix quando a franquia acabar</li>}
							<li>✓ Caixa, estoque, clientes e relatórios (veja abaixo)</li>
							{p.relatoriosGerenciais ? (
								<li className="font-medium text-emerald-700">✓ {RELATORIOS_GERENCIAIS.length} relatórios gerenciais</li>
							) : (
								<li className="text-slate-400">✗ Sem relatórios gerenciais</li>
							)}
							{p.inclui?.length ? <li className="font-medium text-emerald-700">+ {listaInclusos(p.inclui)} incluídos</li> : null}
							{p.descricao ? <li className="text-xs text-slate-500">{p.descricao}</li> : null}
						</ul>
						{podeEscolher(p) && (
							<button onClick={() => setEscolhido(p)} className="mt-3 w-full rounded-lg bg-slate-900 py-2 text-sm font-semibold text-white hover:bg-slate-800">
								{assinante || p.precoCent === 0 ? "Mudar para este" : "Assinar"}
							</button>
						)}
					</div>
				))}
			</div>
			{d.planos.some((p) => p.relatoriosGerenciais) && (
				<details open className="rounded-xl bg-emerald-50/60 p-3 text-sm ring-1 ring-emerald-200">
					<summary className="cursor-pointer font-semibold">
						{RELATORIOS_GERENCIAIS.length} relatórios gerenciais, sem custo extra, {planosComRelatorios(d.planos)}
					</summary>
					<ul className="mt-2 grid gap-1 text-slate-600 sm:grid-cols-2">
						{RELATORIOS_GERENCIAIS.map(([n, t]) => (
							<li key={n}>
								✓ <b className="font-medium text-slate-800">{n}</b>: {t}
							</li>
						))}
					</ul>
					<p className="mt-2 text-xs text-slate-500">Em Relatórios › Gerenciais, com impressão em PDF e planilha para o Excel. Só o gerente vê.</p>
				</details>
			)}
			<details open className="rounded-xl bg-slate-50 p-3 text-sm ring-1 ring-slate-200">
				<summary className="cursor-pointer font-semibold">O que vem em todos os planos</summary>
				<ul className="mt-2 grid gap-1 text-slate-600 sm:grid-cols-2">
					{EM_TODOS.map((x) => (
						<li key={x}>✓ {x}</li>
					))}
				</ul>
				<p className="mt-2 text-xs text-slate-500">
					Entre os planos muda só a quantidade de usuários e de notas fiscais por mês. O Plano Grátis não emite NFC-e. O Loja Completa já traz Financeiro, Notas e Compras;
					nos outros planos eles são adicionais, contratados abaixo.
				</p>
			</details>
			{escolhido && (
				<div className="space-y-2 rounded-xl bg-emerald-50 p-4 ring-1 ring-emerald-300">
					<p className="text-sm text-emerald-950">
						{escolhido.precoCent === 0 ? (
							<>
								Mudar para o <strong>{escolhido.nome}</strong>: sem mensalidade e com cupom gerencial ilimitado, mas <strong>sem emissão de NFC-e</strong>.
								{assinante ? " A assinatura atual é cancelada e as próximas mensalidades deixam de ser cobradas." : ""}
								{cob.estado === "TESTE" ? " O teste grátis termina agora." : ""} Quando precisar de nota fiscal, é só escolher um plano pago.
							</>
						) : assinante ? (
							<>
								Mudar para o plano <strong>{escolhido.nome}</strong> por <strong>{brl(escolhido.precoCent)}/mês</strong>. A mensalidade em aberto passa para o novo valor.
							</>
						) : (
							<>
								Assinar o plano <strong>{escolhido.nome}</strong> por <strong>{brl(escolhido.precoCent)}/mês</strong>. A 1ª mensalidade vence em <strong>{dataBr(primeiroVenc)}</strong> e depois todo dia {Number(primeiroVenc.slice(8))}
								{cob.diasTeste ? " (o teste grátis continua até lá)" : ""} e você paga por Pix, boleto ou cartão. Cancela quando quiser.
							</>
						)}
					</p>
					{escolhido.inclui?.length ? (
						<p className="text-sm text-emerald-950">
							Vêm incluídos <strong>{listaInclusos(escolhido.inclui)}</strong>, sem mensalidade à parte. Se você já paga algum deles separado, essa assinatura é cancelada.
						</p>
					) : null}
					{atual.inclui?.length && atual.inclui.some((m) => !escolhido.inclui?.includes(m)) ? (
						<p className="rounded-lg bg-amber-50 p-2 text-sm text-amber-900">
							⚠ Ao sair do {atual.nome}, <strong>{listaInclusos(atual.inclui.filter((m) => !escolhido.inclui?.includes(m)))}</strong> deixam de funcionar. Os dados ficam guardados e voltam se você contratar o adicional de novo.
						</p>
					) : null}
					<div className="flex gap-2">
						<button
							disabled={ocupado}
							onClick={() => acao(() => api("/tenant/plano/assinar", { method: "POST", body: { plano: escolhido.codigo } }), escolhido.precoCent === 0 ? `Pronto: a loja está no ${escolhido.nome}.` : `Plano ${escolhido.nome} ${assinante ? "alterado" : "assinado"}.`)}
							className="rounded-xl bg-emerald-600 px-4 py-2 font-semibold text-white hover:bg-emerald-500 disabled:opacity-50"
						>
							{ocupado ? "Aguarde…" : assinante || escolhido.precoCent === 0 ? "Confirmar mudança" : "Confirmar assinatura"}
						</button>
						<button onClick={() => setEscolhido(null)} className="rounded-xl px-4 py-2 font-medium text-slate-600 hover:bg-white">
							Voltar
						</button>
					</div>
				</div>
			)}
			<p className="text-sm text-slate-600">
				Acabou a franquia do mês: notas avulsas por {brl(d.notaExtraCent)} cada, compradas por Pix (liberação na hora).
				{cob.estado !== "ISENTA" && cob.estado !== "GRATIS" && !cob.configurada && " A assinatura online ainda não está disponível: fale com o suporte do PDV SigaExpress."}
			</p>

			{cob.pagamentos.length > 0 && (
				<div>
					<h3 className="mb-1 text-sm font-semibold text-slate-700">Mensalidades e cobranças</h3>
					<ul className="divide-y divide-slate-100 rounded-xl text-sm ring-1 ring-slate-200">
						{cob.pagamentos.map((p) => {
							const [rot, cl] = STATUS[p.status] ?? [p.status, "text-slate-500"];
							const vencida = p.status === "PENDING" && p.vencimento < new Date(Date.now() - 3 * 3600e3).toISOString().slice(0, 10);
							return (
								<li key={p.id} className="flex flex-wrap items-center justify-between gap-2 px-3 py-2">
									<span className="min-w-0">
										<span className="block truncate font-medium">{p.descricao ?? "Mensalidade"}</span>
										<span className="text-xs text-slate-500">
											vence {dataBr(p.vencimento)}
											{p.pago_em ? ` · paga em ${dataBr(p.pago_em)}` : ""}
										</span>
									</span>
									<span className="flex items-center gap-3">
										<span className={vencida ? STATUS.OVERDUE[1] : cl}>{vencida ? STATUS.OVERDUE[0] : rot}</span>
										<span className="font-semibold tabular-nums">{brl(p.valor_cent)}</span>
										{p.link && !PAGO.includes(p.status) && p.status !== "REFUNDED" && (
											<a href={p.link} target="_blank" rel="noopener noreferrer" className="font-semibold text-emerald-700 underline">
												Pagar
											</a>
										)}
									</span>
								</li>
							);
						})}
					</ul>
				</div>
			)}
		</section>
	);
}
