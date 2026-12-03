import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { api, brl, parseCent, type Me, type Product } from "../lib/api";
import { enfileirar, lerFila, sincronizar, type VendaLocal } from "../lib/fila";
import Cupom, { type CupomDados } from "../components/Cupom";

interface ItemCarrinho {
	product: Product;
	qtdMilesimos: number;
	precoCent: number;
}

type Forma = VendaLocal["pagamentos"][number]["forma"];
const FORMAS: { forma: Forma; rotulo: string; tecla: string }[] = [
	{ forma: "DINHEIRO", rotulo: "Dinheiro", tecla: "D" },
	{ forma: "PIX", rotulo: "Pix", tecla: "P" },
	{ forma: "DEBITO", rotulo: "Débito", tecla: "B" },
	{ forma: "CREDITO", rotulo: "Crédito", tecla: "C" },
];

const subtotalItem = (i: ItemCarrinho) => Math.round((i.precoCent * i.qtdMilesimos) / 1000);
const fmtQtd = (m: number, un: string) => (un === "UN" || un === "CX" || un === "PC" ? String(m / 1000) : (m / 1000).toFixed(3).replace(".", ","));

/** Catálogo em cache local + sync incremental (?since=). */
function useCatalogo(tenantId: string) {
	const key = `pdv:catalogo:${tenantId}`;
	const [produtos, setProdutos] = useState<Product[]>(() => JSON.parse(localStorage.getItem(key) ?? '{"p":[]}').p);
	const atualizar = useCallback(async () => {
		const cache = JSON.parse(localStorage.getItem(key) ?? '{"p":[],"since":""}') as { p: Product[]; since: string };
		try {
			const r = await api<{ products: Product[]; now: string }>(`/products?since=${encodeURIComponent(cache.since)}`);
			const mapa = new Map(cache.p.map((p) => [p.id, p]));
			r.products.forEach((p) => mapa.set(p.id, p));
			const lista = [...mapa.values()].filter((p) => p.ativo);
			localStorage.setItem(key, JSON.stringify({ p: lista, since: r.now }));
			setProdutos(lista);
		} catch {
			/* offline: segue com o cache */
		}
	}, [key]);
	useEffect(() => {
		atualizar();
	}, [atualizar]);
	return { produtos, atualizar };
}

