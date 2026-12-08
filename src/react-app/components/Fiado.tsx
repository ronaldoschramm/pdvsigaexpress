import { useMemo, useRef, useState } from "react";
import { api, brl, parseCent } from "../lib/api";
import { disponivel, docFmt, filtrarClientes, telFmt, type Cliente } from "../lib/clientes";

const campo = "w-full rounded-xl border-0 bg-slate-50 px-4 py-3 ring-1 ring-slate-200 focus:bg-white focus:outline-none focus:ring-2 focus:ring-emerald-500";

/** Lista com busca para escolher o cliente (fiado no caixa, receber pagamento). */
export function SeletorCliente({
	clientes, onEscolher, onNovo, autoFocus = true,
}: { clientes: Cliente[]; onEscolher: (c: Cliente) => void; onNovo?: (nomeDigitado: string) => void; autoFocus?: boolean }) {
	const [termo, setTermo] = useState("");
	const [sel, setSel] = useState(0);
	const lista = useMemo(() => filtrarClientes(clientes, termo).slice(0, 30), [clientes, termo]);
	return (
		<div className="space-y-2">
			<input
				autoFocus={autoFocus}
				value={termo}
				onChange={(e) => (setTermo(e.target.value), setSel(0))}
				onKeyDown={(e) => {
					if (e.key === "ArrowDown") {
						e.preventDefault();
						setSel((s) => Math.min(s + 1, lista.length - 1));
					}
					if (e.key === "ArrowUp") {
						e.preventDefault();
						setSel((s) => Math.max(s - 1, 0));
					}
					if (e.key === "Enter") {
						e.preventDefault();
						if (lista[sel]) onEscolher(lista[sel]);
						else if (onNovo && termo.trim()) onNovo(termo.trim());
					}
				}}
				placeholder="Nome, CPF ou telefone do cliente"
				className={campo}
			/>
			<ul className="max-h-60 divide-y divide-slate-100 overflow-auto rounded-xl ring-1 ring-slate-200">
				{lista.map((c, i) => {
					const disp = disponivel(c);
					return (
						<li key={c.id}>
							<button
								type="button"
								onClick={() => onEscolher(c)}
								className={`flex w-full items-center justify-between gap-2 px-4 py-2 text-left text-sm ${i === sel ? "bg-emerald-50" : "hover:bg-slate-50"}`}
							>
								<span className="min-w-0">
									<span className="block truncate font-medium">{c.nome}</span>
									<span className="block text-xs text-slate-500">
										{[c.documento && docFmt(c.documento), c.telefone && telFmt(c.telefone)].filter(Boolean).join(" · ") || "sem documento"}
									</span>
								</span>
								<span className="shrink-0 text-right text-xs">
									<span className={`block font-semibold tabular-nums ${c.saldo_cent > 0 ? "text-amber-700" : "text-slate-400"}`}>deve {brl(c.saldo_cent)}</span>
									{disp !== null && <span className="block text-slate-500">disponível {brl(disp)}</span>}
								</span>
							</button>
						</li>
					);
				})}
				{!lista.length && <li className="px-4 py-3 text-sm text-slate-500">Nenhum cliente encontrado.</li>}
			</ul>
			{onNovo && (
				<button type="button" onClick={() => onNovo(termo.trim())} className="w-full rounded-xl bg-slate-100 py-2 text-sm font-medium text-slate-700 hover:bg-slate-200">
					+ Cadastrar cliente{termo.trim() && !/^\d+$/.test(termo.trim()) ? ` “${termo.trim()}”` : ""}
				</button>
			)}
		</div>
	);
}

