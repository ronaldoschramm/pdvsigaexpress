import { Fragment, useEffect, useMemo, useState } from "react";
import { api, brl, type Me } from "../lib/api";
import { criarZip } from "../lib/zip";
import { MatrizGrade } from "../components/Grade";
import RelatoriosGerenciais from "./RelatoriosGerenciais";
import { kardexPendente } from "../lib/kardex";

interface Dados {
	de: string; ate: string;
	resumo: {
		vendas: number; total: number; descontos: number; nfce: number; total_nfce: number; gerenciais: number; total_gerencial: number;
		canceladas: number; total_canceladas: number; pendentes: number;
	};
	porDia: { dia: string; vendas: number; total: number }[];
	porHora: { hora: number; vendas: number; total: number }[];
	porForma: { forma: string; vendas: number; total: number }[];
	porOperador: { nome: string; vendas: number; total: number; descontos: number; canceladas: number }[];
	produtos: { descricao: string; unidade: string; qtd_milesimos: number; total: number; vendas: number; grade_id?: string | null }[];
	gradeVendas?: { grade_id: string; tam: string | null; cor: string | null; ordem: number | null; qtd_milesimos: number; total: number }[];
	devolucoes?: { destino: string; qtd: number; total: number }[];
}
const DESTINO: Record<string, string> = { VALE: "Vale-troca", DINHEIRO: "Dinheiro devolvido", ESTORNO: "Estorno cartão/Pix", FIADO: "Abatido do fiado" };

const FORMA: Record<string, string> = { DINHEIRO: "Dinheiro", PIX: "Pix", DEBITO: "Débito", CREDITO: "Crédito", FIADO: "Fiado", VALE: "Vale-troca" };
const iso = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
const somaDias = (d: Date, n: number) => new Date(d.getFullYear(), d.getMonth(), d.getDate() + n);
const fmtDia = (s: string, opt: Intl.DateTimeFormatOptions = { day: "2-digit", month: "2-digit" }) => new Date(`${s}T12:00:00`).toLocaleDateString("pt-BR", opt);
const qtdFmt = (m: number, un: string) => (["UN", "CX", "PC"].includes(un) ? String(Math.round(m / 1000)) : (m / 1000).toLocaleString("pt-BR", { maximumFractionDigits: 3 })) + " " + un;

function atalhos() {
	const h = new Date();
	return [
		["Hoje", iso(h), iso(h)],
		["Ontem", iso(somaDias(h, -1)), iso(somaDias(h, -1))],
		["7 dias", iso(somaDias(h, -6)), iso(h)],
		["Este mês", iso(new Date(h.getFullYear(), h.getMonth(), 1)), iso(h)],
		["Mês passado", iso(new Date(h.getFullYear(), h.getMonth() - 1, 1)), iso(new Date(h.getFullYear(), h.getMonth(), 0))],
	] as const;
}

