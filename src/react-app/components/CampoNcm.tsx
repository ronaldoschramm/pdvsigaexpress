import { useEffect, useRef, useState } from "react";
import { api } from "../lib/api";

/**
 * Campo NCM com busca na tabela oficial: digite o código ou palavras da descrição ("cerveja", "parafuso").
 * O input continua com name="ncm" (o formulário lê por FormData) e só aceita salvar com 8 dígitos.
 * Campo vazio ao entrar: já busca pela descrição do produto (campo `campoDescricao` do mesmo formulário).
 */

interface Item { codigo: string; descricao: string; caminho: string | null }
interface DaLoja { ncm: string; exemplo: string; n: number }
type Info = { codigo: string; descricao?: string; caminho?: string | null; valido: boolean | null };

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

const fmt = (c: string) => (c.length === 8 ? `${c.slice(0, 4)}.${c.slice(4, 6)}.${c.slice(6)}` : c);

export default function CampoNcm({
	defaultValue,
	readOnly,
	className,
	campoDescricao = "descricao",
}: { defaultValue?: string | null; readOnly?: boolean; className?: string; campoDescricao?: string }) {
	const [valor, setValor] = useState(defaultValue ?? "");
	const [aberto, setAberto] = useState(false);
	const [itens, setItens] = useState<Item[]>([]);
	const [daLoja, setDaLoja] = useState<DaLoja[]>([]);
	const [carregada, setCarregada] = useState(true);
	const [buscando, setBuscando] = useState(false);
	const [sel, setSel] = useState(0);
	const [info, setInfo] = useState<Info | null>(null);
	const [termo, setTermo] = useState("");
	const caixa = useRef<HTMLDivElement>(null);
	const campo = useRef<HTMLInputElement>(null);

	const ehCodigo = /^\d{8}$/.test(valor);

	// avisa o formulário (o CampoCest escuta para sugerir os CEST do NCM novo)
	useEffect(() => {
		campo.current?.form?.dispatchEvent(new Event("ncm-mudou"));
	}, [valor]);

	// código completo: confere na tabela e mostra a descrição embaixo
	useEffect(() => {
		if (!ehCodigo) return setInfo(null);
		let vivo = true;
		api<Info>(`/ncm/${valor}`)
			.then((r) => vivo && setInfo(r))
			.catch(() => vivo && setInfo(null));
		return () => {
			vivo = false;
		};
	}, [valor, ehCodigo]);

	// busca enquanto digita (palavras ou parte do código)
	useEffect(() => {
		const q = termo.trim();
		if (!aberto || q.length < 2 || /^\d{8}$/.test(q)) {
			setItens([]);
			setDaLoja([]);
			return;
		}
		let vivo = true;
		setBuscando(true);
		const t = setTimeout(() => {
			api<{ carregada: boolean; itens: Item[]; daLoja: DaLoja[] }>(`/ncm?q=${encodeURIComponent(q)}`)
				.then((r) => {
					if (!vivo) return;
					setCarregada(r.carregada);
					setItens(r.itens ?? []);
					setDaLoja(r.daLoja ?? []);
					setSel(0);
				})
				.catch(() => vivo && setItens([]))
				.finally(() => vivo && setBuscando(false));
		}, 250);
		return () => {
			vivo = false;
			clearTimeout(t);
		};
	}, [termo, aberto]);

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

	function digitar(v: string) {
		// só números: guarda sem pontos ("2202.91.00" → "22029100")
		const limpo = /^[\d.\s]+$/.test(v) ? v.replace(/\D/g, "").slice(0, 8) : v;
		setValor(limpo);
		setTermo(limpo);
		setAberto(true);
	}

	function entrar() {
		if (readOnly) return;
		if (!valor) {
			const desc = (campo.current?.form?.elements.namedItem(campoDescricao) as HTMLInputElement | null)?.value?.trim() ?? "";
			// a primeira palavra da descrição é o tipo do produto ("Cerveja lata 350ml" → "Cerveja");
			// as outras (embalagem, medida) quase nunca aparecem na tabela oficial
			const palavra = desc.split(/\s+/).find((p) => p.replace(/[^\p{L}]/gu, "").length >= 3);
			if (palavra) setTermo(palavra);
		}
		setAberto(true);
	}

	function escolher(codigo: string) {
		setValor(codigo);
		setTermo("");
		setAberto(false);
		campo.current?.setCustomValidity("");
	}

	const opcoes: { codigo: string; titulo: string; sub: string | null; loja?: boolean }[] = [
		...daLoja.map((d) => ({ codigo: d.ncm, titulo: `Usado em "${d.exemplo}"${d.n > 1 ? ` e mais ${d.n - 1}` : ""}`, sub: "seus produtos", loja: true })),
		...itens.map((i) => ({ codigo: i.codigo, titulo: i.descricao, sub: i.caminho })),
	];

	function teclas(e: React.KeyboardEvent<HTMLInputElement>) {
		if (!aberto || !opcoes.length) return;
		if (e.key === "ArrowDown") {
			e.preventDefault();
			setSel((s) => Math.min(s + 1, opcoes.length - 1));
		} else if (e.key === "ArrowUp") {
			e.preventDefault();
			setSel((s) => Math.max(s - 1, 0));
		} else if (e.key === "Enter") {
			e.preventDefault();
			escolher(opcoes[sel].codigo);
		} else if (e.key === "Escape") {
			setAberto(false);
		}
	}

	return (
		<div ref={caixa} className="relative">
			<input
				ref={campo}
				name="ncm"
				value={valor}
				readOnly={readOnly}
				required
				pattern="\d{8}"
				title="Escolha o NCM na lista (8 dígitos). Digite o código ou palavras da descrição para buscar."
				autoComplete="off"
				onChange={(e) => digitar(e.target.value)}
				onFocus={entrar}
				onKeyDown={teclas}
				placeholder="NCM: código ou descrição 🔍"
				className={className}
			/>
			{ehCodigo && info && (
				<p className={`mt-0.5 truncate text-[11px] leading-tight ${info.valido === false ? "text-red-700" : "text-slate-500"}`} title={info.caminho ? `${info.caminho} › ${info.descricao}` : info.descricao}>
					{info.valido === false ? "✗ NCM não existe na tabela vigente: busque o código certo" : info.valido ? `✓ ${info.descricao}` : null}
				</p>
			)}
			{aberto && !readOnly && termo.trim().length >= 2 && !/^\d{8}$/.test(termo.trim()) && (
				<div style={posicaoLista(campo.current)} className="z-50 overflow-y-auto rounded-xl bg-white text-left shadow-xl ring-1 ring-slate-200">
					{!carregada ? (
						<p className="p-3 text-sm text-slate-500">A tabela NCM ainda não foi carregada pela administração. Digite os 8 dígitos do código.</p>
					) : buscando && !opcoes.length ? (
						<p className="p-3 text-sm text-slate-500">Buscando…</p>
					) : !opcoes.length ? (
						<p className="p-3 text-sm text-slate-500">Nada encontrado para "{termo}". Tente outra palavra (ex.: o nome do material ou do tipo de produto).</p>
					) : (
						<ul className="divide-y divide-slate-100">
							{opcoes.map((o, i) => (
								<li key={`${o.loja ? "l" : "t"}${o.codigo}`}>
									<button
										type="button"
										onMouseDown={(e) => e.preventDefault()}
										onClick={() => escolher(o.codigo)}
										onMouseEnter={() => setSel(i)}
										className={`flex w-full items-start gap-3 px-3 py-2 text-left text-sm ${i === sel ? "bg-emerald-50" : "hover:bg-slate-50"}`}
									>
										<span className={`shrink-0 font-mono text-xs font-semibold ${o.loja ? "text-violet-700" : "text-slate-800"}`}>{fmt(o.codigo)}</span>
										<span className="min-w-0">
											<span className="block">{o.titulo}</span>
											{o.sub && <span className={`block truncate text-xs ${o.loja ? "text-violet-600" : "text-slate-500"}`}>{o.sub}</span>}
										</span>
									</button>
								</li>
							))}
						</ul>
					)}
				</div>
			)}
		</div>
	);
}
