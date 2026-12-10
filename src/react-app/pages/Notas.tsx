import { useCallback, useEffect, useMemo, useState } from "react";
import { api, brl, parseCent, type Product } from "../lib/api";
import Inutilizacao from "./Inutilizacao";
import NotasServico from "./NotasServico";

/** Adicional de notas: NF-e modelo 55 (venda para empresa, entrega, venda a prazo com duplicatas). */

type Contrib = "CONTRIBUINTE" | "ISENTO" | "NAO_CONTRIBUINTE";
interface Dest {
	customerId?: string | null; documento: string; nome: string; contribuinte: Contrib; ie?: string | null; email?: string | null; telefone?: string | null;
	cep: string; logradouro: string; numero: string; complemento?: string | null; bairro: string; municipio: string; codigoIbge: string; uf: string;
}
interface Item { productId: string; quantidade: number; precoCent: number; descontoCent: number }
interface Parcela { vencimento: string; valorCent: number }
interface Dados {
	natureza: string; consumidorFinal: boolean; presenca: "PRESENCIAL" | "INTERNET" | "OUTROS"; destinatario: Dest; itens: Item[];
	freteCent: number; modFrete: 0 | 1 | 2 | 9;
	transportadora?: { documento?: string | null; nome?: string | null; ie?: string | null; endereco?: string | null; municipio?: string | null; uf?: string | null } | null;
	volumes?: { quantidade?: number | null; especie?: string | null; pesoLiquido?: number | null; pesoBruto?: number | null } | null;
	pagamento: { tipo: "AVISTA" | "PRAZO" | "SEM_PAGAMENTO"; forma: string; parcelas: Parcela[] };
	informacoes?: string | null; baixarEstoque: boolean; lancarFinanceiro: boolean;
	/** CFOP de todos os itens (transferência entre filiais: 5152/6152). */
	cfop?: string | null;
	difal?: { pICMSUFDest: number; pFCPUFDest: number; baseDupla: boolean } | null;
}
interface Nota {
	id: string; ambiente: string; serie: number; numero: number | null; status: string; emissor: string | null; dest_nome: string | null; dest_doc: string | null;
	natureza: string; total_cent: number; chave: string | null; protocolo: string | null; motivo_rejeicao: string | null; autorizado_em: string | null;
	cancelado_em: string | null; cancel_justificativa: string | null; cce_seq: number; cce_texto: string | null; sale_id: string | null; criado_em: string;
	dados?: Dados; podeCancelar?: boolean;
}
interface Config {
	ambiente: string; emissor: string; uf: string; regime: string; numeracao: { serie: number; proximo: number } | null;
	cota: { franquia: number; usadas: number; saldo: number; disponivel: number }; avisos: string[];
}
interface Cliente {
	id: string; nome: string; documento: string | null; telefone: string | null; ie: string | null; email: string | null; cep: string | null; logradouro: string | null;
	numero: string | null; complemento: string | null; bairro: string | null; municipio: string | null; codigo_ibge: string | null; uf: string | null;
}

const inp = "w-full rounded-lg border border-slate-300 px-3 py-2 text-sm";
const btn = "rounded-xl px-4 py-2 text-sm font-semibold disabled:opacity-50";
const so = (s: string | null | undefined) => (s ?? "").replace(/\D/g, "");
const hojeBr = () => new Date(Date.now() - 3 * 3600e3).toISOString().slice(0, 10);
const somaDias = (d: string, n: number) => new Date(Date.parse(`${d}T12:00:00Z`) + n * 864e5).toISOString().slice(0, 10);
const dataBr = (d: string | null) => (d ? `${d.slice(8, 10)}/${d.slice(5, 7)}/${d.slice(0, 4)}` : "");
const dataHoraBr = (d: string | null) => (d ? new Date(d).toLocaleString("pt-BR", { timeZone: "America/Sao_Paulo" }) : "");
const centStr = (c: number) => (c / 100).toFixed(2).replace(".", ",");
const qtdStr = (q: number) => String(q).replace(".", ",");
const docFmt = (d: string | null) => {
	const x = so(d);
	if (x.length === 11) return x.replace(/(\d{3})(\d{3})(\d{3})(\d{2})/, "$1.$2.$3-$4");
	if (x.length === 14) return x.replace(/(\d{2})(\d{3})(\d{3})(\d{4})(\d{2})/, "$1.$2.$3/$4-$5");
	return d ?? "";
};
const totalItem = (i: Item) => Math.round((i.precoCent * Math.round(i.quantidade * 1000)) / 1000);
const totalNota = (d: Dados) => d.itens.reduce((a, i) => a + totalItem(i) - i.descontoCent, 0) + d.freteCent;

const STATUS: Record<string, { txt: string; cor: string }> = {
	RASCUNHO: { txt: "Rascunho", cor: "bg-slate-100 text-slate-700" },
	PROCESSANDO: { txt: "Processando", cor: "bg-amber-100 text-amber-800" },
	AUTORIZADA: { txt: "Autorizada", cor: "bg-emerald-100 text-emerald-800" },
	REJEITADA: { txt: "Rejeitada", cor: "bg-red-100 text-red-800" },
	CANCELANDO: { txt: "Cancelando", cor: "bg-amber-100 text-amber-800" },
	CANCELADA: { txt: "Cancelada", cor: "bg-slate-200 text-slate-600 line-through" },
};
const FORMAS: [string, string][] = [
	["DINHEIRO", "Dinheiro"], ["PIX", "Pix"], ["BOLETO", "Boleto"], ["TRANSFERENCIA", "Transferência/depósito"], ["CREDITO", "Cartão de crédito"],
	["DEBITO", "Cartão de débito"], ["CREDITO_LOJA", "Crediário da loja"], ["OUTROS", "Outros"],
];
const UFS = "AC AL AP AM BA CE DF ES GO MA MT MS MG PA PB PR PE PI RJ RN RS RO RR SC SP SE TO".split(" ");
/** Alíquota interna padrão (modal) do ICMS por UF e FCP, só como sugestão para o DIFAL: confira com o contador. */
const ALIQ_INTERNA: Record<string, [number, number]> = {
	AC: [19, 0], AL: [19, 1], AP: [18, 0], AM: [20, 0], BA: [20.5, 0], CE: [20, 0], DF: [20, 0], ES: [17, 0], GO: [19, 0], MA: [23, 0], MT: [17, 0],
	MS: [17, 0], MG: [18, 0], PA: [19, 0], PB: [20, 0], PR: [19.5, 0], PE: [20.5, 0], PI: [22.5, 0], RJ: [20, 2], RN: [20, 0], RS: [17, 0], RO: [19.5, 0],
	RR: [20, 0], SC: [17, 0], SP: [18, 0], SE: [19, 1], TO: [20, 0],
};

