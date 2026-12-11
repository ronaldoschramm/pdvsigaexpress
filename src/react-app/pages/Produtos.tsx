import { useEffect, useRef, useState, type FormEvent } from "react";
import CampoNcm from "../components/CampoNcm";
import CampoCest from "../components/CampoCest";
import LeitorCamera, { cameraDisponivel } from "../components/LeitorCamera";
import ImportarProdutos from "../components/ImportarProdutos";
import { agruparGrades, EditarGrade, faixaPreco, NovaGrade } from "../components/Grade";
import { api, brl, parseCent, parseQtd, type ModoCadastro, type Product } from "../lib/api";
import { momentoBrasilia, type Promocao } from "../lib/promocoes";
import Promocoes from "./Promocoes";

interface Perfil {
	id: string;
	nome: string;
	padrao: number;
}

const input = "rounded border border-slate-300 px-3 py-2 focus:border-slate-900 focus:outline-none read-only:bg-slate-100 read-only:text-slate-500 disabled:bg-slate-100 disabled:text-slate-500";

/** Produtos e, na outra aba, as promoções. */
export default function Produtos({ modoCadastro = "PROPRIO" }: { modoCadastro?: ModoCadastro }) {
	const [aba, setAba] = useState<"produtos" | "promocoes">("produtos");
	return (
		<div className="flex h-full flex-col">
			<div className="flex shrink-0 gap-1 px-2 pt-2 sm:px-3 sm:pt-3">
				{(["produtos", "promocoes"] as const).map((a) => (
					<button
						key={a}
						onClick={() => setAba(a)}
						className={`rounded-lg px-4 py-1.5 text-sm font-medium ${aba === a ? "bg-white text-slate-900 shadow" : "text-slate-500 hover:bg-white/60"}`}
					>
						{a === "produtos" ? "Produtos" : "Promoções"}
					</button>
				))}
			</div>
			<div className="min-h-0 flex-1">{aba === "produtos" ? <ListaProdutos modoCadastro={modoCadastro} /> : <Promocoes />}</div>
		</div>
	);
}

/** "Em promoção até 31/12" para cada produto com promoção ligada e não encerrada. */
function usePromoProdutos() {
	const [m, setM] = useState(new Map<string, string>());
	useEffect(() => {
		const hoje = momentoBrasilia(new Date()).dia;
		api<{ promocoes: Promocao[] }>("/promocoes")
			.then((r) => {
				const mapa = new Map<string, string>();
				for (const p of r.promocoes)
					if (p.ativo && (!p.fim || p.fim >= hoje))
						for (const id of p.produtos) mapa.set(id, p.fim ? `Em promoção até ${p.fim.split("-").reverse().slice(0, 2).join("/")}` : "Em promoção");
				setM(mapa);
			})
			.catch(() => undefined);
	}, []);
	return m;
}