export default function Relatorios({ me }: { me: Me }) {
	const [periodo, setPeriodo] = useState(() => ({ de: atalhos()[0][1], ate: atalhos()[0][2] }));
	const [dados, setDados] = useState<Dados | null>(null);
	const [erro, setErro] = useState("");
	/** Modelo com grade aberto na tabela de vendas por tamanho/cor. */
	const [gradeAberta, setGradeAberta] = useState<string | null>(null);
	const [aba, setAba] = useState<"vendas" | "gerenciais">(() => (kardexPendente() ? "gerenciais" : "vendas"));
	const abas = (
		<div className="flex w-fit rounded-xl bg-white p-1 shadow-sm ring-1 ring-slate-200" role="tablist">
			{(
				[
					["vendas", "Vendas"],
					["gerenciais", "Gerenciais"],
				] as const
			).map(([id, rot]) => (
				<button
					key={id}
					role="tab"
					aria-selected={aba === id}
					onClick={() => setAba(id)}
					className={`rounded-lg px-4 py-1.5 text-sm font-medium ${aba === id ? "bg-slate-900 text-white" : "text-slate-600 hover:bg-slate-100"}`}
				>
					{rot}
					{id === "gerenciais" && !me.tenant.relatoriosGerenciais && <span className="ml-1" aria-label="não incluído no plano">🔒</span>}
				</button>
			))}
		</div>
	);

	useEffect(() => {
		setErro("");
		api<Dados>(`/relatorios?de=${periodo.de}&ate=${periodo.ate}`)
			.then(setDados)
			.catch((e) => setErro((e as Error).message));
	}, [periodo]);

	const r = dados?.resumo;
	const umDia = periodo.de === periodo.ate;
	const ticket = r && r.vendas ? Math.round(r.total / r.vendas) : 0;

	if (aba === "gerenciais")
		return (
			<div className="h-full overflow-auto p-2 sm:p-4">
				<div className="mx-auto max-w-6xl space-y-4">
					<div>
						<h1 className="text-2xl font-semibold">Relatórios</h1>
						<p className="text-sm text-slate-500">Estoque, fiado, reposição e lucro da loja.</p>
						<div className="mt-2">{abas}</div>
					</div>
					<RelatoriosGerenciais me={me} />
				</div>
			</div>
		);

	return (
		<div className="h-full overflow-auto p-2 sm:p-4">
			<div className="mx-auto max-w-6xl space-y-4">
				<div className="flex flex-wrap items-end gap-3">
					<div className="mr-auto">
						<h1 className="text-2xl font-semibold">Relatórios</h1>
						<p className="text-sm text-slate-500">Vendas pelo horário de Brasília. Canceladas ficam fora dos totais.</p>
						<div className="mt-2">{abas}</div>
					</div>
					<div className="flex rounded-xl bg-white p-1 shadow-sm ring-1 ring-slate-200">
						{atalhos().map(([rot, de, ate]) => (
							<button
								key={rot}
								onClick={() => setPeriodo({ de, ate })}
								className={`rounded-lg px-3 py-1.5 text-sm font-medium ${periodo.de === de && periodo.ate === ate ? "bg-slate-900 text-white" : "text-slate-600 hover:bg-slate-100"}`}
							>
								{rot}
							</button>
						))}
					</div>
					<div className="flex items-center gap-1 rounded-xl bg-white px-2 py-1 text-sm shadow-sm ring-1 ring-slate-200">
						<input type="date" value={periodo.de} max={periodo.ate} onChange={(e) => e.target.value && setPeriodo((p) => ({ ...p, de: e.target.value }))} className="rounded px-1 py-0.5" />
						<span className="text-slate-400">até</span>
						<input type="date" value={periodo.ate} min={periodo.de} onChange={(e) => e.target.value && setPeriodo((p) => ({ ...p, ate: e.target.value }))} className="rounded px-1 py-0.5" />
					</div>
					<a
						href={`/api/relatorios/vendas.csv?de=${periodo.de}&ate=${periodo.ate}`}
						className="rounded-xl bg-white px-3 py-2 text-sm font-medium shadow-sm ring-1 ring-slate-200 hover:ring-slate-300"
						title="Planilha com todas as vendas do período (abre no Excel)"
					>
						Baixar planilha
					</a>
				</div>

				{erro && <p className="rounded-xl bg-red-50 px-4 py-2.5 text-sm text-red-900">{erro}</p>}

				{!r ? (
					<p className="py-16 text-center text-slate-400">Carregando…</p>
				) : (
					<>
						<div className="grid grid-cols-2 gap-3 md:grid-cols-4">
							<Cartao rotulo="Faturamento" valor={brl(r.total)} destaque />
							<Cartao rotulo="Vendas" valor={String(r.vendas)} sub={`ticket médio ${brl(ticket)}`} />
							<Cartao rotulo="NFC-e / gerencial" valor={`${brl(r.total_nfce)}`} sub={`${r.nfce} NFC-e · ${r.gerenciais} gerenciais (${brl(r.total_gerencial)})`} />
							<Cartao
								rotulo="Descontos e cancelamentos"
								valor={brl(r.descontos)}
								sub={`${r.canceladas} cancelada(s) · ${brl(r.total_canceladas)}`}
							/>
						</div>
						{r.pendentes > 0 && (
							<p className="rounded-xl bg-amber-50 px-4 py-2.5 text-sm text-amber-900">
								{r.pendentes} venda(s) com NFC-e pendente ou rejeitada no período. Resolva pelo F10 no caixa.
							</p>
						)}

						<Painel titulo={umDia ? "Faturamento por hora" : "Faturamento por dia"}>
							{umDia ? (
								<Barras itens={horasDoDia(dados!.porHora).map((h) => ({ rotulo: `${h.hora}h`, dica: `${h.hora}:00–${h.hora}:59`, valor: h.total, vendas: h.vendas }))} />
							) : (
								<Barras
									itens={diasDoPeriodo(periodo.de, periodo.ate).map((d) => {
										const x = dados!.porDia.find((p) => p.dia === d);
										return { rotulo: fmtDia(d), dica: fmtDia(d, { weekday: "short", day: "2-digit", month: "2-digit" }), valor: x?.total ?? 0, vendas: x?.vendas ?? 0 };
									})}
								/>
							)}
						</Painel>

						<div className="grid gap-4 md:grid-cols-2">
							<Painel titulo="Por forma de pagamento">
								<ListaBarras itens={dados!.porForma.map((f) => ({ nome: FORMA[f.forma] ?? f.forma, valor: f.total, sub: `${f.vendas} venda(s)` }))} total={r.total} />
								{!!dados!.devolucoes?.length && (
									<div className="mt-4 border-t border-slate-100 pt-3 text-sm">
										<p className="mb-1 text-xs font-medium uppercase tracking-wider text-slate-400">Trocas e devoluções</p>
										{dados!.devolucoes.map((d) => (
											<div key={d.destino} className="flex justify-between py-0.5">
												<span>{DESTINO[d.destino] ?? d.destino} <span className="text-xs text-slate-400">· {d.qtd}</span></span>
												<span className="tabular-nums text-red-700">−{brl(d.total)}</span>
											</div>
										))}
									</div>
								)}
							</Painel>
							<Painel titulo="Por operador">
								<div className="overflow-x-auto"><table className="w-full min-w-[24rem] text-sm">
									<thead className="text-left text-xs uppercase tracking-wider text-slate-400">
										<tr><th className="py-1 font-medium">Operador</th><th className="text-right font-medium">Vendas</th><th className="text-right font-medium">Total</th><th className="text-right font-medium">Descontos</th><th className="text-right font-medium">Canc.</th></tr>
									</thead>
									<tbody>
										{dados!.porOperador.map((o) => (
											<tr key={o.nome} className="border-t border-slate-100">
												<td className="py-2 font-medium">{o.nome}</td>
												<td className="text-right tabular-nums">{o.vendas}</td>
												<td className="text-right tabular-nums">{brl(o.total)}</td>
												<td className="text-right tabular-nums">{brl(o.descontos)}</td>
												<td className={`text-right tabular-nums ${o.canceladas ? "text-red-700" : "text-slate-400"}`}>{o.canceladas}</td>
											</tr>
										))}
										{!dados!.porOperador.length && <tr><td colSpan={5} className="py-6 text-center text-slate-400">Sem vendas no período</td></tr>}
									</tbody>
								</table></div>
							</Painel>
						</div>

						<Painel titulo="Produtos mais vendidos" extra="valor dos itens, antes do desconto no total da venda">
							<div className="overflow-x-auto"><table className="w-full min-w-[24rem] text-sm">
								<thead className="text-left text-xs uppercase tracking-wider text-slate-400">
									<tr><th className="w-8 py-1 font-medium">#</th><th className="font-medium">Produto</th><th className="text-right font-medium">Quantidade</th><th className="text-right font-medium">Vendas</th><th className="text-right font-medium">Total</th></tr>
								</thead>
								<tbody>
									{dados!.produtos.map((p, i) => {
										const g = p.grade_id ? (dados!.gradeVendas ?? []).filter((x) => x.grade_id === p.grade_id) : [];
										const aberta = !!p.grade_id && gradeAberta === p.grade_id;
										const qtd = (l: typeof g) => Math.round(l.reduce((a, x) => a + x.qtd_milesimos, 0) / 1000);
										return (
											<Fragment key={p.descricao + i}>
												<tr className="border-t border-slate-100">
													<td className="py-2 text-slate-400 tabular-nums">{i + 1}</td>
													<td className="font-medium">
														{p.descricao}
														{g.length > 0 && (
															<button onClick={() => setGradeAberta(aberta ? null : p.grade_id!)} className="ml-2 rounded-full bg-violet-100 px-2 py-0.5 text-xs font-normal text-violet-800 hover:bg-violet-200">
																{aberta ? "fechar" : "por tamanho/cor"}
															</button>
														)}
													</td>
													<td className="text-right tabular-nums">{qtdFmt(p.qtd_milesimos, p.unidade)}</td>
													<td className="text-right tabular-nums">{p.vendas}</td>
													<td className="text-right font-medium tabular-nums">{brl(p.total)}</td>
												</tr>
												{aberta && (
													<tr>
														<td colSpan={5} className="bg-slate-50 px-2 py-3">
															<MatrizGrade
																celulas={g.map((x) => ({ tam: x.tam, cor: x.cor, ordem: x.ordem, conteudo: String(Math.round(x.qtd_milesimos / 1000)), titulo: brl(x.total) }))}
																rodape={{
																	tam: (t) => qtd(g.filter((x) => (x.tam ?? "").toLowerCase() === t.toLowerCase())),
																	cor: (c) => qtd(g.filter((x) => (x.cor ?? "").toLowerCase() === c.toLowerCase())),
																}}
															/>
															<p className="mt-1 text-xs text-slate-500">Unidades vendidas de cada tamanho/cor no período (passe o mouse para ver o valor).</p>
														</td>
													</tr>
												)}
											</Fragment>
										);
									})}
									{!dados!.produtos.length && <tr><td colSpan={5} className="py-6 text-center text-slate-400">Sem vendas no período</td></tr>}
								</tbody>
							</table></div>
						</Painel>
					</>
				)}

				<Contador me={me} />
			</div>
		</div>
	);
}

