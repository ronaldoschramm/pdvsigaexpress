import { useCallback, useEffect, useState } from "react";
import { api, brl, type Me } from "../lib/api";

/**
 * Filiais › grupo de lojas (grátis). Cada filial é uma loja completa, com plano, adicionais e cadastro próprios;
 * o grupo liga as lojas para o gerente da matriz trocar de loja sem novo login e ver o painel somado.
 */

interface Loja {
	id: string; nome: string; razao_social: string; cnpj: string; uf: string; plano: string; cobranca: string; ativo: number; matriz: number;
	cadastro_modo: "PROPRIO" | "RECEBE" | "MISTO"; produtos_da_matriz: number; produtos_proprios: number;
}
const MODO_CAD = {
	PROPRIO: { rot: "Próprio", dica: "A loja cuida dos próprios produtos (padrão)." },
	RECEBE: { rot: "Recebe da matriz", dica: "A matriz cadastra e a loja recebe; a loja não cria nem altera produtos." },
	MISTO: { rot: "Misto", dica: "Recebe da matriz, mas pode mudar o preço e ter produtos só dela." },
} as const;
interface Situacao {
	grupo: { nome: string; matrizId: string; matrizNome: string } | null;
	podeCriar?: boolean;
	dono?: boolean;
	lojaAtual?: string;
	lojas?: Loja[];
}
interface LojaPainel {
	id: string; nome: string; matriz: boolean; plano: string; vendas: number; total: number; descontos: number; canceladas: number; caixasAbertos: number;
	fiado: { clientes: number; total: number }; porForma: { forma: string; total: number }[];
}
interface Painel {
	de: string; ate: string; grupo: string; lojas: LojaPainel[];
	porDia: { tenant_id: string; dia: string; total: number }[];
	produtos: { descricao: string; unidade: string; qtd_milesimos: number; total: number; lojas: number }[];
}

const campo = "w-full rounded-lg bg-white px-3 py-2 ring-1 ring-slate-200 focus:outline-none focus:ring-2 focus:ring-emerald-500";
const botao = "rounded-lg bg-slate-900 px-4 py-2 font-semibold text-white hover:bg-slate-700 disabled:opacity-50";
const botaoClaro = "rounded-lg bg-white px-3 py-1.5 text-sm font-semibold text-slate-700 ring-1 ring-slate-200 hover:bg-slate-50 disabled:opacity-50";
const FORMA: Record<string, string> = { DINHEIRO: "Dinheiro", PIX: "Pix", CREDITO: "Crédito", DEBITO: "Débito", FIADO: "Fiado", VALE: "Vale" };
const PLANO: Record<string, string> = { GRATIS: "Grátis", BASICO: "MEI Básico", ESSENCIAL: "MEI Essencial", COMPLETO: "Loja Completa", PRATA: "Loja PRO" };
const cnpjFmt = (c: string) => c.replace(/^(\d{2})(\d{3})(\d{3})(\d{4})(\d{2})$/, "$1.$2.$3/$4-$5");
const hojeLocal = () => new Date(Date.now() - 3 * 3600e3).toISOString().slice(0, 10);
const somaDias = (d: string, n: number) => new Date(Date.parse(`${d}T12:00:00Z`) + n * 864e5).toISOString().slice(0, 10);
const fmtQtd = (m: number, un: string) => (un === "UN" || un === "CX" || un === "PC" ? String(Math.round(m / 1000)) : (m / 1000).toFixed(3).replace(".", ","));