function ListaProdutos({ modoCadastro }: { modoCadastro: ModoCadastro }) {
	const recebe = modoCadastro === "RECEBE";
	const misto = modoCadastro === "MISTO";
	const promo = usePromoProdutos();
	const [lista, setLista] = useState<Product[]>([]);
	const [perfis, setPerfis] = useState<Perfil[]>([]);
	const [editando, setEditando] = useState<Product | null>(null);
	const [erro, setErro] = useState("");
	const [aviso, setAviso] = useState("");
	const [filtro, setFiltro] = useState("");
	const [lendo, setLendo] = useState(false);
	const [importando, setImportando] = useState(false);
	/** Cadastro novo: produto simples ou com grade de tamanho/cor. */
	const [modo, setModo] = useState<"simples" | "grade">("simples");
	/** Grade aberta para edição (grade_id). */
	const [grade, setGrade] = useState<string | null>(null);
	const formRef = useRef<HTMLDivElement>(null);
	const eanRef = useRef<HTMLInputElement>(null);

	function editar(p: Product | null) {
		setEditando(p);
		setGrade(null);
		setErro("");
		setAviso("");
		// no celular o formulário fica acima da lista
		if (window.innerWidth < 1024) formRef.current?.scrollIntoView({ behavior: "smooth", block: "start" });
	}

	const carregar = () => api<{ products: Product[] }>("/products").then((r) => setLista(r.products.filter((p) => p.ativo)));
	useEffect(() => {
		carregar();
		api<{ profiles: Perfil[] }>("/fiscal-profiles").then((r) => setPerfis(r.profiles));
	}, []);

	async function salvar(e: FormEvent<HTMLFormElement>) {
		e.preventDefault();
		setErro("");
		const form = e.currentTarget;
		const f = Object.fromEntries(new FormData(form)) as Record<string, string>;
		const estoque = !editando && f.estoque?.trim() ? parseQtd(f.estoque) : null;
		if (estoque !== null && (!Number.isFinite(estoque) || estoque < 0)) return setErro("Estoque inicial inválido (ex.: 10 ou 2,350)");
		const custo = !editando && f.custo?.trim() ? parseCent(f.custo) : null;
		if (custo !== null && (!Number.isFinite(custo) || custo < 0)) return setErro("Custo inválido (ex.: 7,50)");
		const body = {
			...(editando ? {} : { estoqueInicialMilesimos: estoque, custoCent: custo }),
			codigo: f.codigo || null,
			ean: f.ean || null,
			descricao: f.descricao,
			precoCent: parseCent(f.preco),
			unidade: f.unidade,
			ncm: f.ncm.replace(/\D/g, ""),
			cest: f.cest || null,
			fiscalProfileId: f.fiscalProfileId || null,
			favorito: f.favorito === "on",
		};
		try {
			if (editando) {
				const r = await api<{ aviso?: string }>(`/products/${editando.id}`, { method: "PUT", body });
				if (r.aviso) setAviso(r.aviso);
			}
			else await api("/products", { body });
			form.reset();
			setEditando(null);
			carregar();
		} catch (err) {
			setErro((err as Error).message);
		}
	}

	/** Misto: produto que veio da matriz só muda o preço aqui. */
	const trava = misto && !!editando?.origem_id;
	const visiveis = lista.filter((p) => `${p.descricao} ${p.ean ?? ""} ${p.codigo ?? ""}`.toLowerCase().includes(filtro.toLowerCase()));
	const linhas = agruparGrades(visiveis);
	const varGrade = grade ? lista.filter((p) => p.grade_id === grade) : [];
	function abrirGrade(id: string) {
		setEditando(null);
		setGrade(id);
		if (window.innerWidth < 1024) formRef.current?.scrollIntoView({ behavior: "smooth", block: "start" });
	}

	return (
		<div className="flex h-full flex-col gap-3 overflow-auto p-2 sm:p-3 lg:grid lg:grid-cols-[1fr_400px] lg:overflow-hidden">
			<section className="flex min-h-[60vh] flex-col rounded-xl bg-white shadow lg:min-h-0">
				{modoCadastro !== "PROPRIO" && (
					<p className="border-b bg-sky-50 px-3 py-2 text-sm text-sky-900">
						{recebe
							? "Esta loja recebe o cadastro de produtos da matriz: produtos novos e mudanças são feitos na matriz e chegam aqui sozinhos. O estoque continua sendo desta loja."
							: "Cadastro misto: os produtos marcados \"matriz\" vêm da matriz (aqui você só muda o preço deles); você também pode cadastrar produtos só desta loja."}
					</p>
				)}
				<div className="flex gap-2 border-b p-3">
					<input value={filtro} onChange={(e) => setFiltro(e.target.value)} placeholder="Filtrar produtos…" className={`${input} min-w-0 flex-1`} />
					{!recebe && (
						<button onClick={() => setImportando(true)} className="shrink-0 rounded bg-slate-100 px-3 text-sm font-medium hover:bg-slate-200">
							Importar planilha
						</button>
					)}
				</div>
				<div className="min-h-0 flex-1 overflow-auto">
					<table className="w-full text-sm">
						<thead className="sticky top-0 bg-slate-50 text-left text-slate-500">
							<tr>
								<th className="px-3 py-2">Descrição</th>
								<th>Código / EAN</th>
								<th className="hidden sm:table-cell">NCM</th>
								<th className="px-3 text-right">Preço</th>
							</tr>
						</thead>
						<tbody>
							{linhas.map(({ p, variantes }) =>
								variantes ? (
									<tr key={p.id} onClick={() => abrirGrade(p.grade_id!)} className={`cursor-pointer border-t hover:bg-slate-50 ${grade === p.grade_id ? "bg-emerald-50" : ""}`}>
										<td className="px-3 py-2">
											{p.favorito ? "★ " : ""}
											{p.grade_nome}
											{p.origem_id && modoCadastro !== "PROPRIO" && <span className="ml-2 rounded-full bg-sky-100 px-2 py-0.5 text-xs text-sky-800">matriz</span>}
											<span className="ml-2 rounded-full bg-violet-100 px-2 py-0.5 text-xs text-violet-800">grade · {variantes.length}</span>
											<span className="block text-xs text-slate-400">{[...new Set(variantes.map((v) => v.grade_tam).filter(Boolean))].join(" ")} {[...new Set(variantes.map((v) => v.grade_cor).filter(Boolean))].join(", ")}</span>
										</td>
										<td className="font-mono text-xs">{variantes.some((v) => v.ean) ? `${variantes.filter((v) => v.ean).length} EAN` : ""}</td>
										<td className="hidden font-mono text-xs sm:table-cell">{p.ncm}</td>
										<td className="px-3 text-right font-mono">{faixaPreco(variantes)}</td>
									</tr>
								) : (
								<tr key={p.id} onClick={() => editar(p)} className="cursor-pointer border-t hover:bg-slate-50">
									<td className="px-3 py-2">
										{p.favorito ? "★ " : ""}
										{p.descricao}
										{p.origem_id && modoCadastro !== "PROPRIO" && <span className="ml-2 rounded-full bg-sky-100 px-2 py-0.5 text-xs text-sky-800">matriz</span>}
										{p.origem_id && misto && !!p.preco_local && <span className="ml-1 rounded-full bg-amber-100 px-2 py-0.5 text-xs text-amber-800">preço desta loja</span>}
										{promo.has(p.id) && <span className="ml-2 rounded-full bg-orange-100 px-2 py-0.5 text-xs font-medium text-orange-700">{promo.get(p.id)}</span>}
									</td>
									<td className="font-mono text-xs">{p.codigo ?? p.ean}</td>
									<td className="hidden font-mono text-xs sm:table-cell">{p.ncm}</td>
									<td className="px-3 text-right font-mono">
										{brl(p.preco_cent)}/{p.unidade}
									</td>
								</tr>
								),
							)}
						</tbody>
					</table>
					{lista.length === 0 && <p className="p-10 text-center text-slate-400">Nenhum produto ainda. Cadastre ao lado ou use <b>Importar planilha</b>.</p>}
				</div>
			</section>

			<div ref={formRef} className="order-first scroll-mt-2 self-stretch rounded-xl bg-white p-4 shadow lg:order-none lg:max-h-full lg:self-start lg:overflow-auto">
			{recebe && (!editando || editando.origem_id) && !(grade && varGrade.length && !varGrade[0].origem_id) ? (
				<div className="space-y-2 text-sm text-slate-600">
					<h2 className="text-lg font-semibold text-slate-900">{editando ? editando.descricao : "Cadastro vem da matriz"}</h2>
					{editando ? (
						<>
							<p>
								{brl(editando.preco_cent)}/{editando.unidade} · {editando.codigo ?? editando.ean ?? "sem código"} · NCM {editando.ncm}
							</p>
							<p>Este produto vem da matriz e só muda lá. A quantidade em estoque desta loja você ajusta em <b>Estoque</b>.</p>
							<button type="button" onClick={() => editar(null)} className="rounded bg-slate-200 px-3 py-1.5">
								Fechar
							</button>
						</>
					) : (
						<p>Para cadastrar um produto, entre na matriz (nome da loja no topo) e cadastre lá: ele chega nesta loja sozinho, sem estoque, em poucos instantes.</p>
					)}
				</div>
			) : grade && varGrade.length ? (
				<>
					<h2 className="mb-2 text-lg font-semibold">Editar grade</h2>
					<EditarGrade key={`${grade}:${varGrade.length}`} variantes={varGrade} perfis={perfis} onSalvo={carregar} onFechar={() => editar(null)} />
				</>
			) : (
			<>
			{!editando && (
				<div className="mb-3 grid grid-cols-2 gap-1 rounded-lg bg-slate-100 p-1 text-sm font-semibold">
					{([["simples", "Produto simples"], ["grade", "Com tamanho e cor"]] as const).map(([k, t]) => (
						<button key={k} type="button" onClick={() => setModo(k)} className={`rounded-md py-1.5 ${modo === k ? "bg-white shadow-sm" : "text-slate-500"}`}>{t}</button>
					))}
				</div>
			)}
			{!editando && modo === "grade" ? (
				<NovaGrade perfis={perfis} onSalvo={() => { setModo("simples"); carregar(); }} onCancelar={() => setModo("simples")} />
			) : (
			<form key={editando?.id ?? "novo"} onSubmit={salvar} className="space-y-2">
				<h2 className="text-lg font-semibold">{editando ? "Editar produto" : "Novo produto"}</h2>
				{trava && editando && (
					<div className="rounded bg-sky-50 p-2 text-sm text-sky-900">
						Produto da matriz: nesta loja só o <b>preço</b> pode mudar.
						{!!editando.preco_local && (
							<button
								type="button"
								className="ml-1 font-semibold underline"
								onClick={async () => {
									try {
										await api(`/products/${editando.id}/preco-matriz`, { method: "POST" });
										editar(null);
										setAviso("Voltou a usar o preço da matriz.");
										carregar();
									} catch (err) {
										setErro((err as Error).message);
									}
								}}
							>
								Voltar ao preço da matriz
							</button>
						)}
					</div>
				)}
				<input name="descricao" readOnly={trava} defaultValue={editando?.descricao} placeholder="Descrição" required className={`${input} w-full`} />
				<div className="grid grid-cols-2 gap-2">
					<input name="codigo" readOnly={trava} defaultValue={editando?.codigo ?? ""} placeholder="Código interno" className={input} />
					<div className="flex min-w-0 gap-1">
						<input ref={eanRef} name="ean" readOnly={trava} inputMode="numeric" defaultValue={editando?.ean ?? ""} placeholder="EAN (código de barras)" className={`${input} min-w-0 flex-1`} />
						{cameraDisponivel() && !trava && (
							<button type="button" onClick={() => setLendo(true)} title="Ler o código de barras com a câmera" className="shrink-0 rounded bg-emerald-600 px-2 text-sm font-medium text-white">
								Ler
							</button>
						)}
					</div>
					<input name="preco" inputMode="decimal" defaultValue={editando ? (editando.preco_cent / 100).toFixed(2).replace(".", ",") : ""} placeholder="Preço (R$)" required className={input} />
					<select name="unidade" disabled={trava} defaultValue={editando?.unidade ?? "UN"} className={input}>
						{["UN", "KG", "CX", "LT", "MT", "PC"].map((u) => (
							<option key={u}>{u}</option>
						))}
					</select>
					<CampoNcm key={editando?.id ?? "novo"} readOnly={trava} defaultValue={editando?.ncm} className={`${input} w-full`} />
					<CampoCest key={editando?.id ?? "novo"} readOnly={trava} defaultValue={editando?.cest} className={`${input} w-full`} />
				</div>
				{!editando && (
					<div className="grid grid-cols-2 gap-2">
						<input name="estoque" inputMode="decimal" placeholder="Estoque inicial (opcional)" title="Deixe em branco para não controlar o estoque deste produto" className={input} />
						<input name="custo" inputMode="decimal" placeholder="Custo (R$, opcional)" className={input} />
					</div>
				)}
				<select name="fiscalProfileId" disabled={trava} defaultValue={editando?.fiscal_profile_id ?? ""} className={`${input} w-full`}>
					<option value="">Perfil fiscal padrão da loja</option>
					{perfis.map((p) => (
						<option key={p.id} value={p.id}>
							{p.nome}
						</option>
					))}
				</select>
				<label className="flex items-center gap-2 text-sm">
					<input type="checkbox" name="favorito" disabled={trava} defaultChecked={!!editando?.favorito} /> Mostrar nas teclas de favoritos do caixa
				</label>
				{erro && <p className="whitespace-pre-line rounded bg-red-50 p-2 text-sm text-red-700">{erro}</p>}
				{aviso && <p className="rounded bg-sky-50 p-2 text-sm text-sky-900">{aviso}</p>}
				<div className="flex gap-2">
					<button className="flex-1 rounded bg-slate-900 py-2 font-semibold text-white">Salvar</button>
					{editando && (
						<>
							<button type="button" onClick={() => editar(null)} className="rounded bg-slate-200 px-3">
								Novo
							</button>
							{!trava && <button
								type="button"
								onClick={async () => {
									try {
										await api(`/products/${editando.id}`, { method: "DELETE" });
										setEditando(null);
										carregar();
									} catch (err) {
										setErro((err as Error).message);
									}
								}}
								className="rounded bg-red-100 px-3 text-red-700"
							>
								Excluir
							</button>}
						</>
					)}
				</div>
			</form>
			)}
			</>
			)}
			</div>
			{importando && <ImportarProdutos onFechar={() => setImportando(false)} onImportado={carregar} />}
			{lendo && (
				<LeitorCamera
					onLido={(codigo) => {
						if (eanRef.current) eanRef.current.value = codigo;
						setLendo(false);
						return true;
					}}
					onFechar={() => setLendo(false)}
				/>
			)}
		</div>
	);
}
