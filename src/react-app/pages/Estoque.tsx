import { abrirKardex } from "../lib/kardex";
import { useEffect, useMemo, useRef, useState } from "react";
import { api, brl, parseCent, parseQtd } from "../lib/api";
import { MatrizGrade } from "../components/Grade";
import Validade from "./Validade";
import Transferencias from "./Transferencias";

export interface ProdutoEstoque {
	id: string; codigo: string | null; ean: string | null; descricao: string; unidade: string; preco_cent: number;
	custo_cent: number | null; estoque_milesimos: number | null; estoque_minimo_milesimos: number | null;
	grade_id?: string | null; grade_nome?: string | null; grade_tam?: string | null; grade_cor?: string | null; grade_ordem?: number | null;
}
interface Movimento { tipo: string; qtd_milesimos: number; ref: string | null; motivo: string | null; criado_em: string; usuario: string | null }
interface ItemPrevia {
	n: number; codigo: string; ean: string | null; descricao: string; ncm: string; cest: string | null; unidade: string; unidadePdv: string;
	qtdMilesimos: number; custoUnitCent: number; totalCent: number; validade: string | null; lote: string | null; sugestao: { id: string; descricao: string; unidade: string } | null;
}
interface Previa {
	nfe: { chave: string; numero: string; serie: string; emissao: string | null; fornecedor: { cnpj: string; nome: string }; totalCent: number };
	jaImportadaEm: string | null; outroDestinatario: boolean; itens: (ItemPrevia & { fatorSugerido?: number | null })[];
	/** Adicional Compras: fornecedor conhecido e pedidos em aberto dele */
	compras?: { fornecedorId: string | null; pedidos: { id: string; numero: number; status: string; previsao: string | null; itens: { product_id: string; descricao: string; pendente: number }[] }[] } | null;
}

const fracionado = (un: string) => !["UN", "CX", "PC"].includes(un);
export const fmtQtd = (m: number, un: string) =>
	(m / 1000).toLocaleString("pt-BR", { minimumFractionDigits: fracionado(un) ? 3 : 0, maximumFractionDigits: 3 });
const reais = (c: number | null) => (c === null ? "" : (c / 100).toFixed(2).replace(".", ","));
const campo = "w-full rounded-lg bg-white px-3 py-2 ring-1 ring-slate-200 focus:outline-none focus:ring-2 focus:ring-emerald-500";
const TIPO: Record<string, string> = { TRANSFERENCIA: "Transferência entre lojas", VENDA: "Venda", CANCELAMENTO: "Venda cancelada", ENTRADA: "Entrada", COMPRA: "Compra (NF-e)", AJUSTE: "Ajuste", PERDA: "Perda por vencimento", DEVOLUCAO: "Devolução do cliente" };