export default function Grupo({ me, onTrocarLoja, onMudou }: { me: Me; onTrocarLoja: (id: string) => void; onMudou: () => void }) {
	const [s, setS] = useState<Situacao | null>(null);
	const [msg, setMsg] = useState<{ ok: boolean; texto: string } | null>(null);
	const [aba, setAba] = useState<"painel" | "lojas">("painel");

	const carregar = useCallback(() => {
		api<Situacao>("/grupo")
			.then(setS)
			.catch((e) => setMsg({ ok: false, texto: (e as Error).message }));
	}, []);
	useEffect(carregar, [carregar]);

	const mudou = (texto: string) => {
		setMsg({ ok: true, texto });
		carregar();
		onMudou();
	};

	if (!s) return <p className="p-6 text-slate-500">{msg?.texto ?? "Carregando…"}</p>;

	return (
		<div className="h-full overflow-auto p-2 sm:p-4">
			<div className="mx-auto max-w-6xl space-y-4">
				<div>
					<h1 className="text-2xl font-bold">{s.grupo ? s.grupo.nome : "Filiais e grupo de lojas"}</h1>
					<p className="text-sm text-slate-500">
						{s.grupo
							? s.dono
								? "Você é o gerente da matriz: troca de loja sem novo login e vê a rede somada. Cada loja tem seu plano, adicionais e cadastro próprios."
								: `Esta loja faz parte do grupo da matriz ${s.grupo.matrizNome}.`
							: "Tem mais de uma loja? Junte as lojas num grupo, sem custo: cada uma continua com o próprio CNPJ, plano e cadastro."}
					</p>
				</div>
				{msg && <p className={`whitespace-pre-line rounded-lg px-3 py-2 text-sm ${msg.ok ? "bg-emerald-50 text-emerald-800" : "bg-red-50 text-red-700"}`}>{msg.texto}</p>}

				{!s.grupo ? (
					<SemGrupo podeCriar={!!s.podeCriar} onMsg={setMsg} onPronto={mudou} />
				) : !s.dono ? (
					<GrupoFilial s={s} onMsg={setMsg} onPronto={mudou} />
				) : (
					<>
						<div className="flex gap-1 rounded-xl bg-slate-100 p-1 text-sm font-medium sm:w-fit">
							{(
								[
									["painel", "Painel da rede"],
									["lojas", `Lojas (${s.lojas?.length ?? 0})`],
								] as const
							).map(([id, rot]) => (
								<button key={id} onClick={() => setAba(id)} className={`flex-1 whitespace-nowrap rounded-lg px-4 py-1.5 ${aba === id ? "bg-white shadow" : "text-slate-500 hover:text-slate-800"}`}>
									{rot}
								</button>
							))}
						</div>
						{aba === "painel" ? (
							<PainelRede atual={me.tenant.id} onEntrar={onTrocarLoja} />
						) : (
							<LojasDono s={s} atual={me.tenant.id} onEntrar={onTrocarLoja} onMsg={setMsg} onPronto={mudou} />
						)}
					</>
				)}
			</div>
		</div>
	);
}

type Msg = (m: { ok: boolean; texto: string } | null) => void;