/** Horário comercial (7h–20h) ampliado se houve venda fora dele; horas sem venda aparecem vazias. */
function horasDoDia(porHora: Dados["porHora"]) {
	const ini = Math.min(7, ...porHora.map((h) => h.hora));
	const fim = Math.max(20, ...porHora.map((h) => h.hora));
	return Array.from({ length: fim - ini + 1 }, (_, i) => porHora.find((h) => h.hora === ini + i) ?? { hora: ini + i, vendas: 0, total: 0 });
}

function diasDoPeriodo(de: string, ate: string) {
	const out: string[] = [];
	for (let d = new Date(`${de}T12:00:00`); iso(d) <= ate && out.length < 400; d = somaDias(d, 1)) out.push(iso(d));
	return out;
}

function Cartao({ rotulo, valor, sub, destaque }: { rotulo: string; valor: string; sub?: string; destaque?: boolean }) {
	return (
		<div className={`rounded-2xl p-4 shadow-sm ring-1 ${destaque ? "bg-slate-900 text-white ring-slate-900" : "bg-white ring-slate-200"}`}>
			<div className={`text-xs font-medium uppercase tracking-wider ${destaque ? "text-emerald-300" : "text-slate-400"}`}>{rotulo}</div>
			<div className="mt-1 text-2xl font-bold tabular-nums">{valor}</div>
			{sub && <div className={`mt-0.5 text-xs ${destaque ? "text-slate-400" : "text-slate-500"}`}>{sub}</div>}
		</div>
	);
}

