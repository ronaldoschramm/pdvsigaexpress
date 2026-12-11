import { useEffect, useMemo, useState, type FormEvent } from "react";
import { api, brl, parseCent, type Me } from "../lib/api";
import { docFmt, filtrarClientes, telFmt, type Cliente } from "../lib/clientes";
import { ReceberFiado, ReciboFiado, type Recibo } from "../components/Fiado";
import { imprimirCupom } from "../lib/impressao";
import { CobrarWhatsApp, EditorMensagemCobranca } from "../components/CobrancaFiado";

interface Movimento {
	id: string; tipo: "COMPRA" | "PAGAMENTO" | "ESTORNO" | "AJUSTE"; valor_cent: number; forma: string | null;
	sale_id: string | null; obs: string | null; criado_em: string; usuario: string | null; itens: number;
}
interface ItemCompra { descricao: string; qtd_milesimos: number; unidade: string; preco_cent: number; desconto_cent: number }

const input = "rounded border border-slate-300 px-3 py-2 focus:border-slate-900 focus:outline-none";
const TIPO: Record<Movimento["tipo"], string> = { COMPRA: "Compra", PAGAMENTO: "Pagamento", ESTORNO: "Venda cancelada", AJUSTE: "Ajuste" };
const FORMA: Record<string, string> = { DINHEIRO: "dinheiro", PIX: "Pix", DEBITO: "débito", CREDITO: "crédito" };
const dataHora = (iso: string) => new Date(iso).toLocaleString("pt-BR", { day: "2-digit", month: "2-digit", year: "2-digit", hour: "2-digit", minute: "2-digit" });
const reais = (c: number | null) => (c === null ? "" : (c / 100).toFixed(2).replace(".", ","));


