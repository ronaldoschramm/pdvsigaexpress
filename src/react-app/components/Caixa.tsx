import { useEffect, useRef, useState } from "react";
import { api, brl, parseCent, type Me } from "../lib/api";
import { sincronizar } from "../lib/fila";

export const FORMAS = ["DINHEIRO", "PIX", "DEBITO", "CREDITO"] as const;
export type Forma = (typeof FORMAS)[number];
type Totais = Record<Forma, number>;
const ROTULO: Record<Forma, string> = { DINHEIRO: "Dinheiro", PIX: "Pix", DEBITO: "Débito", CREDITO: "Crédito" };

export interface CaixaAberto {
	id: string;
	abertoEm: string;
	fundoCent: number;
	qtdVendas: number;
	movimentos: { id: string; tipo: "SANGRIA" | "SUPRIMENTO"; valor_cent: number; motivo: string | null; em: string }[];
	// só para o gerente (fechamento cego para o operador)
	totalVendas?: number;
	vendasPorForma?: Totais;
	recebimentosFiado?: Totais;
	/** Vendido no fiado (não entra na gaveta). */
	fiado?: number;
	/** Pago com vale-troca (não entra na gaveta). */
	vale?: number;
	/** Trocas/devoluções registradas neste caixa, por destino (DINHEIRO sai da gaveta). */
	devolucoes?: Record<string, number>;
	esperado?: Totais;
}
/** Resumo das trocas do caixa em texto curto. */
const textoTrocas = (d?: Record<string, number>, vale?: number) =>
	[
		d?.DINHEIRO ? `devolvido em dinheiro ${brl(d.DINHEIRO)}` : "",
		d?.VALE ? `vales-troca dados ${brl(d.VALE)}` : "",
		d?.ESTORNO ? `estornos ${brl(d.ESTORNO)}` : "",
		d?.FIADO ? `abatido do fiado ${brl(d.FIADO)}` : "",
		vale ? `pago com vale ${brl(vale)}` : "",
	].filter(Boolean);

export interface Relatorio {
	id: string; operador: string; abertoEm: string; fechadoEm: string; fundoCent: number;
	vendas: { qtd: number; total: number; canceladas: number; fiscais: number; gerenciais: number };
	vendasPorForma: Totais; recebimentosFiado?: Totais; fiado?: number; vale?: number; devolucoes?: Record<string, number>; sangrias: number; suprimentos: number;
	esperado: Totais; contado: Totais; diferenca: Totais;
	pendencias: { id: string; status: string; total_cent: number; pediu_nota: number }[];
	observacao: string | null;
}

const campo = "w-full rounded-xl border-0 bg-slate-50 px-4 py-3 ring-1 ring-slate-200 focus:bg-white focus:outline-none focus:ring-2 focus:ring-emerald-500";
const hora = (iso: string) => new Date(iso).toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit" });
const dataHora = (iso: string) => new Date(iso).toLocaleString("pt-BR", { day: "2-digit", month: "2-digit", year: "numeric", hour: "2-digit", minute: "2-digit" });
const sinal = (v: number) => (v > 0 ? `+${brl(v)}` : v < 0 ? `−${brl(-v)}` : brl(0));