export default function Estoque({ grupo = false, temNotas = false }: { grupo?: boolean; temNotas?: boolean }) {
	const [produtos, setProdutos] = useState<ProdutoEstoque[] | null>(null);
	const [filtro, setFiltro] = useState<"todos" | "controlados" | "baixo">("controlados");
	const [busca, setBusca] = useState("");
	const [editando, setEditando] = useState<ProdutoEstoque | null>(null);
	const [importando, setImportando] = useState(false);
	const [msg, setMsg] = useState<{ ok: boolean; texto: string } | null>(null);
	/** Modelos com grade abertos na tabela tamanho × cor. */
	const [abertas, setAbertas] = useState<Set<string>>(new Set());
	/** O Painel abre direto na aba Validade (aviso de vencidos). */
	const [aba, setAba] = useState<"estoque" | "validade" | "transferencias">(() => {
		const a = sessionStorage.getItem("estoque:aba");
		sessionStorage.removeItem("estoque:aba");
		return a === "validade" || a === "transferencias" ? a : "estoque";
	});

	const carregar = () => api<{ produtos: ProdutoEstoque[] }>("/estoque").then((r) => setProdutos(r.produtos)).catch((e) => setMsg({ ok: false, texto: (e as Error).message }));
	useEffect(() => {
		carregar();
	}, []);

	const baixo = (p: ProdutoEstoque) => p.estoque_milesimos !== null && p.estoque_milesimos <= (p.estoque_minimo_milesimos ?? 0);
	const resumo = useMemo(() => {
		const ps = produtos ?? [];
		const ctrl = ps.filter((p) => p.estoque_milesimos !== null);
		return {
			controlados: ctrl.length,
			baixo: ctrl.filter(baixo).length,
			valor: ctrl.reduce((a, p) => a + Math.max(p.estoque_milesimos!, 0) * (p.custo_cent ?? 0), 0) / 1000,
		};
	}, [produtos]);

	if (!produtos) return <p className="p-6 text-slate-500">{msg?.texto ?? "Carregando…"}</p>;
	const b = busca.trim().toLowerCase();
	const lista = produtos.filter(
		(p) =>
			(filtro === "todos" || (filtro === "controlados" ? p.estoque_milesimos !== null : baixo(p))) &&
			(!b || `${p.descricao} ${p.codigo ?? ""} ${p.ean ?? ""}`.toLowerCase().includes(b)),
	);
	// Grade: uma linha por modelo (a tabela tamanho × cor mostra todas as combinações dele)
	const todasDaGrade = new Map<string, ProdutoEstoque[]>();
	for (const p of produtos) if (p.grade_id) todasDaGrade.set(p.grade_id, [...(todasDaGrade.get(p.grade_id) ?? []), p]);
	const linhas: { p: ProdutoEstoque; grade: ProdutoEstoque[] | null }[] = [];
	const vistas = new Set<string>();
	for (const p of lista) {
		if (!p.grade_id) linhas.push({ p, grade: null });
		else if (!vistas.has(p.grade_id)) {
			vistas.add(p.grade_id);
			linhas.push({ p, grade: todasDaGrade.get(p.grade_id)! });
		}
	}
	const alternar = (id: string) => setAbertas((s) => { const n = new Set(s); if (n.has(id)) n.delete(id); else n.add(id); return n; });
	const soma = (vs: ProdutoEstoque[]) => vs.reduce((a, v) => a + (v.estoque_milesimos ?? 0), 0);

	return (
		<div className="h-full overflow-auto p-2 sm:p-4">
			<div className="mx-auto max-w-5xl space-y-4">
				<div className="flex flex-wrap items-end justify-between gap-3">
					<div>
						<h1 className="text-2xl font-bold">Estoque</h1>
						<p className="text-sm text-slate-500">Baixa automática a cada venda e devolução quando a venda é cancelada.</p>
					</div>
					<button onClick={() => setImportando(true)} className="rounded-xl bg-emerald-600 px-4 py-2.5 font-semibold text-white shadow-sm hover:bg-emerald-500">
						Importar XML da nota de compra
					</button>
				</div>

				<div className="flex gap-1 border-b border-slate-200">
					{(
						[
							["estoque", "Saldo e reposição"],
							["validade", "Validade"],
							...(grupo ? ([["transferencias", "Transferências entre lojas"]] as const) : []),
						] as const
					).map(([k, t]) => (
						<button key={k} onClick={() => setAba(k)} className={`-mb-px border-b-2 px-4 py-2 text-sm font-semibold ${aba === k ? "border-emerald-600 text-emerald-700" : "border-transparent text-slate-500 hover:text-slate-800"}`}>
							{t}
						</button>
					))}
				</div>

				{aba === "transferencias" ? (
					<Transferencias produtos={produtos} temNotas={temNotas} onMudouEstoque={carregar} />
				) : aba === "validade" ? (
					<Validade produtos={produtos} />
				) : (
				<>

				<div className="grid grid-cols-3 gap-2">
					<Cartao titulo="Produtos controlados" valor={String(resumo.controlados)} />
					<Cartao titulo="No mínimo ou abaixo" valor={String(resumo.baixo)} alerta={resumo.baixo > 0} onClick={() => setFiltro("baixo")} />
					<Cartao titulo="Valor em estoque (custo)" valor={brl(Math.round(resumo.valor))} />
				</div>

				{msg && <p className={`rounded-xl p-3 text-sm ${msg.ok ? "bg-emerald-50 text-emerald-800" : "bg-red-50 text-red-800"}`}>{msg.texto}</p>}

				<div className="flex flex-wrap items-center gap-2">
					<div className="flex rounded-xl bg-white p-1 ring-1 ring-slate-200">
						{(
							[
								["controlados", "Controlados"],
								["baixo", "Repor"],
								["todos", "Todos os produtos"],
							] as const
						).map(([k, t]) => (
							<button key={k} onClick={() => setFiltro(k)} className={`rounded-lg px-3 py-1.5 text-sm font-medium ${filtro === k ? "bg-slate-900 text-white" : "text-slate-600 hover:text-slate-900"}`}>
								{t}
							</button>
						))}
					</div>
					<input value={busca} onChange={(e) => setBusca(e.target.value)} placeholder="Buscar produto" className={`${campo} sm:w-64`} />
				</div>

				<div className="overflow-x-auto rounded-2xl bg-white ring-1 ring-slate-200">
					<table className="w-full min-w-[36rem] text-sm">
						<thead className="border-b border-slate-200 text-left text-xs uppercase tracking-wide text-slate-500">
							<tr>
								<th className="px-4 py-3">Produto</th>
								<th className="px-3 py-3 text-right">Estoque</th>
								<th className="px-3 py-3 text-right">Mínimo</th>
								<th className="hidden px-3 py-3 text-right sm:table-cell">Custo</th>
								<th className="px-4 py-3" />
							</tr>
						</thead>
						<tbody className="divide-y divide-slate-100">
							{linhas.map(({ p, grade }) =>
								grade ? (
									<GradeLinha
										key={p.grade_id}
										nome={p.grade_nome ?? p.descricao}
										vs={grade}
										aberta={abertas.has(p.grade_id!)}
										onAlternar={() => alternar(p.grade_id!)}
										onAjustar={setEditando}
										baixo={baixo}
										soma={soma}
									/>
								) : (
								<tr key={p.id} className={baixo(p) ? "bg-amber-50/60" : ""}>
									<td className="px-4 py-2.5">
										<div className="font-medium">{p.descricao}</div>
										<div className="text-xs text-slate-500">{[p.codigo, p.ean].filter(Boolean).join(" · ") || "—"}</div>
									</td>
									<td className={`px-3 py-2.5 text-right tabular-nums ${baixo(p) ? "font-bold text-amber-700" : "font-semibold"}`}>
										{p.estoque_milesimos === null ? <span className="font-normal text-slate-400">sem controle</span> : `${fmtQtd(p.estoque_milesimos, p.unidade)} ${p.unidade}`}
									</td>
									<td className="px-3 py-2.5 text-right tabular-nums text-slate-600">
										{p.estoque_minimo_milesimos !== null && p.estoque_milesimos !== null ? fmtQtd(p.estoque_minimo_milesimos, p.unidade) : "—"}
									</td>
									<td className="hidden px-3 py-2.5 text-right tabular-nums text-slate-600 sm:table-cell">{p.custo_cent !== null ? brl(p.custo_cent) : "—"}</td>
									<td className="px-4 py-2.5 text-right">
										<button onClick={() => setEditando(p)} className="rounded-lg bg-slate-100 px-3 py-1.5 font-medium hover:bg-slate-200">
											{p.estoque_milesimos === null ? "Controlar" : "Ajustar"}
										</button>
									</td>
								</tr>
								),
							)}
							{!linhas.length && (
								<tr>
									<td colSpan={5} className="px-4 py-10 text-center text-slate-500">
										{filtro === "controlados"
											? "Nenhum produto com controle de estoque. Importe uma nota de compra ou clique em “Todos os produtos” e em Controlar."
											: filtro === "baixo"
												? "Nenhum produto para repor."
												: "Nenhum produto encontrado."}
									</td>
								</tr>
							)}
						</tbody>
					</table>
				</div>
				</>
				)}
			</div>

			{editando && (
				<Ajuste
					p={editando}
					onFechar={() => setEditando(null)}
					onSalvo={(texto) => {
						setEditando(null);
						setMsg({ ok: true, texto });
						carregar();
					}}
				/>
			)}
			{importando && (
				<ImportarNfe
					produtos={produtos}
					onFechar={() => setImportando(false)}
					onImportado={(texto) => {
						setImportando(false);
						setFiltro("controlados");
						setMsg({ ok: true, texto });
						carregar();
					}}
				/>
			)}
		</div>
	);
}

