import { useEffect, useState } from "react";
import { api, brl } from "../lib/api";

export interface Plano { codigo: string; nome: string; precoCent: number; usuarios: number; nfceMes: number; descricao: string }
interface Resposta {
	plano: string; planos: Plano[]; notaExtraCent: number;
	uso: { mes: string; nfce: number; usuarios: number };
	conta: { extras: number; extrasCent: number; totalCent: number };
}

export const nomeMes = (mes: string) => new Date(`${mes}-15T12:00:00Z`).toLocaleDateString("pt-BR", { month: "long", year: "numeric" });

function Barra({ usado, limite, rotulo }: { usado: number; limite: number; rotulo: string }) {
	const pct = limite ? Math.min((usado / limite) * 100, 100) : 0;
	const cor = usado > limite ? "bg-amber-500" : pct >= 80 ? "bg-amber-400" : "bg-emerald-500";
	return (
		<div>
			<div className="flex justify-between text-sm">
				<span className="text-slate-600">{rotulo}</span>
				<span className="font-semibold tabular-nums">{usado} de {limite}</span>
			</div>
			<div className="mt-1 h-2 overflow-hidden rounded-full bg-slate-100">
				<div className={`h-full rounded-full ${cor}`} style={{ width: `${pct}%` }} />
			</div>
		</div>
	);
}

/** Configurações › Plano: plano atual, uso do mês e comparação dos planos. */
export default function PlanoLoja() {
	const [d, setD] = useState<Resposta | null>(null);
	const [erro, setErro] = useState("");
	useEffect(() => {
		api<Resposta>("/tenant/plano").then(setD).catch((e) => setErro((e as Error).message));
	}, []);
	if (erro) return <p className="rounded-xl bg-red-50 p-4 text-sm text-red-800">{erro}</p>;
	if (!d) return null;
	const atual = d.planos.find((p) => p.codigo === d.plano)!;

	return (
		<section className="space-y-4 rounded-xl bg-white p-5 shadow">
			<div className="flex flex-wrap items-baseline justify-between gap-2">
				<h2 className="text-lg font-semibold">Plano</h2>
				<span className="text-sm text-slate-500">{nomeMes(d.uso.mes)}</span>
			</div>

			<div className="rounded-xl bg-slate-900 p-4 text-white">
				<div className="flex items-baseline justify-between gap-3">
					<div>
						<div className="text-xs font-medium uppercase tracking-[0.2em] text-emerald-300/80">Seu plano</div>
						<div className="text-2xl font-bold">{atual.nome}</div>
					</div>
					<div className="text-right">
						<div className="text-2xl font-bold tabular-nums">{brl(atual.precoCent)}</div>
						<div className="text-xs text-slate-400">por mês</div>
					</div>
				</div>
				<p className="mt-1 text-sm text-slate-300">{atual.descricao}</p>
			</div>

			<div className="space-y-3">
				<Barra rotulo="Usuários ativos" usado={d.uso.usuarios} limite={atual.usuarios} />
				{atual.nfceMes > 0 ? (
					<Barra rotulo="NFC-e emitidas neste mês" usado={d.uso.nfce} limite={atual.nfceMes} />
				) : (
					<p className="rounded-lg bg-slate-50 px-3 py-2 text-sm text-slate-600">
						Este plano não emite NFC-e (no modo Treino as notas fictícias continuam liberadas).
					</p>
				)}
				{d.conta.extras > 0 && (
					<p className="rounded-lg bg-amber-50 px-3 py-2 text-sm text-amber-900">
						{d.conta.extras} NFC-e além da franquia × {brl(d.notaExtraCent)} = <strong>{brl(d.conta.extrasCent)}</strong>. Previsão do mês:{" "}
						<strong>{brl(d.conta.totalCent)}</strong>. As vendas e as notas continuam normalmente.
					</p>
				)}
				<p className="text-xs text-slate-500">Só contam as NFC-e de produção. Notas do Treino e de homologação não entram na franquia.</p>
			</div>

			<div className="grid gap-2 sm:grid-cols-3">
				{d.planos.map((p) => (
					<div key={p.codigo} className={`rounded-xl p-3 ring-1 ${p.codigo === d.plano ? "bg-emerald-50 ring-2 ring-emerald-500" : "ring-slate-200"}`}>
						<div className="flex items-baseline justify-between">
							<span className="font-semibold">{p.nome}</span>
							{p.codigo === d.plano && <span className="text-xs font-semibold text-emerald-700">atual</span>}
						</div>
						<div className="mt-1 text-xl font-bold tabular-nums">
							{brl(p.precoCent)}
							<span className="text-xs font-normal text-slate-500">/mês</span>
						</div>
						<ul className="mt-2 space-y-0.5 text-sm text-slate-600">
							<li>{p.usuarios} usuários</li>
							<li>{p.nfceMes ? `${p.nfceMes} NFC-e por mês` : "Sem NFC-e"}</li>
							<li>Cupom gerencial ilimitado</li>
						</ul>
					</div>
				))}
			</div>
			<p className="text-sm text-slate-600">
				NFC-e além da franquia: {brl(d.notaExtraCent)} cada. Para mudar de plano, fale com o suporte do PDV SigaExpress.
			</p>
		</section>
	);
}