/** Tela que substitui o caixa enquanto ele não foi aberto. */
export function AbrirCaixa({ me, onAberto }: { me: Me; onAberto: () => void }) {
	const [fundo, setFundo] = useState("");
	const [erro, setErro] = useState("");
	const [ocupado, setOcupado] = useState(false);
	const valor = fundo.trim() ? parseCent(fundo) : 0;
	const ok = Number.isFinite(valor) && valor >= 0;

	async function abrir() {
		if (!ok) return setErro("Valor inválido");
		setOcupado(true);
		setErro("");
		try {
			await api("/caixa/abrir", { body: { fundoCent: valor } });
			onAberto();
		} catch (e) {
			setErro((e as Error).message);
		} finally {
			setOcupado(false);
		}
	}

	return (
		<div className="grid h-full place-items-center bg-slate-100 p-4">
			<div className="w-full max-w-md rounded-3xl bg-white p-5 shadow-xl ring-1 ring-slate-200 sm:p-8">
				<div className="mb-6 flex items-center gap-3">
					<div className="grid size-12 place-items-center rounded-2xl bg-emerald-50 text-emerald-600">
						<svg viewBox="0 0 24 24" className="size-7" fill="none" stroke="currentColor" strokeWidth={1.8} strokeLinecap="round" strokeLinejoin="round">
							<path d="M3 10h18v9a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1v-9ZM5 10V6a1 1 0 0 1 1-1h12a1 1 0 0 1 1 1v4M9 15h6" />
						</svg>
					</div>
					<div>
						<h2 className="text-2xl font-semibold">Abrir caixa</h2>
						<p className="text-sm text-slate-500">
							{me.user.nome} · {new Date().toLocaleDateString("pt-BR", { weekday: "long", day: "2-digit", month: "long" })}
						</p>
					</div>
				</div>
				<label className="mb-1 block text-sm font-medium text-slate-600">Fundo de troco (dinheiro na gaveta agora)</label>
				<input
					autoFocus
					value={fundo}
					onChange={(e) => setFundo(e.target.value)}
					onKeyDown={(e) => e.key === "Enter" && !ocupado && abrir()}
					placeholder="0,00"
					inputMode="decimal"
					className={`${campo} text-right text-3xl font-semibold tabular-nums`}
				/>
				<div className="mt-2 flex flex-wrap gap-2">
					{[5000, 10000, 20000].map((v) => (
						<button key={v} onClick={() => setFundo((v / 100).toFixed(2).replace(".", ","))} className="rounded-full bg-slate-100 px-3 py-1 text-sm hover:bg-slate-200">
							{brl(v)}
						</button>
					))}
				</div>
				{erro && <p className="mt-3 rounded-xl bg-red-50 px-3 py-2 text-sm text-red-800">{erro}</p>}
				<button
					disabled={!ok || ocupado}
					onClick={abrir}
					className="mt-6 w-full rounded-2xl bg-emerald-600 py-4 text-lg font-bold text-white shadow-lg shadow-emerald-600/25 hover:bg-emerald-500 disabled:opacity-40"
				>
					{ocupado ? "Abrindo…" : "Abrir caixa e começar a vender"}
				</button>
			</div>
		</div>
	);
}

