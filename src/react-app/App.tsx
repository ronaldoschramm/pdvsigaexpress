import { useCallback, useEffect, useRef, useState } from "react";
import MenuEngrenagem from "./components/MenuEngrenagem";
import { LogoSiga, NomeProduto } from "./components/Marca";
import { api, ApiError, type Me } from "./lib/api";
import { kvGet, kvSet, pedirArmazenamentoPersistente } from "./lib/idb";
import Login, { RedefinirSenha } from "./pages/Login";
import { Privacidade, TermosDeUso } from "./pages/Termos";
import Pdv from "./pages/Pdv";
import Produtos from "./pages/Produtos";
import ExportarDados from "./pages/ExportarDados";
import Etiquetas from "./pages/Etiquetas";
import Configuracoes from "./pages/Configuracoes";
import { diasParaVencer } from "./pages/CadastroFiscal";
import Operadores from "./pages/Operadores";
import Relatorios from "./pages/Relatorios";
import Cardapio from "./pages/Cardapio";
import Estoque from "./pages/Estoque";
import Clientes from "./pages/Clientes";
import Orcamentos from "./pages/Orcamentos";
import PlanoAdicionais from "./pages/PlanoAdicionais";
import Painel from "./pages/Painel";
import MenuModulos from "./components/MenuModulos";
import OrdensServico from "./pages/OrdensServico";
import Compras from "./pages/Compras";
import AdminLojas from "./pages/AdminLojas";
import AdminPlanos from "./pages/AdminPlanos";
import PlanoLoja, { AvisoCobranca } from "./pages/PlanoLoja";
import Financeiro from "./pages/Financeiro";
import Notas from "./pages/Notas";
import Comandas from "./pages/Comandas";
import TelaCozinha from "./pages/TelaCozinha";
import TrocarOperador from "./components/TrocarOperador";
import Grupo from "./pages/Grupo";
import Suporte from "./pages/Suporte";
import PerfisFiscais from "./pages/PerfisFiscais";
import TrocarLoja from "./components/TrocarLoja";
import { lerFila, sincronizar } from "./lib/fila";

type Tela = "painel" | "orcamentos" | "os" | "comandas" | "compras" | "pdv" | "produtos" | "estoque" | "clientes" | "operadores" | "relatorios" | "financeiro" | "notas" | "config" | "adicionais" | "lojas" | "planos" | "exportar" | "etiquetas" | "grupo" | "cardapio" | "suporte" | "perfis";

/** Páginas públicas (abrem sem login) e o link de nova senha do e-mail. */
export default function App() {
	const caminho = window.location.pathname;
	const [tokenSenha, setTokenSenha] = useState(() => new URLSearchParams(window.location.search).get("redefinir"));
	if (caminho === "/termos") return <TermosDeUso />;
	if (caminho === "/privacidade") return <Privacidade />;
	if (caminho === "/cozinha") return <TelaCozinha />;
	if (tokenSenha)
		return (
			<RedefinirSenha
				token={tokenSenha}
				onPronto={() => {
					window.history.replaceState(null, "", "/");
					setTokenSenha(null);
				}}
			/>
		);
	return <AppLogado />;
}

