import { useEffect, useMemo, useState } from "react";
import { api, brl, parseQtd } from "../lib/api";
import { fmtQtd, type ProdutoEstoque } from "./Estoque";

/** Filiais, Fase 3: transferência de estoque entre lojas do grupo (aba do Estoque). */

interface Loja { id: string; nome: string; uf: string | null }
interface Transf {
	id: string; origem_id: string; destino_id: string; origem: string; destino: string; status: string; observacao: string | null; total_cent: number;
	nfe_id: string | null; nfe_status: string | null; itens: number; criado_em: string; recebido_em: string | null; cancelado_em: string | null;
}
interface ItemT { seq: number; descricao: string; codigo: string | null; ean: string | null; unidade: string; qtd_milesimos: number; custo_cent: number; recebido_milesimos: number | null }
interface Lista { grupo: boolean; lojas: Loja[]; enviadas: Transf[]; recebidas: Transf[] }

const STATUS: Record<string, [string, string]> = {
	ENVIADA: ["A receber", "bg-amber-100 text-amber-800"],
	RECEBIDA: ["Recebida", "bg-emerald-100 text-emerald-800"],
	RECEBIDA_DIFERENCA: ["Recebida com diferença", "bg-orange-100 text-orange-800"],
	CANCELADA: ["Cancelada", "bg-slate-100 text-slate-500"],
};
const NFE: Record<string, string> = { RASCUNHO: "NF-e em rascunho", REJEITADA: "NF-e rejeitada", PROCESSANDO: "NF-e processando", AUTORIZADA: "NF-e autorizada", CANCELADA: "NF-e cancelada", DESCARTADA: "NF-e descartada" };
const campo = "w-full rounded-lg bg-white px-3 py-2 ring-1 ring-slate-200 focus:outline-none focus:ring-2 focus:ring-emerald-500";
/** Quantidade digitada em milésimos; -1 quando não é número. */
const qtd = (s: string) => { const n = parseQtd(s ?? ""); return Number.isFinite(n) ? n : -1; };
const data = (s: string) => new Date(s).toLocaleString("pt-BR", { dateStyle: "short", timeStyle: "short" });

export default function Transferencias({ produtos, temNotas, onMudouEstoque }: { produtos: ProdutoEstoque[]; temNotas: boolean; onMudouEstoque: () => void }) {
	const [l, setL] = useState<Lista | null>(null);
	const [erro, setErro] = useState("");
	const [msg, setMsg] = useState<{ ok: boolean; texto: string } | null>(null);
	const [nova, setNova] = useState(false);
	const [aberta, setAberta] = useState<string | null>(null);

	const carregar = () => api<Lista>("/transferencias").then((r) => { setL(r); setErro(""); }).catch((e) => setErro((e as Error).message));
	useEffect(() => {
		carregar();
	}, []);

	if (!l) return <p className="p-4 text-slate-500">{erro || "Carregando…"}</p>;
	if (!l.grupo) {
		return (
			<div className="rounded-2xl bg-white p-5 text-sm text-slate-600 ring-1 ring-slate-200">
				A transferência de estoque é entre lojas do mesmo grupo. Para montar o grupo (matriz e filiais), vá na engrenagem › <b>Filiais e grupo de lojas</b>.
			</div>
		);
	}
	const aReceber = l.recebidas.filter((t) => t.status === "ENVIADA");
	const feito = (texto: string) => { setMsg({ ok: true, texto }); carregar(); onMudouEstoque(); };

	return (
		<div className="space-y-4">
			<div className="flex flex-wrap items-center justify-between gap-2">
				<p className="text-sm text-slate-500">Mande mercadoria para outra loja do grupo. Sai daqui na hora e entra lá quando a outra loja conferir.</p>
				<button onClick={() => { setNova(true); setMsg(null); }} disabled={!l.lojas.length} className="rounded-xl bg-emerald-600 px-4 py-2.5 font-semibold text-white shadow-sm hover:bg-emerald-500 disabled:opacity-50">
					Nova transferência
				</button>
			</div>
			{msg && <p className={`rounded-lg px-3 py-2 text-sm ${msg.ok ? "bg-emerald-50 text-emerald-800" : "bg-red-50 text-red-700"}`}>{msg.texto}</p>}
			{erro && <p className="rounded-lg bg-red-50 px-3 py-2 text-sm text-red-700">{erro}</p>}

			{aReceber.length > 0 && (
				<div className="rounded-2xl bg-amber-50 p-4 ring-1 ring-amber-200">
					<p className="font-semibold text-amber-900">Mercadoria a caminho desta loja: {aReceber.length}</p>
					<p className="text-sm text-amber-800">Confira o que chegou e dê entrada no estoque.</p>
				</div>
			)}

			<Tabela titulo="Recebidas por esta loja" lista={l.recebidas} outro={(t) => `de ${t.origem}`} onAbrir={setAberta} />
			<Tabela titulo="Enviadas por esta loja" lista={l.enviadas} outro={(t) => `para ${t.destino}`} onAbrir={setAberta} />

			{nova && (
				<Nova
					lojas={l.lojas} produtos={produtos} temNotas={temNotas}
					onFechar={() => setNova(false)}
					onFeito={(texto) => { setNova(false); feito(texto); }}
				/>
			)}
			{aberta && <Detalhe id={aberta} onFechar={() => setAberta(null)} onFeito={(texto) => { setAberta(null); feito(texto); }} />}
		</div>
	);
}

