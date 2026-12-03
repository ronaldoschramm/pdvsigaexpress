import { useCallback, useEffect, useState } from "react";
import { api, type Me } from "./lib/api";
import Login from "./pages/Login";
import Pdv from "./pages/Pdv";
import Produtos from "./pages/Produtos";
import Configuracoes from "./pages/Configuracoes";
import { diasParaVencer } from "./pages/CadastroFiscal";
import Operadores from "./pages/Operadores";
import Relatorios from "./pages/Relatorios";
import TrocarOperador from "./components/TrocarOperador";

type Tela = "pdv" | "produtos" | "operadores" | "relatorios" | "config";

export default function App() {
	const [me, setMe] = useState<Me | null | undefined>(undefined);
	const [tela, setTela] = useState<Tela>("pdv");
	const [trocando, setTrocando] = useState(false);

	const carregar = useCallback(() => {
		api<Me>("/auth/me").then(setMe).catch(() => setMe(null));
	}, []);
	useEffect(carregar, [carregar]);

	if (me === undefined) return <div className="grid h-full place-items-center text-slate-500">Carregando…</div>;
	if (me === null) return <Login onEntrou={carregar} />;

	const sair = async () => {
		await api("/auth/logout", { method: "POST" });
		setMe(null);
	};

	return (
		<div className="flex h-full flex-col">
			<header className="flex h-14 shrink-0 items-center gap-4 bg-slate-950 px-4 text-sm text-slate-300">
				<div className="flex items-center gap-2.5">
					<div className="grid size-8 place-items-center rounded-lg bg-emerald-500 font-black text-slate-950">P</div>
					<div className="leading-tight">
						<div className="font-semibold text-white">{me.tenant.nome_fantasia || me.tenant.razao_social}</div>
						<div className="text-[11px] text-slate-500">PDV Express</div>
					</div>
				</div>
				{me.tenant.ambiente === "SANDBOX" && (
					<span className="rounded-full bg-amber-400/15 px-2.5 py-1 text-xs font-semibold text-amber-300 ring-1 ring-amber-400/30">Modo treino · notas fictícias</span>
				)}
				{me.tenant.ambiente === "HOMOLOGACAO" && (
					<span className="rounded-full bg-sky-400/15 px-2.5 py-1 text-xs font-semibold text-sky-300 ring-1 ring-sky-400/30">Homologação · sem valor fiscal</span>
				)}
				<nav className="ml-auto flex rounded-xl bg-white/5 p-1 ring-1 ring-white/10">
					{(
						[
							["pdv", "Caixa", true],
							["produtos", "Produtos", me.user.papel === "GERENTE"],
							["operadores", "Operadores", me.user.papel === "GERENTE"],
							["relatorios", "Relatórios", me.user.papel === "GERENTE"],
							["config", "Configurações", me.user.papel === "GERENTE"],
						] as const
					)
						.filter(([, , ver]) => ver)
						.map(([id, rotulo]) => (
							<button
								key={id}
								onClick={() => setTela(id)}
								className={`rounded-lg px-4 py-1.5 font-medium transition ${tela === id ? "bg-white text-slate-900 shadow" : "text-slate-400 hover:text-white"}`}
							>
								{rotulo}
							</button>
						))}
				</nav>
				<Relogio />
				<div className="flex items-center gap-2.5 border-l border-white/10 pl-4">
					<div className="grid size-8 place-items-center rounded-full bg-slate-800 text-xs font-bold text-slate-200 ring-1 ring-white/10">
						{me.user.nome.split(/\s+/).map((p) => p[0]).slice(0, 2).join("").toUpperCase()}
					</div>
					<div className="leading-tight">
						<div className="font-medium text-white">{me.user.nome}</div>
						<div className="text-[11px] capitalize text-slate-500">{me.user.papel.toLowerCase()}</div>
					</div>
					<button
						className="ml-1 rounded-lg px-2.5 py-1.5 font-medium text-emerald-300 hover:bg-white/5 hover:text-emerald-200"
						onClick={() => setTrocando(true)}
						title="Outra pessoa vai assumir o caixa"
					>
						Trocar operador
					</button>
					<button className="rounded-lg px-2.5 py-1.5 text-slate-400 hover:bg-white/5 hover:text-white" onClick={sair} title="Sair deste aparelho (precisa do e-mail e senha do gerente para entrar de novo)">
						Sair
					</button>
				</div>
			</header>
			{me.user.papel === "GERENTE" && (diasParaVencer(me.tenant.certificado_validade) ?? 999) <= 30 && (
				<button onClick={() => setTela("config")} className="bg-amber-400 px-4 py-2 text-left text-sm font-semibold text-amber-950 hover:bg-amber-300">
					{(diasParaVencer(me.tenant.certificado_validade) ?? 0) < 0
						? "⚠ O certificado digital da loja VENCEU — as NFC-e serão rejeitadas. Clique para enviar o novo."
						: `⚠ O certificado digital da loja vence em ${diasParaVencer(me.tenant.certificado_validade)} dia(s). Clique para enviar o novo.`}
				</button>
			)}
			<main className="min-h-0 flex-1">
				{tela === "pdv" || me.user.papel !== "GERENTE" ? (
					<Pdv key={me.user.id} me={me} />
				) : tela === "produtos" ? (
					<Produtos />
				) : tela === "operadores" ? (
					<Operadores me={me} />
				) : tela === "relatorios" ? (
					<Relatorios me={me} />
				) : (
					<Configuracoes onSalvo={carregar} />
				)}
			</main>
			{trocando && (
				<TrocarOperador
					me={me}
					onFechar={() => setTrocando(false)}
					onTrocou={() => {
						setTrocando(false);
						setTela("pdv");
						carregar();
					}}
				/>
			)}
		</div>
	);
}

function Relogio() {
	const [agora, setAgora] = useState(() => new Date());
	useEffect(() => {
		const t = setInterval(() => setAgora(new Date()), 15_000);
		return () => clearInterval(t);
	}, []);
	return (
		<div className="hidden text-right leading-tight lg:block">
			<div className="font-semibold tabular-nums text-white">{agora.toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit" })}</div>
			<div className="text-[11px] text-slate-500">{agora.toLocaleDateString("pt-BR", { weekday: "short", day: "2-digit", month: "short" })}</div>
		</div>
	);
}