/** Cadastro rápido (nome e telefone/CPF). Precisa de internet. */
export function NovoClienteRapido({ nome: nomeInicial, onCriado, onVoltar }: { nome?: string; onCriado: (c: Cliente) => void; onVoltar: () => void }) {
	const [nome, setNome] = useState(/^\d+$/.test(nomeInicial ?? "") ? "" : (nomeInicial ?? ""));
	const [telefone, setTelefone] = useState("");
	const [documento, setDocumento] = useState(/^\d+$/.test(nomeInicial ?? "") ? (nomeInicial ?? "") : "");
	const [erro, setErro] = useState("");
	const [ocupado, setOcupado] = useState(false);
	async function salvar() {
		setErro("");
		setOcupado(true);
		try {
			const r = await api<{ cliente: Cliente }>("/clientes", { body: { nome, telefone: telefone || null, documento: documento || null } });
			onCriado(r.cliente);
		} catch (e) {
			setErro((e as Error).message);
		} finally {
			setOcupado(false);
		}
	}
	return (
		<div className="space-y-2">
			<input autoFocus value={nome} onChange={(e) => setNome(e.target.value)} placeholder="Nome do cliente" className={campo} />
			<div className="grid grid-cols-2 gap-2">
				<input value={telefone} onChange={(e) => setTelefone(e.target.value)} inputMode="tel" placeholder="Telefone/WhatsApp" className={campo} />
				<input value={documento} onChange={(e) => setDocumento(e.target.value)} inputMode="numeric" placeholder="CPF (opcional)" className={campo} />
			</div>
			{erro && <p className="rounded-xl bg-red-50 px-3 py-2 text-sm text-red-700">{erro}</p>}
			<div className="flex gap-2">
				<button type="button" disabled={ocupado || nome.trim().length < 2} onClick={salvar} className="flex-1 rounded-xl bg-emerald-600 py-3 font-semibold text-white disabled:opacity-40">
					{ocupado ? "Salvando…" : "Cadastrar"}
				</button>
				<button type="button" onClick={onVoltar} className="rounded-xl bg-slate-100 px-4">
					Voltar
				</button>
			</div>
		</div>
	);
}

export interface Recibo {
	loja: string; cliente: string; documento: string | null; valorCent: number; forma: string; saldoCent: number; data: string; operador: string;
	/** LANCAMENTO: dívida lançada sem produto (comprovante com assinatura do cliente). Padrão: pagamento recebido. */
	tipo?: "PAGAMENTO" | "LANCAMENTO"; descricao?: string;
}

const FORMA_ROTULO: Record<string, string> = { DINHEIRO: "Dinheiro", PIX: "Pix", DEBITO: "Débito", CREDITO: "Crédito" };

/** Recibo de pagamento do fiado (área #cupom, impressa na térmica). */
export function ReciboFiado({ r }: { r: Recibo }) {
	const linha = <div style={{ borderTop: "1px dashed #000", margin: "1.5mm 0" }} />;
	const l = (a: string, b: string) => (
		<div style={{ display: "flex", justifyContent: "space-between", gap: "2mm" }}>
			<span>{a}</span>
			<span>{b}</span>
		</div>
	);
	if (r.tipo === "LANCAMENTO")
		return (
			<div id="cupom">
				<div style={{ textAlign: "center", fontWeight: "bold" }}>{r.loja}</div>
				<div style={{ textAlign: "center", fontWeight: "bold" }}>COMPROVANTE DE COMPRA · FIADO</div>
				<div style={{ textAlign: "center" }}>Não é documento fiscal</div>
				{linha}
				<div>CLIENTE: {r.cliente}</div>
				{r.documento && <div>CPF/CNPJ: {docFmt(r.documento)}</div>}
				{linha}
				{r.descricao && <div>{r.descricao}</div>}
				<div style={{ fontWeight: "bold" }}>{l("VALOR NO FIADO", brl(r.valorCent))}</div>
				{l("Total devido", brl(r.saldoCent))}
				{linha}
				{l("Data", new Date(r.data).toLocaleString("pt-BR", { timeZone: "America/Sao_Paulo" }))}
				{l("Lançado por", r.operador)}
				<div style={{ marginTop: "10mm", borderTop: "1px solid #000", textAlign: "center", paddingTop: "1mm" }}>Assinatura do cliente</div>
			</div>
		);
	return (
		<div id="cupom">
			<div style={{ textAlign: "center", fontWeight: "bold" }}>{r.loja}</div>
			<div style={{ textAlign: "center", fontWeight: "bold" }}>RECIBO DE PAGAMENTO · FIADO</div>
			<div style={{ textAlign: "center" }}>Não é documento fiscal</div>
			{linha}
			<div>CLIENTE: {r.cliente}</div>
			{r.documento && <div>CPF/CNPJ: {docFmt(r.documento)}</div>}
			{linha}
			<div style={{ fontWeight: "bold" }}>{l("VALOR PAGO", brl(r.valorCent))}</div>
			{l("Forma", FORMA_ROTULO[r.forma] ?? r.forma)}
			{l("Saldo restante", brl(r.saldoCent))}
			{linha}
			{l("Data", new Date(r.data).toLocaleString("pt-BR", { timeZone: "America/Sao_Paulo" }))}
			{l("Recebido por", r.operador)}
		</div>
	);
}

/**
 * Lançar no fiado sem produto: escolhe o cliente, valor e o que foi levado; a dívida aumenta e sai
 * um comprovante para o cliente assinar. Respeita o limite (o gerente pode passar). Precisa de internet.
 */
