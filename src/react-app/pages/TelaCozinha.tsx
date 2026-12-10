import { useCallback, useEffect, useRef, useState } from "react";
import { api, ApiError } from "../lib/api";

/**
 * Tela da cozinha (adicional Mesas e comandas), aberta em /cozinha num tablet, TV ou computador.
 * O aparelho não é usuário: entra com o código de 6 dígitos que o gerente gera em Mesas e comandas.
 */

interface Item { seq: number; descricao: string; qtdMilesimos: number; unidade: string; obs: string | null; preparo: string; canceladoEm: string | null; prontoEm: string | null }
interface Cartao { id: string; comandaId: string; numero: number; nome: string | null; garcom: string | null; criadoEm: string; prontoEm: string | null; itens: Item[] }
interface Pedidos {
	aparelho: { id: string; nome: string; setor: "TUDO" | "COZINHA" | "BAR" };
	loja: string; amareloMin: number; vermelhoMin: number; agora: string;
	pendentes: Cartao[]; prontos: Cartao[];
}

const ATUALIZA_MS = 4000;
const qtd = (m: number, un: string) => (["UN", "CX", "PC"].includes(un) ? (m / 1000).toLocaleString("pt-BR", { maximumFractionDigits: 3 }) : `${(m / 1000).toLocaleString("pt-BR", { maximumFractionDigits: 3 })} ${un.toLowerCase()}`);
const hora = (iso: string) => new Date(iso).toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit" });

/** Aviso sonoro curto (dois bipes). O navegador só deixa tocar depois de um toque na tela. */
function bipe(ctx: AudioContext | null) {
	if (!ctx || ctx.state !== "running") return;
	[0, 0.25].forEach((t) => {
		const o = ctx.createOscillator();
		const g = ctx.createGain();
		o.frequency.value = 880;
		g.gain.setValueAtTime(0.3, ctx.currentTime + t);
		g.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + t + 0.2);
		o.connect(g).connect(ctx.destination);
		o.start(ctx.currentTime + t);
		o.stop(ctx.currentTime + t + 0.2);
	});
}