/** Modelo com grade: uma linha com o total e, aberta, a tabela tamanho × cor (clique na casa para ajustar). */
function GradeLinha({ nome, vs, aberta, onAlternar, onAjustar, baixo, soma }: {
	nome: string; vs: ProdutoEstoque[]; aberta: boolean; onAlternar: () => void; onAjustar: (p: ProdutoEstoque) => void;
	baixo: (p: ProdutoEstoque) => boolean; soma: (vs: ProdutoEstoque[]) => number;
}) {
	const ctrl = vs.filter((v) => v.estoque_milesimos !== null);
	const nBaixo = ctrl.filter(baixo).length;
	const custos = [...new Set(vs.map((v) => v.custo_cent).filter((c): c is number => c !== null))];
	return (
		<>
			<tr className={nBaixo ? "bg-amber-50/60" : ""}>
				<td className="px-4 py-2.5">
					<div className="font-medium">
						{nome} <span className="ml-1 rounded-full bg-violet-100 px-2 py-0.5 text-xs font-normal text-violet-800">grade · {vs.length}</span>
					</div>
					<div className="text-xs text-slate-500">{[...new Set(vs.map((v) => v.grade_tam).filter(Boolean))].join(" ")} {[...new Set(vs.map((v) => v.grade_cor).filter(Boolean))].join(", ")}</div>
				</td>
				<td className="px-3 py-2.5 text-right font-semibold tabular-nums">
					{ctrl.length ? `${fmtQtd(soma(ctrl), "UN")} UN` : <span className="font-normal text-slate-400">sem controle</span>}
				</td>
				<td className={`px-3 py-2.5 text-right tabular-nums ${nBaixo ? "font-semibold text-amber-700" : "text-slate-600"}`}>{nBaixo ? `${nBaixo} para repor` : "—"}</td>
				<td className="hidden px-3 py-2.5 text-right tabular-nums text-slate-600 sm:table-cell">{custos.length === 1 ? brl(custos[0]) : custos.length ? "vários" : "—"}</td>
				<td className="px-4 py-2.5 text-right">
					<button onClick={onAlternar} className="rounded-lg bg-violet-50 px-3 py-1.5 font-medium text-violet-900 hover:bg-violet-100">{aberta ? "Fechar" : "Ver grade"}</button>
				</td>
			</tr>
			{aberta && (
				<tr>
					<td colSpan={5} className="bg-slate-50 px-4 py-3">
						<MatrizGrade
							celulas={vs.map((v) => ({
								tam: v.grade_tam ?? null, cor: v.grade_cor ?? null, ordem: v.grade_ordem ?? null,
								conteudo: v.estoque_milesimos === null ? <span className="text-xs text-slate-400">s/ controle</span> : fmtQtd(v.estoque_milesimos, "UN"),
								classe: baixo(v) ? "bg-amber-100 font-bold text-amber-900" : "bg-white font-semibold",
								titulo: `${v.descricao}${v.estoque_minimo_milesimos !== null ? ` · mínimo ${fmtQtd(v.estoque_minimo_milesimos, "UN")}` : ""} · clique para ajustar`,
								onClick: () => onAjustar(v),
							}))}
							rodape={{
								tam: (t) => fmtQtd(soma(vs.filter((v) => (v.grade_tam ?? "").toLowerCase() === t.toLowerCase())), "UN"),
								cor: (c) => fmtQtd(soma(vs.filter((v) => (v.grade_cor ?? "").toLowerCase() === c.toLowerCase())), "UN"),
							}}
						/>
						<p className="mt-1 text-xs text-slate-500">Clique num tamanho/cor para ajustar o estoque, o mínimo ou dar entrada. Em amarelo: no mínimo ou abaixo.</p>
					</td>
				</tr>
			)}
		</>
	);
}

