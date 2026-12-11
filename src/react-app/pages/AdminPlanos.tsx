import { useEffect, useState, type FormEvent } from "react";
import AdminNcm from "../components/AdminNcm";
import AdminCest from "../components/AdminCest";
import { api, brl, parseCent } from "../lib/api";

interface PlanoCfg { codigo: string; nome: string; precoCent: number; usuarios: number; nfceMes: number; descricao: string; relatoriosGerenciais?: boolean }
interface AdicionalCfg { codigo: string; nome: string; precoCent: number; testeDias: number; notasMes?: number }
interface Resposta {
	planos: PlanoCfg[]; adicionais: AdicionalCfg[]; notaExtraCent: number; pacotesNfce: number[]; validadeCreditosDias: number; atualizadoEm: string | null; atualizadoPor: string | null;
	desatualizadas: number; naoConferidas: number;
}

const input = "w-full rounded-lg bg-white px-3 py-2 ring-1 ring-slate-200 focus:outline-none focus:ring-2 focus:ring-slate-900";
const reais = (cent: number) => (cent / 100).toFixed(2).replace(".", ",");

/** Administração › Planos: preço, usuários, franquia de NFC-e e textos de cada plano, os adicionais (preço, dias de teste, franquia do Compras) e as notas avulsas. */
export default function AdminPlanos() {
	const [d, setD] = useState<Resposta | null>(null);
	const [msg, setMsg] = useState<{ ok: boolean; texto: string } | null>(null);
	const [ocupado, setOcupado] = useState(false);
	const carregar = () => api<Resposta>("/admin/planos").then(setD).catch((e) => setMsg({ ok: false, texto: (e as Error).message }));
	useEffect(() => {
		carregar();
	}, []);

	async function salvar(e: FormEvent<HTMLFormElement>) {
		e.preventDefault();
		if (!d) return;
		setMsg(null);
		const f = new FormData(e.currentTarget);
		const num = (k: string) => Number(String(f.get(k) ?? "").replace(/\D/g, "") || "0");
		const dinheiro = (k: string) => {
			const v = parseCent(String(f.get(k) ?? ""));
			if (!Number.isFinite(v) || v < 0) {
				const nome = k === "extra.preco" ? "preço da nota avulsa" : k.startsWith("mod.") ? `preço de ${d.adicionais.find((a) => k === `mod.${a.codigo}.preco`)?.nome}` : "preço";
				throw new Error(`Valor inválido em "${nome}"`);
			}
			return v;
		};
		let corpo;
		try {
			corpo = {
				planos: Object.fromEntries(
					d.planos.map((p) => [
						p.codigo,
						{
							nome: String(f.get(`${p.codigo}.nome`) ?? ""),
							precoCent: dinheiro(`${p.codigo}.preco`),
							usuarios: num(`${p.codigo}.usuarios`),
							nfceMes: num(`${p.codigo}.nfce`),
							descricao: String(f.get(`${p.codigo}.descricao`) ?? ""),
							relatoriosGerenciais: f.get(`${p.codigo}.relatorios`) === "on",
						},
					]),
				),
				notaExtraCent: dinheiro("extra.preco"),
				pacotesNfce: String(f.get("extra.pacotes") ?? "")
					.split(/[^\d]+/)
					.filter(Boolean)
					.map(Number),
				validadeCreditosDias: num("extra.validade"),
				adicionais: Object.fromEntries(
					d.adicionais.map((a) => [
						a.codigo,
						{ precoCent: dinheiro(`mod.${a.codigo}.preco`), testeDias: num(`mod.${a.codigo}.teste`), ...(a.notasMes !== undefined ? { notasMes: num(`mod.${a.codigo}.notas`) } : {}) },
					]),
				),
			};
		} catch (err) {
			setMsg({ ok: false, texto: (err as Error).message });
			return;
		}
		setOcupado(true);
		try {
			const r = await api<{ desatualizadas: number }>("/admin/planos", { method: "PUT", body: corpo });
			setMsg({
				ok: true,
				texto: `Planos e adicionais salvos. Valem para todo o sistema em até 30 segundos.${r.desatualizadas ? ` ${r.desatualizadas} assinatura(s) no Asaas estão com valor diferente: use o botão abaixo para atualizar.` : ""}`,
			});
			await carregar();
		} catch (err) {
			setMsg({ ok: false, texto: (err as Error).message });
		} finally {
			setOcupado(false);
		}
	}

	async function aplicar() {
		if (!d) return;
		if (!confirm(`Atualizar ${d.desatualizadas} assinatura(s) no Asaas para o preço atual de cada plano?\n\nMuda só as PRÓXIMAS mensalidades; a que já foi gerada fica com o valor antigo. Lembre de avisar os clientes com 30 dias de antecedência (Termos de Uso).`)) return;
		setMsg(null);
		setOcupado(true);
		try {
			let total = 0;
			let falhas: string[] = [];
			// até 40 por chamada: repete enquanto avançar
			for (let i = 0; i < 20; i++) {
				const r = await api<{ atualizadas: number; falhas: string[]; desatualizadas: number }>("/admin/planos/aplicar-assinaturas", { method: "POST", body: {} });
				total += r.atualizadas;
				falhas = r.falhas;
				if (!r.desatualizadas || !r.atualizadas) break;
			}
			setMsg({ ok: !falhas.length, texto: `${total} assinatura(s) atualizada(s).${falhas.length ? `\nNão foi possível atualizar:\n${falhas.join("\n")}` : ""}` });
			await carregar();
		} catch (err) {
			setMsg({ ok: false, texto: (err as Error).message });
		} finally {
			setOcupado(false);
		}
	}

	if (!d) return <p className="p-6 text-slate-500">{msg?.texto ?? "Carregando…"}</p>;

	return (
		<div className="h-full overflow-auto p-2 sm:p-4">
			<form key={JSON.stringify(d)} onSubmit={salvar} className="mx-auto max-w-5xl space-y-4">
				<div>
					<h1 className="text-2xl font-bold">Planos</h1>
					<p className="text-sm text-slate-500">
						Preço, usuários e NFC-e de cada plano. A mudança vale para todo o sistema em até 30 segundos, sem publicar.
						{d.atualizadoEm && ` Última alteração: ${new Date(d.atualizadoEm).toLocaleString("pt-BR")}${d.atualizadoPor ? ` por ${d.atualizadoPor}` : ""}.`}
					</p>
				</div>

				<div className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">
					{d.planos.map((p) => (
						<fieldset key={p.codigo} className="space-y-2 rounded-2xl bg-white p-4 ring-1 ring-slate-200">
							<legend className="px-1 text-xs font-semibold uppercase tracking-[0.15em] text-slate-500">{p.codigo}{p.codigo === "COMPLETO" ? " · com Financeiro, Notas e Compras" : ""}</legend>
							<label className="block text-sm">
								Nome
								<input name={`${p.codigo}.nome`} required minLength={2} maxLength={30} defaultValue={p.nome} className={input} />
							</label>
							<label className="block text-sm">
								Preço por mês (R$)
								<input name={`${p.codigo}.preco`} required inputMode="decimal" defaultValue={reais(p.precoCent)} readOnly={p.codigo === "GRATIS"} title={p.codigo === "GRATIS" ? "O Plano Grátis não tem mensalidade" : undefined} className={`${input} tabular-nums ${p.codigo === "GRATIS" ? "bg-slate-100 text-slate-500" : ""}`} />
							</label>
							<div className="grid grid-cols-2 gap-2">
								<label className="block text-sm">
									Usuários
									<input name={`${p.codigo}.usuarios`} type="number" required min={1} max={100} defaultValue={p.usuarios} className={`${input} tabular-nums`} />
								</label>
								<label className="block text-sm">
									NFC-e por mês
									<input name={`${p.codigo}.nfce`} type="number" required min={0} max={100000} defaultValue={p.nfceMes} readOnly={p.codigo === "GRATIS"} title={p.codigo === "GRATIS" ? "O Plano Grátis não emite NFC-e" : undefined} className={`${input} tabular-nums ${p.codigo === "GRATIS" ? "bg-slate-100 text-slate-500" : ""}`} />
								</label>
							</div>
							<p className="text-xs text-slate-500">NFC-e 0 = o plano não emite nota fiscal (só venda gerencial).</p>
							<p className="rounded-lg bg-slate-50 px-3 py-2 text-xs text-slate-600">
								Resumo automático para o cliente: <b>{p.nfceMes > 0 ? `${p.nfceMes} NFC-e por mês e cupom gerencial ilimitado.` : "Cupom gerencial ilimitado. Não emite NFC-e."}</b> (acompanha os números ao salvar)
							</p>
							<label className="block text-sm">
								Texto extra (opcional, aparece depois do resumo)
								<textarea name={`${p.codigo}.descricao`} maxLength={200} rows={2} defaultValue={p.descricao} placeholder="Ex.: Ideal para padarias e mercadinhos." className={input} />
							</label>
							<label className="flex items-start gap-2 rounded-lg bg-slate-50 px-3 py-2 text-sm">
								<input type="checkbox" name={`${p.codigo}.relatorios`} defaultChecked={!!p.relatoriosGerenciais} className="mt-0.5 h-4 w-4" />
								<span>
									<b>Relatórios gerenciais</b>
									<span className="block text-xs text-slate-500">Estoque valorizado, devedores, produtos para repor e lucro bruto, sem cobrança à parte. Padrão: ligado nos planos a partir de R$ 29.</span>
								</span>
							</label>
						</fieldset>
					))}
				</div>

				<fieldset className="space-y-2 rounded-2xl bg-white p-4 ring-1 ring-slate-200">
					<legend className="px-1 text-xs font-semibold uppercase tracking-[0.15em] text-slate-500">Adicionais</legend>
					<div className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">
						{d.adicionais.map((a) => (
							<div key={a.codigo} className="space-y-2 rounded-xl bg-slate-50 p-3 ring-1 ring-slate-200">
								<p className="text-sm font-semibold">{a.nome}</p>
								<div className={`grid gap-2 ${a.notasMes !== undefined ? "grid-cols-3" : "grid-cols-2"}`}>
									<label className="block text-sm">
										Preço por mês (R$)
										<input name={`mod.${a.codigo}.preco`} required inputMode="decimal" defaultValue={reais(a.precoCent)} className={`${input} tabular-nums`} />
									</label>
									<label className="block text-sm">
										Dias grátis
										<input name={`mod.${a.codigo}.teste`} type="number" required min={0} max={90} defaultValue={a.testeDias} className={`${input} tabular-nums`} />
									</label>
									{a.notasMes !== undefined && (
										<label className="block text-sm" title="Notas de fornecedor baixadas da SEFAZ por mês; passou disso, cada uma gasta 1 nota avulsa">
											Notas/mês
											<input name={`mod.${a.codigo}.notas`} type="number" required min={0} max={100000} defaultValue={a.notasMes} className={`${input} tabular-nums`} />
										</label>
									)}
								</div>
							</div>
						))}
					</div>
					<p className="text-xs text-slate-500">
						Preço e dias grátis valem para novas contratações e testes. Quem já assina um adicional continua com o valor gravado na assinatura dele no Asaas.
						No Compras, "Notas/mês" é a franquia de notas de fornecedor baixadas da SEFAZ; passou disso, cada nota gasta 1 nota avulsa.
					</p>
				</fieldset>

				<fieldset className="space-y-2 rounded-2xl bg-white p-4 ring-1 ring-slate-200">
					<legend className="px-1 text-xs font-semibold uppercase tracking-[0.15em] text-slate-500">Notas avulsas</legend>
					<div className="grid gap-3 sm:grid-cols-3">
						<label className="block text-sm">
							Preço de cada nota (R$)
							<input name="extra.preco" required inputMode="decimal" defaultValue={reais(d.notaExtraCent)} className={`${input} tabular-nums`} />
						</label>
						<label className="block text-sm">
							Pacotes à venda (quantidades)
							<input name="extra.pacotes" required defaultValue={d.pacotesNfce.join(", ")} className={`${input} tabular-nums`} />
						</label>
						<label className="block text-sm">
							Validade (dias)
							<input name="extra.validade" type="number" required min={1} max={3650} defaultValue={d.validadeCreditosDias} className={`${input} tabular-nums`} />
						</label>
					</div>
					<p className="text-xs text-slate-500">
						Acabou a franquia do mês, a próxima NFC-e fica bloqueada até a loja comprar um pacote por Pix (liberado na hora) ou receber cortesia (Lojas).
						As notas avulsas não zeram no fim do mês: valem a validade acima, contada da liberação. Hoje: {d.pacotesNfce.map((q) => `${q} = ${brl(q * d.notaExtraCent)}`).join(" · ")}.
						Mudar a validade só vale para pacotes novos.
					</p>
				</fieldset>

				{msg && <p className={`whitespace-pre-line rounded-lg p-3 text-sm ${msg.ok ? "bg-emerald-50 text-emerald-800" : "bg-red-50 text-red-800"}`}>{msg.texto}</p>}

				<button disabled={ocupado} className="w-full rounded-xl bg-slate-900 py-3 font-semibold text-white disabled:opacity-50">
					{ocupado ? "Salvando…" : "Salvar planos e adicionais"}
				</button>

				<div className="space-y-2 rounded-2xl bg-amber-50 p-4 text-sm text-amber-950 ring-1 ring-amber-200">
					<p>
						<b>Quem já assina continua pagando o valor gravado na assinatura do Asaas.</b> Clientes novos e trocas de plano já usam o preço novo.
						Pelos Termos de Uso, avise os clientes 30 dias antes de reajustar.
					</p>
					{d.desatualizadas > 0 ? (
						<>
							<p>
								{d.desatualizadas} assinatura(s) estão com valor diferente do plano
								{d.naoConferidas ? ` (${d.naoConferidas} ainda não conferida(s): assinadas antes desta tela existir)` : ""}.
							</p>
							<button type="button" disabled={ocupado} onClick={aplicar} className="rounded-lg bg-amber-600 px-4 py-2 font-semibold text-white hover:bg-amber-500 disabled:opacity-50">
								Atualizar assinaturas para o preço atual
							</button>
						</>
					) : (
						<p>Todas as assinaturas estão com o preço atual do plano.</p>
					)}
				</div>
			</form>
			<div className="mt-4">
				<AdminNcm />
			</div>
			<div className="mt-4">
				<AdminCest />
			</div>
		</div>
	);
}