const novaNota = (): Dados => ({
	natureza: "VENDA DE MERCADORIA", consumidorFinal: true, presenca: "PRESENCIAL",
	destinatario: { documento: "", nome: "", contribuinte: "NAO_CONTRIBUINTE", ie: "", email: "", telefone: "", cep: "", logradouro: "", numero: "", complemento: "", bairro: "", municipio: "", codigoIbge: "", uf: "" },
	itens: [], freteCent: 0, modFrete: 9, transportadora: null, volumes: null,
	pagamento: { tipo: "AVISTA", forma: "DINHEIRO", parcelas: [] }, informacoes: "", baixarEstoque: true, lancarFinanceiro: true,
});

/** Campo de dinheiro: digita livre, vale ao sair do campo. */
function CampoValor({ valor, onChange, className = inp }: { valor: number; onChange: (c: number) => void; className?: string }) {
	// Enquanto digita, o texto é livre; fora do campo, mostra o valor formatado
	const [txt, setTxt] = useState<string | null>(null);
	return (
		<input value={txt ?? centStr(valor)} inputMode="decimal" className={className} onFocus={() => setTxt(centStr(valor))} onChange={(e) => setTxt(e.target.value)}
			onBlur={() => { const c = parseCent(txt ?? ""); if (Number.isFinite(c) && c >= 0) onChange(c); setTxt(null); }} />
	);
}
function CampoQtd({ valor, onChange }: { valor: number; onChange: (q: number) => void }) {
	const [txt, setTxt] = useState<string | null>(null);
	return (
		<input value={txt ?? qtdStr(valor)} inputMode="decimal" className={inp} onFocus={() => setTxt(qtdStr(valor))} onChange={(e) => setTxt(e.target.value)}
			onBlur={() => { const q = Number((txt ?? "").replace(/\./g, "").replace(",", ".")); if (q > 0) onChange(Math.round(q * 1000) / 1000); setTxt(null); }} />
	);
}

/** Tela Notas do adicional: NF-e (mercadoria) e NFS-e (serviço). */
export default function Notas({ temFinanceiro, abrir = null }: { temFinanceiro: boolean; abrir?: string | null }) {
	const [tipo, setTipo] = useState<"nfe" | "nfse">("nfe");
	return (
		<div className="mx-auto max-w-6xl space-y-4 p-4">
			<div className="flex gap-1 rounded-xl bg-slate-100 p-1 text-sm font-semibold sm:w-fit">
				<button onClick={() => setTipo("nfe")} className={`rounded-lg px-4 py-1.5 ${tipo === "nfe" ? "bg-white shadow" : "text-slate-600"}`}>NF-e · mercadoria</button>
				<button onClick={() => setTipo("nfse")} className={`rounded-lg px-4 py-1.5 ${tipo === "nfse" ? "bg-white shadow" : "text-slate-600"}`}>NFS-e · serviço</button>
			</div>
			{tipo === "nfe" ? <NotasNfe temFinanceiro={temFinanceiro} abrir={abrir} /> : <NotasServico temFinanceiro={temFinanceiro} />}
		</div>
	);
}

function NotasNfe({ temFinanceiro, abrir = null }: { temFinanceiro: boolean; abrir?: string | null }) {
	const [cfg, setCfg] = useState<Config | null>(null);
	const [notas, setNotas] = useState<Nota[]>([]);
	const [filtro, setFiltro] = useState({ status: "", q: "" });
	const [aberta, setAberta] = useState<string | "nova" | null>(abrir);
	const [erro, setErro] = useState("");
	const [mostrarCfg, setMostrarCfg] = useState(false);

	const carregar = useCallback(async () => {
		try {
			const qs = new URLSearchParams(filtro).toString();
			const [c, l] = await Promise.all([api<Config>("/nfe/config"), api<{ notas: Nota[] }>(`/nfe?${qs}`)]);
			setCfg(c);
			setNotas(l.notas);
		} catch (e) {
			setErro((e as Error).message);
		}
	}, [filtro]);
	useEffect(() => {
		let vivo = true;
		const qs = new URLSearchParams(filtro).toString();
		Promise.all([api<Config>("/nfe/config"), api<{ notas: Nota[] }>(`/nfe?${qs}`)])
			.then(([c, l]) => { if (vivo) { setCfg(c); setNotas(l.notas); } })
			.catch((e) => vivo && setErro((e as Error).message));
		return () => { vivo = false; };
	}, [filtro]);

	if (aberta) {
		return <Editor id={aberta === "nova" ? null : aberta} cfg={cfg} temFinanceiro={temFinanceiro} onFechar={() => { setAberta(null); carregar(); }} onAbrir={setAberta} />;
	}

	return (
		<div className="mx-auto max-w-6xl space-y-4 p-4">
			<div className="flex flex-wrap items-center gap-3">
				<h1 className="text-2xl font-bold">NF-e</h1>
				{cfg && cfg.ambiente !== "PRODUCAO" && (
					<span className="rounded-full bg-amber-100 px-3 py-1 text-xs font-semibold text-amber-800">{cfg.ambiente === "SANDBOX" ? "Modo treino" : "Homologação"} · sem valor fiscal</span>
				)}
				<button onClick={() => setAberta("nova")} className={`${btn} ml-auto bg-emerald-600 text-white`}>+ Nova NF-e</button>
			</div>
			{erro && <p className="whitespace-pre-line rounded-xl bg-red-50 p-3 text-sm text-red-800">{erro}</p>}
			{cfg?.avisos.map((a) => <p key={a} className="rounded-xl bg-amber-50 p-3 text-sm text-amber-900">{a}</p>)}
			{cfg && (
				<div className="grid gap-3 sm:grid-cols-3">
					<div className="rounded-2xl bg-white p-4 shadow-sm ring-1 ring-slate-200">
						<p className="text-xs text-slate-500">Notas do plano este mês (NFC-e + NF-e)</p>
						<p className="text-xl font-bold">{cfg.cota.usadas} de {cfg.cota.franquia}</p>
						{cfg.cota.saldo > 0 && <p className="text-xs text-slate-500">+ {cfg.cota.saldo} notas avulsas</p>}
						{cfg.ambiente !== "PRODUCAO" && <p className="text-xs text-slate-500">Treino e homologação não contam</p>}
					</div>
					<div className="rounded-2xl bg-white p-4 shadow-sm ring-1 ring-slate-200">
						<p className="text-xs text-slate-500">Disponíveis agora</p>
						<p className={`text-xl font-bold ${cfg.cota.disponivel <= 0 && cfg.ambiente === "PRODUCAO" ? "text-red-600" : ""}`}>{cfg.cota.disponivel}</p>
					</div>
					<div className="rounded-2xl bg-white p-4 shadow-sm ring-1 ring-slate-200">
						<p className="text-xs text-slate-500">Próxima NF-e</p>
						<p className="text-xl font-bold">{cfg.numeracao ? `Série ${cfg.numeracao.serie} · nº ${cfg.numeracao.proximo}` : "—"}</p>
						<button onClick={() => setMostrarCfg((x) => !x)} className="text-xs font-semibold text-emerald-700 underline">Série, número e inutilização</button>
					</div>
				</div>
			)}
			{mostrarCfg && cfg?.numeracao && (
				<>
					<ConfigNumeracao atual={cfg.numeracao} onSalvo={() => { setMostrarCfg(false); carregar(); }} />
					<div className="rounded-2xl bg-white p-4 shadow-sm ring-1 ring-slate-200"><Inutilizacao nfe /></div>
				</>
			)}

			<div className="flex flex-wrap gap-2">
				<input placeholder="Buscar por cliente, CPF/CNPJ ou número" defaultValue={filtro.q} onKeyDown={(e) => e.key === "Enter" && setFiltro({ ...filtro, q: e.currentTarget.value })}
					onBlur={(e) => e.target.value !== filtro.q && setFiltro({ ...filtro, q: e.target.value })} className={`${inp} max-w-sm`} />
				<select value={filtro.status} onChange={(e) => setFiltro({ ...filtro, status: e.target.value })} className={`${inp} max-w-[12rem]`}>
					<option value="">Todas</option>
					{Object.entries(STATUS).map(([k, v]) => <option key={k} value={k}>{v.txt}</option>)}
				</select>
			</div>

			<div className="overflow-x-auto rounded-2xl bg-white shadow-sm ring-1 ring-slate-200">
				<table className="w-full text-sm">
					<thead className="bg-slate-50 text-left text-xs text-slate-500">
						<tr><th className="p-3">Número</th><th className="p-3">Destinatário</th><th className="p-3">Data</th><th className="p-3 text-right">Total</th><th className="p-3">Situação</th></tr>
					</thead>
					<tbody>
						{notas.map((n) => (
							<tr key={n.id} onClick={() => setAberta(n.id)} className="cursor-pointer border-t border-slate-100 hover:bg-slate-50">
								<td className="p-3 font-mono">{n.numero ? `${n.serie}-${n.numero}` : "—"}</td>
								<td className="p-3">{n.dest_nome || <span className="text-slate-400">sem destinatário</span>}<div className="text-xs text-slate-500">{docFmt(n.dest_doc)}</div></td>
								<td className="p-3">{dataHoraBr(n.autorizado_em ?? n.criado_em)}</td>
								<td className="p-3 text-right font-semibold">{brl(n.total_cent)}</td>
								<td className="p-3"><span className={`rounded-full px-2 py-0.5 text-xs font-semibold ${STATUS[n.status]?.cor ?? ""}`}>{STATUS[n.status]?.txt ?? n.status}</span>{n.ambiente !== "PRODUCAO" && <span className="ml-1 text-xs text-slate-400">{n.ambiente === "SANDBOX" ? "treino" : "homolog."}</span>}</td>
							</tr>
						))}
						{!notas.length && <tr><td colSpan={5} className="p-6 text-center text-slate-500">Nenhuma NF-e ainda. Clique em “Nova NF-e”.</td></tr>}
					</tbody>
				</table>
			</div>
		</div>
	);
}