function SemGrupo({ podeCriar, onMsg, onPronto }: { podeCriar: boolean; onMsg: Msg; onPronto: (t: string) => void }) {
	const [nome, setNome] = useState("");
	const [codigo, setCodigo] = useState("");
	const [ocupado, setOcupado] = useState(false);
	const enviar = async (fn: () => Promise<unknown>, ok: string) => {
		setOcupado(true);
		onMsg(null);
		try {
			await fn();
			onPronto(ok);
		} catch (e) {
			onMsg({ ok: false, texto: (e as Error).message });
		} finally {
			setOcupado(false);
		}
	};
	return (
		<div className="grid gap-4 md:grid-cols-2">
			<div className="space-y-3 rounded-2xl bg-white p-4 ring-1 ring-slate-200">
				<h2 className="font-semibold">Esta é a loja principal (matriz)</h2>
				<p className="text-sm text-slate-600">
					Crie o grupo com esta loja como matriz. Depois você cadastra as filiais (cada uma com o próprio CNPJ) ou convida uma loja que já usa o PDV.
				</p>
				<ul className="list-disc space-y-0.5 pl-5 text-sm text-slate-600">
					<li>Grupo grátis: cada loja paga só o próprio plano.</li>
					<li>Troca de loja com um clique, sem sair e entrar de novo.</li>
					<li>Painel da rede: vendas, formas de pagamento e mais vendidos de todas as lojas.</li>
				</ul>
				{podeCriar ? (
					<form
						className="flex gap-2"
						onSubmit={(e) => {
							e.preventDefault();
							enviar(() => api("/grupo", { body: { nome } }), "Grupo criado. Agora cadastre as filiais na aba Lojas.");
						}}
					>
						<input className={campo} placeholder="Nome do grupo (ex.: Rede Silva)" value={nome} onChange={(e) => setNome(e.target.value)} maxLength={60} required />
						<button className={botao} disabled={ocupado || nome.trim().length < 2}>
							Criar grupo
						</button>
					</form>
				) : (
					<p className="text-sm text-amber-700">Para criar o grupo, entre com o e-mail do gerente desta loja.</p>
				)}
			</div>
			<div className="space-y-3 rounded-2xl bg-white p-4 ring-1 ring-slate-200">
				<h2 className="font-semibold">Esta loja é uma filial</h2>
				<p className="text-sm text-slate-600">
					Peça à matriz o código de convite (engrenagem › Filiais e grupo de lojas › Lojas › Convidar loja) e digite aqui. Esta loja continua com o seu plano, seus produtos e seus operadores;
					o gerente da matriz passa a poder entrar nela e ver as vendas no painel da rede.
				</p>
				<form
					className="flex gap-2"
					onSubmit={(e) => {
						e.preventDefault();
						enviar(() => api("/grupo/aceitar", { body: { codigo } }), "Pronto: esta loja entrou no grupo.");
					}}
				>
					<input className={`${campo} font-mono uppercase tracking-widest`} placeholder="XXXX-XXXX" value={codigo} onChange={(e) => setCodigo(e.target.value)} maxLength={12} required />
					<button className={botao} disabled={ocupado || codigo.replace(/[^a-z0-9]/gi, "").length < 8}>
						Entrar no grupo
					</button>
				</form>
			</div>
		</div>
	);
}

function GrupoFilial({ s, onMsg, onPronto }: { s: Situacao; onMsg: Msg; onPronto: (t: string) => void }) {
	const [confirmar, setConfirmar] = useState(false);
	const sair = async () => {
		onMsg(null);
		try {
			await api("/grupo/sair", { method: "POST" });
			onPronto("Esta loja saiu do grupo. O gerente da matriz não entra mais nela.");
		} catch (e) {
			onMsg({ ok: false, texto: (e as Error).message });
		}
	};
	return (
		<div className="space-y-3 rounded-2xl bg-white p-4 ring-1 ring-slate-200">
			<p className="text-sm text-slate-600">
				O gerente da matriz <b>{s.grupo?.matrizNome}</b> pode entrar nesta loja e vê as vendas dela no painel da rede. O plano, os adicionais, os produtos, os clientes e os operadores
				desta loja continuam só dela.
			</p>
			{!confirmar ? (
				<button className={botaoClaro} onClick={() => setConfirmar(true)}>
					Sair do grupo
				</button>
			) : (
				<div className="flex flex-wrap items-center gap-2 rounded-lg bg-red-50 p-3 text-sm text-red-800">
					<span>A matriz perde o acesso a esta loja e ela some do painel da rede. Confirmar?</span>
					<button className="rounded-lg bg-red-600 px-3 py-1.5 font-semibold text-white" onClick={sair}>
						Sim, sair do grupo
					</button>
					<button className={botaoClaro} onClick={() => setConfirmar(false)}>
						Cancelar
					</button>
				</div>
			)}
		</div>
	);
}