function Cartao({ titulo, valor, alerta, onClick }: { titulo: string; valor: string; alerta?: boolean; onClick?: () => void }) {
	return (
		<button onClick={onClick} disabled={!onClick} className={`rounded-2xl p-3 text-left ring-1 sm:p-4 ${alerta ? "bg-amber-50 ring-amber-300" : "bg-white ring-slate-200"}`}>
			<div className="text-xs uppercase tracking-wide text-slate-500">{titulo}</div>
			<div className={`text-xl font-bold tabular-nums sm:text-2xl ${alerta ? "text-amber-700" : ""}`}>{valor}</div>
		</button>
	);
}

function Janela({ titulo, largo, onFechar, children }: { titulo: string; largo?: boolean; onFechar: () => void; children: React.ReactNode }) {
	useEffect(() => {
		const k = (e: KeyboardEvent) => e.key === "Escape" && onFechar();
		window.addEventListener("keydown", k);
		return () => window.removeEventListener("keydown", k);
	}, [onFechar]);
	return (
		<div className="fixed inset-0 z-30 grid place-items-center bg-slate-900/50 p-2 backdrop-blur-sm sm:p-4">
			<div className={`max-h-[calc(100dvh-1rem)] w-full overflow-y-auto rounded-3xl bg-white p-5 shadow-2xl sm:p-6 ${largo ? "max-w-5xl" : "max-w-lg"}`}>
				<div className="mb-4 flex items-center justify-between gap-2">
					<h2 className="text-xl font-semibold">{titulo}</h2>
					<button onClick={onFechar} aria-label="Fechar" className="grid size-9 place-items-center rounded-lg text-lg text-slate-400 hover:bg-slate-100 hover:text-slate-700">
						✕
					</button>
				</div>
				{children}
			</div>
		</div>
	);
}