function ConfigNumeracao({ atual, onSalvo }: { atual: { serie: number; proximo: number }; onSalvo: () => void }) {
	const [serie, setSerie] = useState(String(atual.serie));
	const [proximo, setProximo] = useState(String(atual.proximo));
	const [erro, setErro] = useState("");
	async function salvar() {
		setErro("");
		try {
			const s = Number(serie);
			const p = Number(proximo);
			await api("/nfe/config", { method: "PUT", body: { ...(s !== atual.serie ? { serie: s } : {}), ...(p !== atual.proximo || s !== atual.serie ? { proximo: p } : {}) } });
			onSalvo();
		} catch (e) {
			setErro((e as Error).message);
		}
	}
	return (
		<div className="space-y-3 rounded-2xl bg-white p-4 shadow-sm ring-1 ring-slate-200">
			<p className="text-sm text-slate-600">Já emitia NF-e em outro sistema? Continue a mesma série a partir do número seguinte ao último emitido lá (confira com o contador).</p>
			<div className="flex flex-wrap items-end gap-3">
				<label className="text-sm">Série<input value={serie} onChange={(e) => setSerie(so(e.target.value))} className={`${inp} w-24`} /></label>
				<label className="text-sm">Próximo número<input value={proximo} onChange={(e) => setProximo(so(e.target.value))} className={`${inp} w-36`} /></label>
				<button onClick={salvar} className={`${btn} bg-slate-900 text-white`}>Salvar</button>
			</div>
			{erro && <p className="text-sm text-red-700">{erro}</p>}
		</div>
	);
}

// ---------------------------------------------------------------------------
// Editor / visualização de uma nota
// ---------------------------------------------------------------------------