function LojasDono({ s, atual, onEntrar, onMsg, onPronto }: { s: Situacao; atual: string; onEntrar: (id: string) => void; onMsg: Msg; onPronto: (t: string) => void }) {
	const [nova, setNova] = useState(false);
	const [f, setF] = useState({ cnpj: "", razaoSocial: "", nomeFantasia: "", uf: "SP", regime: "SIMPLES" });
	const [convite, setConvite] = useState<{ codigo: string; expiraEm: string } | null>(null);
	const [remover, setRemover] = useState<string | null>(null);
	const [ocupado, setOcupado] = useState(false);
	const lojas = s.lojas ?? [];
	const so = lojas.length <= 1;

	/** Resultado do envio do cadastro (vira a mensagem da tela). */
	let resumo = "";
	const mostrarEnvio = (nome: string, modo: Loja["cadastro_modo"]) => (r: { envio: { criados: number; atualizados: number; conflitos: string[] } | null }) => {
		if (!r.envio) return;
		resumo = `${nome} (${MODO_CAD[modo].rot.toLowerCase()}): ${r.envio.criados} produto(s) criado(s) e ${r.envio.atualizados} atualizado(s) com o cadastro da matriz.`;
		if (r.envio.conflitos.length)
			resumo += `\nNão deu para ligar ${r.envio.conflitos.length} produto(s) porque o código de barras ou o código interno já é de outro produto da loja: ${r.envio.conflitos.slice(0, 5).join(", ")}${r.envio.conflitos.length > 5 ? "…" : ""}.`;
	};
	const fazer = async (fn: () => Promise<unknown>, ok: string) => {
		setOcupado(true);
		onMsg(null);
		resumo = "";
		try {
			await fn();
			onPronto(resumo || ok);
			return true;
		} catch (e) {
			onMsg({ ok: false, texto: (e as Error).message });
			return false;
		} finally {
			setOcupado(false);
		}
	};

	return (
		<div className="space-y-4">
			<div className="overflow-hidden rounded-2xl bg-white ring-1 ring-slate-200">
				<table className="w-full text-sm">
					<thead className="bg-slate-50 text-left text-xs uppercase tracking-wide text-slate-500">
						<tr>
							<th className="px-3 py-2">Loja</th>
							<th className="hidden px-3 py-2 sm:table-cell">CNPJ</th>
							<th className="px-3 py-2">Plano</th>
							<th className="px-3 py-2">Cadastro de produtos</th>
							<th className="px-3 py-2 text-right" />
						</tr>
					</thead>
					<tbody>
						{lojas.map((l) => (
							<tr key={l.id} className="border-t border-slate-100">
								<td className="px-3 py-2">
									<div className="font-medium">
										{l.nome} {l.matriz ? <span className="ml-1 rounded-full bg-slate-900 px-2 py-0.5 text-[10px] font-bold text-white">MATRIZ</span> : null}
										{l.id === atual && <span className="ml-1 rounded-full bg-emerald-100 px-2 py-0.5 text-[10px] font-bold text-emerald-800">VOCÊ ESTÁ AQUI</span>}
										{!l.ativo && <span className="ml-1 rounded-full bg-red-100 px-2 py-0.5 text-[10px] font-bold text-red-700">DESATIVADA</span>}
									</div>
									<div className="text-xs text-slate-500">{l.razao_social} · {l.uf}</div>
								</td>
								<td className="hidden px-3 py-2 font-mono text-xs sm:table-cell">{cnpjFmt(l.cnpj)}</td>
								<td className="px-3 py-2">{PLANO[l.plano] ?? l.plano}</td>
								<td className="px-3 py-2">
									{l.matriz ? (
										<span className="text-xs text-slate-500">envia para as filiais</span>
									) : (
										<div className="space-y-1">
											<select
												value={l.cadastro_modo}
												disabled={ocupado}
												title={MODO_CAD[l.cadastro_modo].dica}
												className="rounded-lg bg-white px-2 py-1 text-sm ring-1 ring-slate-200"
												onChange={(e) => {
													const modo = e.target.value as Loja["cadastro_modo"];
													fazer(
														() => api<{ envio: { criados: number; atualizados: number; conflitos: string[] } | null }>(`/grupo/lojas/${l.id}/cadastro`, { method: "PUT", body: { modo } }).then(mostrarEnvio(l.nome, modo)),
														`${l.nome}: cadastro ${MODO_CAD[modo].rot.toLowerCase()}.`,
													);
												}}
											>
												{(Object.keys(MODO_CAD) as Loja["cadastro_modo"][]).map((m) => (
													<option key={m} value={m}>
														{MODO_CAD[m].rot}
													</option>
												))}
											</select>
											<div className="text-[11px] text-slate-500">
												{l.produtos_da_matriz} da matriz · {l.produtos_proprios} próprio(s)
												{l.cadastro_modo !== "PROPRIO" && (
													<button
														className="ml-2 font-semibold text-emerald-700 underline"
														disabled={ocupado}
														onClick={() => fazer(() => api<{ envio: { criados: number; atualizados: number; conflitos: string[] } }>(`/grupo/lojas/${l.id}/enviar`, { method: "POST" }).then(mostrarEnvio(l.nome, l.cadastro_modo)), "")}
													>
														enviar agora
													</button>
												)}
											</div>
										</div>
									)}
								</td>
								<td className="px-3 py-2 text-right">
									<div className="flex flex-wrap justify-end gap-1.5">
										{l.id !== atual && !!l.ativo && (
											<button className={botaoClaro} onClick={() => onEntrar(l.id)}>
												Entrar
											</button>
										)}
										{!l.matriz && l.id !== atual && (
											<button className={`${botaoClaro} text-red-700`} onClick={() => setRemover(l.id)}>
												Tirar do grupo
											</button>
										)}
									</div>
									{remover === l.id && (
										<div className="mt-2 rounded-lg bg-red-50 p-2 text-left text-xs text-red-800">
											{l.nome} sai do grupo e some do painel da rede; você não entra mais nela. A loja continua funcionando com o gerente dela.
											<div className="mt-1.5 flex gap-1.5">
												<button
													className="rounded-lg bg-red-600 px-3 py-1 font-semibold text-white"
													disabled={ocupado}
													onClick={() => fazer(() => api("/grupo/remover", { body: { tenantId: l.id } }), `${l.nome} saiu do grupo.`).then(() => setRemover(null))}
												>
													Confirmar
												</button>
												<button className={botaoClaro} onClick={() => setRemover(null)}>
													Cancelar
												</button>
											</div>
										</div>
									)}
								</td>
							</tr>
						))}
					</tbody>
				</table>
			</div>

			<div className="grid gap-4 md:grid-cols-2">
				<div className="space-y-3 rounded-2xl bg-white p-4 ring-1 ring-slate-200">
					<h2 className="font-semibold">Nova filial</h2>
					<p className="text-sm text-slate-600">
						Para uma loja que ainda não usa o PDV. Ela nasce no Plano Grátis, com cadastro vazio; você entra nela pelo botão Entrar e escolhe o plano e os adicionais dela em engrenagem › Plano e
						adicionais.
					</p>
					{!nova ? (
						<button className={botao} onClick={() => setNova(true)}>
							Cadastrar filial
						</button>
					) : (
						<form
							className="grid gap-2 sm:grid-cols-2"
							onSubmit={async (e) => {
								e.preventDefault();
								if (await fazer(() => api("/grupo/filial", { body: f }), `Filial ${f.nomeFantasia || f.razaoSocial} criada. Use "Entrar" para configurar.`)) {
									setNova(false);
									setF({ cnpj: "", razaoSocial: "", nomeFantasia: "", uf: f.uf, regime: f.regime });
								}
							}}
						>
							<input className={campo} placeholder="CNPJ da filial" value={f.cnpj} onChange={(e) => setF({ ...f, cnpj: e.target.value })} required />
							<input className={campo} placeholder="Nome fantasia" value={f.nomeFantasia} onChange={(e) => setF({ ...f, nomeFantasia: e.target.value })} />
							<input className={`${campo} sm:col-span-2`} placeholder="Razão social" value={f.razaoSocial} onChange={(e) => setF({ ...f, razaoSocial: e.target.value })} required />
							<input className={campo} placeholder="UF" value={f.uf} maxLength={2} onChange={(e) => setF({ ...f, uf: e.target.value.toUpperCase() })} required />
							<select className={campo} value={f.regime} onChange={(e) => setF({ ...f, regime: e.target.value })}>
								<option value="MEI">MEI</option>
								<option value="SIMPLES">Simples Nacional</option>
								<option value="NORMAL">Regime normal</option>
							</select>
							<div className="flex gap-2 sm:col-span-2">
								<button className={botao} disabled={ocupado}>
									Criar filial
								</button>
								<button type="button" className={botaoClaro} onClick={() => setNova(false)}>
									Cancelar
								</button>
							</div>
						</form>
					)}
				</div>
				<div className="space-y-3 rounded-2xl bg-white p-4 ring-1 ring-slate-200">
					<h2 className="font-semibold">Convidar loja que já usa o PDV</h2>
					<p className="text-sm text-slate-600">
						Gere um código e passe ao gerente da outra loja. Ele digita em engrenagem › Filiais e grupo de lojas › "Esta loja é uma filial". O código vale 7 dias e só uma vez.
					</p>
					{convite ? (
						<div className="rounded-xl bg-emerald-50 p-3 text-center">
							<div className="font-mono text-3xl font-bold tracking-[0.3em] text-emerald-800">{convite.codigo}</div>
							<div className="mt-1 text-xs text-emerald-700">vale até {new Date(convite.expiraEm).toLocaleDateString("pt-BR")}</div>
						</div>
					) : null}
					<button
						className={botao}
						disabled={ocupado}
						onClick={async () => {
							onMsg(null);
							try {
								setConvite(await api<{ codigo: string; expiraEm: string }>("/grupo/convite", { method: "POST" }));
							} catch (e) {
								onMsg({ ok: false, texto: (e as Error).message });
							}
						}}
					>
						{convite ? "Gerar outro código" : "Gerar código de convite"}
					</button>
				</div>
			</div>

			{so && (
				<div className="rounded-2xl bg-white p-4 text-sm ring-1 ring-slate-200">
					<span className="text-slate-600">O grupo ainda não tem filiais. </span>
					<button
						className="font-semibold text-red-700 underline"
						disabled={ocupado}
						onClick={() => fazer(() => api("/grupo/sair", { method: "POST" }), "Grupo desfeito.")}
					>
						Desfazer grupo
					</button>
				</div>
			)}
		</div>
	);
}

