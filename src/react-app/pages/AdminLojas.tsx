import { useEffect, useState, type FormEvent } from "react";
import { api, brl, type SituacaoCobranca } from "../lib/api";
import { nomeMes, type Plano } from "./PlanoLoja";

interface Loja {
	id: string; cnpj: string; razao_social: string; nome_fantasia: string | null; uf: string; plano: string;
	ambiente: string; emissor: string; regime: string; regime_normal: string | null; criado_em: string; usuarios: number; nfce: number; avulsas: number; ultima_venda: string | null;
	nfceMes: number; nfce_mes_custom: number | null; usuariosMax: number; usuarios_custom: number | null; sefaz_dist_intervalo: number; pix_auto_liberado?: number; asaas_ligado?: number;
	conta: { extras: number; extrasCent: number; totalCent: number };
	cobranca: string; situacao: SituacaoCobranca; dia_vencimento: number | null; cortesia_motivo: string | null;
	modulos?: { modulo: string; status: string; teste_ate: string | null }[];
}

const SIT: Record<string, [string, string]> = {
	ISENTA: ["Cortesia (não paga)", "bg-violet-100 text-violet-800"],
	GRATIS: ["Plano Grátis", "bg-slate-100 text-slate-700"],
	TESTE: ["Teste", "bg-sky-100 text-sky-800"],
	TESTE_ACABOU: ["Teste acabou", "bg-red-100 text-red-800"],
	EM_DIA: ["Assinante em dia", "bg-emerald-100 text-emerald-800"],
	ATRASADA: ["Atrasada", "bg-amber-100 text-amber-900"],
	BLOQUEADA: ["Bloqueada", "bg-red-100 text-red-800"],
};
const dataBr = (d: string) => new Date(`${d}T12:00:00Z`).toLocaleDateString("pt-BR", { timeZone: "UTC" });
/** Mesma regra do servidor (primeiroVencimento em src/worker/lib/cobranca.ts). */
function primeiroVenc(testeAte: string | null, dia: number | null) {
	const hoje = hojeMais(0);
	let base = hoje;
	if (testeAte && testeAte >= hoje) {
		const x = new Date(`${testeAte}T12:00:00Z`);
		x.setUTCDate(x.getUTCDate() + 1);
		base = x.toISOString().slice(0, 10);
	}
	if (!dia) return base;
	const [a, m, d] = base.split("-").map(Number);
	return new Date(Date.UTC(a, m - 1 + (d > dia ? 1 : 0), dia, 12)).toISOString().slice(0, 10);
}
const hojeMais = (dias: number) => new Date(Date.now() - 3 * 3600e3 + dias * 86400e3).toISOString().slice(0, 10);
interface Resposta { mes: string; planos: Plano[]; notaExtraCent: number; lojas: Loja[]; totalCent: number }

const AMBIENTE: Record<string, string> = { SANDBOX: "Treino", HOMOLOGACAO: "Homologação", PRODUCAO: "Produção" };
const data = (iso: string | null) => (iso ? new Date(iso).toLocaleDateString("pt-BR") : "—");

/** Administração da plataforma: plano e uso de todas as lojas. Só aparece para quem está em ADMIN_EMAILS. */
/** Número editável na tabela: salva ao sair do campo ou com Enter (só se mudou). Vazio = null. */
function CampoNumero({ valor, placeholder, destaque, onSalvar }: { valor: number | null; placeholder?: string; destaque?: boolean; onSalvar: (v: number | null) => void }) {
	const [texto, setTexto] = useState(valor == null ? "" : String(valor));
	const [base, setBase] = useState(valor);
	if (base !== valor) {
		// a lista recarregou com outro valor
		setBase(valor);
		setTexto(valor == null ? "" : String(valor));
	}
	const salvar = () => {
		const v = texto.trim() === "" ? null : Number(texto.replace(/\D/g, ""));
		if (v !== valor) onSalvar(v);
	};
	return (
		<input
			value={texto}
			inputMode="numeric"
			placeholder={placeholder}
			onChange={(e) => setTexto(e.target.value.replace(/\D/g, ""))}
			onBlur={salvar}
			onKeyDown={(e) => e.key === "Enter" && e.currentTarget.blur()}
			className={`w-16 rounded-md bg-white px-1.5 py-0.5 text-right ring-1 ${destaque ? "font-semibold text-sky-800 ring-sky-400" : "ring-slate-200"}`}
		/>
	);
}

