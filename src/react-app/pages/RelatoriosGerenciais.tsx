import { useEffect, useMemo, useState, type ReactNode } from "react";
import { api, brl, type Me } from "../lib/api";
import { telFmt } from "../lib/clientes";

/**
 * Relatórios › Gerenciais: estoque valorizado, devedores do fiado, produtos para repor e lucro bruto.
 * Cada relatório aparece na tela, imprime em A4 (ou salva em PDF pela janela de impressão) e baixa em planilha.
 * Liberados pelo plano (Administração › Planos › Relatórios gerenciais).
 */

type Id = "estoque" | "devedores" | "repor" | "lucro";
const RELATORIOS: { id: Id; titulo: string; descricao: string }[] = [
	{ id: "estoque", titulo: "Estoque valorizado", descricao: "Quanto vale o estoque, a custo e a preço de venda, por produto e por categoria." },
	{ id: "devedores", titulo: "Devedores do fiado", descricao: "Quem deve, quanto, desde quando e quando pagou pela última vez." },
	{ id: "repor", titulo: "Produtos para repor", descricao: "O que está abaixo do mínimo ou vai acabar logo, com a quantidade sugerida para comprar." },
	{ id: "lucro", titulo: "Lucro bruto", descricao: "Venda menos custo, por produto ou por categoria, com a margem de cada um." },
];

const UN_INTEIRA = ["UN", "CX", "PC"];
const qtdFmt = (m: number | null, un: string) =>
	m == null ? "" : (UN_INTEIRA.includes(un) ? String(Math.round(m / 1000)) : (m / 1000).toLocaleString("pt-BR", { maximumFractionDigits: 3 })) + " " + un;
const porDiaFmt = (r: { porDia: number; unidade: string }) => `${(r.porDia / 1000).toLocaleString("pt-BR", { maximumFractionDigits: 1 })} ${r.unidade}`;
const dataFmt = (iso: string | null) => (iso ? new Date(iso).toLocaleDateString("pt-BR") : "");
const pct = (bp: number | null) => (bp == null ? "" : `${(bp / 100).toLocaleString("pt-BR", { minimumFractionDigits: 1, maximumFractionDigits: 1 })}%`);
const reaisCsv = (c: number | null) => (c == null ? "" : (c / 100).toFixed(2).replace(".", ","));
const qtdCsv = (m: number | null) => (m == null ? "" : (m / 1000).toLocaleString("pt-BR", { maximumFractionDigits: 3, useGrouping: false }));
const esc = (s: unknown) => String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);
const iso = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;

/** Coluna: texto da tela/impressão e valor da planilha. */
interface Coluna<T> { titulo: string; tela: (r: T) => ReactNode; texto?: (r: T) => string; csv: (r: T) => string | number | null; direita?: boolean }
interface Secao<T> { titulo?: string; colunas: Coluna<T>[]; linhas: T[]; rodape?: (string | null)[] }
// Uma lista de seções de tipos diferentes
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type QualquerSecao = Secao<any>;

