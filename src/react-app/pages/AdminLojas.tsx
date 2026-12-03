import { useEffect, useState } from "react";
import { api, brl, type SituacaoCobranca } from "../lib/api";
import { nomeMes, type Plano } from "./PlanoLoja";

interface Loja {
	id: string; cnpj: string; razao_social: string; nome_fantasia: string | null; uf: string; plano: string;
	ambiente: string; criado_em: string; usuarios: number; nfce: number; ultima_venda: string | null;
	conta: { extras: number; extrasCent: number; totalCent: number };
	cobranca: string; situacao: SituacaoCobranca; dia_vencimento: number | null;
}

const SIT: Record<string, [string, string]> = {
	ISENTA: ["Isenta", "bg-slate-100 text-slate-700"],
	TESTE: ["Teste", "bg-sky-100 text-sky-800"],
	TESTE_ACABOU: ["Teste acabou", "bg-red-100 text-red-800"],
	EM_DIA: ["Assinante em dia", "bg-emerald-100 text-emerald-800"],
	ATRASADA: ["Atrasada", "bg-amber-100 text-amber-900"],
	BLOQUEADA: ["Bloqueada", "bg-red-100 text-red-800"],
};
const hojeMais = (dias: number) => new Date(Date.now() - 3 * 3600e3 + dias * 86400e3).toISOString().slice(0, 10);
interface Resposta { mes: string; planos: Plano[]; notaExtraCent: number; lojas: Loja[]; totalCent: number }

const AMBIENTE: Record<string, string> = { SANDBOX: "Treino", HOMOLOGACAO: "Homologação", PRODUCAO: "Produção" };
const data = (iso: string | null) => (iso ? new Date(iso).toLocaleDateString("pt-BR") : "—");

