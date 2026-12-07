import { useEffect, useState } from "react";
import { api } from "../lib/api";

interface Perfil { id: string; nome: string; padrao: number; csosn_cst: string; icms_pct: number | null; ibscbs_cst: string | null; ibscbs_cclasstrib: string | null; ibscbs_reducao_pct: number | null }
interface Loja { regime: "MEI" | "SIMPLES" | "NORMAL"; regime_normal: "PRESUMIDO" | "REAL" | null; pis_pct: number | null; cofins_pct: number | null; ibs_simples_pct: number | null; cbs_simples_pct: number | null; cbs_pct: number | null; ibs_uf_pct: number | null; ibs_mun_pct: number | null }
interface Dados { loja: Loja; perfis: Perfil[]; prontidao: { aplicavel: boolean; pendencias: string[] }; obrigatorioDesde: string | null; hoje: string }
interface Cst { cst: string; descricao: string; classificacoes: { cClassTrib: string; descricao: string }[] }

const campo = "w-full rounded-xl border-0 bg-slate-50 px-3 py-2 ring-1 ring-slate-200 focus:bg-white focus:outline-none focus:ring-2 focus:ring-emerald-500";
const num = (v: number | null) => (v == null ? "" : String(v).replace(".", ","));
const lerPct = (s: string) => (s.trim() === "" ? null : Number(s.replace(",", ".")));
const dataBr = (d: string) => d.split("-").reverse().join("/");