const NOME_ADICIONAL = { FINANCEIRO: "Financeiro", NOTAS: "NF-e/NFS-e + OS", OS: "Ordem de serviço", COMPRAS: "Compras", COMANDAS: "Mesas e comandas", ORCAMENTOS: "Orçamentos", CARDAPIO: "Cardápio digital" } as const;

export default function AdminLojas() {
	const [d, setD] = useState<Resposta | null>(null);
	const [filtro, setFiltro] = useState("");
	const [msg, setMsg] = useState<{ ok: boolean; texto: string } | null>(null);
	/** Assinatura pelo administrador esperando confirmação (mexe na cobrança do cliente no Asaas). */
	const [confirmar, setConfirmar] = useState<{ l: Loja; plano: string } | null>(null);
	const [ocupado, setOcupado] = useState(false);
	/** Cortesia de notas avulsas sendo lançada para esta loja. */
	const [cortesia, setCortesia] = useState<Loja | null>(null);
	const carregar = () => api<Resposta>("/admin/lojas").then(setD).catch((e) => setMsg({ ok: false, texto: (e as Error).message }));
	useEffect(() => {
		carregar();
	}, []);

	async function ajustar(l: Loja, rota: string, body: unknown, texto: string) {
		setMsg(null);
		setOcupado(true);
		try {
			await api(`/admin/lojas/${l.id}/${rota}`, { method: "PUT", body });
			setMsg({ ok: true, texto: `${l.nome_fantasia || l.razao_social}: ${texto}.` });
			await carregar();
		} catch (err) {
			setMsg({ ok: false, texto: (err as Error).message });
			await carregar();
		} finally {
			setOcupado(false);
		}
	}

	async function darCortesia(e: FormEvent<HTMLFormElement>) {
		e.preventDefault();
		if (!cortesia) return;
		const f = new FormData(e.currentTarget);
		setMsg(null);
		setOcupado(true);
		try {
			const quantidade = Number(f.get("quantidade"));
			const dias = Number(f.get("validade"));
			await api(`/admin/lojas/${cortesia.id}/nfce-cortesia`, {
				method: "POST",
				body: { quantidade, validadeDias: dias || undefined, observacao: String(f.get("observacao") ?? "") || undefined },
			});
			setMsg({ ok: true, texto: `${cortesia.nome_fantasia || cortesia.razao_social}: ${quantidade} NFC-e de cortesia liberadas.` });
			setCortesia(null);
			await carregar();
		} catch (err) {
			setMsg({ ok: false, texto: (err as Error).message });
		} finally {
			setOcupado(false);
		}
	}

	async function mudar(l: Loja, plano: string, assinar = false) {
		setMsg(null);
		setOcupado(true);
		try {
			await api(`/admin/lojas/${l.id}/plano`, { method: "PUT", body: { plano, assinar } });
			const nome = d!.planos.find((p) => p.codigo === plano)?.nome;
			setMsg({
				ok: true,
				texto:
					assinar || l.cobranca === "ASSINANTE"
						? `${l.nome_fantasia || l.razao_social}: assinatura no plano ${nome} feita no Asaas. O cliente recebe a fatura por e-mail.`
						: `${l.nome_fantasia || l.razao_social} agora está no plano ${nome} (sem cobrança).`,
			});
			setConfirmar(null);
			await carregar();
		} catch (e) {
			setMsg({ ok: false, texto: (e as Error).message });
		} finally {
			setOcupado(false);
		}
	}

	async function cobranca(l: Loja, valor: string) {
		setMsg(null);
		const nome = l.nome_fantasia || l.razao_social;
		let body: Record<string, unknown>;
		if (valor === "ISENTA") {
			const motivo = prompt(`Plano de ${nome} em cortesia: a loja não paga mensalidade nem notas extras (o limite de notas do plano continua).

Motivo (ex.: cliente estratégico, parceiro, indicação):`, l.cortesia_motivo ?? "Cliente estratégico");
			if (motivo === null) return;
			const assinante = l.cobranca === "ASSINANTE";
			if (assinante && !confirm(`${nome} paga assinatura no Asaas.

A assinatura será CANCELADA no Asaas (as mensalidades em aberto somem junto). Continuar?`)) return;
			body = { cobranca: "ISENTA", motivo, cancelarAssinatura: assinante };
		} else body = { cobranca: "TESTE", testeAte: hojeMais(Number(valor) - 1) };
		try {
			await api(`/admin/lojas/${l.id}/cobranca`, { method: "PUT", body });
			setMsg({ ok: true, texto: `${nome}: ${valor === "ISENTA" ? "plano em cortesia" : `teste grátis até ${new Date(`${body.testeAte}T12:00:00Z`).toLocaleDateString("pt-BR", { timeZone: "UTC" })}`}.` });
			await carregar();
		} catch (e) {
			setMsg({ ok: false, texto: (e as Error).message });
		}
	}

	async function emissor(l: Loja, valor: string) {
		setMsg(null);
		const nome = valor === "ACBR" ? "ACBr API" : "DevNota";
		if (!confirm(`Trocar o emissor de ${l.nome_fantasia || l.razao_social} para ${nome}?\n\nAs próximas NFC-e saem pela ${nome}. A loja precisa salvar de novo o Cadastro fiscal e enviar o certificado para emitir fora do modo treino. As notas já emitidas continuam no emissor antigo.`)) return;
		try {
			await api(`/admin/lojas/${l.id}/emissor`, { method: "PUT", body: { emissor: valor } });
			setMsg({ ok: true, texto: `${l.nome_fantasia || l.razao_social}: emissor alterado para ${nome}. Peça à loja para refazer o Cadastro fiscal e enviar o certificado.` });
			await carregar();
		} catch (e) {
			setMsg({ ok: false, texto: (e as Error).message });
		}
	}

	async function regime(l: Loja, valor: string) {
		setMsg(null);
		const [novo, normal] = valor.split(":");
		const nome = novo === "NORMAL" ? `Regime Normal (Lucro ${normal === "REAL" ? "Real" : "Presumido"})` : novo === "MEI" ? "MEI" : "Simples Nacional";
		if (!confirm(`Trocar o regime de ${l.nome_fantasia || l.razao_social} para ${nome}?\n\nUse quando o cadastro na Receita mudou (ex.: empresa excluída do Simples). Os perfis fiscais são convertidos (CSOSN ⇄ CST e PIS/COFINS) e o contador deve revisá-los em Configurações › Reforma tributária. A loja precisa salvar de novo o Cadastro fiscal.`)) return;
		try {
			const r = await api<{ perfis: number }>(`/admin/lojas/${l.id}/regime`, { method: "PUT", body: { regime: novo, regimeNormal: normal || null } });
			setMsg({ ok: true, texto: `${l.nome_fantasia || l.razao_social}: regime alterado para ${nome} (${r.perfis} perfis fiscais convertidos). Peça à loja para revisar os perfis e salvar de novo o Cadastro fiscal.` });
			await carregar();
		} catch (e) {
			setMsg({ ok: false, texto: (e as Error).message });
		}
	}

	async function adicional(l: Loja, modulo: keyof typeof NOME_ADICIONAL, acao: string) {
		if (!acao) return;
		setMsg(null);
		const nome = NOME_ADICIONAL[modulo];
		const dias = acao === "TESTE" ? Number(prompt(`Teste de ${nome} por quantos dias?`, "7")) : undefined;
		if (acao === "TESTE" && !(dias && dias > 0)) return;
		if (acao === "DESLIGAR" && !confirm(`Desligar ${nome} de ${l.nome_fantasia || l.razao_social}? Se a loja paga, a assinatura do adicional é cancelada.`)) return;
		const pago = l.modulos?.find((m) => m.modulo === modulo)?.status === "ATIVO";
		if (pago && acao !== "DESLIGAR" && !confirm(`${l.nome_fantasia || l.razao_social} paga ${nome}.

A assinatura deste adicional será CANCELADA no Asaas (a mensalidade em aberto some junto) e ele fica ${acao === "CORTESIA" ? "como cortesia" : `em teste por ${dias} dias`}. Continuar?`)) return;
		try {
			await api(`/admin/lojas/${l.id}/modulos/${modulo.toLowerCase()}`, { method: "PUT", body: { acao, dias, cancelarAssinatura: pago } });
			setMsg({ ok: true, texto: `${l.nome_fantasia || l.razao_social}: ${nome} ${acao === "CORTESIA" ? "liberado como cortesia" : acao === "TESTE" ? `em teste por ${dias} dias` : "desligado"}.` });
			await carregar();
		} catch (e) {
			setMsg({ ok: false, texto: (e as Error).message });
		}
	}

	async function vencimento(l: Loja, valor: string) {
		setMsg(null);
		const dia = valor ? Number(valor) : null;
		try {
			const r = await api<{ proximoVencimento: string | null }>(`/admin/lojas/${l.id}/vencimento`, { method: "PUT", body: { dia } });
			const prox = r.proximoVencimento ? ` Próxima mensalidade: ${new Date(`${r.proximoVencimento}T12:00:00Z`).toLocaleDateString("pt-BR", { timeZone: "UTC" })}.` : "";
			setMsg({ ok: true, texto: `${l.nome_fantasia || l.razao_social}: ${dia ? `vencimento todo dia ${dia}.` : "vencimento automático (dia seguinte ao fim do teste)."}${prox}` });
			await carregar();
		} catch (e) {
			setMsg({ ok: false, texto: (e as Error).message });
		}
	}

	if (!d) return <p className="p-6 text-slate-500">{msg?.texto ?? "Carregando…"}</p>;
	const f = filtro.trim().toLowerCase();
	const lojas = d.lojas.filter((l) => !f || `${l.razao_social} ${l.nome_fantasia ?? ""} ${l.cnpj}`.toLowerCase().includes(f));
	const porPlano = d.planos.map((p) => ({ ...p, n: d.lojas.filter((l) => l.plano === p.codigo).length }));

	return (
		<div className="h-full overflow-auto p-2 sm:p-4">
			<div className="mx-auto max-w-6xl space-y-4">
				<div className="flex flex-wrap items-end justify-between gap-3">
					<div>
						<h1 className="text-2xl font-bold">Lojas e planos</h1>
						<p className="text-sm text-slate-500">Administração do PDV SigaExpress · {nomeMes(d.mes)}</p>
					</div>
					<input value={filtro} onChange={(e) => setFiltro(e.target.value)} placeholder="Buscar por nome ou CNPJ" className="w-full rounded-xl bg-white px-4 py-2 ring-1 ring-slate-200 sm:w-72" />
				</div>

				<div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
					<div className="rounded-2xl bg-slate-900 p-4 text-white">
						<div className="text-xs uppercase tracking-[0.15em] text-emerald-300/80">Previsão do mês</div>
						<div className="text-2xl font-bold tabular-nums">{brl(d.totalCent)}</div>
						<div className="text-xs text-slate-400">{d.lojas.length} loja(s)</div>
					</div>
					{porPlano.map((p) => (
						<div key={p.codigo} className="rounded-2xl bg-white p-4 ring-1 ring-slate-200">
							<div className="text-xs uppercase tracking-[0.15em] text-slate-500">{p.nome}</div>
							<div className="text-2xl font-bold tabular-nums">{p.n}</div>
							<div className="text-xs text-slate-500">{brl(p.precoCent)}/mês</div>
						</div>
					))}
				</div>

				{cortesia && (
					<form onSubmit={darCortesia} className="flex flex-wrap items-end gap-3 rounded-2xl bg-sky-50 p-4 ring-1 ring-sky-300">
						<p className="w-full text-sm text-sky-950">
							NFC-e de cortesia para <strong>{cortesia.nome_fantasia || cortesia.razao_social}</strong>: liberadas na hora, sem cobrança. Usadas depois que a franquia do mês acaba.
						</p>
						<label className="text-sm">
							Quantidade
							<input name="quantidade" type="number" min={1} max={10000} required defaultValue={10} className="block w-28 rounded-lg bg-white px-2 py-1.5 ring-1 ring-slate-200" />
						</label>
						<label className="text-sm">
							Validade (dias)
							<input name="validade" type="number" min={1} max={3650} placeholder="padrão" className="block w-28 rounded-lg bg-white px-2 py-1.5 ring-1 ring-slate-200" />
						</label>
						<label className="min-w-48 flex-1 text-sm">
							Observação
							<input name="observacao" maxLength={200} placeholder="ex.: compensação pela instabilidade" className="block w-full rounded-lg bg-white px-2 py-1.5 ring-1 ring-slate-200" />
						</label>
						<button disabled={ocupado} className="rounded-xl bg-sky-700 px-4 py-2 font-semibold text-white hover:bg-sky-600 disabled:opacity-50">
							Liberar cortesia
						</button>
						<button type="button" onClick={() => setCortesia(null)} className="rounded-xl px-3 py-2 text-slate-600 hover:bg-white">
							Voltar
						</button>
					</form>
				)}
				{confirmar && (() => {
					const p = d.planos.find((x) => x.codigo === confirmar.plano)!;
					const assinante = confirmar.l.cobranca === "ASSINANTE";
					return (
						<div className="flex flex-wrap items-center justify-between gap-3 rounded-xl bg-emerald-50 p-4 ring-1 ring-emerald-300">
							<p className="text-sm text-emerald-950">
								{assinante ? "Mudar" : "Assinar"} <strong>{confirmar.l.nome_fantasia || confirmar.l.razao_social}</strong> no plano <strong>{p.nome}</strong> por{" "}
								<strong>{brl(p.precoCent)}/mês</strong> no Asaas.{" "}
								{assinante
									? "A mensalidade em aberto passa para o novo valor."
									: `1ª mensalidade em ${dataBr(primeiroVenc(confirmar.l.situacao.testeAte, confirmar.l.dia_vencimento))}; o cliente recebe a fatura por e-mail.`}
							</p>
							<div className="flex gap-2">
								<button disabled={ocupado} onClick={() => mudar(confirmar.l, confirmar.plano, !assinante)} className="rounded-xl bg-emerald-600 px-4 py-2 font-semibold text-white hover:bg-emerald-500 disabled:opacity-50">
									{ocupado ? "Aguarde…" : "Confirmar"}
								</button>
								<button onClick={() => setConfirmar(null)} className="rounded-xl px-4 py-2 font-medium text-slate-600 hover:bg-white">
									Cancelar
								</button>
							</div>
						</div>
					);
				})()}
				{msg && <p className={`rounded-xl p-3 text-sm ${msg.ok ? "bg-emerald-50 text-emerald-800" : "bg-red-50 text-red-800"}`}>{msg.texto}</p>}

				<div className="overflow-x-auto rounded-2xl bg-white ring-1 ring-slate-200">
					<table className="w-full min-w-[56rem] text-sm">
						<thead className="border-b border-slate-200 text-left text-xs uppercase tracking-wide text-slate-500">
							<tr>
								<th className="px-4 py-3">Loja</th>
								<th className="px-3 py-3">Ambiente</th>
								<th className="px-3 py-3 text-right">Usuários</th>
								<th className="px-3 py-3 text-right" title="NFC-e + NF-e + NFS-e de produção no mês">Notas no mês</th>
								<th className="px-3 py-3 text-right">Valor do mês</th>
								<th className="px-3 py-3">Última venda</th>
								<th className="px-3 py-3">Cobrança</th>
								<th className="px-4 py-3">Plano</th>
							</tr>
						</thead>
						<tbody className="divide-y divide-slate-100">
							{lojas.map((l) => {
								const p = d.planos.find((x) => x.codigo === l.plano)!;
								return (
									<tr key={l.id}>
										<td className="px-4 py-3">
											<div className="font-medium">{l.nome_fantasia || l.razao_social}</div>
											<div className="text-xs text-slate-500">
												{l.cnpj} · {l.uf} · desde {data(l.criado_em)}
											</div>
										</td>
										<td className="px-3 py-3">
											{AMBIENTE[l.ambiente] ?? l.ambiente}
											<select
												value={l.emissor}
												onChange={(e) => emissor(l, e.target.value)}
												title="Emissor da NFC-e desta loja"
												className="mt-1 block rounded-lg bg-white px-2 py-1 text-xs ring-1 ring-slate-200"
											>
												<option value="ACBR">Emissor: ACBr API (padrão)</option>
												<option value="DEVNOTA">Emissor: DevNota</option>
											</select>
											<select
												value={l.regime === "NORMAL" ? `NORMAL:${l.regime_normal ?? "PRESUMIDO"}` : l.regime}
												onChange={(e) => regime(l, e.target.value)}
												title="Regime tributário da loja (deve ser igual ao da Receita)"
												className="mt-1 block rounded-lg bg-white px-2 py-1 text-xs ring-1 ring-slate-200"
											>
												<option value="SIMPLES">Simples Nacional</option>
												<option value="MEI">MEI</option>
												<option value="NORMAL:PRESUMIDO">Lucro Presumido</option>
												<option value="NORMAL:REAL">Lucro Real</option>
											</select>
											{(["FINANCEIRO", "NOTAS", "COMPRAS", "COMANDAS", "ORCAMENTOS", "CARDAPIO", ...(l.modulos?.some((m) => m.modulo === "OS" && m.status !== "CANCELADO") ? (["OS"] as const) : [])] as const).map((mod) => {
												const x = l.modulos?.find((m) => m.modulo === mod);
												const n = NOME_ADICIONAL[mod];
												const rot = !x || x.status === "CANCELADO" ? `${n}: não` : x.status === "ATIVO" ? `${n}: pago` : x.status === "CORTESIA" ? `${n}: cortesia` : `${n}: teste até ${x.teste_ate?.split("-").reverse().join("/")}`;
												return (
													<select key={mod} value="" onChange={(e) => adicional(l, mod, e.target.value)} title={`Adicional ${n} desta loja`} className={`mt-1 block rounded-lg px-2 py-1 text-xs ring-1 ${x && x.status !== "CANCELADO" ? "bg-emerald-50 ring-emerald-200" : "bg-white ring-slate-200"}`}>
														<option value="">{rot}</option>
														<option value="CORTESIA">Liberar como cortesia</option>
														<option value="TESTE">Dar teste grátis…</option>
														<option value="DESLIGAR">Desligar</option>
													</select>
												);
											})}
											{l.modulos?.some((m) => m.modulo === "COMPRAS" && (m.status === "ATIVO" || m.status === "CORTESIA")) && (
												<select
													value={l.sefaz_dist_intervalo ?? 0}
													onChange={(e) => ajustar(l, "sefaz-intervalo", { horas: Number(e.target.value) }, `busca automática na SEFAZ a cada ${Number(e.target.value) || 24} h`)}
													title="De quanto em quanto tempo a busca automática traz as notas de entrada desta loja (só a administração muda). Cada busca sem nota nova gasta 0,1 crédito da ACBr."
													className="mt-1 block rounded-lg bg-white px-2 py-1 text-xs ring-1 ring-slate-200"
												>
													<option value={0}>SEFAZ: 1x por dia (padrão)</option>
													{[1, 2, 4, 6, 12, 24].map((h) => (
														<option key={h} value={h}>SEFAZ: a cada {h} h</option>
													))}
												</select>
											)}
											<label
												className={`mt-1 flex w-fit cursor-pointer items-center gap-1.5 rounded-lg px-2 py-1 text-xs ring-1 ${l.pix_auto_liberado ? "bg-emerald-50 ring-emerald-200" : "bg-white ring-slate-200"}`}
												title="Pix com confirmação automática no caixa (Asaas da própria loja). Só a administração libera; depois o gerente liga a conta Asaas em Configurações."
											>
												<input
													type="checkbox"
													checked={!!l.pix_auto_liberado}
													disabled={ocupado}
													onChange={(e) => ajustar(l, "pix-auto", { liberado: e.target.checked }, e.target.checked ? "Pix automático liberado" : "Pix automático desligado")}
												/>
												Pix automático
												{l.pix_auto_liberado ? <span className="text-slate-500">· {l.asaas_ligado ? "Asaas ligado" : "falta a loja ligar o Asaas"}</span> : null}
											</label>
										</td>
										<td className={`px-3 py-3 text-right tabular-nums ${l.usuarios > l.usuariosMax ? "font-semibold text-amber-700" : ""}`}>
											<div title="Usuários ativos / limite da loja">
												{l.usuarios}/{l.usuariosMax}
											</div>
											<label className="mt-1 flex items-center justify-end gap-1 text-xs font-normal text-slate-500" title={`Limite de usuários só desta loja, sem mudar o preço. Vazio = o do plano (${p.usuarios}).`}>
												limite
												<CampoNumero
													valor={l.usuarios_custom}
													placeholder={String(p.usuarios)}
													destaque={l.usuarios_custom != null}
													onSalvar={(v) => ajustar(l, "usuarios", { usuarios: v }, v == null ? `limite de usuários volta ao do plano (${p.usuarios})` : `limite de ${v} usuários${v < l.usuarios ? ` (a loja tem ${l.usuarios} ativos: os atuais continuam, só não entra nenhum novo)` : ""}`)}
												/>
											</label>
										</td>
										<td className={`px-3 py-3 text-right tabular-nums ${l.conta.extras ? "font-semibold text-amber-700" : ""}`}>
											<div title="Notas do plano usadas no mês (NFC-e + NF-e + NFS-e) / franquia mensal">
												{l.nfce}/{l.nfceMes}
											</div>
											{l.conta.extras > 0 && <div className="text-xs font-normal">+{l.conta.extras} extra(s)</div>}
											<label className="mt-1 flex items-center justify-end gap-1 text-xs font-normal text-slate-500" title={`Franquia mensal só desta loja. Vazio = a do plano (${p.nfceMes}).`}>
												por mês
												<CampoNumero
													valor={l.nfce_mes_custom}
													placeholder={String(p.nfceMes)}
													destaque={l.nfce_mes_custom != null}
													onSalvar={(v) => ajustar(l, "nfce-franquia", { nfceMes: v }, v == null ? `franquia volta à do plano (${p.nfceMes})` : `franquia de ${v} NFC-e por mês`)}
												/>
											</label>
											<label className="mt-1 flex items-center justify-end gap-1 text-xs font-normal text-slate-500" title="Saldo de notas avulsas: digite o novo total (para mais ou para menos)">
												avulsas
												<CampoNumero
													valor={l.avulsas}
													onSalvar={(v) => ajustar(l, "nfce-saldo", { saldo: v ?? 0 }, `saldo de ${v ?? 0} nota(s) avulsa(s)`)}
												/>
											</label>
											<button onClick={() => setCortesia(l)} className="text-xs font-semibold text-sky-700 underline hover:text-sky-900">
												+ cortesia
											</button>
										</td>
										<td className="px-3 py-3 text-right font-semibold tabular-nums">{l.cobranca === "ISENTA" ? <span className="text-violet-700" title={`Sem cobrança. Pela tabela seria ${brl(l.conta.totalCent)}`}>cortesia</span> : brl(l.conta.totalCent)}</td>
										<td className="px-3 py-3 text-slate-600">{data(l.ultima_venda)}</td>
										<td className="px-3 py-3">
											<span className={`inline-block rounded-full px-2 py-0.5 text-xs font-semibold ${SIT[l.situacao.estado]?.[1] ?? ""}`}>
												{SIT[l.situacao.estado]?.[0] ?? l.situacao.estado}
											</span>
											{l.cobranca === "ISENTA" && l.cortesia_motivo && <div className="max-w-[12rem] text-xs text-violet-800" title="Motivo da cortesia">{l.cortesia_motivo}</div>}
											{l.situacao.testeAte && l.situacao.estado === "TESTE" && <div className="text-xs text-slate-500">até {new Date(`${l.situacao.testeAte}T12:00:00Z`).toLocaleDateString("pt-BR", { timeZone: "UTC" })}</div>}
											{l.cobranca !== "ISENTA" && (
												<select
													value={l.dia_vencimento ?? ""}
													onChange={(e) => vencimento(l, e.target.value)}
													title="Dia do vencimento da mensalidade"
													className="mt-1 block rounded-lg bg-white px-2 py-1 text-xs ring-1 ring-slate-200"
												>
													<option value="">Vence: automático</option>
													{Array.from({ length: 28 }, (_, i) => i + 1).map((n) => (
														<option key={n} value={n}>
															Vence todo dia {n}
														</option>
													))}
												</select>
											)}
											{l.cobranca === "ASSINANTE" ? (
												<select value="" onChange={(e) => e.target.value && cobranca(l, e.target.value)} className="mt-1 block rounded-lg bg-white px-2 py-1 text-xs ring-1 ring-slate-200">
													<option value="">Alterar…</option>
													<option value="ISENTA">Dar plano como cortesia (cancela a assinatura)</option>
												</select>
											) : (
												<select value="" onChange={(e) => e.target.value && cobranca(l, e.target.value)} className="mt-1 block rounded-lg bg-white px-2 py-1 text-xs ring-1 ring-slate-200">
													<option value="">Alterar…</option>
													<option value="ISENTA">{l.cobranca === "ISENTA" ? "Alterar o motivo da cortesia" : "Dar plano como cortesia (cliente estratégico)"}</option>
													<option value="14">{l.cobranca === "ISENTA" ? "Encerrar cortesia: " : ""}Teste de 14 dias a partir de hoje</option>
													<option value="30">{l.cobranca === "ISENTA" ? "Encerrar cortesia: " : ""}Teste de 30 dias a partir de hoje</option>
													<option value="40">{l.cobranca === "ISENTA" ? "Encerrar cortesia: " : ""}40 dias grátis (venda pelo marketplace: 1ª mensalidade bonificada)</option>
													<option value="60">{l.cobranca === "ISENTA" ? "Encerrar cortesia: " : ""}Teste de 60 dias a partir de hoje</option>
													<option value="90">{l.cobranca === "ISENTA" ? "Encerrar cortesia: " : ""}Teste de 90 dias a partir de hoje</option>
												</select>
											)}
										</td>
										<td className="px-4 py-3">
											<select
												value={l.plano}
												title={l.cobranca === "ASSINANTE" ? "Assinante: a assinatura no Asaas acompanha (pede confirmação)" : "Libera os recursos do plano, sem cobrança"}
												onChange={(e) => (l.cobranca === "ASSINANTE" ? setConfirmar({ l, plano: e.target.value }) : mudar(l, e.target.value))} className="rounded-lg bg-white px-2 py-1.5 ring-1 ring-slate-200">
												{d.planos.map((x) => (
													<option key={x.codigo} value={x.codigo}>
														{x.nome} · {brl(x.precoCent)}
													</option>
												))}
											</select>
											{l.cobranca === "TESTE" && (
												<button onClick={() => setConfirmar({ l, plano: l.plano })} className="mt-1 block text-xs font-semibold text-emerald-700 underline hover:text-emerald-900">
													Assinar pela loja no Asaas
												</button>
											)}
										</td>
									</tr>
								);
							})}
							{!lojas.length && (
								<tr>
									<td colSpan={8} className="px-4 py-8 text-center text-slate-500">Nenhuma loja encontrada</td>
								</tr>
							)}
						</tbody>
					</table>
				</div>
			</div>
		</div>
	);
}