/** Administração da plataforma: plano e uso de todas as lojas. Só aparece para quem está em ADMIN_EMAILS. */
export default function AdminLojas() {
	const [d, setD] = useState<Resposta | null>(null);
	const [filtro, setFiltro] = useState("");
	const [msg, setMsg] = useState<{ ok: boolean; texto: string } | null>(null);
	const carregar = () => api<Resposta>("/admin/lojas").then(setD).catch((e) => setMsg({ ok: false, texto: (e as Error).message }));
	useEffect(() => {
		carregar();
	}, []);

	async function mudar(l: Loja, plano: string) {
		setMsg(null);
		try {
			await api(`/admin/lojas/${l.id}/plano`, { method: "PUT", body: { plano } });
			setMsg({ ok: true, texto: `${l.nome_fantasia || l.razao_social} agora está no plano ${d!.planos.find((p) => p.codigo === plano)?.nome}.` });
			await carregar();
		} catch (e) {
			setMsg({ ok: false, texto: (e as Error).message });
		}
	}

	async function cobranca(l: Loja, valor: string) {
		setMsg(null);
		const body = valor === "ISENTA" ? { cobranca: "ISENTA" } : { cobranca: "TESTE", testeAte: hojeMais(Number(valor) - 1) };
		try {
			await api(`/admin/lojas/${l.id}/cobranca`, { method: "PUT", body });
			setMsg({ ok: true, texto: `${l.nome_fantasia || l.razao_social}: ${valor === "ISENTA" ? "isenta de cobrança" : `teste grátis até ${new Date(`${body.testeAte}T12:00:00Z`).toLocaleDateString("pt-BR", { timeZone: "UTC" })}`}.` });
			await carregar();
		} catch (e) {
			setMsg({ ok: false, texto: (e as Error).message });
		}
	}

	async function vencimento(l: Loja, valor: string) {
		setMsg(null);
		const dia = valor ? Number(valor) : null;
		try {
			const r = await api<{ proximoVencimento: string | null }>(`/admin/lojas/${l.id}/vencimento`, { method: "PUT", body: { dia } });
			const prox = r.proximoVencimento ? ` Próxima mensalidade: ${new Date(`${r.proximoVencimento}T12:00:00Z`).toLocaleDateString("pt-BR", { timeZone: "UTC" })}.` : "";
			setMsg({ ok: true, texto: `${l.nome_fantasia || l.razao_social}: ${dia ? `vencimento todo dia ${dia}.` : "vencimento automático (dia seguinte ao fim do teste)."}${prox}` });
			await carregar();
		} catch (e) {
			setMsg({ ok: false, texto: (e as Error).message });
		}
	}

	if (!d) return <p className="p-6 text-slate-500">{msg?.texto ?? "Carregando…"}</p>;
	const f = filtro.trim().toLowerCase();
	const lojas = d.lojas.filter((l) => !f || `${l.razao_social} ${l.nome_fantasia ?? ""} ${l.cnpj}`.toLowerCase().includes(f));
	const porPlano = d.planos.map((p) => ({ ...p, n: d.lojas.filter((l) => l.plano === p.codigo).length }));

	return (
		<div className="h-full overflow-auto p-2 sm:p-4">
			<div className="mx-auto max-w-6xl space-y-4">
				<div className="flex flex-wrap items-end justify-between gap-3">
					<div>
						<h1 className="text-2xl font-bold">Lojas e planos</h1>
						<p className="text-sm text-slate-500">Administração do PDV SigaExpress · {nomeMes(d.mes)}</p>
					</div>
					<input value={filtro} onChange={(e) => setFiltro(e.target.value)} placeholder="Buscar por nome ou CNPJ" className="w-full rounded-xl bg-white px-4 py-2 ring-1 ring-slate-200 sm:w-72" />
				</div>

				<div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
					<div className="rounded-2xl bg-slate-900 p-4 text-white">
						<div className="text-xs uppercase tracking-[0.15em] text-emerald-300/80">Previsão do mês</div>
						<div className="text-2xl font-bold tabular-nums">{brl(d.totalCent)}</div>
						<div className="text-xs text-slate-400">{d.lojas.length} loja(s)</div>
					</div>
					{porPlano.map((p) => (
						<div key={p.codigo} className="rounded-2xl bg-white p-4 ring-1 ring-slate-200">
							<div className="text-xs uppercase tracking-[0.15em] text-slate-500">{p.nome}</div>
							<div className="text-2xl font-bold tabular-nums">{p.n}</div>
							<div className="text-xs text-slate-500">{brl(p.precoCent)}/mês</div>
						</div>
					))}
				</div>

				{msg && <p className={`rounded-xl p-3 text-sm ${msg.ok ? "bg-emerald-50 text-emerald-800" : "bg-red-50 text-red-800"}`}>{msg.texto}</p>}

				<div className="overflow-x-auto rounded-2xl bg-white ring-1 ring-slate-200">
					<table className="w-full min-w-[56rem] text-sm">
						<thead className="border-b border-slate-200 text-left text-xs uppercase tracking-wide text-slate-500">
							<tr>
								<th className="px-4 py-3">Loja</th>
								<th className="px-3 py-3">Ambiente</th>
								<th className="px-3 py-3 text-right">Usuários</th>
								<th className="px-3 py-3 text-right">NFC-e no mês</th>
								<th className="px-3 py-3 text-right">Valor do mês</th>
								<th className="px-3 py-3">Última venda</th>
								<th className="px-3 py-3">Cobrança</th>
								<th className="px-4 py-3">Plano</th>
							</tr>
						</thead>
						<tbody className="divide-y divide-slate-100">
							{lojas.map((l) => {
								const p = d.planos.find((x) => x.codigo === l.plano)!;
								return (
									<tr key={l.id}>
										<td className="px-4 py-3">
											<div className="font-medium">{l.nome_fantasia || l.razao_social}</div>
											<div className="text-xs text-slate-500">
												{l.cnpj} · {l.uf} · desde {data(l.criado_em)}
											</div>
										</td>
										<td className="px-3 py-3">{AMBIENTE[l.ambiente] ?? l.ambiente}</td>
										<td className={`px-3 py-3 text-right tabular-nums ${l.usuarios > p.usuarios ? "font-semibold text-amber-700" : ""}`}>
											{l.usuarios}/{p.usuarios}
										</td>
										<td className={`px-3 py-3 text-right tabular-nums ${l.conta.extras ? "font-semibold text-amber-700" : ""}`}>
											{l.nfce}
											{p.nfceMes ? `/${p.nfceMes}` : ""}
											{l.conta.extras > 0 && <div className="text-xs font-normal">+{l.conta.extras} extra(s)</div>}
										</td>
										<td className="px-3 py-3 text-right font-semibold tabular-nums">{brl(l.conta.totalCent)}</td>
										<td className="px-3 py-3 text-slate-600">{data(l.ultima_venda)}</td>
										<td className="px-3 py-3">
											<span className={`inline-block rounded-full px-2 py-0.5 text-xs font-semibold ${SIT[l.situacao.estado]?.[1] ?? ""}`}>
												{SIT[l.situacao.estado]?.[0] ?? l.situacao.estado}
											</span>
											{l.situacao.testeAte && l.situacao.estado === "TESTE" && <div className="text-xs text-slate-500">até {new Date(`${l.situacao.testeAte}T12:00:00Z`).toLocaleDateString("pt-BR", { timeZone: "UTC" })}</div>}
											{l.cobranca !== "ISENTA" && (
												<select
													value={l.dia_vencimento ?? ""}
													onChange={(e) => vencimento(l, e.target.value)}
													title="Dia do vencimento da mensalidade"
													className="mt-1 block rounded-lg bg-white px-2 py-1 text-xs ring-1 ring-slate-200"
												>
													<option value="">Vence: automático</option>
													{Array.from({ length: 28 }, (_, i) => i + 1).map((n) => (
														<option key={n} value={n}>
															Vence todo dia {n}
														</option>
													))}
												</select>
											)}
											{l.cobranca !== "ASSINANTE" && (
												<select value="" onChange={(e) => e.target.value && cobranca(l, e.target.value)} className="mt-1 block rounded-lg bg-white px-2 py-1 text-xs ring-1 ring-slate-200">
													<option value="">Alterar…</option>
													<option value="ISENTA">Isentar (não cobrar)</option>
													<option value="14">Teste de 14 dias a partir de hoje</option>
													<option value="30">Teste de 30 dias a partir de hoje</option>
												</select>
											)}
										</td>
										<td className="px-4 py-3">
											<select value={l.plano} disabled={l.cobranca === "ASSINANTE"} title={l.cobranca === "ASSINANTE" ? "Assinante: o plano muda pela própria loja" : undefined} onChange={(e) => mudar(l, e.target.value)} className="rounded-lg bg-white px-2 py-1.5 ring-1 ring-slate-200">
												{d.planos.map((x) => (
													<option key={x.codigo} value={x.codigo}>
														{x.nome} · {brl(x.precoCent)}
													</option>
												))}
											</select>
										</td>
									</tr>
								);
							})}
							{!lojas.length && (
								<tr>
									<td colSpan={8} className="px-4 py-8 text-center text-slate-500">Nenhuma loja encontrada</td>
								</tr>
							)}
						</tbody>
					</table>
				</div>
			</div>
		</div>
	);
}
