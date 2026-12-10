import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { api, brl, type Me, semNfce } from "../lib/api";
import type { CupomDados } from "./Cupom";
import { mensagemVigente, cabecalhoLoja } from "../lib/cupomLoja";
import { EnviarWhatsApp } from "./PixWhats";

interface VendaLista {
	id: string; tipo: string; status: string; total_cent: number; desconto_cent: number; customer_doc: string | null;
	criado_em: string; pediu_nota: number; cancelado_em: string | null;
	numero: number | null; serie: number | null; chave: string | null; fiscal_status: string | null; motivo_rejeicao: string | null;
	autorizado_em: string | null; danfe_url: string | null; operador: string | null; qtd_itens: number;
}
interface Detalhe {
	sale: { id: string; desconto_cent: number; total_cent: number; customer_doc: string | null; criado_em: string };
	itens: { descricao: string; qtd_milesimos: number; unidade: string; preco_cent: number; desconto_cent: number }[];
	pagamentos: { forma: string; valor_cent: number; troco_cent: number }[];
	docs: {
		numero: number; serie: number; chave: string | null; status: string; qrcode_url: string | null; danfe_url: string | null;
		protocolo: string | null; autorizado_em: string | null; url_consulta: string | null; ambiente: "SANDBOX" | "HOMOLOGACAO" | "PRODUCAO" | null;
	}[];
}
type Aviso = { tipo: "ok" | "erro" | "info"; texto: string };

const STATUS: Record<string, { rotulo: string; cor: string }> = {
	GERENCIAL_CONCLUIDA: { rotulo: "Gerencial", cor: "bg-slate-100 text-slate-700" },
	AUTORIZADA: { rotulo: "NFC-e autorizada", cor: "bg-emerald-100 text-emerald-800" },
	FISCAL_PENDENTE: { rotulo: "Aguardando envio", cor: "bg-amber-100 text-amber-800" },
	FISCAL_PROCESSANDO: { rotulo: "Processando", cor: "bg-sky-100 text-sky-800" },
	REJEITADA: { rotulo: "Rejeitada", cor: "bg-red-100 text-red-800" },
	CONTINGENCIA: { rotulo: "Contingência", cor: "bg-violet-100 text-violet-800" },
	CANCELANDO: { rotulo: "Cancelando…", cor: "bg-orange-100 text-orange-800" },
	CANCELADA: { rotulo: "Cancelada", cor: "bg-slate-200 text-slate-500 line-through" },
};
const PENDENCIA = ["FISCAL_PENDENTE", "FISCAL_PROCESSANDO", "REJEITADA", "CANCELANDO"];
const MOTIVOS = ["Erro na digitação dos itens da venda", "Cliente desistiu da compra após a emissão", "Erro no valor ou na forma de pagamento"];
const FILTROS = [
	["todas", "Todas"], ["nfce", "NFC-e"], ["gerencial", "Gerenciais"], ["pendencias", "Pendências"],
] as const;

const hora = (iso: string) => new Date(iso).toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit" });
const fmtQtd = (m: number, un: string) => (["UN", "CX", "PC"].includes(un) ? (m / 1000).toLocaleString("pt-BR", { maximumFractionDigits: 3 }) : (m / 1000).toFixed(3).replace(".", ","));

