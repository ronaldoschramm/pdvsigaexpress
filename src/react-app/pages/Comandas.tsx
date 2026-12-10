import { useCallback, useEffect, useMemo, useState } from "react";
import { api, brl, parseQtd, type Me, type Product } from "../lib/api";
import { emAberto, pctServico, servicoDe, type ServicoLoja } from "../lib/comandas";

/** Adicional Mesas e comandas: abrir comanda/mesa, lançar itens e acompanhar as abertas. Fecha no caixa (C + número). */

interface Resumo { id: string; numero: number; nome: string | null; status: "ABERTA" | "NO_CAIXA"; aberta_em: string; itens: number; total_cent: number; prontos?: number }
interface Item { seq: number; product_id: string; descricao: string; unidade: string; qtd_milesimos: number; preco_cent: number; obs: string | null; user_id: string | null; user_nome: string | null; criado_em: string; cancelado_em: string | null; cancelado_por: string | null; pago_milesimos?: number; preparo?: string | null; pronto_em?: string | null; entregue_em?: string | null }
interface Detalhe { id: string; numero: number; nome: string | null; status: string; aberta_em: string; itens: Item[]; totalCent: number; pagoCent?: number; servico?: ServicoLoja | null }
interface Novo { product: Product; qtd: number; obs: string }

const hora = (iso: string) => new Date(iso).toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit" });
const fmtQtd = (m: number, un: string) => (un === "UN" || un === "CX" || un === "PC" ? (m / 1000).toLocaleString("pt-BR", { maximumFractionDigits: 3 }) : (m / 1000).toFixed(3).replace(".", ","));

