import { useEffect, useRef, useState } from "react";

export interface ItemModulo {
	id: string;
	rotulo: string;
	ativo?: boolean;
	onClick?: () => void;
	/** Submenu (ex.: Faturamento › Notas, Clientes) */
	filhos?: ItemModulo[];
}

/** "Módulos adicionais" no menu do topo: abre a lista dos adicionais que a loja tem (pagos, cortesia ou em teste). */
export default function MenuModulos({ itens, rodape }: { itens: ItemModulo[]; rodape?: { rotulo: string; onClick: () => void } }) {
	const [aberto, setAberto] = useState(false);
	const [pos, setPos] = useState({ top: 0, left: 0 });
	const botao = useRef<HTMLButtonElement>(null);
	const painel = useRef<HTMLDivElement>(null);
	const algumAtivo = itens.some((i) => i.ativo || i.filhos?.some((f) => f.ativo));

	useEffect(() => {
		if (!aberto) return;
		const fora = (e: MouseEvent) => {
			const alvo = e.target as Node;
			if (!painel.current?.contains(alvo) && !botao.current?.contains(alvo)) setAberto(false);
		};
		const fechar = (e: Event) => (e.type !== "keydown" || (e as KeyboardEvent).key === "Escape") && setAberto(false);
		document.addEventListener("mousedown", fora);
		document.addEventListener("keydown", fechar);
		window.addEventListener("resize", fechar);
		return () => {
			document.removeEventListener("mousedown", fora);
			document.removeEventListener("keydown", fechar);
			window.removeEventListener("resize", fechar);
		};
	}, [aberto]);

	if (!itens.length && !rodape) return null;

	const abrir = () => {
		const r = botao.current!.getBoundingClientRect();
		// o menu do topo rola na horizontal: o painel fica "fixed" para não ser cortado
		setPos({ top: r.bottom + 6, left: Math.max(8, Math.min(r.left, window.innerWidth - 264)) });
		setAberto((v) => !v);
	};
	const escolher = (it: ItemModulo) => {
		setAberto(false);
		it.onClick?.();
	};
	const linha = (it: ItemModulo, recuo = false) => (
		<button
			key={it.id}
			role="menuitem"
			onClick={() => escolher(it)}
			className={`block w-full py-2.5 text-left hover:bg-slate-50 ${recuo ? "pl-8 pr-4" : "px-4"} ${it.ativo ? "bg-slate-100 font-semibold text-slate-900" : ""}`}
		>
			{recuo && <span className="mr-1.5 text-slate-300">└</span>}
			{it.rotulo}
		</button>
	);

	return (
		<>
			<button
				ref={botao}
				onClick={abrir}
				aria-expanded={aberto}
				aria-haspopup="menu"
				className={`flex flex-1 items-center justify-center gap-1 whitespace-nowrap rounded-lg px-3 py-2 font-medium transition lg:flex-none lg:px-4 lg:py-1.5 ${algumAtivo ? "bg-white text-slate-900 shadow" : aberto ? "bg-white/10 text-white" : "text-slate-400 hover:text-white"}`}
			>
				Módulos adicionais
				<svg viewBox="0 0 20 20" className={`size-4 transition ${aberto ? "rotate-180" : ""}`} fill="currentColor" aria-hidden="true">
					<path d="M5.23 7.21a.75.75 0 0 1 1.06.02L10 11.06l3.71-3.83a.75.75 0 1 1 1.08 1.04l-4.25 4.39a.75.75 0 0 1-1.08 0L5.21 8.27a.75.75 0 0 1 .02-1.06Z" />
				</svg>
			</button>
			{aberto && (
				<div ref={painel} role="menu" style={{ top: pos.top, left: pos.left }} className="fixed z-50 w-64 overflow-hidden rounded-xl bg-white py-1 text-sm text-slate-700 shadow-xl ring-1 ring-slate-200">
					{itens.map((it) =>
						it.filhos ? (
							<div key={it.id}>
								<div className="px-4 pb-1 pt-2.5 text-xs font-semibold uppercase tracking-wide text-slate-400">{it.rotulo}</div>
								{it.filhos.map((f) => linha(f, true))}
							</div>
						) : (
							linha(it)
						),
					)}
					{!itens.length && <p className="px-4 py-2.5 text-slate-500">A loja ainda não tem nenhum adicional.</p>}
					{rodape && (
						<button role="menuitem" onClick={() => (setAberto(false), rodape.onClick())} className="mt-1 block w-full border-t border-slate-100 px-4 py-2.5 text-left font-semibold text-emerald-700 hover:bg-slate-50">
							{rodape.rotulo}
						</button>
					)}
				</div>
			)}
		</>
	);
}