export default function UltimasVendas({
	me, onFechar, onAviso, onImprimir,
}: {
	me: Me;
	onFechar: () => void;
	onAviso: (a: Aviso) => void;
	onImprimir: (c: CupomDados) => void;
}) {
	const [vendas, setVendas] = useState<VendaLista[] | null>(null);
	const [prazoMin, setPrazoMin] = useState(30);
	const [offset, setOffset] = useState(0); // relógio do servidor - relógio local
	const [agora, setAgora] = useState(Date.now());
	const [filtro, setFiltro] = useState<(typeof FILTROS)[number][0]>("todas");
	const [sel, setSel] = useState(0);
	const [painel, setPainel] = useState<null | "cancelar" | "converter">(null);
	const [ocupado, setOcupado] = useState(false);
	const [whats, setWhats] = useState<{ dados: CupomDados; link: string | null } | null>(null);
	const [msg, setMsg] = useState<Aviso | null>(null);
	const gerente = me.user.papel === "GERENTE";
	/** Venda gerencial → NF-e (adicional de notas): cria o rascunho e abre a tela NF-e. */
	const podeNfe = (x: VendaLista | undefined) => gerente && !!me.modulos?.includes("NOTAS") && x?.status === "GERENCIAL_CONCLUIDA";
	async function emitirNfe(x: VendaLista) {
		setOcupado(true);
		setMsg(null);
		try {
			const r = await api<{ id: string }>(`/nfe/de-venda/${x.id}`, { method: "POST" });
			window.dispatchEvent(new CustomEvent("abrir-nfe", { detail: r.id }));
			onFechar();
		} catch (e) {
			setMsg({ tipo: "erro", texto: (e as Error).message });
		} finally {
			setOcupado(false);
		}
	}
	const lista = useRef<HTMLDivElement>(null);
	const raiz = useRef<HTMLDivElement>(null);
	// Tira o foco da busca do caixa: as teclas passam a valer para esta janela
	useEffect(() => raiz.current?.focus(), []);

	const carregar = useCallback(async () => {
		const r = await api<{ sales: VendaLista[]; prazoCancelamentoMin: number; agora: string }>("/sales");
		setVendas(r.sales);
		setPrazoMin(r.prazoCancelamentoMin);
		setOffset(Date.parse(r.agora) - Date.now());
	}, []);
	useEffect(() => {
		carregar().catch((e) => setMsg({ tipo: "erro", texto: (e as Error).message }));
		const t = setInterval(() => setAgora(Date.now()), 1000);
		return () => clearInterval(t);
	}, [carregar]);

	const filtradas = useMemo(
		() =>
			(vendas ?? []).filter((v) =>
				filtro === "nfce" ? v.tipo === "FISCAL" : filtro === "gerencial" ? v.status === "GERENCIAL_CONCLUIDA" : filtro === "pendencias" ? PENDENCIA.includes(v.status) || (v.status === "GERENCIAL_CONCLUIDA" && v.pediu_nota) : true,
			),
		[vendas, filtro],
	);
	const v = filtradas[Math.min(sel, filtradas.length - 1)] ?? null;

	useEffect(() => {
		setPainel(null);
		setMsg(null);
		lista.current?.querySelector(`[data-i="${sel}"]`)?.scrollIntoView({ block: "nearest" });
	}, [sel, filtro]);

	/** Minutos e segundos restantes para cancelar a NFC-e (null = não se aplica). */
	const restante = (x: VendaLista | null) => {
		if (!x || x.status !== "AUTORIZADA" || !x.autorizado_em) return null;
		return Date.parse(x.autorizado_em) + prazoMin * 60_000 - (agora + offset);
	};
	const podeCancelar = (x: VendaLista | null) =>
		!!x && gerente && (x.status === "GERENCIAL_CONCLUIDA" || x.status === "CANCELANDO" || (restante(x) ?? -1) > 0);
	const podeEmitir = (x: VendaLista | null) =>
		!!x && ["GERENCIAL_CONCLUIDA", "REJEITADA", "FISCAL_PENDENTE", "FISCAL_PROCESSANDO"].includes(x.status) && !(x.status === "GERENCIAL_CONCLUIDA" && semNfce(me.tenant));

	async function cupomDe(id: string): Promise<CupomDados> {
		const d = await api<Detalhe>(`/sales/${id}`);
		const doc = [...d.docs].reverse().find((x) => x.status === "AUTORIZADA") ?? null;
		return {
			...cabecalhoLoja(me.tenant),
			itens: d.itens.map((i) => ({
				descricao: i.descricao, qtd: fmtQtd(i.qtd_milesimos, i.unidade), un: i.unidade, unit: i.preco_cent,
				total: Math.round((i.preco_cent * i.qtd_milesimos) / 1000) - i.desconto_cent,
			})),
			descontoCent: d.sale.desconto_cent,
			totalCent: d.sale.total_cent,
			pagamentos: d.pagamentos.map((p) => ({ forma: p.forma, valorCent: p.valor_cent, trocoCent: p.troco_cent })),
			cpf: d.sale.customer_doc,
			data: d.sale.criado_em,
			fiscal: doc
				? {
						chave: doc.chave ?? "", numero: doc.numero, serie: doc.serie, qrcode_url: doc.qrcode_url ?? "",
						protocolo: doc.protocolo, autorizado_em: doc.autorizado_em, url_consulta: doc.url_consulta, ambiente: doc.ambiente ?? me.tenant.ambiente, uf: me.tenant.uf,
					}
				: null,
			mensagem: mensagemVigente(me.tenant),
		};
	}

	async function whatsapp(x = v) {
		if (!x || x.status === "CANCELADA") return;
		setOcupado(true);
		try {
			const dados = await cupomDe(x.id);
			setWhats({ dados, link: x.danfe_url || dados.fiscal?.qrcode_url || null });
		} catch (e) {
			setMsg({ tipo: "erro", texto: (e as Error).message });
		} finally {
			setOcupado(false);
		}
	}

	async function reimprimir(x = v) {
		if (!x || x.status === "CANCELADA") return;
		
		setOcupado(true);
		try {
			onImprimir(await cupomDe(x.id));
		} catch (e) {
			setMsg({ tipo: "erro", texto: (e as Error).message });
		} finally {
			setOcupado(false);
		}
	}

	async function emitir(cpf: string) {
		if (!v) return;
		setOcupado(true);
		setMsg({ tipo: "info", texto: "Emitindo NFC-e…" });
		try {
			const r = await api<{ ok: boolean; status: string; mensagem?: string; doc?: { numero: number; danfe_url: string | null } }>(`/sales/${v.id}/nfce`, {
				method: "POST",
				body: cpf ? { customerDoc: cpf } : {},
			}).catch((e: Error) => ({ ok: false, status: "ERRO", mensagem: e.message, doc: undefined }));
			if (r.ok && r.doc) {
				onAviso({ tipo: "ok", texto: `NFC-e ${r.doc.numero} autorizada` });
				if (r.doc.danfe_url) window.open(r.doc.danfe_url, "_blank", "noopener");
				else onImprimir(await cupomDe(v.id));
				return;
			}
			setMsg({ tipo: r.status === "REJEITADA" || r.status === "ERRO" ? "erro" : "info", texto: r.mensagem ?? r.status });
			setPainel(null);
			await carregar();
		} finally {
			setOcupado(false);
		}
	}

	async function cancelar(justificativa: string) {
		if (!v) return;
		setOcupado(true);
		try {
			const r = await api<{ ok: boolean; status: string; mensagem: string }>(`/sales/${v.id}/cancelar`, { method: "POST", body: { justificativa } }).catch(
				(e: Error) => ({ ok: false, status: "ERRO", mensagem: e.message }),
			);
			setMsg({ tipo: r.ok ? "ok" : r.status === "CANCELANDO" ? "info" : "erro", texto: r.mensagem });
			if (r.ok) setPainel(null);
			await carregar();
		} finally {
			setOcupado(false);
		}
	}

	// Teclado: setas, Enter/R reimprime, N emite/converte, X cancela, Esc volta
	useEffect(() => {
		function onKey(e: KeyboardEvent) {
			const alvo = e.target as HTMLElement;
			const digitando = !!alvo.closest("input, textarea, select") && !!raiz.current?.contains(alvo);
			if (e.key === "Escape") {
				e.preventDefault();
				if (painel) setPainel(null);
				else onFechar();
				return;
			}
			if (digitando || ocupado || whats) return;
			const n = filtradas.length;
			const k = e.key.toUpperCase();
			if (e.key === "ArrowDown") setSel((s) => Math.min(s + 1, n - 1));
			else if (e.key === "ArrowUp") setSel((s) => Math.max(s - 1, 0));
			else if (e.key === "Enter" || k === "R") reimprimir();
			else if (k === "W") whatsapp();
			else if (k === "N" && podeEmitir(v)) {
				if (v!.status === "GERENCIAL_CONCLUIDA") setPainel("converter");
				else emitir("");
			} else if (k === "E" && podeNfe(v)) {
				emitirNfe(v!);
			} else if (k === "X" && podeCancelar(v)) {
				if (v!.status === "CANCELANDO") cancelar("");
				else setPainel("cancelar");
			}
			else return;
			e.preventDefault();
		}
		window.addEventListener("keydown", onKey);
		return () => window.removeEventListener("keydown", onKey);
	});

	const resumo = useMemo(() => {
		const ok = (vendas ?? []).filter((x) => x.status !== "CANCELADA");
		return {
			total: ok.reduce((a, x) => a + x.total_cent, 0),
			nfce: ok.filter((x) => x.status === "AUTORIZADA").length,
			gerencial: ok.filter((x) => x.status === "GERENCIAL_CONCLUIDA").length,
			pend: (vendas ?? []).filter((x) => PENDENCIA.includes(x.status)).length,
		};
	}, [vendas]);

	const ms = restante(v);
	return (
		<div className="fixed inset-0 z-20 grid place-items-center bg-slate-900/50 p-2 sm:p-4 backdrop-blur-sm">
			<div ref={raiz} tabIndex={-1} className="flex h-[calc(100dvh-1rem)] w-full max-w-5xl flex-col overflow-hidden rounded-3xl sm:h-auto sm:max-h-[92vh] bg-white shadow-2xl outline-none">
				{whats && (
					<EnviarWhatsApp
						dados={whats.dados}
						link={whats.link}
						onFechar={() => {
							setWhats(null);
							raiz.current?.focus();
						}}
					/>
				)}
				{/* Cabeçalho */}
				<div className="flex flex-wrap items-center gap-x-4 gap-y-2 border-b border-slate-100 px-4 py-3 sm:px-6 sm:py-4">
					<div>
						<h2 className="text-xl font-semibold">Últimas vendas</h2>
						<p className="text-xs text-slate-500">Últimas 24 horas</p>
					</div>
					<div className="ml-6 hidden gap-5 text-sm md:flex">
						<Mini rotulo="Vendido" valor={brl(resumo.total)} />
						<Mini rotulo="NFC-e" valor={String(resumo.nfce)} />
						<Mini rotulo="Gerenciais" valor={String(resumo.gerencial)} />
						{resumo.pend > 0 && <Mini rotulo="Pendências" valor={String(resumo.pend)} alerta />}
					</div>
					<div className="order-last flex w-full overflow-x-auto rounded-xl bg-slate-100 [scrollbar-width:none] p-1 text-sm sm:order-none sm:ml-auto sm:w-auto">
						{FILTROS.map(([id, rotulo]) => (
							<button
								key={id}
								onClick={() => { setFiltro(id); setSel(0); }}
								className={`flex-1 whitespace-nowrap rounded-lg px-3 py-1.5 font-medium sm:flex-none ${filtro === id ? "bg-white shadow" : "text-slate-500 hover:text-slate-800"}`}
							>
								{rotulo}
							</button>
						))}
					</div>
					<button onClick={onFechar} className="ml-auto rounded-lg px-3 py-2 text-slate-400 hover:bg-slate-100 sm:ml-0 sm:px-2 sm:py-1" title="Fechar (Esc)">✕</button>
				</div>

				{/* Lista */}
				<div ref={lista} className="min-h-[14rem] flex-1 overflow-auto">
					{vendas === null ? (
						<p className="p-10 text-center text-slate-400">Carregando…</p>
					) : filtradas.length === 0 ? (
						<p className="p-10 text-center text-slate-400">Nenhuma venda {filtro === "pendencias" ? "pendente" : "neste filtro"}</p>
					) : (
						<table className="w-full text-sm">
							<thead className="sticky top-0 bg-white text-left text-xs uppercase tracking-wider text-slate-400">
								<tr>
									<th className="px-3 py-2 font-medium sm:px-6">Hora</th>
									<th className="font-medium">Documento</th>
									<th className="font-medium">Situação</th>
									<th className="hidden font-medium md:table-cell">Operador</th>
									<th className="hidden text-right font-medium md:table-cell">Itens</th>
									<th className="px-3 text-right font-medium sm:px-6">Total</th>
								</tr>
							</thead>
							<tbody>
								{filtradas.map((x, i) => {
									const st = STATUS[x.status] ?? { rotulo: x.status, cor: "bg-slate-100" };
									return (
										<tr
											key={x.id}
											data-i={i}
											onClick={() => setSel(i)}
											onDoubleClick={() => reimprimir(x)}
											className={`cursor-pointer border-t border-slate-100 ${i === sel ? "bg-emerald-50" : "hover:bg-slate-50"}`}
										>
											<td className={`border-l-4 px-3 py-3 tabular-nums sm:px-6 ${i === sel ? "border-emerald-500" : "border-transparent"}`}>{hora(x.criado_em)}</td>
											<td className="tabular-nums">{x.numero ? <>NFC-e {x.numero}<span className="hidden sm:inline"> · série {x.serie}</span></> : <span className="text-slate-500">Gerencial</span>}</td>
											<td>
												<span className={`rounded-full px-2.5 py-0.5 text-xs font-medium ${st.cor}`}>{st.rotulo}</span>
												{x.status === "GERENCIAL_CONCLUIDA" && x.pediu_nota ? <span className="ml-1 text-xs text-amber-700">pediu nota</span> : null}
											</td>
											<td className="hidden text-slate-500 md:table-cell">{x.operador ?? "—"}</td>
											<td className="hidden text-right tabular-nums text-slate-500 md:table-cell">{x.qtd_itens}</td>
											<td className={`px-3 text-right font-semibold tabular-nums sm:px-6 ${x.status === "CANCELADA" ? "text-slate-400 line-through" : ""}`}>{brl(x.total_cent)}</td>
										</tr>
									);
								})}
							</tbody>
						</table>
					)}
				</div>

				{/* Detalhe e ações da venda selecionada */}
				{v && (
					<div className="max-h-[50%] space-y-3 overflow-y-auto border-t border-slate-100 bg-slate-50 px-4 py-3 sm:max-h-none sm:px-6 sm:py-4">
						<div className="flex flex-wrap items-center gap-x-6 gap-y-1 text-sm">
							<span className="font-semibold">{v.numero ? `NFC-e ${v.numero}` : "Venda gerencial"} · {brl(v.total_cent)}</span>
							{v.customer_doc && <span className="text-slate-500">CPF/CNPJ {v.customer_doc}</span>}
							{v.chave && <span className="font-mono text-xs text-slate-400">{v.chave.replace(/(\d{4})(?=\d)/g, "$1 ")}</span>}
							{ms !== null && (
								<span className={`ml-auto rounded-full px-3 py-1 text-xs font-semibold ${ms > 5 * 60_000 ? "bg-emerald-100 text-emerald-800" : ms > 0 ? "bg-amber-100 text-amber-900" : "bg-slate-200 text-slate-500"}`}>
									{ms > 0 ? `Cancelamento disponível por ${Math.floor(ms / 60_000)}:${String(Math.floor((ms % 60_000) / 1000)).padStart(2, "0")}` : "Prazo de cancelamento encerrado"}
								</span>
							)}
						</div>
						{v.status === "REJEITADA" && v.motivo_rejeicao && <p className="rounded-xl bg-red-50 px-3 py-2 text-sm text-red-800">{v.motivo_rejeicao}</p>}

						{painel === "cancelar" && <PainelCancelar fiscal={v.status === "AUTORIZADA"} ocupado={ocupado} onConfirmar={cancelar} onVoltar={() => setPainel(null)} />}
						{painel === "converter" && <PainelConverter inicial={v.customer_doc ?? ""} ocupado={ocupado} onConfirmar={emitir} onVoltar={() => setPainel(null)} />}

						{msg && <p className={`whitespace-pre-line rounded-xl px-3 py-2 text-sm ${msg.tipo === "ok" ? "bg-emerald-100 text-emerald-900" : msg.tipo === "erro" ? "bg-red-100 text-red-900" : "bg-sky-100 text-sky-900"}`}>{msg.texto}</p>}

						{!painel && (
							<div className="flex flex-wrap gap-2">
								<Acao tecla="R" onClick={() => reimprimir()} disabled={ocupado || v.status === "CANCELADA"}>
									{v.status === "AUTORIZADA" ? "Imprimir DANFCE" : "Reimprimir"}
								</Acao>
								<Acao tecla="W" onClick={() => whatsapp()} disabled={ocupado || v.status === "CANCELADA"}>
									WhatsApp
								</Acao>
								{podeEmitir(v) && (
									<Acao tecla="N" destaque onClick={() => (v.status === "GERENCIAL_CONCLUIDA" ? setPainel("converter") : emitir(""))} disabled={ocupado}>
										{v.status === "GERENCIAL_CONCLUIDA" ? "Converter em NFC-e" : v.status === "REJEITADA" ? "Reenviar NFC-e" : "Consultar / enviar NFC-e"}
									</Acao>
								)}
								{podeNfe(v) && (
									<Acao tecla="E" onClick={() => emitirNfe(v)} disabled={ocupado} title="Nota fiscal modelo 55 (empresa, entrega, outro estado)">
										Emitir NF-e
									</Acao>
								)}
								{(v.status === "AUTORIZADA" || v.status === "GERENCIAL_CONCLUIDA" || v.status === "CANCELANDO") && (
									<Acao
										tecla="X"
										perigo
										onClick={() => (v.status === "CANCELANDO" ? cancelar("") : setPainel("cancelar"))}
										disabled={ocupado || !podeCancelar(v)}
										title={!gerente ? "Só o gerente pode cancelar" : undefined}
									>
										{v.status === "CANCELANDO" ? "Consultar cancelamento" : v.status === "AUTORIZADA" ? "Cancelar NFC-e" : "Cancelar venda"}
									</Acao>
								)}
								{!gerente && (v.status === "AUTORIZADA" || v.status === "GERENCIAL_CONCLUIDA") && (
									<span className="self-center text-xs text-slate-500">Cancelamento só pelo gerente</span>
								)}
								<span className="ml-auto self-center text-xs text-slate-400">↑↓ escolhe · Enter reimprime · Esc fecha</span>
							</div>
						)}
					</div>
				)}
			</div>
		</div>
	);
}