function Ajuste({ p, onFechar, onSalvo }: { p: ProdutoEstoque; onFechar: () => void; onSalvo: (msg: string) => void }) {
	const controlado = p.estoque_milesimos !== null;
	const [saldo, setSaldo] = useState(controlado ? fmtQtd(p.estoque_milesimos!, p.unidade) : "");
	const [minimo, setMinimo] = useState(p.estoque_minimo_milesimos !== null ? fmtQtd(p.estoque_minimo_milesimos, p.unidade) : "");
	const [custo, setCusto] = useState(reais(p.custo_cent));
	const [motivo, setMotivo] = useState("");
	const [entrada, setEntrada] = useState("");
	const [validade, setValidade] = useState("");
	const [movs, setMovs] = useState<Movimento[] | null>(null);
	const [erro, setErro] = useState("");
	const [ocupado, setOcupado] = useState(false);

	useEffect(() => {
		if (controlado) api<{ movimentos: Movimento[] }>(`/estoque/${p.id}/movimentos`).then((r) => setMovs(r.movimentos)).catch(() => setMovs([]));
	}, [p.id, controlado]);

	async function enviar(acao: () => Promise<unknown>, texto: string) {
		setErro("");
		setOcupado(true);
		try {
			await acao();
			onSalvo(texto);
		} catch (e) {
			setErro((e as Error).message);
		} finally {
			setOcupado(false);
		}
	}

	function salvar() {
		const q = parseQtd(saldo);
		const m = minimo.trim() ? parseQtd(minimo) : null;
		const c = custo.trim() ? parseCent(custo) : null;
		if (!Number.isFinite(q) || q < 0) return setErro("Informe o saldo atual (ex.: 10 ou 2,350)");
		if (m !== null && (!Number.isFinite(m) || m < 0)) return setErro("Estoque mínimo inválido");
		if (c !== null && !Number.isFinite(c)) return setErro("Custo inválido");
		void enviar(
			() => api(`/estoque/${p.id}`, { method: "PUT", body: { controlar: true, quantidade: q, minimo: m, custoCent: c, motivo: motivo.trim() || undefined } }),
			`${p.descricao}: estoque ${fmtQtd(q, p.unidade)} ${p.unidade}`,
		);
	}

	function darEntrada() {
		const q = parseQtd(entrada);
		if (!Number.isFinite(q) || q <= 0) return setErro("Informe a quantidade que chegou");
		void enviar(
			() => api(`/estoque/${p.id}/entrada`, { method: "POST", body: { qtdMilesimos: q, motivo: motivo.trim() || undefined, validade: validade || null } }),
			`${p.descricao}: entrada de ${fmtQtd(q, p.unidade)} ${p.unidade}${validade ? `, validade ${validade.split("-").reverse().join("/")}` : ""}`,
		);
	}

	return (
		<Janela titulo={p.descricao} onFechar={onFechar}>
			<div className="space-y-3">
				<div className="grid grid-cols-3 gap-2">
					<label className="text-sm">
						<span className="text-slate-600">Saldo atual ({p.unidade})</span>
						<input autoFocus inputMode="decimal" value={saldo} onChange={(e) => setSaldo(e.target.value)} placeholder="0" className={campo} />
					</label>
					<label className="text-sm">
						<span className="text-slate-600">Mínimo</span>
						<input inputMode="decimal" value={minimo} onChange={(e) => setMinimo(e.target.value)} placeholder="opcional" className={campo} />
					</label>
					<label className="text-sm">
						<span className="text-slate-600">Custo (R$)</span>
						<input inputMode="decimal" value={custo} onChange={(e) => setCusto(e.target.value)} placeholder="opcional" className={campo} />
					</label>
				</div>
				<label className="block text-sm">
					<span className="text-slate-600">Motivo (opcional)</span>
					<input value={motivo} onChange={(e) => setMotivo(e.target.value)} placeholder="Ex.: inventário, quebra, vencido" className={campo} />
				</label>
				<button disabled={ocupado} onClick={salvar} className="w-full rounded-xl bg-slate-900 py-3 font-semibold text-white hover:bg-slate-800 disabled:opacity-50">
					{controlado ? "Salvar saldo e mínimo" : "Começar a controlar o estoque"}
				</button>

				{controlado && (
					<>
						<div className="flex items-end gap-2 rounded-xl bg-emerald-50 p-3">
							<label className="flex-1 text-sm">
								<span className="text-emerald-900">Chegou mercadoria sem nota? Somar ao estoque</span>
								<input inputMode="decimal" value={entrada} onChange={(e) => setEntrada(e.target.value)} placeholder={`quantidade em ${p.unidade}`} className={campo} />
							</label>
							<label className="w-40 text-sm">
								<span className="text-emerald-900">Validade (opcional)</span>
								<input type="date" value={validade} onChange={(e) => setValidade(e.target.value)} className={campo} />
							</label>
							<button disabled={ocupado} onClick={darEntrada} className="rounded-lg bg-emerald-600 px-4 py-2 font-semibold text-white hover:bg-emerald-500 disabled:opacity-50">
								Dar entrada
							</button>
						</div>
						<button
							disabled={ocupado}
							onClick={() => void enviar(() => api(`/estoque/${p.id}`, { method: "PUT", body: { controlar: false } }), `${p.descricao}: sem controle de estoque`)}
							className="text-sm text-slate-500 underline hover:text-slate-800"
						>
							Parar de controlar o estoque deste produto
						</button>
					</>
				)}
				{erro && <p className="rounded-lg bg-red-50 p-2 text-sm text-red-800">{erro}</p>}

				{movs && movs.length > 0 && (
					<div>
						<div className="mb-1 flex items-center justify-between gap-2">
							<h3 className="text-sm font-semibold text-slate-700">Últimos movimentos</h3>
							<button type="button" onClick={() => abrirKardex({ id: p.id, descricao: p.descricao, unidade: p.unidade })} className="text-sm font-medium text-emerald-700 hover:underline">
								Ver Kardex completo
							</button>
						</div>
						<ul className="max-h-56 divide-y divide-slate-100 overflow-y-auto rounded-xl text-sm ring-1 ring-slate-200">
							{movs.map((m, i) => (
								<li key={i} className="flex items-center justify-between gap-3 px-3 py-2">
									<span className="min-w-0">
										<span className="font-medium">{TIPO[m.tipo] ?? m.tipo}</span>
										<span className="block truncate text-xs text-slate-500">
											{new Date(m.criado_em).toLocaleString("pt-BR", { dateStyle: "short", timeStyle: "short" })}
											{m.motivo ? ` · ${m.motivo}` : ""}
											{m.usuario ? ` · ${m.usuario}` : ""}
										</span>
									</span>
									<span className={`shrink-0 font-semibold tabular-nums ${m.qtd_milesimos < 0 ? "text-red-700" : "text-emerald-700"}`}>
										{m.qtd_milesimos > 0 ? "+" : ""}
										{fmtQtd(m.qtd_milesimos, p.unidade)}
									</span>
								</li>
							))}
						</ul>
					</div>
				)}
			</div>
		</Janela>
	);
}

