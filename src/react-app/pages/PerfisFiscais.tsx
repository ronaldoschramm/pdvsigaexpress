import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import { api } from "../lib/api";

/**
 * Engrenagem › Perfis fiscais: o "pacote" de tributação (CFOP, CSOSN/CST, origem, PIS/COFINS) que os produtos usam.
 * O IBS/CBS de cada perfil continua em Configurações › Reforma tributária.
 */

interface Perfil {
	id: string; nome: string; cfop: string; csosn_cst: string; origem: number; pis_cofins_cst: string;
	cest_padrao: string | null; padrao: number; icms_pct: number | null; ibscbs_cst: string | null; ibscbs_cclasstrib: string | null; em_uso: number;
}

const CFOPS: [string, string][] = [
	["5102", "Revenda de mercadoria comprada de terceiros"],
	["5101", "Venda de produção própria (fabricou ou industrializou)"],
	["5405", "Revenda com substituição tributária já retida pelo fornecedor"],
	["5403", "Revenda com ST, a loja é a substituta (retém o ST)"],
	["5401", "Venda de produção própria com ST, a loja é a substituta"],
	["5103", "Venda de produção própria fora do estabelecimento"],
	["5104", "Revenda de mercadoria fora do estabelecimento"],
];
const CSOSN: [string, string][] = [
	["102", "Tributada pelo Simples, sem permissão de crédito (o mais comum)"],
	["500", "ICMS já cobrado antes por substituição tributária (produtos com ST)"],
	["103", "Isenção do ICMS no Simples para a faixa de receita"],
	["300", "Imune"],
	["400", "Não tributada pelo Simples"],
	["900", "Outros"],
];
const CST_ICMS: [string, string][] = [
	["00", "Tributada integralmente (informe a alíquota)"],
	["60", "ICMS já cobrado antes por substituição tributária"],
	["40", "Isenta"],
	["41", "Não tributada"],
	["50", "Suspensão"],
];
const ORIGENS: [number, string][] = [
	[0, "0 · Nacional"],
	[1, "1 · Estrangeira, importação direta"],
	[2, "2 · Estrangeira, comprada no mercado interno"],
	[3, "3 · Nacional com mais de 40% de conteúdo importado"],
	[4, "4 · Nacional, processo produtivo básico"],
	[5, "5 · Nacional com até 40% de conteúdo importado"],
	[6, "6 · Estrangeira sem similar nacional (importação direta)"],
	[7, "7 · Estrangeira sem similar nacional (mercado interno)"],
	[8, "8 · Nacional com mais de 70% de conteúdo importado"],
];
const PIS_COFINS: [string, string][] = [
	["49", "49 · Outras operações de saída (Simples e MEI)"],
	["04", "04 · Monofásico, revenda a alíquota zero (bebidas frias, remédios, autopeças…)"],
	["01", "01 · Tributável, alíquota básica (Regime Normal)"],
	["02", "02 · Tributável, alíquota diferenciada"],
	["05", "05 · Substituição tributária"],
	["06", "06 · Alíquota zero"],
	["07", "07 · Isenta"],
	["08", "08 · Sem incidência"],
	["09", "09 · Suspensão"],
	["99", "99 · Outras operações"],
];

const input = "w-full rounded-lg border border-slate-300 px-3 py-2 text-sm focus:border-slate-900 focus:outline-none";
const rotulo = "block text-xs font-medium text-slate-600";
const pct = (v: string) => (v.trim() ? Number(v.replace(",", ".")) : null);