function Tabela({ titulo, lista, outro, onAbrir }: { titulo: string; lista: Transf[]; outro: (t: Transf) => string; onAbrir: (id: string) => void }) {
	return (
		<div className="rounded-2xl bg-white ring-1 ring-slate-200">
			<h2 className="border-b border-slate-100 px-4 py-3 font-semibold">{titulo}</h2>
			{!lista.length ? (
				<p className="px-4 py-3 text-sm text-slate-400">Nenhuma ainda.</p>
			) : (
				<ul className="divide-y divide-slate-100">
					{lista.map((t) => {
						const [rot, cor] = STATUS[t.status] ?? [t.status, "bg-slate-100"];
						return (
							<li key={t.id}>
								<button onClick={() => onAbrir(t.id)} className="flex w-full flex-wrap items-center gap-x-3 gap-y-1 px-4 py-3 text-left hover:bg-slate-50">
									<span className={`rounded-full px-2 py-0.5 text-xs font-semibold ${cor}`}>{rot}</span>
									<span className="font-medium">{outro(t)}</span>
									<span className="text-sm text-slate-500">{t.itens} {t.itens === 1 ? "item" : "itens"} · {brl(t.total_cent)}</span>
									{t.nfe_status && <span className="text-xs text-sky-700">{NFE[t.nfe_status] ?? t.nfe_status}</span>}
									<span className="ml-auto text-xs text-slate-400">{data(t.criado_em)}</span>
								</button>
							</li>
						);
					})}
				</ul>
			)}
		</div>
	);
}

function Janela({ titulo, onFechar, children }: { titulo: string; onFechar: () => void; children: React.ReactNode }) {
	useEffect(() => {
		const k = (e: KeyboardEvent) => e.key === "Escape" && onFechar();
		window.addEventListener("keydown", k);
		return () => window.removeEventListener("keydown", k);
	}, [onFechar]);
	return (
		<div className="fixed inset-0 z-30 grid place-items-center bg-slate-900/50 p-2 backdrop-blur-sm sm:p-4">
			<div className="max-h-[calc(100dvh-1rem)] w-full max-w-3xl overflow-y-auto rounded-3xl bg-white p-5 shadow-2xl sm:p-6">
				<div className="mb-4 flex items-center justify-between gap-2">
					<h2 className="text-xl font-semibold">{titulo}</h2>
					<button onClick={onFechar} aria-label="Fechar" className="grid size-9 place-items-center rounded-lg text-lg text-slate-400 hover:bg-slate-100 hover:text-slate-700">✕</button>
				</div>
				{children}
			</div>
		</div>
	);
}

