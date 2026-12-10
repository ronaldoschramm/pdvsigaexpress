import { useEffect, useMemo, useRef, useState } from "react";
import { api, brl, parseCent, parseQtd, type Me, type Product } from "../lib/api";
import { cabecalhoLoja } from "../lib/cupomLoja";
import { filtrarClientes, telFmt, type Cliente } from "../lib/clientes";
import { papelAtual } from "../lib/impressao";
import { aplicarPromocoes, usePromocoes } from "../lib/promocoes";

/**
 * Orçamento / pré-venda (todos os planos): o vendedor monta com os preços do dia, manda pelo WhatsApp ou imprime,
 * e o caixa finaliza digitando O + número. Não reserva estoque.
 */
interface Item { product_id: string; descricao: string; unidade: string; qtd_milesimos: number; preco_cent: number; desconto_promo_cent?: number }
interface Orcamento {
	id: string; numero: number; status: "ABERTO" | "VENDIDO" | "CANCELADO"; vencido: boolean; customer_id: string | null;
	cliente_nome: string | null; cliente_telefone: string | null; cliente_doc: string | null; validade: string; observacao: string | null;
	desconto_cent: number; total_cent: number; vendedor: string | null; criado_em: string; vendido_em: string | null; itens_qtd?: number; itens?: Item[];
}
type Filtro = "ABERTO" | "VENDIDO" | "CANCELADO" | "TODOS";

const inp = "w-full rounded-lg bg-white px-3 py-2 ring-1 ring-slate-200 focus:outline-none focus:ring-2 focus:ring-emerald-500";
const btn = "rounded-xl px-4 py-2.5 font-semibold disabled:opacity-50";
const dataBr = (d: string) => d.slice(0, 10).split("-").reverse().join("/");
const fracionado = (un: string) => !["UN", "CX", "PC"].includes(un);
const qtdFmt = (m: number, un: string) => (m / 1000).toLocaleString("pt-BR", { minimumFractionDigits: fracionado(un) ? 3 : 0, maximumFractionDigits: 3 });
/** Valor do item já com a promoção do dia do orçamento. */
const valorItem = (i: Item) => Math.round((i.preco_cent * i.qtd_milesimos) / 1000) - (i.desconto_promo_cent ?? 0);
const promoTxt = (i: Item) => (i.desconto_promo_cent ? ` (promoção −${brl(i.desconto_promo_cent)})` : "");
const so = (s: string | null | undefined) => (s ?? "").replace(/\D/g, "");