export function LancarFiado({
	clientes, loja, operador, gerente, onLancado, onNovoCliente,
}: {
	clientes: Cliente[]; loja: string; operador: string; gerente: boolean;
	onLancado: (c: Cliente, recibo: Recibo) => void; onNovoCliente?: (c: Cliente) => void;
}) {
	const [cliente, setCliente] = useState<Cliente | null>(null);
	const [novo, setNovo] = useState<string | null>(null);
	const [valor, setValor] = useState("");
	const [descricao, setDescricao] = useState("");
	const [erro, setErro] = useState("");
	const [ocupado, setOcupado] = useState(false);

	if (novo !== null)
		return (
			<NovoClienteRapido
				nome={novo}
				onVoltar={() => setNovo(null)}
				onCriado={(c) => {
					onNovoCliente?.(c);
					setCliente(c);
					setNovo(null);
				}}
			/>
		);
	if (!cliente) return <SeletorCliente clientes={clientes} onEscolher={setCliente} onNovo={setNovo} />;

	const v = parseCent(valor);
	const disp = disponivel(cliente);
	const passaLimite = Number.isFinite(v) && disp !== null && v > disp;
	const valido = Number.isFinite(v) && v > 0 && descricao.trim().length >= 3 && (!passaLimite || gerente);

	async function lancar() {
		if (!valido || !cliente || ocupado) return;
		setOcupado(true);
		setErro("");
		try {
			const r = await api<{ cliente: Cliente }>(`/clientes/${cliente.id}/lancamento`, { body: { valorCent: v, descricao: descricao.trim() } });
			onLancado(r.cliente, {
				tipo: "LANCAMENTO", loja, operador, cliente: cliente.nome, documento: cliente.documento, valorCent: v, forma: "FIADO",
				descricao: descricao.trim(), saldoCent: r.cliente.saldo_cent, data: new Date().toISOString(),
			});
		} catch (e) {
			const m = (e as Error).message;
			setErro(/fetch|network|Failed/i.test(m) ? "Sem conexão: lançar no fiado precisa de internet. Tente de novo quando voltar." : m);
		} finally {
			setOcupado(false);
		}
	}

	return (
		<div className="space-y-3">
			<div className="flex items-center justify-between rounded-2xl bg-slate-900 px-5 py-4 text-white">
				<div className="min-w-0">
					<div className="truncate font-semibold">{cliente.nome}</div>
					<div className="text-xs text-slate-400">
						deve {brl(cliente.saldo_cent)}
						{disp !== null && ` · disponível ${brl(disp)}`}
					</div>
				</div>
				<button type="button" onClick={() => setCliente(null)} className="rounded-lg px-2 py-1 text-xs text-slate-300 ring-1 ring-white/20">
					Trocar
				</button>
			</div>
			<label className="block text-sm font-medium text-slate-600">
				Valor a lançar no fiado
				<input
					autoFocus
					inputMode="decimal"
					value={valor}
					onChange={(e) => setValor(e.target.value)}
					placeholder="0,00"
					className={`${campo} mt-1 text-right text-3xl font-semibold tabular-nums`}
				/>
			</label>
			<label className="block text-sm font-medium text-slate-600">
				O que foi levado
				<input
					value={descricao}
					maxLength={120}
					onChange={(e) => setDescricao(e.target.value)}
					onKeyDown={(e) => e.key === "Enter" && (e.preventDefault(), lancar())}
					placeholder="Ex.: compras do dia, gás, conta da semana"
					className={`${campo} mt-1`}
				/>
			</label>
			{passaLimite && (
				<p className={`rounded-xl px-3 py-2 text-sm ${gerente ? "bg-amber-50 text-amber-900" : "bg-red-50 text-red-700"}`}>
					Passa do limite de fiado: disponível {brl(disp ?? 0)}.{gerente ? " Como gerente, você pode lançar mesmo assim." : " Só o gerente pode passar do limite."}
				</p>
			)}
			{erro && <p className="rounded-xl bg-red-50 px-3 py-2 text-sm text-red-700">{erro}</p>}
			<button type="button" disabled={!valido || ocupado} onClick={lancar} className="w-full rounded-2xl bg-amber-500 py-4 text-lg font-bold text-amber-950 disabled:opacity-40">
				{ocupado ? "Lançando…" : `Lançar ${Number.isFinite(v) && v > 0 ? brl(v) : ""} no fiado e imprimir`}
			</button>
			<p className="text-xs text-slate-500">Não entra no caixa nem baixa estoque: só aumenta o que o cliente deve. Sai um comprovante para ele assinar.</p>
		</div>
	);
}