function Nova({ lojas, produtos, temNotas, onFechar, onFeito }: { lojas: Loja[]; produtos: ProdutoEstoque[]; temNotas: boolean; onFechar: () => void; onFeito: (texto: string) => void }) {
	const [destino, setDestino] = useState(lojas.length === 1 ? lojas[0].id : "");
	const [busca, setBusca] = useState("");
	const [itens, setItens] = useState<{ p: ProdutoEstoque; qtd: string }[]>([]);
	const [obs, setObs] = useState("");
	const [nfe, setNfe] = useState(false);
	const [erro, setErro] = useState("");
	const [enviando, setEnviando] = useState(false);

	const achados = useMemo(() => {
		const b = busca.trim().toLowerCase();
		if (!b) return [];
		return produtos.filter((p) => !itens.some((i) => i.p.id === p.id) && `${p.descricao} ${p.codigo ?? ""} ${p.ean ?? ""}`.toLowerCase().includes(b)).slice(0, 8);
	}, [busca, produtos, itens]);
	const incluir = (p: ProdutoEstoque) => { setItens((v) => [...v, { p, qtd: "1" }]); setBusca(""); };
	const total = itens.reduce((a, i) => a + Math.round(((i.p.custo_cent ?? 0) * Math.max(qtd(i.qtd), 0)) / 1000), 0);

	async function enviar() {
		setErro("");
		if (!destino) return setErro("Escolha a loja que vai receber");
		if (!itens.length) return setErro("Inclua pelo menos um produto");
		const lista = itens.map((i) => ({ productId: i.p.id, qtdMilesimos: qtd(i.qtd) }));
		if (lista.some((i) => i.qtdMilesimos <= 0)) return setErro("Confira as quantidades");
		const faltando = itens.find((i) => i.p.estoque_milesimos !== null && Math.max(qtd(i.qtd), 0) > i.p.estoque_milesimos);
		if (faltando && !window.confirm(`${faltando.p.descricao}: a quantidade é maior que o estoque desta loja. Enviar assim mesmo?`)) return;
		setEnviando(true);
		try {
			const r = await api<{ id: string; nfeId: string | null; avisoNfe: string | null }>("/transferencias", { method: "POST", body: { destinoId: destino, itens: lista, observacao: obs || null, nfe } });
			const loja = lojas.find((x) => x.id === destino)?.nome ?? "a outra loja";
			onFeito(`Transferência enviada para ${loja}. O estoque daqui já baixou; entra lá quando conferirem.${r.nfeId ? " O rascunho da NF-e de transferência está em Faturamento › Notas fiscais." : ""}${r.avisoNfe ? ` ${r.avisoNfe}` : ""}`);
		} catch (e) {
			setErro((e as Error).message);
		} finally {
			setEnviando(false);
		}
	}

	return (
		<Janela titulo="Nova transferência" onFechar={onFechar}>
			<div className="space-y-4">
				<label className="block text-sm font-medium">Loja que vai receber
					<select value={destino} onChange={(e) => setDestino(e.target.value)} className={campo}>
						<option value="">Escolha…</option>
						{lojas.map((x) => <option key={x.id} value={x.id}>{x.nome}{x.uf ? ` (${x.uf})` : ""}</option>)}
					</select>
				</label>

				<div className="relative">
					<label className="block text-sm font-medium">Produto
						<input value={busca} onChange={(e) => setBusca(e.target.value)} placeholder="Nome, código ou código de barras" className={campo}
							onKeyDown={(e) => { if (e.key === "Enter" && achados.length) { e.preventDefault(); incluir(achados[0]); } }} />
					</label>
					{achados.length > 0 && (
						<ul className="absolute z-10 mt-1 w-full overflow-hidden rounded-xl bg-white shadow-lg ring-1 ring-slate-200">
							{achados.map((p) => (
								<li key={p.id}>
									<button onClick={() => incluir(p)} className="flex w-full justify-between gap-2 px-3 py-2 text-left text-sm hover:bg-emerald-50">
										<span>{p.descricao}</span>
										<span className="text-slate-400">{p.estoque_milesimos === null ? "sem controle" : `estoque ${fmtQtd(p.estoque_milesimos, p.unidade)} ${p.unidade}`}</span>
									</button>
								</li>
							))}
						</ul>
					)}
				</div>

				{itens.length > 0 && (
					<table className="w-full text-sm">
						<thead className="text-left text-xs text-slate-500"><tr><th className="py-1">Produto</th><th>Estoque aqui</th><th className="w-28">Quantidade</th><th></th></tr></thead>
						<tbody className="divide-y divide-slate-100">
							{itens.map((i, k) => (
								<tr key={i.p.id}>
									<td className="py-2">{i.p.descricao}</td>
									<td className="text-slate-500">{i.p.estoque_milesimos === null ? "—" : `${fmtQtd(i.p.estoque_milesimos, i.p.unidade)} ${i.p.unidade}`}</td>
									<td><input value={i.qtd} inputMode="decimal" onChange={(e) => setItens((v) => v.map((x, j) => (j === k ? { ...x, qtd: e.target.value } : x)))} className={`${campo} py-1`} /></td>
									<td className="text-right"><button onClick={() => setItens((v) => v.filter((_, j) => j !== k))} className="px-2 text-slate-400 hover:text-red-600" aria-label="Tirar">✕</button></td>
								</tr>
							))}
						</tbody>
					</table>
				)}
				{itens.length > 0 && <p className="text-sm text-slate-500">Valor pelo custo: <b>{brl(total)}</b></p>}

				<label className="block text-sm font-medium">Observação (opcional)
					<input value={obs} maxLength={500} onChange={(e) => setObs(e.target.value)} className={campo} />
				</label>

				<label className={`flex items-start gap-2 text-sm ${temNotas ? "" : "opacity-60"}`}>
					<input type="checkbox" className="mt-1" checked={nfe} disabled={!temNotas} onChange={(e) => setNfe(e.target.checked)} />
					<span>
						Gerar o rascunho da NF-e de transferência (CFOP 5152 no mesmo estado, 6152 em outro)
						<span className="block text-xs text-slate-500">
							{temNotas ? "Fica em Faturamento › Notas fiscais para conferir e emitir. A nota não baixa o estoque de novo." : "Precisa do adicional Notas fiscais (NF-e) nesta loja."}
						</span>
					</span>
				</label>

				{erro && <p className="rounded-lg bg-red-50 px-3 py-2 text-sm text-red-700">{erro}</p>}
				<div className="flex justify-end gap-2">
					<button onClick={onFechar} className="rounded-xl px-4 py-2.5 font-semibold text-slate-600 hover:bg-slate-100">Voltar</button>
					<button onClick={enviar} disabled={enviando} className="rounded-xl bg-emerald-600 px-4 py-2.5 font-semibold text-white hover:bg-emerald-500 disabled:opacity-50">
						{enviando ? "Enviando…" : "Enviar e baixar o estoque"}
					</button>
				</div>
			</div>
		</Janela>
	);
}


