import { useEffect, useMemo, useState, type FormEvent } from "react";
import { api, brl, eixosGrade, parseCent, parseQtd, type Product } from "../lib/api";

/**
 * Grade de tamanho e cor. Cada combinação é um produto comum (código de barras, estoque e preço próprios)
 * com o mesmo grade_id. Aqui: escolha da combinação no caixa e cadastro/edição do modelo.
 */

/** Agrupa a lista: produtos simples ficam como estão; cada grade vira um item só (o primeiro da grade). */
export function agruparGrades(lista: Product[]) {
	const grupos = new Map<string, Product[]>();
	const saida: { p: Product; variantes: Product[] | null }[] = [];
	for (const p of lista) {
		if (!p.grade_id) {
			saida.push({ p, variantes: null });
			continue;
		}
		const g = grupos.get(p.grade_id);
		if (g) g.push(p);
		else {
			const novo = [p];
			grupos.set(p.grade_id, novo);
			saida.push({ p, variantes: novo });
		}
	}
	return saida;
}

export const faixaPreco = (vars: Product[]) => {
	const ps = vars.map((v) => v.preco_cent);
	const min = Math.min(...ps);
	const max = Math.max(...ps);
	return min === max ? brl(min) : `${brl(min)} a ${brl(max)}`;
};

/** Janela do caixa: o operador toca no tamanho/cor. Produto só com tamanhos (ou só cores) vira uma fileira de botões. */
export function EscolherGrade({ variantes, onEscolher, onFechar }: { variantes: Product[]; onEscolher: (p: Product) => void; onFechar: () => void }) {
	const { tams, cores, achar } = useMemo(() => eixosGrade(variantes), [variantes]);
	const nome = variantes[0]?.grade_nome ?? variantes[0]?.descricao ?? "";
	const precoBase = variantes[0]?.preco_cent ?? 0;
	useEffect(() => {
		const k = (e: KeyboardEvent) => e.key === "Escape" && (e.preventDefault(), onFechar());
		window.addEventListener("keydown", k);
		return () => window.removeEventListener("keydown", k);
	}, [onFechar]);
	const botao = (p: Product | undefined, rotulo: string) =>
		p ? (
			<button
				key={p.id}
				onClick={() => onEscolher(p)}
				className="min-h-12 rounded-xl bg-white px-3 py-2 font-semibold ring-1 ring-slate-200 hover:bg-emerald-50 hover:ring-emerald-400"
			>
				{rotulo}
				{p.preco_cent !== precoBase && <span className="block text-xs font-normal text-slate-500">{brl(p.preco_cent)}</span>}
			</button>
		) : (
			<span key={rotulo} className="grid min-h-12 place-items-center rounded-xl bg-slate-50 text-xs text-slate-300">—</span>
		);
	return (
		<div className="fixed inset-0 z-30 grid place-items-center bg-slate-900/50 p-2 backdrop-blur-sm sm:p-4" onClick={onFechar}>
			<div className="max-h-[92vh] w-full max-w-3xl overflow-auto rounded-3xl bg-white p-4 shadow-2xl sm:p-6" onClick={(e) => e.stopPropagation()}>
				<div className="mb-4 flex items-start gap-3">
					<div>
						<h2 className="text-xl font-semibold">{nome}</h2>
						<p className="text-sm text-slate-500">Escolha {tams.length && cores.length ? "o tamanho e a cor" : tams.length ? "o tamanho" : "a cor"} · {brl(precoBase)}</p>
					</div>
					<button onClick={onFechar} className="ml-auto rounded-lg px-2 py-1 text-slate-400 hover:bg-slate-100" title="Fechar (Esc)">✕</button>
				</div>
				{tams.length && cores.length ? (
					<div className="overflow-x-auto p-1">
						<div className="grid gap-2" style={{ gridTemplateColumns: `minmax(5rem,auto) repeat(${tams.length}, minmax(3.5rem,1fr))` }}>
							<span />
							{tams.map((t) => (
								<span key={t} className="text-center text-sm font-semibold text-slate-500">{t}</span>
							))}
							{cores.map((c) => (
								<div key={c} className="contents">
									<span className="self-center text-sm font-medium">{c}</span>
									{tams.map((t) => botao(achar(t, c), t))}
								</div>
							))}
						</div>
					</div>
				) : (
					<div className="grid grid-cols-3 gap-2 sm:grid-cols-6">{(tams.length ? tams : cores).map((x) => botao(tams.length ? achar(x, null) : achar(null, x), x))}</div>
				)}
			</div>
		</div>
	);
}

