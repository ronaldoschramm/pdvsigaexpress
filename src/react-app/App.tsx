import { useCallback, useEffect, useState } from "react";
import { api, type Me } from "./lib/api";
import Login from "./pages/Login";
import Pdv from "./pages/Pdv";
import Produtos from "./pages/Produtos";
import Configuracoes from "./pages/Configuracoes";
import { diasParaVencer } from "./pages/CadastroFiscal";

type Tela = "pdv" | "produtos" | "config";

export default function App() {
	const [me, setMe] = useState<Me | null | undefined>(undefined);
	const [tela, setTela] = useState<Tela>("pdv");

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
			<header className="flex items-center gap-4 bg-slate-900 px-4 py-2 text-sm text-slate-200">
				<strong className="text-white">PDV Express</strong>
				<span>{me.tenant.nome_fantasia || me.tenant.razao_social}</span>
				{me.tenant.ambiente === "SANDBOX" && (
					<span className="rounded bg-amber-400 px-2 py-0.5 text-xs font-semibold text-amber-950">MODO TREINO · notas fictícias</span>
				)}
				{me.tenant.ambiente === "HOMOLOGACAO" && (
					<span className="rounded bg-sky-400 px-2 py-0.5 text-xs font-semibold text-sky-950">HOMOLOGAÇÃO · sem valor fiscal</span>
				)}
				<nav className="ml-auto flex gap-1">
					<button className={`rounded px-3 py-1 ${tela === "pdv" ? "bg-slate-700" : "hover:bg-slate-800"}`} onClick={() => setTela("pdv")}>
						Caixa
					</button>
					{me.user.papel === "GERENTE" && (
						<button className={`rounded px-3 py-1 ${tela === "produtos" ? "bg-slate-700" : "hover:bg-slate-800"}`} onClick={() => setTela("produtos")}>
							Produtos
						</button>
					)}
					{me.user.papel === "GERENTE" && (
						<button className={`rounded px-3 py-1 ${tela === "config" ? "bg-slate-700" : "hover:bg-slate-800"}`} onClick={() => setTela("config")}>
							Configurações
						</button>
					)}
				</nav>
				<span>
					{me.user.nome} · {me.user.papel.toLowerCase()}
				</span>
				<button className="rounded px-2 py-1 hover:bg-slate-800" onClick={sair}>
					Sair
				</button>
			</header>
			{me.user.papel === "GERENTE" && (diasParaVencer(me.tenant.certificado_validade) ?? 999) <= 30 && (
				<button onClick={() => setTela("config")} className="bg-amber-300 px-4 py-1.5 text-left text-sm font-medium text-amber-950 hover:bg-amber-200">
					{(diasParaVencer(me.tenant.certificado_validade) ?? 0) < 0
						? "⚠ O certificado digital da loja VENCEU — as NFC-e serão rejeitadas. Clique para enviar o novo."
						: `⚠ O certificado digital da loja vence em ${diasParaVencer(me.tenant.certificado_validade)} dia(s). Clique para enviar o novo.`}
				</button>
			)}
			<main className="min-h-0 flex-1">
				{tela === "pdv" ? <Pdv me={me} /> : tela === "produtos" ? <Produtos /> : <Configuracoes onSalvo={carregar} />}
			</main>
		</div>
	);
}