export default function Comandas({ me }: { me: Me }) {
	const gerente = me.user.papel === "GERENTE";
	const [lista, setLista] = useState<Resumo[] | null>(null);
	const [aberta, setAberta] = useState<Detalhe | null>(null);
	const [erro, setErro] = useState("");
	const [numero, setNumero] = useState("");
	const [nome, setNome] = useState("");
	const [config, setConfig] = useState<"servico" | "cozinha" | null>(null);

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
			const d = await api<Detalhe>("/comandas", { method: "POST", body: { numero: n, nome: nome.trim() || null } });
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
				{gerente && (
					<span className="flex gap-2">
						{(["cozinha", "servico"] as const).map((k) => (
							<button
								key={k}
								onClick={() => setConfig((v) => (v === k ? null : k))}
								className={`rounded-xl px-3 py-2 text-sm font-medium ring-1 ${config === k ? "bg-slate-900 text-white ring-slate-900" : "text-slate-600 ring-slate-300 hover:bg-slate-50"}`}
							>
								{k === "cozinha" ? "Tela da cozinha" : "Taxa de serviço"}
							</button>
						))}
					</span>
				)}
			</div>
			{gerente && config === "servico" && <TaxaServico />}
			{gerente && config === "cozinha" && <ConfigCozinha />}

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
								{(c.prontos ?? 0) > 0 && <div className="mt-1 inline-block rounded-full bg-emerald-600 px-2 py-0.5 text-xs font-bold text-white">PRONTO: {c.prontos}</div>}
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
		if (!t) return produtos.filter((p) => p.favorito && !p.servico).slice(0, 12);
		return produtos.filter((p) => !p.servico).filter((p) => p.descricao.toLowerCase().includes(t) || p.codigo === t || p.ean === t).slice(0, 12);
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
				body: { itens: novos.map((n) => ({ productId: n.product.id, qtdMilesimos: n.qtd, obs: n.obs.trim() || null })) },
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
							const pago = i.pago_milesimos ?? 0;
							const podeTirar = !noCaixa && !encerrada && !i.cancelado_em && !pago && (gerente || i.user_id === me.user.id);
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
											{!i.cancelado_em && i.preparo && (
												<span className={`ml-1 rounded-full px-1.5 font-medium ${i.entregue_em ? "bg-slate-100 text-slate-500" : i.pronto_em ? "bg-emerald-600 text-white" : "bg-amber-100 text-amber-800"}`}>
													{i.entregue_em ? "entregue" : i.pronto_em ? "PRONTO" : i.preparo === "BAR" ? "no bar" : "na cozinha"}
												</span>
											)}
											{!i.cancelado_em && pago > 0 && (
												<span className="ml-1 rounded-full bg-emerald-100 px-1.5 font-medium text-emerald-800">
													{emAberto(i) === 0 ? "pago" : `pago ${fmtQtd(pago, i.unidade)} de ${fmtQtd(i.qtd_milesimos, i.unidade)}`}
												</span>
											)}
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
					{d.itens.some((i) => !i.cancelado_em && i.pronto_em && !i.entregue_em) && (
						<button
							disabled={ocupado}
							onClick={() => void executar(() => api<Detalhe>(`/comandas/${d.id}/entregue`, { method: "POST", body: {} }))}
							className="mt-2 w-full rounded-xl bg-emerald-600 py-2.5 font-semibold text-white hover:bg-emerald-500 disabled:opacity-50"
						>
							Levei à mesa o que está pronto
						</button>
					)}
					<div className="mt-2 space-y-0.5 border-t border-slate-200 pt-2 text-sm">
						{(d.pagoCent ?? 0) > 0 && (
							<div className="flex justify-between text-emerald-700">
								<span>Já pago (parte da conta)</span>
								<span className="tabular-nums">{brl(d.pagoCent!)}</span>
							</div>
						)}
						{d.servico && (
							<>
								<div className="flex justify-between text-slate-600">
									<span>Consumo{(d.pagoCent ?? 0) > 0 ? " em aberto" : ""}</span>
									<span className="tabular-nums">{brl(d.totalCent)}</span>
								</div>
								<div className="flex justify-between text-slate-600">
									<span>Serviço {pctServico(d.servico.bp)}% (opcional para o cliente)</span>
									<span className="tabular-nums">{brl(servicoDe(d.totalCent, d.servico.bp))}</span>
								</div>
							</>
						)}
					</div>
					<div className="mt-1 flex justify-between text-lg font-bold">
						<span>{(d.pagoCent ?? 0) > 0 ? "Falta pagar" : "Total"}</span>
						<span className="tabular-nums">{brl(d.totalCent + (d.servico ? servicoDe(d.totalCent, d.servico.bp) : 0))}</span>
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
										const r = await api<Detalhe>(`/comandas/${d.id}`, { method: "PUT", body: { numero: Number(numero.replace(/\D/g, "")), nome: nome.trim() || null } });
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
												await api(`/comandas/${d.id}/cancelar`, { method: "POST", body: { motivo } });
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

/** Gerente: liga a taxa de serviço (o item "Taxa de serviço" sai na venda) e vê o total e o repasse por garçom. */
function TaxaServico() {
	const [cfg, setCfg] = useState<{ servicoBp: number | null; servicoProductId: string | null; ncm: string | null } | null>(null);
	const [pct, setPct] = useState("10");
	const [ncm, setNcm] = useState("");
	const [msg, setMsg] = useState<{ ok: boolean; texto: string } | null>(null);
	const hoje = new Date(Date.now() - 3 * 3600e3).toISOString().slice(0, 10);
	const [de, setDe] = useState(hoje.slice(0, 8) + "01");
	const [ate, setAte] = useState(hoje);
	const [rel, setRel] = useState<{ servicoCent: number; contas: number; semTaxa: number; porPessoa: { nome: string; servicoCent: number; vendidoCent: number }[] } | null>(null);
	useEffect(() => {
		api<{ servicoBp: number | null; servicoProductId: string | null; ncm: string | null }>("/comandas/config").then((r) => {
			setCfg(r);
			if (r.servicoBp) setPct(pctServico(r.servicoBp));
			if (r.ncm && r.ncm !== "00000000") setNcm(r.ncm);
		});
	}, []);
	const relatorio = useCallback(() => {
		api<NonNullable<typeof rel>>(`/comandas/servico?de=${de}&ate=${ate}`).then(setRel).catch((e) => setMsg({ ok: false, texto: (e as Error).message }));
	}, [de, ate]);
	useEffect(relatorio, [relatorio]);
	async function salvar(ligar: boolean) {
		const n = Number(pct.replace(",", "."));
		if (ligar && !(n >= 1 && n <= 20)) return setMsg({ ok: false, texto: "A taxa deve ficar entre 1% e 20%" });
		const ncmLimpo = ncm.replace(/\D/g, "");
		if (ncmLimpo && ncmLimpo.length !== 8) return setMsg({ ok: false, texto: "O NCM tem 8 dígitos" });
		try {
			await api("/comandas/config", { method: "PUT", body: { servicoBp: ligar ? Math.round(n * 100) : null, ncm: ncmLimpo || null } });
			setCfg(await api("/comandas/config"));
			setMsg({ ok: true, texto: ligar ? `Taxa de serviço de ${pctServico(Math.round(n * 100))}% ligada. Ela entra sozinha na conta das comandas.` : "Taxa de serviço desligada." });
		} catch (e) {
			setMsg({ ok: false, texto: (e as Error).message });
		}
	}
	if (!cfg) return <p className="text-sm text-slate-400">Carregando…</p>;
	return (
		<section className="space-y-3 rounded-2xl bg-white p-4 shadow-sm ring-1 ring-slate-200">
			<h2 className="font-semibold">Taxa de serviço</h2>
			<div className="flex flex-wrap items-end gap-2">
				<label className="block">
					<span className="text-xs text-slate-500">Percentual</span>
					<span className="mt-1 flex items-center gap-1">
						<input inputMode="decimal" value={pct} onChange={(e) => setPct(e.target.value)} className="w-20 rounded-lg border border-slate-300 px-2 py-2 text-right" />%
					</span>
				</label>
				<label className="block">
					<span className="text-xs text-slate-500">NCM na NFC-e (o contador indica)</span>
					<input inputMode="numeric" value={ncm} onChange={(e) => setNcm(e.target.value)} placeholder="8 dígitos" className="mt-1 block w-32 rounded-lg border border-slate-300 px-2 py-2" />
				</label>
				<button onClick={() => void salvar(true)} className="rounded-xl bg-emerald-600 px-4 py-2 font-semibold text-white hover:bg-emerald-500">{cfg.servicoBp ? "Salvar" : "Ligar a taxa"}</button>
				{cfg.servicoBp && <button onClick={() => void salvar(false)} className="rounded-xl px-4 py-2 font-medium text-slate-600 ring-1 ring-slate-300 hover:bg-slate-50">Desligar</button>}
				<span className={`ml-auto rounded-full px-3 py-1 text-sm font-medium ${cfg.servicoBp ? "bg-emerald-100 text-emerald-800" : "bg-slate-100 text-slate-600"}`}>
					{cfg.servicoBp ? `Ligada: ${pctServico(cfg.servicoBp)}%` : "Desligada"}
				</span>
			</div>
			{msg && <p className={`rounded-lg p-2 text-sm ${msg.ok ? "bg-emerald-50 text-emerald-800" : "bg-red-50 text-red-800"}`}>{msg.texto}</p>}
			<p className="text-xs text-slate-500">
				A taxa é calculada sobre o consumo (já com descontos) e sai na venda e na NFC-e como o item "Taxa de serviço". O cliente pode recusar: no caixa, "Tirar o serviço".
			</p>
			{cfg.servicoBp && (
				<p className="rounded-lg bg-amber-50 p-2 text-xs text-amber-900">
					{!cfg.ncm || cfg.ncm === "00000000"
						? "Sem o NCM, a taxa funciona na venda gerencial (F8), mas a NFC-e com a taxa fica bloqueada no caixa (a SEFAZ recusaria). "
						: ""}
					A taxa de serviço não é mercadoria: peça ao seu contador o NCM e o perfil fiscal (CFOP e tributação) do item "Taxa de serviço" (o perfil fica em Produtos) e teste antes em homologação.
				</p>
			)}
			<div className="border-t border-slate-100 pt-3">
				<div className="flex flex-wrap items-end gap-2 text-sm">
					<span className="font-semibold">Relatório</span>
					<input type="date" value={de} onChange={(e) => setDe(e.target.value)} className="rounded-lg border border-slate-300 px-2 py-1" />
					a
					<input type="date" value={ate} onChange={(e) => setAte(e.target.value)} className="rounded-lg border border-slate-300 px-2 py-1" />
				</div>
				{rel && (
					<div className="mt-2 text-sm">
						<p>
							Taxa recebida: <b>{brl(rel.servicoCent)}</b> em {rel.contas} conta(s)
							{rel.semTaxa > 0 && <span className="text-slate-500"> · {rel.semTaxa} sem a taxa (o cliente recusou)</span>}
						</p>
						{rel.porPessoa.length > 0 && (
							<table className="mt-2 w-full">
								<thead className="text-left text-xs text-slate-500">
									<tr><th className="py-1">Quem lançou</th><th className="text-right">Vendido</th><th className="text-right">Parte da taxa</th></tr>
								</thead>
								<tbody>
									{rel.porPessoa.map((p) => (
										<tr key={p.nome} className="border-t border-slate-100">
											<td className="py-1">{p.nome}</td>
											<td className="text-right tabular-nums">{brl(p.vendidoCent)}</td>
											<td className="text-right font-semibold tabular-nums">{brl(p.servicoCent)}</td>
										</tr>
									))}
								</tbody>
							</table>
						)}
						<p className="mt-1 text-xs text-slate-500">A taxa de cada conta é repartida pelo valor que cada pessoa lançou na comanda.</p>
					</div>
				)}
			</div>
		</section>
	);
}

const SETOR_NOME = { TUDO: "Cozinha e bar", COZINHA: "Só cozinha", BAR: "Só bar" } as const;
const haQuanto = (iso: string | null) => {
	if (!iso) return "nunca";
	const m = Math.floor((Date.now() - Date.parse(iso)) / 60_000);
	return m < 2 ? "agora" : m < 60 ? `há ${m} min` : m < 1440 ? `há ${Math.floor(m / 60)} h` : `há ${Math.floor(m / 1440)} dia(s)`;
};

/** Gerente: liga aparelhos da cozinha por código, escolhe o que vai para a tela, as cores e vê o tempo de preparo. */
function ConfigCozinha() {
	type Aparelho = { id: string; nome: string; setor: keyof typeof SETOR_NOME; criado_em: string; visto_em: string | null };
	const [cfg, setCfg] = useState<{ amareloMin: number; vermelhoMin: number; aparelhos: Aparelho[]; produtosNaTela: number } | null>(null);
	const [msg, setMsg] = useState<{ ok: boolean; texto: string } | null>(null);
	const [nomeAp, setNomeAp] = useState("Cozinha");
	const [setorAp, setSetorAp] = useState<keyof typeof SETOR_NOME>("TUDO");
	const [codigo, setCodigo] = useState<{ codigo: string; expiraEm: string } | null>(null);
	const [amarelo, setAmarelo] = useState("10");
	const [vermelho, setVermelho] = useState("20");
	const [produtos, setProdutos] = useState<{ id: string; codigo: string | null; descricao: string; preparo: string | null }[] | null>(null);
	const [busca, setBusca] = useState("");
	const [marcados, setMarcados] = useState<Set<string>>(new Set());
	const hoje = new Date(Date.now() - 3 * 3600e3).toISOString().slice(0, 10);
	const [de, setDe] = useState(hoje.slice(0, 8) + "01");
	const [ate, setAte] = useState(hoje);
	type Rel = { mediaMin: number; itens: number; pedidos: number; atrasados: number; vermelhoMin: number; porHora: { hora: number; mediaMin: number; itens: number }[]; maisDemorados: { descricao: string; mediaMin: number; itens: number }[] };
	const [rel, setRel] = useState<Rel | null>(null);
	const erro = (e: unknown) => setMsg({ ok: false, texto: (e as Error).message });

	const carregar = useCallback(() => {
		api<NonNullable<typeof cfg>>("/cozinha/config")
			.then((r) => {
				setCfg(r);
				setAmarelo(String(r.amareloMin));
				setVermelho(String(r.vermelhoMin));
			})
			.catch(erro);
		api<{ produtos: NonNullable<typeof produtos> }>("/cozinha/produtos").then((r) => setProdutos(r.produtos)).catch(erro);
	}, []);
	useEffect(carregar, [carregar]);
	useEffect(() => {
		api<Rel>(`/cozinha/relatorio?de=${de}&ate=${ate}`).then(setRel).catch(erro);
	}, [de, ate]);
	// o aparelho ligou: some o código e aparece na lista
	useEffect(() => {
		if (!codigo) return;
		const t = setInterval(() => api<NonNullable<typeof cfg>>("/cozinha/config").then((r) => {
			if (cfg && r.aparelhos.length > cfg.aparelhos.length) {
				setCodigo(null);
				setMsg({ ok: true, texto: "Aparelho ligado." });
			}
			setCfg(r);
		}).catch(() => null), 3000);
		const fim = setTimeout(() => setCodigo(null), Date.parse(codigo.expiraEm) - Date.now());
		return () => (clearInterval(t), clearTimeout(fim));
	}, [codigo]); // eslint-disable-line react-hooks/exhaustive-deps

	async function gerar() {
		try {
			setCodigo(await api<{ codigo: string; expiraEm: string }>("/cozinha/codigo", { body: { nome: nomeAp.trim() || "Cozinha", setor: setorAp } }));
			setMsg(null);
		} catch (e) {
			erro(e);
		}
	}
	async function salvarCores() {
		try {
			await api("/cozinha/config", { method: "PUT", body: { amareloMin: Number(amarelo), vermelhoMin: Number(vermelho) } });
			setMsg({ ok: true, texto: "Tempos salvos." });
		} catch (e) {
			erro(e);
		}
	}
	async function definir(preparo: "COZINHA" | "BAR" | null) {
		if (!marcados.size) return;
		try {
			await api("/cozinha/produtos", { method: "PUT", body: { ids: [...marcados], preparo } });
			setProdutos((ps) => ps?.map((p) => (marcados.has(p.id) ? { ...p, preparo } : p)) ?? null);
			setMsg({ ok: true, texto: `${marcados.size} produto(s): ${preparo === "COZINHA" ? "vão para a cozinha" : preparo === "BAR" ? "vão para o bar" : "não vão para a tela"}.` });
			setMarcados(new Set());
		} catch (e) {
			erro(e);
		}
	}

	if (!cfg) return <p className="text-sm text-slate-400">Carregando…</p>;
	const termo = busca.trim().toLowerCase();
	const visiveis = (produtos ?? []).filter((p) => !termo || p.descricao.toLowerCase().includes(termo) || (p.codigo ?? "").toLowerCase().includes(termo));
	const naTela = (produtos ?? []).filter((p) => p.preparo).length;

	return (
		<section className="space-y-5 rounded-2xl bg-white p-4 shadow-sm ring-1 ring-slate-200">
			<div>
				<h2 className="font-semibold">Tela da cozinha</h2>
				<p className="text-sm text-slate-500">
					Os pedidos lançados nas comandas aparecem num tablet, TV ou computador da cozinha (ou do bar). A cozinha toca em "Pronto" e o garçom vê na comanda. O aparelho da cozinha não conta como usuário do plano.
				</p>
			</div>
			{msg && <p className={`rounded-lg p-2 text-sm ${msg.ok ? "bg-emerald-50 text-emerald-800" : "bg-red-50 text-red-800"}`}>{msg.texto}</p>}

			<div>
				<h3 className="mb-2 text-sm font-semibold">1. Ligar um aparelho</h3>
				{codigo ? (
					<div className="rounded-2xl bg-slate-900 p-5 text-center text-white">
						<p className="text-sm text-slate-300">No aparelho da cozinha, abra o endereço abaixo e digite o código:</p>
						<p className="mt-1 font-mono text-lg text-emerald-300">{window.location.origin}/cozinha</p>
						<p className="my-3 font-mono text-5xl font-black tracking-[0.3em]">{codigo.codigo}</p>
						<p className="text-xs text-slate-400">Vale até as {new Date(codigo.expiraEm).toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit" })}, uma vez só.</p>
						<button onClick={() => setCodigo(null)} className="mt-3 text-sm text-slate-300 underline">Fechar</button>
					</div>
				) : (
					<div className="flex flex-wrap items-end gap-2">
						<label className="block">
							<span className="text-xs text-slate-500">Nome do aparelho</span>
							<input value={nomeAp} maxLength={40} onChange={(e) => setNomeAp(e.target.value)} className="mt-1 block w-44 rounded-lg border border-slate-300 px-2 py-2" />
						</label>
						<label className="block">
							<span className="text-xs text-slate-500">Mostra</span>
							<select value={setorAp} onChange={(e) => setSetorAp(e.target.value as keyof typeof SETOR_NOME)} className="mt-1 block rounded-lg border border-slate-300 px-2 py-2">
								{Object.entries(SETOR_NOME).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
							</select>
						</label>
						<button onClick={() => void gerar()} className="rounded-xl bg-emerald-600 px-4 py-2 font-semibold text-white hover:bg-emerald-500">Gerar código</button>
					</div>
				)}
				{cfg.aparelhos.length > 0 && (
					<ul className="mt-3 divide-y divide-slate-100 rounded-xl ring-1 ring-slate-200">
						{cfg.aparelhos.map((a) => (
							<li key={a.id} className="flex items-center gap-2 px-3 py-2 text-sm">
								<span className="flex-1">
									<b>{a.nome}</b> · {SETOR_NOME[a.setor]} <span className="text-xs text-slate-400">· visto {haQuanto(a.visto_em)}</span>
								</span>
								<button
									onClick={() => window.confirm(`Desligar "${a.nome}"? Ele para de mostrar os pedidos.`) && void api(`/cozinha/aparelhos/${a.id}`, { method: "DELETE" }).then(carregar).catch(erro)}
									className="rounded-lg px-2 py-1 text-red-600 hover:bg-red-50"
								>
									Desligar
								</button>
							</li>
						))}
					</ul>
				)}
			</div>

			<div>
				<h3 className="mb-1 text-sm font-semibold">2. O que vai para a tela ({naTela} produto{naTela === 1 ? "" : "s"})</h3>
				<p className="mb-2 text-xs text-slate-500">Marque os produtos e escolha para onde vão. Refrigerante em lata, água e o que não se prepara ficam em "Não vai".</p>
				<div className="flex flex-wrap items-center gap-2">
					<input value={busca} onChange={(e) => setBusca(e.target.value)} placeholder="Buscar produto" className="w-56 rounded-lg border border-slate-300 px-2 py-1.5 text-sm" />
					<button onClick={() => setMarcados(new Set(visiveis.map((p) => p.id)))} className="rounded-lg px-2 py-1.5 text-sm text-slate-600 ring-1 ring-slate-300">Marcar todos da lista</button>
					<span className="ml-auto flex gap-1 text-sm">
						<span className="self-center text-slate-500">{marcados.size} marcado(s):</span>
						<button disabled={!marcados.size} onClick={() => void definir("COZINHA")} className="rounded-lg bg-amber-500 px-3 py-1.5 font-semibold text-white disabled:opacity-40">Cozinha</button>
						<button disabled={!marcados.size} onClick={() => void definir("BAR")} className="rounded-lg bg-sky-600 px-3 py-1.5 font-semibold text-white disabled:opacity-40">Bar</button>
						<button disabled={!marcados.size} onClick={() => void definir(null)} className="rounded-lg px-3 py-1.5 font-semibold text-slate-600 ring-1 ring-slate-300 disabled:opacity-40">Não vai</button>
					</span>
				</div>
				<div className="mt-2 max-h-72 divide-y divide-slate-100 overflow-auto rounded-xl ring-1 ring-slate-200">
					{produtos === null && <p className="p-3 text-sm text-slate-400">Carregando…</p>}
					{visiveis.slice(0, 300).map((p) => (
						<label key={p.id} className="flex cursor-pointer items-center gap-2 px-3 py-1.5 text-sm hover:bg-slate-50">
							<input
								type="checkbox"
								checked={marcados.has(p.id)}
								onChange={(e) => setMarcados((m) => { const n = new Set(m); if (e.target.checked) n.add(p.id); else n.delete(p.id); return n; })}
							/>
							<span className="flex-1 truncate">{p.descricao}</span>
							<span className={`rounded-full px-2 text-xs font-medium ${p.preparo === "COZINHA" ? "bg-amber-100 text-amber-800" : p.preparo === "BAR" ? "bg-sky-100 text-sky-800" : "text-slate-400"}`}>
								{p.preparo === "COZINHA" ? "Cozinha" : p.preparo === "BAR" ? "Bar" : "não vai"}
							</span>
						</label>
					))}
					{visiveis.length > 300 && <p className="p-2 text-xs text-slate-500">Mostrando 300 de {visiveis.length}. Use a busca.</p>}
				</div>
			</div>

			<div>
				<h3 className="mb-2 text-sm font-semibold">3. Cor do tempo de espera</h3>
				<div className="flex flex-wrap items-end gap-2 text-sm">
					<span className="rounded bg-emerald-600 px-2 py-1 text-white">verde</span> até
					<input inputMode="numeric" value={amarelo} onChange={(e) => setAmarelo(e.target.value)} className="w-14 rounded-lg border border-slate-300 px-2 py-1 text-right" /> min,
					<span className="rounded bg-amber-500 px-2 py-1 text-white">amarelo</span> até
					<input inputMode="numeric" value={vermelho} onChange={(e) => setVermelho(e.target.value)} className="w-14 rounded-lg border border-slate-300 px-2 py-1 text-right" /> min, depois
					<span className="rounded bg-red-600 px-2 py-1 text-white">vermelho</span>
					<button onClick={() => void salvarCores()} className="rounded-xl px-3 py-1.5 font-medium ring-1 ring-slate-300 hover:bg-slate-50">Salvar</button>
				</div>
			</div>

			<div className="border-t border-slate-100 pt-3">
				<div className="flex flex-wrap items-end gap-2 text-sm">
					<h3 className="font-semibold">Tempo de preparo</h3>
					<input type="date" value={de} onChange={(e) => setDe(e.target.value)} className="rounded-lg border border-slate-300 px-2 py-1" />
					a
					<input type="date" value={ate} onChange={(e) => setAte(e.target.value)} className="rounded-lg border border-slate-300 px-2 py-1" />
				</div>
				{rel && (rel.itens === 0 ? (
					<p className="mt-2 text-sm text-slate-400">Nada marcado como pronto no período.</p>
				) : (
					<div className="mt-2 space-y-3 text-sm">
						<p>
							Média de <b>{rel.mediaMin.toLocaleString("pt-BR")} min</b> por item · {rel.pedidos} pedido(s) · <b className={rel.atrasados ? "text-red-700" : ""}>{rel.atrasados}</b> passaram de {rel.vermelhoMin} min
						</p>
						<div className="flex flex-wrap gap-1">
							{rel.porHora.map((h) => (
								<span key={h.hora} title={`${h.itens} item(ns)`} className="rounded-lg bg-slate-100 px-2 py-1 text-xs">
									{h.hora}h: <b>{h.mediaMin.toLocaleString("pt-BR")} min</b>
								</span>
							))}
						</div>
						<table className="w-full">
							<thead className="text-left text-xs text-slate-500"><tr><th className="py-1">Mais demorados</th><th className="text-right">Média</th><th className="text-right">Itens</th></tr></thead>
							<tbody>
								{rel.maisDemorados.map((p) => (
									<tr key={p.descricao} className="border-t border-slate-100">
										<td className="py-1">{p.descricao}</td>
										<td className="text-right tabular-nums">{p.mediaMin.toLocaleString("pt-BR")} min</td>
										<td className="text-right tabular-nums">{p.itens}</td>
									</tr>
								))}
							</tbody>
						</table>
					</div>
				))}
			</div>
		</section>
	);
}
