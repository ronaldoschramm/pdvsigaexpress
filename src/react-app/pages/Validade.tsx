import { useEffect, useState } from "react";
import { api, brl, parseQtd } from "../lib/api";
import { fmtQtd, type ProdutoEstoque } from "./Estoque";

/** Estoque › Validade: o que vence primeiro, perdas por vencimento e validade do que já está na prateleira. */

export interface RemessaValidade {
	id: string; product_id: string; validade: string; qtd_milesimos: number; restante: number; dias: number; lote: string | null; origem: string;
	descricao: string; codigo: string | null; ean: string | null; unidade: string; preco_cent: number; custo_cent: number | null; estoque_milesimos: number | null;
}
interface Resposta { hoje: string; remessas: RemessaValidade[]; perdas30: { remessas: number; custoCent: number } }

const campo = "w-full rounded-lg bg-white px-3 py-2 ring-1 ring-slate-200 focus:outline-none focus:ring-2 focus:ring-emerald-500";
const dataBr = (d: string) => d.split("-").reverse().join("/");
const ORIGEM: Record<string, string> = { ENTRADA: "entrada manual", NFE: "NF-e de compra", COMPRA: "recebimento", INFORMADA: "informada" };
const PRAZOS = [7, 15, 30, 60] as const;
const CHAVE_PRAZO = "validade:prazo";

function quando(dias: number) {
	if (dias < 0) return { texto: `venceu há ${-dias} dia${dias === -1 ? "" : "s"}`, cor: "bg-red-100 text-red-800" };
	if (dias === 0) return { texto: "vence hoje", cor: "bg-red-100 text-red-800" };
	if (dias <= 7) return { texto: `vence em ${dias} dia${dias === 1 ? "" : "s"}`, cor: "bg-amber-100 text-amber-900" };
	return { texto: `em ${dias} dias`, cor: "bg-slate-100 text-slate-600" };
}