function Painel({ titulo, extra, children }: { titulo: string; extra?: string; children: React.ReactNode }) {
	return (
		<section className="min-w-0 rounded-2xl bg-white p-4 shadow-sm ring-1 ring-slate-200 sm:p-5">
			<h2 className="mb-3 font-semibold">
				{titulo} {extra && <span className="text-xs font-normal text-slate-400">· {extra}</span>}
			</h2>
			{children}
		</section>
	);
}

/** Barras verticais de uma série (uma cor, sem legenda); dica ao passar o mouse; rótulo só no maior valor. */
function Barras({ itens }: { itens: { rotulo: string; dica: string; valor: number; vendas: number }[] }) {
	const [foco, setFoco] = useState<number | null>(null);
	const max = Math.max(1, ...itens.map((i) => i.valor));
	const iMax = itens.findIndex((i) => i.valor === max);
	const passo = Math.max(1, Math.ceil(itens.length / 16)); // rótulos do eixo sem encavalar
	if (!itens.length || itens.every((i) => i.valor === 0)) return <p className="py-10 text-center text-slate-400">Sem vendas no período</p>;
	return (
		<div className="relative pt-6">
			<div className="flex h-48 items-end gap-[2px] border-b border-slate-200" onMouseLeave={() => setFoco(null)}>
				{itens.map((it, i) => (
					<div key={i} className="relative flex h-full flex-1 items-end justify-center" onMouseEnter={() => setFoco(i)}>
						{i === iMax && foco === null && (
							<span className="absolute inset-x-0 -translate-y-5 text-center text-[11px] font-medium text-slate-600 tabular-nums" style={{ bottom: `${(it.valor / max) * 100}%` }}>
								{brl(it.valor)}
							</span>
						)}
						<div
							className={`w-full max-w-10 rounded-t-[4px] transition-colors ${foco === i ? "bg-emerald-700" : "bg-emerald-500"}`}
							style={{ height: it.valor ? `max(${(it.valor / max) * 100}%, 2px)` : 0 }}
						/>
						{foco === i && (
							<div className="pointer-events-none absolute bottom-full left-1/2 z-10 mb-1 -translate-x-1/2 whitespace-nowrap rounded-lg bg-slate-900 px-2.5 py-1.5 text-xs text-white shadow-lg">
								<div className="font-medium">{it.dica}</div>
								<div className="tabular-nums">{brl(it.valor)} · {it.vendas} venda(s)</div>
							</div>
						)}
					</div>
				))}
			</div>
			<div className="mt-1 flex gap-[2px] text-[10px] text-slate-400">
				{itens.map((it, i) => (
					<span key={i} className="flex-1 truncate text-center">{i % passo === 0 ? it.rotulo : ""}</span>
				))}
			</div>
		</div>
	);
}