export default function PerfisFiscais() {
	const [perfis, setPerfis] = useState<Perfil[] | null>(null);
	const [regime, setRegime] = useState<string | null>(null);
	const [editando, setEditando] = useState<Perfil | "novo" | null>(null);
	const [base, setBase] = useState<Perfil | null>(null); // para "Duplicar"
	const [msg, setMsg] = useState<{ ok: boolean; texto: string } | null>(null);
	const [excluir, setExcluir] = useState<string | null>(null);
	const topo = useRef<HTMLDivElement>(null);

	const carregar = useCallback(
		() =>
			api<{ profiles: Perfil[]; regime: string }>("/fiscal-profiles").then((r) => {
				setPerfis(r.profiles);
				setRegime(r.regime);
			}),
		[],
	);
	useEffect(() => {
		carregar().catch((e) => setMsg({ ok: false, texto: (e as Error).message }));
	}, [carregar]);
	useEffect(() => {
		if (msg || editando) topo.current?.scrollIntoView({ block: "start", behavior: "smooth" });
	}, [msg, editando]);

	const normal = regime === "NORMAL";
	const nomeRegime = regime === "MEI" ? "MEI" : regime === "SIMPLES" ? "Simples Nacional" : "Regime Normal";

	async function salvarPadrao(p: Perfil) {
		setMsg(null);
		try {
			await api(`/fiscal-profiles/${p.id}`, {
				method: "PUT",
				body: { nome: p.nome, cfop: p.cfop, csosnCst: p.csosn_cst, origem: p.origem, pisCofinsCst: p.pis_cofins_cst, icmsPct: p.icms_pct, cestPadrao: p.cest_padrao, padrao: true },
			});
			setMsg({ ok: true, texto: `"${p.nome}" agora é o perfil padrão: produtos sem perfil escolhido usam ele.` });
			await carregar();
		} catch (e) {
			setMsg({ ok: false, texto: (e as Error).message });
		}
	}

	async function apagar(p: Perfil) {
		setMsg(null);
		setExcluir(null);
		try {
			await api(`/fiscal-profiles/${p.id}`, { method: "DELETE" });
			setMsg({ ok: true, texto: `Perfil "${p.nome}" excluído.` });
			await carregar();
		} catch (e) {
			setMsg({ ok: false, texto: (e as Error).message });
		}
	}

	return (
		<div className="mx-auto max-w-5xl space-y-4 p-4">
			<div ref={topo} className="flex flex-wrap items-start justify-between gap-3">
				<div>
					<h1 className="text-xl font-semibold">Perfis fiscais</h1>
					<p className="text-sm text-slate-500">
						Cada produto usa um perfil fiscal (ou o padrão da loja). Mudar um perfil muda a tributação de todos os produtos ligados a ele nas próximas notas.
						Loja no <b>{nomeRegime}</b>{normal ? ": ICMS por CST." : ": ICMS por CSOSN."} Confira com o contador da loja.
					</p>
				</div>
				{!editando && (
					<button
						onClick={() => {
							setBase(null);
							setEditando("novo");
							setMsg(null);
						}}
						className="rounded-lg bg-emerald-600 px-4 py-2 font-semibold text-white hover:bg-emerald-500"
					>
						+ Novo perfil
					</button>
				)}
			</div>

			{msg && <p className={`whitespace-pre-line rounded-lg p-3 text-sm font-medium ${msg.ok ? "bg-emerald-50 text-emerald-800" : "bg-red-50 text-red-800"}`}>{msg.ok ? "✓ " : "✗ "}{msg.texto}</p>}

			{editando && (
				<FormPerfil
					key={editando === "novo" ? `novo-${base?.id ?? ""}` : editando.id}
					perfil={editando === "novo" ? null : editando}
					base={base}
					normal={normal}
					onCancelar={() => setEditando(null)}
					onSalvo={async (texto) => {
						setEditando(null);
						setMsg({ ok: true, texto });
						await carregar();
					}}
				/>
			)}

			{perfis === null ? (
				<p className="text-sm text-slate-500">Carregando…</p>
			) : (
				<ul className="space-y-2">
					{perfis.map((p) => {
						const tabela = normal ? CST_ICMS : CSOSN;
						const icms = tabela.find(([c]) => c === p.csosn_cst)?.[1] ?? "código não aceito pelo emissor neste regime";
						const cfop = CFOPS.find(([c]) => c === p.cfop)?.[1];
						return (
							<li key={p.id} className="rounded-xl bg-white p-3 ring-1 ring-slate-200">
								<div className="flex flex-wrap items-start justify-between gap-2">
									<div className="min-w-0">
										<div className="flex flex-wrap items-center gap-2">
											<b>{p.nome}</b>
											{!!p.padrao && <span className="rounded-full bg-emerald-100 px-2 py-0.5 text-[11px] font-semibold text-emerald-800">PADRÃO</span>}
											<span className="text-xs text-slate-500">{p.em_uso} produto(s)</span>
										</div>
										<p className="mt-1 text-sm text-slate-700">
											<b>CFOP {p.cfop}</b>
											{cfop ? ` · ${cfop}` : ""}
										</p>
										<p className="text-sm text-slate-700">
											<b>{normal ? "CST" : "CSOSN"} {p.csosn_cst}</b> · {icms}
											{normal && p.csosn_cst === "00" && p.icms_pct != null ? ` · ICMS ${String(p.icms_pct).replace(".", ",")}%` : ""}
										</p>
										<p className="text-xs text-slate-500">
											Origem {p.origem} · PIS/COFINS {p.pis_cofins_cst}
											{p.ibscbs_cst ? ` · IBS/CBS ${p.ibscbs_cst}/${p.ibscbs_cclasstrib ?? "—"}` : ""}
										</p>
									</div>
									<div className="flex flex-wrap items-center gap-1.5 text-sm">
										<button onClick={() => { setMsg(null); setEditando(p); }} className="rounded-lg px-3 py-1.5 ring-1 ring-slate-300 hover:bg-slate-50">
											Editar
										</button>
										<button
											onClick={() => {
												setMsg(null);
												setBase(p);
												setEditando("novo");
											}}
											className="rounded-lg px-3 py-1.5 ring-1 ring-slate-300 hover:bg-slate-50"
											title="Cria um perfil novo com os mesmos códigos, para você ajustar"
										>
											Duplicar
										</button>
										{!p.padrao && (
											<button onClick={() => void salvarPadrao(p)} className="rounded-lg px-3 py-1.5 ring-1 ring-slate-300 hover:bg-slate-50">
												Tornar padrão
											</button>
										)}
										{!p.padrao &&
											(excluir === p.id ? (
												<span className="flex items-center gap-1.5">
													<button onClick={() => void apagar(p)} className="rounded-lg bg-red-600 px-3 py-1.5 font-semibold text-white hover:bg-red-500">
														Confirmar exclusão
													</button>
													<button onClick={() => setExcluir(null)} className="rounded-lg px-2 py-1.5 text-slate-500 hover:text-slate-800">
														cancelar
													</button>
												</span>
											) : (
												<button onClick={() => setExcluir(p.id)} className="rounded-lg px-3 py-1.5 text-red-700 ring-1 ring-red-200 hover:bg-red-50">
													Excluir
												</button>
											))}
									</div>
								</div>
							</li>
						);
					})}
				</ul>
			)}

			<div className="space-y-1 rounded-xl bg-slate-50 p-3 text-xs text-slate-600">
				<p>• Venda para outro estado: o sistema troca o CFOP 5xxx para 6xxx sozinho (5405 vira 6404) e aplica a alíquota interestadual.</p>
				<p>• O IBS/CBS (reforma tributária) de cada perfil fica em Configurações › Reforma tributária. Perfil novo começa igual ao perfil padrão.</p>
				<p>• Só dá para excluir perfil sem produtos ligados e que não seja o padrão.</p>
				<p>• Filiais com cadastro compartilhado usam o perfil que tem o mesmo nome do perfil da matriz: se renomear aqui na matriz, crie o mesmo nome na filial.</p>
			</div>
		</div>
	);
}