/** Configuração do IBS/CBS (reforma tributária) para a NFC-e. */
export default function ReformaTributaria() {
	const [d, setD] = useState<Dados | null>(null);
	const [tabela, setTabela] = useState<{ tabela: Cst[]; aviso?: string } | null>(null);
	const [msg, setMsg] = useState<{ ok: boolean; texto: string } | null>(null);

	const carregar = () => api<Dados>("/tenant/fiscal/ibscbs").then(setD);
	useEffect(() => {
		carregar().catch((e) => setMsg({ ok: false, texto: (e as Error).message }));
		api<{ tabela: Cst[]; aviso?: string }>("/tenant/fiscal/ibscbs/classificacoes").then(setTabela).catch(() => undefined);
	}, []);

	if (!d) return null;
	const { loja } = d;

	if (loja.regime === "MEI") {
		return (
			<section className="rounded-2xl bg-white p-5 shadow-sm ring-1 ring-slate-200">
				<h2 className="text-lg font-semibold">Reforma tributária (IBS/CBS)</h2>
				<p className="mt-1 text-sm text-slate-600">MEI não informa IBS/CBS na NFC-e. Nada a configurar.</p>
			</section>
		);
	}

	async function salvarAliquotas(e: React.FormEvent<HTMLFormElement>) {
		e.preventDefault();
		const f = Object.fromEntries(new FormData(e.currentTarget)) as Record<string, string>;
		setMsg(null);
		try {
			await api("/tenant/fiscal/ibscbs/aliquotas", {
				method: "PUT",
				body: {
					ibsSimplesPct: lerPct(f.ibsSimplesPct ?? ""), cbsSimplesPct: lerPct(f.cbsSimplesPct ?? ""),
					cbsPct: lerPct(f.cbsPct ?? ""), ibsUfPct: lerPct(f.ibsUfPct ?? ""), ibsMunPct: lerPct(f.ibsMunPct ?? ""),
				},
			});
			setMsg({ ok: true, texto: "Alíquotas salvas" });
			await carregar();
		} catch (err) {
			setMsg({ ok: false, texto: (err as Error).message });
		}
	}

	async function salvarPisCofins(e: React.FormEvent<HTMLFormElement>) {
		e.preventDefault();
		const f = Object.fromEntries(new FormData(e.currentTarget)) as Record<string, string>;
		setMsg(null);
		try {
			await api("/tenant/fiscal/ibscbs/pis-cofins", { method: "PUT", body: { pisPct: lerPct(f.pisPct ?? "") ?? 0, cofinsPct: lerPct(f.cofinsPct ?? "") ?? 0 } });
			setMsg({ ok: true, texto: "PIS/COFINS salvos" });
			await carregar();
		} catch (err) {
			setMsg({ ok: false, texto: (err as Error).message });
		}
	}

	const pronto = d.prontidao.pendencias.length === 0;
	const vigente = d.obrigatorioDesde && d.hoje >= d.obrigatorioDesde;

	return (
		<section className="space-y-4 rounded-2xl bg-white p-5 shadow-sm ring-1 ring-slate-200">
			<div>
				<h2 className="text-lg font-semibold">Reforma tributária (IBS/CBS)</h2>
				<p className="text-sm text-slate-500">
					{loja.regime === "SIMPLES"
						? `Simples Nacional: a NFC-e passa a informar o IBS e a CBS por item a partir de ${dataBr(d.obrigatorioDesde!)}.`
						: `Regime normal: a NFC-e informa o IBS e a CBS por item desde ${dataBr(d.obrigatorioDesde!)}.`}{" "}
					Confira estes dados com o seu contador.
				</p>
			</div>

			<div className={`rounded-xl px-4 py-3 text-sm ${pronto ? "bg-emerald-50 text-emerald-900" : vigente ? "bg-red-50 text-red-900" : "bg-amber-50 text-amber-900"}`}>
				{pronto ? (
					<b>✓ Pronto para 2027.</b>
				) : (
					<>
						<b>{vigente ? "Pendências que podem rejeitar as NFC-e:" : "Pendências para resolver antes de 01/01/2027:"}</b>
						<ul className="mt-1 list-disc pl-5">
							{d.prontidao.pendencias.map((p) => <li key={p}>{p}</li>)}
						</ul>
					</>
				)}
			</div>

			<form onSubmit={salvarAliquotas} className="space-y-3">
				<h3 className="font-medium">Alíquotas da loja (%)</h3>
				{loja.regime === "SIMPLES" ? (
					<>
						<div className="grid grid-cols-2 gap-3">
							<label className="text-sm text-slate-600">
								IBS efetivo no DAS
								<input name="ibsSimplesPct" inputMode="decimal" defaultValue={num(loja.ibs_simples_pct)} placeholder="ex.: 0,50" className={`${campo} mt-1`} />
							</label>
							<label className="text-sm text-slate-600">
								CBS efetiva no DAS
								<input name="cbsSimplesPct" inputMode="decimal" defaultValue={num(loja.cbs_simples_pct)} placeholder="ex.: 1,20" className={`${campo} mt-1`} />
							</label>
						</div>
						<p className="text-xs text-slate-500">
							No Simples o IBS e a CBS são pagos no DAS; a nota só informa a parcela de cada um (depende do anexo e da faixa de faturamento). O contador calcula. Se preferir, deixe em branco e configure o padrão no ambiente criptografado.
						</p>
					</>
				) : (
					<>
						<div className="grid gap-3 sm:grid-cols-3">
							<label className="text-sm text-slate-600">
								CBS
								<input name="cbsPct" inputMode="decimal" defaultValue={num(loja.cbs_pct)} placeholder="obrigatória em 2027" className={`${campo} mt-1`} />
							</label>
							<label className="text-sm text-slate-600">
								IBS estadual
								<input name="ibsUfPct" inputMode="decimal" defaultValue={num(loja.ibs_uf_pct)} placeholder="padrão do ano" className={`${campo} mt-1`} />
							</label>
							<label className="text-sm text-slate-600">
								IBS municipal
								<input name="ibsMunPct" inputMode="decimal" defaultValue={num(loja.ibs_mun_pct)} placeholder="padrão do ano" className={`${campo} mt-1`} />
							</label>
						</div>
						<p className="text-xs text-slate-500">
							Em branco = alíquota de referência do ano aplicada pelo emissor (2026: CBS 0,9% e IBS 0,1%; 2027–2028: IBS 0,05% + 0,05%). A partir de 2027 a CBS não tem padrão e precisa ser informada aqui.
						</p>
					</>
				)}
				<div className="flex justify-end">
					<button className="rounded-xl bg-slate-900 px-4 py-2 text-sm font-semibold text-white">Salvar alíquotas</button>
				</div>
			</form>

			{loja.regime === "NORMAL" && (
				<div className="space-y-4 rounded-xl bg-slate-50 p-4 ring-1 ring-slate-200">
					<div>
						<h3 className="font-medium">ICMS e PIS/COFINS ({loja.regime_normal === "REAL" ? "Lucro Real" : "Lucro Presumido"})</h3>
						<p className="text-xs text-slate-500">
							A NFC-e do regime normal destaca o ICMS e o PIS/COFINS de cada item. O PIS/COFINS é calculado sobre o valor sem o ICMS. Confira com o contador.
						</p>
					</div>
					<form onSubmit={salvarPisCofins} className="flex flex-wrap items-end gap-3">
						<label className="text-sm text-slate-600">
							PIS %
							<input name="pisPct" inputMode="decimal" required defaultValue={num(loja.pis_pct)} placeholder="0,65" className={`${campo} mt-1 w-28`} />
						</label>
						<label className="text-sm text-slate-600">
							COFINS %
							<input name="cofinsPct" inputMode="decimal" required defaultValue={num(loja.cofins_pct)} placeholder="3" className={`${campo} mt-1 w-28`} />
						</label>
						<button className="rounded-xl bg-slate-900 px-4 py-2 text-sm font-semibold text-white">Salvar PIS/COFINS</button>
						<span className="text-xs text-slate-500">Presumido: 0,65 e 3 · Real: 1,65 e 7,6</span>
					</form>
					<div className="space-y-2">
						<p className="text-xs text-slate-500">
							ICMS por perfil fiscal: <b>00</b> tributado (informe a alíquota; em SP a geral é 18%) · <b>60</b> já recolhido por substituição tributária · <b>40/41</b> isento/não tributado.
						</p>
						{d.perfis.map((p) => (
							<LinhaIcms key={p.id} perfil={p} onSalvo={carregar} onErro={(t) => setMsg({ ok: false, texto: t })} />
						))}
					</div>
				</div>
			)}

			<div>
				<h3 className="font-medium">Classificação por perfil fiscal</h3>
				<p className="mb-2 text-xs text-slate-500">
					Cada produto usa o perfil fiscal dele. Comece com <b>000 / 000001 — tributação integral</b>; produtos com redução (ex.: cesta básica, medicamentos) usam outra classificação.
					{tabela?.aviso && <span className="text-amber-700"> {tabela.aviso}</span>}
				</p>
				<div className="space-y-2">
					{d.perfis.map((p) => (
						<LinhaPerfil key={p.id} perfil={p} tabela={tabela?.tabela ?? []} normal={loja.regime === "NORMAL"} onSalvo={carregar} onErro={(t) => setMsg({ ok: false, texto: t })} />
					))}
				</div>
			</div>

			{msg && <p className={`rounded-xl px-3 py-2 text-sm ${msg.ok ? "bg-emerald-50 text-emerald-900" : "bg-red-50 text-red-900"}`}>{msg.texto}</p>}
		</section>
	);
}