function AppLogado() {
	const [me, setMe] = useState<Me | null | undefined>(undefined);
	const [tela, setTela] = useState<Tela>("pdv");
	// Caixa › Últimas vendas › Emitir NF-e: abre o rascunho na tela NF-e
	const [nfeAbrir, setNfeAbrir] = useState<string | null>(null);
	useEffect(() => {
		const abrir = (e: Event) => {
			setNfeAbrir((e as CustomEvent<string>).detail);
			setTela("notas");
		};
		const kardex = () => setTela("relatorios");
		window.addEventListener("abrir-nfe", abrir);
		window.addEventListener("abrir-kardex", kardex);
		return () => {
			window.removeEventListener("abrir-nfe", abrir);
			window.removeEventListener("abrir-kardex", kardex);
		};
	}, []);
	const [trocando, setTrocando] = useState(false);
	const [avisoLoja, setAvisoLoja] = useState<{ erro: boolean; texto: string } | null>(null);
	// F12: trocar operador (em qualquer tela, com alguém logado)
	useEffect(() => {
		const tecla = (e: KeyboardEvent) => {
			if (e.key !== "F12") return;
			e.preventDefault();
			setTrocando(true);
		};
		window.addEventListener("keydown", tecla);
		return () => window.removeEventListener("keydown", tecla);
	}, []);

	const online = useOnline();
	const instalar = useInstalavel();
	const [semCache, setSemCache] = useState(false);

	/**
	 * Sessão: vem do servidor e fica guardada no aparelho. Sem internet, abre com a cópia
	 * guardada (o caixa continua vendendo); só volta para o login se o servidor disser 401.
	 */
	const carregar = useCallback(() => {
		setSemCache(false);
		api<Me>("/auth/me")
			.then((m) => {
				setMe((antes) => {
					// 1ª entrada: gerente no celular abre direto no painel do dia
					if (antes === undefined && m.user.papel === "GERENTE" && window.innerWidth < 768) setTela("painel");
					return m;
				});
				kvSet("me", m);
			})
			.catch(async (e) => {
				if (e instanceof ApiError) {
					await kvSet("me", null);
					return setMe(null);
				}
				const guardado = await kvGet<Me | null>("me");
				if (guardado) setMe(guardado);
				else setSemCache(true);
			});
	}, []);
	useEffect(carregar, [carregar]);
	useEffect(() => {
		pedirArmazenamentoPersistente();
	}, []);
	// Voltou a internet: confirma a sessão com o servidor.
	const estavaOnline = useRef(online);
	useEffect(() => {
		if (online && !estavaOnline.current) carregar();
		estavaOnline.current = online;
	}, [online, carregar]);

	if (semCache && me === undefined)
		return (
			<div className="grid h-full place-items-center p-6 text-center">
				<div>
					<p className="text-lg font-semibold">Sem internet</p>
					<p className="mt-1 text-sm text-slate-500">Este aparelho ainda não entrou no PDV. Conecte-se uma vez para fazer o login; depois ele funciona mesmo offline.</p>
					<button onClick={carregar} className="mt-4 rounded-xl bg-slate-900 px-4 py-2 font-semibold text-white">Tentar de novo</button>
				</div>
			</div>
		);
	if (me === undefined) return <div className="grid h-full place-items-center text-slate-500">Carregando…</div>;
	if (me === null) return <Login onEntrou={carregar} />;

	const gerente = me.user.papel === "GERENTE";
	const temNotas = gerente && !!me.modulos?.includes("NOTAS");

	/**
	 * Troca de loja do grupo. Antes, manda as vendas guardadas neste aparelho para a loja atual:
	 * com venda pendente (sem internet) a troca espera, para nenhuma venda ir para a loja errada.
	 */
	const trocarLoja = async (tenantId: string) => {
		setAvisoLoja(null);
		try {
			if ((await lerFila(me.tenant.id)).length) {
				const r = await sincronizar(me.tenant.id);
				if (r.pendentes) {
					setAvisoLoja({ erro: true, texto: `Há ${r.pendentes} venda(s) desta loja ainda não enviada(s) (sem internet?). Espere enviar antes de trocar de loja.` });
					return;
				}
			}
			await api("/grupo/entrar", { body: { tenantId } });
			const nome = me.grupo?.lojas?.find((l) => l.id === tenantId)?.nome ?? "outra loja";
			await kvSet("me", null);
			setMe(undefined);
			// a outra loja pode não ter o mesmo adicional aberto agora: volta para uma tela que toda loja tem
			setTela((t) => (["grupo", "painel", "relatorios", "produtos", "estoque", "pdv"] as Tela[]).includes(t) ? t : "painel");
			carregar();
			setAvisoLoja({ erro: false, texto: `Você está na loja ${nome}.` });
		} catch (e) {
			setAvisoLoja({ erro: true, texto: (e as Error).message });
		}
	};

	const sair = async () => {
		await api("/auth/logout", { method: "POST" }).catch(() => undefined);
		await kvSet("me", null);
		setMe(null);
	};

	return (
		<div className="flex h-full flex-col">
			<header className="flex shrink-0 flex-wrap items-center gap-x-3 gap-y-2 bg-slate-950 px-3 py-2 text-sm text-slate-300 lg:h-14 lg:flex-nowrap lg:gap-4 lg:px-4 lg:py-0">
				<div className="flex min-w-0 items-center gap-2.5 lg:shrink-0">
					<LogoSiga className="size-8" />
					<div className="min-w-0 leading-tight">
						<NomeProduto escuro className="text-[15px]" />
						{me.grupo?.lojas && me.grupo.lojas.length > 1 ? (
							<TrocarLoja me={me} onTrocar={trocarLoja} />
						) : (
							<div className="hidden max-w-[40vw] truncate text-[11px] text-slate-500 sm:block lg:max-w-[16rem]">{me.tenant.nome_fantasia || me.tenant.razao_social}</div>
						)}
					</div>
				</div>
				{me.tenant.ambiente === "SANDBOX" && (
					<span className="rounded-full bg-amber-400/15 px-2.5 py-1 text-xs font-semibold text-amber-300 ring-1 ring-amber-400/30">Treino<span className="hidden sm:inline lg:hidden xl:inline"> · notas fictícias</span></span>
				)}
				{me.tenant.ambiente === "HOMOLOGACAO" && (
					<span className="rounded-full bg-sky-400/15 px-2.5 py-1 text-xs font-semibold text-sky-300 ring-1 ring-sky-400/30">Homologação<span className="hidden sm:inline lg:hidden xl:inline"> · sem valor fiscal</span></span>
				)}
				<nav className="order-last flex w-full overflow-x-auto rounded-xl [scrollbar-width:none] bg-white/5 p-1 ring-1 ring-white/10 lg:order-none lg:ml-auto lg:w-auto">
					{(
						[
							["painel", "Painel", me.user.papel === "GERENTE"],
							["pdv", "Caixa", true],
							["produtos", "Produtos", me.user.papel === "GERENTE"],
							["estoque", "Estoque", me.user.papel === "GERENTE"],
							["clientes", "Clientes", me.user.papel === "GERENTE" && !temNotas],
							["relatorios", "Relatórios", me.user.papel === "GERENTE"],
							["grupo", "Rede", !!me.grupo?.dono && (me.grupo.lojas?.length ?? 0) > 1],
							["lojas", "Lojas", me.user.papel === "GERENTE" && !!me.user.admin],
							["planos", "Planos", me.user.papel === "GERENTE" && !!me.user.admin],
						] as const
					)
						.filter(([, , ver]) => ver)
						.map(([id, rotulo]) => (
							<button
								key={id}
								onClick={() => setTela(id)}
								className={`flex-1 whitespace-nowrap rounded-lg px-3 py-2 font-medium transition lg:flex-none lg:px-4 lg:py-1.5 ${tela === id ? "bg-white text-slate-900 shadow" : "text-slate-400 hover:text-white"}`}
							>
								{rotulo}
							</button>
						))}
					<MenuModulos
						itens={[
							...(gerente && me.modulos?.includes("FINANCEIRO") ? [{ id: "financeiro", rotulo: "Financeiro", ativo: tela === "financeiro", onClick: () => setTela("financeiro") }] : []),
							...(temNotas
								? [{
										id: "faturamento",
										rotulo: "Faturamento",
										filhos: [
											{ id: "notas", rotulo: "Notas fiscais (NF-e e NFS-e)", ativo: tela === "notas", onClick: () => setTela("notas") },
											{ id: "clientes", rotulo: "Clientes", ativo: tela === "clientes", onClick: () => setTela("clientes") },
										],
									}]
								: []),
							...(me.modulos?.includes("OS") ? [{ id: "os", rotulo: "Ordem de serviço", ativo: tela === "os", onClick: () => setTela("os") }] : []),
							...(me.modulos?.includes("ORCAMENTOS") ? [{ id: "orcamentos", rotulo: "Orçamentos", ativo: tela === "orcamentos", onClick: () => setTela("orcamentos") }] : []),
							...(me.modulos?.includes("COMANDAS") ? [{ id: "comandas", rotulo: "Mesas e comandas", ativo: tela === "comandas", onClick: () => setTela("comandas") }] : []),
							...(gerente && me.modulos?.includes("CARDAPIO") ? [{ id: "cardapio", rotulo: "Cardápio digital", ativo: tela === "cardapio", onClick: () => setTela("cardapio") }] : []),
							...(me.modulos?.includes("COMPRAS") ? [{ id: "compras", rotulo: "Compras", ativo: tela === "compras", onClick: () => setTela("compras") }] : []),
						]}
						rodape={gerente ? { rotulo: "Conhecer e contratar adicionais", onClick: () => setTela("adicionais") } : undefined}
					/>
				</nav>
				<div className="hidden md:block">
					<Relogio />
				</div>
				<div className="ml-auto flex items-center gap-1.5 sm:gap-2.5 lg:ml-0 lg:border-l lg:border-white/10 lg:pl-4">
					<div className="hidden size-8 place-items-center rounded-full bg-slate-800 text-xs font-bold text-slate-200 ring-1 ring-white/10 sm:grid">
						{me.user.nome.split(/\s+/).map((p) => p[0]).slice(0, 2).join("").toUpperCase()}
					</div>
					<div className="hidden leading-tight sm:block">
						<div className="font-medium text-white">{me.user.nome}</div>
						<div className="text-[11px] capitalize text-slate-500">{me.user.papel.toLowerCase()}</div>
					</div>
					<MenuEngrenagem
						ativo={tela === "operadores" || tela === "config" || tela === "adicionais" || tela === "exportar" || tela === "etiquetas" || tela === "grupo" || tela === "suporte" || tela === "perfis"}
						itens={[
							...(me.user.papel === "GERENTE" ? [{ rotulo: "Operadores", ativo: tela === "operadores", onClick: () => setTela("operadores") }] : []),
							{ rotulo: "Trocar operador (F12)", dica: "Outra pessoa vai assumir o caixa. Atalho: F12", destaque: true, onClick: () => setTrocando(true) },
							...(instalar ? [{ rotulo: "Instalar app", dica: "Instala o PDV como aplicativo neste computador (abre em janela própria e funciona sem internet)", onClick: instalar }] : []),
							...(me.user.papel === "GERENTE" ? [{ rotulo: "Plano e adicionais", ativo: tela === "adicionais", onClick: () => setTela("adicionais") }] : []),
							...(me.user.papel === "GERENTE" ? [{ rotulo: "Filiais e grupo de lojas", dica: "Juntar lojas num grupo (grátis): trocar de loja sem novo login e ver a rede somada", ativo: tela === "grupo", onClick: () => setTela("grupo") }] : []),
							...(me.user.papel === "GERENTE" ? [{ rotulo: "Etiquetas", dica: "Etiquetas de gôndola e de código de barras", ativo: tela === "etiquetas", onClick: () => setTela("etiquetas") }] : []),
							...(me.user.papel === "GERENTE" ? [{ rotulo: "Exportar dados", dica: "Planilhas para o Excel e \"baixar todos os meus dados\" (.zip)", ativo: tela === "exportar", onClick: () => setTela("exportar") }] : []),
							...(me.user.papel === "GERENTE" ? [{ rotulo: "Perfis fiscais", dica: "CFOP, CSOSN/CST, origem e PIS/COFINS que os produtos usam", ativo: tela === "perfis", onClick: () => setTela("perfis") }] : []),
							...(me.user.papel === "GERENTE" ? [{ rotulo: "Configurações", ativo: tela === "config", onClick: () => setTela("config") }] : []),
							{ rotulo: "Suporte técnico", dica: "Abrir um chamado e acompanhar a resposta da Sigacerto (com número de atendimento)", ativo: tela === "suporte", onClick: () => setTela("suporte") },
						]}
					/>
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
			{!online && (
				<div className="bg-slate-800 px-4 py-1.5 text-center text-sm text-slate-100">
					<b>Sem internet.</b> Pode continuar vendendo: as vendas ficam guardadas neste aparelho e são enviadas sozinhas quando a conexão voltar.
				</div>
			)}
			{me.user.papel === "GERENTE" && !me.cobranca?.bloqueado && me.cobranca && (me.cobranca.estado === "ATRASADA" || (me.cobranca.estado === "TESTE" && (me.cobranca.diasTeste ?? 99) <= 5)) && (
				<button onClick={() => setTela("adicionais")} className={`px-4 py-1.5 text-center text-sm ${me.cobranca.estado === "ATRASADA" ? "bg-amber-400 text-amber-950" : "bg-sky-600 text-white"}`}>
					{me.cobranca.estado === "ATRASADA" ? (
						<>
							<b>Mensalidade vencida.</b> Pague para o PDV não ser bloqueado. Toque aqui.
						</>
					) : (
						<>
							<b>Teste grátis: {me.cobranca.diasTeste === 1 ? "último dia" : `faltam ${me.cobranca.diasTeste} dias`}.</b> Toque aqui para escolher seu plano.
						</>
					)}
				</button>
			)}
			{avisoLoja && (
				<div className={`px-4 py-2 text-center text-sm ${avisoLoja.erro ? "bg-red-600 text-white" : "bg-emerald-600 text-white"}`}>
					{avisoLoja.texto}
					<button className="ml-3 underline" onClick={() => setAvisoLoja(null)}>
						fechar
					</button>
				</div>
			)}
			<main key={me.tenant.id} className="min-h-0 flex-1">
				{me.cobranca?.bloqueado && !((tela === "lojas" || tela === "planos") && me.user.admin) ? (
					me.user.papel === "GERENTE" ? (
						<div className="h-full overflow-auto p-2 sm:p-4">
							<div className="mx-auto max-w-3xl space-y-3">
								<h1 className="text-2xl font-bold">Regularize para continuar vendendo</h1>
								<PlanoLoja onMudou={carregar} />
							</div>
						</div>
					) : (
						<div className="grid h-full place-items-center p-6 text-center">
							<div className="max-w-md space-y-3">
								<p className="text-xl font-semibold">PDV bloqueado</p>
								<AvisoCobranca c={me.cobranca} />
								<p className="text-sm text-slate-500">Peça ao gerente para entrar e regularizar em engrenagem › Plano e adicionais.</p>
							</div>
						</div>
					)
				) : tela === "painel" && me.user.papel === "GERENTE" ? (
					<Painel me={me} onIr={setTela} />
				) : tela === "pdv" || (me.user.papel !== "GERENTE" && !(["orcamentos", "comandas", "os", "compras"] as Tela[]).includes(tela)) ? (
					<Pdv key={me.user.id} me={me} />
				) : tela === "produtos" ? (
					<Produtos modoCadastro={me.cadastroModo ?? "PROPRIO"} />
				) : tela === "estoque" ? (
					<Estoque grupo={!!me.grupo} temNotas={!!me.modulos?.includes("NOTAS")} />
				) : tela === "cardapio" && me.modulos?.includes("CARDAPIO") ? (
					<Cardapio />
				) : tela === "orcamentos" && me.modulos?.includes("ORCAMENTOS") ? (
					<Orcamentos me={me} />
				) : tela === "clientes" ? (
					<Clientes me={me} />
				) : tela === "operadores" ? (
					<Operadores me={me} />
				) : tela === "relatorios" ? (
					<Relatorios me={me} />
				) : tela === "financeiro" && me.modulos?.includes("FINANCEIRO") ? (
					<Financeiro />
				) : tela === "comandas" && me.modulos?.includes("COMANDAS") ? (
					<Comandas me={me} />
				) : tela === "compras" && me.modulos?.includes("COMPRAS") ? (
					<Compras me={me} />
				) : tela === "os" && me.modulos?.includes("OS") ? (
					<OrdensServico me={me} />
				) : tela === "notas" && me.modulos?.includes("NOTAS") ? (
					<Notas key={nfeAbrir ?? ""} abrir={nfeAbrir} temFinanceiro={!!me.modulos?.includes("FINANCEIRO")} />
				) : tela === "suporte" ? (
					<Suporte me={me} />
				) : tela === "perfis" && me.user.papel === "GERENTE" ? (
					<PerfisFiscais />
				) : tela === "etiquetas" ? (
					<Etiquetas me={me} />
				) : tela === "exportar" ? (
					<ExportarDados me={me} />
				) : tela === "adicionais" ? (
					<PlanoAdicionais onMudou={carregar} />
				) : tela === "grupo" && me.user.papel === "GERENTE" ? (
					<Grupo me={me} onTrocarLoja={trocarLoja} onMudou={carregar} />
				) : tela === "lojas" && me.user.admin ? (
					<AdminLojas />
				) : tela === "planos" && me.user.admin ? (
					<AdminPlanos />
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

function useOnline() {
	const [online, setOnline] = useState(() => navigator.onLine);
	useEffect(() => {
		const on = () => setOnline(true);
		const off = () => setOnline(false);
		window.addEventListener("online", on);
		window.addEventListener("offline", off);
		return () => {
			window.removeEventListener("online", on);
			window.removeEventListener("offline", off);
		};
	}, []);
	return online;
}

interface PromptInstalacao extends Event { prompt: () => Promise<void>; userChoice: Promise<{ outcome: string }> }

/** Botão "Instalar app": aparece quando o navegador oferece a instalação (Chrome/Edge). */
function useInstalavel() {
	const [evento, setEvento] = useState<PromptInstalacao | null>(null);
	useEffect(() => {
		const pegar = (e: Event) => {
			e.preventDefault();
			setEvento(e as PromptInstalacao);
		};
		const instalado = () => setEvento(null);
		window.addEventListener("beforeinstallprompt", pegar);
		window.addEventListener("appinstalled", instalado);
		return () => {
			window.removeEventListener("beforeinstallprompt", pegar);
			window.removeEventListener("appinstalled", instalado);
		};
	}, []);
	if (!evento) return null;
	return async () => {
		await evento.prompt();
		await evento.userChoice;
		setEvento(null);
	};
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