function Editor({ id, cfg, temFinanceiro, onFechar, onAbrir }: { id: string | null; cfg: Config | null; temFinanceiro: boolean; onFechar: () => void; onAbrir: (id: string) => void }) {
	const [nota, setNota] = useState<Nota | null>(null);
	const [d, setD] = useState<Dados>(novaNota);
	const [notaId, setNotaId] = useState<string | null>(id);
	const [produtos, setProdutos] = useState<Product[]>([]);
	const [erro, setErro] = useState("");
	const [aviso, setAviso] = useState("");
	const [ocupado, setOcupado] = useState(false);

	useEffect(() => {
		api<{ products: Product[] }>("/products").then((r) => setProdutos(r.products.filter((p) => p.ativo))).catch(() => {});
		if (id) api<{ nota: Nota }>(`/nfe/${id}`).then((r) => { setNota(r.nota); if (r.nota.dados) setD({ ...novaNota(), ...r.nota.dados }); }).catch((e) => setErro((e as Error).message));
	}, [id]);
	const mapa = useMemo(() => new Map(produtos.map((p) => [p.id, p])), [produtos]);

	const editavel = !nota || nota.status === "RASCUNHO" || nota.status === "REJEITADA";
	const total = totalNota(d);
	const up = (x: Partial<Dados>) => setD((v) => ({ ...v, ...x }));
	const upDest = (x: Partial<Dest>) => setD((v) => ({ ...v, destinatario: { ...v.destinatario, ...x } }));

	/** DIFAL sem valores digitados: usa a sugestão da UF (o usuário vê os valores na tela). */
	const corpo = (): Dados => {
		const x = d.destinatario;
		const naoContrib = so(x.documento).length === 11 || x.contribuinte === "NAO_CONTRIBUINTE";
		if (d.difal || !cfg || cfg.regime !== "NORMAL" || !x.uf || x.uf === cfg.uf || !naoContrib || !d.consumidorFinal) return d;
		const sug = ALIQ_INTERNA[x.uf] ?? [18, 0];
		return { ...d, difal: { pICMSUFDest: sug[0], pFCPUFDest: sug[1], baseDupla: false } };
	};

	async function salvar(): Promise<string | null> {
		setErro("");
		try {
			if (notaId) {
				await api(`/nfe/${notaId}`, { method: "PUT", body: corpo() });
				return notaId;
			}
			const r = await api<{ id: string }>("/nfe", { body: corpo() });
			setNotaId(r.id);
			return r.id;
		} catch (e) {
			setErro((e as Error).message);
			return null;
		}
	}

	async function acao(fn: () => Promise<void>) {
		setErro("");
		setAviso("");
		setOcupado(true);
		try {
			await fn();
		} catch (e) {
			setErro((e as Error).message);
		} finally {
			setOcupado(false);
		}
	}

	const emitir = () =>
		acao(async () => {
			const nid = await salvar();
			if (!nid) return;
			const r = await api<{ ok: boolean; status: string; mensagem?: string; nota: Nota }>(`/nfe/${nid}/emitir`, { method: "POST" });
			setNota(r.nota);
			if (r.ok) setAviso(`NF-e nº ${r.nota.numero} autorizada.`);
			else setErro(r.mensagem ?? "Não foi possível emitir");
		});

	const lancarParcelas = (n: number, primeira: string, intervalo: number) => {
		if (!(n >= 1) || !total) return;
		const base = Math.floor(total / n);
		const parcelas = Array.from({ length: n }, (_, k) => ({ vencimento: somaDias(primeira, k * intervalo), valorCent: base + (k === 0 ? total - base * n : 0) }));
		up({ pagamento: { ...d.pagamento, parcelas } });
	};

	if (nota && !editavel) return <Visualizar nota={nota} setNota={setNota} produtos={mapa} onFechar={onFechar} onAbrir={onAbrir} />;

	const somaParcelas = d.pagamento.parcelas.reduce((a, p) => a + p.valorCent, 0);
	return (
		<div className="mx-auto max-w-5xl space-y-4 p-4">
			<div className="flex items-center gap-3">
				<button onClick={onFechar} className="text-sm font-semibold text-slate-600">← Voltar</button>
				<h1 className="text-xl font-bold">{nota?.numero ? `NF-e ${nota.serie}-${nota.numero}` : "Nova NF-e"}</h1>
				{nota && <span className={`rounded-full px-2 py-0.5 text-xs font-semibold ${STATUS[nota.status]?.cor}`}>{STATUS[nota.status]?.txt}</span>}
			</div>
			{nota?.status === "REJEITADA" && nota.motivo_rejeicao && (
				<p className="whitespace-pre-line rounded-xl bg-red-50 p-3 text-sm text-red-800"><b>Rejeitada:</b> {nota.motivo_rejeicao.replace(/^PDV: /, "")}<br />Corrija e emita de novo (o número é reaproveitado).</p>
			)}
			{cfg?.ambiente === "PRODUCAO" && cfg.cota.disponivel <= 0 && (
				<p className="rounded-xl bg-amber-50 p-3 text-sm text-amber-900">As notas do plano deste mês acabaram. Compre notas avulsas em engrenagem › Plano e adicionais para emitir.</p>
			)}

			{/* Destinatário */}
			<section className="space-y-3 rounded-2xl bg-white p-4 shadow-sm ring-1 ring-slate-200">
				<div className="flex flex-wrap items-center gap-2">
					<h2 className="font-semibold">Destinatário</h2>
					<BuscaCliente onEscolher={(c) => upDest({
						customerId: c.id, documento: c.documento ?? "", nome: c.nome, ie: c.ie === "ISENTO" ? "" : (c.ie ?? ""), email: c.email ?? "", telefone: c.telefone ?? "",
						contribuinte: c.ie ? (c.ie === "ISENTO" ? "ISENTO" : "CONTRIBUINTE") : "NAO_CONTRIBUINTE",
						cep: c.cep ?? "", logradouro: c.logradouro ?? "", numero: c.numero ?? "", complemento: c.complemento ?? "", bairro: c.bairro ?? "",
						municipio: c.municipio ?? "", codigoIbge: c.codigo_ibge ?? "", uf: c.uf ?? "",
					})} />
				</div>
				<Destinatario dest={d.destinatario} onChange={upDest} />
				<div className="flex flex-wrap gap-4 text-sm">
					<label className="flex items-center gap-2"><input type="checkbox" checked={d.consumidorFinal} onChange={(e) => up({ consumidorFinal: e.target.checked })} />Consumidor final (uso próprio, não vai revender)</label>
					<label className="flex items-center gap-2">Venda
						<select value={d.presenca} onChange={(e) => up({ presenca: e.target.value as Dados["presenca"] })} className="rounded-lg border border-slate-300 px-2 py-1">
							<option value="PRESENCIAL">na loja</option><option value="INTERNET">pela internet</option><option value="OUTROS">por telefone/entrega</option>
						</select>
					</label>
				</div>
			</section>

			{/* DIFAL: consumidor final de outro estado */}
			{(() => {
				const x = d.destinatario;
				const naoContrib = so(x.documento).length === 11 || x.contribuinte === "NAO_CONTRIBUINTE";
				if (!cfg || !x.uf || x.uf === cfg.uf || !naoContrib || !d.consumidorFinal) return null;
				if (cfg.regime !== "NORMAL") {
					return <p className="rounded-xl bg-sky-50 p-3 text-sm text-sky-900">Venda para consumidor final de {x.uf}: no Simples Nacional a nota sai sem o grupo do DIFAL. Se {x.uf} cobra o DIFAL do Simples, ele é pago por guia (GNRE). Confira com o contador.</p>;
				}
				const sug = ALIQ_INTERNA[x.uf] ?? [18, 0];
				const dif = d.difal ?? { pICMSUFDest: sug[0], pFCPUFDest: sug[1], baseDupla: false };
				const pct = (v: string) => Number(v.replace(",", ".")) || 0;
				return (
					<section className="space-y-2 rounded-2xl bg-sky-50 p-4 ring-1 ring-sky-200">
						<h2 className="font-semibold text-sky-950">DIFAL · consumidor final de {x.uf}</h2>
						<p className="text-sm text-sky-900">A loja paga a diferença entre a alíquota interna de {x.uf} e a interestadual. Os valores abaixo são sugestões: confira com o contador.</p>
						<div className="flex flex-wrap items-end gap-3">
							<label className="text-sm">ICMS interno {x.uf} (%)<input defaultValue={String(dif.pICMSUFDest).replace(".", ",")} key={`a${x.uf}`} onBlur={(e) => up({ difal: { ...dif, pICMSUFDest: pct(e.target.value) } })} className={`${inp} w-28`} /></label>
							<label className="text-sm">FCP (%)<input defaultValue={String(dif.pFCPUFDest).replace(".", ",")} key={`f${x.uf}`} onBlur={(e) => up({ difal: { ...dif, pFCPUFDest: pct(e.target.value) } })} className={`${inp} w-24`} /></label>
							<label className="flex items-center gap-2 pb-2 text-sm"><input type="checkbox" checked={dif.baseDupla} onChange={(e) => up({ difal: { ...dif, baseDupla: e.target.checked } })} />Base dupla (o estado exige; LC 190/2022)</label>
							{!d.difal && <button onClick={() => up({ difal: dif })} className={`${btn} bg-white`}>Usar estes valores</button>}
						</div>
					</section>
				);
			})()}

			{/* Itens */}
			<section className="space-y-3 rounded-2xl bg-white p-4 shadow-sm ring-1 ring-slate-200">
				<h2 className="font-semibold">Produtos</h2>
				<BuscaProduto produtos={produtos} onEscolher={(p) => up({ itens: [...d.itens, { productId: p.id, quantidade: 1, precoCent: p.preco_cent, descontoCent: 0 }] })} />
				{d.itens.length > 0 && (
					<div className="overflow-x-auto">
						<table className="w-full text-sm">
							<thead className="text-left text-xs text-slate-500"><tr><th className="p-2">Produto</th><th className="w-24 p-2">Qtd</th><th className="w-28 p-2">Preço</th><th className="w-28 p-2">Desconto</th><th className="p-2 text-right">Total</th><th /></tr></thead>
							<tbody>
								{d.itens.map((i, k) => {
									const p = mapa.get(i.productId);
									const set = (x: Partial<Item>) => up({ itens: d.itens.map((y, j) => (j === k ? { ...y, ...x } : y)) });
									return (
										<tr key={k} className="border-t border-slate-100">
											<td className="p-2">{p?.descricao ?? "Produto removido"}<div className="text-xs text-slate-500">{p?.unidade} · NCM {p?.ncm || "—"}</div></td>
											<td className="p-2"><CampoQtd valor={i.quantidade} onChange={(q) => set({ quantidade: q })} /></td>
											<td className="p-2"><CampoValor valor={i.precoCent} onChange={(c) => set({ precoCent: c })} /></td>
											<td className="p-2"><CampoValor valor={i.descontoCent} onChange={(c) => set({ descontoCent: c })} /></td>
											<td className="p-2 text-right font-semibold">{brl(totalItem(i) - i.descontoCent)}</td>
											<td className="p-2"><button onClick={() => up({ itens: d.itens.filter((_, j) => j !== k) })} className="text-red-600" title="Tirar">✕</button></td>
										</tr>
									);
								})}
							</tbody>
						</table>
					</div>
				)}
			</section>

			{/* Frete */}
			<section className="space-y-3 rounded-2xl bg-white p-4 shadow-sm ring-1 ring-slate-200">
				<h2 className="font-semibold">Frete e transporte</h2>
				<div className="grid gap-3 sm:grid-cols-3">
					<label className="text-sm">Frete por conta
						<select value={d.modFrete} onChange={(e) => up({ modFrete: Number(e.target.value) as Dados["modFrete"] })} className={inp}>
							<option value={9}>Sem frete (cliente retira)</option><option value={0}>Da loja (remetente)</option><option value={1}>Do cliente (destinatário)</option><option value={2}>De terceiros</option>
						</select>
					</label>
					<label className="text-sm">Valor do frete cobrado na nota<CampoValor valor={d.freteCent} onChange={(c) => up({ freteCent: c })} /></label>
				</div>
				{d.modFrete !== 9 && (
					<div className="grid gap-3 sm:grid-cols-3">
						<label className="text-sm">Transportadora (nome)<input value={d.transportadora?.nome ?? ""} onChange={(e) => up({ transportadora: { ...d.transportadora, nome: e.target.value } })} className={inp} /></label>
						<label className="text-sm">CNPJ/CPF<input value={d.transportadora?.documento ?? ""} onChange={(e) => up({ transportadora: { ...d.transportadora, documento: e.target.value } })} className={inp} /></label>
						<label className="text-sm">UF<input value={d.transportadora?.uf ?? ""} maxLength={2} onChange={(e) => up({ transportadora: { ...d.transportadora, uf: e.target.value.toUpperCase() } })} className={inp} /></label>
						<label className="text-sm">Volumes (qtd)<input value={d.volumes?.quantidade ?? ""} onChange={(e) => up({ volumes: { ...d.volumes, quantidade: Number(so(e.target.value)) || null } })} className={inp} /></label>
						<label className="text-sm">Espécie<input value={d.volumes?.especie ?? ""} placeholder="CAIXA" onChange={(e) => up({ volumes: { ...d.volumes, especie: e.target.value } })} className={inp} /></label>
						<label className="text-sm">Peso bruto (kg)<input value={d.volumes?.pesoBruto ?? ""} onChange={(e) => up({ volumes: { ...d.volumes, pesoBruto: Number(e.target.value.replace(",", ".")) || null } })} className={inp} /></label>
					</div>
				)}
			</section>

			{/* Pagamento */}
			<section className="space-y-3 rounded-2xl bg-white p-4 shadow-sm ring-1 ring-slate-200">
				<h2 className="font-semibold">Pagamento</h2>
				<div className="grid gap-3 sm:grid-cols-3">
					<label className="text-sm">Condição
						<select value={d.pagamento.tipo} onChange={(e) => up({ pagamento: { ...d.pagamento, tipo: e.target.value as Dados["pagamento"]["tipo"] } })} className={inp}>
							<option value="AVISTA">À vista</option><option value="PRAZO">A prazo (parcelas)</option><option value="SEM_PAGAMENTO">Sem pagamento (bonificação, remessa)</option>
						</select>
					</label>
					{d.pagamento.tipo !== "SEM_PAGAMENTO" && (
						<label className="text-sm">Forma
							<select value={d.pagamento.forma} onChange={(e) => up({ pagamento: { ...d.pagamento, forma: e.target.value } })} className={inp}>
								{FORMAS.map(([k, v]) => <option key={k} value={k}>{v}</option>)}
							</select>
						</label>
					)}
				</div>
				{d.pagamento.tipo === "PRAZO" && (
					<GeradorParcelas total={total} parcelas={d.pagamento.parcelas} onGerar={lancarParcelas}
						onChange={(parcelas) => up({ pagamento: { ...d.pagamento, parcelas } })} somaParcelas={somaParcelas} />
				)}
				{d.pagamento.tipo === "PRAZO" && temFinanceiro && (
					<label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={d.lancarFinanceiro} onChange={(e) => up({ lancarFinanceiro: e.target.checked })} />Lançar as parcelas em Financeiro › A receber quando a nota for autorizada</label>
				)}
			</section>

			{/* Outros */}
			<section className="space-y-3 rounded-2xl bg-white p-4 shadow-sm ring-1 ring-slate-200">
				<div className="grid gap-3 sm:grid-cols-2">
					<label className="text-sm">Natureza da operação<input value={d.natureza} maxLength={60} onChange={(e) => up({ natureza: e.target.value.toUpperCase() })} className={inp} /></label>
					{d.cfop && (
						<p className="text-xs text-sky-800 sm:col-span-2">
							Todos os itens saem com o CFOP <b>{d.cfop}</b> (transferência entre lojas do grupo), no lugar do CFOP do perfil fiscal de cada produto. Confira com o contador a tributação (CSOSN/CST) da transferência.
						</p>
					)}
					<label className="flex items-center gap-2 pt-5 text-sm"><input type="checkbox" checked={d.baixarEstoque} onChange={(e) => up({ baixarEstoque: e.target.checked })} />Baixar os produtos do estoque</label>
				</div>
				<label className="block text-sm">Informações complementares (aparecem no DANFE)<textarea value={d.informacoes ?? ""} maxLength={2000} rows={2} onChange={(e) => up({ informacoes: e.target.value })} className={inp} /></label>
			</section>

			<div className="sticky bottom-0 flex flex-wrap items-center gap-3 rounded-2xl bg-white/95 p-4 shadow ring-1 ring-slate-200">
				<p className="text-lg font-bold">Total {brl(total)}</p>
				{erro && <p className="w-full whitespace-pre-line text-sm text-red-700 sm:order-last">{erro}</p>}
				{aviso && <p className="w-full text-sm text-emerald-700 sm:order-last">{aviso}</p>}
				<div className="ml-auto flex gap-2">
					{notaId && (
						<button disabled={ocupado} onClick={() => acao(async () => { if (confirm("Descartar esta nota?")) { const r = await api<{ lacuna: number | null }>(`/nfe/${notaId}/descartar`, { method: "POST" }); if (r.lacuna) alert(`O nº ${r.lacuna} ficou sem nota: inutilize-o em NF-e › Série, número e inutilização.`); onFechar(); } })} className={`${btn} text-red-700`}>Descartar</button>
					)}
					<button disabled={ocupado} onClick={() => acao(async () => { if (await salvar()) setAviso("Rascunho salvo."); })} className={`${btn} bg-slate-100`}>Salvar rascunho</button>
					<button disabled={ocupado || !d.itens.length} onClick={emitir} className={`${btn} bg-emerald-600 text-white`}>{ocupado ? "Enviando…" : "Emitir NF-e"}</button>
				</div>
			</div>
		</div>
	);
}

