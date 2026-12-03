import { useId } from "react";

/** Símbolo do PDV SigaExpress: um "S" de Siga que vira seta (expresso). Mesmo desenho de public/icons/logo.svg. */
export function LogoSiga({ className = "size-8" }: { className?: string }) {
	const id = useId();
	return (
		<svg viewBox="0 0 64 64" className={`shrink-0 ${className}`} aria-hidden="true">
			<defs>
				<linearGradient id={id} x1="0" y1="0" x2="1" y2="1">
					<stop offset="0" stopColor="#34d399" />
					<stop offset="1" stopColor="#047857" />
				</linearGradient>
			</defs>
			<rect width="64" height="64" rx="16" fill={`url(#${id})`} />
			<path d="M45 18 H27 a8 8 0 0 0 0 16 h10 a8 8 0 0 1 0 16 H17" fill="none" stroke="#fff" strokeWidth="7" strokeLinecap="round" strokeLinejoin="round" />
			<path d="M41 11.5 L48 18 L41 24.5" fill="none" stroke="#fff" strokeWidth="5" strokeLinecap="round" strokeLinejoin="round" />
			<path d="M8 42 h5 M5 50 h5" stroke="#d1fae5" strokeWidth="3" strokeLinecap="round" opacity=".9" />
		</svg>
	);
}

/** Nome do produto. `escuro`: para fundo escuro (cabeçalho). */
export function NomeProduto({ escuro = false, className = "" }: { escuro?: boolean; className?: string }) {
	return (
		<span className={`whitespace-nowrap font-bold tracking-tight ${className}`}>
			<span className={`mr-1 text-[0.7em] font-extrabold tracking-[0.12em] ${escuro ? "text-emerald-300" : "text-emerald-600"}`}>PDV</span>
			<span className={escuro ? "text-white" : "text-slate-900"}>Siga</span>
			<span className={escuro ? "text-emerald-400" : "text-emerald-600"}>Express</span>
		</span>
	);
}