/** Receber pagamento do fiado: escolhe o cliente, valor e forma; o valor entra no caixa aberto. */
export function ReceberFiado({
	clientes, inicial, loja, operador, onRecebido,
}: {
	clientes: Cliente[]; inicial?: Cliente | null; loja: string; operador: string;
	onRecebido: (c: Cliente, recibo: Recibo) => void;
}) {
	const [cliente, setCliente] = useState<Cliente | null>(inicial ?? null);
	const [valor, setValor] = useState(inicial ? (inicial.saldo_cent / 100).toFixed(2).replace(".", ",") : "");
	const [forma, setForma] = useState<"DINHEIRO" | "PIX" | "DEBITO" | "CREDITO">("DINHEIRO");
	const [erro, setErro] = useState("");
	const [ocupado, setOcupado] = useState(false);
	const ref = useRef<HTMLInputElement>(null);
	const devedores = useMemo(() => clientes.filter((c) => c.saldo_cent > 0), [clientes]);

	if (!cliente)
		return (
			<div className="space-y-2">
				<p className="text-sm text-slate-500">{devedores.length} cliente(s) com saldo em aberto.</p>
				<SeletorCliente
					clientes={devedores.length ? devedores : clientes}
					onEscolher={(c) => {
						setCliente(c);
						setValor((c.saldo_cent / 100).toFixed(2).replace(".", ","));
						setTimeout(() => ref.current?.select(), 0);
					}}
				/>
			</div>
		);

	const v = parseCent(valor);
	const valido = Number.isFinite(v) && v > 0 && v <= cliente.saldo_cent;

	async function receber() {
		if (!valido || !cliente) return;
		setOcupado(true);
		setErro("");
		try {
			const r = await api<{ cliente: Cliente }>(`/clientes/${cliente.id}/pagamento`, { body: { valorCent: v, forma } });
			onRecebido(r.cliente, {
				loja, operador, cliente: cliente.nome, documento: cliente.documento, valorCent: v, forma, saldoCent: r.cliente.saldo_cent, data: new Date().toISOString(),
			});
		} catch (e) {
			setErro((e as Error).message);
		} finally {
			setOcupado(false);
		}
	}

	return (
		<div className="space-y-3">
			<div className="flex items-center justify-between rounded-2xl bg-slate-900 px-5 py-4 text-white">
				<div className="min-w-0">
					<div className="truncate font-semibold">{cliente.nome}</div>
					<div className="text-xs text-slate-400">deve {brl(cliente.saldo_cent)}</div>
				</div>
				{!inicial && (
					<button type="button" onClick={() => setCliente(null)} className="rounded-lg px-2 py-1 text-xs text-slate-300 ring-1 ring-white/20">
						Trocar
					</button>
				)}
			</div>
			{cliente.saldo_cent <= 0 ? (
				<p className="rounded-xl bg-emerald-50 px-3 py-2 text-sm text-emerald-800">Este cliente não deve nada.</p>
			) : (
				<>
					<div className="grid grid-cols-4 gap-2">
						{(["DINHEIRO", "PIX", "DEBITO", "CREDITO"] as const).map((f) => (
							<button
								key={f}
								type="button"
								onClick={() => setForma(f)}
								className={`rounded-xl py-2 text-sm font-medium ring-1 ${forma === f ? "bg-emerald-600 text-white ring-emerald-600" : "bg-white text-slate-700 ring-slate-200"}`}
							>
								{FORMA_ROTULO[f]}
							</button>
						))}
					</div>
					<label className="block text-sm font-medium text-slate-600">
						Valor recebido
						<input
							ref={ref}
							autoFocus
							inputMode="decimal"
							value={valor}
							onFocus={(e) => e.target.select()}
							onChange={(e) => setValor(e.target.value)}
							onKeyDown={(e) => e.key === "Enter" && (e.preventDefault(), receber())}
							className={`${campo} mt-1 text-right text-3xl font-semibold tabular-nums`}
						/>
					</label>
					{Number.isFinite(v) && v > cliente.saldo_cent && <p className="text-sm text-red-700">Maior que a dívida ({brl(cliente.saldo_cent)}).</p>}
					{erro && <p className="rounded-xl bg-red-50 px-3 py-2 text-sm text-red-700">{erro}</p>}
					<button type="button" disabled={!valido || ocupado} onClick={receber} className="w-full rounded-2xl bg-emerald-600 py-4 text-lg font-bold text-white disabled:opacity-40">
						{ocupado ? "Registrando…" : `Receber ${valido ? brl(v) : ""} e imprimir recibo`}
					</button>
				</>
			)}
		</div>
	);
}
