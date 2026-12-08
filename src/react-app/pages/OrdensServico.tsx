import { useCallback, useEffect, useMemo, useState } from "react";
import { api, brl, parseCent, type Me, type Product } from "../lib/api";
import { cabecalhoLoja } from "../lib/cabecalho";
import { filtrarClientes, telFmt, type Cliente } from "../lib/clientes";
import { papelAtual } from "../lib/impressao";

/** Adicional Ordem de Serviço: entrada → orçamento → aprovação → execução → entrega e faturamento. */

type Status = "ABERTA" | "DIAGNOSTICO" | "ORCAMENTO" | "APROVADA" | "RECUSADA" | "EXECUCAO" | "AGUARDANDO_PECA" | "PRONTA" | "ENTREGUE" | "CANCELADA";
interface Resumo {
	id: string; numero: number; status: Status; cliente_nome: string; cliente_fone: string | null; objeto_tipo: string; marca: string | null; modelo: string | null;
	identificacao: string | null; prioridade: string; prazo: string | null; tecnico_nome: string | null; total_cent: number; criado_em: string; entregue_em: string | null;
}
interface Os extends Resumo {
	customer_id: string; cliente_doc: string | null; km: number | null; acessorios: string | null; estado_entrada: string | null; tem_senha: boolean; defeito: string;
	laudo: string | null; obs_interna: string | null; tecnico_id: string | null; garantia_dias: number; desconto_cent: number; servicos_cent: number; pecas_cent: number;
	orcamento_validade: string | null; aprovado_em: string | null; aprovado_por: string | null; aprovacao_forma: string | null; recusa_motivo: string | null;
	pronto_em: string | null; sale_id: string | null; sale_pecas_id: string | null; nfe_id: string | null; nfse_id: string | null; cancel_motivo: string | null;
	proximos: Status[];
}
interface Item { tipo: "SERVICO" | "PECA"; servicoId?: string | null; productId?: string | null; descricao: string; qtdMilesimos: number; precoCent: number; descontoCent: number }
interface Evento { status_de: string | null; status_para: string | null; texto: string | null; user_nome: string | null; criado_em: string }
interface Servico { id: string; descricao: string; ctrib_nac: string; valor_cent: number | null }
interface Tecnico { id: string; nome: string }
interface Config { termos: string; garantiaDias: number; tipos: string[]; proximoNumero: number; ultimoNumero: number; modulos: string[] }

const NOME: Record<Status, string> = {
	ABERTA: "Aberta", DIAGNOSTICO: "Em diagnóstico", ORCAMENTO: "Orçamento enviado", APROVADA: "Aprovada", RECUSADA: "Recusada",
	EXECUCAO: "Em execução", AGUARDANDO_PECA: "Aguardando peça", PRONTA: "Pronta", ENTREGUE: "Entregue", CANCELADA: "Cancelada",
};
const COR: Record<Status, string> = {
	ABERTA: "bg-slate-100 text-slate-700", DIAGNOSTICO: "bg-sky-100 text-sky-800", ORCAMENTO: "bg-violet-100 text-violet-800", APROVADA: "bg-indigo-100 text-indigo-800",
	RECUSADA: "bg-rose-100 text-rose-800", EXECUCAO: "bg-amber-100 text-amber-900", AGUARDANDO_PECA: "bg-orange-100 text-orange-900", PRONTA: "bg-emerald-100 text-emerald-800",
	ENTREGUE: "bg-slate-200 text-slate-600", CANCELADA: "bg-slate-200 text-slate-500 line-through",
};
/** Rótulo do botão que leva para cada situação */
const BOTAO: Partial<Record<Status, string>> = {
	DIAGNOSTICO: "Iniciar diagnóstico", ORCAMENTO: "Orçamento enviado", EXECUCAO: "Iniciar execução", AGUARDANDO_PECA: "Aguardando peça", PRONTA: "Marcar como pronta",
};
const FORMAS = { DINHEIRO: "Dinheiro", PIX: "Pix", CREDITO: "Crédito", DEBITO: "Débito", FIADO: "Fiado (conta do cliente)" } as const;

