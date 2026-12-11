import { useCallback, useEffect, useRef, useState } from "react";
import { api } from "../lib/api";

/**
 * Campo CEST com os códigos possíveis para o NCM do mesmo formulário (Convênio ICMS 142/2018).
 * O input continua com name="cest" (o formulário lê por FormData); vazio = produto sem CEST.
 * Escuta o evento "ncm-mudou" do formulário (disparado pelo CampoNcm) para atualizar a dica.
 */

interface Opcao { cest: string; descricao: string; segmento: string | null }
type Info = { descricao?: string; valido: boolean | null; problema?: string | null };

/** Lista flutuante presa ao campo: position fixed escapa do painel estreito (que corta o que passa da borda). */
function posicaoLista(el: HTMLElement | null): React.CSSProperties {
	if (!el) return {};
	const r = el.getBoundingClientRect();
	const largura = Math.min(576, window.innerWidth - 16);
	const left = Math.max(8, Math.min(r.left, window.innerWidth - largura - 8));
	const embaixo = window.innerHeight - r.bottom;
	return embaixo >= 260 || embaixo >= r.top
		? { position: "fixed", left, top: r.bottom + 4, width: largura, maxHeight: Math.max(160, embaixo - 16) }
		: { position: "fixed", left, bottom: window.innerHeight - r.top + 4, width: largura, maxHeight: Math.max(160, r.top - 16) };
}

const fmt = (c: string) => (c.length === 7 ? `${c.slice(0, 2)}.${c.slice(2, 5)}.${c.slice(5)}` : c);

export default function CampoCest({ defaultValue, readOnly, className }: { defaultValue?: string | null; readOnly?: boolean; className?: string }) {
	const [valor, setValor] = useState(defaultValue ?? "");
	const [ncm, setNcm] = useState("");
	const [opcoes, setOpcoes] = useState<Opcao[] | null>(null);
	const [carregada, setCarregada] = useState(true);
	const [aberto, setAberto] = useState(false);
	const [info, setInfo] = useState<Info | null>(null);
	const caixa = useRef<HTMLDivElement>(null);
	const campo = useRef<HTMLInputElement>(null);

	const lerNcm = useCallback(() => {
		const v = (campo.current?.form?.elements.namedItem("ncm") as HTMLInputElement | null)?.value ?? "";
		setNcm(/^\d{8}$/.test(v) ? v : "");
	}, []);

	// NCM do formulário: no início e sempre que o CampoNcm avisar
	useEffect(() => {
		lerNcm();
		const form = campo.current?.form;
		form?.addEventListener("ncm-mudou", lerNcm);
		return () => form?.removeEventListener("ncm-mudou", lerNcm);
	}, [lerNcm]);

	useEffect(() => {
		if (!ncm) return setOpcoes(null);
		let vivo = true;
		api<{ carregada: boolean; itens: Opcao[] }>(`/cest?ncm=${ncm}`)
			.then((r) => {
				if (!vivo) return;
				setCarregada(r.carregada);
				setOpcoes(r.itens);
			})
			.catch(() => vivo && setOpcoes(null));
		return () => {
			vivo = false;
		};
	}, [ncm]);

	// CEST completo: confere com o NCM e mostra a descrição embaixo
	useEffect(() => {
		if (!/^\d{7}$/.test(valor)) return setInfo(null);
		let vivo = true;
		api<Info>(`/cest/${valor}${ncm ? `?ncm=${ncm}` : ""}`)
			.then((r) => vivo && setInfo(r))
			.catch(() => vivo && setInfo(null));
		return () => {
			vivo = false;
		};
	}, [valor, ncm]);

	useEffect(() => {
		if (!aberto) return;
		const fora = (e: MouseEvent) => {
			if (caixa.current && !caixa.current.contains(e.target as Node)) setAberto(false);
		};
		// a lista flutua (position fixed): se a tela rolar, fecha em vez de ficar solta
		const rolou = (e: Event) => {
			if (caixa.current && !caixa.current.contains(e.target as Node)) setAberto(false);
		};
		document.addEventListener("mousedown", fora);
		window.addEventListener("scroll", rolou, true);
		return () => {
			document.removeEventListener("mousedown", fora);
			window.removeEventListener("scroll", rolou, true);
		};
	}, [aberto]);

	function escolher(c: string) {
		setValor(c);
		setAberto(false);
	}

	const n = opcoes?.length ?? 0;
	const dica = !carregada
		? null
		: !ncm
			? null
			: n === 0
				? "Este NCM não tem CEST: deixe em branco"
				: valor
					? null
					: `${n} CEST para este NCM: clique para escolher (só se o produto tiver ST)`;

	return (
		<div ref={caixa} className="relative">
			<input
				ref={campo}
				name="cest"
				value={valor}
				readOnly={readOnly}
				inputMode="numeric"
				pattern="\d{7}"
				title="CEST com 7 dígitos, ou em branco se o produto não tem substituição tributária"
				autoComplete="off"
				onChange={(e) => setValor(e.target.value.replace(/\D/g, "").slice(0, 7))}
				onFocus={() => {
					lerNcm();
					if (!readOnly) setAberto(true);
				}}
				onKeyDown={(e) => e.key === "Escape" && setAberto(false)}
				placeholder="CEST (se tiver ST)"
				className={className}
			/>
			{info ? (
				<p className={`mt-0.5 truncate text-[11px] leading-tight ${info.valido === false ? "text-red-700" : "text-slate-500"}`} title={info.problema ?? info.descricao}>
					{info.valido === false ? `✗ ${info.problema ?? "CEST inválido"}` : info.valido ? `✓ ${info.descricao}` : null}
				</p>
			) : (
				dica && <p className={`mt-0.5 truncate text-[11px] leading-tight ${n ? "text-sky-700" : "text-slate-500"}`}>{dica}</p>
			)}
			{aberto && !readOnly && ncm && n > 0 && (
				<div style={posicaoLista(campo.current)} className="z-50 overflow-y-auto rounded-xl bg-white text-left shadow-xl ring-1 ring-slate-200">
					<p className="border-b border-slate-100 px-3 py-2 text-xs text-slate-500">
						CEST do NCM {ncm} no Convênio ICMS 142/2018. Use só se o produto tiver substituição tributária (perfil "com ST").
					</p>
					<ul className="divide-y divide-slate-100">
						{valor && (
							<li>
								<button type="button" onMouseDown={(e) => e.preventDefault()} onClick={() => escolher("")} className="w-full px-3 py-2 text-left text-sm text-slate-600 hover:bg-slate-50">
									Sem CEST (produto sem substituição tributária)
								</button>
							</li>
						)}
						{opcoes!.map((o) => (
							<li key={o.cest}>
								<button
									type="button"
									onMouseDown={(e) => e.preventDefault()}
									onClick={() => escolher(o.cest)}
									className={`flex w-full items-start gap-3 px-3 py-2 text-left text-sm hover:bg-emerald-50 ${o.cest === valor ? "bg-emerald-50" : ""}`}
								>
									<span className="shrink-0 font-mono text-xs font-semibold text-slate-800">{fmt(o.cest)}</span>
									<span className="min-w-0">
										<span className="block">{o.descricao}</span>
										{o.segmento && <span className="block truncate text-xs text-slate-500">{o.segmento}</span>}
									</span>
								</button>
							</li>
						))}
					</ul>
				</div>
			)}
		</div>
	);
}
