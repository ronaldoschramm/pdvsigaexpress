import { useCallback, useEffect, useState, type FormEvent, type ReactNode } from "react";
import qrcode from "qrcode-generator";
import { api, brl, parseCent } from "../lib/api";

/** Adicional Financeiro: painel, contas a receber e a pagar, fluxo de caixa, extrato e configuração. */

type Aba = "painel" | "receber" | "pagar" | "fluxo" | "dre" | "extrato" | "conciliacao" | "config";
interface Conta { id: string; nome: string; tipo: string; ativo: number; saldo_inicial_cent: number; saldo_cent: number }
interface Categoria { id: string; nome: string; tipo: "RECEITA" | "DESPESA"; ativo: number }
interface Titulo {
	id: string; tipo: "RECEBER" | "PAGAR"; descricao: string; pessoa_nome: string | null; pessoa_doc: string | null; pessoa_email: string | null; pessoa_telefone: string | null;
	customer_id: string | null; categoria_id: string | null; conta_id: string | null; valor_cent: number; vencimento: string; parcela: number; parcelas: number;
	grupo_id: string | null; origem: string; status: string; pago_cent: number | null; pago_em: string | null; obs: string | null;
	situacao: string; atualizado: { totalCent: number; multaCent: number; jurosCent: number; diasAtraso: number } | null;
	cobranca?: { status: string; link: string | null } | null;
}

const hojeBr = () => new Date(Date.now() - 3 * 3600e3).toISOString().slice(0, 10);
const dataBr = (d: string | null) => (d ? `${d.slice(8, 10)}/${d.slice(5, 7)}/${d.slice(0, 4)}` : "");
const centStr = (c: number) => (c / 100).toFixed(2).replace(".", ",");
const inp = "w-full rounded-lg border border-slate-300 px-3 py-2 text-sm";
const btn = "rounded-xl px-4 py-2 text-sm font-semibold disabled:opacity-50";
const reais = (c: number | null | undefined) => (c == null ? "" : (c / 100).toFixed(2).replace(".", ","));

