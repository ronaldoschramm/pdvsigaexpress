import { useEffect, useRef, useState } from "react";

export interface ItemEngrenagem {
	rotulo: string;
	dica?: string;
	ativo?: boolean;
	destaque?: boolean;
	onClick: () => void;
}

/** Engrenagem no canto do topo: agrupa as opções menos usadas (operadores, trocar operador, instalar, configurações). */
export default function MenuEngrenagem({ itens, ativo }: { itens: ItemEngrenagem[]; ativo: boolean }) {
	const [aberto, setAberto] = useState(false);
	const caixa = useRef<HTMLDivElement>(null);

	useEffect(() => {
		if (!aberto) return;
		const fora = (e: MouseEvent) => {
			if (caixa.current && !caixa.current.contains(e.target as Node)) setAberto(false);
		};
		const esc = (e: KeyboardEvent) => {
			if (e.key === "Escape") setAberto(false);
		};
		document.addEventListener("mousedown", fora);
		document.addEventListener("keydown", esc);
		return () => {
			document.removeEventListener("mousedown", fora);
			document.removeEventListener("keydown", esc);
		};
	}, [aberto]);

	if (!itens.length) return null;
	return (
		<div ref={caixa} className="relative">
			<button
				onClick={() => setAberto((v) => !v)}
				title="Mais opções"
				aria-label="Mais opções"
				aria-expanded={aberto}
				className={`grid size-9 place-items-center rounded-lg transition hover:bg-white/10 hover:text-white ${aberto || ativo ? "bg-white/10 text-white" : "text-slate-400"}`}
			>
				<svg viewBox="0 0 24 24" className="size-5" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
					<path d="M12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6Z" />
					<path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06A1.65 1.65 0 0 0 4.68 15a1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06A1.65 1.65 0 0 0 9 4.68a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06A1.65 1.65 0 0 0 19.4 9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1Z" />
				</svg>
			</button>
			{aberto && (
				<div role="menu" className="absolute right-0 top-full z-50 mt-2 w-56 overflow-hidden rounded-xl bg-white py-1 text-sm text-slate-700 shadow-xl ring-1 ring-slate-200">
					{itens.map((it) => (
						<button
							key={it.rotulo}
							role="menuitem"
							title={it.dica}
							onClick={() => {
								setAberto(false);
								it.onClick();
							}}
							className={`block w-full px-4 py-2.5 text-left hover:bg-slate-50 ${it.ativo ? "bg-slate-100 font-semibold text-slate-900" : ""} ${it.destaque ? "font-semibold text-emerald-700" : ""}`}
						>
							{it.rotulo}
						</button>
					))}
				</div>
			)}
		</div>
	);
}