/** Janela F5: resumo do caixa, sangria, suprimento e fechamento cego. */
export function JanelaCaixa({
	me, caixa, onFechar, onAtualizar, onFechado,
}: {
	me: Me;
	caixa: CaixaAberto;
	onFechar: () => void;
	onAtualizar: () => void;
	onFechado: (r: Relatorio) => void;
}) {
	const [painel, setPainel] = useState<null | "SANGRIA" | "SUPRIMENTO" | "FECHAR">(null);
	const [relatorio, setRelatorio] = useState<Relatorio | null>(null);
	const raiz = useRef<HTMLDivElement>(null);
	const gerente = me.user.papel === "GERENTE";
	useEffect(() => raiz.current?.focus(), []);

	useEffect(() => {
		function onKey(e: KeyboardEvent) {
			const alvo = e.target as HTMLElement;
			if (e.key === "Escape") {
				e.preventDefault();
				if (painel && !relatorio) setPainel(null);
				else onFechar();
				return;
			}
			if (painel || relatorio || (alvo.closest("input, textarea") && raiz.current?.contains(alvo))) return;
			const k = e.key.toUpperCase();
			if (k === "S") setPainel("SANGRIA");
			else if (k === "U") setPainel("SUPRIMENTO");
			else if (k === "F") setPainel("FECHAR");
			else return;
			e.preventDefault();
		}
		window.addEventListener("keydown", onKey);
		return () => window.removeEventListener("keydown", onKey);
	});

	const sangrias = caixa.movimentos.filter((m) => m.tipo === "SANGRIA").reduce((a, m) => a + m.valor_cent, 0);
	const suprimentos = caixa.movimentos.filter((m) => m.tipo === "SUPRIMENTO").reduce((a, m) => a + m.valor_cent, 0);

	return (
		<div className="fixed inset-0 z-20 grid place-items-center bg-slate-900/50 p-2 sm:p-4 backdrop-blur-sm">
			<div ref={raiz} tabIndex={-1} className="flex max-h-[calc(100dvh-1rem)] w-full max-w-2xl flex-col overflow-auto rounded-3xl sm:max-h-[92vh] bg-white shadow-2xl outline-none">
				<div className="flex items-center gap-3 border-b border-slate-100 px-4 py-3 sm:px-6 sm:py-4">
					<div>
						<h2 className="text-xl font-semibold">{relatorio ? "Caixa fechado" : "Caixa"}</h2>
						<p className="text-xs text-slate-500">
							{me.user.nome} · aberto às {hora(caixa.abertoEm)}
						</p>
					</div>
					<button onClick={onFechar} className="ml-auto rounded-lg px-2 py-1 text-slate-400 hover:bg-slate-100" title="Fechar (Esc)">✕</button>
				</div>

				{relatorio ? (
					<VerRelatorio r={relatorio} onImprimir={() => onFechado(relatorio)} onConcluir={onFechar} />
				) : (
					<div className="space-y-4 p-6">
						<div className="grid grid-cols-2 gap-3 md:grid-cols-4">
							<Cartao rotulo="Fundo de troco" valor={brl(caixa.fundoCent)} />
							<Cartao rotulo="Vendas" valor={String(caixa.qtdVendas)} />
							<Cartao rotulo="Sangrias" valor={brl(sangrias)} />
							<Cartao rotulo="Suprimentos" valor={brl(suprimentos)} />
						</div>

						{gerente && caixa.esperado && (
							<div className="rounded-2xl bg-slate-50 p-4 ring-1 ring-slate-200">
								<div className="mb-2 flex items-center justify-between text-sm">
									<span className="font-semibold">Esperado agora</span>
									<span className="text-xs text-slate-500">
										visível só para o gerente · total vendido {brl(caixa.totalVendas ?? 0)}
										{caixa.fiado ? ` · no fiado ${brl(caixa.fiado)}` : ""}
										{caixa.recebimentosFiado && FORMAS.some((f) => caixa.recebimentosFiado![f]) ? ` · fiado recebido ${brl(FORMAS.reduce((a, f) => a + caixa.recebimentosFiado![f], 0))}` : ""}
										{textoTrocas(caixa.devolucoes, caixa.vale).map((t) => ` · ${t}`).join("")}
									</span>
								</div>
								<div className="grid grid-cols-4 gap-2 text-sm">
									{FORMAS.map((f) => (
										<div key={f}>
											<div className="text-xs text-slate-500">{ROTULO[f]}</div>
											<div className="font-semibold tabular-nums">{brl(caixa.esperado![f])}</div>
										</div>
									))}
								</div>
							</div>
						)}

						{caixa.movimentos.length > 0 && (
							<ul className="divide-y divide-slate-100 rounded-2xl text-sm ring-1 ring-slate-200">
								{caixa.movimentos.map((m) => (
									<li key={m.id} className="flex items-center gap-3 px-4 py-2">
										<span className="tabular-nums text-slate-400">{hora(m.em)}</span>
										<span className={`rounded-full px-2 py-0.5 text-xs font-medium ${m.tipo === "SANGRIA" ? "bg-orange-100 text-orange-800" : "bg-sky-100 text-sky-800"}`}>
											{m.tipo === "SANGRIA" ? "Sangria" : "Suprimento"}
										</span>
										<span className="flex-1 truncate text-slate-500">{m.motivo}</span>
										<span className="font-semibold tabular-nums">{brl(m.valor_cent)}</span>
									</li>
								))}
							</ul>
						)}

						{painel === "SANGRIA" || painel === "SUPRIMENTO" ? (
							<PainelMovimento
								tipo={painel}
								onVoltar={() => setPainel(null)}
								onFeito={() => {
									setPainel(null);
									onAtualizar();
								}}
							/>
						) : painel === "FECHAR" ? (
							<PainelFechar me={me} onVoltar={() => setPainel(null)} onFechado={setRelatorio} />
						) : (
							<div className="grid grid-cols-3 gap-2">
								<Botao tecla="S" onClick={() => setPainel("SANGRIA")}>Sangria</Botao>
								<Botao tecla="U" onClick={() => setPainel("SUPRIMENTO")}>Suprimento</Botao>
								<Botao tecla="F" destaque onClick={() => setPainel("FECHAR")}>Fechar caixa</Botao>
							</div>
						)}
					</div>
				)}
			</div>
		</div>
	);
}

