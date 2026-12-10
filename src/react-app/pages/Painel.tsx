import { useCallback, useEffect, useState } from "react";
import { api, brl, type Me } from "../lib/api";

interface Soma { vendas: number; total: number; canceladas: number }
interface Dados {
	agora: string; hoje: Soma; ontem: Soma; mes: Soma;
	porHora: { hora: number; total: number }[];
	porForma: { forma: string; total: number }[];
	produtos: { descricao: string; unidade: string; qtd_milesimos: number; total: number }[];
	caixas: { operador: string | null; aberto_em: string; vendas: number; total: number }[];
	ultimas: { criado_em: string; total_cent: number; status: string; operador: string | null; cliente: string | null; formas: string | null }[];
	alertas: { estoqueBaixo: number; validade?: { vencidos: number; vencendo: number }; rejeitadas: number; pendentes: number; fiado: { clientes: number; total: number } | null };
}

type Destino = "estoque" | "clientes" | "relatorios" | "pdv" | "os" | "compras";
const FORMA: Record<string, string> = { DINHEIRO: "Dinheiro", PIX: "Pix", DEBITO: "Débito", CREDITO: "Crédito", FIADO: "Fiado", VALE: "Vale-troca" };
const COR: Record<string, string> = { DINHEIRO: "bg-emerald-500", PIX: "bg-teal-500", DEBITO: "bg-sky-500", CREDITO: "bg-indigo-500", FIADO: "bg-amber-500", VALE: "bg-rose-400" };
const hora = (iso: string) => new Date(iso).toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit" });
const qtd = (m: number, un: string) => (["UN", "CX", "PC"].includes(un) ? String(Math.round(m / 1000)) : (m / 1000).toLocaleString("pt-BR", { maximumFractionDigits: 3 })) + " " + un;
const STATUS: Record<string, [string, string]> = {
	AUTORIZADA: ["NFC-e", "text-emerald-700"],
	GERENCIAL_CONCLUIDA: ["Gerencial", "text-slate-500"],
	CANCELADA: ["Cancelada", "text-red-600 line-through"],
	CANCELANDO: ["Cancelando", "text-red-600"],
	REJEITADA: ["Rejeitada", "text-red-600"],
	FISCAL_PENDENTE: ["Enviando", "text-amber-600"],
	FISCAL_PROCESSANDO: ["Processando", "text-amber-600"],
};

/** Variação percentual com seta; sem base de comparação não mostra nada. */
function Variacao({ atual, antes }: { atual: number; antes: number }) {
	if (!antes) return null;
	const p = ((atual - antes) / antes) * 100;
	const sobe = p >= 0;
	return (
		<span className={`text-xs font-semibold ${sobe ? "text-emerald-600" : "text-red-600"}`}>
			{sobe ? "▲" : "▼"} {Math.abs(p).toFixed(0)}% vs. ontem
		</span>
	);
}