function Mini({ rotulo, valor, alerta }: { rotulo: string; valor: string; alerta?: boolean }) {
	return (
		<div className="leading-tight">
			<div className="text-[11px] uppercase tracking-wider text-slate-400">{rotulo}</div>
			<div className={`font-semibold tabular-nums ${alerta ? "text-amber-600" : ""}`}>{valor}</div>
		</div>
	);
}

function Acao({ tecla, destaque, perigo, children, ...p }: { tecla: string; destaque?: boolean; perigo?: boolean; children: React.ReactNode } & React.ButtonHTMLAttributes<HTMLButtonElement>) {
	const cor = destaque ? "bg-emerald-600 text-white hover:bg-emerald-500" : perigo ? "bg-white text-red-700 ring-1 ring-red-200 hover:bg-red-50" : "bg-white ring-1 ring-slate-200 hover:ring-slate-300";
	return (
		<button {...p} className={`flex items-center gap-2 rounded-xl px-4 py-2 text-sm font-semibold shadow-sm disabled:opacity-40 ${cor}`}>
			{children}
			<kbd className={`rounded px-1.5 font-mono text-[11px] ${destaque ? "bg-white/20" : "bg-slate-100 text-slate-500"}`}>{tecla}</kbd>
		</button>
	);
}

const campo = "w-full rounded-xl border-0 bg-white px-3 py-2 ring-1 ring-slate-200 focus:outline-none focus:ring-2 focus:ring-emerald-500";