export default function Validade({ produtos }: { produtos: ProdutoEstoque[] }) {
	const [d, setD] = useState<Resposta | null>(null);
	const [prazo, setPrazo] = useState<number>(() => Number(localStorage.getItem(CHAVE_PRAZO)) || 30);
	const [filtro, setFiltro] = useState<"prazo" | "vencidos" | "todos">("prazo");
	const [busca, setBusca] = useState("");
	const [msg, setMsg] = useState<{ ok: boolean; texto: string } | null>(null);
	const [informando, setInformando] = useState(false);
	const [corrigindo, setCorrigindo] = useState<RemessaValidade | null>(null);
	const [ocupado, setOcupado] = useState("");

	const carregar = () => api<Resposta>("/validade").then(setD).catch((e) => setMsg({ ok: false, texto: (e as Error).message }));
	useEffect(() => {
		carregar();
	}, []);
	useEffect(() => localStorage.setItem(CHAVE_PRAZO, String(prazo)), [prazo]);

	if (!d) return <p className="p-6 text-slate-500">{msg?.texto ?? "Carregando…"}</p>;
	const vencidos = d.remessas.filter((r) => r.dias < 0);
	const noPrazo = d.remessas.filter((r) => r.dias >= 0 && r.dias <= prazo);
	const valor = (rs: RemessaValidade[]) => rs.reduce((a, r) => a + Math.round((r.restante * (r.custo_cent ?? 0)) / 1000), 0);
	const b = busca.trim().toLowerCase();
	const lista = (filtro === "vencidos" ? vencidos : filtro === "prazo" ? [...vencidos, ...noPrazo] : d.remessas).filter(
		(r) => !b || `${r.descricao} ${r.codigo ?? ""} ${r.ean ?? ""} ${r.lote ?? ""}`.toLowerCase().includes(b),
	);

	async function baixar(r: RemessaValidade, perda: boolean) {
		setOcupado(r.id);
		setMsg(null);
		try {
			const x = await api<{ perdaMilesimos: number }>(`/validade/${r.id}/baixar`, { method: "POST", body: { perda } });
			setMsg({
				ok: true,
				texto: perda && x.perdaMilesimos
					? `${r.descricao}: ${fmtQtd(x.perdaMilesimos, r.unidade)} ${r.unidade} baixado(s) do estoque como perda por vencimento.`
					: `${r.descricao} (validade ${dataBr(r.validade)}) saiu da lista, sem mexer no estoque.`,
			});
			await carregar();
		} catch (e) {
			setMsg({ ok: false, texto: (e as Error).message });
		} finally {
			setOcupado("");
		}
	}

	return (
		<div className="space-y-4">
			<div className="grid grid-cols-3 gap-2">
				<Cartao titulo="Vencidos ainda em estoque" valor={String(new Set(vencidos.map((r) => r.product_id)).size)} sub={vencidos.length ? `custo ${brl(valor(vencidos))}` : "produtos"} alerta={vencidos.length > 0} onClick={() => setFiltro("vencidos")} />
				<Cartao titulo={`Vencem em até ${prazo} dias`} valor={String(new Set(noPrazo.map((r) => r.product_id)).size)} sub={noPrazo.length ? `custo ${brl(valor(noPrazo))}` : "produtos"} onClick={() => setFiltro("prazo")} />
				<Cartao titulo="Perdas por vencimento (30 dias)" valor={brl(d.perdas30.custoCent)} sub={`${d.perdas30.remessas} baixa(s), pelo custo`} />
			</div>

			{msg && <p className={`rounded-xl p-3 text-sm ${msg.ok ? "bg-emerald-50 text-emerald-800" : "bg-red-50 text-red-800"}`}>{msg.texto}</p>}

			<div className="flex flex-wrap items-center gap-2">
				<div className="flex rounded-xl bg-white p-1 ring-1 ring-slate-200">
					{(
						[
							["prazo", "Vencidos e a vencer"],
							["vencidos", "Só vencidos"],
							["todos", "Todas as validades"],
						] as const
					).map(([k, t]) => (
						<button key={k} onClick={() => setFiltro(k)} className={`rounded-lg px-3 py-1.5 text-sm font-medium ${filtro === k ? "bg-slate-900 text-white" : "text-slate-600 hover:text-slate-900"}`}>
							{t}
						</button>
					))}
				</div>
				<label className="flex items-center gap-1.5 text-sm text-slate-600">
					avisar com
					<select value={prazo} onChange={(e) => setPrazo(Number(e.target.value))} className="rounded-lg bg-white px-2 py-1.5 ring-1 ring-slate-200">
						{PRAZOS.map((p) => (
							<option key={p} value={p}>{p} dias</option>
						))}
					</select>
				</label>
				<input value={busca} onChange={(e) => setBusca(e.target.value)} placeholder="Buscar produto ou lote" className={`${campo} sm:w-56`} />
				<button onClick={() => setInformando(true)} className="ml-auto rounded-xl bg-emerald-600 px-4 py-2 text-sm font-semibold text-white hover:bg-emerald-500">
					+ Informar validade
				</button>
			</div>

			<div className="overflow-x-auto rounded-2xl bg-white ring-1 ring-slate-200">
				<table className="w-full min-w-[40rem] text-sm">
					<thead className="border-b border-slate-200 text-left text-xs uppercase tracking-wide text-slate-500">
						<tr>
							<th className="px-4 py-3">Produto</th>
							<th className="px-3 py-3">Validade</th>
							<th className="px-3 py-3 text-right" title="Quanto ainda resta desta remessa no estoque (sai primeiro o que vence antes)">Resta</th>
							<th className="px-4 py-3" />
						</tr>
					</thead>
					<tbody className="divide-y divide-slate-100">
						{lista.map((r) => {
							const q = quando(r.dias);
							return (
								<tr key={r.id} className={r.dias < 0 ? "bg-red-50/50" : ""}>
									<td className="px-4 py-2.5">
										<div className="font-medium">{r.descricao}</div>
										<div className="text-xs text-slate-500">
											{[r.codigo, r.ean, r.lote ? `lote ${r.lote}` : null, ORIGEM[r.origem]].filter(Boolean).join(" · ")}
										</div>
									</td>
									<td className="px-3 py-2.5">
										<button onClick={() => setCorrigindo(r)} title="Corrigir a data" className="font-semibold tabular-nums hover:underline">{dataBr(r.validade)}</button>
										<span className={`ml-2 whitespace-nowrap rounded-full px-2 py-0.5 text-xs font-medium ${q.cor}`}>{q.texto}</span>
									</td>
									<td className="px-3 py-2.5 text-right tabular-nums">
										<span className="font-semibold">{fmtQtd(r.restante, r.unidade)} {r.unidade}</span>
										{r.restante < r.qtd_milesimos && <span className="block text-xs text-slate-400">de {fmtQtd(r.qtd_milesimos, r.unidade)}</span>}
									</td>
									<td className="whitespace-nowrap px-4 py-2.5 text-right">
										{r.estoque_milesimos !== null && (
											<button disabled={!!ocupado} onClick={() => void baixar(r, true)} title="Tira do estoque o que resta desta remessa e registra como perda" className={`rounded-lg px-3 py-1.5 font-medium disabled:opacity-50 ${r.dias < 0 ? "bg-red-600 text-white hover:bg-red-500" : "bg-slate-100 hover:bg-slate-200"}`}>
												Baixar perda
											</button>
										)}
										<button disabled={!!ocupado} onClick={() => void baixar(r, false)} title="Tira da lista sem mexer no estoque (devolveu ao fornecedor, já vendeu, era engano)" className="ml-1 rounded-lg px-2 py-1.5 text-slate-500 hover:bg-slate-100 disabled:opacity-50">
											Tirar da lista
										</button>
									</td>
								</tr>
							);
						})}
						{!lista.length && (
							<tr>
								<td colSpan={4} className="px-4 py-10 text-center text-slate-500">
									{d.remessas.length
										? filtro === "vencidos" ? "Nenhum produto vencido em estoque." : `Nada vencendo nos próximos ${prazo} dias.`
										: "Nenhuma validade registrada ainda. Informe a validade ao dar entrada na mercadoria (manual, nota de compra ou recebimento) ou use “+ Informar validade” para o que já está na prateleira."}
								</td>
							</tr>
						)}
					</tbody>
				</table>
			</div>
			<p className="text-xs text-slate-500">
				Quanto resta de cada validade sai do estoque atual: o sistema considera que vende primeiro o que vence antes. Por isso, coloque na frente da prateleira o que vence primeiro.
				Produto vencido não pode ser vendido; baixe como perda e retire da prateleira.
			</p>

			{informando && <Informar produtos={produtos} onFechar={() => setInformando(false)} onSalvo={(t) => (setInformando(false), setMsg({ ok: true, texto: t }), void carregar())} />}
			{corrigindo && <Corrigir r={corrigindo} onFechar={() => setCorrigindo(null)} onSalvo={(t) => (setCorrigindo(null), setMsg({ ok: true, texto: t }), void carregar())} />}
		</div>
	);
}

