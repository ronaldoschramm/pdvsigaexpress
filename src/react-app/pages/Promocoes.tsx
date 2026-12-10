import { useEffect, useMemo, useState } from "react";
import { api, brl, parseCent, type Product } from "../lib/api";
import { descreverPromocao, momentoBrasilia, vigente, type Promocao, type TipoPromocao } from "../lib/promocoes";

/** Produtos › Promoções (todos os planos): o caixa aplica sozinho, mesmo sem internet. */

type PromoLista = Promocao & { vendas: number; descontoCent: number };

const TIPOS: { tipo: TipoPromocao; rotulo: string; ajuda: string }[] = [
	{ tipo: "PRECO", rotulo: "Preço promocional", ajuda: "\"De R$ 10,00 por R$ 8,90\" nos produtos escolhidos." },
	{ tipo: "LEVE_PAGUE", rotulo: "Leve X, pague Y", ajuda: "Ex.: leve 3, pague 2 do mesmo produto." },
	{ tipo: "QUANTIDADE", rotulo: "Preço por quantidade", ajuda: "Atacado: a partir de N unidades, o preço de cada uma cai." },
	{ tipo: "PAGAMENTO", rotulo: "Desconto no pagamento", ajuda: "Ex.: 5% de desconto pagando tudo no Pix ou em dinheiro." },
];
const FORMAS = [
	["DINHEIRO", "Dinheiro"], ["PIX", "Pix"], ["DEBITO", "Débito"], ["CREDITO", "Crédito"], ["FIADO", "Fiado"], ["VALE", "Vale-troca"],
] as const;
const DIAS = ["Dom", "Seg", "Ter", "Qua", "Qui", "Sex", "Sáb"];

const input = "rounded border border-slate-300 px-3 py-2 focus:border-slate-900 focus:outline-none";
const dataBr = (d: string) => d.split("-").reverse().join("/");
const centStr = (c: number | null | undefined) => (c ? (c / 100).toFixed(2).replace(".", ",") : "");

export function situacao(p: Promocao, agora = new Date()): { texto: string; cor: string } {
	const hoje = momentoBrasilia(agora).dia;
	if (!p.ativo) return { texto: "Desligada", cor: "bg-slate-100 text-slate-600" };
	if (p.fim && p.fim < hoje) return { texto: "Encerrada", cor: "bg-slate-100 text-slate-600" };
	if (p.inicio && p.inicio > hoje) return { texto: `Começa ${dataBr(p.inicio)}`, cor: "bg-sky-100 text-sky-800" };
	if (vigente(p, agora)) return { texto: "Valendo agora", cor: "bg-emerald-100 text-emerald-800" };
	return { texto: "Fora do dia/horário", cor: "bg-amber-100 text-amber-800" };
}

function periodo(p: Promocao) {
	const partes: string[] = [];
	if (p.inicio || p.fim) partes.push(p.inicio && p.fim ? `${dataBr(p.inicio)} a ${dataBr(p.fim)}` : p.inicio ? `a partir de ${dataBr(p.inicio)}` : `até ${dataBr(p.fim!)}`);
	if (p.dias?.length) partes.push(p.dias.map((d) => DIAS[d]).join(", "));
	if (p.horaIni && p.horaFim) partes.push(`das ${p.horaIni} às ${p.horaFim}`);
	return partes.join(" · ") || "Sem prazo";
}

interface Form {
	id: string | null; nome: string; tipo: TipoPromocao; ativo: boolean; inicio: string; fim: string; dias: number[]; horaIni: string; horaFim: string;
	produtos: string[]; preco: string; leve: string; pague: string; faixas: { qtd: string; preco: string }[]; pct: string; formas: string[];
}
const vazio = (): Form => ({
	id: null, nome: "", tipo: "PRECO", ativo: true, inicio: "", fim: "", dias: [], horaIni: "", horaFim: "",
	produtos: [], preco: "", leve: "3", pague: "2", faixas: [{ qtd: "", preco: "" }], pct: "5", formas: ["PIX", "DINHEIRO"],
});
const deProm = (p: Promocao): Form => ({
	id: p.id, nome: p.nome, tipo: p.tipo, ativo: p.ativo, inicio: p.inicio ?? "", fim: p.fim ?? "", dias: p.dias ?? [], horaIni: p.horaIni ?? "", horaFim: p.horaFim ?? "",
	produtos: p.produtos, preco: centStr(p.precoCent), leve: String(p.leve ?? 3), pague: String(p.pague ?? 2),
	faixas: p.faixas?.length ? p.faixas.map((f) => ({ qtd: String(f.qtd), preco: centStr(f.precoCent) })) : [{ qtd: "", preco: "" }],
	pct: p.pctBp ? String(p.pctBp / 100).replace(".", ",") : "5", formas: p.formas ?? ["PIX", "DINHEIRO"],
});

