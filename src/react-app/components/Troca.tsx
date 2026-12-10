import { useEffect, useMemo, useRef, useState } from "react";
import { api, brl, parseQtd, type Me } from "../lib/api";

/**
 * Troca e devolução no caixa: acha a venda, escolhe os itens que voltaram e para onde vai o valor
 * (vale-troca, dinheiro, estorno ou abatimento do fiado). O estoque volta sozinho.
 */

interface VendaBusca {
	id: string; tipo: string; status: string; total_cent: number; criado_em: string; customer_doc: string | null;
	cliente: string | null; numero: number | null; resumo: string | null; trocas: number;
}
interface ItemDev {
	seq: number; descricao: string; unidade: string; qtd_milesimos: number; preco_cent: number;
	liquido_cent: number; devolvido_milesimos: number; devolvido_cent: number; resta_milesimos: number;
}
interface DetalheVenda {
	venda: { id: string; status: string; total_cent: number; criado_em: string; customer_id: string | null; tipo: string };
	itens: ItemDev[];
	pagamentos: { forma: string; valor_cent: number; troco_cent: number }[];
	cliente: { id: string; nome: string; saldo_cent: number } | null;
	trocas: { id: string; destino: string; total_cent: number; criado_em: string; operador: string | null; vale_codigo: string | null }[];
}
export interface ResultadoTroca {
	id: string; destino: Destino; totalCent: number; operador: string; criadoEm: string;
	vale: { codigo: string; valorCent: number } | null;
	itens: { descricao: string; unidade: string; qtdMilesimos: number; valorCent: number }[];
	venda: string; cliente: string | null;
}
type Destino = "VALE" | "DINHEIRO" | "ESTORNO" | "FIADO";

const DESTINOS: { id: Destino; titulo: string; texto: string }[] = [
	{ id: "VALE", titulo: "Vale-troca", texto: "Imprime um vale com código para usar em outra compra" },
	{ id: "DINHEIRO", titulo: "Devolver dinheiro", texto: "Sai da gaveta deste caixa" },
	{ id: "ESTORNO", titulo: "Estorno no cartão/Pix", texto: "Você devolve pela maquininha ou pelo banco" },
	{ id: "FIADO", titulo: "Abater do fiado", texto: "Diminui o que o cliente deve" },
];
export const NOME_DESTINO: Record<Destino, string> = { VALE: "Vale-troca", DINHEIRO: "Dinheiro devolvido", ESTORNO: "Estorno no cartão/Pix", FIADO: "Abatido do fiado" };

const inteiro = (un: string) => ["UN", "CX", "PC"].includes(un);
const fmtQtd = (m: number, un: string) => (inteiro(un) ? (m / 1000).toLocaleString("pt-BR", { maximumFractionDigits: 3 }) : (m / 1000).toFixed(3).replace(".", ","));
const dataHora = (iso: string) => new Date(iso).toLocaleString("pt-BR", { day: "2-digit", month: "2-digit", year: "2-digit", hour: "2-digit", minute: "2-digit" });
/** Mesmo cálculo do servidor: devolvendo tudo o que resta leva o que sobrou do valor. */
const valorDev = (i: ItemDev, q: number) =>
	q <= 0 ? 0 : q === i.resta_milesimos ? i.liquido_cent - i.devolvido_cent : Math.round((i.liquido_cent * q) / i.qtd_milesimos);

const campo = "w-full rounded-xl border-0 bg-white px-3 py-2 ring-1 ring-slate-200 focus:outline-none focus:ring-2 focus:ring-emerald-500";