function Destinatario({ dest, onChange }: { dest: Dest; onChange: (x: Partial<Dest>) => void }) {
	const cpf = so(dest.documento).length === 11;
	async function buscarCep(cep: string) {
		const c = so(cep);
		if (c.length !== 8) return;
		try {
			const r = await fetch(`https://viacep.com.br/ws/${c}/json/`).then((x) => x.json());
			if (r.erro) return;
			onChange({ logradouro: r.logradouro || dest.logradouro, bairro: r.bairro || dest.bairro, municipio: r.localidade ?? "", uf: r.uf ?? "", codigoIbge: r.ibge ?? "" });
		} catch {
			/* sem internet: preenche à mão */
		}
	}
	return (
		<div className="grid gap-3 sm:grid-cols-6">
			<label className="text-sm sm:col-span-2">CPF ou CNPJ<input value={dest.documento} onChange={(e) => onChange({ documento: e.target.value })} className={inp} /></label>
			<label className="text-sm sm:col-span-4">Nome / razão social<input value={dest.nome} maxLength={60} onChange={(e) => onChange({ nome: e.target.value })} className={inp} /></label>
			{!cpf && (
				<>
					<label className="text-sm sm:col-span-2">ICMS
						<select value={dest.contribuinte} onChange={(e) => onChange({ contribuinte: e.target.value as Contrib })} className={inp}>
							<option value="CONTRIBUINTE">Contribuinte (tem IE)</option><option value="ISENTO">Isento de IE</option><option value="NAO_CONTRIBUINTE">Não contribuinte</option>
						</select>
					</label>
					{dest.contribuinte === "CONTRIBUINTE" && <label className="text-sm sm:col-span-2">Inscrição Estadual<input value={dest.ie ?? ""} onChange={(e) => onChange({ ie: e.target.value })} className={inp} /></label>}
				</>
			)}
			<label className="text-sm sm:col-span-2">E-mail (recebe o XML)<input type="email" value={dest.email ?? ""} onChange={(e) => onChange({ email: e.target.value })} className={inp} /></label>
			<label className="text-sm sm:col-span-2">CEP<input value={dest.cep} onChange={(e) => onChange({ cep: e.target.value })} onBlur={(e) => buscarCep(e.target.value)} className={inp} /></label>
			<label className="text-sm sm:col-span-3">Rua<input value={dest.logradouro} onChange={(e) => onChange({ logradouro: e.target.value })} className={inp} /></label>
			<label className="text-sm">Número<input value={dest.numero} onChange={(e) => onChange({ numero: e.target.value })} className={inp} /></label>
			<label className="text-sm sm:col-span-2">Complemento<input value={dest.complemento ?? ""} onChange={(e) => onChange({ complemento: e.target.value })} className={inp} /></label>
			<label className="text-sm sm:col-span-2">Bairro<input value={dest.bairro} onChange={(e) => onChange({ bairro: e.target.value })} className={inp} /></label>
			<label className="text-sm sm:col-span-2">Telefone<input value={dest.telefone ?? ""} onChange={(e) => onChange({ telefone: e.target.value })} className={inp} /></label>
			<label className="text-sm sm:col-span-3">Cidade<input value={dest.municipio} onChange={(e) => onChange({ municipio: e.target.value })} className={inp} /></label>
			<label className="text-sm">UF<select value={dest.uf} onChange={(e) => onChange({ uf: e.target.value })} className={inp}><option value="" />{UFS.map((u) => <option key={u}>{u}</option>)}</select></label>
			<label className="text-sm sm:col-span-2">Cód. IBGE da cidade<input value={dest.codigoIbge} title="Preenchido pelo CEP" onChange={(e) => onChange({ codigoIbge: so(e.target.value).slice(0, 7) })} className={inp} /></label>
		</div>
	);
}

