import { useCallback, useEffect, useMemo, useState } from "react";
import { api, brl, parseCent, type Me, type Product } from "../lib/api";
import { cabecalhoLoja } from "../lib/cabecalho";
import { telFmt } from "../lib/clientes";
import { ImportarNfe, type ProdutoEstoque } from "./Estoque";
import { criarZip } from "../lib/zip";

/** Adicional Compras: sugestão de compra, pedidos, recebimento com conferência, fornecedores e preços sugeridos. */

type Aba = "sugestao" | "pedidos" | "receber" | "sefaz" | "fornecedores" | "precos" | "relatorio" | "config";
type StatusPedido = "RASCUNHO" | "ENVIADO" | "PARCIAL" | "RECEBIDO" | "CANCELADO";
interface Config { margemPct: number; diasCobertura: number; operadorVeCusto: boolean; veCusto: boolean; modulos: string[]; loja: { nome: string; cnpj: string }; buscaAutomatica?: boolean }
interface Fornecedor {
	id: string; documento: string | null; nome: string; contato: string | null; telefone: string | null; email: string | null; prazo_dias: number | null;
	condicao: string | null; obs: string | null; ativo: number; produtos?: number; ultima_compra?: string | null;
}
interface PedidoResumo { id: string; numero: number; status: StatusPedido; previsao: string | null; total_cent?: number; criado_em: string; fornecedor_id: string; fornecedor_nome: string; itens: number }
interface ItemPedido { productId: string; descricao: string; unidade: string; qtdMilesimos: number; fator: number; custoCent: number | null; recebido?: number; codigoFornecedor?: string | null }
interface Sugestao {
	productId: string; descricao: string; unidade: string; estoque: number; minimo: number | null; vendido: number; pendente: number; porDia: number;
	diasRestantes: number | null; sugerido: number; fator: number; fornecedorId: string | null; fornecedorNome: string | null; custo_cent?: number | null;
}
interface Divergencia { productId: string; descricao: string; pedido: number; recebido: number; custoPedido: number | null; custoNota: number | null }

const NOME: Record<StatusPedido, string> = { RASCUNHO: "Rascunho", ENVIADO: "Enviado", PARCIAL: "Recebido em parte", RECEBIDO: "Recebido", CANCELADO: "Cancelado" };
const COR: Record<StatusPedido, string> = {
	RASCUNHO: "bg-slate-100 text-slate-700", ENVIADO: "bg-sky-100 text-sky-800", PARCIAL: "bg-amber-100 text-amber-900", RECEBIDO: "bg-emerald-100 text-emerald-800", CANCELADO: "bg-slate-200 text-slate-500 line-through",
};
const inp = "w-full rounded-lg border border-slate-300 px-3 py-2 text-sm";
const btn = "rounded-xl px-4 py-2 text-sm font-semibold disabled:opacity-50";
const card = "rounded-2xl bg-white p-4 shadow-sm ring-1 ring-slate-200";
const so = (s: string | null | undefined) => (s ?? "").replace(/\D/g, "");
const hojeBr = () => new Date(Date.now() - 3 * 3600e3).toISOString().slice(0, 10);
const dataBr = (d: string | null | undefined) => (d ? d.slice(0, 10).split("-").reverse().join("/") : "");
const inteiro = (un: string) => ["UN", "CX", "PC"].includes(un);
const qtd = (m: number, un = "UN") => (m / 1000).toLocaleString("pt-BR", { maximumFractionDigits: inteiro(un) ? 0 : 3 });
const centStr = (c: number) => (c / 100).toFixed(2).replace(".", ",");
const lerQtd = (s: string) => Math.round(Number(s.replace(/\./g, "").replace(",", ".")) * 1000);
const docFmt = (d: string) => (d.length === 14 ? d.replace(/^(\d{2})(\d{3})(\d{3})(\d{4})(\d{2})$/, "$1.$2.$3/$4-$5") : d.replace(/^(\d{3})(\d{3})(\d{3})(\d{2})$/, "$1.$2.$3-$4"));

function CampoValor({ valor, onChange, className = inp }: { valor: number; onChange: (c: number) => void; className?: string }) {
	const [txt, setTxt] = useState<string | null>(null);
	return (
		<input value={txt ?? centStr(valor)} inputMode="decimal" className={className} onFocus={() => setTxt(centStr(valor))} onChange={(e) => setTxt(e.target.value)}
			onBlur={() => { const c = parseCent(txt ?? ""); if (Number.isFinite(c) && c >= 0) onChange(c); setTxt(null); }} />
	);
}
function CampoQtd({ valor, unidade, onChange, className = "w-20 rounded border border-slate-200 px-2 py-1" }: { valor: number; unidade: string; onChange: (m: number) => void; className?: string }) {
	const [txt, setTxt] = useState<string | null>(null);
	return (
		<input value={txt ?? qtd(valor, unidade)} inputMode="decimal" className={className} onFocus={() => setTxt(qtd(valor, unidade))} onChange={(e) => setTxt(e.target.value)}
			onBlur={() => { const m = lerQtd(txt ?? ""); if (Number.isFinite(m) && m > 0) onChange(m); setTxt(null); }} />
	);
}
function Modal({ titulo, children, onFechar, largo }: { titulo: string; children: React.ReactNode; onFechar: () => void; largo?: boolean }) {
	return (
		<div className="fixed inset-0 z-50 grid place-items-center bg-black/40 p-3" onMouseDown={(e) => e.target === e.currentTarget && onFechar()}>
			<div className={`max-h-[92vh] w-full ${largo ? "max-w-4xl" : "max-w-lg"} space-y-3 overflow-auto rounded-2xl bg-white p-5 shadow-xl`}>
				<div className="flex items-center"><h2 className="text-lg font-bold">{titulo}</h2><button onClick={onFechar} className="ml-auto text-slate-400">✕</button></div>
				{children}
			</div>
		</div>
	);
}
const zap = (fone: string | null, texto: string) => {
	const d = so(fone);
	if (d.length < 10) return alert("O fornecedor não tem WhatsApp com DDD no cadastro.");
	window.open(`https://wa.me/55${d}?text=${encodeURIComponent(texto)}`, "_blank", "noopener");
};

export default function Compras({ me }: { me: Me }) {
	const gerente = me.user.papel === "GERENTE";
	const [aba, setAba] = useState<Aba>("sugestao");
	const [cfg, setCfg] = useState<Config | null>(null);
	const [fornecedores, setFornecedores] = useState<Fornecedor[]>([]);
	const [produtos, setProdutos] = useState<Product[]>([]);
	const [pedidoAberto, setPedidoAberto] = useState<{ id: string | null; fornecedorId?: string; itens?: ItemPedido[] } | null>(null);
	const [receber, setReceber] = useState<string | "avulso" | null>(null);
	const [erro, setErro] = useState("");

	const carregar = useCallback(() => {
		Promise.all([api<Config>("/compras/config"), api<{ fornecedores: Fornecedor[] }>("/compras/fornecedores"), api<{ products: Product[] }>("/products")])
			.then(([c, f, p]) => { setCfg(c); setFornecedores(f.fornecedores); setProdutos(p.products.filter((x) => x.ativo)); })
			.catch((e) => setErro((e as Error).message));
	}, []);
	useEffect(carregar, [carregar]);

	if (!cfg) return <p className="p-6 text-slate-500">{erro || "Carregando…"}</p>;
	const abas: [Aba, string, boolean][] = [
		["sugestao", "O que comprar", true], ["pedidos", "Pedidos", true], ["receber", "Recebimentos", true], ["sefaz", "Notas na SEFAZ", gerente], ["fornecedores", "Fornecedores", true],
		["precos", "Preços sugeridos", gerente], ["relatorio", "Relatório", gerente], ["config", "Configuração", gerente],
	];
	return (
		<div className="h-full overflow-auto bg-slate-100">
			<div className="mx-auto max-w-6xl space-y-4 p-3 sm:p-4">
				<div className="flex flex-wrap items-center gap-2">
					<h1 className="mr-2 text-xl font-bold">Compras</h1>
					<div className="flex flex-wrap gap-1 rounded-xl bg-white p-1 text-sm font-semibold ring-1 ring-slate-200">
						{abas.filter(([, , v]) => v).map(([k, t]) => (
							<button key={k} onClick={() => setAba(k)} className={`rounded-lg px-3 py-1.5 ${aba === k ? "bg-slate-900 text-white" : "text-slate-600"}`}>{t}</button>
						))}
					</div>
					<span className="ml-auto flex gap-2">
						<button onClick={() => setPedidoAberto({ id: null })} className={`${btn} bg-emerald-600 text-white`}>+ Novo pedido</button>
						<button onClick={() => setReceber("avulso")} className={`${btn} bg-white ring-1 ring-slate-200`}>Receber mercadoria</button>
					</span>
				</div>
				{erro && <p className="rounded-xl bg-red-50 p-3 text-sm text-red-800">{erro}</p>}
				{aba === "sugestao" && <SugestaoCompra cfg={cfg} fornecedores={fornecedores} onGerar={(fornecedorId, itens) => setPedidoAberto({ id: null, fornecedorId, itens })} />}
				{aba === "pedidos" && <ListaPedidos fornecedores={fornecedores} veCusto={cfg.veCusto} onAbrir={(id) => setPedidoAberto({ id })} />}
				{aba === "receber" && <ListaRecebimentos veCusto={cfg.veCusto} gerente={gerente} />}
				{aba === "sefaz" && gerente && <NotasSefaz />}
				{aba === "fornecedores" && <Fornecedores lista={fornecedores} gerente={gerente} veCusto={cfg.veCusto} onMudou={carregar} />}
				{aba === "precos" && gerente && <PrecosSugeridos />}
				{aba === "relatorio" && gerente && <Relatorio onAbrir={(id) => setPedidoAberto({ id })} />}
				{aba === "config" && gerente && <Configuracao cfg={cfg} onSalvo={carregar} />}
			</div>
			{pedidoAberto && (
				<Pedido key={pedidoAberto.id ?? "novo"} inicial={pedidoAberto} cfg={cfg} gerente={gerente} fornecedores={fornecedores.filter((f) => f.ativo)} produtos={produtos}
					onFechar={() => setPedidoAberto(null)} onReceber={(id) => (setPedidoAberto(null), setReceber(id))} onCriado={(id) => setPedidoAberto({ id })} />
			)}
			{receber && <Receber pedidoId={receber === "avulso" ? null : receber} cfg={cfg} gerente={gerente} fornecedores={fornecedores.filter((f) => f.ativo)} produtos={produtos} onFechar={() => setReceber(null)} />}
		</div>
	);
}

// ----- notas contra o CNPJ na SEFAZ -----
interface NotaSefaz {
	chave: string; emitente_doc: string | null; emitente_nome: string | null; serie: string | null; numero: string | null; valor_cent: number | null;
	autorizada_em: string | null; tipo_nfe: number | null; completa: number; cancelada: number; tem_xml: number;
	manifestacao: "CIENCIA" | "CONFIRMACAO" | "DESCONHECIMENTO" | "NAO_REALIZADA" | null; manifestacao_status: "PENDENTE" | "REGISTRADO" | "REJEITADO" | null;
	manifestacao_motivo: string | null; manifestado_em: string | null; importado_em: string | null;
}
interface SituacaoSefaz { ativo: boolean; disponivel: boolean; ambiente: string; ultimaBusca: string | null; proximaBusca: string | null; erro: string | null; intervaloHoras: number; notas: NotaSefaz[];
	cota?: { franquia: number; usadas: number; avulsas: number; bloqueada: boolean; mensagem: string | null } }