export default function TelaCozinha() {
	const [dados, setDados] = useState<Pedidos | null>(null);
	const [parear, setParear] = useState(false);
	const [semInternet, setSemInternet] = useState(false);
	const [aviso, setAviso] = useState("");
	const [aba, setAba] = useState<"fila" | "prontos">("fila");
	const [agora, setAgora] = useState(Date.now());
	const [novos, setNovos] = useState<Set<string>>(new Set());
	const [somLigado, setSomLigado] = useState(false);
	const audio = useRef<AudioContext | null>(null);
	const vistos = useRef<Set<string> | null>(null);
	/** Diferença entre o relógio do aparelho e o do servidor (TV com hora errada não bagunça as cores). */
	const desvio = useRef(0);

	const carregar = useCallback(async () => {
		try {
			const r = await api<Pedidos>("/cozinha-tela/pedidos");
			desvio.current = Date.parse(r.agora) - Date.now();
			setSemInternet(false);
			setParear(false);
			setAviso("");
			const ids = r.pendentes.map((c) => c.id);
			if (vistos.current) {
				const chegaram = ids.filter((id) => !vistos.current!.has(id));
				if (chegaram.length) {
					bipe(audio.current);
					setNovos((s) => new Set([...s, ...chegaram]));
					setTimeout(() => setNovos((s) => new Set([...s].filter((id) => !chegaram.includes(id)))), 8000);
				}
			}
			vistos.current = new Set([...(vistos.current ?? []), ...ids]);
			setDados(r);
		} catch (e) {
			if (e instanceof ApiError && e.status === 401) {
				setParear(true);
				setDados(null);
				if (e.message !== "Aparelho não ligado") setAviso(e.message);
			} else if (e instanceof ApiError) setAviso(e.message);
			else setSemInternet(true);
		}
	}, []);

	useEffect(() => {
		void carregar();
		const t = setInterval(() => void carregar(), ATUALIZA_MS);
		const r = setInterval(() => setAgora(Date.now()), 10_000);
		return () => (clearInterval(t), clearInterval(r));
	}, [carregar]);

	// Tela sempre acesa (TV/tablet da cozinha)
	useEffect(() => {
		let trava: { release: () => Promise<void> } | null = null;
		const pedir = () => (navigator as Navigator & { wakeLock?: { request: (t: "screen") => Promise<{ release: () => Promise<void> }> } }).wakeLock?.request("screen").then((w) => (trava = w)).catch(() => null);
		void pedir();
		const volta = () => document.visibilityState === "visible" && void pedir();
		document.addEventListener("visibilitychange", volta);
		return () => (document.removeEventListener("visibilitychange", volta), void trava?.release());
	}, []);

	const ligarSom = () => {
		audio.current ??= new AudioContext();
		void audio.current.resume().then(() => {
			setSomLigado(true);
			bipe(audio.current);
		});
	};

	async function marcar(c: Cartao, seqs: number[], desfazer = false) {
		if (!seqs.length) return;
		// mostra na hora; o servidor confirma na próxima atualização
		setDados((d) => {
			if (!d) return d;
			const quando = desfazer ? null : new Date().toISOString();
			const muda = (x: Cartao) => (x.id === c.id ? { ...x, itens: x.itens.map((i) => (seqs.includes(i.seq) ? { ...i, prontoEm: quando } : i)) } : x);
			const todos = [...d.pendentes, ...d.prontos].map(muda).map((x) => ({ ...x, prontoEm: x.itens.every((i) => i.prontoEm) ? (x.prontoEm ?? quando) : null }));
			return { ...d, pendentes: todos.filter((x) => !x.prontoEm).sort((a, b) => (a.criadoEm < b.criadoEm ? -1 : 1)), prontos: todos.filter((x) => x.prontoEm) };
		});
		try {
			await api("/cozinha-tela/pronto", { body: { comandaId: c.comandaId, seqs, desfazer } });
		} catch (e) {
			setAviso((e as Error).message);
		}
		void carregar();
	}

	if (parear) return <Parear aviso={aviso} onPronto={() => (ligarSom(), void carregar())} />;
	if (!dados) return <div className="grid min-h-screen place-items-center bg-slate-950 text-slate-400">{semInternet ? "Sem internet. Tentando de novo…" : "Carregando…"}</div>;

	const agoraServ = agora + desvio.current;
	const lista = aba === "fila" ? dados.pendentes : dados.prontos;
	const setor = { TUDO: "Cozinha e bar", COZINHA: "Cozinha", BAR: "Bar" }[dados.aparelho.setor];

	return (
		<div className="min-h-screen bg-slate-950 text-white">
			<header className="sticky top-0 z-10 flex flex-wrap items-center gap-3 border-b border-slate-800 bg-slate-950/95 px-4 py-3">
				<div className="mr-auto">
					<div className="text-xl font-bold">{setor}</div>
					<div className="text-xs text-slate-400">{dados.loja} · {dados.aparelho.nome}</div>
				</div>
				<div className="flex rounded-xl bg-slate-800 p-1 text-lg font-semibold">
					<button onClick={() => setAba("fila")} className={`rounded-lg px-4 py-2 ${aba === "fila" ? "bg-white text-slate-900" : "text-slate-300"}`}>
						Na fila ({dados.pendentes.length})
					</button>
					<button onClick={() => setAba("prontos")} className={`rounded-lg px-4 py-2 ${aba === "prontos" ? "bg-white text-slate-900" : "text-slate-300"}`}>
						Prontos ({dados.prontos.length})
					</button>
				</div>
				{!somLigado && (
					<button onClick={ligarSom} className="rounded-xl bg-amber-500 px-4 py-2.5 font-bold text-slate-900">
						🔔 Ligar o som
					</button>
				)}
				<button onClick={() => void document.documentElement.requestFullscreen?.().catch(() => null)} className="rounded-xl px-3 py-2.5 text-slate-300 ring-1 ring-slate-700">
					Tela cheia
				</button>
			</header>

			{semInternet && <div className="bg-red-600 px-4 py-3 text-center text-lg font-bold">SEM INTERNET: pedidos novos não estão chegando</div>}
			{aviso && <div className="bg-amber-500 px-4 py-2 text-center font-semibold text-slate-900">{aviso}</div>}

			<main className="grid gap-3 p-3 sm:grid-cols-2 lg:grid-cols-3 2xl:grid-cols-4">
				{lista.length === 0 && (
					<p className="col-span-full py-24 text-center text-2xl text-slate-500">{aba === "fila" ? "Nenhum pedido na fila." : "Nada pronto nos últimos 30 minutos."}</p>
				)}
				{lista.map((c) => {
					const min = Math.max(0, Math.floor((agoraServ - Date.parse(c.criadoEm)) / 60_000));
					const cor = aba === "prontos" ? "bg-slate-700" : min >= dados.vermelhoMin ? "bg-red-600" : min >= dados.amareloMin ? "bg-amber-500 text-slate-900" : "bg-emerald-600";
					const ativos = c.itens.filter((i) => !i.canceladoEm);
					const tudoCancelado = ativos.length === 0;
					const faltam = c.itens.filter((i) => !i.prontoEm).map((i) => i.seq);
					return (
						<article key={c.id} className={`flex flex-col overflow-hidden rounded-2xl bg-slate-900 ring-2 ${novos.has(c.id) ? "animate-pulse ring-amber-400" : "ring-slate-800"}`}>
							<div className={`flex items-baseline justify-between gap-2 px-4 py-2.5 ${cor}`}>
								<span className="text-2xl font-black">
									Nº {c.numero}
									{c.nome && <span className="ml-2 text-base font-semibold opacity-90">{c.nome}</span>}
								</span>
								<span className="text-right text-xl font-bold tabular-nums">{aba === "prontos" ? `pronto ${hora(c.prontoEm!)}` : `${min} min`}</span>
							</div>
							<div className="flex items-center justify-between px-4 pt-2 text-sm text-slate-400">
								<span>{c.garcom ?? ""}</span>
								<span>{hora(c.criadoEm)}</span>
							</div>
							{tudoCancelado && <div className="mx-4 mt-2 rounded-lg bg-red-600 px-3 py-2 text-center text-lg font-black">PEDIDO CANCELADO</div>}
							<ul className="flex-1 space-y-1 px-2 py-2">
								{c.itens.map((i) => (
									<li key={i.seq}>
										<button
											disabled={aba === "prontos"}
											onClick={() => void marcar(c, [i.seq], !!i.prontoEm)}
											className={`flex w-full items-start gap-3 rounded-xl px-2 py-2 text-left ${aba === "fila" ? "active:bg-slate-700 hover:bg-slate-800" : ""}`}
										>
											<span className={`min-w-[2.5rem] text-2xl font-black tabular-nums ${i.canceladoEm ? "text-red-500 line-through" : ""}`}>{qtd(i.qtdMilesimos, i.unidade)}×</span>
											<span className="min-w-0 flex-1">
												<span className={`block text-xl font-semibold leading-tight ${i.canceladoEm ? "text-red-500 line-through" : i.prontoEm ? "text-slate-500 line-through" : ""}`}>
													{i.descricao}
												</span>
												{i.obs && !i.canceladoEm && <span className="mt-0.5 block rounded bg-amber-400 px-1.5 text-lg font-bold uppercase text-slate-900">{i.obs}</span>}
												{i.canceladoEm && <span className="block text-sm font-bold text-red-400">CANCELADO às {hora(i.canceladoEm)}: não fazer</span>}
												{dados.aparelho.setor === "TUDO" && <span className="text-xs text-slate-500">{i.preparo === "BAR" ? "Bar" : "Cozinha"}</span>}
											</span>
											{i.prontoEm && !i.canceladoEm && <span className="rounded-lg bg-emerald-700 px-2 py-1 text-sm font-bold">PRONTO</span>}
										</button>
									</li>
								))}
							</ul>
							{aba === "fila" ? (
								<button onClick={() => void marcar(c, faltam)} className={`m-2 rounded-xl py-4 text-xl font-black ${tudoCancelado ? "bg-red-600" : "bg-emerald-600 hover:bg-emerald-500"}`}>
									{tudoCancelado ? "OK, VISTO" : "TUDO PRONTO"}
								</button>
							) : (
								<button onClick={() => void marcar(c, c.itens.map((i) => i.seq), true)} className="m-2 rounded-xl py-3 font-bold text-slate-300 ring-1 ring-slate-700 hover:bg-slate-800">
									Desfazer (voltar para a fila)
								</button>
							)}
						</article>
					);
				})}
			</main>
			<footer className="px-4 pb-6 pt-2 text-center text-xs text-slate-600">
				Toque num item para marcar só ele. Atualiza sozinho a cada poucos segundos.{" "}
				<button
					onClick={() => {
						if (!window.confirm("Desligar este aparelho? Para voltar, o gerente gera um código novo.")) return;
						void api("/cozinha-tela/sair", { method: "POST" }).finally(() => setParear(true));
					}}
					className="underline"
				>
					Desligar este aparelho
				</button>
			</footer>
		</div>
	);
}

