import { useCallback, useEffect, useMemo, useState } from "react";
import { api, brl, parseQtd, type Me, type Product } from "../lib/api";

/** Adicional Mesas e comandas: abrir comanda/mesa, lançar itens e acompanhar as abertas. Fecha no caixa (C + número). */

interface Resumo { id: string; numero: number; nome: string | null; status: "ABERTA" | "NO_CAIXA"; aberta_em: string; itens: number; total_cent: number }
interface Item { seq: number; product_id: string; descricao: string; unidade: string; qtd_milesimos: number; preco_cent: number; obs: string | null; user_id: string | null; user_nome: string | null; criado_em: string; cancelado_em: string | null; cancelado_por: string | null }
interface Detalhe { id: string; numero: number; nome: string | null; status: string; aberta_em: string; itens: Item[]; totalCent: number }
interface Novo { product: Product; qtd: number; obs: string }

const hora = (iso: string) => new Date(iso).toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit" });
const fmtQtd = (m: number, un: string) => (un === "UN" || un === "CX" || un === "PC" ? String(m / 1000) : (m / 1000).toFixed(3).replace(".", ","));

export default function Comandas({ me }: { me: Me }) {
	const gerente = me.user.papel === "GERENTE";
	const [lista, setLista] = useState<Resumo[] | null>(null);
	const [aberta, setAberta] = useState<Detalhe | null>(null);
	const [erro, setErro] = useState("");
	const [numero, setNumero] = useState("");
	const [nome, setNome] = useState("");

	const carregarLista = useCallback(() => {
		api<{ comandas: Resumo[] }>("/comandas")
			.then((r) => {
				setLista(r.comandas);
				setErro("");
			})
			.catch((e) => setErro(navigator.onLine ? (e as Error).message : "Sem internet: as comandas precisam de conexão."));
	}, []);
	useEffect(() => {
		carregarLista();
		const t = setInterval(carregarLista, 15_000); // outros aparelhos lançando
		return () => clearInterval(t);
	}, [carregarLista]);

	const abrir = async (id: string) => {
		try {
			setAberta(await api<Detalhe>(`/comandas/${id}`));
			setErro("");
		} catch (e) {
			setErro((e as Error).message);
		}
	};

	const nova = async () => {
		const n = Number(numero.replace(/\D/g, ""));
		if (!n) return setErro("Informe o número da comanda ou da mesa");
		const ja = lista?.find((c) => c.numero === n);
		if (ja) {
			setNumero("");
			return abrir(ja.id);
		}
		try {
			const d = await api<Detalhe>("/comandas", { method: "POST", body: JSON.stringify({ numero: n, nome: nome.trim() || null }) });
			setNumero("");
			setNome("");
			setAberta(d);
			carregarLista();
		} catch (e) {
			setErro((e as Error).message);
		}
	};

	if (aberta)
		return (
			<DetalheComanda
				me={me}
				gerente={gerente}
				inicial={aberta}
				onVoltar={() => {
					setAberta(null);
					carregarLista();
				}}
			/>
		);

	return (
		<div className="mx-auto max-w-5xl space-y-4 p-3 sm:p-6">
			<div className="flex flex-wrap items-end justify-between gap-3">
				<div>
					<h1 className="text-2xl font-bold">Mesas e comandas</h1>
					<p className="text-sm text-slate-500">Lance os pedidos aqui. Para receber, no caixa digite C e o número (ex.: C12) e tecle Enter.</p>
				</div>
			</div>

			<form
				onSubmit={(e) => {
					e.preventDefault();
					void nova();
				}}
				className="flex flex-wrap items-end gap-2 rounded-2xl bg-white p-4 shadow-sm ring-1 ring-slate-200"
			>
				<label className="block">
					<span className="text-xs font-medium text-slate-500">Nº da comanda ou mesa</span>
					<input
						autoFocus
						inputMode="numeric"
						value={numero}
						onChange={(e) => setNumero(e.target.value)}
						className="mt-1 block w-36 rounded-xl border border-slate-300 px-3 py-2.5 text-lg tabular-nums"
					/>
				</label>
				<label className="block min-w-0 flex-1">
					<span className="text-xs font-medium text-slate-500">Nome (opcional)</span>
					<input value={nome} maxLength={60} onChange={(e) => setNome(e.target.value)} placeholder="Ex.: Varanda, João" className="mt-1 block w-full rounded-xl border border-slate-300 px-3 py-2.5" />
				</label>
				<button className="rounded-xl bg-emerald-600 px-5 py-2.5 font-semibold text-white hover:bg-emerald-500">Abrir / lançar</button>
			</form>

			{erro && <p className="rounded-xl bg-red-50 p-3 text-sm text-red-800">{erro}</p>}

			{lista === null ? (
				<p className="text-slate-400">Carregando…</p>
			) : lista.length === 0 ? (
				<p className="rounded-2xl bg-white p-8 text-center text-slate-400 ring-1 ring-slate-200">Nenhuma comanda aberta.</p>
			) : (
				<>
					<p className="text-sm text-slate-500">
						{lista.length} aberta{lista.length === 1 ? "" : "s"} · total {brl(lista.reduce((a, c) => a + c.total_cent, 0))}
					</p>
					<div className="grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-5">
						{lista.map((c) => (
							<button
								key={c.id}
								onClick={() => void abrir(c.id)}
								className={`rounded-2xl p-3 text-left shadow-sm ring-1 transition hover:-translate-y-0.5 ${
									c.status === "NO_CAIXA" ? "bg-amber-50 ring-amber-300" : "bg-white ring-slate-200 hover:ring-emerald-400"
								}`}
							>
								<div className="flex items-baseline justify-between gap-2">
									<span className="text-2xl font-bold tabular-nums">{c.numero}</span>
									<span className="text-xs text-slate-400">{hora(c.aberta_em)}</span>
								</div>
								{c.nome && <div className="truncate text-sm text-slate-600">{c.nome}</div>}
								<div className="mt-1 font-semibold tabular-nums text-emerald-700">{brl(c.total_cent)}</div>
								<div className="text-xs text-slate-400">
									{c.itens} {c.itens === 1 ? "item" : "itens"}
									{c.status === "NO_CAIXA" && <span className="ml-1 font-medium text-amber-700">· no caixa</span>}
								</div>
							</button>
						))}
					</div>
				</>
			)}
		</div>
	);
}