/** Lista com barra horizontal proporcional (magnitude, uma cor) e o valor em texto. */
function ListaBarras({ itens, total }: { itens: { nome: string; valor: number; sub: string }[]; total: number }) {
	if (!itens.length) return <p className="py-6 text-center text-slate-400">Sem vendas no período</p>;
	const max = Math.max(1, ...itens.map((i) => i.valor));
	return (
		<ul className="space-y-3">
			{itens.map((i) => (
				<li key={i.nome}>
					<div className="flex items-baseline justify-between text-sm">
						<span className="font-medium">{i.nome} <span className="text-xs font-normal text-slate-400">{i.sub}</span></span>
						<span className="tabular-nums">
							{brl(i.valor)} <span className="text-xs text-slate-400">{total ? Math.round((i.valor / total) * 100) : 0}%</span>
						</span>
					</div>
					<div className="mt-1 h-2 rounded-full bg-slate-100">
						<div className="h-2 rounded-full bg-emerald-500" style={{ width: `${(i.valor / max) * 100}%` }} />
					</div>
				</li>
			))}
		</ul>
	);
}

/* ---------------- Pacote do contador ---------------- */

interface Nota {
	id: string; numero: number; serie: number; chave: string; status: string; autorizado_em: string; cancelado_em: string;
	total_cent: number; customer_doc: string | null; tem_xml: number;
}