export default function Orcamentos({ me }: { me: Me }) {
	const [filtro, setFiltro] = useState<Filtro>("ABERTO");
	const [busca, setBusca] = useState("");
	const [lista, setLista] = useState<Orcamento[] | null>(null);
	const [validadePadrao, setValidadePadrao] = useState("");
	const [aberto, setAberto] = useState<Orcamento | "novo" | null>(null);
	const [erro, setErro] = useState("");

	const carregar = () =>
		api<{ orcamentos: Orcamento[]; validadePadrao: string }>(`/orcamentos?status=${filtro}&q=${encodeURIComponent(busca.trim())}`)
			.then((r) => (setLista(r.orcamentos), setValidadePadrao(r.validadePadrao), setErro("")))
			.catch((e) => setErro((e as Error).message));
	useEffect(() => {
		const t = setTimeout(carregar, busca ? 300 : 0);
		return () => clearTimeout(t);
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, [filtro, busca]);

	async function abrir(o: Orcamento) {
		try {
			setAberto(await api<Orcamento>(`/orcamentos/${o.id}`));
		} catch (e) {
			setErro((e as Error).message);
		}
	}

	if (aberto)
		return (
			<Editor
				me={me}
				inicial={aberto === "novo" ? null : aberto}
				validadePadrao={validadePadrao}
				onFechar={() => (setAberto(null), carregar())}
			/>
		);

	return (
		<div className="h-full overflow-auto p-2 sm:p-4">
			<div className="mx-auto max-w-5xl space-y-4">
				<div className="flex flex-wrap items-end justify-between gap-3">
					<div>
						<h1 className="text-2xl font-bold">Orçamentos</h1>
						<p className="text-sm text-slate-500">Monte o pedido, envie ao cliente e finalize no caixa digitando <b>O</b> e o número (ex.: O12).</p>
					</div>
					<button onClick={() => setAberto("novo")} className={`${btn} bg-emerald-600 text-white shadow-sm hover:bg-emerald-500`}>
						Novo orçamento
					</button>
				</div>

				<div className="flex flex-wrap items-center gap-2">
					<div className="flex rounded-xl bg-white p-1 ring-1 ring-slate-200">
						{(
							[
								["ABERTO", "Em aberto"],
								["VENDIDO", "Vendidos"],
								["CANCELADO", "Cancelados"],
								["TODOS", "Todos"],
							] as const
						).map(([k, t]) => (
							<button key={k} onClick={() => setFiltro(k)} className={`rounded-lg px-3 py-1.5 text-sm font-medium ${filtro === k ? "bg-slate-900 text-white" : "text-slate-600 hover:text-slate-900"}`}>
								{t}
							</button>
						))}
					</div>
					<input value={busca} onChange={(e) => setBusca(e.target.value)} placeholder="Número, cliente ou produto" className={`${inp} sm:w-72`} />
				</div>

				{erro && <p className="rounded-xl bg-red-50 p-3 text-sm text-red-800">{erro}</p>}

				<div className="overflow-x-auto rounded-2xl bg-white ring-1 ring-slate-200">
					<table className="w-full min-w-[40rem] text-sm">
						<thead className="border-b border-slate-200 text-left text-xs uppercase tracking-wide text-slate-500">
							<tr>
								<th className="px-4 py-3">Nº</th>
								<th className="px-3 py-3">Cliente</th>
								<th className="px-3 py-3 text-right">Itens</th>
								<th className="px-3 py-3 text-right">Total</th>
								<th className="px-3 py-3">Validade</th>
								<th className="px-3 py-3">Vendedor</th>
							</tr>
						</thead>
						<tbody className="divide-y divide-slate-100">
							{(lista ?? []).map((o) => (
								<tr key={o.id} onClick={() => abrir(o)} className="cursor-pointer hover:bg-slate-50">
									<td className="px-4 py-2.5 font-bold tabular-nums">{o.numero}</td>
									<td className="px-3 py-2.5">
										<div className="font-medium">{o.cliente_nome || <span className="text-slate-400">sem cliente</span>}</div>
										{o.cliente_telefone && <div className="text-xs text-slate-500">{telFmt(o.cliente_telefone)}</div>}
									</td>
									<td className="px-3 py-2.5 text-right tabular-nums">{o.itens_qtd}</td>
									<td className="px-3 py-2.5 text-right font-semibold tabular-nums">{brl(o.total_cent)}</td>
									<td className="px-3 py-2.5">
										<Situacao o={o} />
									</td>
									<td className="px-3 py-2.5 text-slate-600">{o.vendedor ?? "—"}</td>
								</tr>
							))}
							{lista && !lista.length && (
								<tr>
									<td colSpan={6} className="px-4 py-10 text-center text-slate-500">
										{busca ? "Nenhum orçamento encontrado." : filtro === "ABERTO" ? "Nenhum orçamento em aberto. Clique em Novo orçamento." : "Nada por aqui."}
									</td>
								</tr>
							)}
							{!lista && (
								<tr>
									<td colSpan={6} className="px-4 py-10 text-center text-slate-500">Carregando…</td>
								</tr>
							)}
						</tbody>
					</table>
				</div>
			</div>
		</div>
	);
}

function Situacao({ o }: { o: Orcamento }) {
	if (o.status === "VENDIDO") return <span className="rounded-full bg-emerald-100 px-2 py-0.5 text-xs font-medium text-emerald-800">vendido{o.vendido_em ? ` em ${dataBr(o.vendido_em)}` : ""}</span>;
	if (o.status === "CANCELADO") return <span className="rounded-full bg-slate-100 px-2 py-0.5 text-xs font-medium text-slate-600">cancelado</span>;
	return (
		<span className={`rounded-full px-2 py-0.5 text-xs font-medium ${o.vencido ? "bg-red-100 text-red-800" : "bg-sky-100 text-sky-800"}`}>
			{o.vencido ? "vencido em" : "até"} {dataBr(o.validade)}
		</span>
	);
}

/* ---------------- Montar / editar ---------------- */

function Editor({ me, inicial, validadePadrao, onFechar }: { me: Me; inicial: Orcamento | null; validadePadrao: string; onFechar: () => void }) {
	const [orc, setOrc] = useState<Orcamento | null>(inicial);
	const editavel = !orc || orc.status === "ABERTO";
	const [produtos, setProdutos] = useState<Product[]>([]);
	const [clientes, setClientes] = useState<Cliente[]>([]);
	const [itens, setItens] = useState<Item[]>(inicial?.itens ?? []);
	const [customerId, setCustomerId] = useState<string | null>(inicial?.customer_id ?? null);
	const [nome, setNome] = useState(inicial?.cliente_nome ?? "");
	const [telefone, setTelefone] = useState(inicial?.cliente_telefone ? telFmt(inicial.cliente_telefone) : "");
	const [doc, setDoc] = useState(inicial?.cliente_doc ?? "");
	const [validade, setValidade] = useState(inicial?.validade ?? validadePadrao);
	const [obs, setObs] = useState(inicial?.observacao ?? "");
	const [desconto, setDesconto] = useState(inicial?.desconto_cent ? (inicial.desconto_cent / 100).toFixed(2).replace(".", ",") : "");
	const [termo, setTermo] = useState("");
	const [verClientes, setVerClientes] = useState(false);
	const [msg, setMsg] = useState<{ ok: boolean; texto: string } | null>(null);
	const [ocupado, setOcupado] = useState(false);
	const [alterado, setAlterado] = useState(false);
	const buscaRef = useRef<HTMLInputElement>(null);

	useEffect(() => {
		api<{ products: Product[] }>("/products").then((r) => setProdutos(r.products.filter((p) => p.ativo))).catch(() => undefined);
		api<{ clientes: Cliente[] }>("/clientes").then((r) => setClientes(r.clientes)).catch(() => undefined);
		if (!inicial) setTimeout(() => buscaRef.current?.focus(), 0);
	}, [inicial]);

	const mexeu = <T,>(f: (v: T) => void) => (v: T) => (f(v), setAlterado(true), setMsg(null));
	const sugestoes = useMemo(() => {
		const t = termo.trim().toLowerCase();
		if (!t) return [];
		const exato = produtos.filter((p) => p.ean === termo.trim() || p.codigo === termo.trim());
		if (exato.length) return exato;
		const partes = t.split(/\s+/);
		return produtos.filter((p) => partes.every((x) => `${p.descricao} ${p.codigo ?? ""}`.toLowerCase().includes(x))).slice(0, 8);
	}, [termo, produtos]);
	const clientesAchados = useMemo(() => (verClientes ? filtrarClientes(clientes, nome).slice(0, 6) : []), [verClientes, clientes, nome]);

	function incluir(p: Product) {
		setItens((l) => {
			const i = l.findIndex((x) => x.product_id === p.id);
			if (i >= 0) return l.map((x, n) => (n === i ? { ...x, qtd_milesimos: x.qtd_milesimos + 1000 } : x));
			return [...l, { product_id: p.id, descricao: p.descricao, unidade: p.unidade, qtd_milesimos: 1000, preco_cent: p.preco_cent }];
		});
		setTermo("");
		setAlterado(true);
		setMsg(null);
		buscaRef.current?.focus();
	}

	// Promoções de hoje: prévia enquanto monta (ao salvar, o servidor confirma); orçamento salvo mostra as dele
	const { promocoes, agora } = usePromocoes(me.tenant.id);
	const itensVer = useMemo(
		() =>
			orc && !alterado
				? itens
				: ((r) => itens.map((i, k) => ({ ...i, desconto_promo_cent: r[k].descontoCent })))(
						aplicarPromocoes(itens.map((i) => ({ productId: i.product_id, qtdMilesimos: i.qtd_milesimos, precoCent: i.preco_cent })), promocoes, agora),
					),
		[itens, orc, alterado, promocoes, agora],
	);
	const bruto = itensVer.reduce((a, i) => a + valorItem(i), 0);
	const descCent = desconto.trim() ? parseCent(desconto) : 0;
	const total = bruto - (Number.isFinite(descCent) ? descCent : 0);

	async function salvar() {
		if (!itens.length) return setMsg({ ok: false, texto: "Inclua pelo menos um produto." });
		if (!Number.isFinite(descCent) || descCent < 0) return setMsg({ ok: false, texto: "Desconto inválido." });
		setOcupado(true);
		setMsg(null);
		try {
			const body = {
				customerId, clienteNome: nome.trim() || null, clienteTelefone: so(telefone) || null, clienteDoc: so(doc) || null,
				validade, observacao: obs.trim() || null, descontoCent: descCent,
				itens: itens.map((i) => ({ productId: i.product_id, qtdMilesimos: i.qtd_milesimos })),
			};
			const r = await api<Orcamento>(orc ? `/orcamentos/${orc.id}` : "/orcamentos", { method: orc ? "PUT" : "POST", body });
			setOrc(r);
			setItens(r.itens ?? []);
			setAlterado(false);
			setMsg({ ok: true, texto: `Orçamento ${r.numero} salvo. No caixa: O${r.numero} e Enter.` });
		} catch (e) {
			setMsg({ ok: false, texto: (e as Error).message });
		} finally {
			setOcupado(false);
		}
	}

	async function cancelar() {
		if (!orc || !confirm(`Cancelar o orçamento ${orc.numero}? Ele não poderá mais ser vendido no caixa.`)) return;
		try {
			setOrc(await api<Orcamento>(`/orcamentos/${orc.id}/cancelar`, { method: "POST" }));
			setMsg({ ok: true, texto: "Orçamento cancelado." });
		} catch (e) {
			setMsg({ ok: false, texto: (e as Error).message });
		}
	}

	const salvo = orc && !alterado;
	return (
		<div className="h-full overflow-auto p-2 sm:p-4">
			<div className="mx-auto max-w-5xl space-y-4">
				<div className="flex flex-wrap items-center justify-between gap-3">
					<div>
						<button onClick={() => (!alterado || confirm("Sair sem salvar as mudanças?")) && onFechar()} className="text-sm font-medium text-slate-500 hover:text-slate-900">
							← Orçamentos
						</button>
						<h1 className="text-2xl font-bold">
							{orc ? `Orçamento ${orc.numero}` : "Novo orçamento"} {orc && <Situacao o={orc} />}
						</h1>
						{orc && <p className="text-sm text-slate-500">Feito por {orc.vendedor ?? "—"} em {new Date(orc.criado_em).toLocaleString("pt-BR", { dateStyle: "short", timeStyle: "short" })}</p>}
					</div>
					{salvo && (
						<div className="flex flex-wrap gap-2">
							<button onClick={() => imprimir(me, orc, itens)} className={`${btn} bg-slate-100 hover:bg-slate-200`}>Imprimir / PDF</button>
							<button onClick={() => whatsapp(me, orc, itens)} className={`${btn} bg-green-50 text-green-800 hover:bg-green-100`}>Enviar pelo WhatsApp</button>
							{orc.status === "ABERTO" && <button onClick={cancelar} className={`${btn} text-red-700 hover:bg-red-50`}>Cancelar orçamento</button>}
						</div>
					)}
				</div>

				<div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_20rem]">
					<div className="space-y-3 rounded-2xl bg-white p-4 ring-1 ring-slate-200">
						{editavel && (
							<div className="relative">
								<input
									ref={buscaRef}
									value={termo}
									onChange={(e) => setTermo(e.target.value)}
									onKeyDown={(e) => {
										if (e.key === "Enter" && sugestoes.length) {
											e.preventDefault();
											incluir(sugestoes[0]);
										}
									}}
									placeholder="Bipe o código ou digite o nome do produto"
									className={inp}
								/>
								{sugestoes.length > 0 && (
									<div className="absolute z-10 mt-1 w-full overflow-hidden rounded-xl bg-white shadow-lg ring-1 ring-slate-200">
										{sugestoes.map((p) => (
											<button key={p.id} type="button" onClick={() => incluir(p)} className="flex w-full justify-between gap-3 px-3 py-2 text-left text-sm hover:bg-emerald-50">
												<span>{p.descricao}{p.codigo && <span className="ml-2 text-xs text-slate-400">{p.codigo}</span>}</span>
												<span className="tabular-nums text-slate-600">{brl(p.preco_cent)}</span>
											</button>
										))}
									</div>
								)}
							</div>
						)}
						<div className="overflow-x-auto">
							<table className="w-full min-w-[32rem] text-sm">
								<thead className="text-left text-xs uppercase tracking-wide text-slate-500">
									<tr>
										<th className="py-2">Produto</th>
										<th className="w-28 py-2 text-right">Qtd</th>
										<th className="py-2 text-right">Preço</th>
										<th className="py-2 text-right">Total</th>
										{editavel && <th className="w-8" />}
									</tr>
								</thead>
								<tbody className="divide-y divide-slate-100">
									{itensVer.map((i, n) => (
										<tr key={i.product_id}>
											<td className="py-2 font-medium">
												{i.descricao}
												{(i.desconto_promo_cent ?? 0) > 0 && <span className="ml-2 rounded-full bg-orange-100 px-2 py-0.5 text-xs font-medium text-orange-700">promoção − {brl(i.desconto_promo_cent!)}</span>}
											</td>
											<td className="py-2 text-right">
												{editavel ? (
													<CampoQtd
														valor={i.qtd_milesimos}
														unidade={i.unidade}
														onChange={mexeu((q: number) => setItens((l) => l.map((x, k) => (k === n ? { ...x, qtd_milesimos: q } : x))))}
													/>
												) : (
													`${qtdFmt(i.qtd_milesimos, i.unidade)} ${i.unidade}`
												)}
											</td>
											<td className="py-2 text-right tabular-nums text-slate-600">{brl(i.preco_cent)}</td>
											<td className="py-2 text-right font-semibold tabular-nums">{brl(valorItem(i))}</td>
											{editavel && (
												<td className="py-2 text-right">
													<button onClick={mexeu(() => setItens((l) => l.filter((_, k) => k !== n)))} title="Tirar do orçamento" aria-label={`Tirar ${i.descricao}`} className="rounded px-2 text-slate-400 hover:bg-red-50 hover:text-red-700">
														×
													</button>
												</td>
											)}
										</tr>
									))}
									{!itens.length && (
										<tr>
											<td colSpan={5} className="py-8 text-center text-slate-500">Nenhum produto ainda.</td>
										</tr>
									)}
								</tbody>
							</table>
						</div>
						{orc && editavel && <p className="text-xs text-slate-500">Ao salvar, os preços são atualizados para os do cadastro de hoje.</p>}
					</div>

					<div className="space-y-3">
						<div className="space-y-2 rounded-2xl bg-white p-4 ring-1 ring-slate-200">
							<h2 className="font-semibold">Cliente</h2>
							<div className="relative">
								<input
									value={nome}
									disabled={!editavel}
									onFocus={() => setVerClientes(true)}
									onBlur={() => setTimeout(() => setVerClientes(false), 150)}
									onChange={(e) => (setNome(e.target.value), setCustomerId(null), setAlterado(true))}
									placeholder="Nome (busca nos clientes)"
									className={inp}
								/>
								{clientesAchados.length > 0 && editavel && nome.trim() && (
									<div className="absolute z-10 mt-1 w-full overflow-hidden rounded-xl bg-white shadow-lg ring-1 ring-slate-200">
										{clientesAchados.map((c) => (
											<button
												key={c.id}
												type="button"
												onMouseDown={(e) => e.preventDefault()}
												onClick={() => {
													setCustomerId(c.id);
													setNome(c.nome);
													setTelefone(c.telefone ? telFmt(c.telefone) : "");
													setDoc(c.documento ?? "");
													setVerClientes(false);
													setAlterado(true);
												}}
												className="block w-full px-3 py-2 text-left text-sm hover:bg-emerald-50"
											>
												{c.nome}
												{c.telefone && <span className="ml-2 text-xs text-slate-400">{telFmt(c.telefone)}</span>}
											</button>
										))}
									</div>
								)}
							</div>
							{customerId && <p className="text-xs text-emerald-700">Cliente do cadastro</p>}
							<input value={telefone} disabled={!editavel} onChange={(e) => mexeu(setTelefone)(e.target.value)} inputMode="tel" placeholder="WhatsApp com DDD" className={inp} />
							<input value={doc} disabled={!editavel} onChange={(e) => mexeu(setDoc)(e.target.value)} inputMode="numeric" placeholder="CPF/CNPJ (vai na nota)" className={inp} />
						</div>

						<div className="space-y-2 rounded-2xl bg-white p-4 ring-1 ring-slate-200">
							<label className="block text-sm">
								Válido até
								<input type="date" value={validade} disabled={!editavel} onChange={(e) => mexeu(setValidade)(e.target.value)} className={inp} />
							</label>
							<label className="block text-sm">
								Desconto (R$)
								<input value={desconto} disabled={!editavel} onChange={(e) => mexeu(setDesconto)(e.target.value)} inputMode="decimal" placeholder="0,00" className={inp} />
								<span className="mt-1 block text-xs text-slate-500">Até {me.user.limiteDescontoPct}% (seu limite). O caixa respeita o desconto do orçamento.</span>
							</label>
							<label className="block text-sm">
								Observação (sai no orçamento)
								<textarea value={obs} disabled={!editavel} onChange={(e) => mexeu(setObs)(e.target.value)} rows={3} placeholder="Ex.: entrega em 3 dias, pagamento em 2x" className={inp} />
							</label>
						</div>

						<div className="rounded-2xl bg-slate-900 p-4 text-white">
							{descCent > 0 && (
								<div className="flex justify-between text-sm text-slate-400">
									<span>Subtotal {brl(bruto)}</span>
									<span>desconto −{brl(descCent)}</span>
								</div>
							)}
							<div className="flex items-end justify-between">
								<span className="text-xs font-medium uppercase tracking-[0.2em] text-emerald-300/80">Total</span>
								<span className="text-3xl font-bold tabular-nums">{brl(Math.max(total, 0))}</span>
							</div>
						</div>

						{msg && <p className={`rounded-xl p-3 text-sm ${msg.ok ? "bg-emerald-50 text-emerald-800" : "bg-red-50 text-red-800"}`}>{msg.texto}</p>}
						{editavel && (
							<button onClick={salvar} disabled={ocupado || !itens.length || (!!orc && !alterado)} className={`${btn} w-full bg-emerald-600 text-white hover:bg-emerald-500`}>
								{ocupado ? "Salvando…" : orc ? "Salvar alterações" : "Salvar orçamento"}
							</button>
						)}
					</div>
				</div>
			</div>
		</div>
	);
}