function PainelCancelar({ fiscal, ocupado, onConfirmar, onVoltar }: { fiscal: boolean; ocupado: boolean; onConfirmar: (j: string) => void; onVoltar: () => void }) {
	const [j, setJ] = useState("");
	const min = fiscal ? 15 : 0;
	const ok = j.trim().length >= min;
	return (
		<div className="space-y-2 rounded-2xl bg-white p-4 ring-1 ring-red-200">
			<p className="text-sm font-semibold text-red-800">
				{fiscal ? "Cancelar a NFC-e na SEFAZ. Esta ação não pode ser desfeita." : "Cancelar esta venda gerencial."}
			</p>
			{fiscal && (
				<div className="flex flex-wrap gap-2">
					{MOTIVOS.map((m) => (
						<button key={m} onClick={() => setJ(m)} className="rounded-full bg-slate-100 px-3 py-1 text-xs hover:bg-slate-200">
							{m}
						</button>
					))}
				</div>
			)}
			<textarea
				autoFocus
				value={j}
				onChange={(e) => setJ(e.target.value)}
				rows={2}
				maxLength={255}
				placeholder={fiscal ? "Justificativa (mínimo 15 caracteres)" : "Motivo (opcional)"}
				className={campo}
			/>
			<div className="flex items-center justify-between">
				<span className={`text-xs ${ok ? "text-slate-400" : "text-red-600"}`}>{fiscal ? `${j.trim().length}/15 caracteres mínimos` : ""}</span>
				<div className="flex gap-2">
					<button onClick={onVoltar} className="rounded-xl px-4 py-2 text-sm font-medium text-slate-600 hover:bg-slate-100">Voltar</button>
					<button disabled={!ok || ocupado} onClick={() => onConfirmar(j)} className="rounded-xl bg-red-600 px-4 py-2 text-sm font-semibold text-white hover:bg-red-500 disabled:opacity-40">
						{ocupado ? "Cancelando…" : fiscal ? "Confirmar cancelamento" : "Cancelar venda"}
					</button>
				</div>
			</div>
		</div>
	);
}