function Cartao({ rotulo, valor }: { rotulo: string; valor: string }) {
	return (
		<div className="rounded-2xl bg-white px-4 py-3 ring-1 ring-slate-200">
			<div className="text-xs text-slate-500">{rotulo}</div>
			<div className="text-lg font-semibold tabular-nums">{valor}</div>
		</div>
	);
}

function Botao({ tecla, destaque, children, onClick }: { tecla: string; destaque?: boolean; children: React.ReactNode; onClick: () => void }) {
	return (
		<button
			onClick={onClick}
			className={`flex items-center justify-between rounded-2xl px-4 py-3 font-semibold shadow-sm ${destaque ? "bg-slate-900 text-white hover:bg-slate-800" : "bg-white ring-1 ring-slate-200 hover:ring-slate-300"}`}
		>
			{children}
			<kbd className={`rounded px-1.5 font-mono text-xs ${destaque ? "bg-white/20" : "bg-slate-100 text-slate-500"}`}>{tecla}</kbd>
		</button>
	);
}

function PainelMovimento({ tipo, onVoltar, onFeito }: { tipo: "SANGRIA" | "SUPRIMENTO"; onVoltar: () => void; onFeito: () => void }) {
	const [valor, setValor] = useState("");
	const [motivo, setMotivo] = useState("");
	const [erro, setErro] = useState("");
	const [ocupado, setOcupado] = useState(false);
	const v = parseCent(valor);
	const ok = Number.isFinite(v) && v > 0;

	async function salvar() {
		if (!ok || ocupado) return;
		setOcupado(true);
		setErro("");
		try {
			await api("/caixa/movimento", { body: { tipo, valorCent: v, motivo: motivo.trim() || undefined } });
			onFeito();
		} catch (e) {
			setErro((e as Error).message);
		} finally {
			setOcupado(false);
		}
	}

	return (
		<div className="space-y-3 rounded-2xl p-4 ring-1 ring-slate-200">
			<p className="font-semibold">{tipo === "SANGRIA" ? "Sangria: retirar dinheiro da gaveta" : "Suprimento: colocar dinheiro para troco"}</p>
			<input autoFocus value={valor} onChange={(e) => setValor(e.target.value)} onKeyDown={(e) => e.key === "Enter" && salvar()} placeholder="Valor" inputMode="decimal" className={`${campo} text-right text-2xl tabular-nums`} />
			<input
				value={motivo}
				onChange={(e) => setMotivo(e.target.value)}
				onKeyDown={(e) => e.key === "Enter" && salvar()}
				maxLength={120}
				placeholder={tipo === "SANGRIA" ? "Motivo (ex.: depósito no cofre, pagamento de fornecedor)" : "Motivo (ex.: troco extra)"}
				className={campo}
			/>
			{erro && <p className="rounded-xl bg-red-50 px-3 py-2 text-sm text-red-800">{erro}</p>}
			<div className="flex justify-end gap-2">
				<button onClick={onVoltar} className="rounded-xl px-4 py-2 text-sm font-medium text-slate-600 hover:bg-slate-100">Voltar</button>
				<button disabled={!ok || ocupado} onClick={salvar} className="rounded-xl bg-emerald-600 px-5 py-2 text-sm font-semibold text-white hover:bg-emerald-500 disabled:opacity-40">
					{ocupado ? "Gravando…" : "Confirmar"}
				</button>
			</div>
		</div>
	);
}