function LinhaPerfil({ perfil, tabela, normal, onSalvo, onErro }: { perfil: Perfil; tabela: Cst[]; normal: boolean; onSalvo: () => void; onErro: (t: string) => void }) {
	const [cclass, setCclass] = useState(perfil.ibscbs_cclasstrib ?? "000001");
	const [reducao, setReducao] = useState(num(perfil.ibscbs_reducao_pct));
	const [salvo, setSalvo] = useState(false);
	const cst = cclass.slice(0, 3);
	const opcoes = tabela.flatMap((t) => t.classificacoes.map((c) => ({ ...c, cst: t.cst })));
	const conhecida = opcoes.some((o) => o.cClassTrib === cclass);
	const mudou = cclass !== (perfil.ibscbs_cclasstrib ?? "") || reducao !== num(perfil.ibscbs_reducao_pct);

	async function salvar() {
		try {
			await api(`/tenant/fiscal/ibscbs/perfis/${perfil.id}`, { method: "PUT", body: { cst, cclasstrib: cclass, reducaoPct: normal ? lerPct(reducao) : null } });
			setSalvo(true);
			onSalvo();
		} catch (e) {
			onErro((e as Error).message);
		}
	}

	return (
		<div className="flex flex-wrap items-center gap-2 rounded-xl bg-slate-50 px-3 py-2 ring-1 ring-slate-200">
			<div className="min-w-48 flex-1 text-sm font-medium">
				{perfil.nome} {perfil.padrao ? <span className="text-xs font-normal text-slate-400">(padrão)</span> : null}
			</div>
			{opcoes.length > 0 ? (
				<select value={conhecida ? cclass : ""} onChange={(e) => { setCclass(e.target.value); setSalvo(false); }} className="w-full min-w-0 rounded-lg bg-white px-2 py-1.5 text-sm ring-1 ring-slate-200 sm:w-auto sm:max-w-md">
					{!conhecida && <option value="">{cclass || "escolha"} (fora da tabela)</option>}
					{tabela.map((t) => (
						<optgroup key={t.cst} label={`CST ${t.cst} — ${t.descricao}`}>
							{t.classificacoes.map((c) => (
								<option key={c.cClassTrib} value={c.cClassTrib}>
									{c.cClassTrib} — {c.descricao.length > 70 ? c.descricao.slice(0, 70) + "…" : c.descricao}
								</option>
							))}
						</optgroup>
					))}
				</select>
			) : (
				<input value={cclass} onChange={(e) => { setCclass(e.target.value.replace(/\D/g, "").slice(0, 6)); setSalvo(false); }} placeholder="cClassTrib" className="w-28 rounded-lg bg-white px-2 py-1.5 text-sm ring-1 ring-slate-200" />
			)}
			<span className="text-xs text-slate-500">CST {cst || "—"}</span>
			{normal && (
				<label className="flex items-center gap-1 text-xs text-slate-500">
					redução
					<input value={reducao} onChange={(e) => { setReducao(e.target.value); setSalvo(false); }} placeholder="0" className="w-14 rounded-lg bg-white px-2 py-1 text-sm ring-1 ring-slate-200" />%
				</label>
			)}
			<button disabled={!mudou || !/^\d{6}$/.test(cclass)} onClick={salvar} className="rounded-lg bg-white px-3 py-1.5 text-sm font-medium ring-1 ring-slate-300 disabled:opacity-40">
				{salvo && !mudou ? "Salvo ✓" : "Salvar"}
			</button>
		</div>
	);
}