/** Planilha CSV no padrão do Excel em português (";" e acentos), como os outros relatórios do PDV. */
function baixarCsv(nome: string, linhas: (string | number | null | undefined)[][]) {
	const cel = (v: string | number | null | undefined) => (v == null ? "" : /[";\n]/.test(String(v)) ? `"${String(v).replace(/"/g, '""')}"` : String(v));
	const blob = new Blob(["\ufeff" + linhas.map((l) => l.map(cel).join(";")).join("\r\n")], { type: "text/csv;charset=utf-8" });
	const a = document.createElement("a");
	a.href = URL.createObjectURL(blob);
	a.download = nome;
	a.click();
	setTimeout(() => URL.revokeObjectURL(a.href), 5000);
}
const SIT: Record<string, string> = { VENCIDO: "Vencida", VENCE_HOJE: "Vence hoje", PAGO: "Paga", CANCELADO: "Cancelada" };

/**
 * Abre o WhatsApp do lojista com o lembrete pronto. A aba é aberta já no clique
 * (senão o navegador bloqueia como pop-up) e recebe o endereço quando o servidor responde.
 */
async function enviarWhatsapp(id: string): Promise<string | null> {
	const aba = window.open("about:blank", "_blank");
	try {
		const r = await api<{ link: string }>(`/financeiro/titulos/${id}/whatsapp`, { method: "POST" });
		if (aba) aba.location.href = r.link;
		else window.location.href = r.link;
		return null;
	} catch (e) {
		aba?.close();
		return (e as Error).message;
	}
}

function BotaoWhats({ id, onErro, onFeito, grande = false }: { id: string; onErro: (m: string) => void; onFeito?: () => void; grande?: boolean }) {
	const [ocupado, setOcupado] = useState(false);
	return (
		<button
			disabled={ocupado}
			title="Mandar lembrete pelo WhatsApp"
			onClick={async () => {
				setOcupado(true);
				const erro = await enviarWhatsapp(id);
				setOcupado(false);
				if (erro) onErro(erro);
				else onFeito?.();
			}}
			className={`${btn} bg-[#25D366] text-white hover:brightness-95 ${grande ? "" : "px-3"}`}
		>
			{grande ? "Enviar no WhatsApp" : "WhatsApp"}
		</button>
	);
}

function useDados() {
	const [contas, setContas] = useState<Conta[]>([]);
	const [categorias, setCategorias] = useState<Categoria[]>([]);
	const buscar = () => Promise.all([api<{ contas: Conta[] }>("/financeiro/contas"), api<{ categorias: Categoria[] }>("/financeiro/categorias")]);
	const recarregar = useCallback(async () => {
		const [a, b] = await buscar();
		setContas(a.contas);
		setCategorias(b.categorias);
	}, []);
	useEffect(() => {
		buscar()
			.then(([a, b]) => {
				setContas(a.contas);
				setCategorias(b.categorias);
			})
			.catch(() => {});
	}, []);
	return { contas, categorias, recarregar };
}

export default function Financeiro() {
	const [aba, setAba] = useState<Aba>("painel");
	const dados = useDados();
	const abas: [Aba, string][] = [["painel", "Painel"], ["receber", "A receber"], ["pagar", "A pagar"], ["fluxo", "Fluxo de caixa"], ["dre", "Resultado"], ["extrato", "Extrato"], ["conciliacao", "Conciliação"], ["config", "Configurar"]];
	return (
		<div className="h-full overflow-auto p-2 sm:p-4">
			<div className="mx-auto max-w-5xl space-y-3">
				<div className="flex gap-1 overflow-x-auto rounded-xl bg-white p-1 shadow-sm ring-1 ring-slate-200">
					{abas.map(([id, r]) => (
						<button key={id} onClick={() => setAba(id)} className={`whitespace-nowrap rounded-lg px-3 py-1.5 text-sm font-medium ${aba === id ? "bg-slate-900 text-white" : "text-slate-600 hover:bg-slate-100"}`}>
							{r}
						</button>
					))}
				</div>
				{aba === "painel" && <Painel onIr={setAba} />}
				{(aba === "receber" || aba === "pagar") && <Titulos key={aba} tipo={aba === "receber" ? "RECEBER" : "PAGAR"} {...dados} />}
				{aba === "fluxo" && <Fluxo />}
				{aba === "dre" && <Resultado />}
				{aba === "extrato" && <Extrato {...dados} />}
				{aba === "conciliacao" && <Conciliacao {...dados} />}
				{aba === "config" && <Config {...dados} />}
			</div>
		</div>
	);
}

function Cartao({ titulo, valor, sub, cor = "" }: { titulo: string; valor: number; sub?: ReactNode; cor?: string }) {
	return (
		<div className="rounded-xl bg-white p-4 shadow-sm ring-1 ring-slate-200">
			<div className="text-xs font-medium uppercase tracking-wide text-slate-500">{titulo}</div>
			<div className={`mt-1 text-xl font-bold tabular-nums ${cor}`}>{brl(valor)}</div>
			{sub && <div className="mt-0.5 text-xs text-slate-500">{sub}</div>}
		</div>
	);
}

function Erro({ msg }: { msg: string }) {
	return msg ? <p className="whitespace-pre-line rounded-lg bg-red-50 px-3 py-2 text-sm text-red-800">{msg}</p> : null;
}

function Selo({ t }: { t: Titulo }) {
	const [txt, cor] =
		t.status === "PAGO" ? ["Pago", "bg-emerald-100 text-emerald-800"]
		: t.status === "CANCELADO" ? ["Cancelado", "bg-slate-100 text-slate-500"]
		: t.situacao === "VENCIDO" ? ["Vencido", "bg-red-100 text-red-800"]
		: t.situacao === "VENCE_HOJE" ? ["Vence hoje", "bg-amber-100 text-amber-800"]
		: ["Em aberto", "bg-slate-100 text-slate-700"];
	return <span className={`rounded-full px-2 py-0.5 text-xs font-medium ${cor}`}>{txt}</span>;
}

// ----- Painel -------------------------------------------------------------------------
interface Resumo {
	hoje: string; receber: { mes: number; vencidos: number; total: number }; pagar: { mes: number; vencidos: number; total: number };
	realizado: { entradas: number; saidas: number }; saldo: number; saldoPrevisto: number; contas: Conta[]; proximos: Titulo[]; fiado: { clientes: number; total: number };
}

function Painel({ onIr }: { onIr: (a: Aba) => void }) {
	const [r, setR] = useState<Resumo | null>(null);
	const [erro, setErro] = useState("");
	useEffect(() => {
		api<Resumo>("/financeiro/resumo").then(setR).catch((e) => setErro((e as Error).message));
	}, []);
	if (!r) return <Erro msg={erro} />;
	return (
		<div className="space-y-3">
			<div className="grid grid-cols-2 gap-2 md:grid-cols-4">
				<Cartao titulo="Saldo hoje" valor={r.saldo} sub="Soma das contas" cor={r.saldo < 0 ? "text-red-700" : ""} />
				<Cartao titulo="Saldo previsto" valor={r.saldoPrevisto} sub="Com tudo em aberto pago" cor={r.saldoPrevisto < 0 ? "text-red-700" : ""} />
				<Cartao titulo="Entrou no mês" valor={r.realizado.entradas} cor="text-emerald-700" />
				<Cartao titulo="Saiu no mês" valor={r.realizado.saidas} cor="text-red-700" />
			</div>
			<div className="grid gap-2 md:grid-cols-2">
				<button onClick={() => onIr("receber")} className="rounded-xl bg-white p-4 text-left shadow-sm ring-1 ring-slate-200 hover:ring-slate-400">
					<div className="font-semibold">A receber</div>
					<div className="mt-1 text-sm text-slate-600">No mês: <b>{brl(r.receber.mes)}</b> · Total em aberto: <b>{brl(r.receber.total)}</b></div>
					{r.receber.vencidos > 0 && <div className="mt-1 text-sm font-semibold text-red-700">Vencido: {brl(r.receber.vencidos)}</div>}
					{r.fiado.total > 0 && <div className="mt-1 text-sm text-slate-500">Fiado: {r.fiado.clientes} cliente(s) devendo {brl(r.fiado.total)}</div>}
				</button>
				<button onClick={() => onIr("pagar")} className="rounded-xl bg-white p-4 text-left shadow-sm ring-1 ring-slate-200 hover:ring-slate-400">
					<div className="font-semibold">A pagar</div>
					<div className="mt-1 text-sm text-slate-600">No mês: <b>{brl(r.pagar.mes)}</b> · Total em aberto: <b>{brl(r.pagar.total)}</b></div>
					{r.pagar.vencidos > 0 && <div className="mt-1 text-sm font-semibold text-red-700">Vencido: {brl(r.pagar.vencidos)}</div>}
				</button>
			</div>
			<section className="rounded-xl bg-white p-4 shadow-sm ring-1 ring-slate-200">
				<h3 className="font-semibold">Vencidas e próximos 7 dias</h3>
				{r.proximos.length ? (
					<ul className="mt-2 divide-y divide-slate-100 text-sm">
						{r.proximos.map((t) => (
							<li key={t.id} className="flex items-center justify-between gap-2 py-2">
								<div className="min-w-0">
									<div className="truncate font-medium">{t.tipo === "RECEBER" ? "↓" : "↑"} {t.descricao}{t.parcelas > 1 ? ` (${t.parcela}/${t.parcelas})` : ""}</div>
									<div className="truncate text-xs text-slate-500">{t.pessoa_nome ?? ""} · vence {dataBr(t.vencimento)}</div>
								</div>
								<div className="flex shrink-0 items-center gap-2">
									<Selo t={t} />
									<b className={`tabular-nums ${t.tipo === "RECEBER" ? "text-emerald-700" : "text-red-700"}`}>{brl(t.valor_cent)}</b>
								</div>
							</li>
						))}
					</ul>
				) : (
					<p className="mt-2 text-sm text-slate-500">Nada vencido nem vencendo nesta semana.</p>
				)}
			</section>
			<section className="rounded-xl bg-white p-4 shadow-sm ring-1 ring-slate-200">
				<h3 className="font-semibold">Contas</h3>
				<ul className="mt-2 divide-y divide-slate-100 text-sm">
					{r.contas.filter((c) => c.ativo).map((c) => (
						<li key={c.id} className="flex justify-between py-1.5"><span>{c.nome}</span><b className={`tabular-nums ${c.saldo_cent < 0 ? "text-red-700" : ""}`}>{brl(c.saldo_cent)}</b></li>
					))}
				</ul>
				<p className="mt-2 text-xs text-slate-500">As vendas do caixa entram sozinhas: dinheiro no Caixa da loja, Pix e cartão na conta bancária.</p>
			</section>
		</div>
	);
}

// ----- Contas a receber / a pagar ------------------------------------------------------------
function Titulos({ tipo, contas, categorias }: { tipo: "RECEBER" | "PAGAR"; contas: Conta[]; categorias: Categoria[] }) {
	const [situacao, setSituacao] = useState("abertos");
	const [q, setQ] = useState("");
	const [lista, setLista] = useState<{ titulos: Titulo[]; total: number } | null>(null);
	const [erro, setErro] = useState("");
	const [novo, setNovo] = useState(false);
	const [baixando, setBaixando] = useState<Titulo | null>(null);
	const [aberto, setAberto] = useState<Titulo | null>(null);
	const [fiado, setFiado] = useState(false);
	const carregar = useCallback(
		() => api<{ titulos: Titulo[]; total: number }>(`/financeiro/titulos?tipo=${tipo}&situacao=${situacao}&q=${encodeURIComponent(q)}`).then(setLista).catch((e) => setErro((e as Error).message)),
		[tipo, situacao, q],
	);
	useEffect(() => {
		const t = setTimeout(carregar, 250);
		return () => clearTimeout(t);
	}, [carregar]);
	const rec = tipo === "RECEBER";
	return (
		<div className="space-y-3">
			<div className="flex flex-wrap items-center gap-2">
				<select value={situacao} onChange={(e) => setSituacao(e.target.value)} className="rounded-lg border border-slate-300 px-2 py-2 text-sm">
					<option value="abertos">Em aberto</option>
					<option value="vencidos">Vencidas</option>
					<option value="pagos">{rec ? "Recebidas" : "Pagas"}</option>
					<option value="todos">Todas</option>
					<option value="cancelados">Canceladas</option>
				</select>
				<input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Buscar descrição ou nome" className="min-w-0 flex-1 rounded-lg border border-slate-300 px-3 py-2 text-sm" />
				{rec && <button onClick={() => setFiado(true)} className={`${btn} bg-white ring-1 ring-slate-300 hover:bg-slate-50`}>Cobrar fiado</button>}
				<button onClick={() => setNovo(true)} className={`${btn} bg-slate-900 text-white hover:bg-slate-700`}>+ Nova conta {rec ? "a receber" : "a pagar"}</button>
			</div>
			<Erro msg={erro} />
			{lista && (
				<div className="overflow-hidden rounded-xl bg-white shadow-sm ring-1 ring-slate-200">
					{lista.titulos.length === 0 ? (
						<p className="p-6 text-center text-sm text-slate-500">Nenhuma conta aqui.</p>
					) : (
						<ul className="divide-y divide-slate-100">
							{lista.titulos.map((t) => (
								<li key={t.id} className="flex flex-wrap items-center gap-2 px-3 py-2.5 text-sm">
									<button onClick={() => setAberto(t)} className="min-w-0 flex-1 text-left">
										<div className="truncate font-medium">{t.descricao}{t.parcelas > 1 ? ` (${t.parcela}/${t.parcelas})` : ""}</div>
										<div className="truncate text-xs text-slate-500">
											{t.pessoa_nome ? `${t.pessoa_nome} · ` : ""}{t.status === "PAGO" ? `${rec ? "recebido" : "pago"} em ${dataBr(t.pago_em)}` : `vence ${dataBr(t.vencimento)}`}
											{t.origem === "FIADO" ? " · fiado" : t.origem === "NFE_COMPRA" ? " · NF-e de compra" : t.origem === "COMPRA" ? " · compra" : ""}
											{t.cobranca?.status === "PENDENTE" ? " · boleto/Pix emitido" : ""}
										</div>
									</button>
									<Selo t={t} />
									<div className="w-28 text-right">
										<b className="tabular-nums">{brl(t.status === "PAGO" ? (t.pago_cent ?? t.valor_cent) : t.valor_cent)}</b>
										{t.atualizado && t.atualizado.diasAtraso > 0 && <div className="text-xs text-red-700">c/ encargos {brl(t.atualizado.totalCent)}</div>}
									</div>
									{rec && t.status === "ABERTO" && t.pessoa_telefone && <BotaoWhats id={t.id} onErro={setErro} />}
									{t.status === "ABERTO" && (
										<button onClick={() => setBaixando(t)} className={`${btn} bg-emerald-600 text-white hover:bg-emerald-500`}>{rec ? "Receber" : "Pagar"}</button>
									)}
								</li>
							))}
						</ul>
					)}
					<div className="flex justify-between border-t border-slate-100 bg-slate-50 px-3 py-2 text-sm">
						<span className="text-slate-500">
							{lista.titulos.length} conta(s) ·{" "}
							<button
								onClick={() =>
									baixarCsv(`contas-a-${rec ? "receber" : "pagar"}-${hojeBr()}.csv`, [
										["Descrição", "Parcela", rec ? "Cliente" : "Fornecedor", "CPF/CNPJ", "Vencimento", "Valor (R$)", "Situação", rec ? "Recebido em" : "Pago em", rec ? "Valor recebido (R$)" : "Valor pago (R$)", "Origem", "Observação"],
										...lista.titulos.map((t) => [
											t.descricao, t.parcelas > 1 ? `${t.parcela}/${t.parcelas}` : "", t.pessoa_nome, t.pessoa_doc ? `'${t.pessoa_doc}` : "", dataBr(t.vencimento), reais(t.valor_cent),
											SIT[t.status === "ABERTO" ? t.situacao : t.status] ?? "Em aberto", dataBr(t.pago_em), reais(t.pago_cent),
											t.origem === "FIADO" ? "Fiado" : t.origem === "NFE_COMPRA" ? "NF-e de compra" : t.origem === "COMPRA" ? "Compra" : "Manual", t.obs,
										]),
									])
								}
								className="text-sky-700 hover:underline"
							>
								exportar planilha
							</button>
						</span>
						<b className="tabular-nums">{brl(lista.total)}</b>
					</div>
				</div>
			)}
			{novo && <NovoTitulo tipo={tipo} contas={contas} categorias={categorias} onFechar={() => setNovo(false)} onSalvo={() => { setNovo(false); carregar(); }} />}
			{baixando && <Baixa t={baixando} contas={contas} onFechar={() => setBaixando(null)} onFeito={() => { setBaixando(null); carregar(); }} />}
			{aberto && <Detalhe id={aberto.id} contas={contas} onFechar={() => { setAberto(null); carregar(); }} />}
			{fiado && <CobrarFiado onFechar={() => { setFiado(false); carregar(); }} />}
		</div>
	);
}

function Janela({ titulo, onFechar, children }: { titulo: string; onFechar: () => void; children: ReactNode }) {
	return (
		<div className="fixed inset-0 z-50 grid place-items-center bg-black/40 p-2" onClick={onFechar}>
			<div className="max-h-[95vh] w-full max-w-lg overflow-auto rounded-2xl bg-white p-5 shadow-xl" onClick={(e) => e.stopPropagation()}>
				<div className="mb-3 flex items-center justify-between">
					<h3 className="text-lg font-semibold">{titulo}</h3>
					<button onClick={onFechar} className="rounded-lg px-2 text-2xl leading-none text-slate-400 hover:text-slate-700" aria-label="Fechar">×</button>
				</div>
				{children}
			</div>
		</div>
	);
}

function Campo({ rotulo, children }: { rotulo: string; children: ReactNode }) {
	return (
		<label className="block text-sm">
			<span className="mb-1 block font-medium text-slate-700">{rotulo}</span>
			{children}
		</label>
	);
}

function NovoTitulo({ tipo, contas, categorias, onFechar, onSalvo }: { tipo: "RECEBER" | "PAGAR"; contas: Conta[]; categorias: Categoria[]; onFechar: () => void; onSalvo: () => void }) {
	const rec = tipo === "RECEBER";
	const [f, setF] = useState({ descricao: "", nome: "", doc: "", email: "", telefone: "", valor: "", vencimento: hojeBr(), modo: "UNICO", parcelas: "2", categoriaId: "", contaId: "", obs: "" });
	const [erro, setErro] = useState("");
	const [ocupado, setOcupado] = useState(false);
	const set = (k: keyof typeof f) => (e: { target: { value: string } }) => setF({ ...f, [k]: e.target.value });
	async function salvar(e: FormEvent) {
		e.preventDefault();
		const valorCent = parseCent(f.valor);
		if (!(valorCent > 0)) return setErro("Informe o valor");
		setOcupado(true);
		setErro("");
		try {
			await api("/financeiro/titulos", {
				body: {
					tipo, descricao: f.descricao, valorCent, vencimento: f.vencimento, modo: f.modo, parcelas: f.modo === "UNICO" ? 1 : Number(f.parcelas),
					pessoa: { nome: f.nome || null, doc: f.doc || null, email: f.email || null, telefone: f.telefone || null },
					categoriaId: f.categoriaId || null, contaId: f.contaId || null, obs: f.obs || null,
				},
			});
			onSalvo();
		} catch (e) {
			setErro((e as Error).message);
		} finally {
			setOcupado(false);
		}
	}
	const n = Number(f.parcelas) || 1;
	const v = parseCent(f.valor);
	return (
		<Janela titulo={`Nova conta ${rec ? "a receber" : "a pagar"}`} onFechar={onFechar}>
			<form onSubmit={salvar} className="space-y-3">
				<Campo rotulo="Descrição"><input required value={f.descricao} onChange={set("descricao")} className={inp} placeholder={rec ? "Ex.: Venda a prazo, serviço" : "Ex.: Aluguel, energia, fornecedor"} /></Campo>
				<div className="grid grid-cols-2 gap-2">
					<Campo rotulo={rec ? "Cliente" : "Fornecedor"}><input value={f.nome} onChange={set("nome")} className={inp} /></Campo>
					<Campo rotulo="CPF/CNPJ"><input value={f.doc} onChange={set("doc")} className={inp} inputMode="numeric" /></Campo>
				</div>
				{rec && (
					<div className="grid grid-cols-2 gap-2">
						<Campo rotulo="E-mail (lembretes)"><input type="email" value={f.email} onChange={set("email")} className={inp} /></Campo>
						<Campo rotulo="Telefone"><input value={f.telefone} onChange={set("telefone")} className={inp} inputMode="tel" /></Campo>
					</div>
				)}
				<div className="grid grid-cols-3 gap-2">
					<Campo rotulo="Como"><select value={f.modo} onChange={set("modo")} className={inp}><option value="UNICO">Uma vez</option><option value="PARCELADO">Parcelado</option><option value="REPETIR">Todo mês</option></select></Campo>
					<Campo rotulo={f.modo === "PARCELADO" ? "Valor total" : "Valor"}><input required value={f.valor} onChange={set("valor")} className={inp} inputMode="decimal" placeholder="0,00" /></Campo>
					<Campo rotulo={f.modo === "UNICO" ? "Vencimento" : "1º vencimento"}><input required type="date" value={f.vencimento} onChange={set("vencimento")} className={inp} /></Campo>
				</div>
				{f.modo !== "UNICO" && (
					<Campo rotulo={f.modo === "PARCELADO" ? "Parcelas" : "Quantos meses"}>
						<input type="number" min={2} max={60} value={f.parcelas} onChange={set("parcelas")} className={inp} />
						{v > 0 && <span className="mt-1 block text-xs text-slate-500">{f.modo === "PARCELADO" ? `${n}× de cerca de ${brl(Math.floor(v / n))}` : `${n} contas de ${brl(v)}, total ${brl(v * n)}`}</span>}
					</Campo>
				)}
				<div className="grid grid-cols-2 gap-2">
					<Campo rotulo="Categoria">
						<select value={f.categoriaId} onChange={set("categoriaId")} className={inp}>
							<option value="">—</option>
							{categorias.filter((c) => c.ativo && c.tipo === (rec ? "RECEITA" : "DESPESA")).map((c) => <option key={c.id} value={c.id}>{c.nome}</option>)}
						</select>
					</Campo>
					<Campo rotulo="Conta prevista">
						<select value={f.contaId} onChange={set("contaId")} className={inp}>
							<option value="">—</option>
							{contas.filter((c) => c.ativo).map((c) => <option key={c.id} value={c.id}>{c.nome}</option>)}
						</select>
					</Campo>
				</div>
				<Campo rotulo="Observação"><input value={f.obs} onChange={set("obs")} className={inp} /></Campo>
				<Erro msg={erro} />
				<button disabled={ocupado} className={`${btn} w-full bg-slate-900 py-3 text-white`}>Salvar</button>
			</form>
		</Janela>
	);
}

function Baixa({ t, contas, onFechar, onFeito }: { t: Titulo; contas: Conta[]; onFechar: () => void; onFeito: () => void }) {
	const rec = t.tipo === "RECEBER";
	const sugerido = t.atualizado?.totalCent ?? t.valor_cent;
	const [f, setF] = useState({ contaId: t.conta_id ?? contas.find((c) => c.ativo && c.tipo === "BANCO")?.id ?? contas[0]?.id ?? "", valor: centStr(sugerido), data: hojeBr(), forma: "PIX", resto: false });
	const [erro, setErro] = useState("");
	const [ocupado, setOcupado] = useState(false);
	const valorCent = parseCent(f.valor);
	async function salvar(e: FormEvent) {
		e.preventDefault();
		setOcupado(true);
		setErro("");
		try {
			await api(`/financeiro/titulos/${t.id}/baixar`, { body: { contaId: f.contaId, valorCent, data: f.data, forma: f.forma, restanteEmAberto: f.resto } });
			onFeito();
		} catch (e) {
			setErro((e as Error).message);
		} finally {
			setOcupado(false);
		}
	}
	return (
		<Janela titulo={rec ? "Registrar recebimento" : "Registrar pagamento"} onFechar={onFechar}>
			<form onSubmit={salvar} className="space-y-3">
				<p className="text-sm text-slate-600">{t.descricao}{t.pessoa_nome ? ` · ${t.pessoa_nome}` : ""} · {brl(t.valor_cent)} venc. {dataBr(t.vencimento)}</p>
				{t.atualizado && t.atualizado.diasAtraso > 0 && (
					<p className="rounded-lg bg-amber-50 px-3 py-2 text-xs text-amber-900">{t.atualizado.diasAtraso} dias de atraso: multa {brl(t.atualizado.multaCent)} + juros {brl(t.atualizado.jurosCent)}. Ajuste o valor se combinou outro.</p>
				)}
				<div className="grid grid-cols-2 gap-2">
					<Campo rotulo="Valor"><input value={f.valor} onChange={(e) => setF({ ...f, valor: e.target.value })} className={inp} inputMode="decimal" /></Campo>
					<Campo rotulo="Data"><input type="date" value={f.data} onChange={(e) => setF({ ...f, data: e.target.value })} className={inp} /></Campo>
				</div>
				<div className="grid grid-cols-2 gap-2">
					<Campo rotulo="Conta">
						<select required value={f.contaId} onChange={(e) => setF({ ...f, contaId: e.target.value })} className={inp}>
							{contas.filter((c) => c.ativo).map((c) => <option key={c.id} value={c.id}>{c.nome}</option>)}
						</select>
					</Campo>
					<Campo rotulo="Forma">
						<select value={f.forma} onChange={(e) => setF({ ...f, forma: e.target.value })} className={inp}>
							{["PIX", "DINHEIRO", "BOLETO", "CARTAO", "TRANSFERENCIA", "OUTRO"].map((x) => <option key={x} value={x}>{x === "CARTAO" ? "Cartão" : x === "TRANSFERENCIA" ? "Transferência" : x.charAt(0) + x.slice(1).toLowerCase()}</option>)}
						</select>
					</Campo>
				</div>
				{valorCent > 0 && valorCent < t.valor_cent && (
					<label className="flex items-center gap-2 text-sm">
						<input type="checkbox" checked={f.resto} onChange={(e) => setF({ ...f, resto: e.target.checked })} />
						Pagamento parcial: deixar {brl(t.valor_cent - valorCent)} em aberto
					</label>
				)}
				<Erro msg={erro} />
				<button disabled={ocupado || !(valorCent > 0)} className={`${btn} w-full bg-emerald-600 py-3 text-white`}>Confirmar</button>
			</form>
		</Janela>
	);
}

interface DetalheResp {
	titulo: Titulo;
	cobrancas: { id: string; status: string; valor_cent: number; vencimento: string; link: string | null; boleto_url: string | null; linha_digitavel: string | null; pix_copia_cola: string | null; criado_em: string }[];
	lembretes: { etapa: number; canal: string; destino: string; status: string; criado_em: string }[];
	movimentos: { valor_cent: number; data: string; forma: string | null }[];
}

function Detalhe({ id, onFechar }: { id: string; contas: Conta[]; onFechar: () => void }) {
	const [d, setD] = useState<DetalheResp | null>(null);
	const [erro, setErro] = useState("");
	const [ocupado, setOcupado] = useState(false);
	const [editando, setEditando] = useState(false);
	const [carne, setCarne] = useState<string | null>(null);
	const carregar = useCallback(() => api<DetalheResp>(`/financeiro/titulos/${id}`).then(setD).catch((e) => setErro((e as Error).message)), [id]);
	useEffect(() => {
		carregar();
	}, [carregar]);
	async function acao(caminho: string, pergunta?: string) {
		if (pergunta && !confirm(pergunta)) return;
		setOcupado(true);
		setErro("");
		try {
			await api(`/financeiro/titulos/${id}${caminho}`, { method: "POST" });
			await carregar();
		} catch (e) {
			setErro((e as Error).message);
		} finally {
			setOcupado(false);
		}
	}
	if (!d) return <Janela titulo="Conta" onFechar={onFechar}><Erro msg={erro} /></Janela>;
	const t = d.titulo;
	const cob = d.cobrancas.find((c) => c.status === "PENDENTE");
	const copiar = (s: string) => navigator.clipboard?.writeText(s);
	if (carne) return <Carne grupoId={carne} onFechar={() => { setCarne(null); carregar(); }} />;
	return (
		<Janela titulo={t.tipo === "RECEBER" ? "Conta a receber" : "Conta a pagar"} onFechar={onFechar}>
			{editando ? (
				<Editar t={t} onFechar={() => { setEditando(false); carregar(); }} />
			) : (
				<div className="space-y-3 text-sm">
					<div className="flex items-start justify-between gap-2">
						<div>
							<div className="text-base font-semibold">{t.descricao}{t.parcelas > 1 ? ` (${t.parcela}/${t.parcelas})` : ""}</div>
							<div className="text-slate-500">{[t.pessoa_nome, t.pessoa_doc, t.pessoa_email].filter(Boolean).join(" · ")}</div>
						</div>
						<Selo t={t} />
					</div>
					<div className="grid grid-cols-2 gap-2 rounded-xl bg-slate-50 p-3">
						<div>Valor<br /><b className="text-lg">{brl(t.valor_cent)}</b></div>
						<div>Vencimento<br /><b className="text-lg">{dataBr(t.vencimento)}</b></div>
						{t.status === "PAGO" && <div className="col-span-2">{t.tipo === "RECEBER" ? "Recebido" : "Pago"} {brl(t.pago_cent ?? 0)} em {dataBr(t.pago_em)}</div>}
					</div>
					{t.obs && <p className="text-slate-600">{t.obs}</p>}
					{cob && (
						<div className="space-y-2 rounded-xl p-3 ring-1 ring-sky-200">
							<div className="font-semibold text-sky-900">Boleto e Pix emitidos</div>
							{cob.link && <a href={cob.link} target="_blank" rel="noopener noreferrer" className="block truncate text-sky-700 underline">{cob.link}</a>}
							{cob.linha_digitavel && <button onClick={() => copiar(cob.linha_digitavel!)} className="block w-full truncate rounded-lg bg-slate-50 px-2 py-1 text-left font-mono text-xs" title="Copiar">Linha digitável: {cob.linha_digitavel}</button>}
							{cob.pix_copia_cola && <button onClick={() => copiar(cob.pix_copia_cola!)} className="block w-full truncate rounded-lg bg-slate-50 px-2 py-1 text-left font-mono text-xs" title="Copiar">Pix copia e cola: {cob.pix_copia_cola}</button>}
							<p className="text-xs text-slate-500">Quando o cliente pagar, a conta é baixada sozinha.</p>
						</div>
					)}
					{d.lembretes.length > 0 && (
						<div>
							<div className="font-medium">Lembretes</div>
							<ul className="text-xs text-slate-600">
								{d.lembretes.map((l, i) => <li key={i}>{dataBr(l.criado_em.slice(0, 10))} · {l.canal === "WHATSAPP" ? "WhatsApp" : "e-mail"} · {l.etapa < 0 ? `${-l.etapa} dia(s) antes` : l.etapa === 0 ? "no vencimento" : `${l.etapa} dia(s) de atraso`} · {l.destino} · {l.canal === "WHATSAPP" ? "aberto no WhatsApp" : l.status === "ENVIADO" ? "enviado" : "falhou"}</li>)}
							</ul>
						</div>
					)}
					<Erro msg={erro} />
					<div className="flex flex-wrap gap-2">
						{t.status === "ABERTO" && <button disabled={ocupado} onClick={() => setEditando(true)} className={`${btn} bg-white ring-1 ring-slate-300`}>Editar</button>}
						{t.status === "ABERTO" && t.tipo === "RECEBER" && (
							t.pessoa_telefone ? <BotaoWhats id={t.id} grande onErro={setErro} onFeito={carregar} /> : (
								<button disabled={ocupado} onClick={() => setEditando(true)} className={`${btn} bg-white text-emerald-700 ring-1 ring-slate-300`}>WhatsApp: informar celular</button>
							)
						)}
						{t.status === "ABERTO" && t.tipo === "RECEBER" && !cob && (
							<button disabled={ocupado} onClick={() => acao("/cobranca")} className={`${btn} bg-sky-600 text-white`}>Emitir boleto/Pix</button>
						)}
						{t.tipo === "RECEBER" && t.grupo_id && t.parcelas > 1 && (
							<button disabled={ocupado} onClick={() => setCarne(t.grupo_id)} className={`${btn} bg-white text-sky-700 ring-1 ring-slate-300`}>Carnê ({t.parcelas} parcelas)</button>
						)}
						{cob && <button disabled={ocupado} onClick={() => acao("/cobranca/cancelar", "Cancelar o boleto/Pix emitido?")} className={`${btn} bg-white ring-1 ring-slate-300`}>Cancelar boleto/Pix</button>}
						{t.status === "PAGO" && <button disabled={ocupado} onClick={() => acao("/estornar", "Desfazer este pagamento? A conta volta a ficar em aberto.")} className={`${btn} bg-white ring-1 ring-slate-300`}>Estornar</button>}
						{t.status === "ABERTO" && <button disabled={ocupado} onClick={() => acao("/cancelar", "Cancelar esta conta?")} className={`${btn} bg-white text-red-700 ring-1 ring-slate-300`}>Cancelar conta</button>}
					</div>
				</div>
			)}
		</Janela>
	);
}

function Editar({ t, onFechar }: { t: Titulo; onFechar: () => void }) {
	const [f, setF] = useState({ descricao: t.descricao, nome: t.pessoa_nome ?? "", doc: t.pessoa_doc ?? "", email: t.pessoa_email ?? "", telefone: t.pessoa_telefone ?? "", valor: centStr(t.valor_cent), vencimento: t.vencimento, obs: t.obs ?? "" });
	const [erro, setErro] = useState("");
	const set = (k: keyof typeof f) => (e: { target: { value: string } }) => setF({ ...f, [k]: e.target.value });
	async function salvar(e: FormEvent) {
		e.preventDefault();
		try {
			await api(`/financeiro/titulos/${t.id}`, {
				method: "PUT",
				body: {
					descricao: f.descricao, valorCent: parseCent(f.valor), vencimento: f.vencimento, obs: f.obs || null, categoriaId: t.categoria_id, contaId: t.conta_id,
					pessoa: { nome: f.nome || null, doc: f.doc || null, email: f.email, telefone: f.telefone || null },
				},
			});
			onFechar();
		} catch (e) {
			setErro((e as Error).message);
		}
	}
	return (
		<form onSubmit={salvar} className="space-y-3">
			<Campo rotulo="Descrição"><input value={f.descricao} onChange={set("descricao")} className={inp} /></Campo>
			<div className="grid grid-cols-2 gap-2">
				<Campo rotulo="Nome"><input value={f.nome} onChange={set("nome")} className={inp} /></Campo>
				<Campo rotulo="CPF/CNPJ"><input value={f.doc} onChange={set("doc")} className={inp} /></Campo>
				<Campo rotulo="E-mail"><input type="email" value={f.email} onChange={set("email")} className={inp} /></Campo>
				<Campo rotulo="Telefone"><input value={f.telefone} onChange={set("telefone")} className={inp} /></Campo>
				<Campo rotulo="Valor"><input value={f.valor} onChange={set("valor")} className={inp} inputMode="decimal" /></Campo>
				<Campo rotulo="Vencimento"><input type="date" value={f.vencimento} onChange={set("vencimento")} className={inp} /></Campo>
			</div>
			<Campo rotulo="Observação"><input value={f.obs} onChange={set("obs")} className={inp} /></Campo>
			<Erro msg={erro} />
			<div className="flex gap-2">
				<button type="button" onClick={onFechar} className={`${btn} flex-1 bg-white ring-1 ring-slate-300`}>Voltar</button>
				<button className={`${btn} flex-1 bg-slate-900 text-white`}>Salvar</button>
			</div>
		</form>
	);
}

function CobrarFiado({ onFechar }: { onFechar: () => void }) {
	const [lista, setLista] = useState<{ id: string; nome: string; documento: string | null; saldo_cent: number; cobrando_cent: number; ultima_compra: string | null }[] | null>(null);
	const [venc, setVenc] = useState(() => {
		const d = new Date(Date.now() - 3 * 3600e3);
		d.setUTCDate(d.getUTCDate() + 7);
		return d.toISOString().slice(0, 10);
	});
	const [email, setEmail] = useState<Record<string, string>>({});
	const [erro, setErro] = useState("");
	const [feito, setFeito] = useState<string[]>([]);
	useEffect(() => {
		api<{ clientes: NonNullable<typeof lista> }>("/financeiro/fiado").then((r) => setLista(r.clientes)).catch((e) => setErro((e as Error).message));
	}, []);
	async function cobrar(id: string) {
		setErro("");
		try {
			await api(`/financeiro/fiado/${id}/cobrar`, { body: { vencimento: venc, email: email[id] || null } });
			setFeito([...feito, id]);
		} catch (e) {
			setErro((e as Error).message);
		}
	}
	return (
		<Janela titulo="Cobrar fiado" onFechar={onFechar}>
			<p className="mb-2 text-sm text-slate-600">Transforma o que o cliente deve numa conta a receber: entra na régua de lembretes e pode virar boleto/Pix. O que ele pagar no caixa é abatido sozinho.</p>
			<Campo rotulo="Vencimento"><input type="date" value={venc} onChange={(e) => setVenc(e.target.value)} className={inp} /></Campo>
			<Erro msg={erro} />
			<ul className="mt-3 divide-y divide-slate-100 text-sm">
				{lista?.length === 0 && <li className="py-3 text-slate-500">Nenhum cliente devendo no fiado.</li>}
				{lista?.map((c) => {
					const livre = c.saldo_cent - c.cobrando_cent;
					return (
						<li key={c.id} className="space-y-1 py-2">
							<div className="flex items-center justify-between gap-2">
								<div className="min-w-0">
									<div className="truncate font-medium">{c.nome}</div>
									<div className="text-xs text-slate-500">deve {brl(c.saldo_cent)}{c.cobrando_cent ? ` · já em cobrança ${brl(c.cobrando_cent)}` : ""}</div>
								</div>
								{feito.includes(c.id) ? (
									<span className="text-xs font-semibold text-emerald-700">Conta criada</span>
								) : livre > 0 ? (
									<button onClick={() => cobrar(c.id)} className={`${btn} bg-slate-900 text-white`}>Cobrar {brl(livre)}</button>
								) : (
									<span className="text-xs text-slate-500">Já em cobrança</span>
								)}
							</div>
							{livre > 0 && !feito.includes(c.id) && <input type="email" placeholder="E-mail para os lembretes (opcional)" value={email[c.id] ?? ""} onChange={(e) => setEmail({ ...email, [c.id]: e.target.value })} className={inp} />}
						</li>
					);
				})}
			</ul>
		</Janela>
	);
}

// ----- Fluxo de caixa -----------------------------------------------------------------
interface FluxoResp {
	saldoInicial: number; hoje: string;
	linhas: { periodo: string; entradas: number; saidas: number; aReceber: number; aPagar: number; saldo: number }[];
	categorias: { nome: string; tipo: string; total: number }[];
}

function Fluxo() {
	const [agrupar, setAgrupar] = useState<"dia" | "mes">("dia");
	const [de, setDe] = useState(() => `${hojeBr().slice(0, 7)}-01`);
	const [r, setR] = useState<FluxoResp | null>(null);
	const [erro, setErro] = useState("");
	const [soMov, setSoMov] = useState(true);
	useEffect(() => {
		const ate = agrupar === "mes" ? (() => { const d = new Date(`${de}T12:00:00Z`); d.setUTCMonth(d.getUTCMonth() + 12); d.setUTCDate(0); return d.toISOString().slice(0, 10); })() : "";
		api<FluxoResp>(`/financeiro/fluxo?de=${de}${ate ? `&ate=${ate}` : ""}&agrupar=${agrupar}`).then(setR).catch((e) => setErro((e as Error).message));
	}, [de, agrupar]);
	const rotulo = (p: string) => (p.length === 7 ? new Date(`${p}-15T12:00:00Z`).toLocaleDateString("pt-BR", { month: "short", year: "numeric" }) : dataBr(p));
	const linhas = r ? (soMov ? r.linhas.filter((l) => l.entradas || l.saidas || l.aReceber || l.aPagar) : r.linhas) : [];
	return (
		<div className="space-y-3">
			<div className="flex flex-wrap items-center gap-2 text-sm">
				<select value={agrupar} onChange={(e) => setAgrupar(e.target.value as "dia" | "mes")} className="rounded-lg border border-slate-300 px-2 py-2">
					<option value="dia">Por dia (60 dias)</option>
					<option value="mes">Por mês (12 meses)</option>
				</select>
				<label className="flex items-center gap-1">a partir de <input type="date" value={de} onChange={(e) => e.target.value && setDe(e.target.value)} className="rounded-lg border border-slate-300 px-2 py-1.5" /></label>
				{agrupar === "dia" && <label className="flex items-center gap-1"><input type="checkbox" checked={soMov} onChange={(e) => setSoMov(e.target.checked)} /> só dias com movimento</label>}
				{r && (
					<button
						onClick={() =>
							baixarCsv(`fluxo-de-caixa-${de}.csv`, [
								[agrupar === "mes" ? "Mês" : "Dia", "Entrou (R$)", "Saiu (R$)", "A receber (R$)", "A pagar (R$)", "Saldo (R$)"],
								["Saldo anterior", "", "", "", "", reais(r.saldoInicial)],
								...linhas.map((l) => [l.periodo.length === 7 ? l.periodo : dataBr(l.periodo), reais(l.entradas), reais(l.saidas), reais(l.aReceber), reais(l.aPagar), reais(l.saldo)]),
							])
						}
						className="ml-auto text-sky-700 hover:underline"
					>
						Exportar planilha
					</button>
				)}
			</div>
			<Erro msg={erro} />
			{r && (
				<>
					<div className="overflow-x-auto rounded-xl bg-white shadow-sm ring-1 ring-slate-200">
						<table className="w-full text-sm tabular-nums">
							<thead className="bg-slate-50 text-xs text-slate-500">
								<tr>
									<th className="px-3 py-2 text-left">{agrupar === "mes" ? "Mês" : "Dia"}</th>
									<th className="px-3 py-2 text-right">Entrou</th>
									<th className="px-3 py-2 text-right">Saiu</th>
									<th className="px-3 py-2 text-right">A receber</th>
									<th className="px-3 py-2 text-right">A pagar</th>
									<th className="px-3 py-2 text-right">Saldo</th>
								</tr>
							</thead>
							<tbody className="divide-y divide-slate-100">
								<tr className="text-slate-500"><td className="px-3 py-1.5" colSpan={5}>Saldo anterior</td><td className="px-3 py-1.5 text-right">{brl(r.saldoInicial)}</td></tr>
								{linhas.map((l) => (
									<tr key={l.periodo} className={l.periodo === r.hoje || l.periodo === r.hoje.slice(0, 7) ? "bg-sky-50" : ""}>
										<td className="px-3 py-1.5">{rotulo(l.periodo)}</td>
										<td className="px-3 py-1.5 text-right text-emerald-700">{l.entradas ? brl(l.entradas) : ""}</td>
										<td className="px-3 py-1.5 text-right text-red-700">{l.saidas ? brl(l.saidas) : ""}</td>
										<td className="px-3 py-1.5 text-right text-emerald-600/70">{l.aReceber ? brl(l.aReceber) : ""}</td>
										<td className="px-3 py-1.5 text-right text-red-600/70">{l.aPagar ? brl(l.aPagar) : ""}</td>
										<td className={`px-3 py-1.5 text-right font-semibold ${l.saldo < 0 ? "text-red-700" : ""}`}>{brl(l.saldo)}</td>
									</tr>
								))}
							</tbody>
						</table>
					</div>
					<p className="text-xs text-slate-500">"Entrou" e "Saiu" já aconteceram; "A receber" e "A pagar" são as contas em aberto pelo vencimento (as vencidas aparecem hoje). Transferências entre contas não entram.</p>
					{r.categorias.length > 0 && (
						<section className="rounded-xl bg-white p-4 shadow-sm ring-1 ring-slate-200">
							<h3 className="font-semibold">Por categoria (realizado no período)</h3>
							<ul className="mt-2 divide-y divide-slate-100 text-sm">
								{r.categorias.map((c) => (
									<li key={c.nome + c.tipo} className="flex justify-between py-1.5"><span>{c.nome}</span><b className={c.tipo === "ENTRADA" ? "text-emerald-700" : "text-red-700"}>{c.tipo === "ENTRADA" ? "+" : "−"} {brl(c.total)}</b></li>
								))}
							</ul>
						</section>
					)}
				</>
			)}
		</div>
	);
}

// ----- Extrato ----------------------------------------------------------------------
interface Mov { id: string; conta_id: string; tipo: "ENTRADA" | "SAIDA"; valor_cent: number; data: string; descricao: string; forma: string | null; transferencia_id: string | null; manual: number }

function Extrato({ contas, categorias, recarregar }: { contas: Conta[]; categorias: Categoria[]; recarregar: () => Promise<void> }) {
	const [de, setDe] = useState(() => `${hojeBr().slice(0, 7)}-01`);
	const [ate, setAte] = useState(hojeBr);
	const [conta, setConta] = useState("");
	const [movs, setMovs] = useState<Mov[] | null>(null);
	const [erro, setErro] = useState("");
	const [novo, setNovo] = useState<"mov" | "transf" | null>(null);
	const carregar = useCallback(() => api<{ movimentos: Mov[] }>(`/financeiro/movimentos?de=${de}&ate=${ate}&conta=${conta}`).then((r) => setMovs(r.movimentos)).catch((e) => setErro((e as Error).message)), [de, ate, conta]);
	useEffect(() => {
		carregar();
	}, [carregar]);
	const nomeConta = (id: string) => contas.find((c) => c.id === id)?.nome ?? "";
	async function apagar(m: Mov) {
		if (!confirm(`Apagar "${m.descricao}"?`)) return;
		try {
			await api(`/financeiro/movimentos/${encodeURIComponent(m.id)}`, { method: "DELETE" });
			carregar();
			recarregar();
		} catch (e) {
			setErro((e as Error).message);
		}
	}
	const entradas = movs?.filter((m) => m.tipo === "ENTRADA" && !m.transferencia_id).reduce((s, m) => s + m.valor_cent, 0) ?? 0;
	const saidas = movs?.filter((m) => m.tipo === "SAIDA" && !m.transferencia_id).reduce((s, m) => s + m.valor_cent, 0) ?? 0;
	return (
		<div className="space-y-3">
			<div className="flex flex-wrap items-center gap-2 text-sm">
				<input type="date" value={de} onChange={(e) => setDe(e.target.value)} className="rounded-lg border border-slate-300 px-2 py-1.5" />
				<span>até</span>
				<input type="date" value={ate} onChange={(e) => setAte(e.target.value)} className="rounded-lg border border-slate-300 px-2 py-1.5" />
				<select value={conta} onChange={(e) => setConta(e.target.value)} className="rounded-lg border border-slate-300 px-2 py-2">
					<option value="">Todas as contas</option>
					{contas.map((c) => <option key={c.id} value={c.id}>{c.nome}</option>)}
				</select>
				<div className="ml-auto flex gap-2">
					{movs && movs.length > 0 && (
						<button
							onClick={() =>
								baixarCsv(`extrato-${de}-a-${ate}.csv`, [
									["Data", "Conta", "Descrição", "Entrada (R$)", "Saída (R$)", "Forma"],
									...movs.slice().reverse().map((m) => [dataBr(m.data), nomeConta(m.conta_id), m.descricao, m.tipo === "ENTRADA" ? reais(m.valor_cent) : "", m.tipo === "SAIDA" ? reais(m.valor_cent) : "", m.forma]),
								])
							}
							className={`${btn} bg-white text-sky-700 ring-1 ring-slate-300`}
						>
							Exportar
						</button>
					)}
					<button onClick={() => setNovo("transf")} className={`${btn} bg-white ring-1 ring-slate-300`}>Transferir</button>
					<button onClick={() => setNovo("mov")} className={`${btn} bg-slate-900 text-white`}>+ Lançamento</button>
				</div>
			</div>
			<Erro msg={erro} />
			{movs && (
				<div className="overflow-hidden rounded-xl bg-white shadow-sm ring-1 ring-slate-200">
					<ul className="divide-y divide-slate-100 text-sm">
						{movs.length === 0 && <li className="p-6 text-center text-slate-500">Nenhum lançamento no período.</li>}
						{movs.map((m) => (
							<li key={m.id} className="flex items-center gap-2 px-3 py-2">
								<div className="w-20 shrink-0 text-xs text-slate-500">{dataBr(m.data)}</div>
								<div className="min-w-0 flex-1">
									<div className="truncate">{m.descricao}</div>
									<div className="text-xs text-slate-500">{nomeConta(m.conta_id)}</div>
								</div>
								<b className={`tabular-nums ${m.tipo === "ENTRADA" ? "text-emerald-700" : "text-red-700"}`}>{m.tipo === "ENTRADA" ? "+" : "−"} {brl(m.valor_cent)}</b>
								{(m.manual === 1 || m.transferencia_id) && <button onClick={() => apagar(m)} className="px-1 text-slate-400 hover:text-red-600" title="Apagar">×</button>}
							</li>
						))}
					</ul>
					<div className="flex justify-end gap-4 border-t border-slate-100 bg-slate-50 px-3 py-2 text-sm tabular-nums">
						<span className="text-emerald-700">+ {brl(entradas)}</span>
						<span className="text-red-700">− {brl(saidas)}</span>
						<b>= {brl(entradas - saidas)}</b>
					</div>
				</div>
			)}
			{novo && <NovoMov transf={novo === "transf"} contas={contas} categorias={categorias} onFechar={() => setNovo(null)} onSalvo={() => { setNovo(null); carregar(); recarregar(); }} />}
		</div>
	);
}

function NovoMov({ transf, contas, categorias, onFechar, onSalvo }: { transf: boolean; contas: Conta[]; categorias: Categoria[]; onFechar: () => void; onSalvo: () => void }) {
	const ativas = contas.filter((c) => c.ativo);
	const [f, setF] = useState({ tipo: "SAIDA", contaId: ativas[0]?.id ?? "", para: ativas[1]?.id ?? "", valor: "", data: hojeBr(), descricao: "", categoriaId: "" });
	const [erro, setErro] = useState("");
	const set = (k: keyof typeof f) => (e: { target: { value: string } }) => setF({ ...f, [k]: e.target.value });
	async function salvar(e: FormEvent) {
		e.preventDefault();
		try {
			if (transf) await api("/financeiro/transferencias", { body: { de: f.contaId, para: f.para, valorCent: parseCent(f.valor), data: f.data, descricao: f.descricao || null } });
			else await api("/financeiro/movimentos", { body: { contaId: f.contaId, tipo: f.tipo, valorCent: parseCent(f.valor), data: f.data, descricao: f.descricao, categoriaId: f.categoriaId || null } });
			onSalvo();
		} catch (e) {
			setErro((e as Error).message);
		}
	}
	return (
		<Janela titulo={transf ? "Transferência entre contas" : "Lançamento avulso"} onFechar={onFechar}>
			<form onSubmit={salvar} className="space-y-3">
				{!transf && (
					<div className="flex gap-2">
						{(["SAIDA", "ENTRADA"] as const).map((x) => (
							<button key={x} type="button" onClick={() => setF({ ...f, tipo: x, categoriaId: "" })} className={`${btn} flex-1 ${f.tipo === x ? (x === "ENTRADA" ? "bg-emerald-600 text-white" : "bg-red-600 text-white") : "bg-white ring-1 ring-slate-300"}`}>
								{x === "ENTRADA" ? "Entrada" : "Saída"}
							</button>
						))}
					</div>
				)}
				<div className="grid grid-cols-2 gap-2">
					<Campo rotulo={transf ? "De" : "Conta"}>
						<select value={f.contaId} onChange={set("contaId")} className={inp}>{ativas.map((c) => <option key={c.id} value={c.id}>{c.nome}</option>)}</select>
					</Campo>
					{transf ? (
						<Campo rotulo="Para"><select value={f.para} onChange={set("para")} className={inp}>{ativas.map((c) => <option key={c.id} value={c.id}>{c.nome}</option>)}</select></Campo>
					) : (
						<Campo rotulo="Categoria">
							<select value={f.categoriaId} onChange={set("categoriaId")} className={inp}>
								<option value="">—</option>
								{categorias.filter((c) => c.ativo && c.tipo === (f.tipo === "ENTRADA" ? "RECEITA" : "DESPESA")).map((c) => <option key={c.id} value={c.id}>{c.nome}</option>)}
							</select>
						</Campo>
					)}
					<Campo rotulo="Valor"><input required value={f.valor} onChange={set("valor")} className={inp} inputMode="decimal" placeholder="0,00" /></Campo>
					<Campo rotulo="Data"><input type="date" value={f.data} onChange={set("data")} className={inp} /></Campo>
				</div>
				<Campo rotulo="Descrição"><input required={!transf} value={f.descricao} onChange={set("descricao")} className={inp} placeholder={transf ? "Ex.: Depósito do caixa no banco" : "Ex.: Retirada do dono, tarifa bancária"} /></Campo>
				<Erro msg={erro} />
				<button className={`${btn} w-full bg-slate-900 py-3 text-white`}>Salvar</button>
			</form>
		</Janela>
	);
}

// ----- Configurar ---------------------------------------------------------------------
interface ConfigResp {
	multaPct: number; jurosMesPct: number; lembretesAtivos: boolean; etapas: number[];
	asaas: { ambiente: string; webhookOk: boolean; contaId: string | null; desde: string } | null; webhookUrl: string;
}

function Config({ contas, categorias, recarregar }: { contas: Conta[]; categorias: Categoria[]; recarregar: () => Promise<void> }) {
	const [cfg, setCfg] = useState<ConfigResp | null>(null);
	const [f, setF] = useState({ multa: "2", juros: "1", lembretes: true, etapas: "-3, 0, 1, 5" });
	const [asaas, setAsaas] = useState({ chave: "", ambiente: "PRODUCAO", contaId: "" });
	const [msg, setMsg] = useState("");
	const [erro, setErro] = useState("");
	const [ocupado, setOcupado] = useState(false);
	const [novaConta, setNovaConta] = useState({ nome: "", tipo: "BANCO", saldo: "" });
	const [novaCat, setNovaCat] = useState({ nome: "", tipo: "DESPESA" });
	const carregar = useCallback(
		() =>
			api<ConfigResp>("/financeiro/config").then((c) => {
				setCfg(c);
				setF({ multa: String(c.multaPct).replace(".", ","), juros: String(c.jurosMesPct).replace(".", ","), lembretes: c.lembretesAtivos, etapas: c.etapas.join(", ") });
				setAsaas((a) => ({ ...a, contaId: c.asaas?.contaId ?? "" }));
			}),
		[],
	);
	useEffect(() => {
		carregar().catch((e) => setErro((e as Error).message));
	}, [carregar]);
	async function fazer(fn: () => Promise<unknown>, ok: string) {
		setErro("");
		setMsg("");
		setOcupado(true);
		try {
			const r = await fn();
			const aviso = (r as { aviso?: string | null; webhookUrl?: string; webhookToken?: string } | undefined);
			setMsg(aviso?.aviso ? `${aviso.aviso}\nURL: ${aviso.webhookUrl}\nToken: ${aviso.webhookToken}` : ok);
			await carregar();
			await recarregar();
		} catch (e) {
			setErro((e as Error).message);
		} finally {
			setOcupado(false);
		}
	}
	if (!cfg) return <Erro msg={erro} />;
	const num = (s: string) => Number(s.replace(",", "."));
	return (
		<div className="space-y-3">
			{msg && <p className="whitespace-pre-line rounded-lg bg-emerald-50 px-3 py-2 text-sm text-emerald-800">{msg}</p>}
			<Erro msg={erro} />

			<section className="space-y-3 rounded-xl bg-white p-5 shadow-sm ring-1 ring-slate-200">
				<h3 className="font-semibold">Boleto e Pix (Asaas da loja)</h3>
				{cfg.asaas ? (
					<div className="space-y-2 text-sm">
						<p className="rounded-lg bg-emerald-50 px-3 py-2 text-emerald-900">
							Ligado ({cfg.asaas.ambiente === "SANDBOX" ? "ambiente de testes" : "produção"}). {cfg.asaas.webhookOk ? "Pagamentos baixam sozinhos." : "Atenção: o aviso de pagamento não foi cadastrado no Asaas."}
						</p>
						<button disabled={ocupado} onClick={() => confirm("Desligar o Asaas? Os boletos já emitidos continuam valendo lá.") && fazer(() => api("/financeiro/integracoes/asaas", { method: "DELETE" }), "Asaas desligado.")} className={`${btn} bg-white text-red-700 ring-1 ring-slate-300`}>
							Desligar
						</button>
					</div>
				) : (
					<p className="text-sm text-slate-600">O dinheiro cai na sua conta Asaas. Crie a conta em asaas.com, copie a chave em Integrações › Chave de API e cole aqui.</p>
				)}
				<div className="grid gap-2 sm:grid-cols-3">
					<div className="sm:col-span-3"><Campo rotulo={cfg.asaas ? "Trocar a chave de API" : "Chave de API"}><input value={asaas.chave} onChange={(e) => setAsaas({ ...asaas, chave: e.target.value })} className={inp} placeholder="$aact_..." autoComplete="off" /></Campo></div>
					<Campo rotulo="Ambiente"><select value={asaas.ambiente} onChange={(e) => setAsaas({ ...asaas, ambiente: e.target.value })} className={inp}><option value="PRODUCAO">Produção</option><option value="SANDBOX">Testes (sandbox)</option></select></Campo>
					<div className="sm:col-span-2">
						<Campo rotulo="Recebimentos entram na conta">
							<select value={asaas.contaId} onChange={(e) => setAsaas({ ...asaas, contaId: e.target.value })} className={inp}>
								<option value="">Carteira "Asaas" (criada sozinha)</option>
								{contas.filter((c) => c.ativo).map((c) => <option key={c.id} value={c.id}>{c.nome}</option>)}
							</select>
						</Campo>
					</div>
				</div>
				<button disabled={ocupado || asaas.chave.length < 20} onClick={() => fazer(() => api("/financeiro/integracoes/asaas", { method: "PUT", body: { chave: asaas.chave, ambiente: asaas.ambiente, contaId: asaas.contaId || null } }).then((r) => { setAsaas({ ...asaas, chave: "" }); return r; }), "Asaas ligado. Já dá para emitir boleto/Pix nas contas a receber.")} className={`${btn} bg-sky-600 text-white`}>
					{cfg.asaas ? "Salvar nova chave" : "Ligar Asaas"}
				</button>
				<p className="text-xs text-slate-500">Sicoob, Caixa, Itaú e Mercado Pago chegam nas próximas versões.</p>
			</section>

			<section className="space-y-3 rounded-xl bg-white p-5 shadow-sm ring-1 ring-slate-200">
				<h3 className="font-semibold">Atraso e lembretes</h3>
				<div className="grid grid-cols-2 gap-2">
					<Campo rotulo="Multa por atraso (%)"><input value={f.multa} onChange={(e) => setF({ ...f, multa: e.target.value })} className={inp} inputMode="decimal" /></Campo>
					<Campo rotulo="Juros ao mês (%)"><input value={f.juros} onChange={(e) => setF({ ...f, juros: e.target.value })} className={inp} inputMode="decimal" /></Campo>
				</div>
				<label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={f.lembretes} onChange={(e) => setF({ ...f, lembretes: e.target.checked })} /> Mandar lembretes de pagamento por e-mail aos clientes</label>
				<Campo rotulo="Quando lembrar (dias em relação ao vencimento; negativo = antes)">
					<input value={f.etapas} onChange={(e) => setF({ ...f, etapas: e.target.value })} className={inp} placeholder="-3, 0, 1, 5" />
					<span className="mt-1 block text-xs text-slate-500">Padrão: 3 dias antes, no dia, 1 e 5 dias depois. Os e-mails saem às 9h, em nome da loja, para as contas a receber com e-mail.</span>
				</Campo>
				<button
					disabled={ocupado}
					onClick={() =>
						fazer(
							() => api("/financeiro/config", { method: "PUT", body: { multaPct: num(f.multa), jurosMesPct: num(f.juros), lembretesAtivos: f.lembretes, etapas: f.etapas.split(/[,;\s]+/).filter(Boolean).map(Number).filter(Number.isInteger) } }),
							"Configuração salva.",
						)
					}
					className={`${btn} bg-slate-900 text-white`}
				>
					Salvar
				</button>
			</section>

			<section className="space-y-3 rounded-xl bg-white p-5 shadow-sm ring-1 ring-slate-200">
				<h3 className="font-semibold">Contas (caixa, bancos, carteiras)</h3>
				<ul className="divide-y divide-slate-100 text-sm">
					{contas.map((c) => (
						<li key={c.id} className="flex items-center justify-between gap-2 py-1.5">
							<span className={c.ativo ? "" : "text-slate-400 line-through"}>{c.nome} <span className="text-xs text-slate-400">{c.tipo.toLowerCase()}</span></span>
							<span className="flex items-center gap-2">
								<b className="tabular-nums">{brl(c.saldo_cent)}</b>
								<button disabled={ocupado} onClick={() => { const s = prompt(`Saldo inicial de ${c.nome} (o que havia quando começou a usar o Financeiro):`, centStr(c.saldo_inicial_cent)); if (s !== null && !Number.isNaN(parseCent(s || "0"))) fazer(() => api(`/financeiro/contas/${c.id}`, { method: "PUT", body: { nome: c.nome, saldoInicialCent: parseCent(s || "0"), ativo: !!c.ativo } }), "Saldo inicial salvo."); }} className="text-xs text-sky-700 hover:underline">saldo inicial</button>
								<button disabled={ocupado} onClick={() => fazer(() => api(`/financeiro/contas/${c.id}`, { method: "PUT", body: { nome: c.nome, saldoInicialCent: c.saldo_inicial_cent, ativo: !c.ativo } }), c.ativo ? "Conta desativada." : "Conta reativada.")} className="text-xs text-slate-500 hover:underline">{c.ativo ? "desativar" : "reativar"}</button>
							</span>
						</li>
					))}
				</ul>
				<div className="grid grid-cols-[1fr_auto_7rem_auto] gap-2">
					<input value={novaConta.nome} onChange={(e) => setNovaConta({ ...novaConta, nome: e.target.value })} placeholder="Ex.: Sicoob, Itaú" className={inp} />
					<select value={novaConta.tipo} onChange={(e) => setNovaConta({ ...novaConta, tipo: e.target.value })} className="rounded-lg border border-slate-300 px-2 text-sm"><option value="BANCO">Banco</option><option value="CAIXA">Caixa</option><option value="CARTEIRA">Carteira</option></select>
					<input value={novaConta.saldo} onChange={(e) => setNovaConta({ ...novaConta, saldo: e.target.value })} placeholder="Saldo hoje" className={inp} inputMode="decimal" />
					<button disabled={ocupado || novaConta.nome.trim().length < 2} onClick={() => fazer(() => api("/financeiro/contas", { body: { nome: novaConta.nome, tipo: novaConta.tipo, saldoInicialCent: parseCent(novaConta.saldo || "0") || 0 } }).then(() => setNovaConta({ nome: "", tipo: "BANCO", saldo: "" })), "Conta criada.")} className={`${btn} bg-slate-900 text-white`}>Criar</button>
				</div>
			</section>

			<section className="space-y-3 rounded-xl bg-white p-5 shadow-sm ring-1 ring-slate-200">
				<h3 className="font-semibold">Categorias</h3>
				<div className="grid gap-3 sm:grid-cols-2">
					{(["RECEITA", "DESPESA"] as const).map((tipo) => (
						<div key={tipo}>
							<div className="mb-1 text-xs font-semibold uppercase text-slate-500">{tipo === "RECEITA" ? "Receitas" : "Despesas"}</div>
							<ul className="text-sm">
								{categorias.filter((c) => c.tipo === tipo).map((c) => (
									<li key={c.id} className="flex justify-between py-0.5">
										<span className={c.ativo ? "" : "text-slate-400 line-through"}>{c.nome}</span>
										<button disabled={ocupado} onClick={() => fazer(() => api(`/financeiro/categorias/${c.id}`, { method: "PUT", body: { nome: c.nome, ativo: !c.ativo } }), "Categoria atualizada.")} className="text-xs text-slate-500 hover:underline">{c.ativo ? "ocultar" : "mostrar"}</button>
									</li>
								))}
							</ul>
						</div>
					))}
				</div>
				<div className="grid grid-cols-[1fr_auto_auto] gap-2">
					<input value={novaCat.nome} onChange={(e) => setNovaCat({ ...novaCat, nome: e.target.value })} placeholder="Nova categoria" className={inp} />
					<select value={novaCat.tipo} onChange={(e) => setNovaCat({ ...novaCat, tipo: e.target.value })} className="rounded-lg border border-slate-300 px-2 text-sm"><option value="DESPESA">Despesa</option><option value="RECEITA">Receita</option></select>
					<button disabled={ocupado || novaCat.nome.trim().length < 2} onClick={() => fazer(() => api("/financeiro/categorias", { body: novaCat }).then(() => setNovaCat({ ...novaCat, nome: "" })), "Categoria criada.")} className={`${btn} bg-slate-900 text-white`}>Criar</button>
				</div>
			</section>
		</div>
	);
}

// ----- Carnê ----------------------------------------------------------------------------
interface CarneResp {
	loja: { razao_social: string; nome_fantasia: string | null; cnpj: string; telefone: string | null } | null;
	titulos: (Titulo & { cobranca: { link: string | null; boleto_url: string | null; linha_digitavel: string | null; pix_copia_cola: string | null } | null })[];
}

const esc = (s: string) => s.replace(/[&<>"']/g, (ch) => `&#${ch.charCodeAt(0)};`);
const qrSvg = (texto: string) => {
	const qr = qrcode(0, "M");
	qr.addData(texto);
	qr.make();
	return qr.createSvgTag({ cellSize: 3, margin: 2, scalable: true });
};

/** Folha do carnê para imprimir: uma parcela por bloco, com linha digitável, Pix (QR) e link. */
function imprimirCarne(d: CarneResp) {
	const loja = d.loja?.nome_fantasia || d.loja?.razao_social || "";
	const blocos = d.titulos
		.map((t) => {
			const c = t.cobranca;
			return `<section>
  <div class="topo"><b>${esc(loja)}</b><span>Parcela ${t.parcela}/${t.parcelas}</span></div>
  <div class="corpo">
    <div class="dados">
      <div><small>Cliente</small><br>${esc(t.pessoa_nome ?? "")}</div>
      <div class="lado"><div><small>Vencimento</small><br><b>${dataBr(t.vencimento)}</b></div><div><small>Valor</small><br><b>${esc(brl(t.valor_cent))}</b></div></div>
      <div><small>Referente a</small><br>${esc(t.descricao)}</div>
      ${t.status === "PAGO" ? `<div class="pago">PAGO em ${dataBr(t.pago_em)}</div>` : ""}
      ${c?.linha_digitavel ? `<div class="linha"><small>Linha digitável</small><br>${esc(c.linha_digitavel)}</div>` : ""}
      ${c?.link ? `<div class="link">${esc(c.link)}</div>` : t.status !== "PAGO" ? `<div class="link">Pagamento direto na loja.</div>` : ""}
    </div>
    ${c?.pix_copia_cola && t.status !== "PAGO" ? `<div class="qr">${qrSvg(c.pix_copia_cola)}<small>Pague com Pix</small></div>` : ""}
  </div>
</section>`;
		})
		.join("");
	const w = window.open("", "_blank");
	if (!w) return alert("O navegador bloqueou a janela de impressão. Permita pop-ups para este site.");
	w.document.write(`<!DOCTYPE html><html lang="pt-BR"><head><meta charset="utf-8"><title>Carnê · ${esc(d.titulos[0]?.pessoa_nome ?? "")}</title>
<style>
  body{font-family:Arial,sans-serif;color:#0f172a;margin:0;padding:12px}
  section{border:1px dashed #94a3b8;border-radius:6px;padding:10px 12px;margin-bottom:10px;page-break-inside:avoid}
  .topo{display:flex;justify-content:space-between;border-bottom:1px solid #e2e8f0;padding-bottom:4px;margin-bottom:6px;font-size:14px}
  .corpo{display:flex;gap:12px}.dados{flex:1;display:grid;gap:5px;font-size:13px}.lado{display:flex;gap:30px}
  small{color:#64748b;font-size:10px;text-transform:uppercase}.linha{font-family:monospace;font-size:12px}.link{font-size:11px;color:#334155;word-break:break-all}
  .qr{width:120px;text-align:center}.qr svg{width:120px;height:120px}.pago{color:#047857;font-weight:bold}
  @media print{body{padding:0}}
</style></head><body>${blocos}<script>window.onload=()=>setTimeout(()=>window.print(),300)</script></body></html>`);
	w.document.close();
}

function Carne({ grupoId, onFechar }: { grupoId: string; onFechar: () => void }) {
	const [d, setD] = useState<CarneResp | null>(null);
	const [erro, setErro] = useState("");
	const [msg, setMsg] = useState("");
	const [ocupado, setOcupado] = useState(false);
	const carregar = useCallback(() => api<CarneResp>(`/financeiro/grupos/${grupoId}`).then(setD).catch((e) => setErro((e as Error).message)), [grupoId]);
	useEffect(() => {
		carregar();
	}, [carregar]);
	async function emitir() {
		setOcupado(true);
		setErro("");
		setMsg("");
		try {
			const r = await api<{ emitidas: number; puladas: { parcela: number; motivo: string }[] }>(`/financeiro/grupos/${grupoId}/cobrancas`, { method: "POST" });
			setMsg(`${r.emitidas} boleto(s)/Pix emitido(s).${r.puladas.length ? `\nNão emitidas: ${r.puladas.map((p) => `parcela ${p.parcela} (${p.motivo})`).join("; ")}` : ""}`);
			await carregar();
		} catch (e) {
			setErro((e as Error).message);
		} finally {
			setOcupado(false);
		}
	}
	const faltam = d?.titulos.filter((t) => t.status === "ABERTO" && !t.cobranca).length ?? 0;
	return (
		<Janela titulo="Carnê" onFechar={onFechar}>
			{d && (
				<div className="space-y-3 text-sm">
					<p className="text-slate-600">{d.titulos[0]?.pessoa_nome} · {d.titulos.length} parcelas</p>
					<ul className="divide-y divide-slate-100 rounded-xl ring-1 ring-slate-200">
						{d.titulos.map((t) => (
							<li key={t.id} className="flex items-center justify-between gap-2 px-3 py-2">
								<span>{t.parcela}/{t.parcelas} · {dataBr(t.vencimento)}</span>
								<span className="text-xs text-slate-500">{t.status === "PAGO" ? "paga" : t.cobranca ? "boleto/Pix emitido" : "sem boleto"}</span>
								<b className="tabular-nums">{brl(t.valor_cent)}</b>
							</li>
						))}
					</ul>
					{msg && <p className="whitespace-pre-line rounded-lg bg-emerald-50 px-3 py-2 text-emerald-800">{msg}</p>}
					<Erro msg={erro} />
					<div className="flex flex-wrap gap-2">
						{faltam > 0 && <button disabled={ocupado} onClick={emitir} className={`${btn} bg-sky-600 text-white`}>{ocupado ? "Emitindo…" : `Emitir boleto/Pix de ${faltam} parcela(s)`}</button>}
						<button onClick={() => imprimirCarne(d)} className={`${btn} bg-slate-900 text-white`}>Imprimir carnê</button>
					</div>
					<p className="text-xs text-slate-500">Sem boleto emitido, o carnê sai só com os vencimentos e valores, para pagar na loja.</p>
				</div>
			)}
			{!d && <Erro msg={erro} />}
		</Janela>
	);
}

// ----- Resultado (DRE) ----------------------------------------------------------------------
interface DreResp {
	meses: string[];
	receitas: { nome: string; valores: Record<string, number>; total: number }[];
	despesas: { nome: string; valores: Record<string, number>; total: number }[];
	totalReceitas: Record<string, number>; totalDespesas: Record<string, number>; resultado: Record<string, number>;
	margem: Record<string, { vendidoCent: number; custoCent: number; semCustoCent: number }>;
}

const nomeMesCurto = (m: string) => new Date(`${m}-15T12:00:00Z`).toLocaleDateString("pt-BR", { month: "short", year: "2-digit", timeZone: "UTC" });

function Resultado() {
	const [meses, setMeses] = useState(6);
	const [r, setR] = useState<DreResp | null>(null);
	const [erro, setErro] = useState("");
	useEffect(() => {
		api<DreResp>(`/financeiro/dre?meses=${meses}`).then(setR).catch((e) => setErro((e as Error).message));
	}, [meses]);
	if (!r) return <Erro msg={erro} />;
	const soma = (v: Record<string, number>) => Object.values(v).reduce((a, b) => a + b, 0);
	const linha = (nome: string, valores: Record<string, number>, cls = "", sinal = "") => (
		<tr key={nome} className={cls}>
			<td className="sticky left-0 bg-inherit px-3 py-1.5 text-left">{nome}</td>
			{r.meses.map((m) => <td key={m} className={`px-3 py-1.5 text-right ${valores[m] < 0 ? "text-red-700" : ""}`}>{valores[m] ? `${sinal}${brl(valores[m])}` : "—"}</td>)}
			<td className={`px-3 py-1.5 text-right font-semibold ${soma(valores) < 0 ? "text-red-700" : ""}`}>{soma(valores) ? `${sinal}${brl(soma(valores))}` : "—"}</td>
		</tr>
	);
	const margemV = Object.fromEntries(r.meses.map((m) => [m, r.margem[m].vendidoCent - r.margem[m].custoCent - r.margem[m].semCustoCent]));
	const semCusto = r.meses.some((m) => r.margem[m].semCustoCent > 0);
	function exportar() {
		const L = (nome: string, v: Record<string, number>) => [nome, ...r!.meses.map((m) => reais(v[m])), reais(soma(v))];
		baixarCsv(`resultado-${r!.meses[0]}-a-${r!.meses[r!.meses.length - 1]}.csv`, [
			["", ...r!.meses, "Total"],
			["RECEITAS"], ...r!.receitas.map((x) => L(x.nome, x.valores)), L("Total de receitas", r!.totalReceitas),
			["DESPESAS"], ...r!.despesas.map((x) => L(x.nome, x.valores)), L("Total de despesas", r!.totalDespesas),
			L("RESULTADO", r!.resultado),
			[],
			["MARGEM DAS VENDAS (pelo custo cadastrado)"],
			L("Vendido", Object.fromEntries(r!.meses.map((m) => [m, r!.margem[m].vendidoCent]))),
			L("Custo das mercadorias", Object.fromEntries(r!.meses.map((m) => [m, r!.margem[m].custoCent]))),
			L("Vendido sem custo cadastrado", Object.fromEntries(r!.meses.map((m) => [m, r!.margem[m].semCustoCent]))),
		]);
	}
	return (
		<div className="space-y-3">
			<div className="flex flex-wrap items-center gap-2 text-sm">
				<select value={meses} onChange={(e) => setMeses(Number(e.target.value))} className="rounded-lg border border-slate-300 px-2 py-2">
					<option value={1}>Este mês</option>
					<option value={3}>Últimos 3 meses</option>
					<option value={6}>Últimos 6 meses</option>
					<option value={12}>Últimos 12 meses</option>
				</select>
				<button onClick={exportar} className="ml-auto text-sky-700 hover:underline">Exportar planilha</button>
			</div>
			<div className="overflow-x-auto rounded-xl bg-white shadow-sm ring-1 ring-slate-200">
				<table className="w-full text-sm tabular-nums">
					<thead className="bg-slate-50 text-xs text-slate-500">
						<tr><th className="sticky left-0 bg-slate-50 px-3 py-2 text-left"> </th>{r.meses.map((m) => <th key={m} className="px-3 py-2 text-right capitalize">{nomeMesCurto(m)}</th>)}<th className="px-3 py-2 text-right">Total</th></tr>
					</thead>
					<tbody className="divide-y divide-slate-100 bg-white">
						<tr className="bg-emerald-50/60 text-xs font-semibold uppercase text-emerald-800"><td className="sticky left-0 bg-inherit px-3 py-1.5" colSpan={r.meses.length + 2}>Receitas</td></tr>
						{r.receitas.map((x) => linha(x.nome, x.valores))}
						{linha("Total de receitas", r.totalReceitas, "bg-white font-semibold text-emerald-700")}
						<tr className="bg-red-50/60 text-xs font-semibold uppercase text-red-800"><td className="sticky left-0 bg-inherit px-3 py-1.5" colSpan={r.meses.length + 2}>Despesas</td></tr>
						{r.despesas.map((x) => linha(x.nome, x.valores))}
						{linha("Total de despesas", r.totalDespesas, "bg-white font-semibold text-red-700")}
						{linha("Resultado (lucro ou prejuízo)", r.resultado, "bg-slate-100 text-base font-bold")}
					</tbody>
				</table>
			</div>
			<p className="text-xs text-slate-500">Pelo caixa: o que efetivamente entrou e saiu em cada mês, por categoria (vendas do PDV, contas pagas e recebidas, lançamentos). Transferências entre contas não entram.</p>
			<section className="overflow-x-auto rounded-xl bg-white p-4 shadow-sm ring-1 ring-slate-200">
				<h3 className="font-semibold">Margem das vendas</h3>
				<p className="text-xs text-slate-500">Quanto sobra das vendas depois do custo das mercadorias, pelo custo cadastrado em cada produto (o da última NF-e de compra importada).</p>
				<table className="mt-2 w-full text-sm tabular-nums">
					<tbody className="divide-y divide-slate-100">
						{linha("Vendido", Object.fromEntries(r.meses.map((m) => [m, r.margem[m].vendidoCent])))}
						{linha("(−) Custo das mercadorias", Object.fromEntries(r.meses.map((m) => [m, r.margem[m].custoCent])))}
						{semCusto && linha("(−) Vendido sem custo cadastrado", Object.fromEntries(r.meses.map((m) => [m, r.margem[m].semCustoCent])), "text-amber-700")}
						{linha("Margem bruta", margemV, "font-semibold")}
					</tbody>
				</table>
				{semCusto && <p className="mt-2 text-xs text-amber-700">Há vendas de produtos sem custo cadastrado: elas foram descontadas inteiras, para não inflar a margem. Cadastre o custo em Produtos ou importe a NF-e de compra.</p>}
			</section>
		</div>
	);
}

// ----- Conciliação bancária ---------------------------------------------------------------
interface LinhaExt {
	id: string; data: string; valor_cent: number; descricao: string; status: "PENDENTE" | "CONCILIADO" | "IGNORADO"; criou_movimento: number;
	vinculo: { descricao: string; data: string; titulo_id: string | null } | null;
	sugestoes: {
		lancamentos: { id: string; data: string; descricao: string; valorCent: number }[];
		titulos: { id: string; descricao: string; pessoa_nome: string | null; vencimento: string; valor_cent: number }[];
	} | null;
}
interface ConcResp { conta: string; banco: { saldoCent: number; em: string; sistemaCent: number } | null; contagem: Record<string, number>; linhas: LinhaExt[] }

/** OFX vem em Windows-1252 (bancos brasileiros) ou UTF-8: decide pelo cabeçalho. */
async function lerArquivoOfx(f: File) {
	const buf = await f.arrayBuffer();
	const cab = new TextDecoder("ascii").decode(buf.slice(0, 400));
	const utf8 = /encoding\s*=\s*"?utf-?8|CHARSET:\s*UTF-?8/i.test(cab) && !/CHARSET:\s*1252/i.test(cab);
	return new TextDecoder(utf8 ? "utf-8" : "windows-1252").decode(buf);
}

function Conciliacao({ contas, categorias, recarregar }: { contas: Conta[]; categorias: Categoria[]; recarregar: () => Promise<void> }) {
	const bancos = contas.filter((c) => c.ativo && c.tipo !== "CAIXA");
	const [conta, setConta] = useState(() => bancos[0]?.id ?? contas[0]?.id ?? "");
	const [sit, setSit] = useState("pendentes");
	const [r, setR] = useState<ConcResp | null>(null);
	const [erro, setErro] = useState("");
	const [msg, setMsg] = useState("");
	const [ocupado, setOcupado] = useState(false);
	const [lancando, setLancando] = useState<LinhaExt | null>(null);
	const carregar = useCallback(() => {
		if (!conta) return Promise.resolve();
		return api<ConcResp>(`/financeiro/conciliacao?conta=${conta}&situacao=${sit}`).then(setR).catch((e) => setErro((e as Error).message));
	}, [conta, sit]);
	useEffect(() => {
		carregar();
	}, [carregar]);
	async function fazer(fn: () => Promise<unknown>, ok = "") {
		setOcupado(true);
		setErro("");
		setMsg(ok);
		try {
			await fn();
			await carregar();
			await recarregar();
		} catch (e) {
			setErro((e as Error).message);
			setMsg("");
		} finally {
			setOcupado(false);
		}
	}
	async function importar(f: File | undefined) {
		if (!f) return;
		await fazer(async () => {
			const texto = await lerArquivoOfx(f);
			const x = await api<{ lidas: number; novas: number; repetidas: number; conciliadas: number; inicio: string | null; fim: string | null }>("/financeiro/conciliacao/importar", { body: { contaId: conta, texto } });
			setMsg(`Extrato ${x.inicio ? `de ${dataBr(x.inicio)} a ${dataBr(x.fim)}` : ""}: ${x.novas} lançamento(s) novo(s)${x.repetidas ? `, ${x.repetidas} já importado(s) antes` : ""}. ${x.conciliadas} conciliado(s) automaticamente.`);
		});
	}
	if (!contas.length) return null;
	const acao = (id: string, caminho: string, body: unknown = {}) => fazer(() => api(`/financeiro/conciliacao/${id}/${caminho}`, { body }));
	const dif = r?.banco ? r.banco.saldoCent - r.banco.sistemaCent : 0;
	return (
		<div className="space-y-3">
			<div className="flex flex-wrap items-center gap-2 text-sm">
				<select value={conta} onChange={(e) => setConta(e.target.value)} className="rounded-lg border border-slate-300 px-2 py-2">
					{contas.filter((c) => c.ativo).map((c) => <option key={c.id} value={c.id}>{c.nome}</option>)}
				</select>
				<select value={sit} onChange={(e) => setSit(e.target.value)} className="rounded-lg border border-slate-300 px-2 py-2">
					<option value="pendentes">A conciliar{r?.contagem.PENDENTE ? ` (${r.contagem.PENDENTE})` : ""}</option>
					<option value="conciliados">Conciliados{r?.contagem.CONCILIADO ? ` (${r.contagem.CONCILIADO})` : ""}</option>
					<option value="ignorados">Ignorados{r?.contagem.IGNORADO ? ` (${r.contagem.IGNORADO})` : ""}</option>
					<option value="todas">Todos</option>
				</select>
				<div className="ml-auto flex gap-2">
					{!!r?.contagem.PENDENTE && <button disabled={ocupado} onClick={() => fazer(() => api("/financeiro/conciliacao/automatico", { body: { contaId: conta } }), "")} className={`${btn} bg-white ring-1 ring-slate-300`}>Conciliar automático</button>}
					<label className={`${btn} cursor-pointer bg-slate-900 text-white ${ocupado ? "opacity-50" : ""}`}>
						Importar extrato OFX
						<input type="file" accept=".ofx,.OFX,application/x-ofx" className="hidden" disabled={ocupado} onChange={(e) => { importar(e.target.files?.[0]); e.target.value = ""; }} />
					</label>
				</div>
			</div>
			{msg && <p className="rounded-lg bg-emerald-50 px-3 py-2 text-sm text-emerald-800">{msg}</p>}
			<Erro msg={erro} />
			{r?.banco && (
				<div className={`grid grid-cols-3 gap-2 rounded-xl p-3 text-sm ring-1 ${dif === 0 ? "bg-emerald-50 ring-emerald-200" : "bg-amber-50 ring-amber-200"}`}>
					<div><div className="text-xs text-slate-500">Saldo no banco em {dataBr(r.banco.em)}</div><b className="tabular-nums">{brl(r.banco.saldoCent)}</b></div>
					<div><div className="text-xs text-slate-500">Saldo no sistema</div><b className="tabular-nums">{brl(r.banco.sistemaCent)}</b></div>
					<div><div className="text-xs text-slate-500">Diferença</div><b className={`tabular-nums ${dif ? "text-amber-800" : "text-emerald-700"}`}>{dif ? brl(dif) : "bateu ✓"}</b></div>
				</div>
			)}
			{r && r.linhas.length === 0 && (
				<p className="rounded-xl bg-white p-6 text-center text-sm text-slate-500 shadow-sm ring-1 ring-slate-200">
					{sit === "pendentes" ? "Nada a conciliar nesta conta. No site ou app do banco, exporte o extrato em OFX (às vezes chamado de “Money”) e importe aqui." : "Nenhuma linha."}
				</p>
			)}
			<ul className="space-y-2">
				{r?.linhas.map((l) => (
					<li key={l.id} className="rounded-xl bg-white p-3 text-sm shadow-sm ring-1 ring-slate-200">
						<div className="flex items-start justify-between gap-2">
							<div className="min-w-0">
								<div className="truncate font-medium">{l.descricao}</div>
								<div className="text-xs text-slate-500">{dataBr(l.data)} · banco</div>
							</div>
							<b className={`shrink-0 tabular-nums ${l.valor_cent > 0 ? "text-emerald-700" : "text-red-700"}`}>{l.valor_cent > 0 ? "+" : "−"} {brl(Math.abs(l.valor_cent))}</b>
						</div>
						{l.status === "PENDENTE" && l.sugestoes ? (
							<div className="mt-2 space-y-1.5">
								{l.sugestoes.lancamentos.map((m) => (
									<button key={m.id} disabled={ocupado} onClick={() => acao(l.id, "vincular", { movimentoId: m.id })} className="flex w-full items-center justify-between gap-2 rounded-lg bg-sky-50 px-3 py-1.5 text-left text-xs hover:bg-sky-100">
										<span className="truncate">É este lançamento: <b>{m.descricao}</b> ({dataBr(m.data)})</span><span className="shrink-0 font-semibold text-sky-700">Conciliar</span>
									</button>
								))}
								{l.sugestoes.titulos.map((t) => (
									<button key={t.id} disabled={ocupado} onClick={() => acao(l.id, "baixar", { tituloId: t.id })} className="flex w-full items-center justify-between gap-2 rounded-lg bg-emerald-50 px-3 py-1.5 text-left text-xs hover:bg-emerald-100">
										<span className="truncate">{l.valor_cent > 0 ? "Recebimento de" : "Pagamento de"} <b>{t.descricao}</b>{t.pessoa_nome ? ` · ${t.pessoa_nome}` : ""} (venc. {dataBr(t.vencimento)})</span><span className="shrink-0 font-semibold text-emerald-700">Baixar</span>
									</button>
								))}
								<div className="flex flex-wrap gap-2 pt-1">
									<button disabled={ocupado} onClick={() => setLancando(l)} className="rounded-lg bg-white px-3 py-1 text-xs font-medium ring-1 ring-slate-300 hover:bg-slate-50">Lançar no sistema</button>
									<button disabled={ocupado} onClick={() => acao(l.id, "ignorar")} className="rounded-lg bg-white px-3 py-1 text-xs text-slate-500 ring-1 ring-slate-300 hover:bg-slate-50" title="Ex.: Pix de vendas, que já entram pelo caixa do PDV">Ignorar</button>
								</div>
							</div>
						) : (
							<div className="mt-1 flex items-center justify-between gap-2 text-xs">
								<span className={l.status === "CONCILIADO" ? "text-emerald-700" : "text-slate-500"}>
									{l.status === "CONCILIADO" ? `✓ ${l.vinculo ? `${l.criou_movimento ? "Lançado" : "Conciliado com"}: ${l.vinculo.descricao}` : "Conciliado"}` : "Ignorado"}
								</span>
								<button disabled={ocupado} onClick={() => acao(l.id, "desfazer")} className="text-slate-500 hover:underline">desfazer</button>
							</div>
						)}
					</li>
				))}
			</ul>
			<p className="text-xs text-slate-500">
				Dica: Pix e cartão das vendas do caixa já entram no Financeiro pelo PDV (somados por dia). No extrato eles aparecem um a um: use <b>Ignorar</b> neles. Tarifas, rendimentos e débitos automáticos: <b>Lançar no sistema</b> com a categoria certa.
			</p>
			{lancando && <LancarLinha l={lancando} categorias={categorias} onFechar={() => setLancando(null)} onFeito={(body) => { const id = lancando.id; setLancando(null); acao(id, "lancar", body); }} />}
		</div>
	);
}

function LancarLinha({ l, categorias, onFechar, onFeito }: { l: LinhaExt; categorias: Categoria[]; onFechar: () => void; onFeito: (b: { descricao: string; categoriaId: string | null }) => void }) {
	const [descricao, setDescricao] = useState(l.descricao.slice(0, 140));
	const [cat, setCat] = useState("");
	const tipo = l.valor_cent > 0 ? "RECEITA" : "DESPESA";
	return (
		<Janela titulo="Lançar no sistema" onFechar={onFechar}>
			<div className="space-y-3">
				<p className="text-sm text-slate-600">{dataBr(l.data)} · {l.valor_cent > 0 ? "entrada" : "saída"} de {brl(Math.abs(l.valor_cent))}</p>
				<Campo rotulo="Descrição"><input value={descricao} onChange={(e) => setDescricao(e.target.value)} className={inp} /></Campo>
				<Campo rotulo="Categoria">
					<select value={cat} onChange={(e) => setCat(e.target.value)} className={inp}>
						<option value="">—</option>
						{categorias.filter((c) => c.ativo && c.tipo === tipo).map((c) => <option key={c.id} value={c.id}>{c.nome}</option>)}
					</select>
				</Campo>
				<button onClick={() => onFeito({ descricao, categoriaId: cat || null })} className={`${btn} w-full bg-slate-900 py-3 text-white`}>Lançar e conciliar</button>
			</div>
		</Janela>
	);
}