const MANIF: Record<NonNullable<NotaSefaz["manifestacao"]>, string> = { CIENCIA: "Ciência", CONFIRMACAO: "Confirmada", DESCONHECIMENTO: "Desconhecida", NAO_REALIZADA: "Não realizada" };
const dataHoraBr = (d: string | null) => (d ? new Date(d).toLocaleString("pt-BR", { timeZone: "America/Sao_Paulo", day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" }) : "");

async function xmlDaNota(chave: string): Promise<string> {
	const r = await fetch(`/api/compras/sefaz/notas/${chave}/xml`, { credentials: "same-origin" });
	if (!r.ok) throw new Error(((await r.json().catch(() => ({}))) as { erro?: string }).erro ?? r.statusText);
	return r.text();
}
const lerArquivoBase64 = (f: File) =>
	new Promise<string>((ok, falha) => {
		const fr = new FileReader();
		fr.onload = () => ok(String(fr.result));
		fr.onerror = () => falha(new Error("Não consegui ler o arquivo"));
		fr.readAsDataURL(f);
	});

function NotasSefaz() {
	const [d, setD] = useState<SituacaoSefaz | null>(null);
	const [filtro, setFiltro] = useState<"pendentes" | "todas">("pendentes");
	const [msg, setMsg] = useState<{ ok: boolean; texto: string } | null>(null);
	const [ocupado, setOcupado] = useState(false);
	const [pedeCert, setPedeCert] = useState(false);
	const [cert, setCert] = useState<{ arquivo: File | null; senha: string }>({ arquivo: null, senha: "" });
	const [entrada, setEntrada] = useState<{ xml: string; produtos: ProdutoEstoque[] } | null>(null);
	const [manif, setManif] = useState<NotaSefaz | null>(null);
	const [mesZip, setMesZip] = useState(() => hojeBr().slice(0, 7));
	const [progresso, setProgresso] = useState("");

	const carregar = useCallback(() => {
		api<SituacaoSefaz>("/compras/sefaz").then(setD).catch((e) => setMsg({ ok: false, texto: (e as Error).message }));
	}, []);
	useEffect(carregar, [carregar]);

	async function acao(f: () => Promise<string | void>) {
		setOcupado(true);
		setMsg(null);
		try {
			const t = await f();
			if (t) setMsg({ ok: true, texto: t });
			carregar();
		} catch (e) {
			setMsg({ ok: false, texto: (e as Error).message });
		} finally {
			setOcupado(false);
		}
	}
	const ativar = () =>
		acao(async () => {
			const certificado = pedeCert && cert.arquivo ? { arquivoBase64: await lerArquivoBase64(cert.arquivo), senha: cert.senha } : undefined;
			const r = await api<{ ok: boolean; precisaCertificado?: boolean }>("/compras/sefaz/ativar", { body: certificado ? { certificado } : {} });
			if (r.precisaCertificado) {
				setPedeCert(true);
				return "Para buscar as notas, a SEFAZ exige o certificado digital A1 da loja. Envie o arquivo .pfx e a senha abaixo.";
			}
			setPedeCert(false);
			return "Busca ligada. A primeira busca já foi pedida; as notas aparecem aqui em alguns minutos.";
		});
	const buscar = () =>
		acao(async () => {
			const r = await api<{ novas: number; completas: number; vazio: boolean; aguardandoXml?: boolean }>("/compras/sefaz/buscar", { method: "POST" });
			if (r.vazio) return "Nenhuma nota nova na SEFAZ.";
			const xml = r.aguardandoXml ? (d?.intervaloHoras ? " O XML completo das notas novas vem na próxima busca, em cerca de 1 hora." : " Para trazer o XML completo das notas novas, clique em \"Buscar agora\" de novo daqui a 1 hora.") : "";
			return `${r.novas} nota(s) nova(s)${r.completas ? `, ${r.completas} com o XML completo` : ""}.${xml}`;
		});
	const darEntrada = (n: NotaSefaz) =>
		acao(async () => {
			const [xml, p] = await Promise.all([xmlDaNota(n.chave), api<{ produtos: ProdutoEstoque[] }>("/estoque")]);
			setEntrada({ xml, produtos: p.produtos });
		});
	const baixar = (n: NotaSefaz) =>
		acao(async () => {
			const xml = await xmlDaNota(n.chave);
			const url = URL.createObjectURL(new Blob([xml], { type: "application/xml" }));
			const a = document.createElement("a");
			a.href = url;
			a.download = `${n.chave}.xml`;
			a.click();
			setTimeout(() => URL.revokeObjectURL(url), 1000);
		});

	/** Pacote .zip com os XML das notas de compra do mês (para o contador), com planilha-resumo e LEIA-ME. */
	async function baixarTodos() {
		setMsg(null);
		try {
			// 1) garante a cópia de cada XML no PDV (baixa do ambiente criptografado em lotes; o 1º download é grátis)
			let falhas: string[] = [];
			for (let i = 0; i < 100; i++) {
				setProgresso("Buscando os XML…");
				const r = await api<{ baixados: number; faltam: number; falhas: string[] }>(`/compras/sefaz/xmls/preparar?mes=${mesZip}`, { method: "POST" });
				falhas = r.falhas;
				if (!r.faltam || !r.baixados) break;
			}
			// 2) junta os XML guardados
			const arquivos: { chave: string; cancelada: number; xml: string }[] = [];
			for (let pagina: number | null = 0; pagina !== null; ) {
				setProgresso(`Juntando XML… ${arquivos.length}`);
				const r: { arquivos: typeof arquivos; proxima: number | null } = await api(`/compras/sefaz/xmls?mes=${mesZip}&pagina=${pagina}`);
				arquivos.push(...r.arquivos);
				pagina = r.proxima;
			}
			const lista = (await api<{ notas: NotaSefaz[] }>(`/compras/sefaz/xmls/notas?mes=${mesZip}`)).notas;
			if (!lista.length) return setMsg({ ok: false, texto: "Nenhuma nota de compra neste mês." });
			// 3) monta o .zip
			const reais = (c: number | null) => (c == null ? "" : (c / 100).toFixed(2).replace(".", ","));
			const sit = (n: NotaSefaz) => (n.cancelada ? "Cancelada pelo fornecedor" : n.importado_em ? "Entrada dada" : n.completa ? "Sem entrada" : "Só resumo (sem XML)");
			const resumo = "﻿" + [
				"Data;Fornecedor;CNPJ/CPF;Série;Número;Chave de acesso;Valor (R$);Situação;Manifestação",
				...lista.map((n) => [dataBr(n.autorizada_em), (n.emitente_nome ?? "").replace(/;/g, ","), n.emitente_doc ?? "", n.serie ?? "", n.numero ?? "", `'${n.chave}`, reais(n.valor_cent), sit(n), n.manifestacao ? MANIF[n.manifestacao] : ""].join(";")),
			].join("\r\n");
			const comXml = new Set(arquivos.map((a) => a.chave));
			const semXml = lista.filter((n) => !comXml.has(n.chave));
			const leia = [
				`Notas de compra (NF-e recebidas) de ${mesZip.split("-").reverse().join("/")}`,
				"",
				`Notas no mês: ${lista.length} · ${reais(lista.filter((n) => !n.cancelada).reduce((a, n) => a + (n.valor_cent ?? 0), 0))} reais (sem as canceladas)`,
				`Canceladas pelo fornecedor: ${lista.filter((n) => n.cancelada).length}`,
				`XML no pacote: ${arquivos.length} de ${lista.length}`,
				...(semXml.length ? ["", "Notas sem XML no pacote (a SEFAZ só entregou o resumo, ou o XML não pôde ser obtido):", ...semXml.map((n) => `${n.chave} · ${n.emitente_nome ?? ""}`)] : []),
				...(falhas.length ? ["", "XML que não puderam ser baixados agora (tente de novo mais tarde):", ...falhas] : []),
				"",
				d?.ambiente !== "PRODUCAO" ? "ATENÇÃO: loja fora do ambiente de produção — notas SEM valor fiscal." : "",
				`Gerado pelo PDV SigaExpress em ${new Date().toLocaleString("pt-BR")}`,
			].join("\r\n");
			const zip = criarZip([
				{ nome: "LEIA-ME.txt", conteudo: leia },
				{ nome: "resumo-notas-de-compra.csv", conteudo: resumo },
				...arquivos.map((a) => ({ nome: `${a.cancelada ? "canceladas" : "notas"}/${a.chave}.xml`, conteudo: a.xml })),
			]);
			const url = URL.createObjectURL(zip);
			const el = document.createElement("a");
			el.href = url;
			el.download = `notas-compra-${mesZip}.zip`;
			el.click();
			setTimeout(() => URL.revokeObjectURL(url), 10_000);
			setMsg(semXml.length || falhas.length
				? { ok: false, texto: `Pacote gerado com ${arquivos.length} de ${lista.length} XML. As que faltam estão listadas no LEIA-ME.txt.` }
				: { ok: true, texto: `Pacote gerado: ${arquivos.length} XML + planilha-resumo. É só enviar o .zip para o contador.` });
		} catch (e) {
			setMsg({ ok: false, texto: (e as Error).message });
		} finally {
			setProgresso("");
		}
	}

	if (!d) return <p className="text-sm text-slate-500">{msg?.texto ?? "Carregando…"}</p>;

	if (!d.ativo)
		return (
			<div className={`${card} max-w-2xl space-y-3 text-sm`}>
				<h2 className="text-lg font-bold">Notas de compra direto da SEFAZ</h2>
				<p>
					O PDV busca na SEFAZ as NF-e que os fornecedores emitiram contra o CNPJ da loja, baixa o XML e deixa pronto para <b>dar entrada</b> no estoque
					(com conferência do pedido, custo médio e contas a pagar). Sem pedir o XML ao fornecedor.
				</p>
				<ul className="list-disc space-y-1 pl-5 text-slate-600">
					<li>{d.intervaloHoras ? <>Busca sozinha a cada {d.intervaloHoras} hora(s)</> : <>Busca só quando você clicar em "Buscar agora" (automática desligada)</>}. A busca automática (1x por dia) vem com o Compras contratado; no teste grátis é só pelo botão. A SEFAZ permite no máximo uma busca por hora.</li>
					<li>A "Ciência da operação" é dada automaticamente, para liberar o XML completo. Ao dar entrada, a operação é confirmada na SEFAZ.</li>
					<li>A SEFAZ guarda as notas por pouco tempo: só vêm as dos últimos meses.</li>
					<li>Precisa do certificado digital A1 da loja.</li>
				</ul>
				{d.ambiente === "SANDBOX" ? (
					<p className="rounded-lg bg-amber-50 p-3 text-amber-900">A loja está no modo treino. A busca na SEFAZ funciona em homologação ou produção.</p>
				) : !d.disponivel ? (
					<p className="rounded-lg bg-amber-50 p-3 text-amber-900">O ambiente criptografado ainda não está configurado na plataforma. Avise o suporte.</p>
				) : (
					<>
						{pedeCert && (
							<div className="grid gap-2 rounded-xl bg-slate-50 p-3 sm:grid-cols-2">
								<label className="text-sm sm:col-span-2">Certificado A1 (.pfx)
									<input type="file" accept=".pfx,.p12,application/x-pkcs12" onChange={(e) => setCert((c) => ({ ...c, arquivo: e.target.files?.[0] ?? null }))} className="mt-1 block w-full text-sm" />
								</label>
								<label className="text-sm">Senha do certificado
									<input type="password" autoComplete="new-password" value={cert.senha} onChange={(e) => setCert((c) => ({ ...c, senha: e.target.value }))} className={inp} />
								</label>
							</div>
						)}
						<button disabled={ocupado || (pedeCert && (!cert.arquivo || !cert.senha))} onClick={ativar} className={`${btn} bg-emerald-600 text-white`}>
							{ocupado ? "Ligando…" : pedeCert ? "Enviar certificado e ligar" : "Ligar a busca de notas"}
						</button>
					</>
				)}
				{msg && <p className={`rounded-lg p-3 ${msg.ok ? "bg-emerald-50 text-emerald-800" : "bg-red-50 text-red-800"}`}>{msg.texto}</p>}
			</div>
		);

	const lista = d.notas.filter((n) => filtro === "todas" || (!n.importado_em && !n.cancelada));
	const situacao = (n: NotaSefaz) =>
		n.cancelada ? <span className="font-semibold text-red-700">Cancelada pelo fornecedor</span>
		: n.importado_em ? <span className="text-emerald-700">Entrada dada em {dataBr(n.importado_em)}</span>
		: n.completa ? <span className="font-semibold text-sky-800">Pronta para dar entrada</span>
		: <span className="text-slate-500">Aguardando o XML da SEFAZ</span>;
	return (
		<div className="space-y-3">
			<div className={`${card} flex flex-wrap items-center gap-3 text-sm`}>
				<div className="mr-auto">
					<p>
						Última busca: <b>{dataHoraBr(d.ultimaBusca) || "ainda não houve"}</b>
						{d.intervaloHoras ? <>{d.proximaBusca && <> · próxima: {dataHoraBr(d.proximaBusca)}</>} · busca a cada {d.intervaloHoras} h</> : <> · busca automática desligada (só pelo botão)</>}
						{d.ambiente === "HOMOLOGACAO" && <span className="ml-2 rounded bg-amber-100 px-1.5 text-xs font-semibold text-amber-900">HOMOLOGAÇÃO</span>}
					</p>
					{d.cota && (
						<p className="text-xs text-slate-500">
							Notas de fornecedor neste mês: <b className={d.cota.usadas >= d.cota.franquia ? "text-amber-700" : ""}>{d.cota.usadas} de {d.cota.franquia}</b>
							{d.cota.avulsas > 0 && <> · {d.cota.avulsas} nota(s) avulsa(s) para passar do limite</>}
						</p>
					)}
					{d.cota?.mensagem ? <p className="text-amber-800">{d.cota.mensagem}</p> : d.erro && <p className="text-red-700">Última busca com erro: {d.erro}</p>}
				</div>
				<div className="flex gap-1 rounded-lg bg-slate-100 p-1 text-xs font-semibold">
					{([["pendentes", "A dar entrada"], ["todas", "Todas"]] as const).map(([k, t]) => (
						<button key={k} onClick={() => setFiltro(k)} className={`rounded-md px-2.5 py-1 ${filtro === k ? "bg-white shadow-sm" : "text-slate-500"}`}>{t}</button>
					))}
				</div>
				<button disabled={ocupado} onClick={buscar} className={`${btn} bg-slate-900 text-white`}>{ocupado ? "Aguarde…" : "Buscar agora"}</button>
				<button disabled={ocupado} onClick={() => confirm("Desligar a busca de notas na SEFAZ? As notas já baixadas continuam aqui.") && acao(async () => { await api("/compras/sefaz/desativar", { method: "POST" }); return "Busca desligada."; })}
					className="text-xs text-slate-500 underline">Desligar</button>
			</div>
			<div className={`${card} flex flex-wrap items-center gap-3 text-sm`}>
				<span className="font-medium">Baixar todos os XML do mês</span>
				<input type="month" value={mesZip} onChange={(e) => e.target.value && setMesZip(e.target.value)} className="rounded-lg px-2 py-1 ring-1 ring-slate-200" />
				<button disabled={!!progresso || ocupado} onClick={baixarTodos} className={`${btn} bg-emerald-600 text-white`}>{progresso || "Baixar todos os XML (.zip)"}</button>
				<span className="text-xs text-slate-500">Um .zip com os XML, uma planilha-resumo e um LEIA-ME, pronto para o contador. Não gasta créditos com notas já baixadas.</span>
			</div>
			{msg && <p className={`rounded-xl p-3 text-sm ${msg.ok ? "bg-emerald-50 text-emerald-800" : "bg-red-50 text-red-800"}`}>{msg.texto}</p>}
			<div className={`${card} overflow-x-auto p-0`}>
				<table className="w-full text-sm">
					<thead className="bg-slate-50 text-left text-xs uppercase text-slate-500">
						<tr><th className="p-3">Data</th><th className="p-3">Fornecedor</th><th className="p-3">NF-e</th><th className="p-3 text-right">Valor</th><th className="p-3">Situação</th><th className="p-3">Manifestação</th><th className="p-3" /></tr>
					</thead>
					<tbody className="divide-y divide-slate-100">
						{lista.map((n) => (
							<tr key={n.chave} className={n.cancelada ? "bg-red-50/40" : ""}>
								<td className="whitespace-nowrap p-3">{dataBr(n.autorizada_em)}</td>
								<td className="p-3">
									<span className="block font-medium">{n.emitente_nome ?? "—"}</span>
									<span className="text-xs text-slate-500">{n.emitente_doc ? docFmt(n.emitente_doc) : ""}{n.tipo_nfe === 0 ? " · nota de entrada do fornecedor" : ""}</span>
								</td>
								<td className="whitespace-nowrap p-3">{n.numero}{n.serie ? `/${n.serie}` : ""}</td>
								<td className="whitespace-nowrap p-3 text-right font-mono">{n.valor_cent != null ? brl(n.valor_cent) : ""}</td>
								<td className="p-3">{situacao(n)}</td>
								<td className="p-3 text-xs">
									{n.manifestacao ? MANIF[n.manifestacao] : "—"}
									{n.manifestacao_status === "PENDENTE" && " (aguardando SEFAZ)"}
									{n.manifestacao_status === "REJEITADO" && <span className="block text-red-700">recusada{n.manifestacao_motivo ? `: ${n.manifestacao_motivo}` : ""}</span>}
								</td>
								<td className="whitespace-nowrap p-3 text-right">
									{!!n.completa && !n.importado_em && !n.cancelada && (
										<button disabled={ocupado} onClick={() => darEntrada(n)} className={`${btn} bg-emerald-600 py-1.5 text-white`}>Dar entrada</button>
									)}
									{!!n.completa && <button disabled={ocupado} onClick={() => baixar(n)} className="ml-2 text-xs font-semibold text-sky-800 underline">XML</button>}
									{!n.cancelada && <button disabled={ocupado} onClick={() => setManif(n)} className="ml-2 text-xs font-semibold text-slate-600 underline">Manifestar</button>}
								</td>
							</tr>
						))}
						{!lista.length && (
							<tr><td colSpan={7} className="p-6 text-center text-slate-500">{filtro === "pendentes" ? "Nenhuma nota esperando entrada." : "Nenhuma nota encontrada na SEFAZ ainda."}</td></tr>
						)}
					</tbody>
				</table>
			</div>
			<p className="text-xs text-slate-500">
				"Aguardando o XML": a SEFAZ entrega primeiro só o resumo; o XML completo vem na busca seguinte (em até 1 hora). Ao dar entrada, a operação é confirmada na SEFAZ.
				Nota que não é da loja ou que não chegou: use "Manifestar".
			</p>
			{entrada && (
				<ImportarNfe produtos={entrada.produtos} xmlInicial={entrada.xml} onFechar={() => setEntrada(null)}
					onImportado={(texto) => { setEntrada(null); setMsg({ ok: true, texto }); carregar(); }} />
			)}
			{manif && <Manifestar nota={manif} onFechar={() => setManif(null)} onFeito={(texto) => { setManif(null); setMsg({ ok: true, texto }); carregar(); }} />}
		</div>
	);
}

function Manifestar({ nota, onFechar, onFeito }: { nota: NotaSefaz; onFechar: () => void; onFeito: (msg: string) => void }) {
	const [tipo, setTipo] = useState<"CONFIRMACAO" | "DESCONHECIMENTO" | "NAO_REALIZADA">("CONFIRMACAO");
	const [just, setJust] = useState("");
	const [erro, setErro] = useState("");
	const [ocupado, setOcupado] = useState(false);
	const opcoes = [
		["CONFIRMACAO", "Confirmar a operação", "A mercadoria chegou e a nota está certa."],
		["DESCONHECIMENTO", "Desconhecer a operação", "A loja não fez essa compra (nota emitida contra o CNPJ por engano ou fraude)."],
		["NAO_REALIZADA", "Operação não realizada", "A compra existiu, mas não se concretizou (devolvida, recusada na entrega…)."],
	] as const;
	async function enviar() {
		setErro("");
		setOcupado(true);
		try {
			const r = await api<{ status: string }>(`/compras/sefaz/notas/${nota.chave}/manifestar`, { body: { tipo, justificativa: tipo === "NAO_REALIZADA" ? just : null } });
			onFeito(r.status === "PENDENTE" ? "Manifestação enviada; a SEFAZ ainda está processando." : "Manifestação registrada na SEFAZ.");
		} catch (e) {
			setErro((e as Error).message);
		} finally {
			setOcupado(false);
		}
	}
	return (
		<Modal titulo={`Manifestar NF-e ${nota.numero ?? ""} · ${nota.emitente_nome ?? ""}`} onFechar={onFechar}>
			<div className="space-y-2 text-sm">
				{opcoes.map(([k, t, desc]) => (
					<label key={k} className={`flex cursor-pointer gap-2 rounded-xl p-3 ring-1 ${tipo === k ? "bg-slate-50 ring-slate-900" : "ring-slate-200"}`}>
						<input type="radio" checked={tipo === k} onChange={() => setTipo(k)} />
						<span><b className="block">{t}</b><span className="text-slate-500">{desc}</span></span>
					</label>
				))}
				{tipo === "NAO_REALIZADA" && (
					<label className="block">Justificativa (mínimo 15 letras)
						<input value={just} maxLength={255} onChange={(e) => setJust(e.target.value)} className={inp} placeholder="Ex.: mercadoria recusada na entrega por avaria" />
					</label>
				)}
				<p className="text-xs text-slate-500">A manifestação vai para a SEFAZ e fica registrada para o fornecedor. Confirmação e desconhecimento não podem ser desfeitos.</p>
				{erro && <p className="rounded-lg bg-red-50 p-2 text-red-800">{erro}</p>}
				<button disabled={ocupado || (tipo === "NAO_REALIZADA" && just.trim().length < 15)} onClick={enviar} className={`${btn} w-full bg-slate-900 text-white`}>
					{ocupado ? "Enviando…" : "Enviar à SEFAZ"}
				</button>
			</div>
		</Modal>
	);
}

// ----- sugestão de compra -----
function SugestaoCompra({ cfg, fornecedores, onGerar }: { cfg: Config; fornecedores: Fornecedor[]; onGerar: (fornecedorId: string, itens: ItemPedido[]) => void }) {
	const [cobertura, setCobertura] = useState(String(cfg.diasCobertura));
	const [fornecedorId, setFornecedorId] = useState("");
	const [itens, setItens] = useState<Sugestao[]>([]);
	const [marcados, setMarcados] = useState<Record<string, number>>({});
	const [carregando, setCarregando] = useState(false);
	useEffect(() => {
		const t = setTimeout(() => {
			setCarregando(true);
			api<{ itens: Sugestao[] }>(`/compras/sugestao?cobertura=${Number(cobertura) || cfg.diasCobertura}&fornecedorId=${fornecedorId}`)
				.then((r) => { setItens(r.itens); setMarcados({}); })
				.catch(() => {})
				.finally(() => setCarregando(false));
		}, 300);
		return () => clearTimeout(t);
	}, [cobertura, fornecedorId, cfg.diasCobertura]);
	const escolhidos = itens.filter((i) => marcados[i.productId] != null);
	const fornecedoresEscolhidos = [...new Set(escolhidos.map((i) => i.fornecedorId).filter(Boolean))];
	const [destino, setDestino] = useState("");
	const fornecedorDestino = fornecedorId || destino || (fornecedoresEscolhidos.length === 1 ? fornecedoresEscolhidos[0]! : "");
	return (
		<div className="space-y-3">
			<div className={`${card} flex flex-wrap items-center gap-3 text-sm`}>
				<label className="flex items-center gap-2">Comprar para <input value={cobertura} onChange={(e) => setCobertura(so(e.target.value))} inputMode="numeric" className="w-16 rounded-lg border border-slate-300 px-2 py-1" /> dias de venda</label>
				<select value={fornecedorId} onChange={(e) => setFornecedorId(e.target.value)} className="rounded-lg border border-slate-300 px-2 py-1.5">
					<option value="">Todos os fornecedores</option>
					{fornecedores.map((f) => <option key={f.id} value={f.id}>{f.nome}</option>)}
				</select>
				<p className="w-full text-xs text-slate-500">
					Pela média de venda dos últimos 60 dias, mais o estoque mínimo, menos o que já tem e o que já está pedido. Só aparecem os produtos com controle de estoque.
					Ao filtrar por fornecedor, aparecem os produtos que você já comprou dele.
				</p>
			</div>
			<div className="overflow-x-auto rounded-2xl bg-white shadow-sm ring-1 ring-slate-200">
				<table className="w-full text-sm">
					<thead className="bg-slate-50 text-left text-xs text-slate-500">
						<tr>
							<th className="p-3"><input type="checkbox" checked={!!itens.length && escolhidos.length === itens.length} onChange={(e) => setMarcados(e.target.checked ? Object.fromEntries(itens.map((i) => [i.productId, i.sugerido])) : {})} /></th>
							<th className="p-3">Produto</th><th className="p-3 text-right">Estoque</th><th className="p-3 text-right">Vende/dia</th><th className="p-3 text-right">Dura</th>
							<th className="p-3 text-right">Já pedido</th><th className="p-3">Comprar</th><th className="p-3">Último fornecedor</th>
						</tr>
					</thead>
					<tbody>
						{itens.map((i) => (
							<tr key={i.productId} className="border-t border-slate-100">
								<td className="p-3"><input type="checkbox" checked={marcados[i.productId] != null} onChange={(e) => setMarcados((m) => { const n = { ...m }; if (e.target.checked) n[i.productId] = i.sugerido; else delete n[i.productId]; return n; })} /></td>
								<td className="p-3">{i.descricao}{i.minimo != null && i.estoque < i.minimo && <span className="ml-1 rounded bg-red-100 px-1 text-[10px] font-bold text-red-700">ABAIXO DO MÍNIMO</span>}</td>
								<td className={`p-3 text-right ${i.estoque <= 0 ? "font-semibold text-red-700" : ""}`}>{qtd(i.estoque, i.unidade)} {i.unidade}</td>
								<td className="p-3 text-right">{i.porDia ? qtd(i.porDia, "KG") : "—"}</td>
								<td className={`p-3 text-right ${i.diasRestantes != null && i.diasRestantes < 7 ? "font-semibold text-red-700" : ""}`}>{i.diasRestantes == null ? "—" : `${i.diasRestantes} dia(s)`}</td>
								<td className="p-3 text-right">{i.pendente ? qtd(i.pendente, i.unidade) : ""}</td>
								<td className="p-3">
									<CampoQtd valor={marcados[i.productId] ?? i.sugerido} unidade={i.unidade} onChange={(m) => setMarcados((x) => ({ ...x, [i.productId]: m }))} />
									<span className="ml-1 text-xs text-slate-500">{i.unidade}{i.fator > 1 ? ` (cx c/ ${i.fator})` : ""}</span>
								</td>
								<td className="p-3 text-slate-600">{i.fornecedorNome ?? <span className="text-slate-400">—</span>}</td>
							</tr>
						))}
						{!itens.length && <tr><td colSpan={8} className="p-6 text-center text-slate-500">{carregando ? "Calculando…" : "Nada para comprar agora. 👍"}</td></tr>}
					</tbody>
				</table>
			</div>
			{escolhidos.length > 0 && (
				<div className={`${card} flex flex-wrap items-center gap-3`}>
					<span className="text-sm font-semibold">{escolhidos.length} produto(s) escolhido(s)</span>
					{!fornecedorId && (
						<select value={fornecedorDestino} onChange={(e) => setDestino(e.target.value)} className="rounded-lg border border-slate-300 px-2 py-1.5 text-sm">
							<option value="">Pedir para qual fornecedor?</option>
							{fornecedores.map((f) => <option key={f.id} value={f.id}>{f.nome}</option>)}
						</select>
					)}
					<button disabled={!fornecedorDestino} onClick={() => onGerar(fornecedorDestino, escolhidos.map((i) => ({
						productId: i.productId, descricao: i.descricao, unidade: i.unidade, qtdMilesimos: marcados[i.productId], fator: i.fornecedorId === fornecedorDestino ? i.fator : 1,
						custoCent: i.custo_cent ?? null,
					})))} className={`${btn} ml-auto bg-emerald-600 text-white`}>Montar pedido</button>
				</div>
			)}
		</div>
	);
}

// ----- pedidos -----
function ListaPedidos({ fornecedores, veCusto, onAbrir }: { fornecedores: Fornecedor[]; veCusto: boolean; onAbrir: (id: string) => void }) {
	const [status, setStatus] = useState("ABERTOS");
	const [fornecedorId, setFornecedorId] = useState("");
	const [pedidos, setPedidos] = useState<PedidoResumo[]>([]);
	useEffect(() => {
		api<{ pedidos: PedidoResumo[] }>(`/compras/pedidos?status=${status}&fornecedorId=${fornecedorId}`).then((r) => setPedidos(r.pedidos)).catch(() => {});
	}, [status, fornecedorId]);
	const hoje = hojeBr();
	return (
		<div className="space-y-3">
			<div className="flex flex-wrap items-center gap-2">
				{([["ABERTOS", "Em aberto"], ["RASCUNHO", "Rascunhos"], ["ENVIADO", "Enviados"], ["PARCIAL", "Recebidos em parte"], ["RECEBIDO", "Recebidos"], ["", "Todos"]] as const).map(([k, t]) => (
					<button key={k || "todos"} onClick={() => setStatus(k)} className={`rounded-full px-3 py-1 text-sm font-medium ring-1 ${status === k ? "bg-slate-900 text-white ring-slate-900" : "bg-white text-slate-600 ring-slate-200"}`}>{t}</button>
				))}
				<select value={fornecedorId} onChange={(e) => setFornecedorId(e.target.value)} className="rounded-lg border border-slate-300 px-2 py-1.5 text-sm">
					<option value="">Todos os fornecedores</option>
					{fornecedores.map((f) => <option key={f.id} value={f.id}>{f.nome}</option>)}
				</select>
			</div>
			<div className="overflow-x-auto rounded-2xl bg-white shadow-sm ring-1 ring-slate-200">
				<table className="w-full text-sm">
					<thead className="bg-slate-50 text-left text-xs text-slate-500"><tr><th className="p-3">Nº</th><th className="p-3">Fornecedor</th><th className="p-3">Feito em</th><th className="p-3">Previsão</th><th className="p-3 text-right">Itens</th>{veCusto && <th className="p-3 text-right">Total</th>}<th className="p-3">Situação</th></tr></thead>
					<tbody>
						{pedidos.map((p) => {
							const atrasado = !!p.previsao && p.previsao < hoje && (p.status === "ENVIADO" || p.status === "PARCIAL");
							return (
								<tr key={p.id} onClick={() => onAbrir(p.id)} className="cursor-pointer border-t border-slate-100 hover:bg-slate-50">
									<td className="p-3 font-mono font-semibold">{p.numero}</td>
									<td className="p-3">{p.fornecedor_nome}</td>
									<td className="p-3">{dataBr(p.criado_em)}</td>
									<td className={`p-3 ${atrasado ? "font-semibold text-red-700" : ""}`}>{dataBr(p.previsao)}{atrasado && " (atrasado)"}</td>
									<td className="p-3 text-right">{p.itens}</td>
									{veCusto && <td className="p-3 text-right font-semibold">{brl(p.total_cent ?? 0)}</td>}
									<td className="p-3"><span className={`rounded-full px-2 py-0.5 text-xs font-semibold ${COR[p.status]}`}>{NOME[p.status]}</span></td>
								</tr>
							);
						})}
						{!pedidos.length && <tr><td colSpan={7} className="p-6 text-center text-slate-500">Nenhum pedido aqui.</td></tr>}
					</tbody>
				</table>
			</div>
		</div>
	);
}

function BuscaProduto({ produtos, onEscolher }: { produtos: Product[]; onEscolher: (p: Product) => void }) {
	const [q, setQ] = useState("");
	const achados = useMemo(() => {
		const t = q.trim().toLowerCase();
		if (t.length < 2) return [];
		return produtos.filter((p) => p.descricao.toLowerCase().includes(t) || p.codigo === q.trim() || p.ean === q.trim()).slice(0, 8);
	}, [q, produtos]);
	return (
		<div className="relative">
			<input value={q} onChange={(e) => setQ(e.target.value)} placeholder="+ Incluir produto: buscar por nome, código ou código de barras…" className={inp} />
			{achados.length > 0 && (
				<ul className="absolute z-10 mt-1 w-full overflow-hidden rounded-lg bg-white shadow-lg ring-1 ring-slate-200">
					{achados.map((p) => <li key={p.id}><button onClick={() => { onEscolher(p); setQ(""); }} className="flex w-full justify-between px-3 py-2 text-left text-sm hover:bg-slate-50"><span>{p.descricao}</span><span className="text-xs text-slate-500">{p.unidade}</span></button></li>)}
				</ul>
			)}
		</div>
	);
}

function Pedido({ inicial, cfg, gerente, fornecedores, produtos, onFechar, onReceber, onCriado }: {
	inicial: { id: string | null; fornecedorId?: string; itens?: ItemPedido[] }; cfg: Config; gerente: boolean; fornecedores: Fornecedor[]; produtos: Product[];
	onFechar: () => void; onReceber: (id: string) => void; onCriado: (id: string) => void;
}) {
	const [id, setId] = useState(inicial.id);
	const [numero, setNumero] = useState<number | null>(null);
	const [status, setStatus] = useState<StatusPedido>("RASCUNHO");
	const [fornecedorId, setFornecedorId] = useState(inicial.fornecedorId ?? "");
	const [itens, setItens] = useState<ItemPedido[]>(inicial.itens ?? []);
	const [previsao, setPrevisao] = useState("");
	const [condicao, setCondicao] = useState("");
	const [frete, setFrete] = useState(0);
	const [obs, setObs] = useState("");
	const [recebimentos, setRecebimentos] = useState<{ id: string; origem: string; numero_nota: string | null; criado_em: string; user_nome: string; divergencias: string | null }[]>([]);
	const [erro, setErro] = useState("");
	const [aviso, setAviso] = useState("");
	const [ocupado, setOcupado] = useState(false);
	const [precoNaMsg, setPrecoNaMsg] = useState(false);
	const fornecedor = fornecedores.find((f) => f.id === fornecedorId) ?? null;
	const editavel = status === "RASCUNHO" || (status === "ENVIADO" && gerente);

	const carregar = useCallback(async (pid: string) => {
		const r = await api<{
			pedido: { numero: number; status: StatusPedido; fornecedor_id: string; previsao: string | null; condicao: string | null; frete_cent?: number; obs: string | null };
			itens: { product_id: string; descricao: string; unidade: string | null; fator: number; qtd_milesimos: number; custo_cent?: number; recebido_milesimos: number; codigo_fornecedor: string | null }[];
			recebimentos: typeof recebimentos;
		}>(`/compras/pedidos/${pid}`);
		setNumero(r.pedido.numero); setStatus(r.pedido.status); setFornecedorId(r.pedido.fornecedor_id); setPrevisao(r.pedido.previsao ?? ""); setCondicao(r.pedido.condicao ?? "");
		setFrete(r.pedido.frete_cent ?? 0); setObs(r.pedido.obs ?? ""); setRecebimentos(r.recebimentos);
		setItens(r.itens.map((i) => ({ productId: i.product_id, descricao: i.descricao, unidade: i.unidade ?? "UN", qtdMilesimos: i.qtd_milesimos, fator: i.fator, custoCent: i.custo_cent ?? null, recebido: i.recebido_milesimos, codigoFornecedor: i.codigo_fornecedor })));
	}, []);
	useEffect(() => { if (inicial.id) carregar(inicial.id).catch((e) => setErro((e as Error).message)); }, [inicial.id, carregar]);
	useEffect(() => { if (!inicial.id && fornecedor && !condicao) setCondicao(fornecedor.condicao ?? ""); }, [fornecedor, inicial.id, condicao]);

	const total = itens.reduce((a, i) => a + Math.round(((i.custoCent ?? 0) * i.qtdMilesimos) / 1000), 0) + frete;
	const muda = (k: number, x: Partial<ItemPedido>) => setItens((l) => l.map((i, n) => (n === k ? { ...i, ...x } : i)));
	async function rodar(fn: () => Promise<void>) {
		setErro(""); setAviso(""); setOcupado(true);
		try { await fn(); } catch (e) { setErro((e as Error).message); } finally { setOcupado(false); }
	}
	const corpo = () => ({
		fornecedorId, previsao: previsao || null, condicao, freteCent: frete, obs,
		itens: itens.map((i) => ({ productId: i.productId, qtdMilesimos: i.qtdMilesimos, fator: i.fator, ...(cfg.veCusto && i.custoCent != null ? { custoCent: i.custoCent } : {}) })),
	});
	async function salvar() {
		if (!fornecedorId) throw new Error("Escolha o fornecedor");
		if (!id) {
			const r = await api<{ id: string; numero: number }>("/compras/pedidos", { body: corpo() });
			setId(r.id);
			onCriado(r.id);
			return r.id;
		}
		await api(`/compras/pedidos/${id}`, { method: "PUT", body: corpo() });
		await carregar(id);
		return id;
	}
	const mensagem = () => {
		const linhas = itens.map((i) => {
			const emb = i.fator > 1 && i.qtdMilesimos % (i.fator * 1000) === 0 ? `${i.qtdMilesimos / (i.fator * 1000)} cx c/ ${i.fator}` : `${qtd(i.qtdMilesimos, i.unidade)} ${i.unidade}`;
			const preco = precoNaMsg && i.custoCent ? ` — ${brl(i.custoCent * i.fator)}${i.fator > 1 ? "/cx" : ""}` : "";
			return `• ${emb} × ${i.descricao}${i.codigoFornecedor ? ` (cód. ${i.codigoFornecedor})` : ""}${preco}`;
		});
		return [
			`Olá${fornecedor?.contato ? `, ${fornecedor.contato.split(" ")[0]}` : ""}! Aqui é da ${cfg.loja.nome} (CNPJ ${docFmt(cfg.loja.cnpj)}).`,
			`Segue o pedido de compra nº ${numero}:`, ...linhas,
			condicao ? `Pagamento: ${condicao}` : "", previsao ? `Entrega até: ${dataBr(previsao)}` : "", obs ? `Obs.: ${obs}` : "", "Pode confirmar, por favor?",
		].filter(Boolean).join("\n");
	};
	const imprimir = () => {
		const esc = (s: unknown) => String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);
		api<{ tenant: Record<string, string | null> }>("/tenant").then(({ tenant }) => {
			const cab = cabecalhoLoja(tenant as Parameters<typeof cabecalhoLoja>[0]);
			const w = window.open("", "_blank");
			if (!w) return;
			w.document.write(`<!doctype html><html><head><meta charset="utf-8"><title>Pedido de compra ${numero}</title><style>
@page{size:A4;margin:14mm}body{font:12px sans-serif}h1{font-size:16px;margin:0}table{width:100%;border-collapse:collapse;margin-top:10px}th,td{border-bottom:1px solid #ccc;padding:5px;text-align:left}.r{text-align:right}</style></head><body>
<h1>${esc(cab.loja)}</h1><p>${esc(cab.razao)} · CNPJ ${esc(cab.cnpj)}<br>${cab.endereco.map(esc).join("<br>")}${cab.telefone ? `<br>Tel. ${esc(cab.telefone)}` : ""}</p>
<h2>PEDIDO DE COMPRA Nº ${numero}</h2>
<p><b>Fornecedor:</b> ${esc(fornecedor?.nome)}${fornecedor?.documento ? ` · ${esc(docFmt(fornecedor.documento))}` : ""}<br>
<b>Data:</b> ${new Date().toLocaleDateString("pt-BR")}${previsao ? ` · <b>Entrega até:</b> ${dataBr(previsao)}` : ""}${condicao ? ` · <b>Pagamento:</b> ${esc(condicao)}` : ""}</p>
<table><tr><th>Produto</th><th>Cód. fornecedor</th><th class="r">Quantidade</th>${precoNaMsg ? '<th class="r">Custo</th><th class="r">Total</th>' : ""}</tr>
${itens.map((i) => `<tr><td>${esc(i.descricao)}</td><td>${esc(i.codigoFornecedor ?? "")}</td><td class="r">${qtd(i.qtdMilesimos, i.unidade)} ${esc(i.unidade)}${i.fator > 1 ? ` (${qtd(i.qtdMilesimos / i.fator, "UN")} cx)` : ""}</td>${precoNaMsg ? `<td class="r">${brl(i.custoCent ?? 0)}</td><td class="r">${brl(Math.round(((i.custoCent ?? 0) * i.qtdMilesimos) / 1000))}</td>` : ""}</tr>`).join("")}
${precoNaMsg ? `${frete ? `<tr><td colspan="4">Frete</td><td class="r">${brl(frete)}</td></tr>` : ""}<tr><td colspan="4"><b>Total</b></td><td class="r"><b>${brl(total)}</b></td></tr>` : ""}</table>
${obs ? `<p><b>Obs.:</b> ${esc(obs)}</p>` : ""}<script>print()</script></body></html>`);
			w.document.close();
		});
	};

	return (
		<Modal titulo={id ? `Pedido de compra ${numero ?? ""}` : "Novo pedido de compra"} largo onFechar={onFechar}>
			<div className="flex flex-wrap items-center gap-2">
				{id && <span className={`rounded-full px-2 py-0.5 text-xs font-semibold ${COR[status]}`}>{NOME[status]}</span>}
				{status === "ENVIADO" && !gerente && <span className="text-xs text-slate-500">Pedido enviado: só o gerente altera.</span>}
			</div>
			{erro && <p className="whitespace-pre-line rounded-xl bg-red-50 p-3 text-sm text-red-800">{erro}</p>}
			{aviso && <p className="rounded-xl bg-emerald-50 p-3 text-sm text-emerald-800">{aviso}</p>}
			<fieldset disabled={!editavel} className="grid gap-3 sm:grid-cols-4">
				<label className="text-sm sm:col-span-2">Fornecedor
					<select value={fornecedorId} onChange={(e) => setFornecedorId(e.target.value)} className={inp}>
						<option value="">Escolha…</option>
						{fornecedores.map((f) => <option key={f.id} value={f.id}>{f.nome}</option>)}
					</select>
					{!fornecedores.length && <span className="text-xs text-amber-700">Cadastre o fornecedor na aba Fornecedores{gerente ? "" : " (peça ao gerente)"}.</span>}
				</label>
				<label className="text-sm">Entrega até<input type="date" value={previsao} onChange={(e) => setPrevisao(e.target.value)} className={inp} placeholder={fornecedor?.prazo_dias != null ? `${fornecedor.prazo_dias} dias` : ""} /></label>
				<label className="text-sm">Pagamento<input value={condicao} onChange={(e) => setCondicao(e.target.value)} className={inp} placeholder="28 dias, 30/60…" /></label>
			</fieldset>
			<div className="overflow-x-auto">
				<table className="w-full text-sm">
					<thead className="text-left text-xs text-slate-500"><tr><th className="py-1">Produto</th><th>Quantidade</th><th title="Unidades por caixa do fornecedor">Cx c/</th>{cfg.veCusto && <th>Custo un.</th>}{cfg.veCusto && <th className="text-right">Total</th>}{id && status !== "RASCUNHO" && <th className="text-right">Chegou</th>}<th /></tr></thead>
					<tbody>
						{itens.map((i, k) => (
							<tr key={i.productId + k} className="border-t border-slate-100">
								<td className="py-1 pr-2">{i.descricao}{i.codigoFornecedor && <span className="block text-xs text-slate-400">cód. {i.codigoFornecedor}</span>}</td>
								<td>{editavel ? <CampoQtd valor={i.qtdMilesimos} unidade={i.unidade} onChange={(m) => muda(k, { qtdMilesimos: m })} /> : qtd(i.qtdMilesimos, i.unidade)} <span className="text-xs text-slate-500">{i.unidade}</span></td>
								<td>{editavel ? <input value={i.fator} inputMode="numeric" onChange={(e) => muda(k, { fator: Math.max(Number(so(e.target.value)) || 1, 1) })} className="w-14 rounded border border-slate-200 px-2 py-1" /> : i.fator > 1 ? i.fator : ""}</td>
								{cfg.veCusto && <td>{editavel ? <CampoValor valor={i.custoCent ?? 0} onChange={(c) => muda(k, { custoCent: c })} className="w-24 rounded border border-slate-200 px-2 py-1" /> : brl(i.custoCent ?? 0)}</td>}
								{cfg.veCusto && <td className="text-right">{brl(Math.round(((i.custoCent ?? 0) * i.qtdMilesimos) / 1000))}</td>}
								{id && status !== "RASCUNHO" && <td className={`text-right ${(i.recebido ?? 0) < i.qtdMilesimos ? "text-amber-700" : "text-emerald-700"}`}>{qtd(i.recebido ?? 0, i.unidade)}</td>}
								<td className="text-right">{editavel && <button onClick={() => setItens((l) => l.filter((_, n) => n !== k))} className="text-red-600">✕</button>}</td>
							</tr>
						))}
						{!itens.length && <tr><td colSpan={7} className="py-3 text-slate-500">Inclua os produtos abaixo, ou use a aba “O que comprar”.</td></tr>}
					</tbody>
				</table>
			</div>
			{editavel && <BuscaProduto produtos={produtos} onEscolher={(p) => setItens((l) => [...l, { productId: p.id, descricao: p.descricao, unidade: p.unidade, qtdMilesimos: 1000, fator: 1, custoCent: null }])} />}
			<div className="grid gap-3 sm:grid-cols-4">
				<label className="text-sm sm:col-span-3">Observação para o fornecedor<input disabled={!editavel} value={obs} onChange={(e) => setObs(e.target.value)} className={inp} /></label>
				{cfg.veCusto && <label className="text-sm">Frete / despesas{editavel ? <CampoValor valor={frete} onChange={setFrete} /> : <p className="py-2">{brl(frete)}</p>}</label>}
			</div>
			{cfg.veCusto && <p className="text-right text-lg font-bold">Total {brl(total)}</p>}

			<div className="flex flex-wrap gap-2 border-t border-slate-100 pt-3">
				{editavel && <button disabled={ocupado || !itens.length} onClick={() => rodar(async () => { await salvar(); setAviso("Pedido salvo."); })} className={`${btn} bg-slate-900 text-white`}>{id ? "Salvar" : "Criar pedido"}</button>}
				{id && gerente && (status === "RASCUNHO" || status === "ENVIADO") && (
					<button disabled={ocupado} onClick={() => rodar(async () => {
						const pid = await salvar();
						await api(`/compras/pedidos/${pid}/enviar`, { method: "POST" });
						zap(fornecedor?.telefone ?? null, mensagem());
						await carregar(pid);
					})} className={`${btn} bg-green-600 text-white`}>Enviar pelo WhatsApp</button>
				)}
				{id && <button onClick={imprimir} className={`${btn} bg-slate-100`}>Imprimir / PDF</button>}
				{id && gerente && status === "RASCUNHO" && <button disabled={ocupado} onClick={() => rodar(async () => { await api(`/compras/pedidos/${id}/enviar`, { method: "POST" }); await carregar(id); setAviso("Marcado como enviado."); })} className={`${btn} bg-slate-100`}>Marcar como enviado</button>}
				{id && ["RASCUNHO", "ENVIADO", "PARCIAL"].includes(status) && <button onClick={() => onReceber(id)} className={`${btn} bg-emerald-600 text-white`}>Receber mercadoria</button>}
				{id && gerente && status === "PARCIAL" && <button disabled={ocupado} onClick={() => rodar(async () => { await api(`/compras/pedidos/${id}/encerrar`, { method: "POST" }); await carregar(id); })} className={`${btn} bg-slate-100`} title="O que faltou não vem mais">Encerrar (o resto não vem)</button>}
				{id && gerente && ["RASCUNHO", "ENVIADO", "PARCIAL"].includes(status) && (
					<button disabled={ocupado} onClick={() => { const m = prompt("Motivo do cancelamento:"); if (m !== null) rodar(async () => { await api(`/compras/pedidos/${id}/cancelar`, { body: { motivo: m } }); await carregar(id); }); }} className={`${btn} ml-auto text-red-700`}>Cancelar pedido</button>
				)}
			</div>
			{id && gerente && cfg.veCusto && <label className="flex items-center gap-2 text-xs text-slate-600"><input type="checkbox" checked={precoNaMsg} onChange={(e) => setPrecoNaMsg(e.target.checked)} />Mostrar os preços combinados na mensagem e na impressão</label>}
			{recebimentos.length > 0 && (
				<div className="rounded-xl bg-slate-50 p-3 text-sm">
					<p className="font-semibold">Recebimentos deste pedido</p>
					{recebimentos.map((r) => <p key={r.id}>{new Date(r.criado_em).toLocaleString("pt-BR")} · {r.origem === "XML" ? `NF-e ${r.numero_nota}` : r.numero_nota ? `NF ${r.numero_nota}` : "manual"} · {r.user_nome}{r.divergencias ? <span className="text-amber-700"> · {JSON.parse(r.divergencias).length} diferença(s)</span> : <span className="text-emerald-700"> · conferido</span>}</p>)}
				</div>
			)}
		</Modal>
	);
}

// ----- recebimento -----
function Divergencias({ lista, veCusto }: { lista: Divergencia[]; veCusto: boolean }) {
	if (!lista.length) return <p className="rounded-xl bg-emerald-50 p-3 text-sm font-semibold text-emerald-800">Conferido: chegou exatamente o que foi pedido.</p>;
	return (
		<div className="rounded-xl bg-amber-50 p-3 text-sm text-amber-950">
			<p className="mb-1 font-semibold">Diferenças com o pedido</p>
			<ul className="space-y-0.5">
				{lista.map((d) => (
					<li key={d.productId}>
						<b>{d.descricao}</b>:{" "}
						{d.pedido === 0 ? `não estava no pedido (chegou ${qtd(d.recebido)})` : d.recebido === 0 ? `não veio (pedido ${qtd(d.pedido)})` : d.recebido !== d.pedido ? `pedido ${qtd(d.pedido)}, chegou ${qtd(d.recebido)}` : ""}
						{veCusto && d.custoPedido != null && d.custoNota != null && Math.abs(d.custoNota - d.custoPedido) > 1 && ` preço ${brl(d.custoPedido)} → ${brl(d.custoNota)}`}
					</li>
				))}
			</ul>
		</div>
	);
}

function Receber({ pedidoId, cfg, gerente, fornecedores, produtos, onFechar }: { pedidoId: string | null; cfg: Config; gerente: boolean; fornecedores: Fornecedor[]; produtos: Product[]; onFechar: () => void }) {
	const [pedidos, setPedidos] = useState<PedidoResumo[]>([]);
	const [pid, setPid] = useState(pedidoId ?? "");
	const [fornecedorId, setFornecedorId] = useState("");
	const [itens, setItens] = useState<{ productId: string; descricao: string; unidade: string; pedido: number; qtdMilesimos: number; custoCent: number | null; validade?: string }[]>([]);
	const [numeroNota, setNumeroNota] = useState("");
	const [frete, setFrete] = useState(0);
	const [parcelas, setParcelas] = useState<{ vencimento: string; valorCent: number }[]>([]);
	const [erro, setErro] = useState("");
	const [ocupado, setOcupado] = useState(false);
	const [feito, setFeito] = useState<{ divergencias: Divergencia[]; precos: { descricao: string; precoAtual: number; sugerido: number }[]; contasPagar: number } | null>(null);
	const temFinanceiro = cfg.modulos.includes("FINANCEIRO") && gerente;

	useEffect(() => { api<{ pedidos: PedidoResumo[] }>("/compras/pedidos?status=ABERTOS").then((r) => setPedidos(r.pedidos)).catch(() => {}); }, []);
	useEffect(() => {
		if (!pid) return;
		api<{ itens: { product_id: string; descricao: string; unidade: string | null; qtd_milesimos: number; recebido_milesimos: number; custo_cent?: number }[]; pedido: { fornecedor_id: string } }>(`/compras/pedidos/${pid}`)
			.then((r) => {
				setFornecedorId(r.pedido.fornecedor_id);
				setItens(r.itens.filter((i) => i.recebido_milesimos < i.qtd_milesimos).map((i) => ({
					productId: i.product_id, descricao: i.descricao, unidade: i.unidade ?? "UN", pedido: i.qtd_milesimos - i.recebido_milesimos, qtdMilesimos: i.qtd_milesimos - i.recebido_milesimos, custoCent: i.custo_cent ?? null,
				})));
			})
			.catch((e) => setErro((e as Error).message));
	}, [pid]);
	const total = itens.reduce((a, i) => a + Math.round(((i.custoCent ?? 0) * i.qtdMilesimos) / 1000), 0) + frete;
	const muda = (k: number, x: Partial<(typeof itens)[number]>) => setItens((l) => l.map((i, n) => (n === k ? { ...i, ...x } : i)));
	async function confirmar() {
		setErro(""); setOcupado(true);
		try {
			const r = await api<{ divergencias: Divergencia[]; precos: { descricao: string; precoAtual: number; sugerido: number }[]; contasPagar: number }>("/compras/recebimentos", {
				body: {
					pedidoId: pid || null, fornecedorId: pid ? null : fornecedorId || null, numeroNota, freteCent: frete,
					itens: itens.filter((i) => i.qtdMilesimos > 0).map((i) => ({ productId: i.productId, qtdMilesimos: i.qtdMilesimos, validade: i.validade || null, ...(cfg.veCusto && i.custoCent != null ? { custoCent: i.custoCent } : {}) })),
					parcelas: temFinanceiro ? parcelas : [],
				},
			});
			setFeito(r);
		} catch (e) { setErro((e as Error).message); } finally { setOcupado(false); }
	}
	if (feito) {
		return (
			<Modal titulo="Mercadoria recebida" onFechar={onFechar}>
				<p className="text-sm">Entrou no estoque{cfg.veCusto ? " e o custo médio foi atualizado" : ""}.{feito.contasPagar ? ` ${feito.contasPagar} conta(s) a pagar lançada(s) no Financeiro.` : ""}</p>
				{pid && <Divergencias lista={feito.divergencias} veCusto={cfg.veCusto} />}
				{feito.precos.length > 0 && (
					<div className="rounded-xl bg-sky-50 p-3 text-sm text-sky-950">
						<p className="font-semibold">O custo subiu e a margem ficou baixa:</p>
						{feito.precos.map((p) => <p key={p.descricao}>{p.descricao}: vende a {brl(p.precoAtual)}, sugerido {brl(p.sugerido)}</p>)}
						<p className="mt-1 text-xs">Aceite ou ajuste em Compras › Preços sugeridos.</p>
					</div>
				)}
				<button onClick={onFechar} className={`${btn} w-full bg-slate-900 text-white`}>Fechar</button>
			</Modal>
		);
	}
	return (
		<Modal titulo="Receber mercadoria" largo onFechar={onFechar}>
			{gerente && <p className="rounded-lg bg-slate-50 p-2 text-xs text-slate-600">Tem o arquivo XML da nota? Use <b>Estoque › Importar NF-e</b>: lá você escolhe o pedido e a conferência é automática.</p>}
			<div className="grid gap-3 sm:grid-cols-3">
				<label className="text-sm">Pedido
					<select value={pid} onChange={(e) => { setPid(e.target.value); if (!e.target.value) setItens([]); }} className={inp}>
						<option value="">Sem pedido</option>
						{pedidos.map((p) => <option key={p.id} value={p.id}>Nº {p.numero} · {p.fornecedor_nome}</option>)}
					</select>
				</label>
				<label className="text-sm">Fornecedor
					<select disabled={!!pid} value={fornecedorId} onChange={(e) => setFornecedorId(e.target.value)} className={inp}>
						<option value="">Escolha…</option>
						{fornecedores.map((f) => <option key={f.id} value={f.id}>{f.nome}</option>)}
					</select>
				</label>
				<label className="text-sm">Nº da nota (se tiver)<input value={numeroNota} onChange={(e) => setNumeroNota(e.target.value)} className={inp} /></label>
			</div>
			<table className="w-full text-sm">
				<thead className="text-left text-xs text-slate-500"><tr><th className="py-1">Produto</th>{pid && <th className="text-right">Pedido</th>}<th>Chegou</th>{cfg.veCusto && <th>Custo un. (nota)</th>}<th title="Opcional: aparece em Estoque › Validade">Validade</th><th /></tr></thead>
				<tbody>
					{itens.map((i, k) => (
						<tr key={i.productId + k} className="border-t border-slate-100">
							<td className="py-1">{i.descricao}</td>
							{pid && <td className="text-right text-slate-500">{i.pedido ? `${qtd(i.pedido, i.unidade)} ${i.unidade}` : "fora do pedido"}</td>}
							<td className="pl-3"><CampoQtd valor={i.qtdMilesimos} unidade={i.unidade} onChange={(m) => muda(k, { qtdMilesimos: m })} /> <button onClick={() => muda(k, { qtdMilesimos: 0 })} className="text-xs text-slate-400" title="Não veio">não veio</button></td>
							{cfg.veCusto && <td><CampoValor valor={i.custoCent ?? 0} onChange={(c) => muda(k, { custoCent: c })} className="w-24 rounded border border-slate-200 px-2 py-1" /></td>}
							<td><input type="date" value={i.validade ?? ""} onChange={(e) => muda(k, { validade: e.target.value })} className="w-36 rounded border border-slate-200 px-2 py-1" /></td>
							<td className="text-right"><button onClick={() => setItens((l) => l.filter((_, n) => n !== k))} className="text-red-600">✕</button></td>
						</tr>
					))}
				</tbody>
			</table>
			<BuscaProduto produtos={produtos} onEscolher={(p) => setItens((l) => [...l, { productId: p.id, descricao: p.descricao, unidade: p.unidade, pedido: 0, qtdMilesimos: 1000, custoCent: null }])} />
			{cfg.veCusto && (
				<div className="flex flex-wrap items-end gap-3">
					<label className="text-sm">Frete / despesas (entra no custo)<CampoValor valor={frete} onChange={setFrete} className="w-32 rounded-lg border border-slate-300 px-3 py-2 text-sm" /></label>
					<p className="ml-auto text-lg font-bold">Total {brl(total)}</p>
				</div>
			)}
			{temFinanceiro && (
				<div className="space-y-2 rounded-xl bg-slate-50 p-3 text-sm">
					<p className="font-semibold">Contas a pagar (Financeiro)</p>
					{parcelas.map((p, k) => (
						<div key={k} className="flex gap-2">
							<input type="date" value={p.vencimento} onChange={(e) => setParcelas((l) => l.map((x, n) => (n === k ? { ...x, vencimento: e.target.value } : x)))} className="rounded-lg border border-slate-300 px-2 py-1" />
							<CampoValor valor={p.valorCent} onChange={(c) => setParcelas((l) => l.map((x, n) => (n === k ? { ...x, valorCent: c } : x)))} className="w-28 rounded-lg border border-slate-300 px-2 py-1" />
							<button onClick={() => setParcelas((l) => l.filter((_, n) => n !== k))} className="text-red-600">✕</button>
						</div>
					))}
					<div className="flex flex-wrap gap-2">
						{[1, 2, 3].map((n) => (
							<button key={n} onClick={() => {
								const base = Math.floor(total / n);
								setParcelas(Array.from({ length: n }, (_, k) => ({ vencimento: new Date(Date.parse(`${hojeBr()}T12:00:00Z`) + 30 * (k + 1) * 86400e3).toISOString().slice(0, 10), valorCent: k === n - 1 ? total - base * (n - 1) : base })));
							}} className="rounded-lg bg-white px-3 py-1 ring-1 ring-slate-200">{n === 1 ? "30 dias" : n === 2 ? "30/60" : "30/60/90"}</button>
						))}
						<span className="self-center text-xs text-slate-500">Deixe vazio se foi à vista ou se vai lançar depois.</span>
					</div>
				</div>
			)}
			{erro && <p className="whitespace-pre-line text-sm text-red-700">{erro}</p>}
			<button disabled={ocupado || !itens.some((i) => i.qtdMilesimos > 0) || (!pid && !fornecedorId)} onClick={confirmar} className={`${btn} w-full bg-emerald-600 text-white`}>{ocupado ? "Registrando…" : "Dar entrada no estoque"}</button>
		</Modal>
	);
}

function ListaRecebimentos({ veCusto, gerente }: { veCusto: boolean; gerente: boolean }) {
	const [lista, setLista] = useState<{ id: string; origem: string; numero_nota: string | null; total_cent?: number; divergencias: string | null; user_nome: string; criado_em: string; pedido_numero: number | null; fornecedor_nome: string | null; itens: number }[]>([]);
	const [aberto, setAberto] = useState<string | null>(null);
	const [det, setDet] = useState<{ itens: { descricao: string; qtd_milesimos: number; custo_cent?: number; custo_anterior?: number | null; custo_medio?: number | null }[] } | null>(null);
	useEffect(() => { api<{ recebimentos: typeof lista }>("/compras/recebimentos").then((r) => setLista(r.recebimentos)).catch(() => {}); }, []);
	useEffect(() => { if (aberto) api<typeof det>(`/compras/recebimentos/${aberto}`).then(setDet).catch(() => {}); }, [aberto]);
	return (
		<div className="space-y-2">
			{gerente && <p className="text-xs text-slate-500">As notas importadas pelo XML (Estoque › Importar NF-e) também aparecem aqui.</p>}
			<div className="overflow-x-auto rounded-2xl bg-white shadow-sm ring-1 ring-slate-200">
				<table className="w-full text-sm">
					<thead className="bg-slate-50 text-left text-xs text-slate-500"><tr><th className="p-3">Quando</th><th className="p-3">Fornecedor</th><th className="p-3">Nota</th><th className="p-3">Pedido</th><th className="p-3 text-right">Itens</th>{veCusto && <th className="p-3 text-right">Total</th>}<th className="p-3">Conferência</th><th className="p-3">Quem</th></tr></thead>
					<tbody>
						{lista.map((r) => {
							const div: Divergencia[] = r.divergencias ? JSON.parse(r.divergencias) : [];
							return (
								<tr key={r.id} onClick={() => { setDet(null); setAberto(aberto === r.id ? null : r.id); }} className="cursor-pointer border-t border-slate-100 align-top hover:bg-slate-50">
									<td className="p-3">{new Date(r.criado_em).toLocaleString("pt-BR", { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" })}</td>
									<td className="p-3">{r.fornecedor_nome ?? "—"}</td>
									<td className="p-3">{r.origem === "XML" ? `NF-e ${r.numero_nota}` : r.numero_nota ? `NF ${r.numero_nota}` : "manual"}</td>
									<td className="p-3">{r.pedido_numero ?? ""}</td>
									<td className="p-3 text-right">{r.itens}</td>
									{veCusto && <td className="p-3 text-right">{brl(r.total_cent ?? 0)}</td>}
									<td className="p-3">{!r.pedido_numero ? "" : div.length ? <span className="text-amber-700">{div.length} diferença(s)</span> : <span className="text-emerald-700">ok</span>}
										{aberto === r.id && div.length > 0 && <div className="mt-2"><Divergencias lista={div} veCusto={veCusto} /></div>}
										{aberto === r.id && det && (
											<ul className="mt-2 text-xs text-slate-600">{det.itens.map((i, k) => <li key={k}>{qtd(i.qtd_milesimos)} × {i.descricao}{veCusto && i.custo_cent != null ? ` · ${brl(i.custo_cent)}${i.custo_medio != null ? ` (médio ${i.custo_anterior != null ? `${brl(i.custo_anterior)} → ` : ""}${brl(i.custo_medio)})` : ""}` : ""}</li>)}</ul>
										)}
									</td>
									<td className="p-3">{r.user_nome}</td>
								</tr>
							);
						})}
						{!lista.length && <tr><td colSpan={8} className="p-6 text-center text-slate-500">Nenhuma mercadoria recebida ainda.</td></tr>}
					</tbody>
				</table>
			</div>
		</div>
	);
}

// ----- fornecedores -----
function Fornecedores({ lista, gerente, veCusto, onMudou }: { lista: Fornecedor[]; gerente: boolean; veCusto: boolean; onMudou: () => void }) {
	const [editando, setEditando] = useState<Partial<Fornecedor> | null>(null);
	const [vendidos, setVendidos] = useState<{ id: string; produtos: { product_id: string; descricao: string; unidade: string; codigo_fornecedor: string | null; fator: number; ultimo_custo_cent?: number; ultima_compra_em: string | null }[] } | null>(null);
	const [erro, setErro] = useState("");
	const [busca, setBusca] = useState<{ carregando: boolean; aviso: string; razao?: string } | null>(null);
	async function buscarCnpj() {
		const cnpj = so(editando?.documento);
		if (cnpj.length !== 14) return setBusca({ carregando: false, aviso: "Digite os 14 números do CNPJ." });
		setBusca({ carregando: true, aviso: "" });
		try {
			const r = await api<{ dados: { razaoSocial: string; nomeFantasia: string | null; situacao: string | null; telefone: string | null; email: string | null; endereco: string | null; municipio: string | null; uf: string | null }; jaCadastrado: { id: string; nome: string } | null }>(`/compras/cnpj/${cnpj}`);
			const d = r.dados;
			setEditando((v) => ({
				...v,
				nome: v?.nome?.trim() ? v.nome : d.nomeFantasia || d.razaoSocial,
				telefone: v?.telefone?.trim() ? v.telefone : d.telefone,
				email: v?.email?.trim() ? v.email : d.email,
				obs: v?.obs?.trim() ? v.obs : [d.nomeFantasia && d.nomeFantasia !== d.razaoSocial ? d.razaoSocial : null, d.endereco, d.municipio && `${d.municipio}/${d.uf ?? ""}`].filter(Boolean).join(" · ") || null,
			}));
			const avisos = [
				d.situacao && d.situacao !== "ATIVA" ? `Atenção: situação na Receita Federal: ${d.situacao}.` : "",
				r.jaCadastrado && r.jaCadastrado.id !== editando?.id ? `Este CNPJ já está cadastrado como “${r.jaCadastrado.nome}”.` : "",
			].filter(Boolean).join(" ");
			setBusca({ carregando: false, aviso: avisos, razao: d.razaoSocial });
		} catch (x) {
			setBusca({ carregando: false, aviso: (x as Error).message });
		}
	}
	async function salvar() {
		setErro("");
		const e = editando!;
		const corpo = { documento: e.documento ?? "", nome: e.nome ?? "", contato: e.contato ?? "", telefone: e.telefone ?? "", email: e.email ?? "", prazoDias: e.prazo_dias ?? null, condicao: e.condicao ?? "", obs: e.obs ?? "", ativo: e.ativo !== 0 };
		try {
			if (e.id) await api(`/compras/fornecedores/${e.id}`, { method: "PUT", body: corpo });
			else await api("/compras/fornecedores", { body: corpo });
			setEditando(null);
			onMudou();
		} catch (x) { setErro((x as Error).message); }
	}
	const up = (x: Partial<Fornecedor>) => setEditando((v) => ({ ...v, ...x }));
	return (
		<div className="space-y-3">
			{gerente && <button onClick={() => { setBusca(null); setEditando({ ativo: 1 }); }} className={`${btn} bg-slate-900 text-white`}>+ Novo fornecedor</button>}
			<div className="overflow-x-auto rounded-2xl bg-white shadow-sm ring-1 ring-slate-200">
				<table className="w-full text-sm">
					<thead className="bg-slate-50 text-left text-xs text-slate-500"><tr><th className="p-3">Fornecedor</th><th className="p-3">Contato</th><th className="p-3">Prazo</th><th className="p-3">Pagamento</th><th className="p-3 text-right">Produtos</th><th className="p-3">Última compra</th><th /></tr></thead>
					<tbody>
						{lista.map((f) => (
							<tr key={f.id} className={`border-t border-slate-100 ${f.ativo ? "" : "text-slate-400"}`}>
								<td className="p-3"><b>{f.nome}</b><div className="text-xs text-slate-500">{f.documento ? docFmt(f.documento) : ""}{f.ativo ? "" : " · inativo"}</div></td>
								<td className="p-3">{f.contato}<div className="text-xs text-slate-500">{f.telefone ? telFmt(f.telefone) : ""}{f.email ? ` · ${f.email}` : ""}</div></td>
								<td className="p-3">{f.prazo_dias != null ? `${f.prazo_dias} dia(s)` : ""}</td>
								<td className="p-3">{f.condicao}</td>
								<td className="p-3 text-right"><button onClick={() => api<NonNullable<typeof vendidos>>(`/compras/fornecedores/${f.id}/produtos`).then((r) => setVendidos({ ...r, id: f.id }))} className="font-semibold text-sky-800 underline">{f.produtos ?? 0}</button></td>
								<td className="p-3">{dataBr(f.ultima_compra)}</td>
								<td className="p-3 text-right">{gerente && <button onClick={() => { setBusca(null); setEditando(f); }} className="text-sm font-semibold text-sky-800">Editar</button>}</td>
							</tr>
						))}
						{!lista.length && <tr><td colSpan={7} className="p-6 text-center text-slate-500">Nenhum fornecedor. Eles também são cadastrados sozinhos ao importar o XML de uma nota de compra.</td></tr>}
					</tbody>
				</table>
			</div>
			{editando && (
				<Modal titulo={editando.id ? "Editar fornecedor" : "Novo fornecedor"} onFechar={() => setEditando(null)}>
					<div className="grid gap-3 sm:grid-cols-2">
						<label className="text-sm sm:col-span-2">Nome<input value={editando.nome ?? ""} onChange={(e) => up({ nome: e.target.value })} className={inp} /></label>
						<label className="text-sm">CNPJ / CPF
							<div className="flex gap-1">
								<input value={editando.documento ?? ""} onChange={(e) => up({ documento: e.target.value })} onKeyDown={(e) => e.key === "Enter" && buscarCnpj()} inputMode="numeric" className={inp} />
								<button type="button" disabled={busca?.carregando} onClick={buscarCnpj} className="shrink-0 rounded-lg bg-sky-50 px-3 text-sm font-semibold text-sky-800 ring-1 ring-sky-200 disabled:opacity-50" title="Preenche nome, telefone e e-mail com os dados da Receita Federal">
									{busca?.carregando ? "…" : "Buscar"}
								</button>
							</div>
						</label>
						<label className="text-sm">Vendedor / contato<input value={editando.contato ?? ""} onChange={(e) => up({ contato: e.target.value })} className={inp} /></label>
						<label className="text-sm">WhatsApp<input value={editando.telefone ?? ""} onChange={(e) => up({ telefone: e.target.value })} inputMode="tel" className={inp} placeholder="(11) 98888-7777" /></label>
						<label className="text-sm">E-mail<input value={editando.email ?? ""} onChange={(e) => up({ email: e.target.value })} className={inp} /></label>
						<label className="text-sm">Prazo de entrega (dias)<input value={editando.prazo_dias ?? ""} onChange={(e) => up({ prazo_dias: e.target.value === "" ? null : Number(so(e.target.value)) })} inputMode="numeric" className={inp} /></label>
						<label className="text-sm">Pagamento<input value={editando.condicao ?? ""} onChange={(e) => up({ condicao: e.target.value })} className={inp} placeholder="28 dias, 30/60…" /></label>
						<label className="text-sm sm:col-span-2">Observação<input value={editando.obs ?? ""} onChange={(e) => up({ obs: e.target.value })} className={inp} /></label>
						{editando.id && <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={editando.ativo !== 0} onChange={(e) => up({ ativo: e.target.checked ? 1 : 0 })} />Ativo</label>}
					</div>
					{busca?.razao && <p className="text-xs text-slate-500">Receita Federal: {busca.razao}. Confira os dados e salve.</p>}
					{busca?.aviso && <p className="rounded-lg bg-amber-50 p-2 text-sm text-amber-900">{busca.aviso}</p>}
					{erro && <p className="text-sm text-red-700">{erro}</p>}
					<button onClick={salvar} className={`${btn} w-full bg-slate-900 text-white`}>Salvar</button>
				</Modal>
			)}
			{vendidos && (
				<Modal titulo="Produtos deste fornecedor" onFechar={() => setVendidos(null)}>
					<table className="w-full text-sm">
						<thead className="text-left text-xs text-slate-500"><tr><th>Produto</th><th>Cód. dele</th><th>Cx c/</th>{veCusto && <th className="text-right">Último custo</th>}<th>Última compra</th></tr></thead>
						<tbody>{vendidos.produtos.map((p) => <tr key={p.product_id} className="border-t border-slate-100"><td className="py-1">{p.descricao}</td><td>{p.codigo_fornecedor}</td><td>{p.fator > 1 ? p.fator : ""}</td>{veCusto && <td className="text-right">{p.ultimo_custo_cent != null ? brl(p.ultimo_custo_cent) : ""}</td>}<td>{dataBr(p.ultima_compra_em)}</td></tr>)}</tbody>
					</table>
					{!vendidos.produtos.length && <p className="text-sm text-slate-500">O sistema aprende os produtos a cada compra recebida deste fornecedor.</p>}
				</Modal>
			)}
		</div>
	);
}

// ----- preços sugeridos -----
function PrecosSugeridos() {
	const [r, setR] = useState<{ margemPadraoPct: number; produtos: { id: string; descricao: string; unidade: string; preco_cent: number; custo_cent: number | null; preco_sugerido_cent: number; margemAtualPct: number | null; margemPct: number }[] } | null>(null);
	const [novo, setNovo] = useState<Record<string, number>>({});
	const [msg, setMsg] = useState("");
	const carregar = useCallback(() => { api<NonNullable<typeof r>>("/compras/precos").then((x) => { setR(x); setNovo({}); }).catch(() => {}); }, []);
	useEffect(carregar, [carregar]);
	if (!r) return null;
	const aplicar = (ids: string[]) => api("/compras/precos/aplicar", { body: { itens: ids.map((id) => ({ productId: id, ...(novo[id] ? { precoCent: novo[id] } : {}) })) } }).then(() => { setMsg(`${ids.length} preço(s) atualizado(s). O caixa recebe o preço novo na próxima sincronização.`); carregar(); });
	return (
		<div className="space-y-3">
			<p className="text-sm text-slate-600">Quando o custo sobe numa compra e a margem fica abaixo da desejada ({String(r.margemPadraoPct).replace(".", ",")}% sobre o custo, em Configuração), o sistema sugere o preço novo. Nada muda sem você aceitar.</p>
			{msg && <p className="rounded-xl bg-emerald-50 p-3 text-sm text-emerald-800">{msg}</p>}
			<div className="overflow-x-auto rounded-2xl bg-white shadow-sm ring-1 ring-slate-200">
				<table className="w-full text-sm">
					<thead className="bg-slate-50 text-left text-xs text-slate-500"><tr><th className="p-3">Produto</th><th className="p-3 text-right">Custo médio</th><th className="p-3 text-right">Preço atual</th><th className="p-3 text-right">Margem atual</th><th className="p-3">Preço novo</th><th /></tr></thead>
					<tbody>
						{r.produtos.map((p) => (
							<tr key={p.id} className="border-t border-slate-100">
								<td className="p-3">{p.descricao}</td>
								<td className="p-3 text-right">{p.custo_cent != null ? brl(p.custo_cent) : ""}</td>
								<td className="p-3 text-right">{brl(p.preco_cent)}</td>
								<td className="p-3 text-right text-red-700">{p.margemAtualPct != null ? `${p.margemAtualPct.toFixed(0)}%` : ""}</td>
								<td className="p-3"><CampoValor valor={novo[p.id] ?? p.preco_sugerido_cent} onChange={(c) => setNovo((x) => ({ ...x, [p.id]: c }))} className="w-24 rounded border border-slate-200 px-2 py-1" /> <span className="text-xs text-slate-500">({p.margemPct}%)</span></td>
								<td className="p-3 text-right whitespace-nowrap">
									<button onClick={() => aplicar([p.id])} className="font-semibold text-emerald-700">Aceitar</button>
									<button onClick={() => api("/compras/precos/descartar", { body: { ids: [p.id] } }).then(carregar)} className="ml-3 text-slate-500">Manter o atual</button>
								</td>
							</tr>
						))}
						{!r.produtos.length && <tr><td colSpan={6} className="p-6 text-center text-slate-500">Nenhum preço para revisar.</td></tr>}
					</tbody>
				</table>
			</div>
			{r.produtos.length > 1 && <button onClick={() => aplicar(r.produtos.map((p) => p.id))} className={`${btn} bg-emerald-600 text-white`}>Aceitar todos</button>}
		</div>
	);
}

// ----- relatório e configuração -----
function Relatorio({ onAbrir }: { onAbrir: (id: string) => void }) {
	const hoje = hojeBr();
	const [de, setDe] = useState(hoje.slice(0, 8) + "01");
	const [ate, setAte] = useState(hoje);
	const [r, setR] = useState<{
		recebimentos: number; totalCent: number; freteCent: number; porFornecedor: { fornecedor: string; qtd: number; total: number }[]; produtos: { descricao: string; qtd: number; total: number }[];
		atrasados: { id: string; numero: number; previsao: string; fornecedor_nome: string; telefone: string | null }[]; margemBaixa: { id: string; descricao: string; preco_cent: number; custo_cent: number; margemPct: number; desejadaPct: number }[];
	} | null>(null);
	useEffect(() => { api<NonNullable<typeof r>>(`/compras/relatorio?de=${de}&ate=${ate}`).then(setR).catch(() => {}); }, [de, ate]);
	return (
		<div className="space-y-3">
			<div className="flex flex-wrap items-center gap-2 text-sm">De <input type="date" value={de} onChange={(e) => setDe(e.target.value)} className="rounded-lg border border-slate-300 px-2 py-1" /> até <input type="date" value={ate} onChange={(e) => setAte(e.target.value)} className="rounded-lg border border-slate-300 px-2 py-1" /></div>
			{r && (
				<>
					<div className="grid gap-3 sm:grid-cols-3">
						<div className={card}><p className="text-xs text-slate-500">Comprado no período</p><p className="text-2xl font-bold">{brl(r.totalCent)}</p><p className="text-xs text-slate-500">frete {brl(r.freteCent)}</p></div>
						<div className={card}><p className="text-xs text-slate-500">Recebimentos</p><p className="text-2xl font-bold">{r.recebimentos}</p></div>
						<div className={card}><p className="text-xs text-slate-500">Pedidos atrasados</p><p className={`text-2xl font-bold ${r.atrasados.length ? "text-red-700" : ""}`}>{r.atrasados.length}</p></div>
					</div>
					{r.atrasados.length > 0 && (
						<div className={card}>
							<h3 className="mb-2 font-semibold">Pedidos atrasados</h3>
							{r.atrasados.map((p) => <p key={p.id} className="text-sm"><button onClick={() => onAbrir(p.id)} className="font-semibold text-sky-800 underline">Pedido {p.numero}</button> · {p.fornecedor_nome} · previsto {dataBr(p.previsao)}{p.telefone && <> · <button onClick={() => zap(p.telefone, `Olá! Aqui é da loja. O pedido nº ${p.numero} estava previsto para ${dataBr(p.previsao)}. Tem previsão de entrega?`)} className="text-green-700 underline">cobrar no WhatsApp</button></>}</p>)}
						</div>
					)}
					<div className="grid gap-3 sm:grid-cols-2">
						<div className={card}>
							<h3 className="mb-2 font-semibold">Por fornecedor</h3>
							<table className="w-full text-sm"><tbody>{r.porFornecedor.map((f) => <tr key={f.fornecedor} className="border-t border-slate-100"><td className="py-1">{f.fornecedor}</td><td className="text-right">{f.qtd}×</td><td className="text-right font-medium">{brl(f.total)}</td></tr>)}</tbody></table>
							{!r.porFornecedor.length && <p className="text-sm text-slate-500">Nada no período.</p>}
						</div>
						<div className={card}>
							<h3 className="mb-2 font-semibold">Produtos mais comprados</h3>
							<table className="w-full text-sm"><tbody>{r.produtos.map((p) => <tr key={p.descricao} className="border-t border-slate-100"><td className="py-1">{p.descricao}</td><td className="text-right">{qtd(p.qtd, "KG")}</td><td className="text-right font-medium">{brl(p.total)}</td></tr>)}</tbody></table>
							{!r.produtos.length && <p className="text-sm text-slate-500">Nada no período.</p>}
						</div>
					</div>
					<div className={card}>
						<h3 className="mb-2 font-semibold">Margem muito baixa (menos da metade da desejada)</h3>
						<table className="w-full text-sm"><tbody>{r.margemBaixa.map((p) => <tr key={p.id} className="border-t border-slate-100"><td className="py-1">{p.descricao}</td><td className="text-right">custo {brl(p.custo_cent)}</td><td className="text-right">vende {brl(p.preco_cent)}</td><td className="text-right font-semibold text-red-700">{p.margemPct.toFixed(0)}%</td></tr>)}</tbody></table>
						{!r.margemBaixa.length && <p className="text-sm text-slate-500">Nenhum produto com margem muito baixa.</p>}
					</div>
				</>
			)}
		</div>
	);
}

function Configuracao({ cfg, onSalvo }: { cfg: Config; onSalvo: () => void }) {
	const [margem, setMargem] = useState(String(cfg.margemPct).replace(".", ","));
	const [dias, setDias] = useState(String(cfg.diasCobertura));
	const [operador, setOperador] = useState(cfg.operadorVeCusto);
	const auto = !!cfg.buscaAutomatica;
	const [msg, setMsg] = useState("");
	return (
		<div className={`${card} max-w-xl space-y-3`}>
			<label className="block text-sm">Margem desejada sobre o custo (%)<input value={margem} onChange={(e) => setMargem(e.target.value)} inputMode="decimal" className={`${inp} w-32`} />
				<span className="block text-xs text-slate-500">Ex.: 50% → custo R$ 10,00 vende a R$ 15,00. Base para sugerir preço novo quando o custo sobe.</span></label>
			<label className="block text-sm">A sugestão de compra cobre quantos dias de venda?<input value={dias} onChange={(e) => setDias(so(e.target.value))} inputMode="numeric" className={`${inp} w-32`} /></label>
			<label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={operador} onChange={(e) => setOperador(e.target.checked)} />Operadores podem ver os custos e preços de compra</label>
			<p className="text-xs text-slate-500">Operadores sempre podem montar pedidos em rascunho e receber mercadoria. Enviar e cancelar pedidos, cadastrar fornecedores e aceitar preços é do gerente.</p>
			<div className="text-sm">Notas na SEFAZ
				<span className="block text-xs text-slate-500">
					{auto
						? <>Busca automática ligada: as notas de compra chegam sozinhas, uma vez por dia. Quando chega o resumo de uma nota, a próxima busca vem em 1 hora para trazer o XML. Você também pode clicar em "Buscar agora" (no máximo 1 vez por hora).</>
						: <>As notas são buscadas quando você clica em "Buscar agora" (Compras › Notas na SEFAZ), no máximo 1 vez por hora. No teste grátis a busca é só pelo botão: ao contratar o Compras, as notas passam a chegar sozinhas todo dia.</>}
				</span>
			</div>
			<button onClick={() => api("/compras/config", { method: "PUT", body: { margemPct: Number(margem.replace(",", ".")) || 0, diasCobertura: Number(dias) || 30, operadorVeCusto: operador } }).then(() => { setMsg("Configuração salva."); onSalvo(); }).catch((e) => setMsg((e as Error).message))} className={`${btn} bg-slate-900 text-white`}>Salvar</button>
			{msg && <p className="text-sm text-emerald-700">{msg}</p>}
		</div>
	);
}
