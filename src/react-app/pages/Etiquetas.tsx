import { useEffect, useMemo, useRef, useState } from "react";
import { api, brl, type Me, type Product } from "../lib/api";
import { simbologiaPara } from "../lib/codigobarras";
import type { Promocao } from "../lib/promocoes";
import { CHAVE, documentoEtiquetas, FORMATOS, PADRAO, promoDoProduto, type Config, type Linha } from "../lib/etiquetas";

/**
 * Engrenagem › Etiquetas (todos os planos): etiqueta de gôndola (preço grande, com a promoção) e etiqueta de
 * código de barras (para colar no produto). Folha A4 comum, folha adesiva Pimaco ou impressora de etiquetas (rolo).
 * Tudo montado no navegador; a impressão abre a janela do navegador (dá para salvar em PDF).
 */

export default function Etiquetas({ me }: { me: Me }) {
	const [produtos, setProdutos] = useState<Product[]>([]);
	const [estoque, setEstoque] = useState(new Map<string, number | null>());
	const [promos, setPromos] = useState<Promocao[]>([]);
	const [linhas, setLinhas] = useState<Linha[]>([]);
	const [busca, setBusca] = useState("");
	const [desde, setDesde] = useState(() => new Date(Date.now() - 7 * 864e5 - 3 * 3600e3).toISOString().slice(0, 10));
	const [inicio, setInicio] = useState(1);
	const [aviso, setAviso] = useState("");
	const [cfg, setCfg] = useState<Config>(() => {
		try {
			return { ...PADRAO, ...(JSON.parse(localStorage.getItem(CHAVE) ?? "{}") as Partial<Config>) };
		} catch {
			return PADRAO;
		}
	});
	const buscaRef = useRef<HTMLInputElement>(null);
	useEffect(() => localStorage.setItem(CHAVE, JSON.stringify(cfg)), [cfg]);
	useEffect(() => {
		api<{ products: Product[] }>("/products").then((r) => setProdutos(r.products.filter((p) => p.ativo && !p.servico)));
		api<{ produtos: { id: string; estoque_milesimos: number | null }[] }>("/estoque").then((r) => setEstoque(new Map(r.produtos.map((x) => [x.id, x.estoque_milesimos])))).catch(() => undefined);
		api<{ promocoes: Promocao[] }>("/promocoes/caixa").then((r) => setPromos(r.promocoes)).catch(() => undefined);
	}, []);

	const f = FORMATOS.find((x) => x.id === cfg.formato) ?? FORMATOS[0];
	const t = busca.trim().toLowerCase();
	const achados = t.length < 2 ? [] : produtos.filter((p) => `${p.descricao} ${p.codigo ?? ""} ${p.ean ?? ""}`.toLowerCase().includes(t)).slice(0, 8);

	function incluir(lista: Product[], qtd?: (p: Product) => number) {
		setLinhas((ls) => {
			const m = new Map(ls.map((l) => [l.p.id, l]));
			for (const p of lista) if (!m.has(p.id)) m.set(p.id, { p, qtd: qtd ? qtd(p) : 1 });
			return [...m.values()];
		});
		setAviso(lista.length ? "" : "Nenhum produto encontrado.");
	}
	function bipar() {
		const exato = produtos.find((p) => p.ean === busca.trim() || p.codigo === busca.trim());
		const p = exato ?? (achados.length === 1 ? achados[0] : null);
		if (!p) return setAviso(`"${busca}" não encontrado`);
		// bipar o mesmo produto de novo soma 1
		setLinhas((ls) => (ls.some((l) => l.p.id === p.id) ? ls.map((l) => (l.p.id === p.id ? { ...l, qtd: l.qtd + 1 } : l)) : [...ls, { p, qtd: 1 }]));
		setBusca("");
		setAviso("");
	}
	/** Validade: o que vence nos próximos 7 dias (para a etiqueta de oferta e girar antes de vencer). */
	const vencendo = () =>
		api<{ remessas: { product_id: string; dias: number }[] }>("/validade")
			.then((r) => {
				const ids = new Set(r.remessas.filter((x) => x.dias >= 0 && x.dias <= 7).map((x) => x.product_id));
				incluir(produtos.filter((p) => ids.has(p.id)));
			})
			.catch((e) => setAviso((e as Error).message));
	const emPromocao = () => incluir(produtos.filter((p) => promoDoProduto(p, promos)));
	const alterados = () => incluir(produtos.filter((p) => p.preco_alterado_em && p.preco_alterado_em >= new Date(`${desde}T03:00:00Z`).toISOString()));
	const qtdEstoque = (p: Product) => Math.max(1, Math.ceil((estoque.get(p.id) ?? 1000) / 1000));

	const doc = useMemo(() => documentoEtiquetas(linhas, cfg, promos, inicio), [linhas, cfg, promos, inicio]);
	const previa = useMemo(() => documentoEtiquetas(linhas.length ? linhas.slice(0, 1).map((l) => ({ ...l, qtd: 1 })) : [], cfg, promos, 1, false), [linhas, cfg, promos]);
	const semCodigo = cfg.modelo === "codigo" ? linhas.filter((l) => !simbologiaPara(l.p.ean || l.p.codigo || "")).length : 0;
	const porFolha = f.cols ? f.cols * f.linhas! : 0;

	function imprimir() {
		const w = window.open("", "_blank");
		if (!w) return setAviso("O navegador bloqueou a janela de impressão. Permita pop-ups para o PDV.");
		w.document.write(doc.html.replace("</body>", "<script>onload=()=>setTimeout(()=>print(),300)</script></body>"));
		w.document.close();
	}

	const campo = "rounded-lg bg-white px-3 py-2 ring-1 ring-slate-200 focus:outline-none focus:ring-2 focus:ring-emerald-500";
	const grupos = [...new Set(FORMATOS.map((x) => x.grupo))];
	return (
		<div className="flex h-full flex-col gap-3 overflow-auto p-2 sm:p-3 lg:grid lg:grid-cols-[1fr_420px] lg:overflow-hidden">
			<section className="flex min-h-[50vh] flex-col rounded-xl bg-white shadow lg:min-h-0">
				<div className="space-y-2 border-b p-3">
					<h1 className="text-lg font-semibold">Etiquetas</h1>
					<div className="relative">
						<input
							ref={buscaRef}
							value={busca}
							onChange={(e) => setBusca(e.target.value)}
							onKeyDown={(e) => e.key === "Enter" && busca.trim() && bipar()}
							placeholder="Bipe o código de barras ou busque o produto"
							className={`${campo} w-full`}
						/>
						{achados.length > 0 && (
							<ul className="absolute inset-x-0 top-full z-10 mt-1 max-h-64 overflow-auto rounded-lg bg-white shadow-lg ring-1 ring-slate-200">
								{achados.map((p) => (
									<li key={p.id}>
										<button onClick={() => (incluir([p]), setBusca(""), buscaRef.current?.focus())} className="flex w-full justify-between px-3 py-2 text-left text-sm hover:bg-emerald-50">
											<span>{p.descricao}</span>
											<span className="tabular-nums text-slate-500">{brl(p.preco_cent)}</span>
										</button>
									</li>
								))}
							</ul>
						)}
					</div>
					<div className="flex flex-wrap items-center gap-2 text-sm">
						<button onClick={vencendo} title="Produtos com validade nos próximos 7 dias (Estoque › Validade)" className="rounded-lg px-3 py-1.5 ring-1 ring-red-200 text-red-800 hover:bg-red-50">+ Vencendo em 7 dias</button>
						<button onClick={emPromocao} className="rounded-lg px-3 py-1.5 ring-1 ring-orange-300 text-orange-800 hover:bg-orange-50">+ Produtos em promoção</button>
						<span className="flex items-center gap-1.5 rounded-lg px-2 py-1 ring-1 ring-slate-200">
							<button onClick={alterados} className="font-medium text-emerald-700 hover:underline">+ Preço novo ou alterado desde</button>
							<input type="date" value={desde} onChange={(e) => setDesde(e.target.value)} className="rounded border-0 bg-transparent p-0 text-sm" />
						</span>
						<button onClick={() => incluir(produtos)} className="rounded-lg px-3 py-1.5 ring-1 ring-slate-200 hover:bg-slate-50">+ Todos os produtos ({produtos.length})</button>
						{linhas.length > 0 && <button onClick={() => setLinhas([])} className="ml-auto text-red-700 hover:underline">Limpar lista</button>}
					</div>
					{aviso && <p className="text-sm text-red-700">{aviso}</p>}
				</div>
				<div className="min-h-0 flex-1 overflow-auto">
					{linhas.length === 0 ? (
						<p className="p-10 text-center text-sm text-slate-400">Bipe ou busque os produtos, ou use os botões acima. Cada produto pode ter quantas etiquetas quiser.</p>
					) : (
						<table className="w-full text-sm">
							<thead className="sticky top-0 bg-slate-50 text-left text-slate-500">
								<tr>
									<th className="px-3 py-2">Produto</th>
									<th className="text-right">Preço</th>
									<th className="px-3 text-right">Etiquetas</th>
									<th className="w-8" />
								</tr>
							</thead>
							<tbody>
								{linhas.map((l, n) => {
									const pr = promoDoProduto(l.p, promos);
									const est = estoque.get(l.p.id);
									return (
										<tr key={l.p.id} className="border-t">
											<td className="px-3 py-1.5">
												{l.p.descricao}
												<span className="block text-xs text-slate-400">
													{l.p.ean || l.p.codigo || <span className="text-amber-700">sem código de barras</span>}
													{pr && <span className="ml-2 rounded-full bg-orange-100 px-1.5 text-orange-700">{pr.nome}</span>}
												</span>
											</td>
											<td className="text-right tabular-nums">{brl(l.p.preco_cent)}</td>
											<td className="px-3 text-right">
												<input
													type="number"
													min={0}
													max={999}
													value={l.qtd}
													onChange={(e) => setLinhas((ls) => ls.map((x, k) => (k === n ? { ...x, qtd: Math.min(999, Math.max(0, Math.floor(Number(e.target.value) || 0))) } : x)))}
													className="w-16 rounded px-2 py-1 text-right ring-1 ring-slate-200"
												/>
												{est != null && est > 0 && (
													<button onClick={() => setLinhas((ls) => ls.map((x, k) => (k === n ? { ...x, qtd: Math.min(999, qtdEstoque(x.p)) } : x)))} title="Uma etiqueta por unidade em estoque" className="ml-1 text-xs text-emerald-700 hover:underline">
														= estoque
													</button>
												)}
											</td>
											<td>
												<button onClick={() => setLinhas((ls) => ls.filter((_, k) => k !== n))} aria-label="Tirar" className="px-2 text-slate-400 hover:text-red-700">×</button>
											</td>
										</tr>
									);
								})}
							</tbody>
						</table>
					)}
				</div>
			</section>

			<section className="space-y-3 rounded-xl bg-white p-4 shadow lg:overflow-auto">
				<div className="grid grid-cols-2 gap-2">
					{(
						[
							["gondola", "Gôndola", "Preço grande e a promoção"],
							["codigo", "Código de barras", "Para colar no produto"],
						] as const
					).map(([id, t, s]) => (
						<button key={id} onClick={() => setCfg({ ...cfg, modelo: id, formato: id === "codigo" && cfg.formato === "a4-8" ? "a4256" : cfg.formato })} className={`rounded-lg px-3 py-2 text-left ring-1 ${cfg.modelo === id ? "bg-emerald-50 ring-emerald-400" : "ring-slate-200 hover:bg-slate-50"}`}>
							<b className="block text-sm">{t}</b>
							<span className="text-xs text-slate-500">{s}</span>
						</button>
					))}
				</div>
				<label className="block text-sm">
					Papel
					<select value={cfg.formato} onChange={(e) => (setCfg({ ...cfg, formato: e.target.value }), setInicio(1))} className={`${campo} mt-1 w-full`}>
						{grupos.map((g) => (
							<optgroup key={g} label={g}>
								{FORMATOS.filter((x) => x.grupo === g).map((x) => (
									<option key={x.id} value={x.id}>{x.nome}</option>
								))}
							</optgroup>
						))}
					</select>
				</label>
				<div className="flex flex-wrap gap-x-4 gap-y-1 text-sm">
					{cfg.modelo === "codigo" ? (
						<label className="flex items-center gap-1.5"><input type="checkbox" checked={cfg.preco} onChange={(e) => setCfg({ ...cfg, preco: e.target.checked })} /> Mostrar o preço</label>
					) : (
						<>
							<label className="flex items-center gap-1.5"><input type="checkbox" checked={cfg.promo} onChange={(e) => setCfg({ ...cfg, promo: e.target.checked })} /> Mostrar promoções</label>
							<label className="flex items-center gap-1.5"><input type="checkbox" checked={cfg.codigo} onChange={(e) => setCfg({ ...cfg, codigo: e.target.checked })} /> Código no rodapé</label>
						</>
					)}
				</div>
				{f.cols && (
					<label className="flex items-center gap-2 text-sm">
						Começar na etiqueta nº
						<input type="number" min={1} max={porFolha} value={inicio} onChange={(e) => setInicio(Math.min(porFolha, Math.max(1, Math.floor(Number(e.target.value) || 1))))} className="w-16 rounded px-2 py-1 ring-1 ring-slate-200" />
						<span className="text-xs text-slate-400">(para aproveitar folha já usada)</span>
					</label>
				)}
				<details className="text-sm">
					<summary className="cursor-pointer text-slate-600">Ajuste fino da posição (se sair deslocado)</summary>
					<div className="mt-2 flex flex-wrap items-center gap-2">
						Direita
						<input type="number" step={0.5} value={cfg.ajusteX} onChange={(e) => setCfg({ ...cfg, ajusteX: Number(e.target.value) || 0 })} className="w-20 rounded px-2 py-1 ring-1 ring-slate-200" /> mm · Abaixo
						<input type="number" step={0.5} value={cfg.ajusteY} onChange={(e) => setCfg({ ...cfg, ajusteY: Number(e.target.value) || 0 })} className="w-20 rounded px-2 py-1 ring-1 ring-slate-200" /> mm
					</div>
					<p className="mt-1 text-xs text-slate-500">Na janela de impressão, deixe a escala em 100% (tamanho real) e as margens em "nenhuma".</p>
				</details>

				<div>
					<div className="mb-1 text-xs font-medium uppercase tracking-wide text-slate-500">Prévia</div>
					{linhas.length ? (
						<div className="grid place-items-center rounded-lg bg-slate-100 p-3">
							<iframe
								title="Prévia da etiqueta"
								srcDoc={previa.html.replace("<style>", `<style>body{margin:0}.pg{width:${f.w}mm!important;height:${f.h}mm!important;page-break-after:auto}.pg>div{left:0!important;top:0!important}`)}
								style={{ width: `${f.w}mm`, height: `${f.h}mm`, background: "#fff", border: 0, boxShadow: "0 1px 3px rgb(0 0 0 / .2)" }}
							/>
						</div>
					) : (
						<p className="rounded-lg bg-slate-50 p-6 text-center text-sm text-slate-400">Inclua um produto para ver a etiqueta.</p>
					)}
				</div>
				{semCodigo > 0 && <p className="rounded bg-amber-50 px-3 py-2 text-sm text-amber-900">{semCodigo} produto(s) sem código de barras nem código interno: a etiqueta sai sem as barras. Cadastre um código em Produtos.</p>}
				<button disabled={!doc.total} onClick={imprimir} className="w-full rounded-xl bg-emerald-600 py-3 font-semibold text-white hover:bg-emerald-500 disabled:opacity-50">
					Imprimir {doc.total} etiqueta{doc.total === 1 ? "" : "s"}
					{f.cols && doc.total ? ` (${Math.ceil((doc.total + inicio - 1) / porFolha)} folha${Math.ceil((doc.total + inicio - 1) / porFolha) === 1 ? "" : "s"})` : ""}
				</button>
				<p className="text-xs text-slate-500">
					{f.grupo === "Impressora de etiquetas (rolo)"
						? "Na impressora de etiquetas (Argox, Zebra, Elgin…), configure no driver o tamanho da etiqueta igual ao escolhido."
						: "Dica: imprima primeiro numa folha comum e confira contra a folha de etiquetas, contra a luz."}{" "}
					Dá também para salvar em PDF na janela de impressão.
				</p>
				<p className="text-[11px] text-slate-400">{me.tenant.nome_fantasia || me.tenant.razao_social}</p>
			</section>
		</div>
	);
}