function BuscaCliente({ onEscolher }: { onEscolher: (c: Cliente) => void }) {
	const [q, setQ] = useState("");
	const [lista, setLista] = useState<Cliente[]>([]);
	useEffect(() => {
		if (q.trim().length < 2) return;
		const t = setTimeout(() => api<{ clientes: Cliente[] }>(`/nfe/clientes?q=${encodeURIComponent(q)}`).then((r) => setLista(r.clientes)).catch(() => {}), 250);
		return () => clearTimeout(t);
	}, [q]);
	return (
		<div className="relative ml-auto w-full max-w-xs">
			<input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Buscar cliente cadastrado…" className={inp} />
			{q.trim().length >= 2 && lista.length > 0 && (
				<ul className="absolute z-10 mt-1 max-h-64 w-full overflow-auto rounded-lg bg-white shadow-lg ring-1 ring-slate-200">
					{lista.map((c) => (
						<li key={c.id}><button onClick={() => { onEscolher(c); setQ(""); setLista([]); }} className="w-full px-3 py-2 text-left text-sm hover:bg-slate-50">{c.nome}<span className="block text-xs text-slate-500">{docFmt(c.documento)} {c.municipio ? `· ${c.municipio}/${c.uf}` : ""}</span></button></li>
					))}
				</ul>
			)}
		</div>
	);
}

