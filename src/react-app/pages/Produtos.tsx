import { useEffect, useRef, useState, type FormEvent } from "react";
import LeitorCamera, { cameraDisponivel } from "../components/LeitorCamera";
import ImportarProdutos from "../components/ImportarProdutos";
import { api, brl, parseCent, parseQtd, type Product } from "../lib/api";

interface Perfil {
	id: string;
	nome: string;
	padrao: number;
}

const input = "rounded border border-slate-300 px-3 py-2 focus:border-slate-900 focus:outline-none";

export default function Produtos() {
	const [lista, setLista] = useState<Product[]>([]);
	const [perfis, setPerfis] = useState<Perfil[]>([]);
	const [editando, setEditando] = useState<Product | null>(null);
	const [erro, setErro] = useState("");
	const [filtro, setFiltro] = useState("");
	const [lendo, setLendo] = useState(false);
	const [importando, setImportando] = useState(false);
	const formRef = useRef<HTMLFormElement>(null);
	const eanRef = useRef<HTMLInputElement>(null);

	function editar(p: Product | null) {
		setEditando(p);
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
			if (editando) await api(`/products/${editando.id}`, { method: "PUT", body });
			else await api("/products", { body });
			form.reset();
			setEditando(null);
			carregar();
		} catch (err) {
			setErro((err as Error).message);
		}
	}

	const visiveis = lista.filter((p) => `${p.descricao} ${p.ean ?? ""} ${p.codigo ?? ""}`.toLowerCase().includes(filtro.toLowerCase()));

	return (
		<div className="flex h-full flex-col gap-3 overflow-auto p-2 sm:p-3 lg:grid lg:grid-cols-[1fr_400px] lg:overflow-hidden">
			<section className="flex min-h-[60vh] flex-col rounded-xl bg-white shadow lg:min-h-0">
				<div className="flex gap-2 border-b p-3">
					<input value={filtro} onChange={(e) => setFiltro(e.target.value)} placeholder="Filtrar produtos…" className={`${input} min-w-0 flex-1`} />
					<button onClick={() => setImportando(true)} className="shrink-0 rounded bg-slate-100 px-3 text-sm font-medium hover:bg-slate-200">
						Importar planilha
					</button>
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
							{visiveis.map((p) => (
								<tr key={p.id} onClick={() => editar(p)} className="cursor-pointer border-t hover:bg-slate-50">
									<td className="px-3 py-2">
										{p.favorito ? "★ " : ""}
										{p.descricao}
									</td>
									<td className="font-mono text-xs">{p.codigo ?? p.ean}</td>
									<td className="hidden font-mono text-xs sm:table-cell">{p.ncm}</td>
									<td className="px-3 text-right font-mono">
										{brl(p.preco_cent)}/{p.unidade}
									</td>
								</tr>
							))}
						</tbody>
					</table>
					{lista.length === 0 && <p className="p-10 text-center text-slate-400">Nenhum produto ainda. Cadastre ao lado ou use <b>Importar planilha</b>.</p>}
				</div>
			</section>

			<form ref={formRef} key={editando?.id ?? "novo"} onSubmit={salvar} className="order-first scroll-mt-2 space-y-2 self-stretch rounded-xl bg-white p-4 shadow lg:order-none lg:self-start">
				<h2 className="text-lg font-semibold">{editando ? "Editar produto" : "Novo produto"}</h2>
				<input name="descricao" defaultValue={editando?.descricao} placeholder="Descrição" required className={`${input} w-full`} />
				<div className="grid grid-cols-2 gap-2">
					<input name="codigo" defaultValue={editando?.codigo ?? ""} placeholder="Código interno" className={input} />
					<div className="flex min-w-0 gap-1">
						<input ref={eanRef} name="ean" inputMode="numeric" defaultValue={editando?.ean ?? ""} placeholder="EAN (código de barras)" className={`${input} min-w-0 flex-1`} />
						{cameraDisponivel() && (
							<button type="button" onClick={() => setLendo(true)} title="Ler o código de barras com a câmera" className="shrink-0 rounded bg-emerald-600 px-2 text-sm font-medium text-white">
								Ler
							</button>
						)}
					</div>
					<input name="preco" inputMode="decimal" defaultValue={editando ? (editando.preco_cent / 100).toFixed(2).replace(".", ",") : ""} placeholder="Preço (R$)" required className={input} />
					<select name="unidade" defaultValue={editando?.unidade ?? "UN"} className={input}>
						{["UN", "KG", "CX", "LT", "MT", "PC"].map((u) => (
							<option key={u}>{u}</option>
						))}
					</select>
					<input name="ncm" inputMode="numeric" defaultValue={editando?.ncm} placeholder="NCM (8 dígitos)" required className={input} />
					<input name="cest" defaultValue={editando?.cest ?? ""} placeholder="CEST (se tiver ST)" className={input} />
				</div>
				{!editando && (
					<div className="grid grid-cols-2 gap-2">
						<input name="estoque" inputMode="decimal" placeholder="Estoque inicial (opcional)" title="Deixe em branco para não controlar o estoque deste produto" className={input} />
						<input name="custo" inputMode="decimal" placeholder="Custo (R$, opcional)" className={input} />
					</div>
				)}
				<select name="fiscalProfileId" defaultValue={editando?.fiscal_profile_id ?? ""} className={`${input} w-full`}>
					<option value="">Perfil fiscal padrão da loja</option>
					{perfis.map((p) => (
						<option key={p.id} value={p.id}>
							{p.nome}
						</option>
					))}
				</select>
				<label className="flex items-center gap-2 text-sm">
					<input type="checkbox" name="favorito" defaultChecked={!!editando?.favorito} /> Mostrar nas teclas de favoritos do caixa
				</label>
				{erro && <p className="whitespace-pre-line rounded bg-red-50 p-2 text-sm text-red-700">{erro}</p>}
				<div className="flex gap-2">
					<button className="flex-1 rounded bg-slate-900 py-2 font-semibold text-white">Salvar</button>
					{editando && (
						<>
							<button type="button" onClick={() => editar(null)} className="rounded bg-slate-200 px-3">
								Novo
							</button>
							<button
								type="button"
								onClick={async () => {
									await api(`/products/${editando.id}`, { method: "DELETE" });
									setEditando(null);
									carregar();
								}}
								className="rounded bg-red-100 px-3 text-red-700"
							>
								Excluir
							</button>
						</>
					)}
				</div>
			</form>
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