export default function Clientes({ me }: { me: Me }) {
	const loja = me.tenant.nome_fantasia || me.tenant.razao_social;
	const [lista, setLista] = useState<Cliente[] | null>(null);
	const [busca, setBusca] = useState("");
	const [filtro, setFiltro] = useState<"todos" | "devendo" | "inativos">("todos");
	const [sel, setSel] = useState<Cliente | null>(null);
	const [novo, setNovo] = useState(false);
	const [msg, setMsg] = useState<{ ok: boolean; texto: string } | null>(null);
	const [recibo, setRecibo] = useState<Recibo | null>(null);
	const gerente = me.user.papel === "GERENTE";
	const [modelo, setModelo] = useState<string | null>(me.tenant.fiado_msg_cobranca ?? null);
	const [editor, setEditor] = useState(false);
	const [cobrar, setCobrar] = useState<Cliente | null>(null);

	const carregar = () =>
		api<{ clientes: Cliente[] }>("/clientes?todos=1")
			.then((r) => {
				setLista(r.clientes);
				setSel((s) => (s ? (r.clientes.find((c) => c.id === s.id) ?? null) : s));
			})
			.catch((e) => setMsg({ ok: false, texto: (e as Error).message }));
	useEffect(() => {
		carregar();
	}, []);

	const resumo = useMemo(() => {
		const ativos = (lista ?? []).filter((c) => c.ativo);
		const dev = ativos.filter((c) => c.saldo_cent > 0);
		return { clientes: ativos.length, devendo: dev.length, total: dev.reduce((a, c) => a + c.saldo_cent, 0) };
	}, [lista]);

	if (!lista) return <p className="p-6 text-slate-500">{msg?.texto ?? "Carregando…"}</p>;
	const visiveis = filtrarClientes(
		lista.filter((c) => (filtro === "inativos" ? !c.ativo : c.ativo && (filtro === "todos" || c.saldo_cent > 0))),
		busca,
	).sort((a, b) => (filtro === "devendo" ? b.saldo_cent - a.saldo_cent : 0));

	return (
		<div className="flex h-full flex-col gap-3 overflow-auto p-2 sm:p-3 lg:grid lg:grid-cols-[1fr_440px] lg:overflow-hidden">
			<section className="flex min-h-[60vh] flex-col rounded-xl bg-white shadow lg:min-h-0">
				<div className="grid grid-cols-3 gap-2 border-b p-3 text-center">
					<div>
						<div className="text-xs text-slate-500">Clientes</div>
						<div className="text-lg font-semibold">{resumo.clientes}</div>
					</div>
					<div>
						<div className="text-xs text-slate-500">Devendo</div>
						<div className="text-lg font-semibold">{resumo.devendo}</div>
					</div>
					<div>
						<div className="text-xs text-slate-500">A receber</div>
						<div className="text-lg font-semibold text-amber-700">{brl(resumo.total)}</div>
					</div>
				</div>
				<div className="flex flex-wrap gap-2 border-b p-3">
					<input value={busca} onChange={(e) => setBusca(e.target.value)} placeholder="Buscar por nome, CPF ou telefone…" className={`${input} min-w-0 flex-1`} />
					<div className="flex rounded bg-slate-100 p-0.5 text-sm">
						{(["todos", "devendo", "inativos"] as const).map((f) => (
							<button key={f} onClick={() => setFiltro(f)} className={`rounded px-3 py-1.5 capitalize ${filtro === f ? "bg-white shadow" : "text-slate-500"}`}>
								{f}
							</button>
						))}
					</div>
					{gerente && (
						<button onClick={() => setEditor(true)} className="rounded px-3 py-2 text-sm ring-1 ring-slate-300 hover:bg-slate-50" title="Texto que vai pelo WhatsApp ao cobrar o fiado">
							Mensagem de cobrança
						</button>
					)}
					<button onClick={() => (setSel(null), setNovo(true))} className="rounded bg-slate-900 px-3 py-2 text-sm font-semibold text-white">
						+ Novo cliente
					</button>
				</div>
				<div className="min-h-0 flex-1 overflow-auto">
					<table className="w-full text-sm">
						<thead className="sticky top-0 bg-slate-50 text-left text-slate-500">
							<tr>
								<th className="px-3 py-2">Cliente</th>
								<th className="hidden sm:table-cell">Telefone</th>
								<th className="hidden text-right md:table-cell">Limite</th>
								<th className="px-3 text-right">Deve</th>
							</tr>
						</thead>
						<tbody>
							{visiveis.map((c) => (
								<tr key={c.id} onClick={() => (setNovo(false), setSel(c))} className={`cursor-pointer border-t hover:bg-slate-50 ${sel?.id === c.id ? "bg-emerald-50" : ""}`}>
									<td className="px-3 py-2">
										{c.nome}
										{c.documento && <span className="block text-xs text-slate-500">{docFmt(c.documento)}</span>}
									</td>
									<td className="hidden text-xs sm:table-cell">{c.telefone ? telFmt(c.telefone) : ""}</td>
									<td className="hidden text-right font-mono text-xs md:table-cell">{c.limite_cent === null ? "—" : brl(c.limite_cent)}</td>
									<td className={`px-3 text-right font-mono ${c.saldo_cent > 0 ? (c.limite_cent !== null && c.saldo_cent >= c.limite_cent ? "font-bold text-red-700" : "text-amber-700") : "text-slate-400"}`}>
										{brl(c.saldo_cent)}
									</td>
								</tr>
							))}
						</tbody>
					</table>
					{!visiveis.length && (
						<p className="p-10 text-center text-slate-400">
							{lista.length ? "Nenhum cliente neste filtro." : "Nenhum cliente ainda. Cadastre aqui ou direto no caixa, na hora de vender fiado (tecla F no pagamento)."}
						</p>
					)}
				</div>
			</section>

			<aside className="order-first min-h-0 space-y-3 overflow-auto lg:order-none">
				{msg && <p className={`rounded-xl p-3 text-sm ${msg.ok ? "bg-emerald-50 text-emerald-800" : "bg-red-50 text-red-800"}`}>{msg.texto}</p>}
				{novo || sel ? (
					<FichaCliente
						key={sel?.id ?? "novo"}
						cliente={novo ? null : sel}
						me={me}
						loja={loja}
						onCobrar={setCobrar}
						onSalvo={(texto, c) => {
							setMsg({ ok: true, texto });
							setNovo(false);
							if (c) setSel(c);
							carregar();
						}}
						onRecibo={(r) => {
							setRecibo(r);
							void imprimirCupom();
						}}
						onFechar={() => (setSel(null), setNovo(false))}
					/>
				) : (
					<div className="rounded-xl bg-white p-6 text-sm text-slate-500 shadow">
						Escolha um cliente para ver o extrato, receber pagamento ou cobrar pelo WhatsApp.
						<p className="mt-2">O fiado é lançado no caixa: no pagamento, escolha <b>Fiado</b> (tecla F) e o cliente. Para receber no caixa, use a tecla <b>F7</b>.</p>
					</div>
				)}
			</aside>
			{recibo && <ReciboFiado r={recibo} />}
			{cobrar && (
				<CobrarWhatsApp
					me={me}
					cliente={cobrar}
					modelo={modelo}
					onEditarModelo={gerente ? () => (setCobrar(null), setEditor(true)) : undefined}
					onFechar={() => setCobrar(null)}
				/>
			)}
			{editor && (
				<EditorMensagemCobranca
					me={me}
					modelo={modelo}
					exemplo={sel && sel.saldo_cent > 0 ? sel : (lista.find((c) => c.ativo && c.saldo_cent > 0) ?? null)}
					onSalvo={(m) => {
						setModelo(m);
						setEditor(false);
						setMsg({ ok: true, texto: "Mensagem de cobrança salva." });
					}}
					onFechar={() => setEditor(false)}
				/>
			)}
		</div>
	);
}