export default function Promocoes() {
	const [lista, setLista] = useState<PromoLista[] | null>(null);
	const [produtos, setProdutos] = useState<Product[]>([]);
	const [f, setF] = useState<Form | null>(null);
	const [erro, setErro] = useState("");
	const [salvando, setSalvando] = useState(false);
	const [excluir, setExcluir] = useState<string | null>(null);
	const [aba, setAba] = useState<"lista" | "relatorio">("lista");

	const carregar = () => api<{ promocoes: PromoLista[] }>("/promocoes").then((r) => setLista(r.promocoes));
	useEffect(() => {
		void carregar();
		api<{ products: Product[] }>("/products").then((r) => setProdutos(r.products.filter((p) => p.ativo)));
	}, []);
	const porId = useMemo(() => new Map(produtos.map((p) => [p.id, p])), [produtos]);

	async function salvar() {
		if (!f) return;
		setErro("");
		const body = {
			nome: f.nome, tipo: f.tipo, ativo: f.ativo, inicio: f.inicio || null, fim: f.fim || null, dias: f.dias.length ? f.dias : null,
			horaIni: f.horaIni || null, horaFim: f.horaFim || null, produtos: f.produtos,
			precoCent: f.tipo === "PRECO" ? parseCent(f.preco) || null : null,
			leve: f.tipo === "LEVE_PAGUE" ? Number(f.leve) || null : null,
			pague: f.tipo === "LEVE_PAGUE" ? Number(f.pague) || null : null,
			faixas: f.tipo === "QUANTIDADE" ? f.faixas.filter((x) => x.qtd || x.preco).map((x) => ({ qtd: Number(x.qtd), precoCent: parseCent(x.preco) })) : null,
			pctBp: f.tipo === "PAGAMENTO" ? Math.round(Number(f.pct.replace(",", ".")) * 100) || null : null,
			formas: f.tipo === "PAGAMENTO" ? f.formas : null,
		};
		if (body.faixas?.some((x) => !Number.isFinite(x.precoCent) || !Number.isInteger(x.qtd))) return setErro("Confira as faixas: quantidade inteira e preço (ex.: 6 e 4,50)");
		setSalvando(true);
		try {
			if (f.id) await api(`/promocoes/${f.id}`, { method: "PUT", body });
			else await api("/promocoes", { body });
			setF(null);
			await carregar();
		} catch (e) {
			setErro((e as Error).message);
		} finally {
			setSalvando(false);
		}
	}

	async function ligar(p: PromoLista) {
		await api(`/promocoes/${p.id}/ativo`, { body: { ativo: !p.ativo } }).catch((e) => setErro((e as Error).message));
		await carregar();
	}
	async function apagar(id: string) {
		await api(`/promocoes/${id}`, { method: "DELETE" }).catch((e) => setErro((e as Error).message));
		setExcluir(null);
		if (f?.id === id) setF(null);
		await carregar();
	}

	return (
		<div className="flex h-full flex-col gap-3 overflow-auto p-2 sm:p-3 lg:grid lg:grid-cols-[1fr_440px] lg:overflow-hidden">
			<section className="flex min-h-[50vh] flex-col rounded-xl bg-white shadow lg:min-h-0">
				<div className="flex flex-wrap items-center gap-2 border-b p-3">
					<div className="flex rounded-lg bg-slate-100 p-1 text-sm">
						{(["lista", "relatorio"] as const).map((a) => (
							<button key={a} onClick={() => setAba(a)} className={`rounded-md px-3 py-1.5 font-medium ${aba === a ? "bg-white shadow" : "text-slate-500"}`}>
								{a === "lista" ? "Promoções" : "Relatório"}
							</button>
						))}
					</div>
					<span className="flex-1" />
					<button onClick={() => (setErro(""), setF(vazio()))} className="rounded bg-emerald-600 px-3 py-2 text-sm font-semibold text-white hover:bg-emerald-500">
						+ Nova promoção
					</button>
				</div>
				{aba === "relatorio" ? (
					<Relatorio />
				) : (
					<div className="min-h-0 flex-1 overflow-auto">
						{lista === null ? (
							<p className="p-10 text-center text-slate-400">Carregando…</p>
						) : lista.length === 0 ? (
							<div className="mx-auto max-w-lg p-8 text-center text-sm text-slate-500">
								<p className="text-base font-semibold text-slate-700">Nenhuma promoção ainda</p>
								<p className="mt-2">
									Crie preço promocional, leve 3 pague 2, preço de atacado ou desconto no Pix. O caixa aplica sozinho na hora da venda, até sem internet, e o
									cupom mostra quanto o cliente economizou.
								</p>
							</div>
						) : (
							<ul className="divide-y">
								{lista.map((p) => {
									const s = situacao(p);
									return (
										<li key={p.id} className={`flex flex-wrap items-start gap-3 px-4 py-3 ${f?.id === p.id ? "bg-emerald-50" : ""}`}>
											<div className="min-w-0 flex-1">
												<div className="flex flex-wrap items-center gap-2">
													<b className="truncate">{p.nome}</b>
													<span className={`rounded-full px-2 py-0.5 text-xs font-medium ${s.cor}`}>{s.texto}</span>
												</div>
												<div className="text-sm text-orange-700">{descreverPromocao(p, brl)}</div>
												<div className="text-xs text-slate-500">
													{p.tipo === "PAGAMENTO"
														? "Na venda toda"
														: p.produtos.slice(0, 3).map((id) => porId.get(id)?.descricao ?? "produto").join(", ") + (p.produtos.length > 3 ? ` e mais ${p.produtos.length - 3}` : "")}
													{" · "}
													{periodo(p)}
												</div>
												{p.vendas > 0 && <div className="text-xs text-slate-500">{p.vendas} venda(s) · {brl(p.descontoCent)} de desconto dado</div>}
											</div>
											<div className="flex shrink-0 gap-1.5 text-sm">
												<button onClick={() => (setErro(""), setF(deProm(p)))} className="rounded px-2.5 py-1.5 ring-1 ring-slate-200 hover:bg-slate-50">Editar</button>
												<button onClick={() => void ligar(p)} className="rounded px-2.5 py-1.5 ring-1 ring-slate-200 hover:bg-slate-50">{p.ativo ? "Desligar" : "Ligar"}</button>
												{excluir === p.id ? (
													<button onClick={() => void apagar(p.id)} className="rounded bg-red-600 px-2.5 py-1.5 font-medium text-white">Confirmar</button>
												) : (
													<button onClick={() => setExcluir(p.id)} className="rounded px-2.5 py-1.5 text-red-700 ring-1 ring-red-200 hover:bg-red-50">Excluir</button>
												)}
											</div>
										</li>
									);
								})}
							</ul>
						)}
					</div>
				)}
			</section>

			<section className="rounded-xl bg-white p-4 shadow lg:overflow-auto">
				{!f ? (
					<div className="space-y-3 text-sm text-slate-600">
						<h2 className="text-lg font-semibold text-slate-900">Como funcionam</h2>
						<ul className="list-disc space-y-1.5 pl-5">
							<li>O caixa aplica a promoção sozinho ao bipar o produto, também sem internet (pelo relógio do aparelho).</li>
							<li>Promoções do mesmo produto não se somam: vale a que dá o menor preço ao cliente.</li>
							<li>O desconto no pagamento (ex.: 5% no Pix) entra por cima, quando a venda é paga toda nas formas escolhidas.</li>
							<li>Promoção não gasta o limite de desconto do operador; o desconto manual (F4) continua valendo por cima.</li>
							<li>Na NFC-e o item sai com o preço cheio e o desconto da promoção.</li>
							<li>O orçamento guarda o preço promocional do dia até a validade; a troca devolve o valor realmente pago.</li>
						</ul>
					</div>
				) : (
					<div className="space-y-4">
						<h2 className="text-lg font-semibold">{f.id ? "Editar promoção" : "Nova promoção"}</h2>
						<div className="grid grid-cols-2 gap-2">
							{TIPOS.map((t) => (
								<button
									key={t.tipo}
									type="button"
									onClick={() => setF({ ...f, tipo: t.tipo })}
									className={`rounded-lg px-3 py-2 text-left text-sm ring-1 ${f.tipo === t.tipo ? "bg-emerald-50 font-semibold text-emerald-800 ring-emerald-400" : "ring-slate-200 hover:bg-slate-50"}`}
								>
									{t.rotulo}
								</button>
							))}
						</div>
						<p className="text-xs text-slate-500">{TIPOS.find((t) => t.tipo === f.tipo)!.ajuda}</p>
						<label className="block text-sm">
							Nome da promoção
							<input value={f.nome} onChange={(e) => setF({ ...f, nome: e.target.value })} placeholder="Ex.: Semana do café" className={`${input} mt-1 w-full`} maxLength={80} />
						</label>

						{f.tipo !== "PAGAMENTO" && <EscolherProdutos produtos={produtos} escolhidos={f.produtos} onMudar={(produtos) => setF({ ...f, produtos })} />}

						{f.tipo === "PRECO" && (
							<label className="block text-sm">
								Preço promocional (R$)
								<input value={f.preco} onChange={(e) => setF({ ...f, preco: e.target.value })} inputMode="decimal" placeholder="8,90" className={`${input} mt-1 w-40`} />
								{f.produtos.length === 1 && porId.get(f.produtos[0]) && <span className="ml-2 text-xs text-slate-500">preço normal {brl(porId.get(f.produtos[0])!.preco_cent)}</span>}
							</label>
						)}
						{f.tipo === "LEVE_PAGUE" && (
							<div className="flex items-center gap-2 text-sm">
								Leve <input value={f.leve} onChange={(e) => setF({ ...f, leve: e.target.value })} inputMode="numeric" className={`${input} w-16`} />
								pague <input value={f.pague} onChange={(e) => setF({ ...f, pague: e.target.value })} inputMode="numeric" className={`${input} w-16`} />
							</div>
						)}
						{f.tipo === "QUANTIDADE" && (
							<div className="space-y-2 text-sm">
								{f.faixas.map((x, k) => (
									<div key={k} className="flex items-center gap-2">
										A partir de
										<input value={x.qtd} onChange={(e) => setF({ ...f, faixas: f.faixas.map((y, n) => (n === k ? { ...y, qtd: e.target.value } : y)) })} inputMode="numeric" placeholder="6" className={`${input} w-16`} />
										un., R$
										<input value={x.preco} onChange={(e) => setF({ ...f, faixas: f.faixas.map((y, n) => (n === k ? { ...y, preco: e.target.value } : y)) })} inputMode="decimal" placeholder="4,50" className={`${input} w-24`} />
										cada
										{f.faixas.length > 1 && (
											<button type="button" onClick={() => setF({ ...f, faixas: f.faixas.filter((_, n) => n !== k) })} className="text-red-600" aria-label="Tirar faixa">✕</button>
										)}
									</div>
								))}
								{f.faixas.length < 10 && (
									<button type="button" onClick={() => setF({ ...f, faixas: [...f.faixas, { qtd: "", preco: "" }] })} className="text-emerald-700 hover:underline">
										+ outra faixa
									</button>
								)}
							</div>
						)}
						{f.tipo === "PAGAMENTO" && (
							<div className="space-y-2 text-sm">
								<label className="flex items-center gap-2">
									Desconto de <input value={f.pct} onChange={(e) => setF({ ...f, pct: e.target.value })} inputMode="decimal" className={`${input} w-20`} /> % na venda paga toda em:
								</label>
								<div className="flex flex-wrap gap-2">
									{FORMAS.map(([id, rot]) => (
										<label key={id} className="flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 ring-1 ring-slate-200">
											<input type="checkbox" checked={f.formas.includes(id)} onChange={(e) => setF({ ...f, formas: e.target.checked ? [...f.formas, id] : f.formas.filter((x) => x !== id) })} />
											{rot}
										</label>
									))}
								</div>
							</div>
						)}

						<fieldset className="space-y-2 rounded-lg p-3 text-sm ring-1 ring-slate-200">
							<legend className="px-1 text-xs font-semibold uppercase tracking-wide text-slate-500">Quando vale (opcional)</legend>
							<div className="flex flex-wrap items-center gap-2">
								De <input type="date" value={f.inicio} onChange={(e) => setF({ ...f, inicio: e.target.value })} className={input} />
								até <input type="date" value={f.fim} onChange={(e) => setF({ ...f, fim: e.target.value })} className={input} />
							</div>
							<div className="flex flex-wrap gap-1.5">
								{DIAS.map((d, k) => (
									<button
										key={d}
										type="button"
										onClick={() => setF({ ...f, dias: f.dias.includes(k) ? f.dias.filter((x) => x !== k) : [...f.dias, k] })}
										className={`rounded-full px-2.5 py-1 text-xs ring-1 ${f.dias.includes(k) ? "bg-emerald-600 text-white ring-emerald-600" : "ring-slate-200"}`}
									>
										{d}
									</button>
								))}
								<span className="self-center text-xs text-slate-400">{f.dias.length ? "" : "todos os dias"}</span>
							</div>
							<div className="flex flex-wrap items-center gap-2">
								Das <input type="time" value={f.horaIni} onChange={(e) => setF({ ...f, horaIni: e.target.value })} className={input} />
								às <input type="time" value={f.horaFim} onChange={(e) => setF({ ...f, horaFim: e.target.value })} className={input} />
								<span className="text-xs text-slate-400">(happy hour; em branco = o dia todo)</span>
							</div>
						</fieldset>
						<label className="flex items-center gap-2 text-sm">
							<input type="checkbox" checked={f.ativo} onChange={(e) => setF({ ...f, ativo: e.target.checked })} /> Promoção ligada
						</label>
						{erro && <p className="rounded bg-red-50 px-3 py-2 text-sm text-red-700">{erro}</p>}
						<div className="flex gap-2">
							<button disabled={salvando} onClick={() => void salvar()} className="flex-1 rounded bg-emerald-600 py-2.5 font-semibold text-white hover:bg-emerald-500 disabled:opacity-60">
								{salvando ? "Salvando…" : "Salvar promoção"}
							</button>
							<button onClick={() => setF(null)} className="rounded px-4 ring-1 ring-slate-200 hover:bg-slate-50">Cancelar</button>
						</div>
						<p className="text-xs text-slate-500">Os caixas recebem a promoção em até 5 minutos (ou ao abrir o caixa).</p>
					</div>
				)}
			</section>
		</div>
	);
}