function BuscaProduto({ produtos, onEscolher }: { produtos: Product[]; onEscolher: (p: Product) => void }) {
	const [q, setQ] = useState("");
	const achados = useMemo(() => {
		const t = q.trim().toLowerCase();
		if (t.length < 2) return [];
		return produtos.filter((p) => p.descricao.toLowerCase().includes(t) || p.codigo === q.trim() || p.ean === q.trim()).slice(0, 20);
	}, [q, produtos]);
	return (
		<div className="relative max-w-lg">
			<input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Adicionar produto: nome, código ou código de barras"
				onKeyDown={(e) => { if (e.key === "Enter" && achados.length === 1) { onEscolher(achados[0]); setQ(""); } }} className={inp} />
			{achados.length > 0 && (
				<ul className="absolute z-10 mt-1 max-h-72 w-full overflow-auto rounded-lg bg-white shadow-lg ring-1 ring-slate-200">
					{achados.map((p) => (
						<li key={p.id}><button onClick={() => { onEscolher(p); setQ(""); }} className="flex w-full justify-between px-3 py-2 text-left text-sm hover:bg-slate-50"><span>{p.descricao}</span><span className="text-slate-500">{brl(p.preco_cent)}</span></button></li>
					))}
				</ul>
			)}
		</div>
	);
}

function GeradorParcelas({ total, parcelas, somaParcelas, onGerar, onChange }: {
	total: number; parcelas: Parcela[]; somaParcelas: number; onGerar: (n: number, primeira: string, intervalo: number) => void; onChange: (p: Parcela[]) => void;
}) {
	const [n, setN] = useState("3");
	const [primeira, setPrimeira] = useState(somaDias(hojeBr(), 30));
	const [intervalo, setIntervalo] = useState("30");
	return (
		<div className="space-y-2">
			<div className="flex flex-wrap items-end gap-2">
				<label className="text-sm">Parcelas<input value={n} onChange={(e) => setN(so(e.target.value))} className={`${inp} w-20`} /></label>
				<label className="text-sm">1º vencimento<input type="date" value={primeira} onChange={(e) => setPrimeira(e.target.value)} className={inp} /></label>
				<label className="text-sm">A cada (dias)<input value={intervalo} onChange={(e) => setIntervalo(so(e.target.value))} className={`${inp} w-24`} /></label>
				<button onClick={() => onGerar(Number(n), primeira, Number(intervalo) || 30)} className={`${btn} bg-slate-100`}>Gerar parcelas</button>
			</div>
			{parcelas.map((p, k) => (
				<div key={k} className="flex items-center gap-2 text-sm">
					<span className="w-10 text-slate-500">{k + 1}ª</span>
					<input type="date" value={p.vencimento} onChange={(e) => onChange(parcelas.map((x, j) => (j === k ? { ...x, vencimento: e.target.value } : x)))} className={`${inp} w-44`} />
					<CampoValor valor={p.valorCent} onChange={(c) => onChange(parcelas.map((x, j) => (j === k ? { ...x, valorCent: c } : x)))} className={`${inp} w-32`} />
					<button onClick={() => onChange(parcelas.filter((_, j) => j !== k))} className="text-red-600">✕</button>
				</div>
			))}
			{parcelas.length > 0 && somaParcelas !== total && <p className="text-sm text-red-700">A soma das parcelas ({brl(somaParcelas)}) precisa ser igual ao total da nota ({brl(total)}). Gere de novo ou ajuste.</p>}
		</div>
	);
}

