import { useEffect, useState } from "react";
import { api, type Me } from "../lib/api";
import { caixaAtual } from "../lib/estado";

interface Usuario { id: string; nome: string; papel: "GERENTE" | "OPERADOR"; ativo?: number }

const iniciais = (n: string) => n.split(/\s+/).map((p) => p[0]).slice(0, 2).join("").toUpperCase();

/** Troca rápida de operador: escolhe a pessoa e digita o PIN (teclado numérico na tela ou no teclado). */
export default function TrocarOperador({ me, onFechar, onTrocou }: { me: Me; onFechar: () => void; onTrocou: () => void }) {
	const [usuarios, setUsuarios] = useState<Usuario[] | null>(null);
	const [escolhido, setEscolhido] = useState<Usuario | null>(null);
	const [pin, setPin] = useState("");
	const [erro, setErro] = useState("");
	const [ocupado, setOcupado] = useState(false);
	const vendaAberta = caixaAtual.vendaAberta;

	useEffect(() => {
		api<{ users: Usuario[] }>("/users")
			.then((r) => setUsuarios(r.users.filter((u) => u.ativo !== 0 && u.id !== me.user.id)))
			.catch((e) => setErro((e as Error).message));
	}, [me.user.id]);

	async function entrar(p = pin) {
		if (!escolhido || p.length < 4 || ocupado) return;
		setOcupado(true);
		setErro("");
		try {
			await api("/auth/pin", { body: { userId: escolhido.id, pin: p } });
			onTrocou();
		} catch (e) {
			setErro((e as Error).message);
			setPin("");
		} finally {
			setOcupado(false);
		}
	}

	useEffect(() => {
		function onKey(e: KeyboardEvent) {
			if (e.key === "Escape") {
				e.preventDefault();
				if (escolhido) {
					setEscolhido(null);
					setPin("");
					setErro("");
				} else onFechar();
				return;
			}
			if (!escolhido || ocupado) return;
			if (/^\d$/.test(e.key)) setPin((p) => (p.length < 6 ? p + e.key : p));
			else if (e.key === "Backspace") setPin((p) => p.slice(0, -1));
			else if (e.key === "Enter") entrar();
			else return;
			e.preventDefault();
		}
		window.addEventListener("keydown", onKey);
		return () => window.removeEventListener("keydown", onKey);
	});

	return (
		<div className="fixed inset-0 z-30 grid place-items-center bg-slate-950/70 p-2 sm:p-4 backdrop-blur">
			<div className="max-h-[calc(100dvh-1rem)] w-full max-w-lg overflow-y-auto rounded-3xl bg-white p-5 shadow-2xl sm:p-6">
				<div className="mb-5 flex items-center">
					<div>
						<h2 className="text-xl font-semibold">{escolhido ? `Olá, ${escolhido.nome.split(" ")[0]}` : "Trocar operador"}</h2>
						<p className="text-sm text-slate-500">{escolhido ? "Digite o seu PIN" : `Agora: ${me.user.nome}. Quem vai assumir o caixa?`}</p>
					</div>
					<button onClick={onFechar} className="ml-auto rounded-lg px-2 py-1 text-slate-400 hover:bg-slate-100" title="Fechar (Esc)">✕</button>
				</div>

				{vendaAberta ? (
					<p className="rounded-xl bg-amber-50 px-4 py-3 text-sm text-amber-900">Há uma venda em andamento. Finalize ou cancele a venda antes de trocar de operador.</p>
				) : !escolhido ? (
					usuarios === null ? (
						<p className="py-6 text-center text-slate-400">Carregando…</p>
					) : usuarios.length === 0 ? (
						<p className="rounded-xl bg-slate-50 px-4 py-3 text-sm text-slate-600">
							Nenhum outro operador cadastrado. {me.user.papel === "GERENTE" ? "Cadastre em Operadores." : "Peça ao gerente para cadastrar."}
						</p>
					) : (
						<div className="grid grid-cols-3 gap-3">
							{usuarios.map((u) => (
								<button
									key={u.id}
									onClick={() => setEscolhido(u)}
									className="flex flex-col items-center gap-2 rounded-2xl p-4 ring-1 ring-slate-200 transition hover:-translate-y-0.5 hover:ring-emerald-400"
								>
									<span className={`grid size-14 place-items-center rounded-full text-lg font-bold ${u.papel === "GERENTE" ? "bg-slate-900 text-white" : "bg-emerald-50 text-emerald-700"}`}>
										{iniciais(u.nome)}
									</span>
									<span className="w-full truncate text-center text-sm font-medium">{u.nome}</span>
									<span className="text-[11px] text-slate-400">{u.papel === "GERENTE" ? "Gerente" : "Operador"}</span>
								</button>
							))}
						</div>
					)
				) : (
					<div className="mx-auto max-w-xs">
						<div className="mb-4 flex justify-center gap-3">
							{Array.from({ length: Math.max(4, pin.length) }).map((_, i) => (
								<span key={i} className={`size-4 rounded-full ${i < pin.length ? "bg-slate-900" : "bg-slate-200"}`} />
							))}
						</div>
						{erro && <p className="mb-3 rounded-xl bg-red-50 px-3 py-2 text-center text-sm text-red-800">{erro}</p>}
						<div className="grid grid-cols-3 gap-2">
							{["1", "2", "3", "4", "5", "6", "7", "8", "9", "⌫", "0", "OK"].map((t) => (
								<button
									key={t}
									disabled={ocupado || (t === "OK" && pin.length < 4)}
									onClick={() => (t === "⌫" ? setPin((p) => p.slice(0, -1)) : t === "OK" ? entrar() : setPin((p) => (p.length < 6 ? p + t : p)))}
									className={`h-14 rounded-2xl text-xl font-semibold transition disabled:opacity-40 ${t === "OK" ? "bg-emerald-600 text-white hover:bg-emerald-500" : "bg-slate-100 hover:bg-slate-200"}`}
								>
									{t === "OK" ? (ocupado ? "…" : "Entrar") : t}
								</button>
							))}
						</div>
						<button onClick={() => { setEscolhido(null); setPin(""); setErro(""); }} className="mt-4 w-full text-sm text-slate-500 hover:text-slate-800">
							← escolher outra pessoa
						</button>
					</div>
				)}
			</div>
		</div>
	);
}