const input = "rounded border border-slate-300 px-3 py-2 focus:border-slate-900 focus:outline-none";
const separar = (s: string) => s.split(/[,;\n]/).map((x) => x.trim()).filter(Boolean);
const PRONTOS: [string, string][] = [
	["P M G GG", "P, M, G, GG"],
	["PP ao XG", "PP, P, M, G, GG, XG"],
	["34 ao 44", "34, 36, 38, 40, 42, 44"],
	["Calçados 33 ao 44", "33, 34, 35, 36, 37, 38, 39, 40, 41, 42, 43, 44"],
	["Infantil 2 ao 16", "2, 4, 6, 8, 10, 12, 14, 16"],
];

interface Perfil { id: string; nome: string }

/** Cadastro de um modelo novo com grade. */
export function NovaGrade({ perfis, onSalvo, onCancelar }: { perfis: Perfil[]; onSalvo: () => void; onCancelar: () => void }) {
	const [tamTxt, setTamTxt] = useState("");
	const [corTxt, setCorTxt] = useState("");
	const [extra, setExtra] = useState<Record<string, { ean: string; estoque: string }>>({});
	const [erro, setErro] = useState("");
	const [ocupado, setOcupado] = useState(false);
	const tams = separar(tamTxt);
	const cores = separar(corTxt);
	const combos = (tams.length ? tams : [null]).flatMap((t) => (cores.length ? cores : [null]).map((c) => ({ t, c, k: `${t ?? ""}|${c ?? ""}` })));
	const temCombos = tams.length > 0 || cores.length > 0;

	async function salvar(e: FormEvent<HTMLFormElement>) {
		e.preventDefault();
		setErro("");
		const f = Object.fromEntries(new FormData(e.currentTarget)) as Record<string, string>;
		if (!temCombos) return setErro("Informe os tamanhos, as cores ou os dois");
		const variantes = [];
		for (const x of combos) {
			const v = extra[x.k];
			const est = v?.estoque.trim() ? parseQtd(v.estoque) : null;
			if (est !== null && (!Number.isFinite(est) || est < 0 || est % 1000)) return setErro(`Estoque inválido em ${[x.t, x.c].filter(Boolean).join(" ")}`);
			variantes.push({ tam: x.t, cor: x.c, ean: v?.ean.trim() || null, estoqueInicialMilesimos: est });
		}
		setOcupado(true);
		try {
			await api("/products/grade", {
				body: {
					nome: f.nome, codigoBase: f.codigo || null, precoCent: parseCent(f.preco), ncm: f.ncm.replace(/\D/g, ""), cest: f.cest || null,
					fiscalProfileId: f.fiscalProfileId || null, favorito: f.favorito === "on", tamanhos: tams, cores, variantes,
				},
			});
			onSalvo();
		} catch (err) {
			setErro((err as Error).message);
		} finally {
			setOcupado(false);
		}
	}

	return (
		<form onSubmit={salvar} className="space-y-2">
			<input name="nome" placeholder="Nome do modelo (ex.: Camiseta básica)" required className={`${input} w-full`} />
			<div className="grid grid-cols-2 gap-2">
				<input name="preco" inputMode="decimal" placeholder="Preço (R$)" required className={input} />
				<input name="codigo" placeholder="Código interno (opcional)" title="Cada tamanho/cor ganha o código com -1, -2…" className={input} />
				<input name="ncm" inputMode="numeric" placeholder="NCM (8 dígitos)" required className={input} />
				<input name="cest" placeholder="CEST (se tiver ST)" className={input} />
			</div>
			<label className="block text-sm font-medium text-slate-600">Tamanhos (separe por vírgula)</label>
			<input value={tamTxt} onChange={(e) => setTamTxt(e.target.value)} placeholder="P, M, G, GG" className={`${input} w-full`} />
			<div className="flex flex-wrap gap-1">
				{PRONTOS.map(([r, v]) => (
					<button key={r} type="button" onClick={() => setTamTxt(v)} className="rounded-full bg-slate-100 px-2.5 py-0.5 text-xs hover:bg-slate-200">{r}</button>
				))}
			</div>
			<label className="block text-sm font-medium text-slate-600">Cores (separe por vírgula, opcional)</label>
			<input value={corTxt} onChange={(e) => setCorTxt(e.target.value)} placeholder="Branca, Preta, Azul" className={`${input} w-full`} />
			{temCombos && (
				<div className="max-h-64 overflow-auto rounded ring-1 ring-slate-200">
					<table className="w-full text-sm">
						<thead className="sticky top-0 bg-slate-50 text-left text-xs text-slate-500">
							<tr><th className="px-2 py-1">{combos.length} combinações</th><th>Código de barras</th><th className="pr-2">Estoque</th></tr>
						</thead>
						<tbody>
							{combos.map((x) => (
								<tr key={x.k} className="border-t">
									<td className="px-2 py-1">{[x.t, x.c].filter(Boolean).join(" · ")}</td>
									<td><input inputMode="numeric" value={extra[x.k]?.ean ?? ""} onChange={(e) => setExtra((s) => ({ ...s, [x.k]: { estoque: s[x.k]?.estoque ?? "", ean: e.target.value } }))} placeholder="opcional" className="w-full rounded border border-slate-200 px-2 py-1" /></td>
									<td className="pr-2"><input inputMode="numeric" value={extra[x.k]?.estoque ?? ""} onChange={(e) => setExtra((s) => ({ ...s, [x.k]: { ean: s[x.k]?.ean ?? "", estoque: e.target.value } }))} placeholder="—" className="w-16 rounded border border-slate-200 px-2 py-1 text-right" /></td>
								</tr>
							))}
						</tbody>
					</table>
				</div>
			)}
			<select name="fiscalProfileId" defaultValue="" className={`${input} w-full`}>
				<option value="">Perfil fiscal padrão da loja</option>
				{perfis.map((p) => <option key={p.id} value={p.id}>{p.nome}</option>)}
			</select>
			<label className="flex items-center gap-2 text-sm"><input type="checkbox" name="favorito" /> Mostrar nas teclas de favoritos do caixa</label>
			<p className="text-xs text-slate-500">Estoque em branco: aquela combinação não controla estoque. O preço é o mesmo para todas; depois dá para mudar de uma por uma.</p>
			{erro && <p className="whitespace-pre-line rounded bg-red-50 p-2 text-sm text-red-700">{erro}</p>}
			<div className="flex gap-2">
				<button disabled={ocupado} className="flex-1 rounded bg-slate-900 py-2 font-semibold text-white disabled:opacity-50">{ocupado ? "Salvando…" : `Criar ${temCombos ? combos.length : ""} produtos`}</button>
				<button type="button" onClick={onCancelar} className="rounded bg-slate-200 px-3">Voltar</button>
			</div>
		</form>
	);
}