function EscolherProdutos({ produtos, escolhidos, onMudar }: { produtos: Product[]; escolhidos: string[]; onMudar: (ids: string[]) => void }) {
	const [busca, setBusca] = useState("");
	const t = busca.trim().toLowerCase();
	const achados = t.length < 2 ? [] : produtos.filter((p) => !escolhidos.includes(p.id) && `${p.descricao} ${p.codigo ?? ""} ${p.ean ?? ""}`.toLowerCase().includes(t)).slice(0, 8);
	const porId = new Map(produtos.map((p) => [p.id, p]));
	return (
		<div className="text-sm">
			<label className="block">
				Produtos
				<input value={busca} onChange={(e) => setBusca(e.target.value)} placeholder="Busque pelo nome, código ou EAN" className={`${input} mt-1 w-full`} />
			</label>
			{achados.length > 0 && (
				<ul className="mt-1 max-h-48 overflow-auto rounded ring-1 ring-slate-200">
					{achados.map((p) => (
						<li key={p.id}>
							<button type="button" onClick={() => (onMudar([...escolhidos, p.id]), setBusca(""))} className="flex w-full justify-between px-3 py-1.5 text-left hover:bg-emerald-50">
								<span>{p.descricao}</span>
								<span className="tabular-nums text-slate-500">{brl(p.preco_cent)}</span>
							</button>
						</li>
					))}
				</ul>
			)}
			{escolhidos.length > 0 && (
				<ul className="mt-2 flex flex-wrap gap-1.5">
					{escolhidos.map((id) => (
						<li key={id} className="flex items-center gap-1 rounded-full bg-slate-100 py-0.5 pl-2.5 pr-1 text-xs">
							{porId.get(id)?.descricao ?? "produto"} {porId.get(id) && <span className="text-slate-500">{brl(porId.get(id)!.preco_cent)}</span>}
							<button type="button" onClick={() => onMudar(escolhidos.filter((x) => x !== id))} className="rounded-full px-1.5 hover:bg-slate-200" aria-label="Tirar produto">✕</button>
						</li>
					))}
				</ul>
			)}
		</div>
	);
}