function CampoQtd({ valor, unidade, onChange }: { valor: number; unidade: string; onChange: (q: number) => void }) {
	const [t, setT] = useState(qtdFmt(valor, unidade));
	useEffect(() => setT(qtdFmt(valor, unidade)), [valor, unidade]);
	return (
		<input
			value={t}
			inputMode="decimal"
			onChange={(e) => setT(e.target.value)}
			onBlur={() => {
				const q = parseQtd(t);
				if (Number.isFinite(q) && q > 0) onChange(fracionado(unidade) ? q : Math.max(1000, Math.round(q / 1000) * 1000));
				else setT(qtdFmt(valor, unidade));
			}}
			onKeyDown={(e) => e.key === "Enter" && (e.target as HTMLInputElement).blur()}
			className="w-24 rounded-lg px-2 py-1 text-right tabular-nums ring-1 ring-slate-200"
		/>
	);
}

/* ---------------- Enviar ---------------- */

function textoOrcamento(me: Me, o: Orcamento, itens: Item[]) {
	const loja = me.tenant.nome_fantasia || me.tenant.razao_social;
	const linhas = itens.map((i) => `• ${qtdFmt(i.qtd_milesimos, i.unidade)} ${i.unidade} ${i.descricao}: ${brl(valorItem(i))}${promoTxt(i)}`);
	return [
		`*${loja}*`,
		`Orçamento nº ${o.numero}${o.cliente_nome ? ` para ${o.cliente_nome}` : ""}`,
		"",
		...linhas,
		...(o.desconto_cent ? [`Desconto: −${brl(o.desconto_cent)}`] : []),
		`*Total: ${brl(o.total_cent)}*`,
		"",
		`Válido até ${dataBr(o.validade)}.`,
		...(o.observacao ? [o.observacao] : []),
		"Para fechar, é só responder esta mensagem ou passar na loja com o número do orçamento.",
	].join("\n");
}