function PainelRede({ atual, onEntrar }: { atual: string; onEntrar: (id: string) => void }) {
	const hoje = hojeLocal();
	const [periodo, setPeriodo] = useState({ de: hoje, ate: hoje });
	const [p, setP] = useState<Painel | null>(null);
	const [erro, setErro] = useState("");
	useEffect(() => {
		api<Painel>(`/grupo/painel?de=${periodo.de}&ate=${periodo.ate}`)
			.then((r) => {
				setP(r);
				setErro("");
			})
			.catch((e) => setErro((e as Error).message));
	}, [periodo]);

	const atalhos: [string, { de: string; ate: string }][] = [
		["Hoje", { de: hoje, ate: hoje }],
		["Ontem", { de: somaDias(hoje, -1), ate: somaDias(hoje, -1) }],
		["7 dias", { de: somaDias(hoje, -6), ate: hoje }],
		["Este mês", { de: `${hoje.slice(0, 7)}-01`, ate: hoje }],
	];
	const total = p?.lojas.reduce((a, l) => a + l.total, 0) ?? 0;
	const vendas = p?.lojas.reduce((a, l) => a + l.vendas, 0) ?? 0;
	const fiado = p?.lojas.reduce((a, l) => a + l.fiado.total, 0) ?? 0;
	const caixas = p?.lojas.reduce((a, l) => a + l.caixasAbertos, 0) ?? 0;
	const formas = new Map<string, number>();
	p?.lojas.forEach((l) => l.porForma.forEach((f) => formas.set(f.forma, (formas.get(f.forma) ?? 0) + f.total)));

	return (
		<div className="space-y-4">
			<div className="flex flex-wrap items-center gap-2">
				{atalhos.map(([rot, per]) => (
					<button
						key={rot}
						onClick={() => setPeriodo(per)}
						className={`rounded-lg px-3 py-1.5 text-sm font-medium ring-1 ${periodo.de === per.de && periodo.ate === per.ate ? "bg-slate-900 text-white ring-slate-900" : "bg-white text-slate-700 ring-slate-200 hover:bg-slate-50"}`}
					>
						{rot}
					</button>
				))}
				<input type="date" className="rounded-lg bg-white px-2 py-1.5 text-sm ring-1 ring-slate-200" value={periodo.de} max={periodo.ate} onChange={(e) => e.target.value && setPeriodo({ ...periodo, de: e.target.value })} />
				<span className="text-sm text-slate-400">até</span>
				<input type="date" className="rounded-lg bg-white px-2 py-1.5 text-sm ring-1 ring-slate-200" value={periodo.ate} min={periodo.de} onChange={(e) => e.target.value && setPeriodo({ ...periodo, ate: e.target.value })} />
			</div>
			{erro && <p className="rounded-lg bg-red-50 px-3 py-2 text-sm text-red-700">{erro}</p>}
			{!p ? (
				<p className="text-slate-500">Carregando…</p>
			) : (
				<>
					<div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
						{(
							[
								["Vendido na rede", brl(total)],
								["Vendas", String(vendas)],
								["Ticket médio", brl(vendas ? Math.round(total / vendas) : 0)],
								["Caixas abertos agora", String(caixas)],
							] as const
						).map(([rot, val]) => (
							<div key={rot} className="rounded-2xl bg-white p-4 ring-1 ring-slate-200">
								<div className="text-xs font-medium uppercase tracking-wide text-slate-500">{rot}</div>
								<div className="mt-1 text-2xl font-bold">{val}</div>
							</div>
						))}
					</div>

					<div className="overflow-x-auto rounded-2xl bg-white ring-1 ring-slate-200">
						<table className="w-full min-w-[720px] text-sm">
							<thead className="bg-slate-50 text-left text-xs uppercase tracking-wide text-slate-500">
								<tr>
									<th className="px-3 py-2">Loja</th>
									<th className="px-3 py-2 text-right">Vendas</th>
									<th className="px-3 py-2 text-right">Total</th>
									<th className="px-3 py-2 text-right">Ticket</th>
									<th className="px-3 py-2">Parte da rede</th>
									<th className="px-3 py-2 text-right">Canceladas</th>
									<th className="px-3 py-2 text-right">Fiado a receber</th>
									<th className="px-3 py-2 text-right">Caixas</th>
									<th className="px-3 py-2" />
								</tr>
							</thead>
							<tbody>
								{[...p.lojas].sort((a, b) => b.total - a.total).map((l) => {
									const pct = total ? Math.round((l.total / total) * 100) : 0;
									return (
										<tr key={l.id} className="border-t border-slate-100" title={l.porForma.map((f) => `${FORMA[f.forma] ?? f.forma}: ${brl(f.total)}`).join(" · ") || "sem vendas"}>
											<td className="px-3 py-2 font-medium">
												{l.nome}
												{l.matriz && <span className="ml-1 text-[10px] font-bold text-slate-400">MATRIZ</span>}
												<div className="text-xs font-normal text-slate-500">{l.porForma.map((f) => `${FORMA[f.forma] ?? f.forma} ${brl(f.total)}`).join(" · ") || "sem vendas no período"}</div>
											</td>
											<td className="px-3 py-2 text-right tabular-nums">{l.vendas}</td>
											<td className="px-3 py-2 text-right font-semibold tabular-nums">{brl(l.total)}</td>
											<td className="px-3 py-2 text-right tabular-nums">{brl(l.vendas ? Math.round(l.total / l.vendas) : 0)}</td>
											<td className="px-3 py-2">
												<div className="flex items-center gap-2">
													<div className="h-2 w-24 overflow-hidden rounded-full bg-slate-100">
														<div className="h-full rounded-full bg-emerald-500" style={{ width: `${pct}%` }} />
													</div>
													<span className="text-xs tabular-nums text-slate-500">{pct}%</span>
												</div>
											</td>
											<td className="px-3 py-2 text-right tabular-nums">{l.canceladas || "—"}</td>
											<td className="px-3 py-2 text-right tabular-nums">{l.fiado.total ? brl(l.fiado.total) : "—"}</td>
											<td className="px-3 py-2 text-right tabular-nums">{l.caixasAbertos || "—"}</td>
											<td className="px-3 py-2 text-right">
												{l.id !== atual && (
													<button className={botaoClaro} onClick={() => onEntrar(l.id)}>
														Entrar
													</button>
												)}
											</td>
										</tr>
									);
								})}
							</tbody>
							<tfoot className="border-t-2 border-slate-200 font-semibold">
								<tr>
									<td className="px-3 py-2">Rede</td>
									<td className="px-3 py-2 text-right tabular-nums">{vendas}</td>
									<td className="px-3 py-2 text-right tabular-nums">{brl(total)}</td>
									<td className="px-3 py-2 text-right tabular-nums">{brl(vendas ? Math.round(total / vendas) : 0)}</td>
									<td />
									<td />
									<td className="px-3 py-2 text-right tabular-nums">{fiado ? brl(fiado) : "—"}</td>
									<td className="px-3 py-2 text-right tabular-nums">{caixas || "—"}</td>
									<td />
								</tr>
							</tfoot>
						</table>
					</div>

					<div className="grid gap-4 lg:grid-cols-3">
						<div className="rounded-2xl bg-white p-4 ring-1 ring-slate-200">
							<h3 className="mb-2 font-semibold">Formas de pagamento da rede</h3>
							{formas.size ? (
								<ul className="space-y-1.5 text-sm">
									{[...formas].sort((a, b) => b[1] - a[1]).map(([f, v]) => (
										<li key={f} className="flex justify-between">
											<span>{FORMA[f] ?? f}</span>
											<span className="tabular-nums">
												{brl(v)} <span className="text-xs text-slate-400">{total ? Math.round((v / total) * 100) : 0}%</span>
											</span>
										</li>
									))}
								</ul>
							) : (
								<p className="text-sm text-slate-500">Sem vendas no período.</p>
							)}
						</div>
						<div className="rounded-2xl bg-white p-4 ring-1 ring-slate-200 lg:col-span-2">
							<h3 className="font-semibold">Mais vendidos da rede</h3>
							<p className="mb-2 text-xs text-slate-500">Cada loja tem cadastro próprio: o mesmo produto é somado pelo código de barras (ou código interno, ou nome igual).</p>
							{p.produtos.length ? (
								<table className="w-full text-sm">
									<tbody>
										{p.produtos.map((x, i) => (
											<tr key={i} className="border-t border-slate-100">
												<td className="py-1.5 pr-2 text-slate-400 tabular-nums">{i + 1}</td>
												<td className="py-1.5">{x.descricao}</td>
												<td className="py-1.5 text-right text-slate-500 tabular-nums">
													{fmtQtd(x.qtd_milesimos, x.unidade)} {x.unidade}
												</td>
												<td className="py-1.5 text-right text-xs text-slate-400">{x.lojas > 1 ? `${x.lojas} lojas` : "1 loja"}</td>
												<td className="py-1.5 text-right font-semibold tabular-nums">{brl(x.total)}</td>
											</tr>
										))}
									</tbody>
								</table>
							) : (
								<p className="text-sm text-slate-500">Sem vendas no período.</p>
							)}
						</div>
					</div>
				</>
			)}
		</div>
	);
}