function baixarCsv(nome: string, secoes: QualquerSecao[]) {
	const linhas: (string | number | null)[][] = [];
	for (const s of secoes) {
		if (s.titulo) linhas.push([s.titulo]);
		linhas.push(s.colunas.map((c) => c.titulo));
		for (const r of s.linhas) linhas.push(s.colunas.map((c) => c.csv(r)));
		if (s.rodape) linhas.push(s.rodape);
		linhas.push([]);
	}
	const txt = "﻿" + linhas.map((l) => l.map((v) => (v == null ? "" : /[";\n]/.test(String(v)) ? `"${String(v).replace(/"/g, '""')}"` : String(v))).join(";")).join("\r\n");
	const a = document.createElement("a");
	a.href = URL.createObjectURL(new Blob([txt], { type: "text/csv;charset=utf-8" }));
	a.download = `${nome}.csv`;
	a.click();
	setTimeout(() => URL.revokeObjectURL(a.href), 5000);
}

function imprimir(me: Me, titulo: string, filtro: string, resumo: [string, string][], secoes: QualquerSecao[], avisos: string[]) {
	const w = window.open("", "_blank");
	if (!w) return alertaPopup();
	const loja = me.tenant.nome_fantasia || me.tenant.razao_social;
	const tabela = (s: QualquerSecao) => `${s.titulo ? `<h3>${esc(s.titulo)}</h3>` : ""}<table><thead><tr>${s.colunas
		.map((c) => `<th${c.direita ? ' class="r"' : ""}>${esc(c.titulo)}</th>`)
		.join("")}</tr></thead><tbody>${s.linhas
		.map((r) => `<tr>${s.colunas.map((c) => `<td${c.direita ? ' class="r"' : ""}>${esc(c.texto ? c.texto(r) : c.csv(r))}</td>`).join("")}</tr>`)
		.join("")}</tbody>${s.rodape ? `<tfoot><tr>${s.rodape.map((v, i) => `<td${s.colunas[i]?.direita ? ' class="r"' : ""}>${esc(v)}</td>`).join("")}</tr></tfoot>` : ""}</table>`;
	w.document.write(`<!doctype html><html><head><meta charset="utf-8"><title>${esc(titulo)} - ${esc(loja)}</title><style>
@page{size:A4;margin:12mm}body{font:11px sans-serif;color:#111}h1{font-size:16px;margin:0}h2{font-size:13px;margin:2px 0 8px;font-weight:normal;color:#444}h3{font-size:12px;margin:14px 0 4px}
.resumo{display:flex;flex-wrap:wrap;gap:6px 18px;margin:8px 0;padding:6px 8px;border:1px solid #ccc}.resumo b{display:block;font-size:13px}
table{width:100%;border-collapse:collapse}th,td{border-bottom:1px solid #ddd;padding:3px 4px;text-align:left;vertical-align:top}th{background:#f2f2f2}tfoot td{font-weight:bold;border-top:2px solid #999}
.r{text-align:right;white-space:nowrap}.aviso{margin:6px 0;color:#7a4b00}thead{display:table-header-group}tr{page-break-inside:avoid}</style></head><body>
<h1>${esc(loja)}</h1><h2>${esc(titulo)} · ${esc(filtro)} · emitido em ${new Date().toLocaleString("pt-BR")}</h2>
${resumo.length ? `<div class="resumo">${resumo.map(([k, v]) => `<div>${esc(k)}<b>${esc(v)}</b></div>`).join("")}</div>` : ""}
${avisos.map((a) => `<p class="aviso">${esc(a)}</p>`).join("")}
${secoes.map(tabela).join("")}<script>print()</script></body></html>`);
	w.document.close();
}
const alertaPopup = () => window.dispatchEvent(new CustomEvent("relatorio-popup"));

/** Moldura comum: título, filtros, cartões de resumo, avisos, botões de imprimir e planilha e as tabelas. */
function Moldura({
	me, titulo, filtros, filtroTexto, resumo, avisos, secoes, arquivo, carregando, erro,
}: {
	me: Me; titulo: string; filtros: ReactNode; filtroTexto: string; resumo: [string, string][]; avisos: string[]; secoes: QualquerSecao[]; arquivo: string; carregando: boolean; erro: string;
}) {
	const vazio = !carregando && !erro && secoes.every((s) => !s.linhas.length);
	return (
		<div className="space-y-3">
			<div className="flex flex-wrap items-end gap-2">
				<div className="mr-auto flex flex-wrap items-center gap-2">{filtros}</div>
				<button
					disabled={carregando || vazio}
					onClick={() => imprimir(me, titulo, filtroTexto, resumo, secoes, avisos)}
					className="rounded-xl bg-white px-3 py-2 text-sm font-medium shadow-sm ring-1 ring-slate-200 hover:ring-slate-300 disabled:opacity-50"
				>
					Imprimir / PDF
				</button>
				<button
					disabled={carregando || vazio}
					onClick={() => baixarCsv(`${arquivo}-${iso(new Date())}`, secoes)}
					className="rounded-xl bg-white px-3 py-2 text-sm font-medium shadow-sm ring-1 ring-slate-200 hover:ring-slate-300 disabled:opacity-50"
				>
					Baixar planilha
				</button>
			</div>
			{erro && <p className="rounded-xl bg-red-50 px-4 py-2.5 text-sm text-red-900">{erro}</p>}
			{resumo.length > 0 && (
				<div className="grid grid-cols-2 gap-3 md:grid-cols-4">
					{resumo.map(([k, v]) => (
						<div key={k} className="rounded-2xl bg-white p-4 shadow-sm ring-1 ring-slate-200">
							<div className="text-xs font-medium uppercase tracking-wider text-slate-400">{k}</div>
							<div className="mt-1 text-xl font-semibold tabular-nums">{v}</div>
						</div>
					))}
				</div>
			)}
			{avisos.map((a) => (
				<p key={a} className="rounded-xl bg-amber-50 px-4 py-2 text-sm text-amber-900">
					{a}
				</p>
			))}
			{carregando ? (
				<p className="py-12 text-center text-slate-400">Carregando…</p>
			) : vazio ? (
				<p className="rounded-2xl bg-white py-12 text-center text-slate-400 shadow-sm ring-1 ring-slate-200">Nada para mostrar com estes filtros.</p>
			) : (
				secoes.map((s, k) => (
					<div key={k} className="overflow-hidden rounded-2xl bg-white shadow-sm ring-1 ring-slate-200">
						{s.titulo && <h3 className="border-b px-4 py-2.5 font-semibold">{s.titulo}</h3>}
						<div className="max-h-[60vh] overflow-auto">
							<table className="w-full text-sm">
								<thead className="sticky top-0 bg-slate-50 text-left text-xs text-slate-500">
									<tr>
										{s.colunas.map((c) => (
											<th key={c.titulo} className={`whitespace-nowrap px-3 py-2 ${c.direita ? "text-right" : ""}`}>
												{c.titulo}
											</th>
										))}
									</tr>
								</thead>
								<tbody>
									{s.linhas.map((r, i) => (
										<tr key={i} className="border-t">
											{s.colunas.map((c) => (
												<td key={c.titulo} className={`px-3 py-1.5 ${c.direita ? "whitespace-nowrap text-right tabular-nums" : ""}`}>
													{c.tela(r)}
												</td>
											))}
										</tr>
									))}
								</tbody>
								{s.rodape && (
									<tfoot className="border-t-2 bg-slate-50 font-semibold">
										<tr>
											{s.rodape.map((v, i) => (
												<td key={i} className={`px-3 py-2 ${s.colunas[i]?.direita ? "text-right tabular-nums" : ""}`}>
													{v}
												</td>
											))}
										</tr>
									</tfoot>
								)}
							</table>
						</div>
					</div>
				))
			)}
		</div>
	);
}

const sel = "rounded-xl bg-white px-3 py-2 text-sm shadow-sm ring-1 ring-slate-200";

/** Carrega um relatório; refaz quando a URL muda. */
function useRelatorio<T>(url: string) {
	const [estado, setEstado] = useState<{ url: string; dados: T | null; erro: string }>({ url: "", dados: null, erro: "" });
	useEffect(() => {
		let vivo = true;
		api<T>(url)
			.then((dados) => vivo && setEstado({ url, dados, erro: "" }))
			.catch((e) => vivo && setEstado({ url, dados: null, erro: (e as Error).message }));
		return () => {
			vivo = false;
		};
	}, [url]);
	return { dados: estado.url === url ? estado.dados : null, erro: estado.url === url ? estado.erro : "", carregando: estado.url !== url };
}

function FiltroCategoria({ valor, onChange }: { valor: string; onChange: (v: string) => void }) {
	const { dados } = useRelatorio<{ categorias: string[] }>("/relatorios/gerenciais/categorias");
	if (!dados || dados.categorias.length < 2) return null;
	return (
		<select value={valor} onChange={(e) => onChange(e.target.value)} className={sel} aria-label="Categoria">
			<option value="">Todas as categorias</option>
			{dados.categorias.map((c) => (
				<option key={c}>{c}</option>
			))}
		</select>
	);
}

// ---------- Estoque valorizado ----------
interface ItemEstoque { codigo: string | null; descricao: string; categoria: string; unidade: string; estoque: number; custo_cent: number | null; preco_cent: number; valorCusto: number | null; valorVenda: number }
interface Estoque { itens: ItemEstoque[]; totais: { produtos: number; valorCusto: number; valorVenda: number; semCusto: number; negativos: number } }

function RelEstoque({ me }: { me: Me }) {
	const [categoria, setCategoria] = useState("");
	const { dados, erro, carregando } = useRelatorio<Estoque>(`/relatorios/gerenciais/estoque?categoria=${encodeURIComponent(categoria)}`);
	const t = dados?.totais;
	const porCategoria = useMemo(() => {
		const m = new Map<string, { categoria: string; produtos: number; valorCusto: number; valorVenda: number }>();
		for (const i of dados?.itens ?? []) {
			const g = m.get(i.categoria) ?? { categoria: i.categoria, produtos: 0, valorCusto: 0, valorVenda: 0 };
			g.produtos++;
			g.valorCusto += i.valorCusto ?? 0;
			g.valorVenda += i.valorVenda;
			m.set(i.categoria, g);
		}
		return [...m.values()].sort((a, b) => b.valorCusto - a.valorCusto);
	}, [dados]);
	type Cat = (typeof porCategoria)[number];
	const secoes: QualquerSecao[] = !dados
		? []
		: [
				...(porCategoria.length > 1
					? [
							{
								titulo: "Por categoria",
								colunas: [
									{ titulo: "Categoria", tela: (r: Cat) => r.categoria, csv: (r: Cat) => r.categoria },
									{ titulo: "Produtos", tela: (r: Cat) => r.produtos, csv: (r: Cat) => r.produtos, direita: true },
									{ titulo: "Valor a custo", tela: (r: Cat) => brl(r.valorCusto), texto: (r: Cat) => brl(r.valorCusto), csv: (r: Cat) => reaisCsv(r.valorCusto), direita: true },
									{ titulo: "Valor a preço de venda", tela: (r: Cat) => brl(r.valorVenda), texto: (r: Cat) => brl(r.valorVenda), csv: (r: Cat) => reaisCsv(r.valorVenda), direita: true },
								],
								linhas: porCategoria,
							} satisfies Secao<Cat>,
						]
					: []),
				{
					titulo: porCategoria.length > 1 ? "Produtos" : undefined,
					colunas: [
						{ titulo: "Código", tela: (r: ItemEstoque) => r.codigo ?? "", csv: (r: ItemEstoque) => r.codigo ?? "" },
						{ titulo: "Produto", tela: (r: ItemEstoque) => r.descricao, csv: (r: ItemEstoque) => r.descricao },
						{ titulo: "Categoria", tela: (r: ItemEstoque) => r.categoria, csv: (r: ItemEstoque) => r.categoria },
						{
							titulo: "Estoque",
							tela: (r: ItemEstoque) => <span className={r.estoque < 0 ? "font-semibold text-red-700" : ""}>{qtdFmt(r.estoque, r.unidade)}</span>,
							texto: (r: ItemEstoque) => qtdFmt(r.estoque, r.unidade),
							csv: (r: ItemEstoque) => qtdCsv(r.estoque),
							direita: true,
						},
						{ titulo: "Custo médio", tela: (r: ItemEstoque) => (r.custo_cent == null ? <span className="text-amber-700">sem custo</span> : brl(r.custo_cent)), texto: (r: ItemEstoque) => (r.custo_cent == null ? "sem custo" : brl(r.custo_cent)), csv: (r: ItemEstoque) => reaisCsv(r.custo_cent), direita: true },
						{ titulo: "Valor a custo", tela: (r: ItemEstoque) => (r.valorCusto == null ? "" : brl(r.valorCusto)), texto: (r: ItemEstoque) => (r.valorCusto == null ? "" : brl(r.valorCusto)), csv: (r: ItemEstoque) => reaisCsv(r.valorCusto), direita: true },
						{ titulo: "Preço", tela: (r: ItemEstoque) => brl(r.preco_cent), texto: (r: ItemEstoque) => brl(r.preco_cent), csv: (r: ItemEstoque) => reaisCsv(r.preco_cent), direita: true },
						{ titulo: "Valor a preço de venda", tela: (r: ItemEstoque) => brl(r.valorVenda), texto: (r: ItemEstoque) => brl(r.valorVenda), csv: (r: ItemEstoque) => reaisCsv(r.valorVenda), direita: true },
					],
					linhas: dados.itens,
					rodape: ["", `${t!.produtos} produtos`, "", "", "", brl(t!.valorCusto), "", brl(t!.valorVenda)],
				} satisfies Secao<ItemEstoque>,
			];
	const avisos = [
		...(t?.semCusto ? [`${t.semCusto} produto(s) com estoque e sem custo cadastrado ficam fora do valor a custo. Informe o custo em Estoque.`] : []),
		...(t?.negativos ? [`${t.negativos} produto(s) com estoque negativo (vendeu mais do que tinha). Eles contam como zero nos valores; acerte em Estoque › Ajuste.`] : []),
	];
	return (
		<Moldura
			me={me}
			titulo="Estoque valorizado"
			arquivo="estoque-valorizado"
			filtroTexto={`${categoria || "todas as categorias"} · posição de agora`}
			filtros={<FiltroCategoria valor={categoria} onChange={setCategoria} />}
			resumo={t ? [["Valor a custo", brl(t.valorCusto)], ["Valor a preço de venda", brl(t.valorVenda)], ["Lucro se vender tudo", brl(t.valorVenda - t.valorCusto)], ["Produtos", String(t.produtos)]] : []}
			avisos={avisos}
			secoes={secoes}
			carregando={carregando}
			erro={erro}
		/>
	);
}

// ---------- Devedores ----------
interface Devedor {
	nome: string; telefone: string | null; documento: string | null; saldo_cent: number; limite_cent: number | null; ativo: number;
	desde: string | null; dias: number | null; ultimaCompra: string | null; ultimoPagamento: string | null; acimaLimite: boolean;
}
interface Devedores { itens: Devedor[]; totais: { clientes: number; total: number; mais30: number; acimaLimite: number } }

function RelDevedores({ me }: { me: Me }) {
	const { dados, erro, carregando } = useRelatorio<Devedores>("/relatorios/gerenciais/devedores");
	const [filtro, setFiltro] = useState<"todos" | "30" | "60" | "limite">("todos");
	const [ordem, setOrdem] = useState<"saldo" | "dias" | "nome">("saldo");
	const linhas = useMemo(
		() =>
			(dados?.itens ?? [])
				.filter((d) => filtro === "todos" || (filtro === "limite" ? d.acimaLimite : (d.dias ?? 0) > Number(filtro)))
				.sort((a, b) => (ordem === "nome" ? a.nome.localeCompare(b.nome) : ordem === "dias" ? (b.dias ?? 0) - (a.dias ?? 0) : b.saldo_cent - a.saldo_cent)),
		[dados, filtro, ordem],
	);
	const total = linhas.reduce((s, d) => s + d.saldo_cent, 0);
	const t = dados?.totais;
	const FILTRO = { todos: "todos os devedores", "30": "em aberto há mais de 30 dias", "60": "em aberto há mais de 60 dias", limite: "no limite ou acima" };
	return (
		<Moldura
			me={me}
			titulo="Devedores do fiado"
			arquivo="devedores-fiado"
			filtroTexto={`${FILTRO[filtro]} · posição de agora`}
			filtros={
				<>
					<select value={filtro} onChange={(e) => setFiltro(e.target.value as typeof filtro)} className={sel} aria-label="Filtro">
						<option value="todos">Todos os devedores</option>
						<option value="30">Em aberto há mais de 30 dias</option>
						<option value="60">Em aberto há mais de 60 dias</option>
						<option value="limite">No limite ou acima</option>
					</select>
					<select value={ordem} onChange={(e) => setOrdem(e.target.value as typeof ordem)} className={sel} aria-label="Ordem">
						<option value="saldo">Maior dívida primeiro</option>
						<option value="dias">Mais antigo primeiro</option>
						<option value="nome">Nome</option>
					</select>
				</>
			}
			resumo={t ? [["Total a receber", brl(t.total)], ["Clientes devendo", String(t.clientes)], ["Há mais de 30 dias", brl(t.mais30)], ["No limite ou acima", String(t.acimaLimite)]] : []}
			avisos={[]}
			secoes={
				dados
					? [
							{
								colunas: [
									{ titulo: "Cliente", tela: (r: Devedor) => <>{r.nome}{!r.ativo && <span className="ml-1 rounded bg-slate-200 px-1 text-xs">inativo</span>}</>, texto: (r: Devedor) => r.nome + (r.ativo ? "" : " (inativo)"), csv: (r: Devedor) => r.nome },
									{ titulo: "Telefone", tela: (r: Devedor) => (r.telefone ? telFmt(r.telefone) : ""), texto: (r: Devedor) => (r.telefone ? telFmt(r.telefone) : ""), csv: (r: Devedor) => r.telefone ?? "" },
									{ titulo: "Deve", tela: (r: Devedor) => <b className="text-amber-700">{brl(r.saldo_cent)}</b>, texto: (r: Devedor) => brl(r.saldo_cent), csv: (r: Devedor) => reaisCsv(r.saldo_cent), direita: true },
									{ titulo: "Limite", tela: (r: Devedor) => <span className={r.acimaLimite ? "font-semibold text-red-700" : ""}>{r.limite_cent == null ? "—" : brl(r.limite_cent)}</span>, texto: (r: Devedor) => (r.limite_cent == null ? "—" : brl(r.limite_cent)), csv: (r: Devedor) => reaisCsv(r.limite_cent), direita: true },
									{ titulo: "Em aberto desde", tela: (r: Devedor) => dataFmt(r.desde), texto: (r: Devedor) => dataFmt(r.desde), csv: (r: Devedor) => dataFmt(r.desde), direita: true },
									{ titulo: "Dias", tela: (r: Devedor) => <span className={(r.dias ?? 0) > 60 ? "font-semibold text-red-700" : (r.dias ?? 0) > 30 ? "text-amber-700" : ""}>{r.dias ?? ""}</span>, texto: (r: Devedor) => String(r.dias ?? ""), csv: (r: Devedor) => r.dias, direita: true },
									{ titulo: "Última compra", tela: (r: Devedor) => dataFmt(r.ultimaCompra), texto: (r: Devedor) => dataFmt(r.ultimaCompra), csv: (r: Devedor) => dataFmt(r.ultimaCompra), direita: true },
									{ titulo: "Último pagamento", tela: (r: Devedor) => dataFmt(r.ultimoPagamento) || <span className="text-slate-400">nunca</span>, texto: (r: Devedor) => dataFmt(r.ultimoPagamento) || "nunca", csv: (r: Devedor) => dataFmt(r.ultimoPagamento), direita: true },
								],
								linhas,
								rodape: [`${linhas.length} cliente(s)`, "", brl(total), "", "", "", "", ""],
							} satisfies Secao<Devedor>,
						]
					: []
			}
			carregando={carregando}
			erro={erro}
		/>
	);
}

// ---------- Para repor ----------
interface ItemRepor {
	codigo: string | null; descricao: string; categoria: string; unidade: string; estoque: number; minimo: number | null; vendido: number; porDia: number;
	diasRestantes: number | null; pendente: number; sugerido: number; abaixoMinimo: boolean; custoSugerido: number | null;
}
interface Repor { base: number; cobertura: number; itens: ItemRepor[]; totais: { produtos: number; abaixoMinimo: number; custoSugerido: number } }

function RelRepor({ me }: { me: Me }) {
	const [categoria, setCategoria] = useState("");
	const [base, setBase] = useState(30);
	const [cobertura, setCobertura] = useState(15);
	const { dados, erro, carregando } = useRelatorio<Repor>(`/relatorios/gerenciais/repor?base=${base}&cobertura=${cobertura}&categoria=${encodeURIComponent(categoria)}`);
	const t = dados?.totais;
	return (
		<Moldura
			me={me}
			titulo="Produtos para repor"
			arquivo="produtos-para-repor"
			filtroTexto={`${categoria || "todas as categorias"} · média das vendas dos últimos ${base} dias · estoque para ${cobertura} dias`}
			filtros={
				<>
					<FiltroCategoria valor={categoria} onChange={setCategoria} />
					<label className="text-sm text-slate-600">
						Média dos últimos{" "}
						<select value={base} onChange={(e) => setBase(Number(e.target.value))} className={sel}>
							{[15, 30, 60, 90].map((d) => (
								<option key={d} value={d}>
									{d} dias
								</option>
							))}
						</select>
					</label>
					<label className="text-sm text-slate-600">
						Comprar para{" "}
						<select value={cobertura} onChange={(e) => setCobertura(Number(e.target.value))} className={sel}>
							{[7, 15, 30, 45, 60].map((d) => (
								<option key={d} value={d}>
									{d} dias
								</option>
							))}
						</select>
					</label>
				</>
			}
			resumo={t ? [["Produtos para repor", String(t.produtos)], ["Abaixo do mínimo", String(t.abaixoMinimo)], ["Custo estimado da compra", brl(t.custoSugerido)]] : []}
			avisos={[]}
			secoes={
				dados
					? [
							{
								colunas: [
									{ titulo: "Produto", tela: (r: ItemRepor) => <>{r.descricao}{r.abaixoMinimo && <span className="ml-1 rounded bg-amber-100 px-1 text-xs text-amber-800">abaixo do mínimo</span>}</>, texto: (r: ItemRepor) => r.descricao + (r.abaixoMinimo ? " (abaixo do mínimo)" : ""), csv: (r: ItemRepor) => r.descricao },
									{ titulo: "Categoria", tela: (r: ItemRepor) => r.categoria, csv: (r: ItemRepor) => r.categoria },
									{ titulo: "Estoque", tela: (r: ItemRepor) => qtdFmt(r.estoque, r.unidade), texto: (r: ItemRepor) => qtdFmt(r.estoque, r.unidade), csv: (r: ItemRepor) => qtdCsv(r.estoque), direita: true },
									{ titulo: "Mínimo", tela: (r: ItemRepor) => qtdFmt(r.minimo, r.unidade), texto: (r: ItemRepor) => qtdFmt(r.minimo, r.unidade), csv: (r: ItemRepor) => qtdCsv(r.minimo), direita: true },
									{ titulo: "Vende por dia", tela: (r: ItemRepor) => porDiaFmt(r), texto: (r: ItemRepor) => porDiaFmt(r), csv: (r: ItemRepor) => qtdCsv(r.porDia), direita: true },
									{ titulo: "Acaba em", tela: (r: ItemRepor) => (r.diasRestantes == null ? "—" : r.diasRestantes === 0 ? <b className="text-red-700">acabou</b> : `${r.diasRestantes} dias`), texto: (r: ItemRepor) => (r.diasRestantes == null ? "—" : r.diasRestantes === 0 ? "acabou" : `${r.diasRestantes} dias`), csv: (r: ItemRepor) => r.diasRestantes, direita: true },
									{ titulo: "Já pedido", tela: (r: ItemRepor) => (r.pendente ? qtdFmt(r.pendente, r.unidade) : ""), texto: (r: ItemRepor) => (r.pendente ? qtdFmt(r.pendente, r.unidade) : ""), csv: (r: ItemRepor) => qtdCsv(r.pendente || null), direita: true },
									{ titulo: "Comprar", tela: (r: ItemRepor) => <b>{qtdFmt(r.sugerido, r.unidade)}</b>, texto: (r: ItemRepor) => qtdFmt(r.sugerido, r.unidade), csv: (r: ItemRepor) => qtdCsv(r.sugerido), direita: true },
									{ titulo: "Custo estimado", tela: (r: ItemRepor) => (r.custoSugerido == null ? "" : brl(r.custoSugerido)), texto: (r: ItemRepor) => (r.custoSugerido == null ? "" : brl(r.custoSugerido)), csv: (r: ItemRepor) => reaisCsv(r.custoSugerido), direita: true },
								],
								linhas: dados.itens,
								rodape: [`${dados.itens.length} produto(s)`, "", "", "", "", "", "", "", brl(t!.custoSugerido)],
							} satisfies Secao<ItemRepor>,
						]
					: []
			}
			carregando={carregando}
			erro={erro}
		/>
	);
}

// ---------- Lucro bruto ----------
interface ItemLucro { descricao: string; categoria: string; unidade: string; qtd: number; receita: number; custo: number; lucro: number; margemBp: number | null; semCusto: number }
interface Lucro { itens: ItemLucro[]; totais: { receita: number; custo: number; lucro: number; margemBp: number | null; semCusto: number; custoAtual: number; itens: number } }

function periodos() {
	const h = new Date();
	return [
		["Este mês", iso(new Date(h.getFullYear(), h.getMonth(), 1)), iso(h)],
		["Mês passado", iso(new Date(h.getFullYear(), h.getMonth() - 1, 1)), iso(new Date(h.getFullYear(), h.getMonth(), 0))],
		["Últimos 30 dias", iso(new Date(h.getFullYear(), h.getMonth(), h.getDate() - 29)), iso(h)],
		["Este ano", iso(new Date(h.getFullYear(), 0, 1)), iso(h)],
	] as const;
}

function RelLucro({ me }: { me: Me }) {
	const [periodo, setPeriodo] = useState(() => ({ de: periodos()[0][1], ate: periodos()[0][2] }));
	const [agrupar, setAgrupar] = useState<"produto" | "categoria">("produto");
	const [categoria, setCategoria] = useState("");
	const { dados, erro, carregando } = useRelatorio<Lucro>(
		`/relatorios/gerenciais/lucro?de=${periodo.de}&ate=${periodo.ate}&agrupar=${agrupar}&categoria=${encodeURIComponent(categoria)}`,
	);
	const t = dados?.totais;
	const porCat = agrupar === "categoria";
	const avisos = [
		...(t?.custoAtual ? [`${t.custoAtual} de ${t.itens} itens vendidos são de antes do PDV guardar o custo na venda: para eles foi usado o custo de hoje.`] : []),
		...(t?.semCusto ? [`${t.semCusto} item(ns) vendido(s) de produtos sem custo cadastrado contam com custo zero, o que aumenta o lucro. Informe o custo em Estoque.`] : []),
		"A receita é o valor pago pelo cliente, já com os descontos. Trocas e devoluções não são descontadas.",
	];
	const fmtD = (s: string) => new Date(`${s}T12:00:00`).toLocaleDateString("pt-BR");
	return (
		<Moldura
			me={me}
			titulo={`Lucro bruto por ${agrupar}`}
			arquivo={`lucro-bruto-${agrupar}`}
			filtroTexto={`${fmtD(periodo.de)} a ${fmtD(periodo.ate)}${categoria ? ` · ${categoria}` : ""}`}
			filtros={
				<>
					<select
						value={periodos().find(([, de, ate]) => de === periodo.de && ate === periodo.ate)?.[0] ?? ""}
						onChange={(e) => {
							const p = periodos().find(([r]) => r === e.target.value);
							if (p) setPeriodo({ de: p[1], ate: p[2] });
						}}
						className={sel}
						aria-label="Período"
					>
						{periodos().map(([r]) => (
							<option key={r}>{r}</option>
						))}
						<option value="">Outro período</option>
					</select>
					<span className="flex items-center gap-1 rounded-xl bg-white px-2 py-1 text-sm shadow-sm ring-1 ring-slate-200">
						<input type="date" value={periodo.de} max={periodo.ate} onChange={(e) => e.target.value && setPeriodo((p) => ({ ...p, de: e.target.value }))} className="rounded px-1 py-0.5" />
						<span className="text-slate-400">até</span>
						<input type="date" value={periodo.ate} min={periodo.de} onChange={(e) => e.target.value && setPeriodo((p) => ({ ...p, ate: e.target.value }))} className="rounded px-1 py-0.5" />
					</span>
					<select value={agrupar} onChange={(e) => setAgrupar(e.target.value as typeof agrupar)} className={sel} aria-label="Agrupar">
						<option value="produto">Por produto</option>
						<option value="categoria">Por categoria</option>
					</select>
					{!porCat && <FiltroCategoria valor={categoria} onChange={setCategoria} />}
				</>
			}
			resumo={t ? [["Receita", brl(t.receita)], ["Custo", brl(t.custo)], ["Lucro bruto", brl(t.lucro)], ["Margem", pct(t.margemBp)]] : []}
			avisos={avisos}
			secoes={
				dados
					? [
							{
								colunas: [
									...(porCat
										? [{ titulo: "Categoria", tela: (r: ItemLucro) => r.categoria, csv: (r: ItemLucro) => r.categoria }]
										: [
												{ titulo: "Produto", tela: (r: ItemLucro) => <>{r.descricao}{r.semCusto > 0 && <span className="ml-1 rounded bg-amber-100 px-1 text-xs text-amber-800">sem custo</span>}</>, texto: (r: ItemLucro) => r.descricao + (r.semCusto > 0 ? " (sem custo)" : ""), csv: (r: ItemLucro) => r.descricao },
												{ titulo: "Categoria", tela: (r: ItemLucro) => r.categoria, csv: (r: ItemLucro) => r.categoria },
												{ titulo: "Quantidade", tela: (r: ItemLucro) => qtdFmt(r.qtd, r.unidade), texto: (r: ItemLucro) => qtdFmt(r.qtd, r.unidade), csv: (r: ItemLucro) => qtdCsv(r.qtd), direita: true },
											]),
									{ titulo: "Receita", tela: (r: ItemLucro) => brl(r.receita), texto: (r: ItemLucro) => brl(r.receita), csv: (r: ItemLucro) => reaisCsv(r.receita), direita: true },
									{ titulo: "Custo", tela: (r: ItemLucro) => brl(r.custo), texto: (r: ItemLucro) => brl(r.custo), csv: (r: ItemLucro) => reaisCsv(r.custo), direita: true },
									{ titulo: "Lucro bruto", tela: (r: ItemLucro) => <b className={r.lucro < 0 ? "text-red-700" : ""}>{brl(r.lucro)}</b>, texto: (r: ItemLucro) => brl(r.lucro), csv: (r: ItemLucro) => reaisCsv(r.lucro), direita: true },
									{ titulo: "Margem", tela: (r: ItemLucro) => <span className={(r.margemBp ?? 0) < 0 ? "text-red-700" : ""}>{pct(r.margemBp)}</span>, texto: (r: ItemLucro) => pct(r.margemBp), csv: (r: ItemLucro) => (r.margemBp == null ? "" : (r.margemBp / 100).toFixed(1).replace(".", ",")), direita: true },
								],
								linhas: dados.itens,
								rodape: [...(porCat ? [`${dados.itens.length} categoria(s)`] : [`${dados.itens.length} produto(s)`, "", ""]), brl(t!.receita), brl(t!.custo), brl(t!.lucro), pct(t!.margemBp)],
							} satisfies Secao<ItemLucro>,
						]
					: []
			}
			carregando={carregando}
			erro={erro}
		/>
	);
}

/** Aba Gerenciais da tela Relatórios. */
export default function RelatoriosGerenciais({ me }: { me: Me }) {
	const [rel, setRel] = useState<Id>("estoque");
	const [popup, setPopup] = useState(false);
	useEffect(() => {
		const f = () => setPopup(true);
		window.addEventListener("relatorio-popup", f);
		return () => window.removeEventListener("relatorio-popup", f);
	}, []);

	if (!me.tenant.relatoriosGerenciais)
		return (
			<div className="rounded-2xl bg-white p-6 shadow-sm ring-1 ring-slate-200">
				<div className="flex items-center gap-2 text-lg font-semibold">
					<span aria-hidden>🔒</span> Relatórios gerenciais
				</div>
				<p className="mt-1 text-sm text-slate-600">
					Não fazem parte do plano atual da loja. Para liberar, veja os planos em <b>engrenagem › Plano e adicionais</b>.
				</p>
				<ul className="mt-4 grid gap-3 sm:grid-cols-2">
					{RELATORIOS.map((r) => (
						<li key={r.id} className="rounded-xl bg-slate-50 p-3 text-sm">
							<b>{r.titulo}</b>
							<p className="text-slate-500">{r.descricao}</p>
						</li>
					))}
				</ul>
			</div>
		);

	return (
		<div className="space-y-3">
			<div className="flex flex-wrap gap-2">
				{RELATORIOS.map((r) => (
					<button
						key={r.id}
						onClick={() => setRel(r.id)}
						title={r.descricao}
						className={`rounded-xl px-3 py-2 text-sm font-medium shadow-sm ring-1 ${rel === r.id ? "bg-slate-900 text-white ring-slate-900" : "bg-white text-slate-700 ring-slate-200 hover:ring-slate-300"}`}
					>
						{r.titulo}
					</button>
				))}
			</div>
			<p className="text-sm text-slate-500">{RELATORIOS.find((r) => r.id === rel)!.descricao}</p>
			{popup && (
				<p className="rounded-xl bg-amber-50 px-4 py-2 text-sm text-amber-900">
					O navegador bloqueou a janela de impressão. Permita pop-ups para o PDV e clique de novo em Imprimir / PDF.
				</p>
			)}
			{rel === "estoque" && <RelEstoque me={me} />}
			{rel === "devedores" && <RelDevedores me={me} />}
			{rel === "repor" && <RelRepor me={me} />}
			{rel === "lucro" && <RelLucro me={me} />}
		</div>
	);
}