function Cartao({ titulo, valor, sub, alerta, onClick }: { titulo: string; valor: string; sub?: string; alerta?: boolean; onClick?: () => void }) {
	return (
		<button onClick={onClick} disabled={!onClick} className={`rounded-2xl p-3 text-left ring-1 ${alerta ? "bg-red-50 ring-red-200" : "bg-white ring-slate-200"} ${onClick ? "hover:ring-slate-300" : "cursor-default"}`}>
			<div className="text-xs text-slate-500">{titulo}</div>
			<div className={`text-xl font-bold tabular-nums ${alerta ? "text-red-700" : ""}`}>{valor}</div>
			{sub && <div className="text-xs text-slate-500">{sub}</div>}
		</button>
	);
}

function Janela({ titulo, onFechar, children }: { titulo: string; onFechar: () => void; children: React.ReactNode }) {
	return (
		<div className="fixed inset-0 z-50 grid place-items-center bg-slate-900/50 p-3" onClick={onFechar}>
			<div className="w-full max-w-md rounded-2xl bg-white p-5 shadow-xl" onClick={(e) => e.stopPropagation()}>
				<div className="mb-3 flex items-start justify-between gap-3">
					<h2 className="text-lg font-semibold">{titulo}</h2>
					<button onClick={onFechar} aria-label="Fechar" className="text-2xl leading-none text-slate-400 hover:text-slate-700">×</button>
				</div>
				{children}
			</div>
		</div>
	);
}