function Relatorio() {
	const hoje = momentoBrasilia(new Date()).dia;
	const [de, setDe] = useState(`${hoje.slice(0, 8)}01`);
	const [ate, setAte] = useState(hoje);
	const [r, setR] = useState<{ linhas: { id: string; nome: string; tipo: string | null; excluida: boolean; vendas: number; qtdMilesimos: number | null; brutoCent: number; descontoCent: number }[]; totalDescontoCent: number } | null>(null);
	const [erro, setErro] = useState("");
	useEffect(() => {
		setErro("");
		api<NonNullable<typeof r>>(`/promocoes/relatorio?de=${de}&ate=${ate}`).then(setR).catch((e) => setErro((e as Error).message));
	}, [de, ate]);
	return (
		<div className="min-h-0 flex-1 overflow-auto p-3 text-sm">
			<div className="flex flex-wrap items-center gap-2">
				De <input type="date" value={de} onChange={(e) => setDe(e.target.value)} className={input} />
				até <input type="date" value={ate} onChange={(e) => setAte(e.target.value)} className={input} />
			</div>
			{erro && <p className="mt-3 text-red-700">{erro}</p>}
			{r && (
				<>
					<table className="mt-3 w-full">
						<thead className="text-left text-slate-500">
							<tr>
								<th className="py-2">Promoção</th>
								<th className="text-right">Vendas</th>
								<th className="text-right">Qtd</th>
								<th className="text-right">Vendido (cheio)</th>
								<th className="text-right">Desconto dado</th>
							</tr>
						</thead>
						<tbody>
							{r.linhas.map((l) => (
								<tr key={l.id} className="border-t">
									<td className="py-2">{l.nome}{l.excluida && <span className="ml-1 text-xs text-slate-400">(excluída)</span>}</td>
									<td className="text-right tabular-nums">{l.vendas}</td>
									<td className="text-right tabular-nums">{l.qtdMilesimos === null ? "—" : (l.qtdMilesimos / 1000).toLocaleString("pt-BR")}</td>
									<td className="text-right tabular-nums">{brl(l.brutoCent)}</td>
									<td className="text-right font-semibold tabular-nums text-orange-700">{brl(l.descontoCent)}</td>
								</tr>
							))}
							{r.linhas.length === 0 && (
								<tr>
									<td colSpan={5} className="py-8 text-center text-slate-400">Nenhuma venda com promoção no período.</td>
								</tr>
							)}
						</tbody>
						{r.linhas.length > 0 && (
							<tfoot>
								<tr className="border-t font-semibold">
									<td className="py-2" colSpan={4}>Total de desconto em promoções</td>
									<td className="text-right tabular-nums text-orange-700">{brl(r.totalDescontoCent)}</td>
								</tr>
							</tfoot>
						)}
					</table>
					<p className="mt-2 text-xs text-slate-500">Vendas canceladas ficam de fora. "Vendido (cheio)" é o valor dos itens antes da promoção.</p>
				</>
			)}
		</div>
	);
}