function whatsapp(me: Me, o: Orcamento, itens: Item[]) {
	const d = so(o.cliente_telefone);
	const texto = encodeURIComponent(textoOrcamento(me, o, itens));
	// sem telefone: abre o WhatsApp para escolher o contato
	window.open(d.length >= 10 ? `https://wa.me/55${d}?text=${texto}` : `https://wa.me/?text=${texto}`, "_blank", "noopener");
}

/** Orçamento em A4 (ou na bobina, conforme a impressora deste computador). "Salvar como PDF" na janela de impressão gera o PDF. */
function imprimir(me: Me, o: Orcamento, itens: Item[]) {
	const esc = (s: unknown) => String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);
	const bobina = papelAtual() !== "A4";
	const cab = cabecalhoLoja(me.tenant);
	const bruto = itens.reduce((a, i) => a + valorItem(i), 0);
	const linhas = itens
		.map((i) =>
			bobina
				? `<tr><td>${esc(i.descricao)}${promoTxt(i)}<br>${qtdFmt(i.qtd_milesimos, i.unidade)} ${esc(i.unidade)} x ${brl(i.preco_cent)}</td><td class="r">${brl(valorItem(i))}</td></tr>`
				: `<tr><td>${esc(i.descricao)}${promoTxt(i)}</td><td class="r">${qtdFmt(i.qtd_milesimos, i.unidade)} ${esc(i.unidade)}</td><td class="r">${brl(i.preco_cent)}</td><td class="r">${brl(valorItem(i))}</td></tr>`,
		)
		.join("");
	const w = window.open("", "_blank");
	if (!w) return;
	w.document.write(`<!doctype html><html><head><meta charset="utf-8"><title>Orçamento ${o.numero} - ${esc(cab.loja)}</title><style>
${bobina ? "@page{size:80mm auto;margin:2mm}body{width:72mm;font:11px 'Courier New',monospace}" : "@page{size:A4;margin:14mm}body{font:12px sans-serif;max-width:180mm}"}
h1{font-size:${bobina ? 13 : 18}px;margin:4px 0}h2{font-size:${bobina ? 12 : 15}px;text-align:center;margin:10px 0;border-top:1px dashed #000;border-bottom:1px dashed #000;padding:4px 0}
table{width:100%;border-collapse:collapse}th{text-align:left;border-bottom:1px solid #000;padding:3px 0}td{padding:3px 0;vertical-align:top;${bobina ? "" : "border-bottom:1px solid #ddd"}}
.r{text-align:right;white-space:nowrap;padding-left:8px}.c{text-align:center}.tot td{border:0;font-size:${bobina ? 12 : 14}px}p{margin:3px 0}.pq{font-size:${bobina ? 9 : 11}px;color:#333;margin-top:12px}</style></head><body>
<div class="c"><h1>${esc(cab.loja)}</h1><p>${esc(cab.razao)} · CNPJ ${esc(cab.cnpj)}</p>${cab.endereco.map((l) => `<p>${esc(l)}</p>`).join("")}${cab.telefone ? `<p>Tel. ${esc(cab.telefone)}</p>` : ""}</div>
<h2>ORÇAMENTO Nº ${o.numero}</h2>
<p>Data: ${new Date(o.criado_em).toLocaleDateString("pt-BR")} · Vendedor: ${esc(o.vendedor ?? "")}</p>
${o.cliente_nome || o.cliente_telefone ? `<p><b>Cliente:</b> ${esc(o.cliente_nome ?? "")}${o.cliente_telefone ? ` · ${esc(telFmt(o.cliente_telefone))}` : ""}${o.cliente_doc ? ` · ${o.cliente_doc.length === 11 ? "CPF" : "CNPJ"} ${esc(o.cliente_doc)}` : ""}</p>` : ""}
<table>${bobina ? "" : `<tr><th>Produto</th><th class="r">Qtd</th><th class="r">Preço</th><th class="r">Total</th></tr>`}${linhas}
${o.desconto_cent ? `<tr class="tot"><td${bobina ? "" : ' colspan="3"'}>Subtotal</td><td class="r">${brl(bruto)}</td></tr><tr class="tot"><td${bobina ? "" : ' colspan="3"'}>Desconto</td><td class="r">-${brl(o.desconto_cent)}</td></tr>` : ""}
<tr class="tot"><td${bobina ? "" : ' colspan="3"'}><b>TOTAL</b></td><td class="r"><b>${brl(o.total_cent)}</b></td></tr></table>
<p style="margin-top:10px"><b>Válido até ${dataBr(o.validade)}.</b> Preços sujeitos a alteração depois dessa data.</p>
${o.observacao ? `<p>${esc(o.observacao).replace(/\n/g, "<br>")}</p>` : ""}
<p class="pq">Para fechar a compra, apresente o número do orçamento no caixa. Este documento não é nota fiscal.</p>
<script>print()</script></body></html>`);
	w.document.close();
}