function FormPerfil({ perfil, base, normal, onCancelar, onSalvo }: { perfil: Perfil | null; base: Perfil | null; normal: boolean; onCancelar: () => void; onSalvo: (texto: string) => void }) {
	const ini = perfil ?? base;
	const [icms, setIcms] = useState(ini?.csosn_cst ?? (normal ? "00" : "102"));
	const [cfop, setCfop] = useState(ini?.cfop ?? "5102");
	const [erro, setErro] = useState<string | null>(null);
	const [salvando, setSalvando] = useState(false);
	const tabela = normal ? CST_ICMS : CSOSN;
	const st = normal ? icms === "60" : icms === "500";
	const aviso =
		cfop === "5405" && !st
			? `CFOP 5405 (ST já retida) costuma ir com ${normal ? "CST 60" : "CSOSN 500"}.`
			: st && !["5405", "5403", "5401"].includes(cfop)
				? `${normal ? "CST 60" : "CSOSN 500"} (ST) costuma ir com CFOP 5405.`
				: null;

	async function enviar(e: FormEvent<HTMLFormElement>) {
		e.preventDefault();
		const f = Object.fromEntries(new FormData(e.currentTarget)) as Record<string, string>;
		setErro(null);
		setSalvando(true);
		try {
			const body = {
				nome: f.nome,
				cfop: f.cfop.replace(/\D/g, ""),
				csosnCst: f.icms,
				origem: Number(f.origem),
				pisCofinsCst: f.pis,
				icmsPct: normal && f.icms === "00" ? pct(f.icmsPct ?? "") : null,
				cestPadrao: perfil?.cest_padrao ?? "", // o CEST vai no produto
				padrao: f.padrao === "on" || !!perfil?.padrao,
			};
			if (perfil) await api(`/fiscal-profiles/${perfil.id}`, { method: "PUT", body });
			else await api("/fiscal-profiles", { method: "POST", body });
			onSalvo(perfil ? `Perfil "${f.nome}" salvo. Vale para as próximas vendas dos ${perfil.em_uso} produto(s) ligados a ele.` : `Perfil "${f.nome}" criado. Escolha ele no cadastro dos produtos.`);
		} catch (x) {
			setErro((x as Error).message);
		} finally {
			setSalvando(false);
		}
	}

	return (
		<form onSubmit={enviar} className="space-y-3 rounded-xl bg-white p-4 ring-2 ring-emerald-500">
			<h2 className="font-semibold">{perfil ? `Editar perfil` : base ? `Novo perfil (cópia de "${base.nome}")` : "Novo perfil"}</h2>
			<label className="block">
				<span className={rotulo}>Nome do perfil</span>
				<input name="nome" required minLength={3} maxLength={60} defaultValue={perfil?.nome ?? (base ? `${base.nome} (cópia)` : "")} placeholder="Ex.: Revenda monofásico — Simples Nacional" className={input} />
			</label>
			<div className="grid gap-3 sm:grid-cols-2">
				<label className="block">
					<span className={rotulo}>CFOP (venda dentro do estado)</span>
					<input name="cfop" required list="cfops" value={cfop} onChange={(e) => setCfop(e.target.value.replace(/\D/g, "").slice(0, 4))} inputMode="numeric" pattern="5\d{3}" title="4 números começando com 5" className={input} />
					<datalist id="cfops">
						{CFOPS.map(([c, d]) => (
							<option key={c} value={c}>{d}</option>
						))}
					</datalist>
					<span className="mt-0.5 block text-[11px] text-slate-500">{CFOPS.find(([c]) => c === cfop)?.[1] ?? "Clique para ver os mais usados"}</span>
				</label>
				<label className="block">
					<span className={rotulo}>{normal ? "CST do ICMS" : "CSOSN (ICMS no Simples)"}</span>
					<select name="icms" value={icms} onChange={(e) => setIcms(e.target.value)} className={input}>
						{!tabela.some(([c]) => c === icms) && <option value={icms}>{icms} · não aceito neste regime, escolha outro</option>}
						{tabela.map(([c, d]) => (
							<option key={c} value={c}>{c} · {d}</option>
						))}
					</select>
				</label>
				{normal && icms === "00" && (
					<label className="block">
						<span className={rotulo}>Alíquota do ICMS (%)</span>
						<input name="icmsPct" required inputMode="decimal" defaultValue={ini?.icms_pct != null ? String(ini.icms_pct).replace(".", ",") : ""} placeholder="18" className={input} />
					</label>
				)}
				<label className="block">
					<span className={rotulo}>Origem da mercadoria</span>
					<select name="origem" defaultValue={ini?.origem ?? 0} className={input}>
						{ORIGENS.map(([c, d]) => (
							<option key={c} value={c}>{d}</option>
						))}
					</select>
				</label>
				<label className="block">
					<span className={rotulo}>CST do PIS e da COFINS</span>
					<select name="pis" defaultValue={ini?.pis_cofins_cst ?? (normal ? "01" : "49")} className={input}>
						{PIS_COFINS.map(([c, d]) => (
							<option key={c} value={c}>{d}</option>
						))}
					</select>
				</label>
			</div>
			{aviso && <p className="rounded-lg bg-amber-50 p-2 text-sm text-amber-900">⚠ {aviso}</p>}
			{!perfil?.padrao && (
				<label className="flex items-center gap-2 text-sm">
					<input type="checkbox" name="padrao" /> Usar como perfil padrão da loja (produtos sem perfil escolhido)
				</label>
			)}
			{erro && <p className="rounded-lg bg-red-50 p-3 text-sm font-medium text-red-800">✗ {erro}</p>}
			<div className="flex gap-2">
				<button disabled={salvando} className="rounded-lg bg-slate-900 px-4 py-2 font-semibold text-white disabled:opacity-50">
					{salvando ? "Salvando…" : "Salvar perfil"}
				</button>
				<button type="button" onClick={onCancelar} className="rounded-lg px-4 py-2 text-slate-600 ring-1 ring-slate-300 hover:bg-slate-50">
					Cancelar
				</button>
			</div>
		</form>
	);
}