/** Fechamento cego: o operador digita o que contou sem ver o esperado. */
function PainelFechar({ me, onVoltar, onFechado }: { me: Me; onVoltar: () => void; onFechado: (r: Relatorio) => void }) {
	const [valores, setValores] = useState<Record<Forma, string>>({ DINHEIRO: "", PIX: "", DEBITO: "", CREDITO: "" });
	const [obs, setObs] = useState("");
	const [erro, setErro] = useState("");
	const [ocupado, setOcupado] = useState(false);
	const cents = Object.fromEntries(FORMAS.map((f) => [f, valores[f].trim() ? parseCent(valores[f]) : 0])) as Totais;
	const ok = FORMAS.every((f) => Number.isFinite(cents[f]) && cents[f] >= 0);
	const refs = useRef<(HTMLInputElement | null)[]>([]);

	async function fechar() {
		if (!ok || ocupado) return;
		setOcupado(true);
		setErro("");
		try {
			// Nenhuma venda pode ficar só no aparelho: envia a fila antes de fechar.
			const s = await sincronizar(me.tenant.id);
			if (s.pendentes > 0) throw new Error(`Há ${s.pendentes} venda(s) ainda não enviadas ao servidor. Verifique a internet antes de fechar o caixa.`);
			const r = await api<{ relatorio: Relatorio }>("/caixa/fechar", { body: { contado: cents, observacao: obs.trim() || undefined } });
			onFechado(r.relatorio);
		} catch (e) {
			setErro((e as Error).message);
		} finally {
			setOcupado(false);
		}
	}

	return (
		<div className="space-y-3 rounded-2xl p-4 ring-1 ring-slate-200">
			<div>
				<p className="font-semibold">Fechar caixa: informe o que você contou</p>
				<p className="text-xs text-slate-500">
					Dinheiro: conte toda a gaveta, incluindo o fundo de troco. Pix e cartões: some os comprovantes ou o relatório da maquininha.
				</p>
			</div>
			<div className="grid grid-cols-2 gap-3">
				{FORMAS.map((f, i) => (
					<label key={f} className="block text-sm font-medium text-slate-600">
						{ROTULO[f]}
						<input
							ref={(el) => { refs.current[i] = el; }}
							autoFocus={i === 0}
							onKeyDown={(e) => {
								if (e.key !== "Enter") return;
								e.preventDefault();
								if (i < FORMAS.length - 1) refs.current[i + 1]?.focus(); // Enter passa para a próxima forma
								else fechar();
							}}
							value={valores[f]}
							onChange={(e) => setValores((v) => ({ ...v, [f]: e.target.value }))}
							placeholder="0,00"
							inputMode="decimal"
							className={`${campo} mt-1 text-right text-xl tabular-nums`}
						/>
					</label>
				))}
			</div>
			<input value={obs} onChange={(e) => setObs(e.target.value)} maxLength={255} placeholder="Observação (opcional)" className={campo} />
			{erro && <p className="rounded-xl bg-red-50 px-3 py-2 text-sm text-red-800">{erro}</p>}
			<div className="flex items-center justify-between">
				<span className="text-sm text-slate-500">
					Total contado: <strong className="tabular-nums text-slate-900">{brl(FORMAS.reduce((a, f) => a + (Number.isFinite(cents[f]) ? cents[f] : 0), 0))}</strong>
				</span>
				<div className="flex gap-2">
					<button onClick={onVoltar} className="rounded-xl px-4 py-2 text-sm font-medium text-slate-600 hover:bg-slate-100">Voltar</button>
					<button disabled={!ok || ocupado} onClick={fechar} className="rounded-xl bg-slate-900 px-5 py-2 text-sm font-semibold text-white hover:bg-slate-800 disabled:opacity-40">
						{ocupado ? "Fechando…" : "Fechar caixa"}
					</button>
				</div>
			</div>
		</div>
	);
}