export default function Pdv({ me }: { me: Me }) {
	const tenantId = me.tenant.id;
	const { produtos } = useCatalogo(tenantId);
	const [busca, setBusca] = useState("");
	const [carrinho, setCarrinho] = useState<ItemCarrinho[]>([]);
	const [sel, setSel] = useState(-1);
	const [cpf, setCpf] = useState("");
	const [descontoCent, setDescontoCent] = useState(0);
	const [modal, setModal] = useState<null | "cpf" | "desconto" | "qtd" | { pagar: "GERENCIAL" | "FISCAL" }>(null);
	const [aviso, setAviso] = useState<{ tipo: "ok" | "erro" | "info"; texto: string } | null>(null);
	const [pendentes, setPendentes] = useState(() => lerFila(tenantId).length);
	const [cupom, setCupom] = useState<CupomDados | null>(null);
	const buscaRef = useRef<HTMLInputElement>(null);

	const total = useMemo(() => carrinho.reduce((a, i) => a + subtotalItem(i), 0) - descontoCent, [carrinho, descontoCent]);
	const favoritos = useMemo(() => produtos.filter((p) => p.favorito).slice(0, 24), [produtos]);
	const sugestoes = useMemo(() => {
		const t = busca.replace(/^\d+(?:[.,]\d+)?\*/, "").trim().toLowerCase();
		if (t.length < 2 || /^\d+$/.test(t)) return [];
		return produtos.filter((p) => p.descricao.toLowerCase().includes(t)).slice(0, 8);
	}, [busca, produtos]);

	const focar = () => setTimeout(() => buscaRef.current?.focus(), 0);

	const adicionar = useCallback((product: Product, qtdMilesimos = 1000, precoCent = product.preco_cent) => {
		setCarrinho((c) => [...c, { product, qtdMilesimos, precoCent }]);
		setSel(-1);
		setBusca("");
		setAviso(null);
	}, []);

	/** Interpreta o que foi digitado/bipado: "3*789...", código, EAN, etiqueta de balança. */
	function lancar() {
		const m = /^(\d+(?:[.,]\d+)?)\*(.*)$/.exec(busca.trim());
		const qtd = m ? Math.round(Number(m[1].replace(",", ".")) * 1000) : 1000;
		const termo = (m ? m[2] : busca).trim();
		if (!termo) return;

		// Etiqueta de balança: 2 CCCCC PPPPP D (código do produto + preço total)
		if (/^2\d{12}$/.test(termo)) {
			const cod = String(Number(termo.slice(1, 6)));
			const p = produtos.find((x) => x.codigo === cod || x.codigo === termo.slice(1, 6));
			if (p) {
				const totalCent = Number(termo.slice(6, 11));
				return adicionar(p, Math.max(1, Math.round((totalCent * 1000) / p.preco_cent)), p.preco_cent);
			}
		}
		const exato = produtos.find((p) => p.ean === termo || p.codigo === termo);
		if (exato) return adicionar(exato, qtd);
		if (sugestoes.length === 1) return adicionar(sugestoes[0], qtd);
		setAviso({ tipo: "erro", texto: `Produto "${termo}" não encontrado` });
	}

	function limpar() {
		setCarrinho([]);
		setCpf("");
		setDescontoCent(0);
		setSel(-1);
		setBusca("");
	}

	async function finalizar(tipo: "GERENCIAL" | "FISCAL", pagamentos: VendaLocal["pagamentos"]) {
		const venda: VendaLocal = {
			id: crypto.randomUUID(),
			tipo,
			criadoEm: new Date().toISOString(),
			customerDoc: cpf || null,
			descontoCent,
			pediuNota: false,
			itens: carrinho.map((i) => ({ productId: i.product.id, qtdMilesimos: i.qtdMilesimos, precoCent: i.precoCent, descontoCent: 0 })),
			pagamentos,
		};
		enfileirar(tenantId, venda); // 1º grava no aparelho
		const dadosCupom: CupomDados = {
			loja: me.tenant.nome_fantasia || me.tenant.razao_social,
			cnpj: me.tenant.cnpj,
			itens: carrinho.map((i) => ({ descricao: i.product.descricao, qtd: fmtQtd(i.qtdMilesimos, i.product.unidade), un: i.product.unidade, unit: i.precoCent, total: subtotalItem(i) })),
			descontoCent,
			totalCent: total,
			pagamentos,
			cpf: cpf || null,
			fiscal: null,
			data: venda.criadoEm,
		};
		limpar();
		setModal(null);

		const s = await sincronizar(tenantId);
		setPendentes(s.pendentes);
		if (s.erros.length) setAviso({ tipo: "erro", texto: s.erros.join("\n") });

		if (tipo === "FISCAL") {
			if (s.pendentes) {
				setAviso({ tipo: "info", texto: "Sem conexão: venda guardada. A NFC-e será emitida quando a internet voltar." });
			} else {
				setAviso({ tipo: "info", texto: "Emitindo NFC-e…" });
				try {
					const r = await api<{ ok: boolean; status: string; mensagem?: string; doc?: { chave: string; numero: number; serie: number; qrcode_url: string } }>(
						`/sales/${venda.id}/nfce`,
						{ method: "POST" },
					);
					if (r.ok && r.doc) {
						dadosCupom.fiscal = r.doc;
						setAviso({ tipo: "ok", texto: `NFC-e ${r.doc.numero} autorizada` });
					} else setAviso({ tipo: r.status === "REJEITADA" ? "erro" : "info", texto: r.mensagem ?? r.status });
				} catch (e) {
					setAviso({ tipo: "erro", texto: (e as Error).message });
				}
			}
		} else {
			setAviso({ tipo: "ok", texto: `Venda gerencial registrada · ${brl(dadosCupom.totalCent)}` });
		}
		setCupom(dadosCupom);
		setTimeout(() => window.print(), 50);
		focar();
	}

	// Reenvia a fila periodicamente (internet voltou)
	useEffect(() => {
		const t = setInterval(async () => setPendentes((await sincronizar(tenantId)).pendentes), 30_000);
		return () => clearInterval(t);
	}, [tenantId]);

	// Atalhos de teclado
	useEffect(() => {
		function onKey(e: KeyboardEvent) {
			if (modal) {
				if (e.key === "Escape") {
					setModal(null);
					focar();
				}
				return;
			}
			const vazio = carrinho.length === 0;
			const acoes: Record<string, () => void> = {
				F2: () => buscaRef.current?.focus(),
				F3: () => setModal("cpf"),
				F4: () => !vazio && setModal("desconto"),
				F6: () => !vazio && setModal("qtd"),
				F8: () => !vazio && setModal({ pagar: "GERENCIAL" }),
				F9: () => !vazio && setModal({ pagar: "FISCAL" }),
				Delete: () => {
					if (vazio) return;
					const idx = sel >= 0 ? sel : carrinho.length - 1;
					setCarrinho((c) => c.filter((_, i) => i !== idx));
					setSel(-1);
				},
				ArrowUp: () => !vazio && setSel((s) => (s <= 0 ? carrinho.length - 1 : s - 1)),
				ArrowDown: () => !vazio && setSel((s) => (s >= carrinho.length - 1 ? 0 : s + 1)),
				Escape: () => {
					if (busca) return setBusca("");
					if (!vazio && confirm("Cancelar a venda atual?")) limpar();
				},
			};
			const fn = acoes[e.key];
			if (fn) {
				e.preventDefault();
				fn();
			}
		}
		window.addEventListener("keydown", onKey);
		return () => window.removeEventListener("keydown", onKey);
	}, [modal, carrinho, sel, busca]);

	return (
		<div className="grid h-full grid-cols-[1fr_380px] gap-3 p-3">
			{/* Esquerda: busca + itens */}
			<section className="flex min-h-0 flex-col rounded-xl bg-white shadow">
				<div className="relative border-b p-3">
					<input
						ref={buscaRef}
						autoFocus
						value={busca}
						onChange={(e) => setBusca(e.target.value)}
						onKeyDown={(e) => e.key === "Enter" && lancar()}
						placeholder="Bipe o código, digite o nome ou 3*código  (F2)"
						className="w-full rounded-lg border-2 border-slate-300 px-4 py-3 text-xl focus:border-slate-900 focus:outline-none"
					/>
					{sugestoes.length > 0 && (
						<ul className="absolute inset-x-3 top-full z-10 mt-1 rounded-lg border bg-white shadow-lg">
							{sugestoes.map((p) => (
								<li key={p.id}>
									<button className="flex w-full justify-between px-4 py-2 text-left hover:bg-slate-100" onClick={() => { adicionar(p); focar(); }}>
										<span>{p.descricao}</span>
										<span className="font-mono">{brl(p.preco_cent)}</span>
									</button>
								</li>
							))}
						</ul>
					)}
				</div>

				<div className="min-h-0 flex-1 overflow-auto">
					<table className="w-full text-sm">
						<thead className="sticky top-0 bg-slate-50 text-left text-slate-500">
							<tr>
								<th className="px-3 py-2">#</th>
								<th>Produto</th>
								<th className="text-right">Qtd</th>
								<th className="text-right">Unit.</th>
								<th className="px-3 text-right">Total</th>
							</tr>
						</thead>
						<tbody>
							{carrinho.map((i, n) => (
								<tr key={n} onClick={() => setSel(n)} className={`border-t ${n === sel ? "bg-amber-100" : ""}`}>
									<td className="px-3 py-2 text-slate-400">{n + 1}</td>
									<td>{i.product.descricao}</td>
									<td className="text-right font-mono">{fmtQtd(i.qtdMilesimos, i.product.unidade)} {i.product.unidade}</td>
									<td className="text-right font-mono">{brl(i.precoCent)}</td>
									<td className="px-3 text-right font-mono font-semibold">{brl(subtotalItem(i))}</td>
								</tr>
							))}
						</tbody>
					</table>
					{carrinho.length === 0 && <p className="p-10 text-center text-slate-400">Caixa livre</p>}
				</div>

				{favoritos.length > 0 && (
					<div className="grid grid-cols-6 gap-2 border-t p-3">
						{favoritos.map((p) => (
							<button key={p.id} onClick={() => { adicionar(p); focar(); }} className="rounded-lg bg-slate-100 px-2 py-3 text-sm hover:bg-slate-200">
								{p.descricao}
							</button>
						))}
					</div>
				)}
			</section>

			{/* Direita: total + atalhos */}
			<aside className="flex flex-col gap-3">
				<div className="rounded-xl bg-slate-900 p-5 text-white shadow">
					<div className="text-sm text-slate-400">TOTAL</div>
					<div className="font-mono text-5xl font-bold">{brl(Math.max(total, 0))}</div>
					<div className="mt-2 space-y-0.5 text-sm text-slate-300">
						<div>{carrinho.length} itens</div>
						{descontoCent > 0 && <div>Desconto: −{brl(descontoCent)}</div>}
						{cpf && <div>CPF/CNPJ na nota: {cpf}</div>}
					</div>
				</div>

				{aviso && (
					<div className={`whitespace-pre-line rounded-xl p-3 text-sm ${aviso.tipo === "ok" ? "bg-emerald-100 text-emerald-900" : aviso.tipo === "erro" ? "bg-red-100 text-red-900" : "bg-sky-100 text-sky-900"}`}>
						{aviso.texto}
					</div>
				)}

				<div className="grid grid-cols-2 gap-2 text-sm">
					{[
						["F2", "Buscar"], ["F3", "CPF/CNPJ"], ["F4", "Desconto"], ["F6", "Quantidade"],
						["Del", "Remover item"], ["Esc", "Cancelar"],
					].map(([k, t]) => (
						<div key={k} className="rounded-lg bg-white px-3 py-2 shadow-sm">
							<kbd className="mr-2 rounded bg-slate-200 px-1.5 font-mono text-xs">{k}</kbd>
							{t}
						</div>
					))}
				</div>
				<button disabled={!carrinho.length} onClick={() => setModal({ pagar: "GERENCIAL" })} className="rounded-xl bg-slate-200 py-4 text-lg font-semibold hover:bg-slate-300 disabled:opacity-40">
					<kbd className="mr-2 font-mono">F8</kbd> Venda gerencial
				</button>
				<button disabled={!carrinho.length} onClick={() => setModal({ pagar: "FISCAL" })} className="rounded-xl bg-emerald-600 py-4 text-lg font-semibold text-white hover:bg-emerald-700 disabled:opacity-40">
					<kbd className="mr-2 font-mono">F9</kbd> Emitir NFC-e
				</button>
				<div className="mt-auto text-xs text-slate-500">
					{pendentes > 0 ? `⚠ ${pendentes} venda(s) aguardando envio` : "Tudo sincronizado"} · {navigator.onLine ? "online" : "offline"}
				</div>
			</aside>

			{modal === "cpf" && (
				<Prompt titulo="CPF/CNPJ do consumidor (F3)" inicial={cpf} onOk={(v) => { setCpf(v.replace(/\D/g, "")); setModal(null); focar(); }} />
			)}
			{modal === "desconto" && (
				<Prompt
					titulo="Desconto no total (R$ ou %)"
					inicial=""
					onOk={(v) => {
						const subtotal = total + descontoCent;
						const d = v.trim().endsWith("%") ? Math.round((subtotal * Number(v.replace("%", "").replace(",", "."))) / 100) : parseCent(v);
						if (Number.isFinite(d) && d >= 0 && d < subtotal) setDescontoCent(d);
						setModal(null);
						focar();
					}}
				/>
			)}
			{modal === "qtd" && (
				<Prompt
					titulo="Nova quantidade do item"
					inicial=""
					onOk={(v) => {
						const q = Math.round(Number(v.replace(",", ".")) * 1000);
						const idx = sel >= 0 ? sel : carrinho.length - 1;
						if (q > 0) setCarrinho((c) => c.map((i, n) => (n === idx ? { ...i, qtdMilesimos: q } : i)));
						setModal(null);
						focar();
					}}
				/>
			)}
			{modal && typeof modal === "object" && <Pagamento tipo={modal.pagar} total={total} onConfirmar={(p) => finalizar(modal.pagar, p)} />}

			{cupom && <Cupom dados={cupom} />}
		</div>
	);
}