/** Edição do modelo: dados comuns, EAN/preço/exclusão de cada combinação e acréscimo de tamanhos/cores. */
export function EditarGrade({ variantes, perfis, onSalvo, onFechar }: { variantes: Product[]; perfis: Perfil[]; onSalvo: () => void; onFechar: () => void }) {
	const m = variantes[0];
	const ordenadas = useMemo(() => [...variantes].sort((a, b) => (a.grade_ordem ?? 0) - (b.grade_ordem ?? 0)), [variantes]);
	const [linhas, setLinhas] = useState(() => Object.fromEntries(ordenadas.map((v) => [v.id, { ean: v.ean ?? "", preco: (v.preco_cent / 100).toFixed(2).replace(".", ","), ativo: true }])));
	const [novosTam, setNovosTam] = useState("");
	const [novasCores, setNovasCores] = useState("");
	const [erro, setErro] = useState("");
	const [ok, setOk] = useState("");
	const [ocupado, setOcupado] = useState(false);

	async function salvar(e: FormEvent<HTMLFormElement>) {
		e.preventDefault();
		setErro("");
		setOk("");
		const f = Object.fromEntries(new FormData(e.currentTarget)) as Record<string, string>;
		const todos = f.precoTodos?.trim() ? parseCent(f.precoTodos) : null;
		if (todos !== null && !Number.isFinite(todos)) return setErro("Preço para todos inválido");
		const vs = [];
		for (const v of ordenadas) {
			const l = linhas[v.id] ?? { ean: v.ean ?? "", preco: (v.preco_cent / 100).toFixed(2).replace(".", ","), ativo: true };
			const preco = parseCent(l.preco);
			if (!Number.isFinite(preco)) return setErro(`Preço inválido em ${v.descricao}`);
			vs.push({ id: v.id, ean: l.ean.trim() || null, precoCent: preco, ativo: l.ativo });
		}
		setOcupado(true);
		try {
			await api(`/products/grade/${m.grade_id}`, {
				method: "PUT",
				body: { nome: f.nome, ncm: f.ncm.replace(/\D/g, ""), cest: f.cest || null, fiscalProfileId: f.fiscalProfileId || null, favorito: f.favorito === "on", precoCent: todos, variantes: vs },
			});
			const t = separar(novosTam);
			const c = separar(novasCores);
			let criadas = 0;
			if (t.length || c.length) criadas = (await api<{ criadas: number }>(`/products/grade/${m.grade_id}/variantes`, { body: { tamanhos: t, cores: c } })).criadas;
			setOk(`Grade salva${criadas ? ` · ${criadas} combinações novas` : ""}`);
			setNovosTam("");
			setNovasCores("");
			onSalvo();
		} catch (err) {
			setErro((err as Error).message);
		} finally {
			setOcupado(false);
		}
	}

	return (
		<form key={m.grade_id} onSubmit={salvar} className="space-y-2">
			<input name="nome" defaultValue={m.grade_nome ?? ""} placeholder="Nome do modelo" required className={`${input} w-full`} />
			<div className="grid grid-cols-2 gap-2">
				<input name="ncm" inputMode="numeric" defaultValue={m.ncm} placeholder="NCM (8 dígitos)" required className={input} />
				<input name="cest" defaultValue={m.cest ?? ""} placeholder="CEST (se tiver ST)" className={input} />
				<input name="precoTodos" inputMode="decimal" placeholder="Novo preço para todos (opcional)" className={`${input} col-span-2`} />
			</div>
			<div className="max-h-72 overflow-auto rounded ring-1 ring-slate-200">
				<table className="w-full text-sm">
					<thead className="sticky top-0 bg-slate-50 text-left text-xs text-slate-500">
						<tr><th className="px-2 py-1">Combinação</th><th>Código de barras</th><th>Preço</th><th /></tr>
					</thead>
					<tbody>
						{ordenadas.map((v) => {
							const l = linhas[v.id] ?? { ean: v.ean ?? "", preco: (v.preco_cent / 100).toFixed(2).replace(".", ","), ativo: true };
							const set = (x: Partial<typeof l>) => setLinhas((s) => ({ ...s, [v.id]: { ...l, ...s[v.id], ...x } }));
							return (
								<tr key={v.id} className={`border-t ${l.ativo ? "" : "opacity-40"}`}>
									<td className="px-2 py-1">
										{[v.grade_tam, v.grade_cor].filter(Boolean).join(" · ")}
										{v.codigo && <span className="block font-mono text-[11px] text-slate-400">{v.codigo}</span>}
									</td>
									<td><input inputMode="numeric" value={l.ean} onChange={(e) => set({ ean: e.target.value })} className="w-full rounded border border-slate-200 px-2 py-1" /></td>
									<td><input inputMode="decimal" value={l.preco} onChange={(e) => set({ preco: e.target.value })} className="w-20 rounded border border-slate-200 px-2 py-1 text-right" /></td>
									<td className="pr-1 text-right">
										<button type="button" onClick={() => set({ ativo: !l.ativo })} className="rounded px-1.5 text-xs text-red-700 hover:bg-red-50" title={l.ativo ? "Excluir esta combinação" : "Manter"}>
											{l.ativo ? "excluir" : "manter"}
										</button>
									</td>
								</tr>
							);
						})}
					</tbody>
				</table>
			</div>
			<div className="grid grid-cols-2 gap-2">
				<input value={novosTam} onChange={(e) => setNovosTam(e.target.value)} placeholder="Acrescentar tamanhos" className={input} />
				<input value={novasCores} onChange={(e) => setNovasCores(e.target.value)} placeholder="Acrescentar cores" className={input} />
			</div>
			<select name="fiscalProfileId" defaultValue={m.fiscal_profile_id ?? ""} className={`${input} w-full`}>
				<option value="">Perfil fiscal padrão da loja</option>
				{perfis.map((p) => <option key={p.id} value={p.id}>{p.nome}</option>)}
			</select>
			<label className="flex items-center gap-2 text-sm"><input type="checkbox" name="favorito" defaultChecked={!!m.favorito} /> Mostrar nas teclas de favoritos do caixa</label>
			<p className="text-xs text-slate-500">O estoque de cada tamanho/cor fica em Estoque, como qualquer produto.</p>
			{erro && <p className="whitespace-pre-line rounded bg-red-50 p-2 text-sm text-red-700">{erro}</p>}
			{ok && <p className="rounded bg-emerald-50 p-2 text-sm text-emerald-800">{ok}</p>}
			<div className="flex gap-2">
				<button disabled={ocupado} className="flex-1 rounded bg-slate-900 py-2 font-semibold text-white disabled:opacity-50">{ocupado ? "Salvando…" : "Salvar grade"}</button>
				<button type="button" onClick={onFechar} className="rounded bg-slate-200 px-3">Novo</button>
			</div>
		</form>
	);
}