type Escolha = { produto: string; fator: string; descricao: string; preco: string; unidade: string; ncm: string; validade: string };

/** `xmlInicial`: XML já em mãos (nota buscada na SEFAZ em Compras); abre direto na conferência dos itens. */
export function ImportarNfe({ produtos, xmlInicial, onFechar, onImportado }: { produtos: ProdutoEstoque[]; xmlInicial?: string; onFechar: () => void; onImportado: (msg: string) => void }) {
	const [xml, setXml] = useState("");
	const [previa, setPrevia] = useState<Previa | null>(null);
	const [esc, setEsc] = useState<Record<number, Escolha>>({});
	const [pedidoId, setPedidoId] = useState("");
	const [erro, setErro] = useState("");
	const [ocupado, setOcupado] = useState(false);
	const arquivo = useRef<HTMLInputElement>(null);

	async function ler(f: File | string) {
		setErro("");
		setPrevia(null);
		setOcupado(true);
		try {
			const texto = typeof f === "string" ? f : await f.text();
			const p = await api<Previa>("/estoque/nfe/previa", { method: "POST", body: new Blob([texto], { type: "application/xml" }) });
			setXml(texto);
			setPrevia(p);
			setPedidoId(p.compras?.pedidos.length === 1 ? p.compras.pedidos[0].id : "");
			setEsc(
				Object.fromEntries(
					p.itens.map((i) => [
						i.n,
						{ produto: i.sugestao?.id ?? "novo", fator: String(i.fatorSugerido ?? 1), descricao: i.descricao.slice(0, 120), preco: "", unidade: i.unidadePdv, ncm: i.ncm, validade: i.validade ?? "" },
					]),
				),
			);
		} catch (e) {
			setErro((e as Error).message);
			if (arquivo.current) arquivo.current.value = "";
		} finally {
			setOcupado(false);
		}
	}

	useEffect(() => {
		if (!xmlInicial) return;
		const t = setTimeout(() => void ler(xmlInicial), 0); // fora do efeito (sem render em cascata)
		return () => clearTimeout(t);
	}, [xmlInicial]);

	const muda = (n: number, d: Partial<Escolha>) => setEsc((x) => ({ ...x, [n]: { ...x[n], ...d } }));

	async function importar() {
		if (!previa) return;
		setErro("");
		const itens = [];
		for (const i of previa.itens) {
			const e = esc[i.n];
			if (e.produto === "ignorar") {
				itens.push({ n: i.n, ignorar: true, fator: 1 });
				continue;
			}
			const fator = Number(e.fator);
			if (!Number.isInteger(fator) || fator < 1) return setErro(`Item ${i.n}: a quantidade por embalagem deve ser um número inteiro (1 se vende do mesmo jeito que compra)`);
			if (e.produto === "novo") {
				const preco = parseCent(e.preco);
				if (!Number.isFinite(preco) || preco <= 0) return setErro(`Item ${i.n} (${i.descricao}): informe o preço de venda do produto novo`);
				if (!/^\d{8}$/.test(e.ncm)) return setErro(`Item ${i.n}: NCM deve ter 8 dígitos`);
				itens.push({ n: i.n, fator, validade: e.validade || null, novo: { descricao: e.descricao.trim(), precoCent: preco, unidade: e.unidade, ncm: e.ncm, cest: i.cest, ean: fator === 1 ? i.ean : null } });
			} else itens.push({ n: i.n, fator, validade: e.validade || null, productId: e.produto });
		}
		setOcupado(true);
		try {
			const r = await api<{ itens: number; criados: number; divergencias?: unknown[]; precos?: unknown[]; pedidoNumero?: number | null }>("/estoque/nfe/importar", {
				method: "POST",
				body: { xml, itens, ...(pedidoId ? { pedidoId } : {}) },
			});
			const extras = [
				r.pedidoNumero ? (r.divergencias?.length ? `Conferência com o pedido ${r.pedidoNumero}: ${r.divergencias.length} diferença(s) (veja em Compras › Recebimentos).` : `Pedido ${r.pedidoNumero} conferido sem diferenças.`) : "",
				r.precos?.length ? `${r.precos.length} produto(s) ficaram com a margem baixa: preço novo sugerido em Compras › Preços.` : "",
			].filter(Boolean);
			onImportado(`NF-e ${previa.nfe.numero} de ${previa.nfe.fornecedor.nome}: entrada de ${r.itens} item(ns)${r.criados ? `, ${r.criados} produto(s) cadastrado(s)` : ""}.${extras.length ? ` ${extras.join(" ")}` : ""}`);
		} catch (e) {
			setErro((e as Error).message);
		} finally {
			setOcupado(false);
		}
	}

	return (
		<Janela titulo="Importar nota de compra (XML)" largo onFechar={onFechar}>
			{!previa ? (
				<div className="space-y-3">
					<p className="text-sm text-slate-600">
						Escolha o arquivo <strong>.xml</strong> da NF-e que o fornecedor enviou (por e-mail ou pelo portal dele). O PDV reconhece os produtos pelo código de barras, cadastra os
						novos e soma tudo ao estoque.
					</p>
					<input
						ref={arquivo}
						type="file"
						accept=".xml,text/xml,application/xml"
						disabled={ocupado}
						onChange={(e) => e.target.files?.[0] && ler(e.target.files[0])}
						className="block w-full text-sm file:mr-3 file:rounded-lg file:border-0 file:bg-slate-900 file:px-4 file:py-2 file:font-semibold file:text-white"
					/>
					{ocupado && <p className="text-sm text-slate-500">Lendo a nota…</p>}
				</div>
			) : (
				<div className="space-y-3">
					<div className="flex flex-wrap items-baseline justify-between gap-2 rounded-xl bg-slate-50 p-3 text-sm">
						<div>
							<div className="font-semibold">{previa.nfe.fornecedor.nome}</div>
							<div className="text-slate-500">
								NF-e {previa.nfe.numero} série {previa.nfe.serie}
								{previa.nfe.emissao ? ` · ${new Date(previa.nfe.emissao).toLocaleDateString("pt-BR")}` : ""} · {previa.itens.length} item(ns)
							</div>
						</div>
						<div className="text-lg font-bold tabular-nums">{brl(previa.nfe.totalCent)}</div>
					</div>
					{previa.jaImportadaEm && (
						<p className="rounded-lg bg-red-50 p-2 text-sm text-red-800">Esta nota já foi importada em {new Date(previa.jaImportadaEm).toLocaleString("pt-BR")}. Ela não pode entrar de novo.</p>
					)}
					{previa.outroDestinatario && <p className="rounded-lg bg-amber-50 p-2 text-sm text-amber-900">Atenção: esta nota foi emitida para outro CNPJ, não para esta loja.</p>}
					{previa.compras && (
						<div className="rounded-lg bg-sky-50 p-3 text-sm text-sky-950">
							{previa.compras.pedidos.length ? (
								<label className="flex flex-wrap items-center gap-2">
									<span className="font-semibold">Esta nota é do pedido de compra:</span>
									<select value={pedidoId} onChange={(e) => setPedidoId(e.target.value)} className="rounded-lg border border-sky-200 bg-white px-2 py-1">
										<option value="">Nenhum (compra sem pedido)</option>
										{previa.compras.pedidos.map((p) => (
											<option key={p.id} value={p.id}>Pedido {p.numero} · {p.itens.length} item(ns) pendente(s){p.previsao ? ` · previsto ${p.previsao.split("-").reverse().join("/")}` : ""}</option>
										))}
									</select>
									<span className="text-xs text-sky-800">O sistema confere o que chegou com o que foi pedido e dá baixa no pedido.</span>
								</label>
							) : (
								<p>{previa.compras.fornecedorId ? "Nenhum pedido em aberto com este fornecedor." : "Fornecedor novo: ele será cadastrado em Compras › Fornecedores ao importar."} Os custos entram pelo custo médio.</p>
							)}
						</div>
					)}

					<div className="overflow-x-auto rounded-xl ring-1 ring-slate-200">
						<table className="w-full min-w-[64rem] text-sm">
							<thead className="bg-slate-50 text-left text-xs uppercase tracking-wide text-slate-500">
								<tr>
									<th className="px-3 py-2">Item da nota</th>
									<th className="px-3 py-2">Produto no PDV</th>
									<th className="px-3 py-2" title="Quantas unidades do PDV vêm em 1 unidade da nota (caixa com 12 = 12)">
										Unid. por embalagem
									</th>
									<th className="px-3 py-2" title="Opcional. Vem preenchida quando o fornecedor informa na nota">Validade</th>
									<th className="px-3 py-2 text-right">Entra no estoque</th>
								</tr>
							</thead>
							<tbody className="divide-y divide-slate-100 align-top">
								{previa.itens.map((i) => {
									const e = esc[i.n];
									const fator = Math.max(Number(e.fator) || 1, 1);
									const un = e.produto === "novo" ? e.unidade : (produtos.find((p) => p.id === e.produto)?.unidade ?? i.unidadePdv);
									return (
										<tr key={i.n} className={e.produto === "ignorar" ? "opacity-50" : ""}>
											<td className="px-3 py-2">
												<div className="font-medium">{i.descricao}</div>
												<div className="text-xs text-slate-500">
													{fmtQtd(i.qtdMilesimos, i.unidade)} {i.unidade} × {brl(i.custoUnitCent)} · {i.ean ?? "sem código de barras"}
												</div>
											</td>
											<td className="px-3 py-2">
												<select value={e.produto} onChange={(ev) => muda(i.n, { produto: ev.target.value })} className={campo}>
													<option value="novo">➕ Cadastrar produto novo</option>
													<option value="ignorar">Não dar entrada deste item</option>
													<optgroup label="Produtos cadastrados">
														{produtos.map((p) => (
															<option key={p.id} value={p.id}>
																{p.descricao}
																{p.ean ? ` · ${p.ean}` : ""}
															</option>
														))}
													</optgroup>
												</select>
												{e.produto === "novo" && (
													<div className="mt-2 grid grid-cols-[1fr_6rem_5rem_6.5rem] gap-1.5">
														<input value={e.descricao} onChange={(ev) => muda(i.n, { descricao: ev.target.value })} placeholder="Descrição" className={campo} />
														<input inputMode="decimal" value={e.preco} onChange={(ev) => muda(i.n, { preco: ev.target.value })} placeholder="Preço R$" className={campo} />
														<select value={e.unidade} onChange={(ev) => muda(i.n, { unidade: ev.target.value })} className={campo}>
															{["UN", "KG", "CX", "LT", "MT", "PC"].map((u) => (
																<option key={u}>{u}</option>
															))}
														</select>
														<input value={e.ncm} onChange={(ev) => muda(i.n, { ncm: ev.target.value.replace(/\D/g, "").slice(0, 8) })} placeholder="NCM" className={campo} />
													</div>
												)}
											</td>
											<td className="px-3 py-2">
												<input inputMode="numeric" value={e.fator} onChange={(ev) => {
														const f = ev.target.value.replace(/\D/g, "");
														// vendido por unidade: caixa com 12 vira 12 UN no cadastro novo
														muda(i.n, Number(f) > 1 && e.unidade === "CX" ? { fator: f, unidade: "UN" } : { fator: f });
													}} className={`${campo} w-20`} />
											</td>
											<td className="px-3 py-2">
												{e.produto !== "ignorar" && <input type="date" value={e.validade} onChange={(ev) => muda(i.n, { validade: ev.target.value })} className={`${campo} w-36`} />}
												{i.lote && <div className="mt-0.5 text-xs text-slate-500">lote {i.lote}</div>}
											</td>
											<td className="px-3 py-2 text-right tabular-nums">
												{e.produto === "ignorar" ? (
													"—"
												) : (
													<>
														<div className="font-semibold">
															+{fmtQtd(i.qtdMilesimos * fator, un)} {un}
														</div>
														<div className="text-xs text-slate-500">custo {brl(Math.round(i.custoUnitCent / fator))}</div>
													</>
												)}
											</td>
										</tr>
									);
								})}
							</tbody>
						</table>
					</div>
					{erro && <p className="rounded-lg bg-red-50 p-2 text-sm text-red-800">{erro}</p>}
					<div className="flex flex-wrap justify-end gap-2">
						<button onClick={() => { setPrevia(null); setXml(""); }} className="rounded-xl px-4 py-2.5 font-medium text-slate-600 hover:bg-slate-100">
							Escolher outro arquivo
						</button>
						<button disabled={ocupado || !!previa.jaImportadaEm} onClick={importar} className="rounded-xl bg-emerald-600 px-5 py-2.5 font-semibold text-white hover:bg-emerald-500 disabled:opacity-40">
							{ocupado ? "Dando entrada…" : "Dar entrada no estoque"}
						</button>
					</div>
				</div>
			)}
			{!previa && erro && <p className="mt-3 rounded-lg bg-red-50 p-2 text-sm text-red-800">{erro}</p>}
		</Janela>
	);
}