function Prompt({ titulo, inicial, onOk }: { titulo: string; inicial: string; onOk: (v: string) => void }) {
	const [v, setV] = useState(inicial);
	return (
		<Modal>
			<h2 className="mb-3 text-lg font-semibold">{titulo}</h2>
			<input autoFocus value={v} onChange={(e) => setV(e.target.value)} onKeyDown={(e) => e.key === "Enter" && onOk(v)} className="w-full rounded border-2 px-3 py-2 text-xl" />
			<p className="mt-2 text-xs text-slate-500">Enter confirma · Esc cancela</p>
		</Modal>
	);
}

function Pagamento({ tipo, total, onConfirmar }: { tipo: "GERENCIAL" | "FISCAL"; total: number; onConfirmar: (p: VendaLocal["pagamentos"]) => void }) {
	const [pags, setPags] = useState<{ forma: Forma; valorCent: number }[]>([]);
	const [forma, setForma] = useState<Forma>("DINHEIRO");
	const pago = pags.reduce((a, p) => a + p.valorCent, 0);
	const falta = Math.max(total - pago, 0);
	const [valor, setValor] = useState((total / 100).toFixed(2).replace(".", ","));
	const ref = useRef<HTMLInputElement>(null);

	function adicionar() {
		const v = parseCent(valor);
		if (!Number.isFinite(v) || v <= 0) return;
		if (forma !== "DINHEIRO" && v > falta) return; // troco só em dinheiro
		const novos = [...pags, { forma, valorCent: v }];
		const novoPago = pago + v;
		if (novoPago >= total) {
			// troco sai do último pagamento em dinheiro
			let troco = novoPago - total;
			const final = novos.map((p) => ({ ...p, trocoCent: 0 }));
			for (let i = final.length - 1; i >= 0 && troco > 0; i--) {
				if (final[i].forma === "DINHEIRO") {
					final[i].trocoCent = troco;
					troco = 0;
				}
			}
			onConfirmar(final);
		} else {
			setPags(novos);
			setValor(((total - novoPago) / 100).toFixed(2).replace(".", ","));
			ref.current?.select();
		}
	}

	const trocoPrevisto = forma === "DINHEIRO" ? Math.max(parseCent(valor) - falta, 0) : 0;

	return (
		<Modal>
			<h2 className="text-lg font-semibold">{tipo === "FISCAL" ? "Pagamento · NFC-e (F9)" : "Pagamento · Venda gerencial (F8)"}</h2>
			<div className="my-3 flex justify-between font-mono text-2xl">
				<span>Falta</span>
				<span className="font-bold">{brl(falta)}</span>
			</div>
			<div className="grid grid-cols-4 gap-2">
				{FORMAS.map((f) => (
					<button key={f.forma} onClick={() => { setForma(f.forma); ref.current?.focus(); }} className={`rounded-lg border-2 py-2 text-sm ${forma === f.forma ? "border-slate-900 bg-slate-900 text-white" : "border-slate-200"}`}>
						<kbd className="mr-1 font-mono">{f.tecla}</kbd>
						{f.rotulo}
					</button>
				))}
			</div>
			<input
				ref={ref}
				autoFocus
				onFocus={(e) => e.target.select()}
				value={valor}
				onChange={(e) => setValor(e.target.value)}
				onKeyDown={(e) => {
					const f = FORMAS.find((x) => x.tecla === e.key.toUpperCase());
					if (f && !e.ctrlKey) {
						e.preventDefault();
						setForma(f.forma);
					}
					if (e.key === "Enter") adicionar();
				}}
				className="mt-3 w-full rounded border-2 px-3 py-2 text-right font-mono text-3xl"
			/>
			{trocoPrevisto > 0 && <p className="mt-2 text-right font-mono text-xl text-emerald-700">Troco: {brl(trocoPrevisto)}</p>}
			{pags.length > 0 && (
				<ul className="mt-3 text-sm text-slate-600">
					{pags.map((p, i) => (
						<li key={i}>
							{p.forma} · {brl(p.valorCent)}
						</li>
					))}
				</ul>
			)}
			<p className="mt-3 text-xs text-slate-500">D Dinheiro · P Pix · B Débito · C Crédito · Enter confirma · Esc volta</p>
		</Modal>
	);
}

function Modal({ children }: { children: React.ReactNode }) {
	return (
		<div className="fixed inset-0 z-20 grid place-items-center bg-black/40 p-4">
			<div className="w-full max-w-md rounded-xl bg-white p-5 shadow-xl">{children}</div>
		</div>
	);
}