/** Nota emitida (ou em processamento): DANFE, XML, cancelamento e carta de correção. */
function Visualizar({ nota, setNota, produtos, onFechar, onAbrir }: { nota: Nota; setNota: (n: Nota) => void; produtos: Map<string, Product>; onFechar: () => void; onAbrir: (id: string) => void }) {
	const [erro, setErro] = useState("");
	const [aviso, setAviso] = useState("");
	const [ocupado, setOcupado] = useState(false);
	const [modo, setModo] = useState<"" | "cancelar" | "cce">("");
	const [texto, setTexto] = useState("");
	const d = nota.dados;

	async function enviar(caminho: string, body: unknown, ok: string) {
		setErro("");
		setAviso("");
		setOcupado(true);
		try {
			const r = await api<{ ok: boolean; mensagem?: string; nota: Nota }>(`/nfe/${nota.id}/${caminho}`, { body });
			setNota(r.nota);
			if (r.ok) { setAviso(ok); setModo(""); setTexto(""); } else setErro(r.mensagem ?? "Não foi possível");
		} catch (e) {
			setErro((e as Error).message);
		} finally {
			setOcupado(false);
		}
	}

	async function danfe() {
		setErro("");
		const r = await fetch(`/api/nfe/${nota.id}/pdf`, { credentials: "same-origin" });
		if (r.ok) {
			window.open(URL.createObjectURL(await r.blob()), "_blank");
			return;
		}
		imprimirEspelho(nota, produtos);
	}

	return (
		<div className="mx-auto max-w-4xl space-y-4 p-4">
			<div className="flex flex-wrap items-center gap-3">
				<button onClick={onFechar} className="text-sm font-semibold text-slate-600">← Voltar</button>
				<h1 className="text-xl font-bold">NF-e {nota.serie}-{nota.numero}</h1>
				<span className={`rounded-full px-2 py-0.5 text-xs font-semibold ${STATUS[nota.status]?.cor}`}>{STATUS[nota.status]?.txt}</span>
				{nota.ambiente !== "PRODUCAO" && <span className="text-xs text-amber-700">{nota.ambiente === "SANDBOX" ? "Modo treino" : "Homologação"} · sem valor fiscal</span>}
			</div>
			<div className="grid gap-3 rounded-2xl bg-white p-4 text-sm shadow-sm ring-1 ring-slate-200 sm:grid-cols-2">
				<p><span className="text-slate-500">Destinatário</span><br /><b>{nota.dest_nome}</b> · {docFmt(nota.dest_doc)}</p>
				<p><span className="text-slate-500">Total</span><br /><b className="text-lg">{brl(nota.total_cent)}</b></p>
				{nota.chave && <p className="sm:col-span-2"><span className="text-slate-500">Chave de acesso</span><br /><span className="font-mono">{nota.chave.replace(/(\d{4})/g, "$1 ")}</span></p>}
				{nota.autorizado_em && <p><span className="text-slate-500">Autorizada em</span><br />{dataHoraBr(nota.autorizado_em)} · protocolo {nota.protocolo}</p>}
				{nota.cancelado_em && <p><span className="text-slate-500">Cancelada em</span><br />{dataHoraBr(nota.cancelado_em)}: {nota.cancel_justificativa}</p>}
				{nota.cce_seq > 0 && <p className="sm:col-span-2"><span className="text-slate-500">Carta de correção nº {nota.cce_seq}</span><br />{nota.cce_texto}</p>}
				{d?.pagamento.tipo === "PRAZO" && <p className="sm:col-span-2"><span className="text-slate-500">Parcelas</span><br />{d.pagamento.parcelas.map((p, k) => `${k + 1}ª ${dataBr(p.vencimento)} ${brl(p.valorCent)}`).join(" · ")}</p>}
			</div>
			{nota.status === "PROCESSANDO" && <p className="rounded-xl bg-amber-50 p-3 text-sm text-amber-900">A SEFAZ ainda está processando. <button onClick={() => enviar("emitir", {}, "NF-e autorizada.")} className="font-semibold underline">Consultar agora</button></p>}
			{erro && <p className="whitespace-pre-line rounded-xl bg-red-50 p-3 text-sm text-red-800">{erro}</p>}
			{aviso && <p className="rounded-xl bg-emerald-50 p-3 text-sm text-emerald-800">{aviso}</p>}

			<div className="flex flex-wrap gap-2">
				{nota.chave && <button onClick={danfe} className={`${btn} bg-slate-900 text-white`}>DANFE</button>}
				{nota.chave && <a href={`/api/nfe/${nota.id}/xml`} className={`${btn} bg-slate-100`}>Baixar XML</a>}
				{nota.status === "AUTORIZADA" && <button onClick={() => setModo("cce")} className={`${btn} bg-slate-100`}>Carta de correção</button>}
				{nota.podeCancelar && <button onClick={() => setModo("cancelar")} className={`${btn} bg-red-50 text-red-700`}>Cancelar NF-e</button>}
				{nota.status === "CANCELANDO" && <button disabled={ocupado} onClick={() => enviar("cancelar", { justificativa: nota.cancel_justificativa ?? "consulta do cancelamento" }, "NF-e cancelada.")} className={`${btn} bg-slate-100`}>Consultar cancelamento</button>}
				<button onClick={() => api<{ id: string }>(`/nfe/${nota.id}/duplicar`, { method: "POST" }).then((r) => onAbrir(r.id)).catch((e) => setErro((e as Error).message))} className={`${btn} bg-slate-100`}>Duplicar</button>
			</div>

			{modo && (
				<div className="space-y-2 rounded-2xl bg-white p-4 shadow-sm ring-1 ring-slate-200">
					<p className="text-sm text-slate-600">
						{modo === "cancelar"
							? "Cancelamento: até 24 horas depois da autorização e sem a mercadoria ter circulado. O estoque volta e as parcelas em aberto são canceladas."
							: "A carta de correção NÃO pode mudar valores, impostos, quantidades, o destinatário nem a data. Serve para endereço, transportadora, observações etc. Cada carta substitui a anterior: escreva todas as correções."}
					</p>
					<textarea value={texto} onChange={(e) => setTexto(e.target.value)} rows={3} maxLength={modo === "cancelar" ? 255 : 1000} placeholder={modo === "cancelar" ? "Motivo (mínimo 15 letras)" : "Texto da correção (mínimo 15 letras)"} className={inp} />
					<div className="flex gap-2">
						<button disabled={ocupado || texto.trim().length < 15}
							onClick={() => (modo === "cancelar" ? enviar("cancelar", { justificativa: texto }, "NF-e cancelada.") : enviar("carta-correcao", { correcao: texto }, "Carta de correção registrada."))}
							className={`${btn} ${modo === "cancelar" ? "bg-red-600" : "bg-slate-900"} text-white`}>{ocupado ? "Enviando…" : modo === "cancelar" ? "Confirmar cancelamento" : "Registrar correção"}</button>
						<button onClick={() => setModo("")} className={`${btn} bg-slate-100`}>Voltar</button>
					</div>
				</div>
			)}
		</div>
	);
}

/** Espelho da nota para imprimir quando o emissor não gera o DANFE (modo treino). */
function imprimirEspelho(n: Nota, produtos: Map<string, Product>) {
	const d = n.dados;
	if (!d) return;
	const esc = (s: unknown) => String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);
	const linhas = d.itens.map((i, k) => {
		const p = produtos.get(i.productId);
		return `<tr><td>${k + 1}</td><td>${esc(p?.descricao)}</td><td>${esc(p?.ncm)}</td><td>${esc(qtdStr(i.quantidade))} ${esc(p?.unidade)}</td><td>${centStr(i.precoCent)}</td><td>${centStr(i.descontoCent)}</td><td>${centStr(totalItem(i) - i.descontoCent)}</td></tr>`;
	}).join("");
	const x = d.destinatario;
	const w = window.open("", "_blank");
	if (!w) return;
	w.document.write(`<!doctype html><html><head><meta charset="utf-8"><title>NF-e ${n.serie}-${n.numero}</title>
<style>body{font:12px sans-serif;margin:24px}table{width:100%;border-collapse:collapse}td,th{border:1px solid #999;padding:4px;text-align:left}h1{font-size:16px}.aviso{border:2px solid #c00;color:#c00;padding:6px;font-weight:bold;text-align:center}</style></head><body>
<p class="aviso">ESPELHO DA NF-e${n.ambiente !== "PRODUCAO" ? " · SEM VALOR FISCAL" : ""}</p>
<h1>NF-e nº ${n.numero} · série ${n.serie}</h1>
<p>Chave: ${esc(n.chave)}<br>Protocolo: ${esc(n.protocolo)} · ${esc(dataHoraBr(n.autorizado_em))}<br>Natureza: ${esc(d.natureza)}</p>
<p><b>Destinatário:</b> ${esc(x.nome)} · ${esc(docFmt(x.documento))}<br>${esc(x.logradouro)}, ${esc(x.numero)} ${esc(x.complemento)} · ${esc(x.bairro)} · ${esc(x.municipio)}/${esc(x.uf)} · CEP ${esc(x.cep)}</p>
<table><tr><th>#</th><th>Produto</th><th>NCM</th><th>Qtd</th><th>Unitário</th><th>Desconto</th><th>Total</th></tr>${linhas}</table>
<p>Frete: ${centStr(d.freteCent)} · <b>Total da nota: ${centStr(n.total_cent)}</b></p>
${d.informacoes ? `<p>${esc(d.informacoes)}</p>` : ""}
<script>print()</script></body></html>`);
	w.document.close();
}