function PainelConverter({ inicial, ocupado, onConfirmar, onVoltar }: { inicial: string; ocupado: boolean; onConfirmar: (cpf: string) => void; onVoltar: () => void }) {
	const [cpf, setCpf] = useState(inicial);
	const digitos = cpf.replace(/\D/g, "");
	const ok = digitos.length === 0 || digitos.length === 11 || digitos.length === 14;
	return (
		<div className="space-y-2 rounded-2xl bg-white p-4 ring-1 ring-emerald-200">
			<p className="text-sm font-semibold">Emitir NFC-e desta venda gerencial (mesmos itens e pagamentos)</p>
			<input
				autoFocus
				value={cpf}
				onChange={(e) => setCpf(e.target.value)}
				onKeyDown={(e) => e.key === "Enter" && ok && !ocupado && onConfirmar(digitos)}
				placeholder="CPF/CNPJ do consumidor (opcional)"
				className={campo}
			/>
			<div className="flex justify-end gap-2">
				<button onClick={onVoltar} className="rounded-xl px-4 py-2 text-sm font-medium text-slate-600 hover:bg-slate-100">Voltar</button>
				<button disabled={!ok || ocupado} onClick={() => onConfirmar(digitos)} className="rounded-xl bg-emerald-600 px-4 py-2 text-sm font-semibold text-white hover:bg-emerald-500 disabled:opacity-40">
					{ocupado ? "Emitindo…" : "Emitir NFC-e"}
				</button>
			</div>
		</div>
	);
}