/** Painel do dono: o dia da loja na palma da mão (feito para o celular, atualiza sozinho). */
export default function Painel({ me, onIr }: { me: Me; onIr: (t: Destino) => void }) {
	const [d, setD] = useState<Dados | null>(null);
	const [erro, setErro] = useState("");
	const [carregando, setCarregando] = useState(false);
	const [os, setOs] = useState<{ abertas: number; prontas: number; atrasadas: number; orcamentos: number } | null>(null);
	const temOs = !!me.modulos?.includes("OS");
	const [compras, setCompras] = useState<{ abertos: number; atrasados: number; rascunhos: number; precos: number } | null>(null);
	const temCompras = !!me.modulos?.includes("COMPRAS");

	const carregar = useCallback(() => {
		setCarregando(true);
		api<Dados>("/relatorios/painel")
			.then((r) => (setD(r), setErro("")))
			.catch((e) => setErro((e as Error).message))
			.finally(() => setCarregando(false));
		if (temOs) api<NonNullable<typeof os>>("/os/resumo").then(setOs).catch(() => {});
		if (temCompras) api<NonNullable<typeof compras>>("/compras/resumo").then(setCompras).catch(() => {});
	}, [temOs, temCompras]);
	useEffect(() => {
		const primeiro = setTimeout(carregar, 0);
		const t = setInterval(() => document.visibilityState === "visible" && carregar(), 60_000);
		document.addEventListener("visibilitychange", carregar);
		return () => (clearTimeout(primeiro), clearInterval(t), document.removeEventListener("visibilitychange", carregar));
	}, [carregar]);

	if (!d) return <p className="p-6 text-slate-500">{erro || "Carregando…"}</p>;

	const ticket = d.hoje.vendas ? Math.round(d.hoje.total / d.hoje.vendas) : 0;
	const maxHora = Math.max(...d.porHora.map((h) => h.total), 1);
	const horas = d.porHora.length ? Array.from({ length: Math.max(...d.porHora.map((h) => h.hora)) - Math.min(...d.porHora.map((h) => h.hora)) + 1 }, (_, i) => Math.min(...d.porHora.map((h) => h.hora)) + i) : [];
	const totalFormas = d.porForma.reduce((a, f) => a + f.total, 0) || 1;
	const a = d.alertas;
	const alertas: { texto: string; ir: Destino | "validade"; cor: string }[] = [
		...(a.rejeitadas ? [{ texto: `${a.rejeitadas} NFC-e rejeitada(s) nos últimos 7 dias`, ir: "pdv" as const, cor: "bg-red-50 text-red-800" }] : []),
		...(a.pendentes ? [{ texto: `${a.pendentes} venda(s) aguardando a SEFAZ`, ir: "pdv" as const, cor: "bg-amber-50 text-amber-900" }] : []),
		...(a.validade?.vencidos ? [{ texto: `${a.validade.vencidos} produto(s) vencido(s) ainda em estoque`, ir: "validade" as const, cor: "bg-red-50 text-red-800" }] : []),
		...(a.validade?.vencendo ? [{ texto: `${a.validade.vencendo} produto(s) vencendo nos próximos 7 dias`, ir: "validade" as const, cor: "bg-amber-50 text-amber-900" }] : []),
		...(a.estoqueBaixo ? [{ texto: `${a.estoqueBaixo} produto(s) com estoque baixo`, ir: "estoque" as const, cor: "bg-amber-50 text-amber-900" }] : []),
		...(os?.atrasadas ? [{ texto: `${os.atrasadas} OS atrasada(s) (prazo vencido)`, ir: "os" as const, cor: "bg-red-50 text-red-800" }] : []),
		...(os?.prontas ? [{ texto: `${os.prontas} OS pronta(s) aguardando retirada`, ir: "os" as const, cor: "bg-emerald-50 text-emerald-900" }] : []),
		...(os?.orcamentos ? [{ texto: `${os.orcamentos} orçamento(s) de OS esperando o cliente`, ir: "os" as const, cor: "bg-violet-50 text-violet-900" }] : []),
		...(compras?.atrasados ? [{ texto: `${compras.atrasados} pedido(s) de compra atrasado(s)`, ir: "compras" as const, cor: "bg-red-50 text-red-800" }] : []),
		...(compras?.precos ? [{ texto: `${compras.precos} produto(s) com preço novo sugerido (o custo subiu)`, ir: "compras" as const, cor: "bg-sky-50 text-sky-900" }] : []),
		...(compras?.rascunhos ? [{ texto: `${compras.rascunhos} pedido(s) de compra em rascunho para enviar`, ir: "compras" as const, cor: "bg-slate-50 text-slate-800" }] : []),
		...(a.fiado && a.fiado.total ? [{ texto: `Fiado a receber: ${brl(a.fiado.total)} de ${a.fiado.clientes} cliente(s)`, ir: "clientes" as const, cor: "bg-sky-50 text-sky-900" }] : []),
	];

	return (
		<div className="h-full overflow-auto bg-slate-100">
			<div className="mx-auto max-w-3xl space-y-3 p-3 sm:p-4">
				<div className="flex items-center justify-between">
					<div>
						<h1 className="text-xl font-bold">{me.tenant.nome_fantasia || me.tenant.razao_social}</h1>
						<p className="text-xs text-slate-500">
							Hoje, {new Date(d.agora).toLocaleDateString("pt-BR", { weekday: "long", day: "2-digit", month: "long" })} · atualizado às {hora(d.agora)}
						</p>
					</div>
					<button onClick={carregar} disabled={carregando} className="rounded-xl bg-white px-3 py-2 text-sm font-medium shadow-sm ring-1 ring-slate-200 disabled:opacity-50">
						{carregando ? "…" : "Atualizar"}
					</button>
				</div>

				<section className="rounded-2xl bg-slate-900 p-5 text-white shadow">
					<div className="text-xs font-medium uppercase tracking-[0.2em] text-emerald-300/80">Vendido hoje</div>
					<div className="mt-1 text-4xl font-bold tabular-nums">{brl(d.hoje.total)}</div>
					<div className="mt-1 flex flex-wrap items-center gap-x-3 text-sm text-slate-300">
						<span>{d.hoje.vendas} venda(s)</span>
						<span>ticket médio {brl(ticket)}</span>
						<Variacao atual={d.hoje.total} antes={d.ontem.total} />
					</div>
					<div className="mt-4 grid grid-cols-2 gap-3 border-t border-white/10 pt-3 text-sm">
						<div>
							<div className="text-xs text-slate-400">Ontem até esta hora</div>
							<div className="font-semibold tabular-nums">{brl(d.ontem.total)}</div>
						</div>
						<div>
							<div className="text-xs text-slate-400">No mês</div>
							<div className="font-semibold tabular-nums">{brl(d.mes.total)}</div>
						</div>
					</div>
				</section>

				{alertas.length > 0 && (
					<section className="space-y-1.5">
						{alertas.map((x) => (
							<button key={x.texto} onClick={() => {
								if (x.ir === "validade") sessionStorage.setItem("estoque:aba", "validade");
								onIr(x.ir === "validade" ? "estoque" : x.ir);
							}} className={`flex w-full items-center justify-between rounded-xl px-4 py-3 text-left text-sm font-medium ${x.cor}`}>
								{x.texto}
								<span aria-hidden>›</span>
							</button>
						))}
					</section>
				)}

				<section className="rounded-2xl bg-white p-4 shadow-sm">
					<h2 className="mb-2 font-semibold">Caixas abertos</h2>
					{d.caixas.length ? (
						<ul className="divide-y text-sm">
							{d.caixas.map((c, i) => (
								<li key={i} className="flex justify-between py-2">
									<span>
										{c.operador ?? "—"} <span className="text-xs text-slate-500">desde {hora(c.aberto_em)}</span>
									</span>
									<span className="tabular-nums">
										{c.vendas} · <b>{brl(c.total)}</b>
									</span>
								</li>
							))}
						</ul>
					) : (
						<p className="text-sm text-slate-500">Nenhum caixa aberto agora.</p>
					)}
				</section>

				<div className="grid gap-3 sm:grid-cols-2">
					<section className="rounded-2xl bg-white p-4 shadow-sm">
						<h2 className="mb-3 font-semibold">Por hora</h2>
						{horas.length ? (
							<div className="flex h-32 items-end gap-1">
								{horas.map((h) => {
									const v = d.porHora.find((x) => x.hora === h)?.total ?? 0;
									return (
										<div key={h} className="flex h-full flex-1 flex-col items-center justify-end gap-1" title={`${h}h: ${brl(v)}`}>
											<div className="w-full rounded-t bg-emerald-500" style={{ height: `${Math.max((v / maxHora) * 100, v ? 3 : 0)}%` }} />
											<span className="text-[10px] text-slate-400">{h}</span>
										</div>
									);
								})}
							</div>
						) : (
							<p className="text-sm text-slate-500">Nenhuma venda ainda hoje.</p>
						)}
					</section>

					<section className="rounded-2xl bg-white p-4 shadow-sm">
						<h2 className="mb-3 font-semibold">Formas de pagamento</h2>
						{d.porForma.length ? (
							<>
								<div className="flex h-3 overflow-hidden rounded-full bg-slate-100">
									{d.porForma.map((f) => (
										<div key={f.forma} className={COR[f.forma] ?? "bg-slate-400"} style={{ width: `${(f.total / totalFormas) * 100}%` }} />
									))}
								</div>
								<ul className="mt-3 space-y-1 text-sm">
									{d.porForma.map((f) => (
										<li key={f.forma} className="flex items-center justify-between">
											<span className="flex items-center gap-2">
												<span className={`size-2.5 rounded-full ${COR[f.forma] ?? "bg-slate-400"}`} />
												{FORMA[f.forma] ?? f.forma}
											</span>
											<span className="tabular-nums">
												{brl(f.total)} <span className="text-xs text-slate-400">{Math.round((f.total / totalFormas) * 100)}%</span>
											</span>
										</li>
									))}
								</ul>
							</>
						) : (
							<p className="text-sm text-slate-500">—</p>
						)}
					</section>
				</div>

				<section className="rounded-2xl bg-white p-4 shadow-sm">
					<h2 className="mb-2 font-semibold">Mais vendidos hoje</h2>
					{d.produtos.length ? (
						<ol className="space-y-1 text-sm">
							{d.produtos.map((p, i) => (
								<li key={i} className="flex justify-between gap-2">
									<span className="min-w-0 truncate">
										<span className="text-slate-400">{i + 1}.</span> {p.descricao} <span className="text-xs text-slate-500">{qtd(p.qtd_milesimos, p.unidade)}</span>
									</span>
									<span className="shrink-0 tabular-nums">{brl(p.total)}</span>
								</li>
							))}
						</ol>
					) : (
						<p className="text-sm text-slate-500">—</p>
					)}
				</section>

				<section className="rounded-2xl bg-white p-4 shadow-sm">
					<h2 className="mb-2 font-semibold">Últimas vendas</h2>
					<ul className="divide-y text-sm">
						{d.ultimas.map((v, i) => {
							const [rot, cor] = STATUS[v.status] ?? [v.status, "text-slate-500"];
							return (
								<li key={i} className="flex justify-between gap-2 py-2">
									<span className="min-w-0">
										<span className="tabular-nums text-slate-500">{hora(v.criado_em)}</span> <span className={`text-xs ${cor}`}>{rot}</span>
										<span className="block truncate text-xs text-slate-500">
											{[v.operador, v.formas?.split("+").map((f) => FORMA[f] ?? f).join(" + "), v.cliente].filter(Boolean).join(" · ")}
										</span>
									</span>
									<span className={`shrink-0 font-semibold tabular-nums ${v.status === "CANCELADA" ? "text-slate-400 line-through" : ""}`}>{brl(v.total_cent)}</span>
								</li>
							);
						})}
						{!d.ultimas.length && <li className="py-3 text-slate-500">Nenhuma venda ainda.</li>}
					</ul>
				</section>

				<button onClick={() => onIr("relatorios")} className="w-full rounded-xl bg-white py-3 text-sm font-medium shadow-sm ring-1 ring-slate-200">
					Ver relatórios completos
				</button>
			</div>
		</div>
	);
}