function Contador({ me }: { me: Me }) {
	const mesPassado = useMemo(() => {
		const h = new Date();
		return iso(new Date(h.getFullYear(), h.getMonth() - 1, 1)).slice(0, 7);
	}, []);
	const [mes, setMes] = useState(mesPassado);
	const [notas, setNotas] = useState<Nota[] | null>(null);
	const [progresso, setProgresso] = useState("");
	const [aviso, setAviso] = useState<{ ok: boolean; texto: string } | null>(null);

	const carregar = () => api<{ notas: Nota[] }>(`/relatorios/contador?mes=${mes}`).then((r) => setNotas(r.notas));
	useEffect(() => {
		setNotas(null);
		setAviso(null);
		carregar().catch((e) => setAviso({ ok: false, texto: (e as Error).message }));
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, [mes]);

	const aut = notas?.filter((n) => n.status === "AUTORIZADA") ?? [];
	const canc = notas?.filter((n) => n.status !== "AUTORIZADA") ?? [];

	async function gerar() {
		setAviso(null);
		try {
			// 1) Garante uma cópia de cada XML (busca na DevNota em lotes)
			let falhas: string[] = [];
			for (let i = 0; i < 100; i++) {
				setProgresso("Buscando XMLs no emissor…");
				const r = await api<{ baixados: number; faltam: number; falhas: string[] }>(`/relatorios/contador/preparar?mes=${mes}`, { method: "POST" });
				falhas = r.falhas;
				if (!r.faltam || !r.baixados) break;
			}
			// 2) Baixa os XMLs guardados
			const arquivos: { chave: string; cancelada: boolean; xml: string }[] = [];
			for (let pagina: number | null = 0; pagina !== null; ) {
				setProgresso(`Juntando XMLs… ${arquivos.length}`);
				const r: { arquivos: typeof arquivos; proxima: number | null } = await api(`/relatorios/contador/xmls?mes=${mes}&pagina=${pagina}`);
				arquivos.push(...r.arquivos);
				pagina = r.proxima;
			}
			const lista = (await api<{ notas: Nota[] }>(`/relatorios/contador?mes=${mes}`)).notas;
			setNotas(lista);
			// 3) Monta o ZIP
			const reais = (c: number) => (c / 100).toFixed(2).replace(".", ",");
			const resumo =
				"﻿" +
				[
					"Série;Número;Chave de acesso;Situação;Autorizada em;Cancelada em;Valor (R$);CPF/CNPJ do consumidor",
					...lista.map((n) => [n.serie, n.numero, `'${n.chave}`, n.status === "AUTORIZADA" ? "Autorizada" : "Cancelada", n.autorizado_em, n.cancelado_em, reais(n.total_cent), n.customer_doc ?? ""].join(";")),
				].join("\r\n");
			const autorizadas = lista.filter((n) => n.status === "AUTORIZADA");
			const leia = [
				`${me.tenant.razao_social} — CNPJ ${me.tenant.cnpj}`,
				`NFC-e (modelo 65) de ${mes.split("-").reverse().join("/")}`,
				"",
				`Autorizadas: ${autorizadas.length} nota(s), ${reais(autorizadas.reduce((a, n) => a + n.total_cent, 0))} reais`,
				`Canceladas: ${lista.length - autorizadas.length} nota(s)`,
				`XMLs no pacote: ${arquivos.length} de ${lista.length}`,
				...(falhas.length ? ["", "XMLs não obtidos do emissor (avise o suporte):", ...falhas] : []),
				"",
				me.tenant.ambiente !== "PRODUCAO" ? "ATENÇÃO: loja fora do ambiente de produção — notas SEM valor fiscal." : "",
				`Gerado pelo PDV SigaExpress em ${new Date().toLocaleString("pt-BR")}`,
			].join("\r\n");
			const zip = criarZip([
				{ nome: "LEIA-ME.txt", conteudo: leia },
				{ nome: "resumo-nfce.csv", conteudo: resumo },
				...arquivos.map((a) => ({ nome: `${a.cancelada ? "canceladas" : "autorizadas"}/${a.chave}.xml`, conteudo: a.xml })),
			]);
			const url = URL.createObjectURL(zip);
			const el = document.createElement("a");
			el.href = url;
			el.download = `nfce-${me.tenant.cnpj}-${mes}.zip`;
			el.click();
			setTimeout(() => URL.revokeObjectURL(url), 10_000);
			setAviso(
				falhas.length || arquivos.length < lista.length
					? { ok: false, texto: `Pacote gerado com ${arquivos.length} de ${lista.length} XMLs. Os que faltam estão listados no LEIA-ME.txt.` }
					: { ok: true, texto: `Pacote gerado: ${arquivos.length} XML(s) + resumo. É só enviar o arquivo .zip para o contador.` },
			);
		} catch (e) {
			setAviso({ ok: false, texto: (e as Error).message });
		} finally {
			setProgresso("");
		}
	}

	return (
		<Painel titulo="Pacote para o contador">
			<div className="flex flex-wrap items-center gap-3">
				<label className="text-sm text-slate-600">
					Mês{" "}
					<input type="month" value={mes} onChange={(e) => e.target.value && setMes(e.target.value)} className="ml-1 rounded-lg px-2 py-1 ring-1 ring-slate-200" />
				</label>
				<div className="text-sm text-slate-600">
					{notas === null ? "Carregando…" : (
						<>
							<b>{aut.length}</b> NFC-e autorizada(s) · {brl(aut.reduce((a, n) => a + n.total_cent, 0))}
							{canc.length > 0 && <> · <b>{canc.length}</b> cancelada(s)</>}
						</>
					)}
				</div>
				<button
					onClick={gerar}
					disabled={!!progresso || !notas?.length}
					className="ml-auto rounded-xl bg-emerald-600 px-4 py-2.5 font-semibold text-white shadow-sm hover:bg-emerald-500 disabled:opacity-50"
				>
					{progresso || "Baixar XMLs do mês (.zip)"}
				</button>
			</div>
			<p className="mt-2 text-xs text-slate-500">
				O arquivo traz os XMLs das NFC-e autorizadas e canceladas, uma planilha-resumo e um LEIA-ME com os totais. Vendas gerenciais não entram (não são documento fiscal); use a planilha de vendas acima se o contador pedir.
			</p>
			{aviso && <p className={`mt-3 rounded-xl px-4 py-2.5 text-sm ${aviso.ok ? "bg-emerald-50 text-emerald-900" : "bg-amber-50 text-amber-900"}`}>{aviso.texto}</p>}
		</Painel>
	);
}