export default function Troca({ me, onFechar, onFeito }: { me: Me; onFechar: () => void; onFeito: (r: ResultadoTroca) => void }) {
	const gerente = me.user.papel === "GERENTE";
	const [q, setQ] = useState("");
	const [vendas, setVendas] = useState<VendaBusca[] | null>(null);
	const [det, setDet] = useState<DetalheVenda | null>(null);
	const [qtds, setQtds] = useState<Record<number, string>>({});
	const [destino, setDestino] = useState<Destino>("VALE");
	const [motivo, setMotivo] = useState("");
	const [erro, setErro] = useState("");
	const [ocupado, setOcupado] = useState(false);
	const busca = useRef<HTMLInputElement>(null);

	async function buscar(texto = q) {
		setErro("");
		try {
			const r = await api<{ vendas: VendaBusca[] }>(`/trocas/vendas?q=${encodeURIComponent(texto.trim())}`);
			setVendas(r.vendas);
		} catch (e) {
			setErro((e as Error).message);
			setVendas([]);
		}
	}
	useEffect(() => {
		void buscar("");
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, []);

	async function abrir(id: string) {
		setOcupado(true);
		setErro("");
		try {
			const d = await api<DetalheVenda>(`/trocas/vendas/${id}`);
			setDet(d);
			setQtds({});
			setDestino("VALE");
			setMotivo("");
		} catch (e) {
			setErro((e as Error).message);
		} finally {
			setOcupado(false);
		}
	}

	const escolhidos = useMemo(() => {
		if (!det) return [];
		return det.itens
			.map((i) => {
				const t = qtds[i.seq] ?? "";
				const m = t.trim() ? parseQtd(t) : 0;
				return { i, m, invalido: !Number.isFinite(m) || m < 0 || m > i.resta_milesimos || (inteiro(i.unidade) && m % 1000 !== 0) };
			})
			.filter((x) => x.m !== 0 || x.invalido);
	}, [det, qtds]);
	const total = escolhidos.reduce((a, x) => a + (x.invalido ? 0 : valorDev(x.i, x.m)), 0);
	const invalido = escolhidos.some((x) => x.invalido);
	const podeFiado = !!det?.cliente && det.cliente.saldo_cent >= total && total > 0;
	const permitido = (d: Destino) => (d === "DINHEIRO" || d === "ESTORNO" ? gerente : d === "FIADO" ? podeFiado : true);

	async function confirmar() {
		if (!det || invalido || total <= 0 || !permitido(destino)) return;
		setOcupado(true);
		setErro("");
		try {
			const r = await api<Omit<ResultadoTroca, "venda" | "cliente">>("/trocas", {
				method: "POST",
				body: {
					saleId: det.venda.id,
					itens: escolhidos.map((x) => ({ seq: x.i.seq, qtdMilesimos: x.m })),
					destino,
					motivo: motivo.trim() || undefined,
				},
			});
			const numero = vendas?.find((v) => v.id === det.venda.id)?.numero;
			onFeito({ ...r, venda: numero ? `NFC-e ${numero}` : `Venda de ${dataHora(det.venda.criado_em)}`, cliente: det.cliente?.nome ?? null });
		} catch (e) {
			setErro((e as Error).message);
		} finally {
			setOcupado(false);
		}
	}

	return (
		<div className="fixed inset-0 z-20 grid place-items-center bg-slate-900/50 p-2 backdrop-blur-sm sm:p-4">
			<div className="flex max-h-[calc(100dvh-1rem)] w-full max-w-3xl flex-col overflow-hidden rounded-3xl bg-white shadow-2xl sm:max-h-[92vh]">
				<div className="flex items-center gap-3 border-b border-slate-100 px-4 py-3 sm:px-6 sm:py-4">
					{det && (
						<button onClick={() => setDet(null)} className="rounded-lg px-2 py-1 text-sm text-slate-500 hover:bg-slate-100" title="Voltar à busca">
							← Voltar
						</button>
					)}
					<div>
						<h2 className="text-xl font-semibold">Troca / devolução</h2>
						<p className="text-xs text-slate-500">{det ? "Marque o que o cliente trouxe de volta" : "Ache a venda: número da NFC-e, CPF, nome do cliente ou do produto"}</p>
					</div>
					<button onClick={onFechar} className="ml-auto rounded-lg px-2 py-1 text-slate-400 hover:bg-slate-100" title="Fechar (Esc)">✕</button>
				</div>

				<div className="flex-1 space-y-3 overflow-y-auto p-4 sm:p-6">
					{erro && <p className="whitespace-pre-line rounded-xl bg-red-50 px-3 py-2 text-sm text-red-800">{erro}</p>}

					{!det ? (
						<>
							<form
								onSubmit={(e) => {
									e.preventDefault();
									void buscar();
								}}
								className="flex gap-2"
							>
								<input ref={busca} autoFocus value={q} onChange={(e) => setQ(e.target.value)} placeholder="Ex.: 1532 · 123.456.789-00 · Maria · camiseta" className={campo} />
								<button className="rounded-xl bg-slate-900 px-4 text-sm font-semibold text-white">Buscar</button>
							</form>
							{vendas === null ? (
								<p className="py-8 text-center text-slate-400">Carregando…</p>
							) : vendas.length === 0 ? (
								<p className="py-8 text-center text-slate-400">Nenhuma venda encontrada nos últimos 6 meses</p>
							) : (
								<ul className="divide-y divide-slate-100 rounded-2xl ring-1 ring-slate-200">
									{vendas.map((v) => (
										<li key={v.id}>
											<button disabled={ocupado} onClick={() => abrir(v.id)} className="flex w-full items-center gap-3 px-4 py-3 text-left text-sm hover:bg-emerald-50">
												<span className="w-28 shrink-0 tabular-nums text-slate-500">{dataHora(v.criado_em)}</span>
												<span className="min-w-0 flex-1">
													<span className="font-medium">{v.numero ? `NFC-e ${v.numero}` : "Gerencial"}</span>
													{v.cliente && <span className="text-slate-500"> · {v.cliente}</span>}
													{v.trocas > 0 && <span className="ml-1 rounded-full bg-amber-100 px-2 text-xs text-amber-800">já teve troca</span>}
													<span className="block truncate text-xs text-slate-400">{v.resumo}</span>
												</span>
												<span className="font-semibold tabular-nums">{brl(v.total_cent)}</span>
											</button>
										</li>
									))}
								</ul>
							)}
						</>
					) : (
						<>
							<div className="flex flex-wrap gap-x-5 gap-y-1 text-sm">
								<span className="font-semibold">{dataHora(det.venda.criado_em)} · {brl(det.venda.total_cent)}</span>
								{det.cliente && <span className="text-slate-500">Cliente: {det.cliente.nome}</span>}
								<span className="text-slate-500">Pago: {det.pagamentos.map((p) => p.forma.toLowerCase()).join(" + ")}</span>
							</div>

							<table className="w-full text-sm">
								<thead className="text-left text-xs uppercase tracking-wider text-slate-400">
									<tr>
										<th className="py-1 font-medium">Item</th>
										<th className="text-right font-medium">Comprou</th>
										<th className="text-right font-medium">Pago</th>
										<th className="w-36 text-right font-medium">Devolver</th>
									</tr>
								</thead>
								<tbody>
									{det.itens.map((i) => {
										const x = escolhidos.find((e) => e.i.seq === i.seq);
										const acabou = i.resta_milesimos <= 0;
										return (
											<tr key={i.seq} className={`border-t border-slate-100 ${acabou ? "text-slate-400" : ""}`}>
												<td className="py-2">
													{i.descricao}
													{i.devolvido_milesimos > 0 && <span className="block text-xs text-amber-700">já devolvido {fmtQtd(i.devolvido_milesimos, i.unidade)}</span>}
												</td>
												<td className="text-right tabular-nums">{fmtQtd(i.qtd_milesimos, i.unidade)} {i.unidade}</td>
												<td className="text-right tabular-nums">{brl(i.liquido_cent)}</td>
												<td className="py-1 text-right">
													{acabou ? (
														<span className="text-xs">devolvido</span>
													) : (
														<div className="flex items-center justify-end gap-1">
															<input
																inputMode="decimal"
																value={qtds[i.seq] ?? ""}
																onChange={(e) => setQtds((s) => ({ ...s, [i.seq]: e.target.value }))}
																placeholder="0"
																className={`w-16 rounded-lg px-2 py-1 text-right ring-1 ${x?.invalido ? "ring-red-400" : "ring-slate-200"}`}
															/>
															<button
																type="button"
																onClick={() => setQtds((s) => ({ ...s, [i.seq]: fmtQtd(i.resta_milesimos, i.unidade) }))}
																className="rounded-lg px-2 py-1 text-xs text-sky-800 hover:bg-sky-50"
															>
																tudo
															</button>
														</div>
													)}
												</td>
											</tr>
										);
									})}
								</tbody>
							</table>

							<div className="grid gap-2 sm:grid-cols-2">
								{DESTINOS.filter((d) => d.id !== "FIADO" || det.cliente).map((d) => {
									const ok = permitido(d.id);
									const motivoBloqueio = d.id === "FIADO" ? `${det.cliente?.nome} deve ${brl(det.cliente?.saldo_cent ?? 0)}` : "Só o gerente";
									return (
										<button
											key={d.id}
											type="button"
											disabled={!ok}
											onClick={() => setDestino(d.id)}
											className={`rounded-xl px-3 py-2 text-left ring-1 disabled:opacity-40 ${destino === d.id && ok ? "bg-emerald-50 ring-2 ring-emerald-500" : "ring-slate-200 hover:ring-slate-300"}`}
										>
											<span className="block text-sm font-semibold">{d.titulo}</span>
											<span className="block text-xs text-slate-500">{ok ? d.texto : motivoBloqueio}</span>
										</button>
									);
								})}
							</div>
							<input value={motivo} onChange={(e) => setMotivo(e.target.value)} maxLength={160} placeholder="Motivo (opcional): tamanho, defeito, cor…" className={campo} />
							<p className="text-xs text-slate-500">
								O estoque dos itens volta sozinho. Esta troca não emite nota de devolução: se o contador pedir, ele emite (ou use o adicional de notas).
							</p>
							{det.trocas.length > 0 && (
								<p className="rounded-xl bg-amber-50 px-3 py-2 text-xs text-amber-900">
									Trocas anteriores desta venda:{" "}
									{det.trocas.map((t) => `${dataHora(t.criado_em)} ${NOME_DESTINO[t.destino as Destino] ?? t.destino} ${brl(t.total_cent)}${t.vale_codigo ? ` (vale ${t.vale_codigo})` : ""}`).join(" · ")}
								</p>
							)}
						</>
					)}
				</div>

				{det && (
					<div className="flex items-center gap-3 border-t border-slate-100 bg-slate-50 px-4 py-3 sm:px-6">
						<div>
							<div className="text-xs uppercase tracking-wider text-slate-400">A devolver</div>
							<div className="text-2xl font-bold tabular-nums">{brl(total)}</div>
						</div>
						<button
							disabled={ocupado || invalido || total <= 0 || !permitido(destino)}
							onClick={confirmar}
							className="ml-auto rounded-2xl bg-emerald-600 px-6 py-3 font-bold text-white shadow-lg shadow-emerald-600/25 hover:bg-emerald-500 disabled:opacity-40"
						>
							{ocupado ? "Registrando…" : destino === "VALE" ? "Gerar vale-troca" : destino === "DINHEIRO" ? "Devolver dinheiro" : destino === "ESTORNO" ? "Registrar estorno" : "Abater do fiado"}
						</button>
					</div>
				)}
			</div>
		</div>
	);
}

/** Comprovante para a impressora (área #cupom). O vale-troca sai com o código em destaque. */
export function ComprovanteTroca({ r, loja }: { r: ResultadoTroca; loja: string }) {
	const linha = <div style={{ borderTop: "1px dashed #000", margin: "1.5mm 0" }} />;
	const l = (a: string, b: string) => (
		<div style={{ display: "flex", justifyContent: "space-between", gap: "2mm" }}>
			<span>{a}</span>
			<span>{b}</span>
		</div>
	);
	return (
		<div id="cupom">
			<div style={{ textAlign: "center", fontWeight: "bold" }}>{loja}</div>
			<div style={{ textAlign: "center", fontWeight: "bold" }}>{r.vale ? "VALE-TROCA" : "COMPROVANTE DE DEVOLUÇÃO"}</div>
			<div style={{ textAlign: "center" }}>Não é documento fiscal</div>
			{linha}
			{r.vale && (
				<>
					<div style={{ textAlign: "center" }}>CÓDIGO</div>
					<div style={{ textAlign: "center", fontWeight: "bold", fontSize: "180%", letterSpacing: "1mm" }}>{r.vale.codigo.replace(/(\d{4})(\d{4})/, "$1 $2")}</div>
					<div style={{ textAlign: "center", fontWeight: "bold", fontSize: "140%" }}>{brl(r.vale.valorCent)}</div>
					<div style={{ textAlign: "center" }}>Use como pagamento no caixa. Guarde este papel: vale ao portador.</div>
					{linha}
				</>
			)}
			<div>Itens devolvidos ({r.venda}):</div>
			{r.itens.map((i, k) => (
				<div key={k}>{l(`${fmtQtd(i.qtdMilesimos, i.unidade)} ${i.unidade} ${i.descricao}`, brl(i.valorCent))}</div>
			))}
			{linha}
			<div style={{ fontWeight: "bold" }}>{l("TOTAL", brl(r.totalCent))}</div>
			{l("Destino", NOME_DESTINO[r.destino])}
			{r.cliente && l("Cliente", r.cliente)}
			{l("Data", new Date(r.criadoEm).toLocaleString("pt-BR", { timeZone: "America/Sao_Paulo" }))}
			{l("Atendido por", r.operador)}
			{r.destino === "DINHEIRO" && <div style={{ marginTop: "10mm", borderTop: "1px solid #000", textAlign: "center", paddingTop: "1mm" }}>Assinatura do cliente</div>}
		</div>
	);
}