function Parear({ aviso, onPronto }: { aviso: string; onPronto: () => void }) {
	const [codigo, setCodigo] = useState("");
	const [erro, setErro] = useState(aviso);
	const [ocupado, setOcupado] = useState(false);
	async function enviar(e: React.FormEvent) {
		e.preventDefault();
		setOcupado(true);
		try {
			await api("/cozinha-tela/parear", { body: { codigo: codigo.replace(/\D/g, "") } });
			onPronto();
		} catch (x) {
			setErro((x as Error).message);
		} finally {
			setOcupado(false);
		}
	}
	return (
		<div className="grid min-h-screen place-items-center bg-slate-950 p-4 text-white">
			<form onSubmit={enviar} className="w-full max-w-md space-y-4 rounded-3xl bg-slate-900 p-8 text-center ring-1 ring-slate-800">
				<h1 className="text-3xl font-black">Tela da cozinha</h1>
				<p className="text-slate-400">
					O gerente gera o código em <b className="text-slate-200">Mesas e comandas › Tela da cozinha › Ligar um aparelho</b>. Digite aqui:
				</p>
				<input
					autoFocus
					inputMode="numeric"
					autoComplete="one-time-code"
					maxLength={7}
					value={codigo}
					onChange={(e) => setCodigo(e.target.value)}
					placeholder="000000"
					className="w-full rounded-2xl bg-slate-800 px-4 py-4 text-center text-5xl font-black tracking-[0.3em] tabular-nums outline-none ring-2 ring-slate-700 focus:ring-emerald-500"
				/>
				{erro && <p className="rounded-xl bg-red-600/20 p-3 text-red-300">{erro}</p>}
				<button disabled={ocupado || codigo.replace(/\D/g, "").length !== 6} className="w-full rounded-2xl bg-emerald-600 py-4 text-xl font-bold hover:bg-emerald-500 disabled:opacity-40">
					Ligar este aparelho
				</button>
				<p className="text-xs text-slate-500">Este aparelho só vê os pedidos e marca o que ficou pronto. Ele não vê caixa, vendas nem valores.</p>
			</form>
		</div>
	);
}