/** Uma casa da tabela tamanho × cor (estoque, vendas…). */
export interface CelulaGrade { tam: string | null; cor: string | null; ordem: number | null; conteudo: React.ReactNode; classe?: string; onClick?: () => void; titulo?: string }

/** Tabela tamanho × cor na ordem cadastrada (linhas = cores, colunas = tamanhos). Só um eixo vira uma fileira. */
export function MatrizGrade({ celulas, rodape }: { celulas: CelulaGrade[]; rodape?: { tam?: (t: string) => React.ReactNode; cor?: (c: string) => React.ReactNode } }) {
	const o = (c: CelulaGrade) => c.ordem ?? 0;
	const uniq = (l: (string | null)[]) => [...new Map(l.filter((x): x is string => x != null).map((x) => [x.toLowerCase(), x])).values()];
	const tams = uniq([...celulas].sort((a, b) => Math.floor(o(a) / 1000) - Math.floor(o(b) / 1000)).map((c) => c.tam));
	const cores = uniq([...celulas].sort((a, b) => (o(a) % 1000) - (o(b) % 1000)).map((c) => c.cor));
	const achar = (t: string | null, c: string | null) =>
		celulas.find((x) => (x.tam ?? "").toLowerCase() === (t ?? "").toLowerCase() && (x.cor ?? "").toLowerCase() === (c ?? "").toLowerCase());
	const casa = (x: CelulaGrade | undefined, k: string) =>
		!x ? (
			<span key={k} className="grid min-h-9 place-items-center rounded-lg bg-slate-50 text-xs text-slate-300">—</span>
		) : x.onClick ? (
			<button key={k} type="button" onClick={x.onClick} title={x.titulo} className={`min-h-9 rounded-lg px-1 text-sm tabular-nums ring-1 ring-slate-200 hover:ring-emerald-400 ${x.classe ?? "bg-white"}`}>
				{x.conteudo}
			</button>
		) : (
			<span key={k} title={x.titulo} className={`grid min-h-9 place-items-center rounded-lg px-1 text-sm tabular-nums ring-1 ring-slate-100 ${x.classe ?? "bg-white"}`}>
				{x.conteudo}
			</span>
		);
	const colunas = tams.length ? tams : [null];
	const linhas = cores.length ? cores : [null];
	return (
		<div className="overflow-x-auto p-1">
			<div className="grid gap-1.5" style={{ gridTemplateColumns: `minmax(4.5rem,auto) repeat(${colunas.length}, minmax(3rem,1fr))${rodape?.cor ? " minmax(3.5rem,auto)" : ""}` }}>
				<span />
				{colunas.map((t) => (
					<span key={t ?? "-"} className="text-center text-xs font-semibold text-slate-500">{t ?? ""}</span>
				))}
				{rodape?.cor && <span className="text-center text-xs font-semibold text-slate-400">Total</span>}
				{linhas.map((c) => (
					<div key={c ?? "-"} className="contents">
						<span className="self-center truncate text-sm font-medium">{c ?? ""}</span>
						{colunas.map((t) => casa(achar(t, c), `${t}|${c}`))}
						{rodape?.cor && <span className="self-center text-center text-sm font-semibold tabular-nums text-slate-600">{rodape.cor(c ?? "")}</span>}
					</div>
				))}
				{rodape?.tam && tams.length > 0 && (
					<>
						<span className="self-center text-xs font-semibold text-slate-400">Total</span>
						{tams.map((t) => (
							<span key={t} className="text-center text-sm font-semibold tabular-nums text-slate-600">{rodape.tam!(t)}</span>
						))}
						{rodape?.cor && <span />}
					</>
				)}
			</div>
		</div>
	);
}