const inp = "w-full rounded-lg border border-slate-300 px-3 py-2 text-sm";
const btn = "rounded-xl px-4 py-2 text-sm font-semibold disabled:opacity-50";
const so = (s: string | null | undefined) => (s ?? "").replace(/\D/g, "");
const dataBr = (d: string | null) => (d ? d.slice(0, 10).split("-").reverse().join("/") : "");
const dataHora = (d: string) => new Date(d).toLocaleString("pt-BR", { timeZone: "America/Sao_Paulo", day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" });
const hojeBr = () => new Date(Date.now() - 3 * 3600e3).toISOString().slice(0, 10);
const centStr = (c: number) => (c / 100).toFixed(2).replace(".", ",");
const valorItem = (i: Item) => Math.round((i.precoCent * i.qtdMilesimos) / 1000) - i.descontoCent;
const objetoDe = (o: { objeto_tipo: string; marca: string | null; modelo: string | null }) => [o.objeto_tipo, o.marca, o.modelo].filter(Boolean).join(" ");
/** Dias inteiros desde que a OS ficou pronta */
const diasPronta = (o: { pronto_em: string | null }) => (o.pronto_em ? Math.max(0, Math.floor((Date.now() - Date.parse(o.pronto_em)) / 86400e3)) : 0);
const atrasada = (o: Resumo) => !!o.prazo && o.prazo < hojeBr() && !["PRONTA", "ENTREGUE", "CANCELADA", "RECUSADA", "ORCAMENTO"].includes(o.status);
const zap = (fone: string | null, texto: string) => {
	const d = so(fone);
	if (d.length < 10) return alert("O cliente não tem telefone com DDD no cadastro.");
	window.open(`https://wa.me/55${d}?text=${encodeURIComponent(texto)}`, "_blank", "noopener");
};

function CampoValor({ valor, onChange, className = inp }: { valor: number; onChange: (c: number) => void; className?: string }) {
	const [txt, setTxt] = useState<string | null>(null);
	return (
		<input value={txt ?? centStr(valor)} inputMode="decimal" className={className} onFocus={() => setTxt(centStr(valor))} onChange={(e) => setTxt(e.target.value)}
			onBlur={() => { const c = parseCent(txt ?? ""); if (Number.isFinite(c) && c >= 0) onChange(c); setTxt(null); }} />
	);
}

export default function OrdensServico({ me }: { me: Me }) {
	const [aba, setAba] = useState<"ordens" | "relatorio" | "config">("ordens");
	const [aberta, setAberta] = useState<string | "nova" | null>(null);
	const gerente = me.user.papel === "GERENTE";
	if (aberta) return <Ficha me={me} id={aberta === "nova" ? null : aberta} onFechar={() => setAberta(null)} onAbrir={setAberta} />;
	return (
		<div className="h-full overflow-auto bg-slate-100">
			<div className="mx-auto max-w-6xl space-y-4 p-3 sm:p-4">
				<div className="flex flex-wrap items-center gap-2">
					<h1 className="mr-2 text-xl font-bold">Ordens de serviço</h1>
					<div className="flex gap-1 rounded-xl bg-white p-1 text-sm font-semibold ring-1 ring-slate-200">
						{([["ordens", "Ordens"], ["relatorio", "Relatório"], ...(gerente ? [["config", "Configuração"]] : [])] as [typeof aba, string][]).map(([k, t]) => (
							<button key={k} onClick={() => setAba(k)} className={`rounded-lg px-3 py-1.5 ${aba === k ? "bg-slate-900 text-white" : "text-slate-600"}`}>{t}</button>
						))}
					</div>
					{aba === "ordens" && <button onClick={() => setAberta("nova")} className={`${btn} ml-auto bg-emerald-600 text-white`}>+ Nova OS</button>}
				</div>
				{aba === "ordens" && <Lista onAbrir={setAberta} />}
				{aba === "relatorio" && <Relatorio />}
				{aba === "config" && gerente && <Configuracao />}
			</div>
		</div>
	);
}

function Lista({ onAbrir }: { onAbrir: (id: string) => void }) {
	const [ordens, setOrdens] = useState<Resumo[]>([]);
	const [filtro, setFiltro] = useState("ABERTAS");
	const [q, setQ] = useState("");
	const [tecnico, setTecnico] = useState("");
	const [tecnicos, setTecnicos] = useState<Tecnico[]>([]);
	const [erro, setErro] = useState("");
	useEffect(() => {
		api<{ tecnicos: Tecnico[] }>("/os/tecnicos").then((r) => setTecnicos(r.tecnicos)).catch(() => {});
	}, []);
	useEffect(() => {
		const t = setTimeout(() => {
			api<{ ordens: Resumo[] }>(`/os?status=${filtro}&q=${encodeURIComponent(q)}&tecnico=${tecnico}`)
				.then((r) => (setOrdens(r.ordens), setErro("")))
				.catch((e) => setErro((e as Error).message));
		}, 200);
		return () => clearTimeout(t);
	}, [filtro, q, tecnico]);
	const filtros: [string, string][] = [["ABERTAS", "Em andamento"], ["ORCAMENTO", "Orçamento enviado"], ["PRONTA", "Prontas"], ["ENTREGUE", "Entregues"], ["", "Todas"]];
	return (
		<div className="space-y-3">
			<div className="flex flex-wrap items-center gap-2">
				{filtros.map(([k, t]) => (
					<button key={k || "todas"} onClick={() => setFiltro(k)} className={`rounded-full px-3 py-1 text-sm font-medium ring-1 ${filtro === k ? "bg-slate-900 text-white ring-slate-900" : "bg-white text-slate-600 ring-slate-200"}`}>{t}</button>
				))}
				<select value={tecnico} onChange={(e) => setTecnico(e.target.value)} className="rounded-lg border border-slate-300 px-2 py-1.5 text-sm">
					<option value="">Todos os técnicos</option>
					{tecnicos.map((t) => <option key={t.id} value={t.id}>{t.nome}</option>)}
				</select>
				<input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Buscar: nº, cliente, telefone, IMEI/placa, modelo" className="min-w-[14rem] flex-1 rounded-lg border border-slate-300 px-3 py-1.5 text-sm" />
			</div>
			{erro && <p className="rounded-xl bg-red-50 p-3 text-sm text-red-800">{erro}</p>}
			<div className="overflow-x-auto rounded-2xl bg-white shadow-sm ring-1 ring-slate-200">
				<table className="w-full text-sm">
					<thead className="bg-slate-50 text-left text-xs text-slate-500">
						<tr><th className="p-3">OS</th><th className="p-3">Cliente</th><th className="p-3">O que entrou</th><th className="p-3">Técnico</th><th className="p-3">Prazo</th><th className="p-3 text-right">Total</th><th className="p-3">Situação</th></tr>
					</thead>
					<tbody>
						{ordens.map((o) => (
							<tr key={o.id} onClick={() => onAbrir(o.id)} className="cursor-pointer border-t border-slate-100 hover:bg-slate-50">
								<td className="p-3 font-mono font-semibold">{o.numero}{o.prioridade === "URGENTE" && <span className="ml-1 rounded bg-red-100 px-1 text-[10px] font-bold text-red-700">URGENTE</span>}</td>
								<td className="p-3">{o.cliente_nome}<div className="text-xs text-slate-500">{o.cliente_fone ? telFmt(o.cliente_fone) : ""}</div></td>
								<td className="p-3">{objetoDe(o)}<div className="text-xs text-slate-500">{o.identificacao}</div></td>
								<td className="p-3">{o.tecnico_nome ?? <span className="text-slate-400">—</span>}</td>
								<td className={`p-3 ${atrasada(o) ? "font-semibold text-red-700" : ""}`}>{dataBr(o.prazo)}{atrasada(o) && " (atrasada)"}</td>
								<td className="p-3 text-right font-semibold">{o.total_cent ? brl(o.total_cent) : ""}</td>
								<td className="p-3"><span className={`rounded-full px-2 py-0.5 text-xs font-semibold ${COR[o.status]}`}>{NOME[o.status]}</span></td>
							</tr>
						))}
						{!ordens.length && <tr><td colSpan={7} className="p-6 text-center text-slate-500">Nenhuma OS aqui.</td></tr>}
					</tbody>
				</table>
			</div>
		</div>
	);
}

interface Form {
	customerId: string; objetoTipo: string; marca: string; modelo: string; identificacao: string; km: string; acessorios: string; estadoEntrada: string; senha: string;
	defeito: string; laudo: string; obsInterna: string; prioridade: "NORMAL" | "URGENTE"; prazo: string; tecnicoId: string; garantiaDias: string; orcamentoValidade: string;
}
const formVazio = (): Form => ({
	customerId: "", objetoTipo: "", marca: "", modelo: "", identificacao: "", km: "", acessorios: "", estadoEntrada: "", senha: "", defeito: "", laudo: "", obsInterna: "",
	prioridade: "NORMAL", prazo: "", tecnicoId: "", garantiaDias: "", orcamentoValidade: "",
});
const corpoForm = (f: Form, mudouSenha: boolean) => ({
	customerId: f.customerId, objetoTipo: f.objetoTipo, marca: f.marca, modelo: f.modelo, identificacao: f.identificacao, km: f.km ? Number(so(f.km)) : null,
	acessorios: f.acessorios, estadoEntrada: f.estadoEntrada, ...(mudouSenha ? { senha: f.senha } : {}), defeito: f.defeito, laudo: f.laudo, obsInterna: f.obsInterna,
	prioridade: f.prioridade, prazo: f.prazo || null, tecnicoId: f.tecnicoId || null, ...(f.garantiaDias ? { garantiaDias: Number(f.garantiaDias) } : {}),
	orcamentoValidade: f.orcamentoValidade || null,
});

function Ficha({ me, id, onFechar, onAbrir }: { me: Me; id: string | null; onFechar: () => void; onAbrir: (id: string) => void }) {
	const gerente = me.user.papel === "GERENTE";
	const [os, setOs] = useState<Os | null>(null);
	const [itens, setItens] = useState<Item[]>([]);
	const [desconto, setDesconto] = useState(0);
	const [eventos, setEventos] = useState<Evento[]>([]);
	const [f, setF] = useState<Form>(formVazio);
	const [mudouSenha, setMudouSenha] = useState(false);
	const [clientes, setClientes] = useState<Cliente[]>([]);
	const [tecnicos, setTecnicos] = useState<Tecnico[]>([]);
	const [servicos, setServicos] = useState<Servico[]>([]);
	const [produtos, setProdutos] = useState<Product[]>([]);
	const [disp, setDisp] = useState<{ reservas: Record<string, number>; estoque: Record<string, number> }>({ reservas: {}, estoque: {} });
	const [cfg, setCfg] = useState<Config | null>(null);
	const [erro, setErro] = useState("");
	const [aviso, setAviso] = useState("");
	const [ocupado, setOcupado] = useState(false);
	const [itensMudaram, setItensMudaram] = useState(false);
	const [dialogo, setDialogo] = useState<null | "aprovar" | "recusar" | "faturar" | "cancelar">(null);
	const [loja, setLoja] = useState<Record<string, string | null> | null>(null);

	const carregar = useCallback(async (osId: string) => {
		const r = await api<{ os: Os; itens: { tipo: Item["tipo"]; servico_id: string | null; product_id: string | null; descricao: string; qtd_milesimos: number; preco_cent: number; desconto_cent: number }[]; eventos: Evento[] }>(`/os/${osId}`);
		setOs(r.os);
		setItens(r.itens.map((i) => ({ tipo: i.tipo, servicoId: i.servico_id, productId: i.product_id, descricao: i.descricao, qtdMilesimos: i.qtd_milesimos, precoCent: i.preco_cent, descontoCent: i.desconto_cent })));
		setDesconto(r.os.desconto_cent);
		setEventos(r.eventos);
		setItensMudaram(false);
		setMudouSenha(false);
		const o = r.os;
		setF({
			customerId: o.customer_id, objetoTipo: o.objeto_tipo, marca: o.marca ?? "", modelo: o.modelo ?? "", identificacao: o.identificacao ?? "", km: o.km != null ? String(o.km) : "",
			acessorios: o.acessorios ?? "", estadoEntrada: o.estado_entrada ?? "", senha: "", defeito: o.defeito, laudo: o.laudo ?? "", obsInterna: o.obs_interna ?? "",
			prioridade: o.prioridade === "URGENTE" ? "URGENTE" : "NORMAL", prazo: o.prazo ?? "", tecnicoId: o.tecnico_id ?? "", garantiaDias: String(o.garantia_dias), orcamentoValidade: o.orcamento_validade ?? "",
		});
	}, []);

	useEffect(() => {
		Promise.all([
			api<{ clientes: Cliente[] }>("/clientes"), api<{ tecnicos: Tecnico[] }>("/os/tecnicos"), api<{ servicos: Servico[] }>("/os/servicos"),
			api<{ products: Product[] }>("/products"), api<typeof disp>("/os/reservas"), api<Config>("/os/config"), api<{ tenant: Record<string, string | null> }>("/tenant"),
		])
			.then(([c, t, s, p, d, g, l]) => {
				setClientes(c.clientes); setTecnicos(t.tecnicos); setServicos(s.servicos); setProdutos(p.products.filter((x) => x.ativo)); setDisp(d); setCfg(g); setLoja(l.tenant);
			})
			.catch((e) => setErro((e as Error).message));
		if (id) carregar(id).catch((e) => setErro((e as Error).message));
	}, [id, carregar]);

	const editavel = !os || (os.status !== "ENTREGUE" && os.status !== "CANCELADA");
	const servTotal = itens.filter((i) => i.tipo === "SERVICO").reduce((a, i) => a + valorItem(i), 0);
	const pecaTotal = itens.filter((i) => i.tipo === "PECA").reduce((a, i) => a + valorItem(i), 0);
	const total = servTotal + pecaTotal - desconto;
	const cliente = clientes.find((c) => c.id === f.customerId) ?? null;
	const nomeLoja = me.tenant.nome_fantasia || me.tenant.razao_social;
	const up = (x: Partial<Form>) => setF((v) => ({ ...v, ...x }));

	async function rodar(fn: () => Promise<void>) {
		setErro(""); setAviso(""); setOcupado(true);
		try { await fn(); } catch (e) { setErro((e as Error).message); } finally { setOcupado(false); }
	}
	async function salvar() {
		if (!os) {
			const r = await api<{ id: string; numero: number }>("/os", { body: corpoForm(f, true) });
			if (itens.length) await api(`/os/${r.id}/itens`, { method: "PUT", body: { itens, descontoCent: desconto } });
			onAbrir(r.id);
			return r.id;
		}
		await api(`/os/${os.id}`, { method: "PUT", body: corpoForm(f, mudouSenha) });
		if (itensMudaram) {
			const r = await api<{ precisaAprovar: boolean }>(`/os/${os.id}/itens`, { method: "PUT", body: { itens, descontoCent: desconto } });
			if (r.precisaAprovar) setAviso("O total aumentou depois da aprovação: registre a nova aprovação do cliente.");
		}
		await carregar(os.id);
		return os.id;
	}
	const status = async (s: Status) => rodar(async () => { await salvar(); await api(`/os/${os!.id}/status`, { body: { status: s } }); await carregar(os!.id); });

	const itensParaMsg = itens.map((i) => ({ descricao: i.descricao, valor: valorItem(i) }));
	const msgWhats = (tipo: "ORCAMENTO" | "PRONTA" | "LEMBRETE") => {
		if (!os) return;
		const nome = os.cliente_nome.split(/\s+/)[0];
		const obj = objetoDe(os);
		const texto = tipo === "ORCAMENTO"
			? `Olá, ${nome}! Aqui é da ${nomeLoja}.\nO orçamento da OS ${os.numero} (${obj}) ficou assim:\n${itensParaMsg.map((i) => `• ${i.descricao}: ${brl(i.valor)}`).join("\n")}${desconto ? `\nDesconto: ${brl(desconto)}` : ""}\n*Total: ${brl(total)}*${os.orcamento_validade ? `\nOrçamento válido até ${dataBr(os.orcamento_validade)}.` : ""}\nPodemos fazer o serviço? Responda SIM para aprovar.`
			: tipo === "PRONTA"
				? `Olá, ${nome}! Aqui é da ${nomeLoja}.\nSeu ${obj} (OS ${os.numero}) está pronto para retirar. Total: ${brl(total)}.\nEstamos te esperando!`
				: `Olá, ${nome}! Aqui é da ${nomeLoja}.\nLembrete: seu ${obj} (OS ${os.numero}) está pronto e aguardando retirada${diasPronta(os) > 0 ? ` há ${diasPronta(os)} dia(s)` : ""}. Total: ${brl(total)}.\nPodemos te esperar hoje?`;
		zap(os.cliente_fone, texto);
		const evento = { ORCAMENTO: "Orçamento enviado pelo WhatsApp", PRONTA: "Aviso de pronto enviado pelo WhatsApp", LEMBRETE: `Lembrete de retirada enviado pelo WhatsApp (pronta há ${diasPronta(os)} dia(s))` }[tipo];
		api(`/os/${os.id}/evento`, { body: { texto: evento } }).then(() => carregar(os.id)).catch(() => {});
	};

	return (
		<div className="h-full overflow-auto bg-slate-100">
			<div className="mx-auto max-w-5xl space-y-4 p-3 pb-24 sm:p-4 sm:pb-24">
				<div className="flex flex-wrap items-center gap-3">
					<button onClick={onFechar} className="text-sm font-semibold text-slate-600">← Voltar</button>
					<h1 className="text-xl font-bold">{os ? `OS ${os.numero}` : "Nova OS"}</h1>
					{os && <span className={`rounded-full px-2 py-0.5 text-xs font-semibold ${COR[os.status]}`}>{NOME[os.status]}</span>}
					{os?.aprovado_em && <span className="text-xs text-slate-500">aprovada por {os.aprovado_por} em {dataHora(os.aprovado_em)}</span>}
				</div>
				{erro && <p className="whitespace-pre-line rounded-xl bg-red-50 p-3 text-sm text-red-800">{erro}</p>}
				{aviso && <p className="whitespace-pre-line rounded-xl bg-emerald-50 p-3 text-sm text-emerald-800">{aviso}</p>}

				{os && (
					<div className="flex flex-wrap gap-2 rounded-2xl bg-white p-3 shadow-sm ring-1 ring-slate-200">
						{os.proximos.filter((s) => BOTAO[s]).map((s) => (
							<button key={s} disabled={ocupado} onClick={() => status(s)} className={`${btn} ${s === "PRONTA" ? "bg-emerald-600 text-white" : "bg-slate-900 text-white"}`}>{BOTAO[s]}</button>
						))}
						{["ABERTA", "DIAGNOSTICO", "ORCAMENTO"].includes(os.status) && <button disabled={ocupado || !itens.length} onClick={() => setDialogo("aprovar")} className={`${btn} bg-indigo-600 text-white`}>Cliente aprovou</button>}
						{["ABERTA", "DIAGNOSTICO", "ORCAMENTO"].includes(os.status) && <button disabled={ocupado} onClick={() => setDialogo("recusar")} className={`${btn} bg-rose-50 text-rose-700`}>Cliente recusou</button>}
						{(os.status === "PRONTA" || os.status === "RECUSADA") && <button disabled={ocupado} onClick={() => rodar(async () => { await salvar(); setDialogo("faturar"); })} className={`${btn} bg-emerald-600 text-white`}>Entregar e receber</button>}
						{itens.length > 0 && editavel && <button onClick={() => msgWhats("ORCAMENTO")} className={`${btn} bg-green-50 text-green-800`}>WhatsApp: orçamento</button>}
						{os.status === "PRONTA" && <button onClick={() => msgWhats("PRONTA")} className={`${btn} bg-green-50 text-green-800`}>WhatsApp: está pronto</button>}
						{os.status === "PRONTA" && (
							<button onClick={() => msgWhats("LEMBRETE")} title="Para quando o cliente ainda não veio buscar" className={`${btn} bg-green-50 text-green-800`}>
								WhatsApp: lembrete de retirada{diasPronta(os) > 0 ? ` (pronta há ${diasPronta(os)} dia${diasPronta(os) > 1 ? "s" : ""})` : ""}
							</button>
						)}
						<span className="ml-auto flex flex-wrap gap-2">
							<button onClick={() => imprimir("ENTRADA", os, itens, desconto, cfg, loja)} className={`${btn} bg-slate-100`}>Imprimir entrada</button>
							{itens.length > 0 && <button onClick={() => imprimir("ORCAMENTO", os, itens, desconto, cfg, loja)} className={`${btn} bg-slate-100`}>Imprimir orçamento</button>}
							{os.status === "ENTREGUE" && <button onClick={() => imprimir("ENTREGA", os, itens, desconto, cfg, loja)} className={`${btn} bg-slate-100`}>Imprimir entrega</button>}
							{gerente && editavel && <button onClick={() => setDialogo("cancelar")} className={`${btn} text-red-700`}>Cancelar OS</button>}
						</span>
					</div>
				)}
				{os?.status === "ENTREGUE" && (
					<p className="rounded-xl bg-slate-50 p-3 text-sm text-slate-700 ring-1 ring-slate-200">
						Entregue em {dataHora(os.entregue_em!)}. A venda está em Caixa › Últimas vendas.
						{os.nfse_id && " A NFS-e da mão de obra está em rascunho em Notas › NFS-e."}
						{os.nfe_id && <> A NF-e das peças está em rascunho: <button onClick={() => window.dispatchEvent(new CustomEvent("abrir-nfe", { detail: os.nfe_id }))} className="font-semibold underline">abrir NF-e</button>.</>}
					</p>
				)}
				{os?.status === "CANCELADA" && <p className="rounded-xl bg-slate-50 p-3 text-sm">Cancelada: {os.cancel_motivo}</p>}

				<section className="space-y-3 rounded-2xl bg-white p-4 shadow-sm ring-1 ring-slate-200">
					<h2 className="font-semibold">Cliente</h2>
					<EscolhaCliente clientes={clientes} valor={cliente} desabilitado={!editavel} onEscolher={(c) => up({ customerId: c.id })} onNovo={(c) => { setClientes((l) => [...l, c]); up({ customerId: c.id }); }} />
				</section>

				<section className="space-y-3 rounded-2xl bg-white p-4 shadow-sm ring-1 ring-slate-200">
					<h2 className="font-semibold">O que entrou</h2>
					<fieldset disabled={!editavel} className="grid gap-3 sm:grid-cols-6">
						<label className="text-sm sm:col-span-2">Tipo<input value={f.objetoTipo} onChange={(e) => up({ objetoTipo: e.target.value })} list="tipos-os" className={inp} placeholder="Celular, notebook, carro…" />
							<datalist id="tipos-os">{(cfg?.tipos ?? []).map((t) => <option key={t} value={t} />)}</datalist>
						</label>
						<label className="text-sm sm:col-span-2">Marca<input value={f.marca} onChange={(e) => up({ marca: e.target.value })} className={inp} /></label>
						<label className="text-sm sm:col-span-2">Modelo<input value={f.modelo} onChange={(e) => up({ modelo: e.target.value })} className={inp} /></label>
						<label className="text-sm sm:col-span-3">Nº de série / IMEI / placa<input value={f.identificacao} onChange={(e) => up({ identificacao: e.target.value })} className={inp} /></label>
						<label className="text-sm">Km<input value={f.km} inputMode="numeric" onChange={(e) => up({ km: so(e.target.value) })} className={inp} placeholder="veículo" /></label>
						<label className="text-sm sm:col-span-2">Senha / padrão de desbloqueio
							<input value={f.senha} onChange={(e) => (up({ senha: e.target.value }), setMudouSenha(true))} type="password" autoComplete="new-password" className={inp} placeholder={os?.tem_senha ? "•••• (guardada)" : "opcional"} />
							{os?.tem_senha && <button type="button" onClick={() => api<{ senha: string }>(`/os/${os.id}/senha`).then((r) => alert(`Senha: ${r.senha}`))} className="text-xs font-semibold text-sky-800 underline">Ver senha</button>}
						</label>
						<label className="text-sm sm:col-span-3">Acessórios deixados<input value={f.acessorios} onChange={(e) => up({ acessorios: e.target.value })} className={inp} placeholder="Carregador, capinha, chip…" /></label>
						<label className="text-sm sm:col-span-3">Estado na entrada<input value={f.estadoEntrada} onChange={(e) => up({ estadoEntrada: e.target.value })} className={inp} placeholder="Riscos, trincas, amassados…" /></label>
						<label className="text-sm sm:col-span-6">Defeito relatado pelo cliente<textarea value={f.defeito} rows={2} onChange={(e) => up({ defeito: e.target.value })} className={inp} /></label>
						<label className="text-sm sm:col-span-2">Técnico
							<select value={f.tecnicoId} onChange={(e) => up({ tecnicoId: e.target.value })} className={inp}>
								<option value="">—</option>
								{tecnicos.map((t) => <option key={t.id} value={t.id}>{t.nome}</option>)}
							</select>
						</label>
						<label className="text-sm">Prazo<input type="date" value={f.prazo} onChange={(e) => up({ prazo: e.target.value })} className={inp} /></label>
						<label className="text-sm">Prioridade
							<select value={f.prioridade} onChange={(e) => up({ prioridade: e.target.value as Form["prioridade"] })} className={inp}><option value="NORMAL">Normal</option><option value="URGENTE">Urgente</option></select>
						</label>
						<label className="text-sm">Garantia (dias)<input value={f.garantiaDias} inputMode="numeric" onChange={(e) => up({ garantiaDias: so(e.target.value) })} className={inp} placeholder={String(cfg?.garantiaDias ?? 90)} /></label>
						<label className="text-sm">Orçamento vale até<input type="date" value={f.orcamentoValidade} onChange={(e) => up({ orcamentoValidade: e.target.value })} className={inp} /></label>
					</fieldset>
				</section>

				<Orcamento itens={itens} desconto={desconto} editavel={editavel} gerente={gerente} servicos={servicos} produtos={produtos} disp={disp}
					onItens={(l) => (setItens(l), setItensMudaram(true))} onDesconto={(d) => (setDesconto(d), setItensMudaram(true))}
					onServicoNovo={(s) => setServicos((l) => [...l, s])} servTotal={servTotal} pecaTotal={pecaTotal} total={total} limite={me.user.limiteDescontoPct} />

				<section className="space-y-3 rounded-2xl bg-white p-4 shadow-sm ring-1 ring-slate-200">
					<h2 className="font-semibold">Laudo técnico</h2>
					<fieldset disabled={!editavel} className="grid gap-3">
						<label className="text-sm">O que foi feito (vai no comprovante de entrega e na NFS-e)<textarea value={f.laudo} rows={3} onChange={(e) => up({ laudo: e.target.value })} className={inp} /></label>
						<label className="text-sm">Observação interna (não sai impressa)<textarea value={f.obsInterna} rows={2} onChange={(e) => up({ obsInterna: e.target.value })} className={inp} /></label>
					</fieldset>
				</section>

				{os && eventos.length > 0 && (
					<section className="rounded-2xl bg-white p-4 shadow-sm ring-1 ring-slate-200">
						<h2 className="mb-2 font-semibold">Histórico</h2>
						<ol className="space-y-1 text-sm">
							{eventos.map((e, k) => (
								<li key={k} className="flex gap-2"><span className="w-24 shrink-0 text-slate-500">{dataHora(e.criado_em)}</span>
									<span>{e.status_para && e.status_para !== e.status_de ? <b>{NOME[e.status_para as Status]}</b> : null}{e.status_para && e.texto ? " · " : ""}{e.texto}<span className="text-slate-400"> — {e.user_nome}</span></span></li>
							))}
						</ol>
					</section>
				)}
			</div>

			{editavel && (
				<div className="fixed inset-x-0 bottom-0 z-20 border-t border-slate-200 bg-white/95 p-3">
					<div className="mx-auto flex max-w-5xl items-center gap-3">
						<p className="text-lg font-bold">Total {brl(total)}</p>
						<button disabled={ocupado} onClick={() => rodar(async () => { await salvar(); setAviso(os ? "OS salva." : "OS aberta."); })} className={`${btn} ml-auto bg-emerald-600 text-white`}>
							{ocupado ? "Salvando…" : os ? "Salvar" : "Abrir OS"}
						</button>
					</div>
				</div>
			)}

			{dialogo === "aprovar" && os && <Aprovar os={os} total={total} onFechar={() => setDialogo(null)} onFeito={() => rodar(async () => { setDialogo(null); await carregar(os.id); setAviso("Aprovação registrada: as peças ficaram reservadas."); })} salvar={salvar} />}
			{dialogo === "recusar" && os && <Recusar os={os} onFechar={() => setDialogo(null)} onFeito={() => rodar(async () => { setDialogo(null); await carregar(os.id); })} />}
			{dialogo === "cancelar" && os && <Cancelar os={os} onFechar={() => setDialogo(null)} onFeito={() => rodar(async () => { setDialogo(null); await carregar(os.id); })} />}
			{dialogo === "faturar" && os && cfg && (
				<Faturar os={os} total={total} temPecas={pecaTotal > 0} temServicos={servTotal > 0} gerente={gerente} temNotas={cfg.modulos.includes("NOTAS")}
					onFechar={() => setDialogo(null)}
					onFeito={(avisos) => rodar(async () => {
						setDialogo(null);
						await carregar(os.id);
						setAviso(["OS entregue e recebida.", ...avisos].join("\n"));
					})} />
			)}
		</div>
	);
}

function EscolhaCliente({ clientes, valor, desabilitado, onEscolher, onNovo }: { clientes: Cliente[]; valor: Cliente | null; desabilitado: boolean; onEscolher: (c: Cliente) => void; onNovo: (c: Cliente) => void }) {
	const [busca, setBusca] = useState("");
	const [novo, setNovo] = useState<{ nome: string; telefone: string; documento: string } | null>(null);
	const [erro, setErro] = useState("");
	const achados = useMemo(() => (busca.trim().length >= 2 ? filtrarClientes(clientes.filter((c) => c.ativo), busca).slice(0, 8) : []), [busca, clientes]);
	if (valor && !busca && !novo) {
		return (
			<div className="flex flex-wrap items-center gap-3 text-sm">
				<p><b>{valor.nome}</b>{valor.telefone && <> · {telFmt(valor.telefone)}</>}{valor.documento && <> · {valor.documento}</>}</p>
				{!desabilitado && <button onClick={() => setBusca(" ")} className="text-xs font-semibold text-sky-800 underline">trocar</button>}
				{!valor.telefone && <span className="text-xs text-amber-700">sem telefone: os avisos pelo WhatsApp não vão funcionar</span>}
			</div>
		);
	}
	if (novo) {
		return (
			<div className="grid gap-2 sm:grid-cols-4">
				<input value={novo.nome} onChange={(e) => setNovo({ ...novo, nome: e.target.value })} placeholder="Nome" className={`${inp} sm:col-span-2`} />
				<input value={novo.telefone} onChange={(e) => setNovo({ ...novo, telefone: e.target.value })} placeholder="WhatsApp com DDD" inputMode="tel" className={inp} />
				<input value={novo.documento} onChange={(e) => setNovo({ ...novo, documento: e.target.value })} placeholder="CPF/CNPJ (opcional)" className={inp} />
				<div className="flex gap-2 sm:col-span-4">
					<button onClick={async () => {
						setErro("");
						try {
							const r = await api<{ cliente: Cliente }>("/clientes", { body: { nome: novo.nome, telefone: so(novo.telefone) || null, documento: so(novo.documento) || null } });
							onNovo(r.cliente); setNovo(null); setBusca("");
						} catch (e) { setErro((e as Error).message); }
					}} className={`${btn} bg-slate-900 text-white`}>Cadastrar cliente</button>
					<button onClick={() => setNovo(null)} className={`${btn} bg-slate-100`}>Voltar</button>
				</div>
				{erro && <p className="text-sm text-red-700 sm:col-span-4">{erro}</p>}
			</div>
		);
	}
	return (
		<div className="relative">
			<input autoFocus value={busca.trimStart()} onChange={(e) => setBusca(e.target.value)} placeholder="Buscar cliente por nome, telefone ou CPF…" className={inp} />
			<div className="mt-1 flex flex-wrap gap-1">
				{achados.map((c) => (
					<button key={c.id} onClick={() => { onEscolher(c); setBusca(""); }} className="rounded-lg bg-slate-50 px-3 py-1.5 text-left text-sm ring-1 ring-slate-200 hover:bg-slate-100">
						{c.nome}<span className="block text-xs text-slate-500">{c.telefone ? telFmt(c.telefone) : c.documento}</span>
					</button>
				))}
				<button onClick={() => setNovo({ nome: busca.trim(), telefone: "", documento: "" })} className="rounded-lg px-3 py-1.5 text-sm font-semibold text-emerald-700 ring-1 ring-emerald-200">+ Novo cliente</button>
			</div>
		</div>
	);
}

function Orcamento(p: {
	itens: Item[]; desconto: number; editavel: boolean; gerente: boolean; servicos: Servico[]; produtos: Product[]; disp: { reservas: Record<string, number>; estoque: Record<string, number> };
	onItens: (l: Item[]) => void; onDesconto: (d: number) => void; onServicoNovo: (s: Servico) => void; servTotal: number; pecaTotal: number; total: number; limite: number;
}) {
	const [buscaPeca, setBuscaPeca] = useState("");
	const [novoServ, setNovoServ] = useState<{ descricao: string; valor: number } | null>(null);
	const pecas = useMemo(() => {
		const t = buscaPeca.trim().toLowerCase();
		if (t.length < 2) return [];
		return p.produtos.filter((x) => x.descricao.toLowerCase().includes(t) || x.codigo === buscaPeca.trim() || x.ean === buscaPeca.trim()).slice(0, 8);
	}, [buscaPeca, p.produtos]);
	const livre = (id: string) => (p.disp.estoque[id] == null ? null : (p.disp.estoque[id] - (p.disp.reservas[id] ?? 0)) / 1000);
	const muda = (k: number, x: Partial<Item>) => p.onItens(p.itens.map((i, n) => (n === k ? { ...i, ...x } : i)));
	return (
		<section className="space-y-3 rounded-2xl bg-white p-4 shadow-sm ring-1 ring-slate-200">
			<h2 className="font-semibold">Orçamento</h2>
			<div className="overflow-x-auto">
				<table className="w-full text-sm">
					<thead className="text-left text-xs text-slate-500"><tr><th className="py-1">Item</th><th className="w-20">Qtd</th><th className="w-28">Preço</th><th className="w-28">Desconto</th><th className="w-28 text-right">Total</th><th className="w-8" /></tr></thead>
					<tbody>
						{p.itens.map((i, k) => (
							<tr key={k} className="border-t border-slate-100">
								<td className="py-1 pr-2"><span className={`mr-1 rounded px-1 text-[10px] font-bold ${i.tipo === "PECA" ? "bg-amber-100 text-amber-800" : "bg-sky-100 text-sky-800"}`}>{i.tipo === "PECA" ? "PEÇA" : "SERVIÇO"}</span>
									{p.editavel ? <input value={i.descricao} onChange={(e) => muda(k, { descricao: e.target.value })} className="rounded border border-slate-200 px-2 py-1 text-sm" /> : i.descricao}</td>
								<td><input disabled={!p.editavel} value={String(i.qtdMilesimos / 1000).replace(".", ",")} inputMode="decimal" onChange={(e) => { const q = Math.round(Number(e.target.value.replace(",", ".")) * 1000); if (q > 0) muda(k, { qtdMilesimos: q }); }} className="w-16 rounded border border-slate-200 px-2 py-1" /></td>
								<td>{p.editavel ? <CampoValor valor={i.precoCent} onChange={(c) => muda(k, { precoCent: c })} className="w-24 rounded border border-slate-200 px-2 py-1" /> : brl(i.precoCent)}</td>
								<td>{p.editavel ? <CampoValor valor={i.descontoCent} onChange={(c) => muda(k, { descontoCent: c })} className="w-24 rounded border border-slate-200 px-2 py-1" /> : brl(i.descontoCent)}</td>
								<td className="text-right font-medium">{brl(valorItem(i))}</td>
								<td className="text-right">{p.editavel && <button onClick={() => p.onItens(p.itens.filter((_, n) => n !== k))} className="text-red-600" title="Tirar">✕</button>}</td>
							</tr>
						))}
						{!p.itens.length && <tr><td colSpan={6} className="py-3 text-slate-500">Adicione os serviços (mão de obra) e as peças abaixo.</td></tr>}
					</tbody>
				</table>
			</div>
			{p.editavel && (
				<div className="grid gap-3 sm:grid-cols-2">
					<div className="space-y-1">
						<label className="text-xs font-semibold text-slate-500">+ Serviço</label>
						<select value="" onChange={(e) => {
							const s = p.servicos.find((x) => x.id === e.target.value);
							if (e.target.value === "__novo") return setNovoServ({ descricao: "", valor: 0 });
							if (s) p.onItens([...p.itens, { tipo: "SERVICO", servicoId: s.id, descricao: s.descricao, qtdMilesimos: 1000, precoCent: s.valor_cent ?? 0, descontoCent: 0 }]);
						}} className={inp}>
							<option value="">Escolha o serviço…</option>
							{p.servicos.map((s) => <option key={s.id} value={s.id}>{s.descricao}{s.valor_cent ? ` — ${brl(s.valor_cent)}` : ""}</option>)}
							{p.gerente && <option value="__novo">+ Cadastrar novo serviço…</option>}
						</select>
						{novoServ && (
							<div className="flex gap-2">
								<input value={novoServ.descricao} onChange={(e) => setNovoServ({ ...novoServ, descricao: e.target.value })} placeholder="Ex.: Troca de tela" className={inp} />
								<CampoValor valor={novoServ.valor} onChange={(c) => setNovoServ({ ...novoServ, valor: c })} className="w-28 rounded-lg border border-slate-300 px-2 py-2 text-sm" />
								<button onClick={async () => {
									const r = await api<{ id: string }>("/os/servicos", { body: { descricao: novoServ.descricao, valorCent: novoServ.valor || null } });
									const s = { id: r.id, descricao: novoServ.descricao, ctrib_nac: "", valor_cent: novoServ.valor || null };
									p.onServicoNovo(s);
									p.onItens([...p.itens, { tipo: "SERVICO", servicoId: s.id, descricao: s.descricao, qtdMilesimos: 1000, precoCent: novoServ.valor, descontoCent: 0 }]);
									setNovoServ(null);
								}} className={`${btn} bg-slate-900 text-white`}>Ok</button>
							</div>
						)}
						{!p.servicos.length && !novoServ && <p className="text-xs text-slate-500">Sem serviço cadastrado: {p.gerente ? "use “+ Cadastrar novo serviço”." : "peça ao gerente para cadastrar."}</p>}
					</div>
					<div className="relative space-y-1">
						<label className="text-xs font-semibold text-slate-500">+ Peça (do estoque)</label>
						<input value={buscaPeca} onChange={(e) => setBuscaPeca(e.target.value)} placeholder="Buscar produto por nome ou código…" className={inp} />
						{pecas.length > 0 && (
							<ul className="absolute z-10 mt-1 w-full overflow-hidden rounded-lg bg-white shadow-lg ring-1 ring-slate-200">
								{pecas.map((x) => {
									const l = livre(x.id);
									return (
										<li key={x.id}><button onClick={() => { p.onItens([...p.itens, { tipo: "PECA", productId: x.id, descricao: x.descricao, qtdMilesimos: 1000, precoCent: x.preco_cent, descontoCent: 0 }]); setBuscaPeca(""); }}
											className="flex w-full justify-between px-3 py-2 text-left text-sm hover:bg-slate-50">
											<span>{x.descricao}<span className={`block text-xs ${l !== null && l <= 0 ? "text-red-600" : "text-slate-500"}`}>{l === null ? "sem controle de estoque" : `disponível: ${String(l).replace(".", ",")} ${x.unidade}`}</span></span>
											<span className="font-medium">{brl(x.preco_cent)}</span>
										</button></li>
									);
								})}
							</ul>
						)}
					</div>
				</div>
			)}
			<div className="flex flex-wrap items-center justify-end gap-x-6 gap-y-1 border-t border-slate-100 pt-2 text-sm">
				<span>Serviços {brl(p.servTotal)}</span>
				<span>Peças {brl(p.pecaTotal)}</span>
				<label className="flex items-center gap-2">Desconto geral {p.editavel ? <CampoValor valor={p.desconto} onChange={p.onDesconto} className="w-24 rounded border border-slate-200 px-2 py-1" /> : brl(p.desconto)}</label>
				<span className="text-base font-bold">Total {brl(p.total)}</span>
			</div>
			{p.editavel && <p className="text-right text-xs text-slate-400">Seu limite de desconto: {p.limite}%</p>}
		</section>
	);
}

function Modal({ titulo, children, onFechar }: { titulo: string; children: React.ReactNode; onFechar: () => void }) {
	return (
		<div className="fixed inset-0 z-50 grid place-items-center bg-black/40 p-3" onMouseDown={(e) => e.target === e.currentTarget && onFechar()}>
			<div className="max-h-[90vh] w-full max-w-lg space-y-3 overflow-auto rounded-2xl bg-white p-5 shadow-xl">
				<div className="flex items-center"><h2 className="text-lg font-bold">{titulo}</h2><button onClick={onFechar} className="ml-auto text-slate-400">✕</button></div>
				{children}
			</div>
		</div>
	);
}

function Aprovar({ os, total, onFechar, onFeito, salvar }: { os: Os; total: number; onFechar: () => void; onFeito: () => void; salvar: () => Promise<string> }) {
	const [por, setPor] = useState(os.cliente_nome);
	const [forma, setForma] = useState("BALCAO");
	const [erro, setErro] = useState("");
	return (
		<Modal titulo={`Cliente aprovou: ${brl(total)}`} onFechar={onFechar}>
			<label className="block text-sm">Quem aprovou<input value={por} onChange={(e) => setPor(e.target.value)} className={inp} /></label>
			<label className="block text-sm">Como
				<select value={forma} onChange={(e) => setForma(e.target.value)} className={inp}><option value="BALCAO">No balcão</option><option value="TELEFONE">Por telefone</option><option value="WHATSAPP">Pelo WhatsApp</option></select>
			</label>
			<p className="text-xs text-slate-500">As peças do orçamento ficam reservadas no estoque até a entrega.</p>
			{erro && <p className="text-sm text-red-700">{erro}</p>}
			<button onClick={async () => { try { await salvar(); await api(`/os/${os.id}/aprovar`, { body: { por, forma } }); onFeito(); } catch (e) { setErro((e as Error).message); } }} className={`${btn} w-full bg-indigo-600 text-white`}>Registrar aprovação</button>
		</Modal>
	);
}

function Recusar({ os, onFechar, onFeito }: { os: Os; onFechar: () => void; onFeito: () => void }) {
	const [motivo, setMotivo] = useState("");
	const [erro, setErro] = useState("");
	return (
		<Modal titulo="Cliente recusou o orçamento" onFechar={onFechar}>
			<input value={motivo} onChange={(e) => setMotivo(e.target.value)} placeholder="Motivo (opcional): achou caro, vai pensar…" className={inp} />
			<p className="text-xs text-slate-500">Na devolução, use “Entregar e receber”. Para cobrar uma taxa de diagnóstico, deixe só ela no orçamento antes de entregar.</p>
			{erro && <p className="text-sm text-red-700">{erro}</p>}
			<button onClick={async () => { try { await api(`/os/${os.id}/recusar`, { body: { motivo } }); onFeito(); } catch (e) { setErro((e as Error).message); } }} className={`${btn} w-full bg-rose-600 text-white`}>Registrar recusa</button>
		</Modal>
	);
}

function Cancelar({ os, onFechar, onFeito }: { os: Os; onFechar: () => void; onFeito: () => void }) {
	const [motivo, setMotivo] = useState("");
	const [erro, setErro] = useState("");
	return (
		<Modal titulo={`Cancelar a OS ${os.numero}`} onFechar={onFechar}>
			<input value={motivo} onChange={(e) => setMotivo(e.target.value)} placeholder="Motivo" className={inp} />
			{erro && <p className="text-sm text-red-700">{erro}</p>}
			<button onClick={async () => { try { await api(`/os/${os.id}/cancelar`, { body: { motivo } }); onFeito(); } catch (e) { setErro((e as Error).message); } }} className={`${btn} w-full bg-red-600 text-white`}>Cancelar OS</button>
		</Modal>
	);
}

function Faturar({ os, total, temPecas, temServicos, gerente, temNotas, onFechar, onFeito }: {
	os: Os; total: number; temPecas: boolean; temServicos: boolean; gerente: boolean; temNotas: boolean; onFechar: () => void; onFeito: (avisos: string[]) => void;
}) {
	const [pags, setPags] = useState<{ forma: keyof typeof FORMAS; valorCent: number }[]>([{ forma: "PIX", valorCent: total }]);
	const [docPecas, setDocPecas] = useState<"NENHUM" | "NFCE" | "NFE">("NENHUM");
	const [gerarNfse, setGerarNfse] = useState(temNotas && gerente && temServicos);
	const [recebidoPor, setRecebidoPor] = useState(os.cliente_nome);
	const [erro, setErro] = useState("");
	const [ocupado, setOcupado] = useState(false);
	const soma = pags.reduce((a, p) => a + p.valorCent, 0);
	const dinheiro = pags.filter((p) => p.forma === "DINHEIRO").reduce((a, p) => a + p.valorCent, 0);
	const troco = Math.max(soma - total, 0);
	const fecha = soma === total || (troco > 0 && dinheiro >= troco);
	async function confirmar() {
		setErro("");
		setOcupado(true);
		try {
			// o troco sai do dinheiro
			let resta = troco;
			const pagamentos = pags.filter((p) => p.valorCent > 0).map((p) => {
				const t = p.forma === "DINHEIRO" ? Math.min(resta, p.valorCent) : 0;
				resta -= t;
				return { forma: p.forma, valorCent: p.valorCent, trocoCent: t };
			});
			const r = await api<{ ok: boolean; avisos?: string[]; erro?: string }>(`/os/${os.id}/faturar`, { body: { pagamentos, docPecas, gerarNfse: gerarNfse && temServicos, recebidoPor } });
			if (r.ok === false) throw new Error(r.erro ?? "Não foi possível entregar");
			onFeito(r.avisos ?? []);
		} catch (e) {
			setErro((e as Error).message);
		} finally {
			setOcupado(false);
		}
	}
	return (
		<Modal titulo={`Entregar a OS ${os.numero}`} onFechar={onFechar}>
			<p className="text-2xl font-bold">{brl(total)}</p>
			{total > 0 && (
				<div className="space-y-2">
					{pags.map((p, k) => (
						<div key={k} className="flex gap-2">
							<select value={p.forma} onChange={(e) => setPags(pags.map((x, n) => (n === k ? { ...x, forma: e.target.value as keyof typeof FORMAS } : x)))} className={inp}>
								{Object.entries(FORMAS).map(([f, t]) => <option key={f} value={f}>{t}</option>)}
							</select>
							<CampoValor valor={p.valorCent} onChange={(c) => setPags(pags.map((x, n) => (n === k ? { ...x, valorCent: c } : x)))} className="w-32 rounded-lg border border-slate-300 px-3 py-2 text-sm" />
							{pags.length > 1 && <button onClick={() => setPags(pags.filter((_, n) => n !== k))} className="text-red-600">✕</button>}
						</div>
					))}
					<button onClick={() => setPags([...pags, { forma: "DINHEIRO", valorCent: Math.max(total - soma, 0) }])} className="text-sm font-semibold text-sky-800">+ outra forma de pagamento</button>
					{troco > 0 && dinheiro >= troco && <p className="text-sm font-semibold text-emerald-700">Troco: {brl(troco)}</p>}
					{!fecha && <p className="text-sm text-amber-700">{soma < total ? `Faltam ${brl(total - soma)}` : "Troco só em dinheiro"}</p>}
					{pags.some((p) => p.forma === "FIADO") && <p className="text-xs text-slate-500">O fiado vai para a conta do cliente (e para Contas a receber, se a loja usa o Financeiro).</p>}
				</div>
			)}
			{temPecas && (
				<div className="space-y-1 text-sm">
					<p className="font-semibold">Nota das peças</p>
					<label className="flex items-center gap-2"><input type="radio" checked={docPecas === "NENHUM"} onChange={() => setDocPecas("NENHUM")} />Sem nota (venda gerencial)</label>
					<label className="flex items-center gap-2"><input type="radio" checked={docPecas === "NFCE"} onChange={() => setDocPecas("NFCE")} />NFC-e (cupom fiscal) {os.cliente_doc ? "com o CPF/CNPJ do cliente" : ""}</label>
					{temNotas && gerente && <label className="flex items-center gap-2"><input type="radio" checked={docPecas === "NFE"} onChange={() => setDocPecas("NFE")} />NF-e (empresa) — fica em rascunho para conferir</label>}
				</div>
			)}
			{temServicos && temNotas && gerente && (
				<label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={gerarNfse} onChange={(e) => setGerarNfse(e.target.checked)} />Preparar a NFS-e da mão de obra (fica em rascunho em Notas › NFS-e)</label>
			)}
			<label className="block text-sm">Quem retirou<input value={recebidoPor} onChange={(e) => setRecebidoPor(e.target.value)} className={inp} /></label>
			{erro && <p className="whitespace-pre-line text-sm text-red-700">{erro}</p>}
			<button disabled={ocupado || (total > 0 && !fecha)} onClick={confirmar} className={`${btn} w-full bg-emerald-600 text-white`}>{ocupado ? "Registrando…" : "Confirmar entrega"}</button>
		</Modal>
	);
}

function Relatorio() {
	const hoje = hojeBr();
	const [de, setDe] = useState(hoje.slice(0, 8) + "01");
	const [ate, setAte] = useState(hoje);
	const [r, setR] = useState<{
		entregues: number; servicosCent: number; pecasCent: number; totalCent: number; ticketMedioCent: number; diasMedios: number | null;
		tecnicos: { tecnico: string; qtd: number; servicos: number; total: number }[]; pecas: { descricao: string; qtd: number; total: number }[]; situacoes: { status: Status; qtd: number }[];
	} | null>(null);
	useEffect(() => {
		api<NonNullable<typeof r>>(`/os/relatorio?de=${de}&ate=${ate}`).then(setR).catch(() => {});
	}, [de, ate]);
	const card = "rounded-2xl bg-white p-4 shadow-sm ring-1 ring-slate-200";
	return (
		<div className="space-y-3">
			<div className="flex flex-wrap items-center gap-2 text-sm">De <input type="date" value={de} onChange={(e) => setDe(e.target.value)} className="rounded-lg border border-slate-300 px-2 py-1" /> até <input type="date" value={ate} onChange={(e) => setAte(e.target.value)} className="rounded-lg border border-slate-300 px-2 py-1" /></div>
			{r && (
				<>
					<div className="grid gap-3 sm:grid-cols-4">
						<div className={card}><p className="text-xs text-slate-500">OS entregues</p><p className="text-2xl font-bold">{r.entregues}</p></div>
						<div className={card}><p className="text-xs text-slate-500">Faturado</p><p className="text-2xl font-bold">{brl(r.totalCent)}</p><p className="text-xs text-slate-500">serviços {brl(r.servicosCent)} · peças {brl(r.pecasCent)}</p></div>
						<div className={card}><p className="text-xs text-slate-500">Ticket médio</p><p className="text-2xl font-bold">{brl(r.ticketMedioCent)}</p></div>
						<div className={card}><p className="text-xs text-slate-500">Tempo médio (entrada → entrega)</p><p className="text-2xl font-bold">{r.diasMedios == null ? "—" : `${String(r.diasMedios).replace(".", ",")} dia(s)`}</p></div>
					</div>
					<div className="grid gap-3 sm:grid-cols-2">
						<div className={card}>
							<h3 className="mb-2 font-semibold">Por técnico</h3>
							<table className="w-full text-sm"><tbody>{r.tecnicos.map((t) => <tr key={t.tecnico} className="border-t border-slate-100"><td className="py-1">{t.tecnico}</td><td className="text-right">{t.qtd} OS</td><td className="text-right">{brl(t.servicos)} serv.</td><td className="text-right font-medium">{brl(t.total)}</td></tr>)}</tbody></table>
							{!r.tecnicos.length && <p className="text-sm text-slate-500">Nada no período.</p>}
						</div>
						<div className={card}>
							<h3 className="mb-2 font-semibold">Peças mais usadas</h3>
							<table className="w-full text-sm"><tbody>{r.pecas.map((p) => <tr key={p.descricao} className="border-t border-slate-100"><td className="py-1">{p.descricao}</td><td className="text-right">{String(p.qtd / 1000).replace(".", ",")}</td><td className="text-right font-medium">{brl(p.total)}</td></tr>)}</tbody></table>
							{!r.pecas.length && <p className="text-sm text-slate-500">Nada no período.</p>}
						</div>
					</div>
					<div className={card}>
						<h3 className="mb-2 font-semibold">Situação de todas as OS agora</h3>
						<div className="flex flex-wrap gap-2">{r.situacoes.map((s) => <span key={s.status} className={`rounded-full px-3 py-1 text-sm font-semibold ${COR[s.status]}`}>{NOME[s.status]}: {s.qtd}</span>)}</div>
					</div>
				</>
			)}
		</div>
	);
}

function Configuracao() {
	const [termos, setTermos] = useState("");
	const [garantia, setGarantia] = useState("90");
	const [tipos, setTipos] = useState<string[]>([]);
	const [novoTipo, setNovoTipo] = useState("");
	const [proximo, setProximo] = useState("");
	const [base, setBase] = useState<Config | null>(null);
	const [msg, setMsg] = useState<{ ok: boolean; texto: string } | null>(null);
	const carregar = useCallback(() => {
		api<Config>("/os/config").then((c) => {
			setBase(c); setTermos(c.termos || TERMOS_PADRAO); setGarantia(String(c.garantiaDias)); setTipos(c.tipos); setProximo(String(c.proximoNumero));
		}).catch(() => {});
	}, []);
	useEffect(carregar, [carregar]);
	function incluir() {
		const t = novoTipo.trim();
		if (!t) return;
		if (!tipos.some((x) => x.toLocaleLowerCase("pt-BR") === t.toLocaleLowerCase("pt-BR"))) setTipos([...tipos, t]);
		setNovoTipo("");
	}
	async function salvar() {
		setMsg(null);
		const n = Number(proximo || 0);
		try {
			await api("/os/config", {
				method: "PUT",
				// o próximo número só vai se mudou (outra OS aberta enquanto isso não trava o salvar)
				body: { termos, garantiaDias: Number(garantia || 0), tipos, ...(base && n !== base.proximoNumero ? { proximoNumero: n } : {}) },
			});
			setMsg({ ok: true, texto: "Configuração salva." });
			carregar();
		} catch (e) {
			setMsg({ ok: false, texto: (e as Error).message });
		}
	}
	return (
		<div className="space-y-4 rounded-2xl bg-white p-4 shadow-sm ring-1 ring-slate-200">
			<div className="grid gap-4 sm:grid-cols-2">
				<label className="block text-sm">Próximo número de OS
					<input value={proximo} inputMode="numeric" onChange={(e) => setProximo(so(e.target.value))} className={`${inp} w-40`} />
					<span className="mt-1 block text-xs text-slate-500">
						{base?.ultimoNumero ? `Última OS: ${base.ultimoNumero}. ` : "Nenhuma OS aberta ainda. "}
						Para continuar a numeração do caderno ou de outro sistema. Só aceita número maior que o da última OS.
					</span>
				</label>
				<label className="block text-sm">Garantia padrão dos serviços (dias)<input value={garantia} inputMode="numeric" onChange={(e) => setGarantia(so(e.target.value))} className={`${inp} w-32`} /></label>
			</div>
			<div className="text-sm">
				<p>Tipos (o que entrou)</p>
				<p className="text-xs text-slate-500">Aparecem como sugestão no campo Tipo da OS. Ainda dá para digitar outro na hora.</p>
				<div className="mt-2 flex flex-wrap gap-1.5">
					{tipos.map((t) => (
						<span key={t} className="inline-flex items-center gap-1 rounded-full bg-slate-100 py-1 pl-3 pr-1 ring-1 ring-slate-200">
							{t}
							<button type="button" onClick={() => setTipos(tipos.filter((x) => x !== t))} title={`Tirar ${t}`} aria-label={`Tirar ${t}`} className="grid size-5 place-items-center rounded-full text-slate-500 hover:bg-red-100 hover:text-red-700">×</button>
						</span>
					))}
					{!tipos.length && <span className="text-xs text-slate-500">Nenhum tipo na lista.</span>}
				</div>
				<div className="mt-2 flex max-w-md gap-2">
					<input value={novoTipo} maxLength={40} onChange={(e) => setNovoTipo(e.target.value)} onKeyDown={(e) => e.key === "Enter" && (e.preventDefault(), incluir())} placeholder="Ex.: Bicicleta, Relógio, Furadeira" className={inp} />
					<button type="button" onClick={incluir} disabled={!novoTipo.trim()} className={`${btn} shrink-0 bg-emerald-600 text-white disabled:opacity-40`}>Incluir</button>
				</div>
			</div>
			<label className="block text-sm">Termos impressos no comprovante de entrada
				<textarea value={termos} rows={8} onChange={(e) => setTermos(e.target.value)} className={inp} />
			</label>
			<button onClick={salvar} className={`${btn} bg-slate-900 text-white`}>Salvar</button>
			{msg && <p className={`text-sm ${msg.ok ? "text-emerald-700" : "text-red-700"}`}>{msg.texto}</p>}
		</div>
	);
}

const TERMOS_PADRAO = `1. O orçamento é gratuito e deve ser aprovado antes do serviço.
2. Aparelhos não retirados em até 90 dias após o aviso de pronto poderão ser descartados ou vendidos para cobrir as despesas (art. 1.275 do Código Civil).
3. A loja não se responsabiliza por dados, chips ou cartões de memória deixados no aparelho.
4. A garantia cobre somente o serviço realizado e as peças trocadas, e perde a validade em caso de queda, umidade ou violação do lacre.`;

/** Comprovantes da OS (entrada, orçamento, entrega) na bobina ou em A4, conforme a impressora deste computador. */
function imprimir(tipo: "ENTRADA" | "ORCAMENTO" | "ENTREGA", os: Os, itens: Item[], desconto: number, cfg: Config | null, loja: Record<string, string | null> | null) {
	const esc = (s: unknown) => String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);
	const bobina = papelAtual() !== "A4";
	const cab = loja ? cabecalhoLoja(loja as Parameters<typeof cabecalhoLoja>[0]) : null;
	const titulo = { ENTRADA: "COMPROVANTE DE ENTRADA", ORCAMENTO: "ORÇAMENTO", ENTREGA: "COMPROVANTE DE ENTREGA" }[tipo];
	const total = itens.reduce((a, i) => a + valorItem(i), 0) - desconto;
	const linhas = itens.map((i) => `<tr><td>${esc(i.descricao)}${i.qtdMilesimos !== 1000 ? ` (${String(i.qtdMilesimos / 1000).replace(".", ",")}x)` : ""}</td><td class="r">${brl(valorItem(i))}</td></tr>`).join("");
	const garantiaAte = os.entregue_em ? new Date(Date.parse(os.entregue_em) + os.garantia_dias * 86400e3).toLocaleDateString("pt-BR") : null;
	const termos = tipo === "ENTRADA" ? cfg?.termos || TERMOS_PADRAO : "";
	const w = window.open("", "_blank");
	if (!w) return;
	w.document.write(`<!doctype html><html><head><meta charset="utf-8"><title>OS ${os.numero}</title><style>
${bobina ? "@page{size:80mm auto;margin:2mm}body{width:72mm;font:11px 'Courier New',monospace}" : "@page{size:A4;margin:14mm}body{font:12px sans-serif;max-width:180mm}"}
h1{font-size:${bobina ? 13 : 16}px;margin:4px 0}h2{font-size:${bobina ? 12 : 14}px;text-align:center;margin:8px 0;border-top:1px dashed #000;border-bottom:1px dashed #000;padding:3px 0}
table{width:100%;border-collapse:collapse}td{padding:2px 0;vertical-align:top}.r{text-align:right;white-space:nowrap}.c{text-align:center}.ass{margin-top:28px;border-top:1px solid #000;text-align:center;padding-top:2px}
p{margin:3px 0}.pq{font-size:${bobina ? 9 : 10}px;white-space:pre-line}</style></head><body>
${cab ? `<div class="c"><h1>${esc(cab.loja)}</h1><p>${esc(cab.razao)} · CNPJ ${esc(cab.cnpj)}</p>${cab.endereco.map((l) => `<p>${esc(l)}</p>`).join("")}${cab.telefone ? `<p>Tel. ${esc(cab.telefone)}</p>` : ""}</div>` : ""}
<h2>${titulo} · OS ${os.numero}</h2>
<p>Data: ${esc(dataHora(tipo === "ENTREGA" && os.entregue_em ? os.entregue_em : os.criado_em))}</p>
<p><b>Cliente:</b> ${esc(os.cliente_nome)}${os.cliente_fone ? ` · ${esc(telFmt(os.cliente_fone))}` : ""}</p>
<p><b>Aparelho:</b> ${esc(objetoDe(os))}${os.identificacao ? ` · ${esc(os.identificacao)}` : ""}${os.km != null ? ` · ${os.km} km` : ""}</p>
${tipo === "ENTRADA" ? `${os.acessorios ? `<p><b>Acessórios:</b> ${esc(os.acessorios)}</p>` : ""}${os.estado_entrada ? `<p><b>Estado:</b> ${esc(os.estado_entrada)}</p>` : ""}<p><b>Defeito relatado:</b> ${esc(os.defeito)}</p>${os.prazo ? `<p><b>Previsão:</b> ${dataBr(os.prazo)}</p>` : ""}` : ""}
${tipo !== "ENTRADA" && itens.length ? `<table>${linhas}${desconto ? `<tr><td>Desconto</td><td class="r">-${brl(desconto)}</td></tr>` : ""}<tr><td><b>TOTAL</b></td><td class="r"><b>${brl(total)}</b></td></tr></table>` : ""}
${tipo === "ORCAMENTO" && os.orcamento_validade ? `<p>Orçamento válido até ${dataBr(os.orcamento_validade)}.</p>` : ""}
${tipo === "ENTREGA" && os.laudo ? `<p><b>Serviço realizado:</b> ${esc(os.laudo)}</p>` : ""}
${tipo === "ENTREGA" && os.garantia_dias ? `<p><b>Garantia:</b> ${os.garantia_dias} dias${garantiaAte ? ` (até ${garantiaAte})` : ""}, sobre o serviço e as peças trocadas.</p>` : ""}
${termos ? `<p class="pq">${esc(termos)}</p>` : ""}
<div class="ass">${tipo === "ENTREGA" ? "Recebi o aparelho em ordem" : tipo === "ORCAMENTO" ? "Aprovo o orçamento" : "Assinatura do cliente"}</div>
<script>print()</script></body></html>`);
	w.document.close();
}