function DetalheComanda({ me, gerente, inicial, onVoltar }: { me: Me; gerente: boolean; inicial: Detalhe; onVoltar: () => void }) {
	const [d, setD] = useState(inicial);
	const [produtos, setProdutos] = useState<Product[]>([]);
	const [busca, setBusca] = useState("");
	const [novos, setNovos] = useState<Novo[]>([]);
	const [erro, setErro] = useState("");
	const [ocupado, setOcupado] = useState(false);
	const [editando, setEditando] = useState(false);
	const [numero, setNumero] = useState(String(inicial.numero));
	const [nome, setNome] = useState(inicial.nome ?? "");

	useEffect(() => {
		api<{ products: Product[] }>("/products?since=")
			.then((r) => setProdutos(r.products.filter((p) => p.ativo)))
			.catch(() => setErro("Não consegui carregar os produtos"));
	}, []);

	const sugestoes = useMemo(() => {
		const t = busca.trim().toLowerCase();
		if (!t) return produtos.filter((p) => p.favorito).slice(0, 12);
		return produtos.filter((p) => p.descricao.toLowerCase().includes(t) || p.codigo === t || p.ean === t).slice(0, 12);
	}, [busca, produtos]);

	const noCaixa = d.status === "NO_CAIXA";
	const encerrada = d.status === "FECHADA" || d.status === "CANCELADA";
	const ativos = d.itens.filter((i) => !i.cancelado_em);
	const totalNovos = novos.reduce((a, n) => a + Math.round((n.product.preco_cent * n.qtd) / 1000), 0);

	const executar = async (fn: () => Promise<Detalhe | void>) => {
		setOcupado(true);
		setErro("");
		try {
			const r = await fn();
			if (r) setD(r);
		} catch (e) {
			setErro((e as Error).message);
		} finally {
			setOcupado(false);
		}
	};

	const incluir = (p: Product) => {
		setNovos((n) => {
			const i = n.findIndex((x) => x.product.id === p.id && !x.obs);
			if (i >= 0 && ["UN", "CX", "PC"].includes(p.unidade)) return n.map((x, k) => (k === i ? { ...x, qtd: x.qtd + 1000 } : x));
			return [...n, { product: p, qtd: 1000, obs: "" }];
		});
		setBusca("");
	};

	const enviar = () =>
		executar(async () => {
			const r = await api<Detalhe>(`/comandas/${d.id}/itens`, {
				method: "POST",
				body: JSON.stringify({ itens: novos.map((n) => ({ productId: n.product.id, qtdMilesimos: n.qtd, obs: n.obs.trim() || null })) }),
			});
			setNovos([]);
			return r;
		});

	return (
		<div className="mx-auto max-w-5xl space-y-4 p-3 sm:p-6">
			<div className="flex flex-wrap items-center justify-between gap-3">
				<button onClick={onVoltar} className="rounded-xl px-3 py-2 text-sm font-medium text-slate-600 ring-1 ring-slate-300 hover:bg-slate-50">
					← Comandas
				</button>
				<div className="text-right">
					<div className="text-2xl font-bold">
						Comanda {d.numero}
						{d.nome && <span className="ml-2 text-lg font-normal text-slate-500">{d.nome}</span>}
					</div>
					<div className="text-sm text-slate-500">Aberta às {hora(d.aberta_em)} · total {brl(d.totalCent)}</div>
				</div>
			</div>

			{noCaixa && (
				<div className="flex flex-wrap items-center justify-between gap-2 rounded-xl bg-amber-50 p-3 text-sm text-amber-900 ring-1 ring-amber-200">
					<span>Esta comanda está no caixa para ser fechada. Para lançar mais itens, o caixa precisa devolvê-la (Esc).</span>
					{gerente && (
						<button
							disabled={ocupado}
							onClick={() =>
								executar(async () => {
									await api(`/comandas/${d.id}/reabrir`, { method: "POST" });
									return api<Detalhe>(`/comandas/${d.id}`);
								})
							}
							className="rounded-lg bg-white px-3 py-1.5 font-medium ring-1 ring-amber-300 hover:bg-amber-100"
						>
							Trazer de volta
						</button>
					)}
				</div>
			)}
			{encerrada && <p className="rounded-xl bg-slate-100 p-3 text-sm text-slate-600">Comanda {d.status === "FECHADA" ? "fechada no caixa" : "cancelada"}.</p>}
			{erro && <p className="rounded-xl bg-red-50 p-3 text-sm text-red-800">{erro}</p>}

			<div className="grid gap-4 lg:grid-cols-2">
				{/* Lançar */}
				{!noCaixa && !encerrada && (
					<section className="space-y-3 rounded-2xl bg-white p-4 shadow-sm ring-1 ring-slate-200">
						<h2 className="font-semibold">Lançar itens</h2>
						<input
							value={busca}
							onChange={(e) => setBusca(e.target.value)}
							onKeyDown={(e) => {
								if (e.key === "Enter" && sugestoes.length === 1) incluir(sugestoes[0]);
							}}
							placeholder="Nome ou código do produto"
							className="block w-full rounded-xl border border-slate-300 px-3 py-2.5"
						/>
						<div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
							{sugestoes.map((p) => (
								<button key={p.id} onClick={() => incluir(p)} className="rounded-xl bg-slate-50 px-3 py-2 text-left ring-1 ring-slate-200 hover:ring-emerald-400">
									<span className="block truncate text-sm font-medium">{p.descricao}</span>
									<span className="text-xs text-emerald-700 tabular-nums">{brl(p.preco_cent)}</span>
								</button>
							))}
							{!sugestoes.length && <p className="col-span-full text-sm text-slate-400">{busca ? "Nenhum produto encontrado" : "Digite para buscar (os favoritos aparecem aqui)"}</p>}
						</div>

						{novos.length > 0 && (
							<div className="space-y-2 border-t border-slate-100 pt-3">
								{novos.map((n, k) => (
									<div key={k} className="rounded-xl bg-emerald-50/60 p-2 ring-1 ring-emerald-100">
										<div className="flex items-center gap-2">
											<span className="min-w-0 flex-1 truncate font-medium">{n.product.descricao}</span>
											<input
												aria-label="Quantidade"
												inputMode="decimal"
												defaultValue={fmtQtd(n.qtd, n.product.unidade)}
												onBlur={(e) => {
													const q = parseQtd(e.target.value);
													if (q > 0) setNovos((v) => v.map((x, i) => (i === k ? { ...x, qtd: q } : x)));
												}}
												key={n.qtd}
												className="w-20 rounded-lg border border-slate-300 px-2 py-1 text-right tabular-nums"
											/>
											<span className="text-xs text-slate-500">{n.product.unidade}</span>
											<button aria-label="Tirar" onClick={() => setNovos((v) => v.filter((_, i) => i !== k))} className="rounded-lg px-2 py-1 text-slate-400 hover:bg-red-50 hover:text-red-600">
												✕
											</button>
										</div>
										<input
											value={n.obs}
											maxLength={120}
											onChange={(e) => setNovos((v) => v.map((x, i) => (i === k ? { ...x, obs: e.target.value } : x)))}
											placeholder="Observação (ex.: sem cebola)"
											className="mt-1.5 block w-full rounded-lg border border-slate-200 bg-white px-2 py-1 text-sm"
										/>
									</div>
								))}
								<button disabled={ocupado} onClick={() => void enviar()} className="w-full rounded-xl bg-emerald-600 py-3 font-semibold text-white hover:bg-emerald-500 disabled:opacity-50">
									Lançar {novos.length} {novos.length === 1 ? "item" : "itens"} · {brl(totalNovos)}
								</button>
							</div>
						)}
					</section>
				)}

				{/* O que já foi lançado */}
				<section className="rounded-2xl bg-white p-4 shadow-sm ring-1 ring-slate-200">
					<h2 className="mb-2 font-semibold">Consumo ({ativos.length})</h2>
					{d.itens.length === 0 && <p className="text-sm text-slate-400">Nada lançado ainda.</p>}
					<ul className="divide-y divide-slate-100">
						{d.itens.map((i) => {
							const podeTirar = !noCaixa && !encerrada && !i.cancelado_em && (gerente || i.user_id === me.user.id);
							return (
								<li key={i.seq} className={`flex items-start gap-2 py-2 ${i.cancelado_em ? "text-slate-400 line-through" : ""}`}>
									<div className="min-w-0 flex-1">
										<div className="truncate">
											{fmtQtd(i.qtd_milesimos, i.unidade)} × {i.descricao}
										</div>
										{i.obs && <div className="text-xs text-amber-700 no-underline">{i.obs}</div>}
										<div className="text-xs text-slate-400">
											{hora(i.criado_em)} · {i.user_nome ?? ""}
											{i.cancelado_em && ` · tirado por ${i.cancelado_por ?? ""}`}
										</div>
									</div>
									<span className="tabular-nums">{brl(Math.round((i.preco_cent * i.qtd_milesimos) / 1000))}</span>
									{podeTirar && (
										<button
											disabled={ocupado}
											aria-label="Tirar item"
											title="Tirar item"
											onClick={() => confirm(`Tirar "${i.descricao}" da comanda?`) && void executar(() => api<Detalhe>(`/comandas/${d.id}/itens/${i.seq}`, { method: "DELETE" }))}
											className="rounded-lg px-2 text-slate-400 hover:bg-red-50 hover:text-red-600"
										>
											✕
										</button>
									)}
								</li>
							);
						})}
					</ul>
					<div className="mt-2 flex justify-between border-t border-slate-200 pt-2 text-lg font-bold">
						<span>Total</span>
						<span className="tabular-nums">{brl(d.totalCent)}</span>
					</div>
					{!encerrada && <p className="mt-1 text-xs text-slate-500">Para receber: no caixa, digite C{d.numero} e tecle Enter.</p>}
				</section>
			</div>

			{!noCaixa && !encerrada && (
				<section className="flex flex-wrap items-end gap-2 rounded-2xl bg-white p-4 shadow-sm ring-1 ring-slate-200">
					{editando ? (
						<>
							<label className="block">
								<span className="text-xs text-slate-500">Número</span>
								<input inputMode="numeric" value={numero} onChange={(e) => setNumero(e.target.value)} className="mt-1 block w-28 rounded-lg border border-slate-300 px-2 py-2" />
							</label>
							<label className="block min-w-0 flex-1">
								<span className="text-xs text-slate-500">Nome</span>
								<input value={nome} maxLength={60} onChange={(e) => setNome(e.target.value)} className="mt-1 block w-full rounded-lg border border-slate-300 px-2 py-2" />
							</label>
							<button
								disabled={ocupado}
								onClick={() =>
									void executar(async () => {
										const r = await api<Detalhe>(`/comandas/${d.id}`, { method: "PUT", body: JSON.stringify({ numero: Number(numero.replace(/\D/g, "")), nome: nome.trim() || null }) });
										setEditando(false);
										return r;
									})
								}
								className="rounded-lg bg-emerald-600 px-4 py-2 font-medium text-white"
							>
								Salvar
							</button>
							<button onClick={() => setEditando(false)} className="rounded-lg px-3 py-2 text-slate-600 ring-1 ring-slate-300">
								Voltar
							</button>
						</>
					) : (
						<>
							<button onClick={() => setEditando(true)} className="rounded-lg px-3 py-2 text-sm font-medium text-slate-700 ring-1 ring-slate-300 hover:bg-slate-50">
								Mudar número ou nome
							</button>
							{gerente && (
								<button
									disabled={ocupado}
									onClick={() => {
										const motivo = prompt(`Cancelar a comanda ${d.numero} inteira? Informe o motivo:`);
										if (motivo && motivo.trim().length >= 3)
											void executar(async () => {
												await api(`/comandas/${d.id}/cancelar`, { method: "POST", body: JSON.stringify({ motivo }) });
												onVoltar();
											});
									}}
									className="rounded-lg px-3 py-2 text-sm font-medium text-red-700 ring-1 ring-red-200 hover:bg-red-50"
								>
									Cancelar comanda
								</button>
							)}
						</>
					)}
				</section>
			)}
		</div>
	);
}