function FichaCliente({
	cliente, me, loja, onCobrar, onSalvo, onRecibo, onFechar,
}: { cliente: Cliente | null; me: Me; loja: string; onCobrar: (c: Cliente) => void; onSalvo: (msg: string, c?: Cliente) => void; onRecibo: (r: Recibo) => void; onFechar: () => void }) {
	const [aba, setAba] = useState<"extrato" | "dados" | "receber" | "ajuste">(cliente ? "extrato" : "dados");
	const [movs, setMovs] = useState<Movimento[] | null>(null);
	const [aberta, setAberta] = useState<{ id: string; itens: ItemCompra[] } | null>(null);
	const [erro, setErro] = useState("");

	useEffect(() => {
		if (cliente && aba === "extrato") api<{ movimentos: Movimento[] }>(`/clientes/${cliente.id}/extrato`).then((r) => setMovs(r.movimentos)).catch((e) => setErro((e as Error).message));
	}, [cliente, aba]);

	async function salvar(e: FormEvent<HTMLFormElement>) {
		e.preventDefault();
		setErro("");
		const f = Object.fromEntries(new FormData(e.currentTarget)) as Record<string, string>;
		const limite = f.limite.trim() ? parseCent(f.limite) : null;
		if (limite !== null && (!Number.isFinite(limite) || limite < 0)) return setErro("Limite inválido (ex.: 300,00) ou deixe em branco para sem limite");
		const saldoInicial = f.saldoInicial?.trim() ? parseCent(f.saldoInicial) : 0;
		if (!Number.isFinite(saldoInicial) || saldoInicial < 0) return setErro("Valor da dívida inválido (ex.: 12,00) ou deixe em branco");
		const body = { nome: f.nome, documento: f.documento || null, telefone: f.telefone || null, endereco: f.endereco || null, obs: f.obs || null, limiteCent: limite, ...(cliente ? {} : { saldoInicialCent: saldoInicial }) };
		try {
			if (cliente) {
				await api(`/clientes/${cliente.id}`, { method: "PUT", body });
				onSalvo(`${f.nome}: dados salvos.`);
			} else {
				const r = await api<{ cliente: Cliente }>("/clientes", { body });
				onSalvo(`${f.nome} cadastrado.`, r.cliente);
			}
		} catch (err) {
			setErro((err as Error).message);
		}
	}

	async function ativar(ativo: boolean) {
		if (!cliente) return;
		setErro("");
		try {
			await api(`/clientes/${cliente.id}`, {
				method: "PUT",
				body: { nome: cliente.nome, documento: cliente.documento, telefone: cliente.telefone, endereco: cliente.endereco, obs: cliente.obs, limiteCent: cliente.limite_cent, ativo },
			});
			onSalvo(`${cliente.nome} ${ativo ? "reativado" : "desativado"}.`);
		} catch (err) {
			setErro((err as Error).message);
		}
	}

	async function ajustar(e: FormEvent<HTMLFormElement>) {
		e.preventDefault();
		if (!cliente) return;
		setErro("");
		const f = Object.fromEntries(new FormData(e.currentTarget)) as Record<string, string>;
		const v = parseCent(f.valor);
		if (!Number.isFinite(v) || v <= 0) return setErro("Informe o valor");
		const valorCent = f.sentido === "menos" ? -v : v;
		try {
			await api(`/clientes/${cliente.id}/ajuste`, { body: { valorCent, obs: f.obs } });
			onSalvo(`${cliente.nome}: saldo ajustado em ${valorCent > 0 ? "+" : "−"}${brl(v)}.`);
			setAba("extrato");
		} catch (err) {
			setErro((err as Error).message);
		}
	}

	async function abrirCompra(m: Movimento) {
		if (!cliente || !m.sale_id) return;
		if (aberta?.id === m.id) return setAberta(null);
		const r = await api<{ itens: ItemCompra[] }>(`/clientes/${cliente.id}/compra/${m.sale_id}`);
		setAberta({ id: m.id, itens: r.itens });
	}

	return (
		<div className="rounded-xl bg-white p-4 shadow">
			<div className="flex items-start justify-between gap-2">
				<div className="min-w-0">
					<h2 className="truncate text-lg font-semibold">{cliente?.nome ?? "Novo cliente"}</h2>
					{cliente && (
						<p className="text-sm">
							Deve <b className={cliente.saldo_cent > 0 ? "text-amber-700" : ""}>{brl(cliente.saldo_cent)}</b>
							{cliente.limite_cent !== null ? ` · limite ${brl(cliente.limite_cent)}` : " · sem limite"}
							{!cliente.ativo && <span className="ml-2 rounded bg-slate-200 px-1.5 text-xs">inativo</span>}
						</p>
					)}
				</div>
				<button onClick={onFechar} className="rounded px-2 text-slate-400 hover:bg-slate-100" aria-label="Fechar">
					✕
				</button>
			</div>

			{cliente && (
				<div className="mt-3 flex flex-wrap gap-1 text-sm">
					{(
						[
							["extrato", "Extrato"],
							["receber", "Receber"],
							["dados", "Dados"],
							["ajuste", "Ajustar saldo"],
						] as const
					).map(([k, t]) => (
						<button key={k} onClick={() => (setAba(k), setErro(""))} className={`rounded px-3 py-1.5 ${aba === k ? "bg-slate-900 text-white" : "bg-slate-100"}`}>
							{t}
						</button>
					))}
					{cliente.telefone && cliente.saldo_cent > 0 && (
						<button onClick={() => onCobrar(cliente)} className="rounded bg-emerald-600 px-3 py-1.5 font-medium text-white">
							Cobrar no WhatsApp
						</button>
					)}
				</div>
			)}

			{erro && <p className="mt-3 rounded bg-red-50 p-2 text-sm text-red-700">{erro}</p>}

			<div className="mt-3">
				{aba === "dados" && (
					<form onSubmit={salvar} className="space-y-2">
						<input name="nome" defaultValue={cliente?.nome} placeholder="Nome" required className={`${input} w-full`} />
						<div className="grid grid-cols-2 gap-2">
							<input name="documento" defaultValue={cliente?.documento ?? ""} inputMode="numeric" placeholder="CPF/CNPJ (opcional)" className={input} />
							<input name="telefone" defaultValue={cliente?.telefone ?? ""} inputMode="tel" placeholder="Telefone/WhatsApp" className={input} />
						</div>
						<input name="endereco" defaultValue={cliente?.endereco ?? ""} placeholder="Endereço (opcional)" className={`${input} w-full`} />
						<label className="block text-sm">
							Limite de fiado (R$) <span className="text-xs text-slate-500">— o máximo que pode ficar devendo, não é a dívida</span>
							<input name="limite" defaultValue={reais(cliente?.limite_cent ?? null)} inputMode="decimal" placeholder="em branco = sem limite" className={`${input} w-full`} />
						</label>
						{!cliente && me.user.papel === "GERENTE" && (
							<label className="block text-sm">
								Já deve (R$) <span className="text-xs text-slate-500">— dívida trazida do caderno</span>
								<input name="saldoInicial" inputMode="decimal" placeholder="em branco = não deve nada" className={`${input} w-full`} />
							</label>
						)}
						{cliente && <p className="text-xs text-slate-500">Para lançar ou corrigir a dívida, use a aba <b>Ajustar saldo</b>.</p>}
						<input name="obs" defaultValue={cliente?.obs ?? ""} placeholder="Observação (ex.: paga todo dia 10)" className={`${input} w-full`} />
						<div className="flex gap-2">
							<button className="flex-1 rounded bg-slate-900 py-2 font-semibold text-white">Salvar</button>
							{cliente &&
								(cliente.ativo ? (
									<button type="button" onClick={() => ativar(false)} className="rounded bg-red-100 px-3 text-red-700">
										Desativar
									</button>
								) : (
									<button type="button" onClick={() => ativar(true)} className="rounded bg-emerald-100 px-3 text-emerald-800">
										Reativar
									</button>
								))}
						</div>
					</form>
				)}

				{aba === "receber" && cliente && (
					<ReceberFiado
						clientes={[cliente]}
						inicial={cliente}
						loja={loja}
						operador={me.user.nome}
						onRecebido={(c, r) => {
							onRecibo(r);
							onSalvo(`${c.nome}: recebido ${brl(r.valorCent)}. Ainda deve ${brl(c.saldo_cent)}.`);
							setAba("extrato");
						}}
					/>
				)}

				{aba === "ajuste" && cliente && (
					<form onSubmit={ajustar} className="space-y-2 text-sm">
						<p className="text-slate-500">
							Use para trazer a dívida do caderno (aumentar) ou dar desconto/perdoar (diminuir). Não mexe no caixa. Para pagamento recebido, use <b>Receber</b>.
						</p>
						<div className="flex gap-2">
							<select name="sentido" className={input}>
								<option value="mais">Aumentar dívida</option>
								<option value="menos">Diminuir dívida</option>
							</select>
							<input name="valor" inputMode="decimal" placeholder="Valor (R$)" required className={`${input} min-w-0 flex-1`} />
						</div>
						<input name="obs" required minLength={3} placeholder="Motivo (ex.: saldo do caderno de novembro)" className={`${input} w-full`} />
						<button className="w-full rounded bg-slate-900 py-2 font-semibold text-white">Ajustar saldo</button>
					</form>
				)}

				{aba === "extrato" && cliente && (
					<ul className="divide-y text-sm">
						{movs?.map((m) => (
							<li key={m.id} className="py-2">
								<button type="button" disabled={!m.sale_id} onClick={() => abrirCompra(m)} className="flex w-full items-start justify-between gap-2 text-left">
									<span>
										<b>{TIPO[m.tipo]}</b>
										{m.forma ? ` em ${FORMA[m.forma] ?? m.forma}` : ""}
										{m.tipo === "COMPRA" && m.itens ? ` · ${m.itens} item(ns) ${aberta?.id === m.id ? "▴" : "▾"}` : ""}
										<span className="block text-xs text-slate-500">
											{dataHora(m.criado_em)}
											{m.usuario ? ` · ${m.usuario}` : ""}
											{m.obs ? ` · ${m.obs}` : ""}
										</span>
									</span>
									<span className={`shrink-0 font-mono ${m.valor_cent > 0 ? "text-amber-700" : "text-emerald-700"}`}>
										{m.valor_cent > 0 ? "+" : "−"}
										{brl(Math.abs(m.valor_cent))}
									</span>
								</button>
								{aberta?.id === m.id && (
									<ul className="mt-1 rounded bg-slate-50 p-2 text-xs">
										{aberta.itens.map((i, n) => (
											<li key={n} className="flex justify-between gap-2">
												<span>
													{(i.qtd_milesimos / 1000).toLocaleString("pt-BR")} {i.unidade} {i.descricao}
												</span>
												<span className="font-mono">{brl(Math.round((i.preco_cent * i.qtd_milesimos) / 1000) - i.desconto_cent)}</span>
											</li>
										))}
									</ul>
								)}
							</li>
						))}
						{movs && !movs.length && <li className="py-6 text-center text-slate-400">Nenhum movimento ainda.</li>}
						{!movs && <li className="py-6 text-center text-slate-400">Carregando…</li>}
					</ul>
				)}
			</div>
		</div>
	);
}