const CST_ICMS = [
	{ cst: "00", nome: "00 — tributado integralmente" },
	{ cst: "60", nome: "60 — ICMS já recolhido por ST" },
	{ cst: "40", nome: "40 — isento" },
	{ cst: "41", nome: "41 — não tributado" },
	{ cst: "50", nome: "50 — suspensão" },
];

function LinhaIcms({ perfil, onSalvo, onErro }: { perfil: Perfil; onSalvo: () => void; onErro: (t: string) => void }) {
	const valido = CST_ICMS.some((c) => c.cst === perfil.csosn_cst);
	const [cst, setCst] = useState(valido ? perfil.csosn_cst : "");
	const [aliq, setAliq] = useState(num(perfil.icms_pct));
	const [salvo, setSalvo] = useState(false);
	const mudou = cst !== perfil.csosn_cst || (cst === "00" && aliq !== num(perfil.icms_pct));
	const aliqOk = cst !== "00" || (lerPct(aliq) ?? 0) > 0;

	async function salvar() {
		try {
			await api(`/tenant/fiscal/ibscbs/perfis/${perfil.id}/icms`, { method: "PUT", body: { cst, icmsPct: cst === "00" ? lerPct(aliq) : null } });
			setSalvo(true);
			onSalvo();
		} catch (e) {
			onErro((e as Error).message);
		}
	}

	return (
		<div className="flex flex-wrap items-center gap-2 rounded-xl bg-white px-3 py-2 ring-1 ring-slate-200">
			<div className="min-w-48 flex-1 text-sm font-medium">
				{perfil.nome} {perfil.padrao ? <span className="text-xs font-normal text-slate-400">(padrão)</span> : null}
				{!valido && <span className="ml-1 text-xs font-normal text-red-700">CSOSN {perfil.csosn_cst} é do Simples: escolha o CST</span>}
			</div>
			<select value={cst} onChange={(e) => { setCst(e.target.value); setSalvo(false); }} className="rounded-lg bg-white px-2 py-1.5 text-sm ring-1 ring-slate-200">
				{!valido && <option value="">escolha o CST</option>}
				{CST_ICMS.map((c) => <option key={c.cst} value={c.cst}>{c.nome}</option>)}
			</select>
			{cst === "00" && (
				<label className="flex items-center gap-1 text-xs text-slate-500">
					alíquota
					<input value={aliq} onChange={(e) => { setAliq(e.target.value); setSalvo(false); }} inputMode="decimal" placeholder="18" className="w-16 rounded-lg bg-white px-2 py-1 text-sm ring-1 ring-slate-200" />%
				</label>
			)}
			<button disabled={!cst || !mudou || !aliqOk} onClick={salvar} className="rounded-lg bg-white px-3 py-1.5 text-sm font-medium ring-1 ring-slate-300 disabled:opacity-40">
				{salvo && !mudou ? "Salvo ✓" : "Salvar"}
			</button>
		</div>
	);
}