function Detalhe({ id, onFechar, onFeito }: { id: string; onFechar: () => void; onFeito: (texto: string) => void }) {
	const [d, setD] = useState<{ transferencia: { status: string; souOrigem: boolean; nfe_id: string | null }; itens: ItemT[] } | null>(null);
	const [conf, setConf] = useState<Record<number, string>>({});
	const [erro, setErro] = useState("");
	const [ocupado, setOcupado] = useState(false);

	useEffect(() => {
		api<{ transferencia: { status: string; souOrigem: boolean; nfe_id: string | null }; itens: ItemT[] }>(`/transferencias/${id}`)
			.then((r) => { setD(r); setConf(Object.fromEntries(r.itens.map((i) => [i.seq, fmtQtd(i.qtd_milesimos, i.unidade)]))); })
			.catch((e) => setErro((e as Error).message));
	}, [id]);

	async function acao(caminho: string, corpo: unknown, texto: string) {
		setOcupado(true);
		setErro("");
		try {
			await api(`/transferencias/${id}/${caminho}`, { method: "POST", body: corpo });
			onFeito(texto);
		} catch (e) {
			setErro((e as Error).message);
		} finally {
			setOcupado(false);
		}
	}

	function receber() {
		const itens = d!.itens.map((i) => ({ seq: i.seq, recebidoMilesimos: qtd(conf[i.seq] ?? "") }));
		if (itens.some((i) => i.recebidoMilesimos < 0)) return setErro("Confira as quantidades recebidas (pode ser 0 se não chegou)");
		const dif = itens.some((x, k) => x.recebidoMilesimos !== d!.itens[k].qtd_milesimos);
		acao("receber", { itens }, dif ? "Recebida com diferença: entrou no estoque o que foi conferido e a diferença ficou registrada." : "Recebida: os produtos entraram no estoque desta loja.");
	}

	const t = d?.transferencia;
	const podeReceber = t && !t.souOrigem && t.status === "ENVIADA";
	return (
		<Janela titulo="Transferência" onFechar={onFechar}>
			{!d ? (
				<p className="text-slate-500">{erro || "Carregando…"}</p>
			) : (
				<div className="space-y-4">
					<p className="text-sm"><span className={`rounded-full px-2 py-0.5 text-xs font-semibold ${STATUS[t!.status]?.[1] ?? ""}`}>{STATUS[t!.status]?.[0] ?? t!.status}</span></p>
					{podeReceber && <p className="text-sm text-slate-600">Conte o que chegou. Se veio menos, corrija a quantidade: entra só o que foi conferido e a diferença fica registrada.</p>}
					<table className="w-full text-sm">
						<thead className="text-left text-xs text-slate-500">
							<tr><th className="py-1">Produto</th><th>Enviado</th><th className="w-32">{podeReceber ? "Chegou" : "Conferido"}</th><th className="text-right">Custo</th></tr>
						</thead>
						<tbody className="divide-y divide-slate-100">
							{d.itens.map((i) => {
								const dif = i.recebido_milesimos !== null && i.recebido_milesimos !== i.qtd_milesimos;
								return (
									<tr key={i.seq}>
										<td className="py-2">{i.descricao}<span className="block text-xs text-slate-400">{i.ean || i.codigo || ""}</span></td>
										<td>{fmtQtd(i.qtd_milesimos, i.unidade)} {i.unidade}</td>
										<td>
											{podeReceber ? (
												<input value={conf[i.seq] ?? ""} inputMode="decimal" onChange={(e) => setConf((v) => ({ ...v, [i.seq]: e.target.value }))} className={`${campo} py-1`} />
											) : i.recebido_milesimos === null ? (
												<span className="text-slate-400">—</span>
											) : (
												<span className={dif ? "font-semibold text-orange-700" : ""}>{fmtQtd(i.recebido_milesimos, i.unidade)} {i.unidade}</span>
											)}
										</td>
										<td className="text-right">{brl(i.custo_cent)}</td>
									</tr>
								);
							})}
						</tbody>
					</table>
					{t!.nfe_id && t!.souOrigem && <p className="text-xs text-sky-700">A NF-e de transferência está em Faturamento › Notas fiscais.</p>}
					{erro && <p className="rounded-lg bg-red-50 px-3 py-2 text-sm text-red-700">{erro}</p>}
					<div className="flex flex-wrap justify-end gap-2">
						{t!.souOrigem && t!.status === "ENVIADA" && (
							<button disabled={ocupado} onClick={() => acao("cancelar", {}, "Transferência cancelada: o estoque voltou para esta loja.")} className="rounded-xl px-4 py-2.5 font-semibold text-red-700 ring-1 ring-red-200 hover:bg-red-50 disabled:opacity-50">
								Cancelar e devolver o estoque
							</button>
						)}
						{podeReceber && (
							<button disabled={ocupado} onClick={receber} className="rounded-xl bg-emerald-600 px-4 py-2.5 font-semibold text-white hover:bg-emerald-500 disabled:opacity-50">
								{ocupado ? "Gravando…" : "Confirmar recebimento"}
							</button>
						)}
					</div>
				</div>
			)}
		</Janela>
	);
}