/** Validade do que já está na prateleira (não mexe no estoque). */
function Informar({ produtos, onFechar, onSalvo }: { produtos: ProdutoEstoque[]; onFechar: () => void; onSalvo: (t: string) => void }) {
	const [busca, setBusca] = useState("");
	const [p, setP] = useState<ProdutoEstoque | null>(null);
	const [validade, setValidade] = useState("");
	const [qtd, setQtd] = useState("");
	const [lote, setLote] = useState("");
	const [erro, setErro] = useState("");
	const [ocupado, setOcupado] = useState(false);
	const t = busca.trim().toLowerCase();
	const achados = !p && t.length >= 2 ? produtos.filter((x) => `${x.descricao} ${x.codigo ?? ""} ${x.ean ?? ""}`.toLowerCase().includes(t)).slice(0, 8) : [];
	function escolher(x: ProdutoEstoque) {
		setP(x);
		setQtd(x.estoque_milesimos !== null && x.estoque_milesimos > 0 ? fmtQtd(x.estoque_milesimos, x.unidade) : "");
	}
	async function salvar() {
		if (!p) return setErro("Escolha o produto");
		if (!validade) return setErro("Informe a data de validade");
		const q = parseQtd(qtd);
		if (!Number.isFinite(q) || q <= 0) return setErro("Informe a quantidade com esta validade");
		setOcupado(true);
		setErro("");
		try {
			await api("/validade", { method: "POST", body: { productId: p.id, validade, qtdMilesimos: q, lote: lote.trim() || null } });
			onSalvo(`${p.descricao}: ${fmtQtd(q, p.unidade)} ${p.unidade} com validade ${dataBr(validade)}.`);
		} catch (e) {
			setErro((e as Error).message);
		} finally {
			setOcupado(false);
		}
	}
	return (
		<Janela titulo="Informar validade" onFechar={onFechar}>
			<div className="space-y-3">
				<p className="text-sm text-slate-500">Para a mercadoria que já está na loja. Não muda o estoque. Se tiver datas diferentes, informe uma de cada vez.</p>
				{p ? (
					<div className="flex items-center justify-between rounded-lg bg-slate-50 px-3 py-2 text-sm">
						<span>
							<b>{p.descricao}</b>
							<span className="block text-xs text-slate-500">estoque: {p.estoque_milesimos === null ? "sem controle" : `${fmtQtd(p.estoque_milesimos, p.unidade)} ${p.unidade}`}</span>
						</span>
						<button onClick={() => setP(null)} className="text-slate-500 underline">trocar</button>
					</div>
				) : (
					<div className="relative">
						<input autoFocus value={busca} onChange={(e) => setBusca(e.target.value)} onKeyDown={(e) => {
							if (e.key !== "Enter") return;
							const x = produtos.find((y) => y.ean === busca.trim() || y.codigo === busca.trim()) ?? (achados.length === 1 ? achados[0] : null);
							if (x) escolher(x);
						}} placeholder="Bipe ou busque o produto" className={campo} />
						{achados.length > 0 && (
							<ul className="absolute inset-x-0 top-full z-10 mt-1 max-h-56 overflow-auto rounded-lg bg-white shadow-lg ring-1 ring-slate-200">
								{achados.map((x) => (
									<li key={x.id}>
										<button onClick={() => escolher(x)} className="w-full px-3 py-2 text-left text-sm hover:bg-emerald-50">{x.descricao}</button>
									</li>
								))}
							</ul>
						)}
					</div>
				)}
				<div className="grid grid-cols-2 gap-2">
					<label className="text-sm">
						<span className="text-slate-600">Validade</span>
						<input type="date" value={validade} onChange={(e) => setValidade(e.target.value)} className={campo} />
					</label>
					<label className="text-sm">
						<span className="text-slate-600">Quantidade{p ? ` (${p.unidade})` : ""}</span>
						<input inputMode="decimal" value={qtd} onChange={(e) => setQtd(e.target.value)} className={campo} />
					</label>
				</div>
				<label className="block text-sm">
					<span className="text-slate-600">Lote (opcional)</span>
					<input value={lote} onChange={(e) => setLote(e.target.value)} className={campo} />
				</label>
				{erro && <p className="rounded-lg bg-red-50 p-2 text-sm text-red-800">{erro}</p>}
				<button disabled={ocupado} onClick={() => void salvar()} className="w-full rounded-xl bg-emerald-600 py-3 font-semibold text-white hover:bg-emerald-500 disabled:opacity-50">Salvar</button>
			</div>
		</Janela>
	);
}

function Corrigir({ r, onFechar, onSalvo }: { r: RemessaValidade; onFechar: () => void; onSalvo: (t: string) => void }) {
	const [validade, setValidade] = useState(r.validade);
	const [lote, setLote] = useState(r.lote ?? "");
	const [erro, setErro] = useState("");
	async function salvar() {
		try {
			await api(`/validade/${r.id}`, { method: "PUT", body: { validade, lote: lote.trim() } });
			onSalvo(`${r.descricao}: validade corrigida para ${dataBr(validade)}.`);
		} catch (e) {
			setErro((e as Error).message);
		}
	}
	return (
		<Janela titulo={r.descricao} onFechar={onFechar}>
			<div className="space-y-3">
				<div className="grid grid-cols-2 gap-2">
					<label className="text-sm">
						<span className="text-slate-600">Validade</span>
						<input type="date" value={validade} onChange={(e) => setValidade(e.target.value)} className={campo} />
					</label>
					<label className="text-sm">
						<span className="text-slate-600">Lote</span>
						<input value={lote} onChange={(e) => setLote(e.target.value)} className={campo} />
					</label>
				</div>
				{erro && <p className="rounded-lg bg-red-50 p-2 text-sm text-red-800">{erro}</p>}
				<button onClick={() => void salvar()} className="w-full rounded-xl bg-slate-900 py-3 font-semibold text-white hover:bg-slate-800">Salvar</button>
			</div>
		</Janela>
	);
}