const PEND: Record<string, string> = {
	FISCAL_PENDENTE: "NFC-e aguardando envio", FISCAL_PROCESSANDO: "NFC-e em processamento", REJEITADA: "NFC-e rejeitada",
	CANCELANDO: "Cancelamento aguardando SEFAZ", GERENCIAL_CONCLUIDA: "Gerencial: cliente pediu nota",
};

function VerRelatorio({ r, onImprimir, onConcluir }: { r: Relatorio; onImprimir: () => void; onConcluir: () => void }) {
	const totalDif = FORMAS.reduce((a, f) => a + r.diferenca[f], 0);
	return (
		<div className="space-y-4 p-6">
			<div className={`rounded-2xl px-5 py-4 ${totalDif === 0 ? "bg-emerald-50 text-emerald-900" : totalDif > 0 ? "bg-sky-50 text-sky-900" : "bg-red-50 text-red-900"}`}>
				<div className="text-sm">{totalDif === 0 ? "Caixa conferido sem diferença" : totalDif > 0 ? "Sobra no caixa" : "Falta no caixa"}</div>
				<div className="text-3xl font-bold tabular-nums">{sinal(totalDif)}</div>
			</div>
			<table className="w-full min-w-[22rem] text-sm">
				<thead className="text-left text-xs uppercase tracking-wider text-slate-400">
					<tr>
						<th className="py-1 font-medium">Forma</th>
						<th className="text-right font-medium">Esperado</th>
						<th className="text-right font-medium">Contado</th>
						<th className="text-right font-medium">Diferença</th>
					</tr>
				</thead>
				<tbody>
					{FORMAS.map((f) => (
						<tr key={f} className="border-t border-slate-100">
							<td className="py-2">{ROTULO[f]}</td>
							<td className="text-right tabular-nums">{brl(r.esperado[f])}</td>
							<td className="text-right tabular-nums">{brl(r.contado[f])}</td>
							<td className={`text-right font-semibold tabular-nums ${r.diferenca[f] === 0 ? "text-slate-400" : r.diferenca[f] > 0 ? "text-sky-700" : "text-red-700"}`}>{sinal(r.diferenca[f])}</td>
						</tr>
					))}
				</tbody>
			</table>
			<p className="text-sm text-slate-500">
				{r.vendas.qtd} vendas · {brl(r.vendas.total)} ({r.vendas.fiscais} NFC-e, {r.vendas.gerenciais} gerenciais
				{r.vendas.canceladas ? `, ${r.vendas.canceladas} canceladas` : ""}) · fundo {brl(r.fundoCent)} · sangrias {brl(r.sangrias)} · suprimentos {brl(r.suprimentos)}
				{r.fiado ? ` · vendido no fiado ${brl(r.fiado)}` : ""}
				{r.recebimentosFiado && FORMAS.some((f) => r.recebimentosFiado![f]) ? ` · fiado recebido ${brl(FORMAS.reduce((a, f) => a + r.recebimentosFiado![f], 0))}` : ""}
				{textoTrocas(r.devolucoes, r.vale).map((t) => ` · ${t}`).join("")}
			</p>
			{r.pendencias.length > 0 && (
				<div className="rounded-2xl bg-amber-50 p-4 text-sm text-amber-900">
					<p className="mb-1 font-semibold">Pendências para resolver no F10:</p>
					<ul className="list-inside list-disc">
						{r.pendencias.map((p) => (
							<li key={p.id}>
								{PEND[p.status] ?? p.status} · {brl(p.total_cent)}
							</li>
						))}
					</ul>
				</div>
			)}
			<div className="flex justify-end gap-2">
				<button onClick={onImprimir} className="rounded-xl px-4 py-2 font-semibold ring-1 ring-slate-200 hover:ring-slate-300">Imprimir relatório</button>
				<button onClick={onConcluir} className="rounded-xl bg-slate-900 px-5 py-2 font-semibold text-white">Concluir</button>
			</div>
		</div>
	);
}

