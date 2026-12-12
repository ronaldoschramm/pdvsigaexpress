import { CHAVE_KARDEX, kardexPendente } from "../lib/kardex";
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { api, brl, type Me } from "../lib/api";
import { telFmt } from "../lib/clientes";
import { linkWhatsApp } from "../lib/cobranca-fiado";

/**
 * Relatórios › Gerenciais: estoque valorizado, devedores do fiado, produtos para repor e lucro bruto.
 * Cada relatório aparece na tela, imprime em A4 (ou salva em PDF pela janela de impressão) e baixa em planilha.
 * Liberados pelo plano (Administração › Planos › Relatórios gerenciais).
 */

type Id = "estoque" | "kardex" | "repor" | "parados" | "abc" | "devedores" | "idade" | "melhores" | "sumidos" | "lucro";
const RELATORIOS: { id: Id; grupo: string; titulo: string; descricao: string }[] = [
	{ id: "estoque", grupo: "Estoque", titulo: "Estoque valorizado", descricao: "Quanto vale o estoque, a custo e a preço de venda, por produto e por categoria." },
	{ id: "kardex", grupo: "Estoque", titulo: "Kardex do produto", descricao: "Todas as entradas e saídas de um produto no período, com o saldo depois de cada movimento." },
	{ id: "repor", grupo: "Estoque", titulo: "Produtos para repor", descricao: "O que está abaixo do mínimo ou vai acabar logo, com a quantidade sugerida para comprar." },
	{ id: "parados", grupo: "Estoque", titulo: "Produtos parados", descricao: "Produtos com estoque que não vendem há 30, 60, 90 ou mais dias, com o dinheiro parado em cada um." },
	{ id: "abc", grupo: "Estoque", titulo: "Curva ABC", descricao: "Os produtos que fazem 80% do faturamento (A), os do meio (B) e o resto (C): onde nunca pode faltar mercadoria." },
	{ id: "devedores", grupo: "Fiado", titulo: "Devedores do fiado", descricao: "Quem deve, quanto, desde quando e quando pagou pela última vez." },
	{ id: "idade", grupo: "Fiado", titulo: "Idade da dívida", descricao: "Quanto do fiado está em aberto há até 30, 31 a 60, 61 a 90 e mais de 90 dias, por cliente." },
	{ id: "melhores", grupo: "Clientes", titulo: "Melhores clientes", descricao: "Quem mais comprou no período: valor, número de compras e ticket médio." },
	{ id: "sumidos", grupo: "Clientes", titulo: "Clientes sumidos", descricao: "Clientes que compravam com frequência e não aparecem há algum tempo, para chamar de volta." },
	{ id: "lucro", grupo: "Lucro", titulo: "Lucro bruto", descricao: "Venda menos custo, por produto ou por categoria, com a margem de cada um." },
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

type Periodo = { de: string; ate: string };
const periodoInicial = (): Periodo => ({ de: periodos()[0][1], ate: periodos()[0][2] });
const fmtD = (s: string) => new Date(`${s}T12:00:00`).toLocaleDateString("pt-BR");
const periodoTexto = (p: Periodo) => `${fmtD(p.de)} a ${fmtD(p.ate)}`;

function FiltroPeriodo({ periodo, onChange }: { periodo: Periodo; onChange: (p: Periodo) => void }) {
	return (
		<>
			<select
				value={periodos().find(([, de, ate]) => de === periodo.de && ate === periodo.ate)?.[0] ?? ""}
				onChange={(e) => {
					const p = periodos().find(([r]) => r === e.target.value);
					if (p) onChange({ de: p[1], ate: p[2] });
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
				<input type="date" value={periodo.de} max={periodo.ate} onChange={(e) => e.target.value && onChange({ ...periodo, de: e.target.value })} className="rounded px-1 py-0.5" />
				<span className="text-slate-400">até</span>
				<input type="date" value={periodo.ate} min={periodo.de} onChange={(e) => e.target.value && onChange({ ...periodo, ate: e.target.value })} className="rounded px-1 py-0.5" />
			</span>
		</>
	);
}

function SelDias({ rotulo, valor, opcoes, onChange }: { rotulo: string; valor: number; opcoes: number[]; onChange: (n: number) => void }) {
	return (
		<label className="text-sm text-slate-600">
			{rotulo}{" "}
			<select value={valor} onChange={(e) => onChange(Number(e.target.value))} className={sel}>
				{opcoes.map((d) => (
					<option key={d} value={d}>
						{d} dias
					</option>
				))}
			</select>
		</label>
	);
}

function RelLucro({ me }: { me: Me }) {
	const [periodo, setPeriodo] = useState(periodoInicial);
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
	return (
		<Moldura
			me={me}
			titulo={`Lucro bruto por ${agrupar}`}
			arquivo={`lucro-bruto-${agrupar}`}
			filtroTexto={`${periodoTexto(periodo)}${categoria ? ` · ${categoria}` : ""}`}
			filtros={
				<>
					<FiltroPeriodo periodo={periodo} onChange={setPeriodo} />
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

// ---------- Kardex ----------
interface ProdutoBusca { id: string; codigo: string | null; ean: string | null; descricao: string; unidade: string; estoque: number | null; ativo: number }
interface MovKardex { criado_em: string; tipo: string; documento: string; usuario: string | null; entrada: number; saida: number; saldo: number }
interface Kardex {
	produto: { id: string; codigo: string | null; descricao: string; unidade: string; estoque: number | null; ativo: number };
	saldoAnterior: number; movimentos: MovKardex[]; totais: { entradas: number; saidas: number; saldoFinal: number; movimentos: number; semControle: boolean };
}
const TIPO_MOV: Record<string, string> = {
	VENDA: "Venda", CANCELAMENTO: "Venda cancelada", DEVOLUCAO: "Devolução do cliente", COMPRA: "Compra", ENTRADA: "Entrada manual",
	AJUSTE: "Ajuste / inventário", PERDA: "Perda", TRANSFERENCIA: "Transferência entre lojas",
};
const dataHoraFmt = (iso: string) => new Date(iso).toLocaleString("pt-BR", { dateStyle: "short", timeStyle: "short" });

const semAcento = (t: string) => t.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();

/** Combo de produtos: a lista toda ao abrir, filtrada enquanto digita; setas escolhem e Enter abre o Kardex. */
function BuscaProduto({ atual, onEscolher }: { atual: string | null; onEscolher: (p: ProdutoBusca) => void }) {
	const [todos, setTodos] = useState<ProdutoBusca[] | null>(null);
	const [erroLista, setErroLista] = useState(false);
	const [q, setQ] = useState("");
	const [aberta, setAberta] = useState(false);
	const [marcado, setMarcado] = useState(0);
	const listaRef = useRef<HTMLUListElement>(null);
	useEffect(() => {
		let vivo = true;
		api<{ produtos: ProdutoBusca[] }>("/relatorios/gerenciais/kardex/produtos")
			.then((r) => vivo && setTodos(r.produtos))
			.catch(() => vivo && setErroLista(true));
		return () => {
			vivo = false;
		};
	}, []);
	const filtrados = useMemo(() => {
		if (!todos) return [];
		const t = semAcento(q.trim());
		if (!t) return todos;
		const palavras = t.split(/\s+/);
		const dig = q.replace(/\D/g, "");
		return todos.filter((p) => {
			const d = semAcento(p.descricao);
			return palavras.every((w) => d.includes(w)) || semAcento(p.codigo ?? "") === t || (dig.length >= 3 && (p.ean ?? "").includes(dig));
		});
	}, [todos, q]);
	const visiveis = filtrados.slice(0, 300);
	const escolher = (p: ProdutoBusca) => {
		onEscolher(p);
		setQ("");
		setAberta(false);
	};
	const mover = (n: number) => {
		const k = Math.max(0, Math.min(visiveis.length - 1, marcado + n));
		setMarcado(k);
		listaRef.current?.children[k]?.scrollIntoView({ block: "nearest" });
	};
	return (
		<div className="relative">
			<div className="flex w-96 max-w-full items-center gap-1 rounded-xl bg-white text-sm shadow-sm ring-1 ring-slate-200 focus-within:ring-2 focus-within:ring-emerald-500">
				<input
					value={q}
					onChange={(e) => {
						setQ(e.target.value);
						setMarcado(0);
						setAberta(true);
					}}
					onFocus={() => setAberta(true)}
					onClick={() => setAberta(true)}
					onBlur={() => setAberta(false)}
					onKeyDown={(e) => {
						if (e.key === "ArrowDown") {
							e.preventDefault();
							if (!aberta) setAberta(true);
							else mover(1);
						} else if (e.key === "ArrowUp") {
							e.preventDefault();
							mover(-1);
						} else if (e.key === "PageDown") {
							e.preventDefault();
							mover(10);
						} else if (e.key === "PageUp") {
							e.preventDefault();
							mover(-10);
						} else if (e.key === "Enter" && aberta && visiveis[marcado]) {
							e.preventDefault();
							escolher(visiveis[marcado]);
						} else if (e.key === "Escape") setAberta(false);
					}}
					placeholder={atual ? `${atual} · trocar de produto…` : "Escolha ou digite o produto (nome, código ou código de barras)"}
					className="min-w-0 flex-1 bg-transparent px-3 py-2 outline-none"
					aria-label="Produto"
					role="combobox"
					aria-expanded={aberta}
					aria-controls="kardex-lista"
				/>
				<button
					type="button"
					tabIndex={-1}
					onMouseDown={(e) => {
						e.preventDefault();
						setAberta((a) => !a);
					}}
					className="px-3 py-2 text-slate-500 hover:text-slate-800"
					aria-label="Mostrar todos os produtos"
				>
					▾
				</button>
			</div>
			{aberta && (
				<div className="absolute z-20 mt-1 w-[32rem] max-w-[92vw] overflow-hidden rounded-xl bg-white text-sm shadow-lg ring-1 ring-slate-200">
					{!todos ? (
						<p className="px-3 py-2 text-slate-500">{erroLista ? "Não foi possível carregar os produtos." : "Carregando produtos…"}</p>
					) : visiveis.length === 0 ? (
						<p className="px-3 py-2 text-slate-500">{todos.length ? "Nenhum produto encontrado." : "Nenhum produto com controle de estoque."}</p>
					) : (
						<>
							<ul id="kardex-lista" ref={listaRef} role="listbox" className="max-h-80 overflow-auto">
								{visiveis.map((p, k) => (
									<li key={p.id} role="option" aria-selected={k === marcado}>
										<button
											type="button"
											onMouseDown={(e) => e.preventDefault()}
											onMouseEnter={() => setMarcado(k)}
											onClick={() => escolher(p)}
											className={`flex w-full items-center justify-between gap-3 px-3 py-2 text-left ${k === marcado ? "bg-emerald-50" : ""}`}
										>
											<span className="min-w-0">
												<span className="block truncate">
													{p.descricao}
													{!p.ativo && <span className="ml-1 rounded bg-slate-200 px-1 text-xs">inativo</span>}
												</span>
												<span className="block text-xs text-slate-400">{[p.codigo && `cód. ${p.codigo}`, p.ean].filter(Boolean).join(" · ")}</span>
											</span>
											<span className={`shrink-0 tabular-nums ${p.estoque != null && p.estoque < 0 ? "text-red-700" : "text-slate-500"}`}>
												{p.estoque == null ? "sem controle" : qtdFmt(p.estoque, p.unidade)}
											</span>
										</button>
									</li>
								))}
							</ul>
							<p className="border-t border-slate-100 px-3 py-1.5 text-xs text-slate-400">
								{filtrados.length > visiveis.length
									? `Mostrando ${visiveis.length} de ${filtrados.length} produtos: digite para filtrar.`
									: `${filtrados.length} produto(s) · ↑↓ para escolher, Enter para abrir`}
							</p>
						</>
					)}
				</div>
			)}
		</div>
	);
}

function RelKardex({ me }: { me: Me }) {
	const [produto, setProduto] = useState<{ id: string; descricao: string; unidade: string } | null>(() => {
		const j = sessionStorage.getItem(CHAVE_KARDEX);
		sessionStorage.removeItem(CHAVE_KARDEX);
		try {
			return j ? (JSON.parse(j) as { id: string; descricao: string; unidade: string }) : null;
		} catch {
			return null;
		}
	});
	const [periodo, setPeriodo] = useState(periodoInicial);
	const url = produto ? `/relatorios/gerenciais/kardex?produto=${encodeURIComponent(produto.id)}&de=${periodo.de}&ate=${periodo.ate}` : null;
	const { dados, erro, carregando } = useRelatorio<Kardex>(url ?? "/relatorios/gerenciais/categorias");
	const k = url ? (dados as Kardex | null) : null;
	const un = k?.produto.unidade ?? produto?.unidade ?? "UN";
	const t = k?.totais;
	type Linha = MovKardex & { anterior?: boolean };
	const linhas: Linha[] = k ? [{ criado_em: "", tipo: "", documento: "", usuario: null, entrada: 0, saida: 0, saldo: k.saldoAnterior, anterior: true }, ...k.movimentos] : [];
	const q = (m: number) => (m ? qtdFmt(m, un) : "");
	return (
		<div className="space-y-3">
			<div className="flex flex-wrap items-center gap-2">
				<BuscaProduto atual={produto?.descricao ?? null} onEscolher={(p) => setProduto({ id: p.id, descricao: p.descricao, unidade: p.unidade })} />
				{produto && (
					<span className="rounded-xl bg-emerald-50 px-3 py-2 text-sm text-emerald-900 ring-1 ring-emerald-200">
						<b>{produto.descricao}</b>
						{k?.produto.codigo ? ` · cód. ${k.produto.codigo}` : ""}
					</span>
				)}
			</div>
			{!produto ? (
				<p className="rounded-2xl bg-white py-12 text-center text-slate-400 shadow-sm ring-1 ring-slate-200">Escolha um produto na lista acima (ou digite parte do nome) para ver as entradas e saídas dele.</p>
			) : (
				<Moldura
					me={me}
					titulo={`Kardex · ${produto.descricao}`}
					arquivo={`kardex-${produto.descricao.normalize("NFD").replace(/[^\w]+/g, "-").toLowerCase().slice(0, 40)}`}
					filtroTexto={`${periodoTexto(periodo)}${k?.produto.codigo ? ` · cód. ${k.produto.codigo}` : ""}`}
					filtros={<FiltroPeriodo periodo={periodo} onChange={setPeriodo} />}
					resumo={t && k ? [["Saldo anterior", qtdFmt(k.saldoAnterior, un)], ["Entradas", qtdFmt(t.entradas, un)], ["Saídas", qtdFmt(t.saidas, un)], ["Saldo no fim do período", qtdFmt(t.saldoFinal, un)]] : []}
					avisos={[
						...(t?.semControle ? ["Este produto está sem controle de estoque agora: o saldo é contado a partir de zero e só mostra os movimentos que ficaram registrados."] : []),
						...(k && k.produto.estoque != null && periodo.ate >= iso(new Date()) && t?.saldoFinal !== k.produto.estoque ? [`O estoque de agora é ${qtdFmt(k.produto.estoque, un)}.`] : []),
					]}
					secoes={
						k
							? [
									{
										colunas: [
											{ titulo: "Data", tela: (r: Linha) => (r.anterior ? "" : dataHoraFmt(r.criado_em)), csv: (r: Linha) => (r.anterior ? "" : dataHoraFmt(r.criado_em)) },
											{ titulo: "Movimento", tela: (r: Linha) => (r.anterior ? <i className="text-slate-500">Saldo anterior</i> : TIPO_MOV[r.tipo] ?? r.tipo), texto: (r: Linha) => (r.anterior ? "Saldo anterior" : TIPO_MOV[r.tipo] ?? r.tipo), csv: (r: Linha) => (r.anterior ? "Saldo anterior" : TIPO_MOV[r.tipo] ?? r.tipo) },
											{ titulo: "Documento / motivo", tela: (r: Linha) => r.documento, csv: (r: Linha) => r.documento },
											{ titulo: "Usuário", tela: (r: Linha) => r.usuario ?? "", csv: (r: Linha) => r.usuario ?? "" },
											{ titulo: "Entrada", tela: (r: Linha) => <span className="text-emerald-700">{q(r.entrada)}</span>, texto: (r: Linha) => q(r.entrada), csv: (r: Linha) => (r.entrada ? qtdCsv(r.entrada) : ""), direita: true },
											{ titulo: "Saída", tela: (r: Linha) => <span className="text-red-700">{q(r.saida)}</span>, texto: (r: Linha) => q(r.saida), csv: (r: Linha) => (r.saida ? qtdCsv(r.saida) : ""), direita: true },
											{ titulo: "Saldo", tela: (r: Linha) => <b className={r.saldo < 0 ? "text-red-700" : ""}>{qtdFmt(r.saldo, un)}</b>, texto: (r: Linha) => qtdFmt(r.saldo, un), csv: (r: Linha) => qtdCsv(r.saldo), direita: true },
										],
										linhas,
										rodape: [`${t!.movimentos} movimento(s)`, "", "", "", qtdFmt(t!.entradas, un), qtdFmt(t!.saidas, un), qtdFmt(t!.saldoFinal, un)],
									} satisfies Secao<Linha>,
								]
							: []
					}
					carregando={carregando || (!!url && !k && !erro)}
					erro={erro}
				/>
			)}
		</div>
	);
}

// ---------- Produtos parados ----------
interface ItemParado { codigo: string | null; descricao: string; categoria: string; unidade: string; estoque: number; custo_cent: number | null; ultima: string | null; dias: number | null; valorCusto: number | null; valorVenda: number }
interface Parados { dias: number; itens: ItemParado[]; totais: { produtos: number; valorCusto: number; valorVenda: number; nuncaVendidos: number; semCusto: number } }

function RelParados({ me }: { me: Me }) {
	const [dias, setDias] = useState(60);
	const [categoria, setCategoria] = useState("");
	const { dados, erro, carregando } = useRelatorio<Parados>(`/relatorios/gerenciais/parados?dias=${dias}&categoria=${encodeURIComponent(categoria)}`);
	const t = dados?.totais;
	const ult = (r: ItemParado) => (r.ultima ? `${dataFmt(r.ultima)} (${r.dias} dias)` : "nunca vendeu");
	return (
		<Moldura
			me={me}
			titulo="Produtos parados"
			arquivo="produtos-parados"
			filtroTexto={`sem venda há mais de ${dias} dias${categoria ? ` · ${categoria}` : ""}`}
			filtros={
				<>
					<SelDias rotulo="Sem venda há mais de" valor={dias} opcoes={[30, 60, 90, 180, 365]} onChange={setDias} />
					<FiltroCategoria valor={categoria} onChange={setCategoria} />
				</>
			}
			resumo={t ? [["Dinheiro parado (custo)", brl(t.valorCusto)], ["A preço de venda", brl(t.valorVenda)], ["Produtos parados", String(t.produtos)], ["Nunca vendidos", String(t.nuncaVendidos)]] : []}
			avisos={[
				...(t?.semCusto ? [`${t.semCusto} produto(s) sem custo cadastrado ficam fora do dinheiro parado.`] : []),
				"Só entram produtos com controle de estoque e saldo positivo. Para o que nunca vendeu, conta a primeira entrada no estoque.",
			]}
			secoes={
				dados
					? [
							{
								colunas: [
									{ titulo: "Produto", tela: (r: ItemParado) => r.descricao, csv: (r: ItemParado) => r.descricao },
									{ titulo: "Categoria", tela: (r: ItemParado) => r.categoria, csv: (r: ItemParado) => r.categoria },
									{ titulo: "Estoque", tela: (r: ItemParado) => qtdFmt(r.estoque, r.unidade), texto: (r: ItemParado) => qtdFmt(r.estoque, r.unidade), csv: (r: ItemParado) => qtdCsv(r.estoque), direita: true },
									{ titulo: "Última venda", tela: (r: ItemParado) => (r.ultima ? ult(r) : <span className="text-amber-700">nunca vendeu</span>), texto: ult, csv: (r: ItemParado) => dataFmt(r.ultima) || "nunca", direita: true },
									{ titulo: "Custo médio", tela: (r: ItemParado) => (r.custo_cent == null ? "" : brl(r.custo_cent)), texto: (r: ItemParado) => (r.custo_cent == null ? "" : brl(r.custo_cent)), csv: (r: ItemParado) => reaisCsv(r.custo_cent), direita: true },
									{ titulo: "Parado (custo)", tela: (r: ItemParado) => <b>{r.valorCusto == null ? "" : brl(r.valorCusto)}</b>, texto: (r: ItemParado) => (r.valorCusto == null ? "" : brl(r.valorCusto)), csv: (r: ItemParado) => reaisCsv(r.valorCusto), direita: true },
									{ titulo: "A preço de venda", tela: (r: ItemParado) => brl(r.valorVenda), texto: (r: ItemParado) => brl(r.valorVenda), csv: (r: ItemParado) => reaisCsv(r.valorVenda), direita: true },
								],
								linhas: dados.itens,
								rodape: [`${dados.itens.length} produto(s)`, "", "", "", "", brl(t!.valorCusto), brl(t!.valorVenda)],
							} satisfies Secao<ItemParado>,
						]
					: []
			}
			carregando={carregando}
			erro={erro}
		/>
	);
}

// ---------- Curva ABC ----------
interface ItemAbc { descricao: string; categoria: string; unidade: string; qtd: number; vendas: number; receita: number; participacaoBp: number; acumuladoBp: number; classe: "A" | "B" | "C" }
interface Abc { itens: ItemAbc[]; totais: { produtos: number; receita: number; A: { produtos: number; receita: number }; B: { produtos: number; receita: number }; C: { produtos: number; receita: number } } }
const COR_CLASSE = { A: "bg-emerald-100 text-emerald-800", B: "bg-sky-100 text-sky-800", C: "bg-slate-100 text-slate-600" };

function RelAbc({ me }: { me: Me }) {
	const [periodo, setPeriodo] = useState(periodoInicial);
	const [categoria, setCategoria] = useState("");
	const [classe, setClasse] = useState<"" | "A" | "B" | "C">("");
	const { dados, erro, carregando } = useRelatorio<Abc>(`/relatorios/gerenciais/abc?de=${periodo.de}&ate=${periodo.ate}&categoria=${encodeURIComponent(categoria)}`);
	const t = dados?.totais;
	const linhas = (dados?.itens ?? []).filter((i) => !classe || i.classe === classe);
	const cls = (k: "A" | "B" | "C") => (t ? `${t[k].produtos} produto(s) · ${brl(t[k].receita)}` : "");
	return (
		<Moldura
			me={me}
			titulo="Curva ABC"
			arquivo="curva-abc"
			filtroTexto={`${periodoTexto(periodo)}${categoria ? ` · ${categoria}` : ""}${classe ? ` · só classe ${classe}` : ""}`}
			filtros={
				<>
					<FiltroPeriodo periodo={periodo} onChange={setPeriodo} />
					<FiltroCategoria valor={categoria} onChange={setCategoria} />
					<select value={classe} onChange={(e) => setClasse(e.target.value as typeof classe)} className={sel} aria-label="Classe">
						<option value="">Classes A, B e C</option>
						<option value="A">Só classe A</option>
						<option value="B">Só classe B</option>
						<option value="C">Só classe C</option>
					</select>
				</>
			}
			resumo={t ? [["Faturamento", brl(t.receita)], ["Classe A (80%)", cls("A")], ["Classe B (15%)", cls("B")], ["Classe C (5%)", cls("C")]] : []}
			avisos={t && t.produtos ? [`Classe A: os ${t.A.produtos} produtos que fazem 80% do faturamento. Não deixe faltar; confira preço e estoque deles primeiro.`] : []}
			secoes={
				dados
					? [
							{
								colunas: [
									{ titulo: "Classe", tela: (r: ItemAbc) => <span className={`rounded px-2 py-0.5 text-xs font-bold ${COR_CLASSE[r.classe]}`}>{r.classe}</span>, texto: (r: ItemAbc) => r.classe, csv: (r: ItemAbc) => r.classe },
									{ titulo: "Produto", tela: (r: ItemAbc) => r.descricao, csv: (r: ItemAbc) => r.descricao },
									{ titulo: "Categoria", tela: (r: ItemAbc) => r.categoria, csv: (r: ItemAbc) => r.categoria },
									{ titulo: "Quantidade", tela: (r: ItemAbc) => qtdFmt(r.qtd, r.unidade), texto: (r: ItemAbc) => qtdFmt(r.qtd, r.unidade), csv: (r: ItemAbc) => qtdCsv(r.qtd), direita: true },
									{ titulo: "Faturamento", tela: (r: ItemAbc) => brl(r.receita), texto: (r: ItemAbc) => brl(r.receita), csv: (r: ItemAbc) => reaisCsv(r.receita), direita: true },
									{ titulo: "% do total", tela: (r: ItemAbc) => pct(r.participacaoBp), texto: (r: ItemAbc) => pct(r.participacaoBp), csv: (r: ItemAbc) => (r.participacaoBp / 100).toFixed(2).replace(".", ","), direita: true },
									{ titulo: "% acumulado", tela: (r: ItemAbc) => pct(r.acumuladoBp), texto: (r: ItemAbc) => pct(r.acumuladoBp), csv: (r: ItemAbc) => (r.acumuladoBp / 100).toFixed(2).replace(".", ","), direita: true },
								],
								linhas,
								rodape: ["", `${linhas.length} produto(s)`, "", "", brl(linhas.reduce((s, i) => s + i.receita, 0)), "", ""],
							} satisfies Secao<ItemAbc>,
						]
					: []
			}
			carregando={carregando}
			erro={erro}
		/>
	);
}

// ---------- Idade da dívida ----------
interface ItemIdade { nome: string; telefone: string | null; saldo_cent: number; ativo: number; ate30: number; de31a60: number; de61a90: number; mais90: number }
interface Idade { itens: ItemIdade[]; totais: { clientes: number; total: number; ate30: number; de31a60: number; de61a90: number; mais90: number } }

function RelIdade({ me }: { me: Me }) {
	const { dados, erro, carregando } = useRelatorio<Idade>("/relatorios/gerenciais/fiado-idade");
	const [ordem, setOrdem] = useState<"total" | "antigo" | "nome">("total");
	const linhas = useMemo(
		() =>
			[...(dados?.itens ?? [])].sort((a, b) =>
				ordem === "nome" ? a.nome.localeCompare(b.nome) : ordem === "antigo" ? b.mais90 - a.mais90 || b.de61a90 - a.de61a90 || b.de31a60 - a.de31a60 : b.saldo_cent - a.saldo_cent,
			),
		[dados, ordem],
	);
	const t = dados?.totais;
	const p = (v: number) => (t && t.total ? ` (${pct(Math.round((v / t.total) * 10000))})` : "");
	const faixa = (k: "ate30" | "de31a60" | "de61a90" | "mais90", cor = "") => ({
		tela: (r: ItemIdade) => (r[k] ? <span className={cor}>{brl(r[k])}</span> : <span className="text-slate-300">—</span>),
		texto: (r: ItemIdade) => (r[k] ? brl(r[k]) : "—"),
		csv: (r: ItemIdade) => reaisCsv(r[k]),
		direita: true,
	});
	return (
		<Moldura
			me={me}
			titulo="Idade da dívida do fiado"
			arquivo="fiado-idade-da-divida"
			filtroTexto="posição de agora"
			filtros={
				<select value={ordem} onChange={(e) => setOrdem(e.target.value as typeof ordem)} className={sel} aria-label="Ordem">
					<option value="total">Maior dívida primeiro</option>
					<option value="antigo">Dívida mais antiga primeiro</option>
					<option value="nome">Nome</option>
				</select>
			}
			resumo={t ? [["Até 30 dias", brl(t.ate30) + p(t.ate30)], ["31 a 60 dias", brl(t.de31a60) + p(t.de31a60)], ["61 a 90 dias", brl(t.de61a90) + p(t.de61a90)], ["Mais de 90 dias", brl(t.mais90) + p(t.mais90)]] : []}
			avisos={[
				...(t?.mais90 ? [`${brl(t.mais90)} estão em aberto há mais de 90 dias: quanto mais antiga a dívida, menor a chance de receber. Vale cobrar esses clientes primeiro.`] : []),
				"Cada pagamento quita primeiro a compra mais antiga; a idade conta da data de cada compra ainda em aberto.",
			]}
			secoes={
				dados
					? [
							{
								colunas: [
									{ titulo: "Cliente", tela: (r: ItemIdade) => <>{r.nome}{!r.ativo && <span className="ml-1 rounded bg-slate-200 px-1 text-xs">inativo</span>}</>, texto: (r: ItemIdade) => r.nome, csv: (r: ItemIdade) => r.nome },
									{ titulo: "Telefone", tela: (r: ItemIdade) => (r.telefone ? telFmt(r.telefone) : ""), texto: (r: ItemIdade) => (r.telefone ? telFmt(r.telefone) : ""), csv: (r: ItemIdade) => r.telefone ?? "" },
									{ titulo: "Até 30 dias", ...faixa("ate30") },
									{ titulo: "31 a 60", ...faixa("de31a60", "text-amber-700") },
									{ titulo: "61 a 90", ...faixa("de61a90", "text-orange-700") },
									{ titulo: "Mais de 90", ...faixa("mais90", "font-semibold text-red-700") },
									{ titulo: "Total", tela: (r: ItemIdade) => <b>{brl(r.saldo_cent)}</b>, texto: (r: ItemIdade) => brl(r.saldo_cent), csv: (r: ItemIdade) => reaisCsv(r.saldo_cent), direita: true },
								],
								linhas,
								rodape: [`${linhas.length} cliente(s)`, "", brl(t!.ate30), brl(t!.de31a60), brl(t!.de61a90), brl(t!.mais90), brl(t!.total)],
							} satisfies Secao<ItemIdade>,
						]
					: []
			}
			carregando={carregando}
			erro={erro}
		/>
	);
}

// ---------- Melhores clientes ----------
interface ItemMelhor { nome: string; telefone: string | null; compras: number; total: number; ticket: number; ultima: string; saldo_cent: number; participacaoBp: number }
interface Melhores { itens: ItemMelhor[]; totais: { clientes: number; total: number; compras: number; vendasLoja: number } }

function RelMelhores({ me }: { me: Me }) {
	const [periodo, setPeriodo] = useState(periodoInicial);
	const [ordem, setOrdem] = useState<"total" | "compras" | "ticket">("total");
	const { dados, erro, carregando } = useRelatorio<Melhores>(`/relatorios/gerenciais/melhores-clientes?de=${periodo.de}&ate=${periodo.ate}`);
	const linhas = useMemo(() => [...(dados?.itens ?? [])].sort((a, b) => b[ordem] - a[ordem]), [dados, ordem]);
	const t = dados?.totais;
	return (
		<Moldura
			me={me}
			titulo="Melhores clientes"
			arquivo="melhores-clientes"
			filtroTexto={periodoTexto(periodo)}
			filtros={
				<>
					<FiltroPeriodo periodo={periodo} onChange={setPeriodo} />
					<select value={ordem} onChange={(e) => setOrdem(e.target.value as typeof ordem)} className={sel} aria-label="Ordem">
						<option value="total">Quem gastou mais</option>
						<option value="compras">Quem comprou mais vezes</option>
						<option value="ticket">Maior ticket médio</option>
					</select>
				</>
			}
			resumo={
				t
					? [
							["Comprado pelos clientes", brl(t.total)],
							["Clientes", String(t.clientes)],
							["Ticket médio", t.compras ? brl(Math.round(t.total / t.compras)) : "—"],
							["Das vendas da loja", t.vendasLoja ? pct(Math.round((t.total / t.vendasLoja) * 10000)) : "—"],
						]
					: []
			}
			avisos={["Entram só as vendas com o cliente identificado: no fiado ou com o cliente escolhido no caixa. Vendas canceladas ficam fora."]}
			secoes={
				dados
					? [
							{
								colunas: [
									{ titulo: "#", tela: (r: ItemMelhor) => linhas.indexOf(r) + 1, csv: (r: ItemMelhor) => linhas.indexOf(r) + 1, direita: true },
									{ titulo: "Cliente", tela: (r: ItemMelhor) => r.nome, csv: (r: ItemMelhor) => r.nome },
									{ titulo: "Telefone", tela: (r: ItemMelhor) => (r.telefone ? telFmt(r.telefone) : ""), texto: (r: ItemMelhor) => (r.telefone ? telFmt(r.telefone) : ""), csv: (r: ItemMelhor) => r.telefone ?? "" },
									{ titulo: "Compras", tela: (r: ItemMelhor) => r.compras, csv: (r: ItemMelhor) => r.compras, direita: true },
									{ titulo: "Total comprado", tela: (r: ItemMelhor) => <b>{brl(r.total)}</b>, texto: (r: ItemMelhor) => brl(r.total), csv: (r: ItemMelhor) => reaisCsv(r.total), direita: true },
									{ titulo: "Ticket médio", tela: (r: ItemMelhor) => brl(r.ticket), texto: (r: ItemMelhor) => brl(r.ticket), csv: (r: ItemMelhor) => reaisCsv(r.ticket), direita: true },
									{ titulo: "% do total", tela: (r: ItemMelhor) => pct(r.participacaoBp), texto: (r: ItemMelhor) => pct(r.participacaoBp), csv: (r: ItemMelhor) => (r.participacaoBp / 100).toFixed(2).replace(".", ","), direita: true },
									{ titulo: "Última compra", tela: (r: ItemMelhor) => dataFmt(r.ultima), texto: (r: ItemMelhor) => dataFmt(r.ultima), csv: (r: ItemMelhor) => dataFmt(r.ultima), direita: true },
									{ titulo: "Deve no fiado", tela: (r: ItemMelhor) => (r.saldo_cent > 0 ? <span className="text-amber-700">{brl(r.saldo_cent)}</span> : ""), texto: (r: ItemMelhor) => (r.saldo_cent > 0 ? brl(r.saldo_cent) : ""), csv: (r: ItemMelhor) => reaisCsv(r.saldo_cent || null), direita: true },
								],
								linhas,
								rodape: ["", `${linhas.length} cliente(s)`, "", String(t!.compras), brl(t!.total), "", "", "", ""],
							} satisfies Secao<ItemMelhor>,
						]
					: []
			}
			carregando={carregando}
			erro={erro}
		/>
	);
}

// ---------- Clientes sumidos ----------
interface ItemSumido { nome: string; telefone: string | null; compras: number; total: number; ticket: number; porMes: number; ultima: string; dias: number | null; saldo_cent: number }
interface Sumidos { itens: ItemSumido[]; totais: { clientes: number; total: number } }

function RelSumidos({ me }: { me: Me }) {
	const [dias, setDias] = useState(45);
	const [minimo, setMinimo] = useState(3);
	const { dados, erro, carregando } = useRelatorio<Sumidos>(`/relatorios/gerenciais/sumidos?dias=${dias}&minimo=${minimo}`);
	const t = dados?.totais;
	const loja = me.tenant.nome_fantasia || me.tenant.razao_social;
	const convite = (r: ItemSumido) =>
		`Olá, ${r.nome.trim().split(/\s+/)[0]}! Aqui é da ${loja}. Faz um tempinho que você não aparece por aqui e sentimos sua falta. Passa aqui pra ver as novidades!`;
	return (
		<Moldura
			me={me}
			titulo="Clientes sumidos"
			arquivo="clientes-sumidos"
			filtroTexto={`sem comprar há mais de ${dias} dias · pelo menos ${minimo} compras`}
			filtros={
				<>
					<SelDias rotulo="Sem comprar há mais de" valor={dias} opcoes={[30, 45, 60, 90, 180]} onChange={setDias} />
					<label className="text-sm text-slate-600">
						Com pelo menos{" "}
						<select value={minimo} onChange={(e) => setMinimo(Number(e.target.value))} className={sel}>
							{[2, 3, 5, 10].map((n) => (
								<option key={n} value={n}>
									{n} compras
								</option>
							))}
						</select>
					</label>
				</>
			}
			resumo={t ? [["Clientes sumidos", String(t.clientes)], ["Já gastaram na loja", brl(t.total)]] : []}
			avisos={["Entram só as vendas com o cliente identificado (fiado ou cliente escolhido no caixa). O botão WhatsApp abre uma mensagem de convite pronta, que você pode mudar antes de enviar."]}
			secoes={
				dados
					? [
							{
								colunas: [
									{ titulo: "Cliente", tela: (r: ItemSumido) => r.nome, csv: (r: ItemSumido) => r.nome },
									{
										titulo: "Telefone",
										tela: (r: ItemSumido) =>
											r.telefone ? (
												<a href={linkWhatsApp(r.telefone, convite(r))} target="_blank" rel="noreferrer" className="whitespace-nowrap font-medium text-emerald-700 hover:underline" title="Chamar no WhatsApp">
													{telFmt(r.telefone)} · WhatsApp
												</a>
											) : (
												""
											),
										texto: (r: ItemSumido) => (r.telefone ? telFmt(r.telefone) : ""),
										csv: (r: ItemSumido) => r.telefone ?? "",
									},
									{ titulo: "Última compra", tela: (r: ItemSumido) => dataFmt(r.ultima), texto: (r: ItemSumido) => dataFmt(r.ultima), csv: (r: ItemSumido) => dataFmt(r.ultima), direita: true },
									{ titulo: "Dias sumido", tela: (r: ItemSumido) => <b className={(r.dias ?? 0) > 90 ? "text-red-700" : "text-amber-700"}>{r.dias}</b>, texto: (r: ItemSumido) => String(r.dias ?? ""), csv: (r: ItemSumido) => r.dias, direita: true },
									{ titulo: "Compras", tela: (r: ItemSumido) => r.compras, csv: (r: ItemSumido) => r.compras, direita: true },
									{ titulo: "Por mês", tela: (r: ItemSumido) => r.porMes.toLocaleString("pt-BR"), csv: (r: ItemSumido) => String(r.porMes).replace(".", ","), direita: true },
									{ titulo: "Total gasto", tela: (r: ItemSumido) => brl(r.total), texto: (r: ItemSumido) => brl(r.total), csv: (r: ItemSumido) => reaisCsv(r.total), direita: true },
									{ titulo: "Ticket médio", tela: (r: ItemSumido) => brl(r.ticket), texto: (r: ItemSumido) => brl(r.ticket), csv: (r: ItemSumido) => reaisCsv(r.ticket), direita: true },
									{ titulo: "Deve no fiado", tela: (r: ItemSumido) => (r.saldo_cent > 0 ? <span className="text-amber-700">{brl(r.saldo_cent)}</span> : ""), texto: (r: ItemSumido) => (r.saldo_cent > 0 ? brl(r.saldo_cent) : ""), csv: (r: ItemSumido) => reaisCsv(r.saldo_cent || null), direita: true },
								],
								linhas: dados.itens,
								rodape: [`${dados.itens.length} cliente(s)`, "", "", "", "", "", brl(t!.total), "", ""],
							} satisfies Secao<ItemSumido>,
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
	const [rel, setRel] = useState<Id>(() => (kardexPendente() ? "kardex" : "estoque"));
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
			<div className="flex flex-wrap gap-x-5 gap-y-2">
				{[...new Set(RELATORIOS.map((r) => r.grupo))].map((g) => (
					<div key={g}>
						<div className="mb-1 text-xs font-semibold uppercase tracking-wider text-slate-400">{g}</div>
						<div className="flex flex-wrap gap-2">
							{RELATORIOS.filter((r) => r.grupo === g).map((r) => (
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
					</div>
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
			{rel === "kardex" && <RelKardex me={me} />}
			{rel === "lucro" && <RelLucro me={me} />}
			{rel === "parados" && <RelParados me={me} />}
			{rel === "abc" && <RelAbc me={me} />}
			{rel === "idade" && <RelIdade me={me} />}
			{rel === "melhores" && <RelMelhores me={me} />}
			{rel === "sumidos" && <RelSumidos me={me} />}
		</div>
	);
}
