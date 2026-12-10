import { useEffect, useRef, useState } from "react";
import type { Me } from "../lib/api";

/** Nome da loja no topo vira um seletor para o gerente da matriz trocar de loja do grupo. */
export default function TrocarLoja({ me, onTrocar }: { me: Me; onTrocar: (tenantId: string) => void }) {
	const [aberto, setAberto] = useState(false);
	const caixa = useRef<HTMLDivElement>(null);
	useEffect(() => {
		if (!aberto) return;
		const fora = (e: MouseEvent) => {
			if (caixa.current && !caixa.current.contains(e.target as Node)) setAberto(false);
		};
		const esc = (e: KeyboardEvent) => e.key === "Escape" && setAberto(false);
		document.addEventListener("mousedown", fora);
		document.addEventListener("keydown", esc);
		return () => {
			document.removeEventListener("mousedown", fora);
			document.removeEventListener("keydown", esc);
		};
	}, [aberto]);
	const lojas = me.grupo?.lojas ?? [];
	const nome = me.tenant.nome_fantasia || me.tenant.razao_social;
	return (
		<div ref={caixa} className="relative">
			<button
				onClick={() => setAberto((v) => !v)}
				title="Trocar de loja do grupo"
				aria-expanded={aberto}
				className="flex max-w-[40vw] items-center gap-1 truncate rounded text-[11px] font-semibold text-emerald-300 hover:text-emerald-200 lg:max-w-[16rem]"
			>
				<span className="truncate">{nome}</span>
				<svg viewBox="0 0 20 20" className="size-3 shrink-0" fill="currentColor" aria-hidden="true">
					<path d="M5.5 7.5 10 12l4.5-4.5" stroke="currentColor" strokeWidth="2" fill="none" strokeLinecap="round" strokeLinejoin="round" />
				</svg>
			</button>
			{aberto && (
				<div role="menu" className="absolute left-0 top-full z-50 mt-2 w-64 overflow-hidden rounded-xl bg-white py-1 text-sm text-slate-700 shadow-xl ring-1 ring-slate-200">
					<div className="px-4 pb-1 pt-2 text-[11px] font-semibold uppercase tracking-wide text-slate-400">{me.grupo?.nome}</div>
					{lojas.map((l) => (
						<button
							key={l.id}
							role="menuitem"
							disabled={l.id === me.tenant.id}
							onClick={() => {
								setAberto(false);
								onTrocar(l.id);
							}}
							className={`flex w-full items-center justify-between px-4 py-2.5 text-left hover:bg-slate-50 ${l.id === me.tenant.id ? "bg-slate-100 font-semibold text-slate-900" : ""}`}
						>
							<span className="truncate">{l.nome}</span>
							<span className="ml-2 shrink-0 text-[10px] font-bold text-slate-400">{l.id === me.tenant.id ? "ATUAL" : l.matriz ? "MATRIZ" : ""}</span>
						</button>
					))}
				</div>
			)}
		</div>
	);
}