/** Relatório de fechamento para a impressora térmica (área #cupom do CSS de impressão). */
export function ImpressaoFechamento({ r, loja }: { r: Relatorio; loja: string }) {
	const linha = <div style={{ borderTop: "1px dashed #000", margin: "1.5mm 0" }} />;
	const l = (a: string, b: string) => (
		<div style={{ display: "flex", justifyContent: "space-between" }}>
			<span>{a}</span>
			<span>{b}</span>
		</div>
	);
	return (
		<div id="cupom">
			<div style={{ textAlign: "center", fontWeight: "bold" }}>{loja}</div>
			<div style={{ textAlign: "center", fontWeight: "bold" }}>FECHAMENTO DE CAIXA</div>
			{linha}
			{l("Operador", r.operador)}
			{l("Abertura", dataHora(r.abertoEm))}
			{l("Fechamento", dataHora(r.fechadoEm))}
			{linha}
			{l("Vendas", `${r.vendas.qtd} · ${brl(r.vendas.total)}`)}
			{l("NFC-e / Gerenciais", `${r.vendas.fiscais} / ${r.vendas.gerenciais}`)}
			{l("Canceladas", String(r.vendas.canceladas))}
			{l("Fundo de troco", brl(r.fundoCent))}
			{l("Suprimentos", brl(r.suprimentos))}
			{l("Sangrias", brl(r.sangrias))}
			{!!r.fiado && l("Vendido no fiado", brl(r.fiado))}
			{r.recebimentosFiado && FORMAS.some((f) => r.recebimentosFiado![f]) && l("Fiado recebido", brl(FORMAS.reduce((a, f) => a + r.recebimentosFiado![f], 0)))}
			{!!r.devolucoes?.DINHEIRO && l("Devolvido em dinheiro", brl(r.devolucoes.DINHEIRO))}
			{!!r.devolucoes?.VALE && l("Vales-troca dados", brl(r.devolucoes.VALE))}
			{!!r.devolucoes?.ESTORNO && l("Estornos cartão/Pix", brl(r.devolucoes.ESTORNO))}
			{!!r.vale && l("Pago com vale-troca", brl(r.vale))}
			{linha}
			<div style={{ fontWeight: "bold" }}>FORMA      ESPERADO   CONTADO   DIFER.</div>
			{FORMAS.map((f) => (
				<div key={f} style={{ display: "grid", gridTemplateColumns: "1.1fr 1fr 1fr 1fr", textAlign: "right" }}>
					<span style={{ textAlign: "left" }}>{ROTULO[f]}</span>
					<span>{(r.esperado[f] / 100).toFixed(2)}</span>
					<span>{(r.contado[f] / 100).toFixed(2)}</span>
					<span>{(r.diferenca[f] / 100).toFixed(2)}</span>
				</div>
			))}
			{linha}
			{l("DIFERENÇA TOTAL", sinal(FORMAS.reduce((a, f) => a + r.diferenca[f], 0)))}
			{r.pendencias.length > 0 && l("Pendências fiscais", String(r.pendencias.length))}
			{r.observacao && <div>Obs.: {r.observacao}</div>}
			<br />
			<br />
			<div style={{ textAlign: "center" }}>________________________________</div>
			<div style={{ textAlign: "center" }}>Assinatura do operador</div>
		</div>
	);
}
