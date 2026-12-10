import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { api, ApiError, brl, parseCent, type Me, type Product, semNfce } from "../lib/api";
import { enfileirar, lerFila, sincronizar, type VendaLocal } from "../lib/fila";
import { kvGet, kvSet } from "../lib/idb";
import Cupom, { type CupomDados } from "../components/Cupom";
import { mensagemVigente, useLogoLoja, cabecalhoLoja } from "../lib/cupomLoja";
import { imprimirCupom } from "../lib/impressao";
import LeitorCamera, { cameraDisponivel } from "../components/LeitorCamera";

/** Aparelho com tela de toque como principal (celular/tablet). */
const TOQUE = typeof matchMedia !== "undefined" && matchMedia("(pointer: coarse)").matches;
import UltimasVendas from "../components/UltimasVendas";
import Troca, { ComprovanteTroca, type ResultadoTroca } from "../components/Troca";
import { agruparGrades, EscolherGrade, faixaPreco } from "../components/Grade";
import { caixaAtual } from "../lib/estado";
import { aplicarPromocoes, descontoPagamento, descreverPromocao, promocaoPagamento, usePromocoes, vigente, type Promocao } from "../lib/promocoes";
import { normalizarChavePix } from "../lib/pix";
import { CobrancaPix, CobrancaPixAuto, EnviarWhatsApp } from "../components/PixWhats";
import { useClientes, disponivel, type Cliente } from "../lib/clientes";
import { LancarFiado, NovoClienteRapido, ReceberFiado, ReciboFiado, SeletorCliente, type Recibo } from "../components/Fiado";
import { AbrirCaixa, ImpressaoFechamento, JanelaCaixa, type CaixaAberto, type Relatorio } from "../components/Caixa";

interface ItemCarrinho {
	product: Product;
	qtdMilesimos: number;
	precoCent: number;
	/** Desconto manual (F4), dentro do limite do operador. */
	descontoCent: number;
	/** Desconto de promoção (calculado sozinho; fora do limite do operador). */
	promoCent?: number;
	promocaoId?: string | null;
	promoNome?: string | null;
	/** Preço combinado no orçamento (dentro da validade): a promoção é a do orçamento, não a de hoje. */
	fixo?: boolean;
}

/** Desconto por forma de pagamento escolhido no pagamento (pago tudo nas formas da promoção). */
interface PromoPagamento { descontoCent: number; promocaoId: string; nome: string }

type Forma = VendaLocal["pagamentos"][number]["forma"];
const FORMAS: { forma: Forma; rotulo: string; tecla: string }[] = [
	{ forma: "DINHEIRO", rotulo: "Dinheiro", tecla: "D" },
	{ forma: "PIX", rotulo: "Pix", tecla: "P" },
	{ forma: "DEBITO", rotulo: "Débito", tecla: "B" },
	{ forma: "CREDITO", rotulo: "Crédito", tecla: "C" },
	{ forma: "FIADO", rotulo: "Fiado", tecla: "F" },
	{ forma: "VALE", rotulo: "Vale-troca", tecla: "V" },
];

interface ItemCopia { product_id: string; descricao: string; unidade: string; qtd_milesimos: number; preco_cent: number; cancelado_em?: string | null }
interface CopiaComandas { agora: string; comandas: { id: string; numero: number; nome: string | null; itens: ItemCopia[] }[] }

const brutoItem = (i: ItemCarrinho) => Math.round((i.precoCent * i.qtdMilesimos) / 1000);
const subtotalItem = (i: ItemCarrinho) => brutoItem(i) - i.descontoCent - (i.promoCent ?? 0);
const fmtQtd = (m: number, un: string) => (un === "UN" || un === "CX" || un === "PC" ? String(m / 1000) : (m / 1000).toFixed(3).replace(".", ","));

/** Catálogo guardado no aparelho (IndexedDB) + sincronização incremental (?since=). Funciona sem internet. */
function useCatalogo(tenantId: string) {
	const chave = `catalogo:${tenantId}`;
	const [produtos, setProdutos] = useState<Product[]>([]);
	const atualizar = useCallback(async () => {
		const cache = (await kvGet<{ p: Product[]; since: string }>(chave)) ?? { p: [], since: "" };
		if (cache.p.length) setProdutos(cache.p); // mostra já o que tem no aparelho
		try {
			const r = await api<{ products: Product[]; now: string }>(`/products?since=${encodeURIComponent(cache.since)}`);
			const mapa = new Map(cache.p.map((p) => [p.id, p]));
			r.products.forEach((p) => mapa.set(p.id, p));
			const lista = [...mapa.values()].filter((p) => p.ativo);
			await kvSet(chave, { p: lista, since: r.now });
			localStorage.removeItem(`pdv:catalogo:${tenantId}`); // formato antigo
			setProdutos(lista);
		} catch {
			/* offline: segue com o que está no aparelho */
		}
	}, [chave, tenantId]);
	useEffect(() => {
		atualizar();
	}, [atualizar]);
	return { produtos, atualizar };
}

export default function Pdv({ me }: { me: Me }) {
	const tenantId = me.tenant.id;
	const { produtos, atualizar: atualizarCatalogo } = useCatalogo(tenantId);
	const { promocoes, agora } = usePromocoes(tenantId);
	const logo = useLogoLoja(tenantId, me.tenant.logo_versao);
	const logoTela = useLogoLoja(tenantId, me.tenant.logo_versao, "tela");
	const semNota = semNfce(me.tenant);
	/** Produção: confere a cota de NFC-e (franquia do mês + avulsas) antes de abrir o pagamento fiscal. Sem internet, deixa seguir (a fila decide). */
	const abrirFiscal = async () => {
		if (me.tenant.ambiente === "PRODUCAO") {
			const c = await api<{ cota: { disponivel: number } }>("/tenant/nfce-creditos").catch(() => null);
			if (c && c.cota.disponivel <= 0) {
				setAviso({
					tipo: "erro",
					texto: "As NFC-e do plano deste mês acabaram e não há notas avulsas. O gerente compra mais em engrenagem › Plano e adicionais (Pix, liberação na hora). Enquanto isso, finalize como venda gerencial (F8).",
				});
				return;
			}
		}
		setModal({ pagar: "FISCAL" });
	};
	const [lendo, setLendo] = useState(false);
	const [busca, setBusca] = useState("");
	const [carrinho, setCarrinho] = useState<ItemCarrinho[]>([]);
	const [sel, setSel] = useState(-1);
	const [cpf, setCpf] = useState("");
	const [descontoCent, setDescontoCent] = useState(0);
	const temComandas = !!me.modulos?.includes("COMANDAS");
	const temOrcamentos = !!me.modulos?.includes("ORCAMENTOS");
	/** Comanda/mesa carregada para receber (adicional Mesas e comandas). */
	const [comanda, setComanda] = useState<{ id: string; numero: number; nome: string | null; copiaEm?: string } | null>(null);
	/** Cópia das comandas abertas guardada no aparelho (a cada 30 s), para receber mesmo sem internet. */
	const chaveCopia = `comandas:${tenantId}`;
	const atualizarCopia = useCallback(async () => {
		if (!temComandas) return;
		try {
			await kvSet(chaveCopia, await api<CopiaComandas>("/comandas/copia"));
		} catch {
			/* sem internet: fica a última cópia */
		}
	}, [temComandas, chaveCopia]);
	useEffect(() => {
		void atualizarCopia();
		const t = setInterval(() => void atualizarCopia(), 30_000);
		return () => clearInterval(t);
	}, [atualizarCopia]);
	/** Orçamento / pré-venda carregado no caixa (O + número). */
	const [orcamento, setOrcamento] = useState<{ id: string; numero: number; nome: string | null; customerId: string | null; vencido: boolean } | null>(null);
	const [modal, setModal] = useState<null | "comanda" | "orcamento" | "troca" | "cpf" | "desconto" | "qtd" | "vendas" | "caixa" | "fiado" | { pagar: "GERENCIAL" | "FISCAL" }>(null);
	const { clientes, atualizar: atualizarClientes, guardar: guardarCliente } = useClientes(tenantId);
	const [recibo, setRecibo] = useState<Recibo | null>(null);
	/** Última troca registrada (comprovante/vale para imprimir) e o vale para sugerir no pagamento. */
	const [troca, setTroca] = useState<ResultadoTroca | null>(null);
	const [valeSugerido, setValeSugerido] = useState("");
	const [abaFiado, setAbaFiado] = useState<"receber" | "lancar">("receber");
	const [aviso, setAviso] = useState<{ tipo: "ok" | "erro" | "info"; texto: string } | null>(null);
	const [pendentes, setPendentes] = useState(0);
	useEffect(() => {
		lerFila(tenantId).then((f) => setPendentes(f.length));
	}, [tenantId]);
	const [cupom, setCupom] = useState<CupomDados | null>(null);
	const [danfe, setDanfe] = useState<string | null>(null);
	/** Última venda concluída: para enviar o cupom pelo WhatsApp. */
	const [ultima, setUltima] = useState<{ dados: CupomDados; link: string | null } | null>(null);
	const [whats, setWhats] = useState<{ dados: CupomDados; link: string | null } | null>(null);
	const chavePix = normalizarChavePix(me.tenant.chave_pix ?? "");
	const pix = chavePix ? { chave: chavePix.chave, nome: me.tenant.nome_fantasia || me.tenant.razao_social, cidade: me.tenant.municipio || "BRASIL" } : null;
	// undefined = carregando · null = fechado · "offline" = sem conexão (não bloqueia a venda)
	const [caixa, setCaixa] = useState<CaixaAberto | null | undefined | "offline">(undefined);
	const [impressao, setImpressao] = useState<Relatorio | null>(null);
	const carregarCaixa = useCallback(() => {
		api<{ caixa: CaixaAberto | null }>("/caixa")
			.then((r) => setCaixa(r.caixa))
			.catch(() => setCaixa((c) => (c && c !== "offline" ? c : "offline")));
	}, []);
	useEffect(carregarCaixa, [carregarCaixa]);
	const buscaRef = useRef<HTMLInputElement>(null);

	const total = useMemo(() => carrinho.reduce((a, i) => a + subtotalItem(i), 0) - descontoCent, [carrinho, descontoCent]);
	/** Promoções: refeitas a cada mudança no carrinho e a cada 30 s (promoção por horário). Não se somam: vale a melhor para o cliente. */
	useEffect(() => {
		setCarrinho((c) => {
			if (!c.length) return c;
			const r = aplicarPromocoes(
				c.map((i) => ({ productId: i.product.id, qtdMilesimos: i.qtdMilesimos, precoCent: i.precoCent, descontoCent: i.descontoCent, fixo: i.fixo })),
				promocoes,
				agora,
			);
			let mudou = false;
			const novo = c.map((i, k) => {
				if (i.fixo || ((i.promoCent ?? 0) === r[k].descontoCent && (i.promocaoId ?? null) === r[k].promocaoId)) return i;
				mudou = true;
				return { ...i, promoCent: r[k].descontoCent, promocaoId: r[k].promocaoId, promoNome: r[k].nome };
			});
			return mudou ? novo : c;
		});
	}, [carrinho, promocoes, agora]);
	/** Combinações de cada grade (tamanho/cor), para o caixa mostrar o modelo uma vez e abrir a escolha. */
	const grades = useMemo(() => {
		const m = new Map<string, Product[]>();
		for (const p of produtos) if (p.grade_id) m.set(p.grade_id, [...(m.get(p.grade_id) ?? []), p]);
		return m;
	}, [produtos]);
	const comGrade = (lista: Product[]) => agruparGrades(lista).map((x) => ({ p: x.p, variantes: x.variantes ? grades.get(x.p.grade_id!) ?? x.variantes : null }));
	const favoritos = useMemo(() => comGrade(produtos.filter((p) => p.favorito)).slice(0, 24), [produtos, grades]); // eslint-disable-line react-hooks/exhaustive-deps
	const sugestoes = useMemo(() => {
		const t = busca.replace(/^\d+(?:[.,]\d+)?\*/, "").trim().toLowerCase();
		if (t.length < 2 || /^\d+$/.test(t)) return [];
		return comGrade(produtos.filter((p) => p.descricao.toLowerCase().includes(t))).slice(0, 8);
	}, [busca, produtos, grades]); // eslint-disable-line react-hooks/exhaustive-deps
	/** Modelo com grade esperando o operador escolher tamanho/cor (com a quantidade digitada antes do *). */
	const [escolhaGrade, setEscolhaGrade] = useState<{ variantes: Product[]; qtd: number } | null>(null);
	const escolher = (x: { p: Product; variantes: Product[] | null }, qtd = 1000) => {
		if (x.variantes && x.variantes.length > 1) {
			setBusca("");
			setEscolhaGrade({ variantes: x.variantes, qtd });
		} else adicionar(x.p, qtd);
	};

	// Em tela de toque não foca a busca sozinho (abriria o teclado virtual a cada ação)
	const focar = () => !TOQUE && setTimeout(() => buscaRef.current?.focus(), 0);

	const adicionar = useCallback((product: Product, qtdMilesimos = 1000, precoCent = product.preco_cent) => {
		setCarrinho((c) => [...c, { product, qtdMilesimos, precoCent, descontoCent: 0 }]);
		setSel(-1);
		setBusca("");
		setAviso(null);
	}, []);

	/** Interpreta o que foi digitado/bipado: "3*789...", código, EAN, etiqueta de balança. */
	/** Lança o produto digitado/bipado (ou lido pela câmera). true = achou e lançou. */
	function lancar(texto = busca): boolean {
		const m = /^(\d+(?:[.,]\d+)?)\*(.*)$/.exec(texto.trim());
		const qtd = m ? Math.round(Number(m[1].replace(",", ".")) * 1000) : 1000;
		const termo = (m ? m[2] : texto).trim();
		if (!termo) return false;
		// "T" = troca / devolução
		if (/^t(roca)?$/i.test(termo) && !m) {
			setBusca("");
			setModal("troca");
			return true;
		}
		// "O12" (ou "ORC12") = finalizar o orçamento 12
		const orc = /^o(?:rc)?\s*(\d{1,7})$/i.exec(termo);
		if (orc && temOrcamentos && !m) {
			setBusca("");
			void carregarOrcamento(Number(orc[1]));
			return true;
		}
		// "C12" = fechar a comanda/mesa 12
		const cmd = /^c(\d{1,5})$/i.exec(termo);
		if (cmd && temComandas && !m) {
			setBusca("");
			void carregarComanda(Number(cmd[1]));
			return true;
		}

		// Etiqueta de balança: 2 CCCCC PPPPP D (código do produto + preço total)
		if (/^2\d{12}$/.test(termo)) {
			const cod = String(Number(termo.slice(1, 6)));
			const p = produtos.find((x) => x.codigo === cod || x.codigo === termo.slice(1, 6));
			if (p) {
				const totalCent = Number(termo.slice(6, 11));
				adicionar(p, Math.max(1, Math.round((totalCent * 1000) / p.preco_cent)), p.preco_cent);
				return true;
			}
		}
		const exato = produtos.find((p) => p.ean === termo || p.codigo === termo);
		if (exato) {
			adicionar(exato, qtd);
			return true;
		}
		if (texto === busca && sugestoes.length === 1) {
			escolher(sugestoes[0], qtd);
			return true;
		}
		setAviso({ tipo: "erro", texto: `Produto "${termo}" não encontrado` });
		return false;
	}
	const lancarRef = useRef(lancar);
	lancarRef.current = lancar;
	const lidoCamera = useCallback((codigo: string) => lancarRef.current(codigo), []);

	/** Traz a comanda do servidor para o carrinho. Ela fica "no caixa" (sem receber itens) até a venda fechar ou o caixa devolver. */
	async function carregarComanda(numero: number) {
		if (!Number.isInteger(numero) || numero < 1) return;
		if (carrinho.length || comanda) {
			setAviso({ tipo: "erro", texto: "Finalize ou cancele a venda atual antes de abrir uma comanda." });
			return;
		}
		let r: { id: string; numero: number; nome: string | null; itens: ItemCopia[] };
		let copiaEm: string | undefined;
		try {
			r = await api<typeof r>("/comandas/caixa", { method: "POST", body: { numero } });
		} catch (e) {
			if (e instanceof ApiError) {
				setAviso({ tipo: "erro", texto: e.message });
				return focar();
			}
			// Sem conexão: usa a cópia guardada no aparelho
			const copia = await kvGet<CopiaComandas>(chaveCopia);
			const achada = copia?.comandas.find((x) => x.numero === numero);
			if (!copia || !achada || !achada.itens.length) {
				setAviso({ tipo: "erro", texto: `Sem internet e a comanda ${numero} não está na cópia guardada neste caixa. Lance os itens à mão e, quando a internet voltar, peça ao gerente para cancelar a comanda.` });
				return focar();
			}
			r = achada;
			copiaEm = copia.agora;
		}
		{
			const porId = new Map(produtos.map((p) => [p.id, p]));
			setCarrinho(
				r.itens
					.filter((i) => !i.cancelado_em)
					.map((i) => ({
						product: porId.get(i.product_id) ?? ({ id: i.product_id, codigo: null, ean: null, descricao: i.descricao, preco_cent: i.preco_cent, unidade: i.unidade } as Product),
						qtdMilesimos: i.qtd_milesimos,
						precoCent: i.preco_cent,
						descontoCent: 0,
					})),
			);
			setComanda({ id: r.id, numero: r.numero, nome: r.nome, copiaEm });
			setSel(-1);
			setAviso(
				copiaEm
					? { tipo: "info", texto: `Sem internet: comanda ${r.numero} pela cópia das ${new Date(copiaEm).toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit" })}. O que foi lançado depois disso continua na comanda para cobrar quando a internet voltar.` }
					: { tipo: "info", texto: `Comanda ${r.numero} no caixa. Esc devolve a comanda sem receber.` },
			);
		}
		focar();
	}
	/** Traz o orçamento para o carrinho com os preços dele (dentro da validade) e o desconto aprovado. Precisa de internet. */
	async function carregarOrcamento(numero: number) {
		if (!Number.isInteger(numero) || numero < 1) return;
		if (carrinho.length || comanda || orcamento) {
			setAviso({ tipo: "erro", texto: "Finalize ou cancele a venda atual antes de abrir um orçamento." });
			return focar();
		}
		try {
			const r = await api<{
				id: string; numero: number; cliente_nome: string | null; cliente_doc: string | null; customer_id: string | null; desconto_cent: number; vencido: boolean; removidos?: number;
				itens: { product_id: string; descricao: string; unidade: string; qtd_milesimos: number; preco_cent: number; desconto_promo_cent?: number; promocao_id?: string | null }[];
			}>("/orcamentos/caixa", { method: "POST", body: { numero } });
			const porId = new Map(produtos.map((p) => [p.id, p]));
			setCarrinho(
				r.itens.map((i) => ({
					product: porId.get(i.product_id) ?? ({ id: i.product_id, codigo: null, ean: null, descricao: i.descricao, preco_cent: i.preco_cent, unidade: i.unidade } as Product),
					qtdMilesimos: i.qtd_milesimos,
					precoCent: i.preco_cent,
					descontoCent: 0,
					// Dentro da validade vale a promoção do dia do orçamento; vencido, as de hoje
					...(r.vencido ? {} : { fixo: true, promoCent: i.desconto_promo_cent ?? 0, promocaoId: i.promocao_id ?? null, promoNome: i.desconto_promo_cent ? "promoção do orçamento" : null }),
				})),
			);
			setDescontoCent(r.desconto_cent);
			if (r.cliente_doc) setCpf(r.cliente_doc);
			setOrcamento({ id: r.id, numero: r.numero, nome: r.cliente_nome, customerId: r.customer_id, vencido: r.vencido });
			setSel(-1);
			setAviso(
				r.vencido
					? { tipo: "erro", texto: `Orçamento ${r.numero} vencido: os itens entraram com o preço de hoje e sem o desconto do orçamento.${r.removidos ? ` ${r.removidos} produto(s) desativado(s) ficaram de fora.` : ""}` }
					: { tipo: "info", texto: `Orçamento ${r.numero} no caixa${r.cliente_nome ? ` (${r.cliente_nome})` : ""}. Dá para incluir ou tirar itens antes de receber.` },
			);
		} catch (e) {
			setAviso({ tipo: "erro", texto: e instanceof ApiError ? e.message : "Sem internet: o orçamento só pode ser aberto no caixa com internet. Lance os itens à mão." });
		}
		focar();
	}

	/** Caixa desistiu: a comanda volta a receber itens. */
	function devolverComanda() {
		if (comanda) void api(`/comandas/${comanda.id}/reabrir`, { method: "POST" }).catch(() => undefined);
		limpar();
	}

	function limpar() {
		setComanda(null);
		setOrcamento(null);
		setCarrinho([]);
		setCpf("");
		setDescontoCent(0);
		setSel(-1);
		setBusca("");
	}

	async function finalizar(tipo: "GERENCIAL" | "FISCAL", pagamentos: VendaLocal["pagamentos"], cliente: Cliente | null = null, promoPag: PromoPagamento | null = null) {
		const descPag = promoPag?.descontoCent ?? 0;
		const noFiado = pagamentos.filter((p) => p.forma === "FIADO").reduce((a, p) => a + p.valorCent, 0);
		const venda: VendaLocal = {
			id: crypto.randomUUID(),
			tipo,
			criadoEm: new Date().toISOString(),
			customerDoc: cpf || cliente?.documento || null,
			customerId: cliente?.id ?? orcamento?.customerId ?? null,
			descontoCent,
			descontoPromoCent: descPag,
			promocaoId: promoPag?.promocaoId ?? null,
			pediuNota: false,
			comandaId: comanda?.id ?? null,
			comandaCopiaEm: comanda?.copiaEm ?? null,
			orcamentoId: orcamento?.id ?? null,
			itens: carrinho.map((i) => ({
				productId: i.product.id, qtdMilesimos: i.qtdMilesimos, precoCent: i.precoCent, descontoCent: i.descontoCent,
				descontoPromoCent: i.promoCent ?? 0, promocaoId: i.promoCent ? (i.promocaoId ?? null) : null,
			})),
			pagamentos,
		};
		try {
			await enfileirar(tenantId, venda); // 1º grava no aparelho
		} catch (e) {
			setAviso({ tipo: "erro", texto: `Não consegui gravar a venda neste aparelho: ${(e as Error).message}. A venda NÃO foi registrada.` });
			return;
		}
		const dadosCupom: CupomDados = {
			...cabecalhoLoja(me.tenant),
			itens: carrinho.map((i) => ({ descricao: i.product.descricao, qtd: fmtQtd(i.qtdMilesimos, i.product.unidade), un: i.product.unidade, unit: i.precoCent, total: subtotalItem(i) })),
			descontoCent: descontoCent + descPag,
			totalCent: total - descPag,
			economiaCent: carrinho.reduce((a, i) => a + brutoItem(i), 0) - (total - descPag),
			pagamentos,
			cpf: venda.customerDoc,
			fiscal: null,
			fiado: cliente && noFiado ? { cliente: cliente.nome, saldoCent: cliente.saldo_cent + noFiado } : null,
			mensagem: mensagemVigente(me.tenant),
			data: venda.criadoEm,
		};
		// saldo do cliente atualizado no aparelho já (a venda pode ainda estar na fila offline)
		if (cliente && noFiado) void guardarCliente({ ...cliente, saldo_cent: cliente.saldo_cent + noFiado });
		limpar();
		setModal(null);
		setRecibo(null);
		setDanfe(null);
		setUltima({ dados: dadosCupom, link: null });
		setImpressao(null);

		const s = await sincronizar(tenantId);
		setPendentes(s.pendentes);
		carregarCaixa();
		if (s.erros.length) setAviso({ tipo: "erro", texto: s.erros.join("\n") });

		if (tipo === "FISCAL") {
			if (s.pendentes) {
				setAviso({ tipo: "info", texto: "Sem conexão: venda guardada. A NFC-e será emitida quando a internet voltar." });
			} else {
				setAviso({ tipo: "info", texto: "Emitindo NFC-e…" });
				try {
					const r = await api<{ ok: boolean; status: string; mensagem?: string; emissor?: string; doc?: { chave: string; numero: number; serie: number; qrcode_url: string | null; danfe_url: string | null; protocolo?: string | null; autorizado_em?: string | null; url_consulta?: string | null; ambiente?: "SANDBOX" | "HOMOLOGACAO" | "PRODUCAO" } }>(
						`/sales/${venda.id}/nfce`,
						{ method: "POST" },
					);
					if (r.ok && r.doc) {
						dadosCupom.fiscal = { ...r.doc, qrcode_url: r.doc.qrcode_url ?? "", ambiente: r.doc.ambiente ?? me.tenant.ambiente, uf: me.tenant.uf };
						setUltima({ dados: { ...dadosCupom }, link: r.doc.danfe_url || r.doc.qrcode_url || null });
						const simulado = r.emissor === "simulado" ? " (SIMULADA — emissor fiscal não configurado)" : "";
						setAviso({ tipo: "ok", texto: `NFC-e ${r.doc.numero} autorizada${simulado}` });
						// O DANFCE (com QR Code) sai direto na impressora; o PDF da DevNota fica num botão
						if (r.doc.danfe_url) setDanfe(r.doc.danfe_url);
					} else setAviso({ tipo: r.status === "REJEITADA" || r.status === "SEM_NOTAS" ? "erro" : "info", texto: r.mensagem ?? r.status });
				} catch (e) {
					setAviso({ tipo: "erro", texto: (e as Error).message });
				}
			}
		} else {
			setAviso({ tipo: "ok", texto: `Venda gerencial registrada · ${brl(dadosCupom.totalCent)}` });
		}
		setCupom(dadosCupom);
		void imprimirCupom();
		focar();
	}

	// Reenvia a fila periodicamente (internet voltou)
	useEffect(() => {
		const enviar = async () => {
			setPendentes((await sincronizar(tenantId)).pendentes);
			atualizarCatalogo();
			carregarCaixa(); // também confirma se o servidor voltou (tira o "sem conexão")
		};
		const t = setInterval(enviar, 30_000);
		window.addEventListener("online", enviar); // internet voltou: envia na hora
		return () => {
			clearInterval(t);
			window.removeEventListener("online", enviar);
		};
	}, [tenantId, atualizarCatalogo, carregarCaixa]);

	/** Ação de cada atalho; usada pelo teclado e pelos botões da tela. Retorna false se a tecla não é atalho. */
	const executar = (tecla: string): boolean => {
			const vazio = carrinho.length === 0;
			const acoes: Record<string, () => void> = {
				F2: () => buscaRef.current?.focus(),
				F3: () => setModal("cpf"),
				F4: () => !vazio && setModal("desconto"),
				F6: () => !vazio && setModal("qtd"),
				F8: () => !vazio && setModal({ pagar: "GERENCIAL" }),
				F9: () => !vazio && !semNota && void abrirFiscal(),
				F10: () => setModal("vendas"),
				Comanda: () => temComandas && setModal("comanda"),
				Orcamento: () => temOrcamentos && setModal("orcamento"),
				Troca: () => setModal("troca"),
				F7: () => {
					atualizarClientes();
					setAbaFiado("receber");
					setModal("fiado");
				},
				F5: () => {
					if (typeof caixa !== "object" || !caixa) return;
					carregarCaixa(); // dados frescos: vendas de outros aparelhos e sangrias recentes
					setModal("caixa");
				},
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
					if (comanda) {
						if (vazio || confirm(`Devolver a comanda ${comanda.numero} sem receber?`)) devolverComanda();
						return;
					}
					if (orcamento) {
						if (vazio || confirm(`Tirar o orçamento ${orcamento.numero} do caixa sem vender? Ele continua em aberto.`)) limpar();
						return;
					}
					if (!vazio && confirm("Cancelar a venda atual?")) limpar();
				},
			};
			const fn = acoes[tecla];
			if (!fn) return false;
			fn();
			// Ações que abrem janela deixam o foco com ela; as demais devolvem o foco à busca.
			if (["Delete", "ArrowUp", "ArrowDown", "Escape"].includes(tecla)) focar();
			return true;
	};

	// Atalhos de teclado
	useEffect(() => {
		function onKey(e: KeyboardEvent) {
			if (e.key === "F5") e.preventDefault(); // F5 é o caixa, nunca recarrega a página no meio da venda
			if (modal === "vendas" || modal === "caixa" || escolhaGrade) return; // essas janelas tratam o próprio teclado
			if (modal) {
				if (e.key === "Escape") {
					setModal(null);
					focar();
				}
				return;
			}
			if (["F2", "F3", "F4", "F5", "F6", "F7", "F8", "F9", "F10", "Delete", "ArrowUp", "ArrowDown", "Escape"].includes(e.key)) {
				e.preventDefault();
				executar(e.key);
			}
		}
		window.addEventListener("keydown", onKey);
		return () => window.removeEventListener("keydown", onKey);
	});

	// Avisa o cabeçalho (troca de operador) se há venda em andamento.
	useEffect(() => {
		caixaAtual.vendaAberta = carrinho.length > 0;
		return () => {
			caixaAtual.vendaAberta = false;
		};
	}, [carrinho.length]);

	// Se itens forem removidos e o desconto no total passar a ser maior que a venda, zera o desconto.
	useEffect(() => {
		const bruto = carrinho.reduce((a, i) => a + subtotalItem(i), 0);
		if (descontoCent > 0 && descontoCent >= bruto) {
			setDescontoCent(0);
			setAviso({ tipo: "info", texto: "Desconto no total removido: ficou maior que a venda." });
		}
	}, [carrinho, descontoCent]);

	const ultimo = carrinho.length ? carrinho[sel >= 0 ? sel : carrinho.length - 1] : null;
	const brutoVenda = carrinho.reduce((a, i) => a + brutoItem(i), 0);
	const descontoItens = carrinho.reduce((a, i) => a + i.descontoCent, 0);
	const promoVenda = carrinho.reduce((a, i) => a + (i.promoCent ?? 0), 0);
	const qtdVolumes = carrinho.reduce((a, i) => a + (["UN", "CX", "PC"].includes(i.product.unidade) ? i.qtdMilesimos / 1000 : 1), 0);
	const vazio = carrinho.length === 0;

	if (caixa === null || caixa === undefined) {
		return (
			<>
				{caixa === null ? <AbrirCaixa me={me} onAberto={carregarCaixa} /> : <div className="grid h-full place-items-center text-slate-400">Carregando caixa…</div>}
				{impressao && <ImpressaoFechamento r={impressao} loja={me.tenant.nome_fantasia || me.tenant.razao_social} />}
			</>
		);
	}

	return (
		<div className="flex h-full flex-col gap-2 overflow-hidden bg-slate-100 p-2 sm:gap-3 sm:p-3 lg:grid lg:grid-cols-[minmax(0,1fr)_340px] lg:gap-4 lg:p-4 lg:baixa:gap-2.5 lg:baixa:p-2.5 xl:grid-cols-[minmax(0,1fr)_400px]">
			{/* ===== Esquerda: busca, item em destaque, lista ===== */}
			<section className="flex min-h-0 flex-1 flex-col gap-2 sm:gap-3 lg:gap-4 lg:baixa:gap-2.5">
				<div className="relative">
					<div className="flex items-center gap-2 rounded-2xl bg-white pl-4 pr-2 shadow-sm ring-1 ring-slate-200 focus-within:ring-2 focus-within:ring-emerald-500 sm:gap-3 sm:px-5">
						<IconeScanner />
						<input
							ref={buscaRef}
							autoFocus={!TOQUE}
							enterKeyHint="go"
							value={busca}
							onChange={(e) => setBusca(e.target.value)}
							onKeyDown={(e) => e.key === "Enter" && lancar()}
							placeholder={TOQUE ? "Código ou nome do produto" : "Bipe o código de barras ou digite o nome do produto"}
							className="h-12 min-w-0 flex-1 bg-transparent text-base placeholder:text-slate-400 focus:outline-none sm:h-16 sm:text-xl lg:baixa:h-12 lg:baixa:text-lg"
						/>
						{cameraDisponivel() && (
							<button
								onClick={() => setLendo(true)}
								title="Ler código de barras com a câmera"
								aria-label="Ler código de barras com a câmera"
								className={`grid size-10 shrink-0 place-items-center rounded-xl bg-emerald-600 text-white hover:bg-emerald-500 sm:size-12 ${TOQUE ? "" : "lg:hidden"}`}
							>
								<IconeCamera />
							</button>
						)}
						<span className="hidden shrink-0 text-xs text-slate-400 xl:block">
							<Tecla>3</Tecla>
							<span className="mx-1">*</span>
							<span>código = quantidade</span>
						</span>
					</div>
					{sugestoes.length > 0 && (
						<ul className="absolute inset-x-0 top-full z-10 mt-2 overflow-hidden rounded-2xl bg-white shadow-xl ring-1 ring-slate-200">
							{sugestoes.map((x) => (
								<li key={x.p.id}>
									<button className="flex w-full items-center justify-between gap-3 px-4 py-3 text-left hover:bg-emerald-50 sm:px-5" onClick={() => { escolher(x); focar(); }}>
										<span>
											<span className="font-medium">{x.variantes ? x.p.grade_nome : x.p.descricao}</span>
											{x.variantes ? (
												<span className="ml-2 rounded-full bg-violet-100 px-2 py-0.5 text-xs text-violet-800">{x.variantes.length} tamanhos/cores</span>
											) : (
												<span className="ml-2 text-xs text-slate-400">{x.p.codigo ?? x.p.ean}</span>
											)}
										</span>
										<span className="font-semibold tabular-nums">{x.variantes ? faixaPreco(x.variantes) : brl(x.p.preco_cent)}</span>
									</button>
								</li>
							))}
						</ul>
					)}
				</div>

				{/* Item em destaque (último lançado ou selecionado) */}
				<div className="hidden items-center gap-5 rounded-2xl bg-white px-6 py-5 shadow-sm ring-1 ring-slate-200 lg:flex lg:baixa:py-3 lg:muitobaixa:hidden">
					{ultimo ? (
						<>
							<div className="grid size-14 shrink-0 place-items-center rounded-xl bg-emerald-50 text-xl font-bold text-emerald-700">
								{(sel >= 0 ? sel : carrinho.length - 1) + 1}
							</div>
							<div className="min-w-0 flex-1">
								<div className="truncate text-2xl font-semibold">{ultimo.product.descricao}</div>
								<div className="mt-1 text-slate-500 tabular-nums">
									{fmtQtd(ultimo.qtdMilesimos, ultimo.product.unidade)} {ultimo.product.unidade} × {brl(ultimo.precoCent)}
									{(ultimo.promoCent ?? 0) > 0 && <span className="ml-2 font-medium text-orange-600">promoção − {brl(ultimo.promoCent!)}</span>}
									{ultimo.descontoCent > 0 && <span className="ml-2 text-emerald-600">− {brl(ultimo.descontoCent)}</span>}
								</div>
							</div>
							<div className="text-right">
								<div className="text-xs font-medium uppercase tracking-wider text-slate-400">Subtotal do item</div>
								<div className="text-3xl font-bold tabular-nums">{brl(subtotalItem(ultimo))}</div>
							</div>
						</>
					) : (
						<div className="flex w-full items-center gap-4 py-1">
							<span className="relative flex size-3">
								<span className="absolute inline-flex size-full animate-ping rounded-full bg-emerald-400 opacity-60" />
								<span className="relative inline-flex size-3 rounded-full bg-emerald-500" />
							</span>
							<div>
								<div className="text-2xl font-semibold">Caixa livre</div>
								<div className="text-slate-500">Bipe um produto para começar a venda</div>
							</div>
						</div>
					)}
				</div>

				{orcamento && (
					<div className="flex items-center justify-between gap-3 rounded-2xl bg-sky-50 px-4 py-2.5 text-sky-900 ring-1 ring-sky-200">
						<span className="font-semibold">
							Orçamento {orcamento.numero}
							{orcamento.nome && <span className="font-normal"> · {orcamento.nome}</span>}
							{orcamento.vencido && <span className="ml-1 font-normal text-red-700">(vencido: preço de hoje)</span>}
						</span>
						<button onClick={() => executar("Escape")} className="rounded-lg px-2.5 py-1 text-sm font-medium hover:bg-sky-100">
							Tirar do caixa (Esc)
						</button>
					</div>
				)}

				{comanda && (
					<div className="flex items-center justify-between gap-3 rounded-2xl bg-amber-50 px-4 py-2.5 text-amber-900 ring-1 ring-amber-200">
						<span className="font-semibold">
							Comanda {comanda.numero}
							{comanda.nome && <span className="font-normal"> · {comanda.nome}</span>}
						</span>
						<button onClick={() => executar("Escape")} className="rounded-lg px-2.5 py-1 text-sm font-medium hover:bg-amber-100">
							Devolver comanda (Esc)
						</button>
					</div>
				)}

				{/* Lista de itens */}
				<div className="flex min-h-0 flex-1 flex-col overflow-hidden rounded-2xl bg-white shadow-sm ring-1 ring-slate-200">
					<div className="hidden grid-cols-[3rem_minmax(0,1fr)_7rem_7rem_8rem] gap-2 border-b sm:grid border-slate-100 px-5 py-3 text-xs font-medium uppercase tracking-wider text-slate-400">
						<span>#</span>
						<span>Produto</span>
						<span className="text-right">Qtd</span>
						<span className="text-right">Unitário</span>
						<span className="text-right">Total</span>
					</div>
					<div className="min-h-0 flex-1 overflow-auto">
						{carrinho.map((i, n) => (
							<button
								key={n}
								onClick={() => setSel(n === sel ? -1 : n)}
								className={`grid w-full grid-cols-[2rem_minmax(0,1fr)_auto] items-center gap-2 border-l-4 px-3 py-2.5 text-left transition-colors sm:grid-cols-[3rem_minmax(0,1fr)_7rem_7rem_8rem] sm:px-5 sm:py-3 ${
									n === sel ? "border-emerald-500 bg-emerald-50" : "border-transparent hover:bg-slate-50"
								}`}
							>
								<span className="text-sm text-slate-400 tabular-nums">{String(n + 1).padStart(3, "0")}</span>
								<span className="min-w-0">
									<span className="block truncate font-medium">{i.product.descricao}</span>
									<span className="text-xs text-slate-400">
										<span className="sm:hidden">{fmtQtd(i.qtdMilesimos, i.product.unidade)} {i.product.unidade} × {brl(i.precoCent)} </span>
										<span className="hidden sm:inline">{i.product.codigo ?? i.product.ean ?? ""}</span>
										{(i.promoCent ?? 0) > 0 && (
											<span className="ml-2 rounded-full bg-orange-100 px-2 py-0.5 font-medium text-orange-700" title={i.promoNome ?? undefined}>
												promoção − {brl(i.promoCent!)}
											</span>
										)}
										{i.descontoCent > 0 && <span className="ml-2 rounded-full bg-emerald-100 px-2 py-0.5 font-medium text-emerald-700">desconto {brl(i.descontoCent)}</span>}
									</span>
								</span>
								<span className="hidden text-right tabular-nums sm:block">{fmtQtd(i.qtdMilesimos, i.product.unidade)} <span className="text-xs text-slate-400">{i.product.unidade}</span></span>
								<span className="hidden text-right text-slate-500 tabular-nums sm:block">{brl(i.precoCent)}</span>
								<span className="text-right font-semibold tabular-nums">{brl(subtotalItem(i))}</span>
							</button>
						))}
						{vazio && (
							<div className="grid h-full place-items-center p-6 text-center text-slate-400 sm:p-10">
								<div className="w-full">
									{logoTela ? (
										<img src={logoTela} alt={me.tenant.nome_fantasia ?? "Logotipo da loja"} className="mx-auto max-h-[min(40vh,16rem)] w-auto max-w-[min(80%,28rem)] object-contain" />
									) : (
										<p className="mx-auto max-w-[90%] text-balance text-3xl font-extrabold leading-tight tracking-tight text-slate-800 sm:text-4xl xl:text-5xl">
											{me.tenant.nome_fantasia || me.tenant.razao_social}
										</p>
									)}
									{!logoTela && <div className="mx-auto mt-4 h-1 w-16 rounded-full bg-emerald-500" />}
									<p className="mt-6 text-slate-400 lg:hidden">Caixa livre</p>
									{TOQUE && <p className="mt-1 text-sm">Toque na câmera para ler o código de barras ou digite o produto acima</p>}
								</div>
							</div>
						)}
					</div>
				</div>

				{favoritos.length > 0 && (
					<div className="-mx-2 flex shrink-0 gap-2 overflow-x-auto px-2 pb-1 sm:mx-0 sm:grid sm:grid-cols-[repeat(auto-fill,minmax(9rem,1fr))] sm:overflow-visible sm:px-0 sm:pb-0">
						{favoritos.map((x) => (
							<button
								key={x.p.id}
								onClick={() => { escolher(x); focar(); }}
								className="w-36 shrink-0 rounded-xl bg-white px-3 py-2.5 text-left shadow-sm ring-1 ring-slate-200 transition hover:-translate-y-0.5 hover:ring-emerald-400 sm:w-auto"
							>
								<span className="block truncate text-sm font-medium">{x.variantes ? x.p.grade_nome : x.p.descricao}</span>
								<span className="text-xs text-emerald-700 tabular-nums">{x.variantes ? faixaPreco(x.variantes) : brl(x.p.preco_cent)}</span>
							</button>
						))}
					</div>
				)}
			</section>

			{/* ===== Direita: total, atalhos e finalização ===== */}
			<aside className="flex shrink-0 flex-col gap-2 sm:gap-3 lg:min-h-0 lg:baixa:gap-2">
				<div className="rounded-2xl bg-gradient-to-br from-slate-900 via-slate-900 to-emerald-950 p-3 text-white shadow-lg sm:p-4 lg:p-6 lg:baixa:p-4">
					<div className="hidden space-y-1.5 text-sm lg:block lg:muitobaixa:hidden">
						<Linha rotulo="Itens" valor={`${carrinho.length} ${carrinho.length === 1 ? "item" : "itens"} · ${Number(qtdVolumes.toFixed(3)).toLocaleString("pt-BR")} vol.`} />
						<Linha rotulo="Subtotal" valor={brl(brutoVenda)} />
						{promoVenda > 0 && <Linha rotulo="Promoções" valor={`− ${brl(promoVenda)}`} destaque />}
						{descontoItens + descontoCent > 0 && <Linha rotulo="Descontos" valor={`− ${brl(descontoItens + descontoCent)}`} destaque />}
					</div>
					<div className="flex items-end justify-between gap-3 lg:mt-4 lg:block lg:border-t lg:border-white/10 lg:pt-4 lg:baixa:mt-2 lg:baixa:pt-2 lg:muitobaixa:mt-0 lg:muitobaixa:border-0 lg:muitobaixa:pt-0">
						<div>
							<div className="text-xs font-medium uppercase tracking-[0.2em] text-emerald-300/80">Total a pagar</div>
							<div className="text-xs text-slate-400 lg:hidden">
								{carrinho.length} {carrinho.length === 1 ? "item" : "itens"}
								{promoVenda > 0 && ` · promoção ${brl(promoVenda)}`}
								{descontoItens + descontoCent > 0 && ` · desconto ${brl(descontoItens + descontoCent)}`}
							</div>
						</div>
						<div className="text-3xl font-bold tracking-tight tabular-nums sm:text-4xl lg:mt-1 lg:text-5xl lg:baixa:text-4xl">{brl(Math.max(total, 0))}</div>
					</div>
					<button
						onClick={() => executar("F3")}
						className="mt-2 flex w-full items-center justify-between gap-2 rounded-xl bg-white/5 px-3 py-2 text-left text-sm ring-1 ring-white/10 hover:bg-white/10 lg:mt-4 lg:baixa:mt-2 lg:baixa:py-1.5"
					>
						<span className="text-slate-300">CPF/CNPJ na nota</span>
						<span className="font-medium tabular-nums">{cpf ? formatarDoc(cpf) : <span className="text-slate-500">não informado<span className="hidden lg:inline"> · F3</span></span>}</span>
					</button>
				</div>

				<div className="flex min-h-0 flex-col gap-2 sm:gap-3 lg:-m-1 lg:flex-1 lg:overflow-y-auto lg:p-1 lg:baixa:gap-2">
				{aviso && (
					<div
						className={`whitespace-pre-line rounded-2xl px-4 py-3 text-sm ring-1 ${
							aviso.tipo === "ok" ? "bg-emerald-50 text-emerald-900 ring-emerald-200" : aviso.tipo === "erro" ? "bg-red-50 text-red-900 ring-red-200" : "bg-sky-50 text-sky-900 ring-sky-200"
						}`}
					>
						{aviso.texto}
					</div>
				)}

				{danfe && (
					<a href={danfe} target="_blank" rel="noopener" className="flex items-center justify-center gap-2 rounded-2xl bg-white py-3 font-semibold text-emerald-700 shadow-sm ring-1 ring-emerald-300 hover:bg-emerald-50">
						<IconeImpressora /> Abrir PDF da NFC-e
					</a>
				)}

				{ultima && vazio && (
					<button
						onClick={() => setWhats(ultima)}
						className="flex items-center justify-center gap-2 rounded-2xl bg-white py-2.5 font-semibold text-[#128C7E] sm:py-3 shadow-sm ring-1 ring-[#25D366]/50 hover:bg-[#25D366]/10"
					>
						<IconeWhats /> Enviar cupom pelo WhatsApp
					</button>
				)}

				<div className="grid grid-cols-4 gap-1.5 sm:gap-2 lg:grid-cols-2 lg:muitobaixa:gap-1.5">
					{(
						[
							["F2", "Buscar produto", "F2"], ["F3", "CPF/CNPJ", "F3"], ["F4", "Desconto", "F4"], ["F6", "Quantidade", "F6"],
							["Del", "Remover item", "Delete"], ["Esc", "Cancelar venda", "Escape"], ["F5", "Caixa", "F5"], ["F10", "Últimas vendas", "F10"],
							["F7", "Fiado (receber/lançar)", "F7"], ["T ↵", "Troca / devolução", "Troca"],
							...(temOrcamentos ? ([["O+nº", "Orçamento", "Orcamento"]] as const) : []),
							...(temComandas ? ([["C+nº", "Fechar comanda", "Comanda"]] as const) : []),
						] as const
					).map(([k, t, tecla]) => (
						<button
							key={k}
							onClick={() => executar(tecla)}
							disabled={!["F2", "F3", "F5", "F7", "F10", "Comanda", "Troca", "Orcamento"].includes(tecla) && vazio}
							className={`flex min-h-11 items-center justify-center gap-2.5 rounded-xl bg-white px-1.5 py-2 text-center text-xs font-medium leading-tight shadow-sm ring-1 ring-slate-200 transition hover:ring-slate-300 disabled:opacity-40 sm:text-sm lg:justify-start lg:px-3 lg:py-2.5 lg:text-left lg:baixa:min-h-9 lg:baixa:py-1.5 lg:muitobaixa:min-h-8 lg:muitobaixa:gap-1.5 lg:muitobaixa:px-2 lg:muitobaixa:py-1 lg:muitobaixa:text-xs`}
						>
							<span className="hidden lg:inline">
								<Tecla>{k}</Tecla>
							</span>
							{t}
						</button>
					))}
				</div>

				</div>

				<div className="mt-auto grid shrink-0 grid-cols-[2fr_3fr] gap-2 lg:block lg:space-y-2">
					<button
						disabled={vazio}
						onClick={() => setModal({ pagar: "GERENCIAL" })}
						// Efeito 3D: borda inferior grossa + sombra; ao clicar o botão "afunda".
						className="flex w-full items-center justify-center rounded-2xl border border-slate-300 bg-gradient-to-b from-white to-slate-100 px-3 py-4 text-[17px] font-extrabold text-slate-900 [text-shadow:0_1px_0_#fff,0_2px_3px_rgb(15_23_42/0.25)] shadow-[0_5px_0_#94a3b8,0_9px_16px_rgb(15_23_42/0.22)] transition-all duration-75 hover:-translate-y-px hover:shadow-[0_6px_0_#94a3b8,0_11px_18px_rgb(15_23_42/0.25)] active:translate-y-[5px] active:shadow-[0_0_0_#94a3b8,0_2px_4px_rgb(15_23_42/0.2)] disabled:translate-y-0 disabled:opacity-40 disabled:shadow-[0_5px_0_#94a3b8] lg:mb-3 lg:justify-between lg:px-5 lg:baixa:py-2.5"
					>
						<span>
							<span className="lg:hidden">Gerencial</span>
							<span className="hidden lg:inline">Venda gerencial</span>
						</span>
						<span className="hidden lg:inline">
							<Tecla>F8</Tecla>
						</span>
					</button>
					<button
						disabled={vazio || semNota}
						title={semNota ? "O plano da loja não emite NFC-e" : undefined}
						onClick={() => void abrirFiscal()}
						className="flex w-full items-center justify-center rounded-2xl bg-emerald-600 px-3 py-4 text-base font-bold text-white sm:text-lg lg:justify-between lg:px-5 lg:py-5 lg:baixa:py-3 shadow-lg shadow-emerald-600/25 transition hover:bg-emerald-500 disabled:opacity-40 disabled:shadow-none"
					>
						<span>
							<span className="lg:hidden">{semNota ? "NFC-e (fora do plano)" : "NFC-e"}</span>
							<span className="hidden lg:inline">{semNota ? "NFC-e indisponível no seu plano" : "Finalizar com NFC-e"}</span>
						</span>
						<kbd className="hidden rounded-md bg-white/20 px-2 py-0.5 font-mono text-sm lg:inline">F9</kbd>
					</button>
					<div className="col-span-2 flex flex-wrap items-center justify-between gap-x-3 px-1 pt-1 text-[11px] text-slate-500 sm:text-xs">
						<span className="flex items-center gap-1.5">
							<span className={`size-2 rounded-full ${navigator.onLine && caixa !== "offline" ? "bg-emerald-500" : "bg-red-500"}`} />
							{!navigator.onLine ? "Sem internet" : caixa === "offline" ? "Sem conexão com o servidor" : "Online"}
						</span>
						<span>
							{caixa === "offline" ? "Caixa: sem conexão" : `Caixa aberto às ${new Date(caixa.abertoEm).toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit" })}`}
							{" · "}
							{pendentes > 0 ? `${pendentes} venda(s) aguardando envio` : "tudo sincronizado"}
						</span>
					</div>
				</div>
			</aside>

			{modal === "orcamento" && (
				<Prompt titulo="Número do orçamento" atalho="O+nº" teclado="numeric" inicial="" onOk={(v) => { setModal(null); void carregarOrcamento(Number(v.replace(/\D/g, ""))); }} />
			)}
			{modal === "comanda" && (
				<Prompt titulo="Número da comanda ou mesa" atalho="C+nº" teclado="numeric" inicial="" onOk={(v) => { setModal(null); void carregarComanda(Number(v.replace(/\D/g, ""))); }} />
			)}
			{modal === "cpf" && (
				<Prompt titulo="CPF/CNPJ do consumidor" atalho="F3" teclado="numeric" inicial={cpf} onOk={(v) => { setCpf(v.replace(/\D/g, "")); setModal(null); focar(); }} />
			)}
			{modal === "desconto" && (
				<Desconto
					carrinho={carrinho}
					sel={sel}
					descontoTotalCent={descontoCent}
					limitePct={me.user.limiteDescontoPct}
					onAplicar={(alvo, d) => {
						if (alvo === "total") setDescontoCent(d);
						else setCarrinho((c) => c.map((i, n) => (n === alvo ? { ...i, descontoCent: d } : i)));
						setAviso({ tipo: "ok", texto: d > 0 ? `Desconto de ${brl(d)} aplicado` : "Desconto removido" });
						setModal(null);
						focar();
					}}
				/>
			)}
			{modal === "qtd" && (
				<Prompt
					titulo="Nova quantidade do item"
						atalho="F6"
						teclado="decimal"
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
			{modal && typeof modal === "object" && (
				<Pagamento
					tipo={modal.pagar}
					total={total}
					promocoes={promocoes}
					agora={agora}
					pix={pix}
					pixAuto={!!me.tenant.pix_auto && navigator.onLine}
					clientes={clientes}
					valeSugerido={valeSugerido}
					onNovoCliente={guardarCliente}
					onConfirmar={(p, cli, promo) => {
						if (p.some((x) => x.forma === "VALE")) setValeSugerido("");
						finalizar(modal.pagar, p, cli, promo);
					}}
				/>
			)}

			{modal === "fiado" && (
				<Modal titulo="Fiado" atalho="F7" largo>
					<div className="mb-4 grid grid-cols-2 gap-1 rounded-xl bg-slate-100 p-1 text-sm font-semibold">
						{([["receber", "Receber pagamento"], ["lancar", "Lançar no fiado"]] as const).map(([k, t]) => (
							<button key={k} type="button" onClick={() => setAbaFiado(k)} className={`rounded-lg py-2 ${abaFiado === k ? "bg-white text-slate-900 shadow-sm" : "text-slate-500"}`}>
								{t}
							</button>
						))}
					</div>
					{abaFiado === "receber" ? (
						<ReceberFiado
							clientes={clientes}
							loja={me.tenant.nome_fantasia || me.tenant.razao_social}
							operador={me.user.nome}
							onRecebido={(c, r) => {
								void guardarCliente(c);
								setModal(null);
								setAviso({ tipo: "ok", texto: `${c.nome}: recebido ${brl(r.valorCent)} · ainda deve ${brl(c.saldo_cent)}` });
								setCupom(null);
								setImpressao(null);
								setRecibo(r);
								carregarCaixa();
								void imprimirCupom();
								focar();
							}}
						/>
					) : (
						<LancarFiado
							clientes={clientes}
							loja={me.tenant.nome_fantasia || me.tenant.razao_social}
							operador={me.user.nome}
							gerente={me.user.papel === "GERENTE"}
							onNovoCliente={(c) => void guardarCliente(c)}
							onLancado={(c, r) => {
								void guardarCliente(c);
								setModal(null);
								setAviso({ tipo: "ok", texto: `${c.nome}: lançado ${brl(r.valorCent)} no fiado · agora deve ${brl(c.saldo_cent)}` });
								setCupom(null);
								setImpressao(null);
								setRecibo(r);
								void imprimirCupom();
								focar();
							}}
						/>
					)}
				</Modal>
			)}

			{modal === "vendas" && (
				<UltimasVendas
					me={me}
					onFechar={() => { setModal(null); focar(); }}
					onAviso={setAviso}
					onImprimir={(c) => {
						setModal(null);
						setCupom(c);
						void imprimirCupom();
						focar();
					}}
				/>
			)}

			{modal === "troca" && (
				<Troca
					me={me}
					onFechar={() => { setModal(null); focar(); }}
					onFeito={(r) => {
						setModal(null);
						setCupom(null);
						setImpressao(null);
						setRecibo(null);
						setTroca(r);
						if (r.vale) setValeSugerido(r.vale.codigo);
						if (r.destino === "DINHEIRO") carregarCaixa();
						setAviso({
							tipo: "ok",
							texto: r.vale
								? `Vale-troca ${r.vale.codigo} de ${brl(r.vale.valorCent)} impresso. Para levar outro produto agora, lance os itens e pague com Vale-troca (V).`
								: `Devolução de ${brl(r.totalCent)} registrada. O estoque voltou.`,
						});
						void imprimirCupom();
						focar();
					}}
				/>
			)}

			{modal === "caixa" && typeof caixa === "object" && (
				<JanelaCaixa
					me={me}
					caixa={caixa}
					onAtualizar={carregarCaixa}
					onFechar={() => {
						setModal(null);
						carregarCaixa();
						focar();
					}}
					onFechado={(r) => {
						setCupom(null);
						setImpressao(r);
						void imprimirCupom();
					}}
				/>
			)}

			{whats && (
				<EnviarWhatsApp
					dados={whats.dados}
					link={whats.link}
					onFechar={() => {
						setWhats(null);
						focar();
					}}
				/>
			)}
			{escolhaGrade && (
				<EscolherGrade
					variantes={escolhaGrade.variantes}
					onEscolher={(p) => {
						adicionar(p, escolhaGrade.qtd);
						setEscolhaGrade(null);
						focar();
					}}
					onFechar={() => {
						setEscolhaGrade(null);
						focar();
					}}
				/>
			)}
			{lendo && <LeitorCamera onLido={lidoCamera} onFechar={() => setLendo(false)} />}
			{cupom && <Cupom dados={cupom} logo={logo} />}
			{!cupom && impressao && <ImpressaoFechamento r={impressao} loja={me.tenant.nome_fantasia || me.tenant.razao_social} />}
			{!cupom && !impressao && recibo && <ReciboFiado r={recibo} />}
			{!cupom && !impressao && !recibo && troca && <ComprovanteTroca r={troca} loja={me.tenant.nome_fantasia || me.tenant.razao_social} />}
		</div>
	);
}

const formatarDoc = (d: string) =>
	d.length === 11 ? d.replace(/(\d{3})(\d{3})(\d{3})(\d{2})/, "$1.$2.$3-$4") : d.length === 14 ? d.replace(/(\d{2})(\d{3})(\d{3})(\d{4})(\d{2})/, "$1.$2.$3/$4-$5") : d;

function Linha({ rotulo, valor, destaque }: { rotulo: string; valor: string; destaque?: boolean }) {
	return (
		<div className="flex justify-between">
			<span className="text-slate-400">{rotulo}</span>
			<span className={`tabular-nums ${destaque ? "text-emerald-300" : "text-slate-200"}`}>{valor}</span>
		</div>
	);
}

function Tecla({ children }: { children: React.ReactNode }) {
	return <kbd className="inline-grid min-w-8 place-items-center rounded-md border border-slate-200 border-b-2 bg-slate-50 px-1.5 py-0.5 font-mono text-xs font-semibold text-slate-600">{children}</kbd>;
}

/**
 * Desconto no item selecionado (clique ou setas) ou no total da venda.
 * Aceita "5", "5,50", "R$ 5,50" ou "10%". Zero remove. Respeita o limite % do operador.
 */
function Desconto({
	carrinho, sel, descontoTotalCent, limitePct, onAplicar,
}: {
	carrinho: ItemCarrinho[]; sel: number; descontoTotalCent: number; limitePct: number;
	onAplicar: (alvo: number | "total", descontoCent: number) => void;
}) {
	const [alvo, setAlvo] = useState<number | "total">(sel >= 0 ? sel : "total");
	const [v, setV] = useState("");
	const brutoVenda = carrinho.reduce((a, i) => a + brutoItem(i), 0);
	const base = alvo === "total" ? carrinho.reduce((a, i) => a + subtotalItem(i), 0) : brutoItem(carrinho[alvo]) - (carrinho[alvo].promoCent ?? 0);
	const atual = alvo === "total" ? descontoTotalCent : carrinho[alvo].descontoCent;

	const texto = v.trim();
	const d = texto.endsWith("%") ? Math.round((base * Number(texto.slice(0, -1).replace(",", "."))) / 100) : parseCent(texto);
	// desconto total da venda depois de aplicar este
	const outros = carrinho.reduce((a, i, n) => a + (n === alvo ? 0 : i.descontoCent), 0) + (alvo === "total" ? 0 : descontoTotalCent);
	const pctVenda = brutoVenda ? ((outros + (Number.isFinite(d) ? d : 0)) / brutoVenda) * 100 : 0;

	let erro = "";
	if (texto && !Number.isFinite(d)) erro = "Valor inválido. Use 5, 5,50 ou 10%";
	else if (d < 0) erro = "O desconto não pode ser negativo";
	else if (d >= base) erro = `O desconto precisa ser menor que ${brl(base)}`;
	else if (pctVenda > limitePct + 1e-9) erro = `Acima do seu limite de ${limitePct}% da venda. Peça ao gerente.`;

	const ok = texto !== "" && !erro;
	return (
		<Modal titulo="Desconto" atalho="F4">
			<label className="mb-1 block text-sm font-medium text-slate-600">Aplicar em</label>
			<select
				value={String(alvo)}
				onChange={(e) => setAlvo(e.target.value === "total" ? "total" : Number(e.target.value))}
				className={campo}
			>
				<option value="total">Total da venda ({brl(carrinho.reduce((a, i) => a + subtotalItem(i), 0))})</option>
				{carrinho.map((i, n) => (
					<option key={n} value={n}>
						Item {n + 1}: {i.product.descricao} ({brl(brutoItem(i))})
					</option>
				))}
			</select>
			<input
				autoFocus
				value={v}
				onChange={(e) => setV(e.target.value)}
				onKeyDown={(e) => e.key === "Enter" && ok && onAplicar(alvo, d)}
				placeholder="R$ ou %  (ex.: 5,00 ou 10%)"
				className={`${campo} mt-3 text-2xl`}
			/>
			{erro ? (
				<p className="mt-2 text-sm text-red-700">{erro}</p>
			) : ok ? (
				<p className="mt-2 text-sm text-emerald-700">
					Desconto de {brl(d)} → {alvo === "total" ? "total" : "item"} fica {brl(base - d)}
				</p>
			) : (
				atual > 0 && <p className="mt-2 text-sm text-slate-600">Desconto atual: {brl(atual)}. Digite 0 para remover.</p>
			)}
			<div className="mt-5 flex items-center justify-between">
				<p className="text-xs text-slate-500"><span className="hidden lg:inline">Enter aplica · Esc cancela · </span>seu limite: {limitePct}%</p>
				<button disabled={!ok} onClick={() => onAplicar(alvo, d)} className="rounded-xl bg-emerald-600 px-5 py-2.5 font-semibold text-white hover:bg-emerald-500 disabled:opacity-40">
					Aplicar
				</button>
			</div>
		</Modal>
	);
}

const campo = "w-full rounded-xl border-0 bg-slate-50 px-4 py-3 ring-1 ring-slate-200 focus:bg-white focus:outline-none focus:ring-2 focus:ring-emerald-500";

function Prompt({ titulo, atalho, inicial, teclado = "text", onOk }: { titulo: string; atalho: string; inicial: string; teclado?: "text" | "numeric" | "decimal"; onOk: (v: string) => void }) {
	const [v, setV] = useState(inicial);
	return (
		<Modal titulo={titulo} atalho={atalho}>
			<input autoFocus inputMode={teclado} enterKeyHint="done" value={v} onChange={(e) => setV(e.target.value)} onKeyDown={(e) => e.key === "Enter" && onOk(v)} className={`${campo} text-2xl`} />
			<div className="mt-4 flex items-center justify-between gap-3">
				<p className="hidden text-xs text-slate-500 lg:block">Enter confirma · Esc cancela</p>
				<button onClick={() => onOk(v)} className="ml-auto rounded-xl bg-emerald-600 px-6 py-3 font-semibold text-white hover:bg-emerald-500">
					Confirmar
				</button>
			</div>
		</Modal>
	);
}

function Pagamento({
	tipo, total: base, promocoes, agora, pix, pixAuto = false, clientes, valeSugerido = "", onNovoCliente, onConfirmar,
}: {
	/** total: valor da venda antes do desconto por forma de pagamento. */
	tipo: "GERENCIAL" | "FISCAL"; total: number; promocoes: Promocao[]; agora: Date; pix: { chave: string; nome: string; cidade: string } | null;
	/** Pix com confirmação automática (Asaas da loja, liberado pela administração). */
	pixAuto?: boolean;
	clientes: Cliente[]; valeSugerido?: string; onNovoCliente: (c: Cliente) => void;
	onConfirmar: (p: VendaLocal["pagamentos"], cliente: Cliente | null, promo: PromoPagamento | null) => void;
}) {
	/** Promoção por forma de pagamento: só vale com a venda paga inteira nas formas dela. */
	const promoDe = (formas: Forma[]): PromoPagamento | null => {
		const p = promocaoPagamento(promocoes, [...new Set(formas)], agora);
		const d = descontoPagamento(p, base);
		return p && d > 0 ? { descontoCent: d, promocaoId: p.id, nome: p.nome } : null;
	};
	const totalPara = (formas: Forma[]) => base - (promoDe(formas)?.descontoCent ?? 0);
	const promoPagto = promocoes.filter((p) => p.tipo === "PAGAMENTO" && vigente(p, agora));
	/** Cliente do fiado; escolhendo: lista aberta; novo: cadastro rápido. */
	const [cliente, setCliente] = useState<Cliente | null>(null);
	const [escolhendo, setEscolhendo] = useState<false | "lista" | { novo: string }>(false);
	const [erroFiado, setErroFiado] = useState("");
	/** Valor em Pix aguardando o cliente pagar pelo QR Code. */
	const [cobranca, setCobranca] = useState<number | null>(null);
	/** Pix automático indisponível nesta cobrança: usa o QR da chave com confirmação manual. */
	const [pixManual, setPixManual] = useState(false);
	const [pags, setPags] = useState<{ forma: Forma; valorCent: number; valeId?: string; pixCobrancaId?: string }[]>([]);
	const [forma, setForma] = useState<Forma>("DINHEIRO");
	/** Vale-troca conferido no servidor (precisa de internet). */
	const [vale, setVale] = useState<{ id: string; codigo: string; saldo: number } | null>(null);
	const [codigoVale, setCodigoVale] = useState(valeSugerido);
	const [erroVale, setErroVale] = useState("");
	const [conferindo, setConferindo] = useState(false);
	const refVale = useRef<HTMLInputElement>(null);
	const usadoVale = vale ? pags.filter((p) => p.valeId === vale.id).reduce((a, p) => a + p.valorCent, 0) : 0;
	async function conferirVale() {
		const cod = codigoVale.replace(/\D/g, "");
		if (cod.length !== 8) return setErroVale("O código do vale tem 8 números");
		if (conferindo) return;
		setErroVale("");
		setConferindo(true);
		try {
			const r = await api<{ vale: { id: string; codigo: string; saldo_cent: number } }>(`/trocas/vale/${cod}`);
			const usado = pags.filter((p) => p.valeId === r.vale.id).reduce((a, p) => a + p.valorCent, 0);
			setVale({ id: r.vale.id, codigo: r.vale.codigo, saldo: r.vale.saldo_cent });
			setValor((Math.min(r.vale.saldo_cent - usado, falta) / 100).toFixed(2).replace(".", ","));
			setTimeout(() => ref.current?.focus(), 0);
		} catch (e) {
			setVale(null);
			setErroVale(e instanceof ApiError ? e.message : "Sem internet: o vale-troca só pode ser conferido com internet.");
		} finally {
			setConferindo(false);
		}
	}
	const pago = pags.reduce((a, p) => a + p.valorCent, 0);
	const promoAtual = promoDe([...pags.map((p) => p.forma), forma]);
	const total = base - (promoAtual?.descontoCent ?? 0);
	const falta = Math.max(total - pago, 0);
	const [valor, setValor] = useState((total / 100).toFixed(2).replace(".", ","));
	/** O operador digitou o valor: trocar a forma não mexe mais no campo. */
	const [editado, setEditado] = useState(false);
	useEffect(() => {
		if (!editado) setValor((falta / 100).toFixed(2).replace(".", ","));
	}, [falta]); // eslint-disable-line react-hooks/exhaustive-deps
	const ref = useRef<HTMLInputElement>(null);

	function adicionar(pixRecebido = false, cli: Cliente | null = cliente, pixCobrancaId?: string) {
		const v = pixRecebido && cobranca ? cobranca : parseCent(valor);
		if (!Number.isFinite(v) || v <= 0) return;
		if (forma !== "DINHEIRO" && v > falta) return; // troco só em dinheiro
		setErroFiado("");
		if (forma === "VALE") {
			if (!vale) return void conferirVale();
			if (v > vale.saldo - usadoVale) return setErroVale(`O vale tem ${brl(vale.saldo - usadoVale)} disponível`);
		}
		if (forma === "FIADO") {
			if (!cli) return setEscolhendo("lista");
			const jaFiado = pags.filter((p) => p.forma === "FIADO").reduce((a, p) => a + p.valorCent, 0);
			const disp = disponivel(cli);
			if (disp !== null && jaFiado + v > disp) {
				return setErroFiado(`Passa do limite de fiado de ${cli.nome}: disponível ${brl(Math.max(disp - jaFiado, 0))} (deve ${brl(cli.saldo_cent)} de ${brl(cli.limite_cent ?? 0)}).`);
			}
		}
		if (forma === "PIX" && (pix || pixAuto) && !pixRecebido) {
			setPixManual(false);
			setCobranca(v); // mostra o QR Code; só registra quando o pagamento for confirmado
			return;
		}
		setCobranca(null);
		const novos = [...pags, { forma, valorCent: v, ...(forma === "VALE" && vale ? { valeId: vale.id } : {}), ...(pixCobrancaId ? { pixCobrancaId } : {}) }];
		const novoPago = pago + v;
		const totalFim = totalPara(novos.map((p) => p.forma));
		if (novoPago >= totalFim) {
			// troco sai do último pagamento em dinheiro
			let troco = novoPago - totalFim;
			const final = novos.map((p) => ({ ...p, trocoCent: 0 }));
			for (let i = final.length - 1; i >= 0 && troco > 0; i--) {
				if (final[i].forma === "DINHEIRO") {
					final[i].trocoCent = troco;
					troco = 0;
				}
			}
			onConfirmar(final, final.some((p) => p.forma === "FIADO") ? cli : null, promoDe(novos.map((p) => p.forma)));
		} else {
			setPags(novos);
			setEditado(false);
			setValor(((totalFim - novoPago) / 100).toFixed(2).replace(".", ","));
			ref.current?.select();
		}
	}

	const trocoPrevisto = forma === "DINHEIRO" ? Math.max(parseCent(valor) - falta, 0) : 0;
	const rotulo = (f: Forma) => FORMAS.find((x) => x.forma === f)?.rotulo ?? f;

	const escolher = (c: Cliente) => {
		setCliente(c);
		setEscolhendo(false);
		setTimeout(() => ref.current?.focus(), 0);
	};

	return (
		<Modal titulo={tipo === "FISCAL" ? "Pagamento · NFC-e" : "Pagamento · Venda gerencial"} atalho={tipo === "FISCAL" ? "F9" : "F8"} largo>
			{escolhendo ? (
				<div>
					<p className="mb-2 text-sm font-medium text-slate-600">Fiado de {brl(Number.isFinite(parseCent(valor)) ? parseCent(valor) : falta)} para qual cliente?</p>
					{typeof escolhendo === "object" ? (
						<NovoClienteRapido
							nome={escolhendo.novo}
							onCriado={(c) => {
								onNovoCliente(c);
								escolher(c);
							}}
							onVoltar={() => setEscolhendo("lista")}
						/>
					) : (
						<SeletorCliente clientes={clientes} onEscolher={escolher} onNovo={(n) => setEscolhendo({ novo: n })} />
					)}
					<button type="button" onClick={() => (setEscolhendo(false), setForma("DINHEIRO"))} className="mt-2 w-full rounded-xl py-2 text-sm text-slate-500 hover:bg-slate-50">
						Voltar ao pagamento
					</button>
				</div>
			) : cobranca !== null && pixAuto && !pixManual ? (
				<CobrancaPixAuto
					valorCent={cobranca}
					onPago={(id) => adicionar(true, cliente, id)}
					onManual={pix ? () => setPixManual(true) : undefined}
					onVoltar={() => {
						setCobranca(null);
						setTimeout(() => ref.current?.focus(), 0);
					}}
				/>
			) : cobranca !== null && pix ? (
				<CobrancaPix
					{...pix}
					valorCent={cobranca}
					onRecebido={() => adicionar(true)}
					onVoltar={() => {
						setCobranca(null);
						setTimeout(() => ref.current?.focus(), 0);
					}}
				/>
			) : (
			<>
			<div className="flex items-end justify-between rounded-2xl bg-slate-900 px-5 py-4 text-white">
				<div>
					<div className="text-xs font-medium uppercase tracking-[0.2em] text-emerald-300/80">{pags.length ? "Falta pagar" : "Total"}</div>
					<div className="text-4xl font-bold tabular-nums">{brl(falta)}</div>
				</div>
				{pags.length > 0 && <div className="text-right text-sm text-slate-400 tabular-nums">de {brl(total)}</div>}
			</div>
			{promoAtual ? (
				<p className="mt-2 rounded-xl bg-orange-50 px-3 py-2 text-sm text-orange-900 ring-1 ring-orange-200">
					<b>{promoAtual.nome}:</b> desconto de {brl(promoAtual.descontoCent)} (de {brl(base)} por {brl(total)}). Vale com a venda paga toda nesta forma.
				</p>
			) : (
				promoPagto.length > 0 && (
					<p className="mt-2 rounded-xl bg-slate-50 px-3 py-2 text-xs text-slate-600">
						Promoção: {promoPagto.map((p) => descreverPromocao(p, brl)).join(" · ")} (pagando a venda toda assim).
					</p>
				)
			)}
			<div className="mt-4 grid grid-cols-3 gap-2 sm:grid-cols-6">
				{FORMAS.map((f) => (
					<button
						key={f.forma}
						onClick={() => {
							setForma(f.forma);
							if (f.forma === "FIADO" && !cliente) setEscolhendo("lista");
							else if (f.forma === "VALE" && !vale) setTimeout(() => refVale.current?.focus(), 0);
							else ref.current?.focus();
						}}
						className={`flex flex-col items-center gap-1 rounded-xl py-3 text-sm font-medium ring-1 transition ${
							forma === f.forma ? "bg-emerald-600 text-white ring-emerald-600" : "bg-white text-slate-700 ring-slate-200 hover:ring-slate-300"
						}`}
					>
						<IconeForma forma={f.forma} />
						{f.rotulo}
						{!TOQUE && <span className={`font-mono text-[10px] ${forma === f.forma ? "text-emerald-100" : "text-slate-400"}`}>tecla {f.tecla}</span>}
					</button>
				))}
			</div>
			<label className="mt-4 block text-sm font-medium text-slate-600">Valor recebido em {rotulo(forma)}</label>
			<input
				ref={ref}
				autoFocus={!TOQUE}
				inputMode="decimal"
				enterKeyHint="done"
				onFocus={(e) => e.target.select()}
				value={valor}
				onChange={(e) => (setValor(e.target.value), setEditado(true))}
				onKeyDown={(e) => {
					const f = FORMAS.find((x) => x.tecla === e.key.toUpperCase());
					if (f && !e.ctrlKey) {
						e.preventDefault();
						setForma(f.forma);
						if (f.forma === "FIADO" && !cliente) setEscolhendo("lista");
						if (f.forma === "VALE" && !vale) setTimeout(() => refVale.current?.focus(), 0);
					}
					if (e.key === "Enter") {
						e.preventDefault(); // não deixa o mesmo Enter "clicar" no botão que aparece em seguida (Pix recebido)
						if (!e.repeat) adicionar();
					}
				}}
				className={`${campo} mt-1 text-right text-4xl font-semibold tabular-nums`}
			/>
			{trocoPrevisto > 0 && (
				<div className="mt-3 flex items-center justify-between rounded-xl bg-emerald-50 px-4 py-3 text-emerald-800">
					<span className="font-medium">Troco</span>
					<span className="text-2xl font-bold tabular-nums">{brl(trocoPrevisto)}</span>
				</div>
			)}
			{pags.length > 0 && (
				<ul className="mt-3 divide-y divide-slate-100 rounded-xl ring-1 ring-slate-200">
					{pags.map((p, i) => (
						<li key={i} className="flex justify-between px-4 py-2 text-sm">
							<span>{rotulo(p.forma)}</span>
							<span className="tabular-nums">{brl(p.valorCent)}</span>
						</li>
					))}
				</ul>
			)}
			{forma === "FIADO" && cliente && (
				<div className="mt-3 flex items-center justify-between gap-2 rounded-xl bg-amber-50 px-3 py-2 text-sm text-amber-900">
					<span className="min-w-0">
						<b className="block truncate">{cliente.nome}</b>
						<span className="text-xs">
							deve {brl(cliente.saldo_cent)}
							{disponivel(cliente) !== null ? ` · disponível ${brl(disponivel(cliente)!)}` : " · sem limite"}
						</span>
					</span>
					<button type="button" onClick={() => setEscolhendo("lista")} className="shrink-0 rounded-lg px-2 py-1 text-xs ring-1 ring-amber-300">
						Trocar
					</button>
				</div>
			)}
			{erroFiado && <p className="mt-3 rounded-xl bg-red-50 px-3 py-2 text-sm text-red-700">{erroFiado}</p>}
			{forma === "VALE" && (
				<div className="mt-3 rounded-xl bg-rose-50 px-3 py-2 text-sm text-rose-900">
					{vale ? (
						<div className="flex items-center justify-between gap-2">
							<span>
								Vale <b className="tabular-nums">{vale.codigo}</b> · disponível <b>{brl(vale.saldo - usadoVale)}</b>
								{vale.saldo - usadoVale > falta && <span className="block text-xs">O que sobrar continua no vale para a próxima compra.</span>}
							</span>
							<button type="button" onClick={() => (setVale(null), setCodigoVale(""), setTimeout(() => refVale.current?.focus(), 0))} className="shrink-0 rounded-lg px-2 py-1 text-xs ring-1 ring-rose-300">
								Outro vale
							</button>
						</div>
					) : (
						<div className="flex gap-2">
							<input
								ref={refVale}
								inputMode="numeric"
								value={codigoVale}
								onChange={(e) => setCodigoVale(e.target.value)}
								onKeyDown={(e) => {
									if (e.key === "Enter") {
										e.preventDefault();
										void conferirVale();
									}
								}}
								placeholder="Código do vale (8 números)"
								className={`${campo} tabular-nums`}
							/>
							<button type="button" disabled={conferindo} onClick={() => void conferirVale()} className="shrink-0 rounded-xl bg-rose-700 px-3 font-semibold text-white disabled:opacity-60">
								{conferindo ? "Conferindo…" : "Conferir"}
							</button>
						</div>
					)}
					{erroVale && <p className="mt-1 text-red-700">{erroVale}</p>}
				</div>
			)}
			{forma === "PIX" && (
				<p className="mt-3 rounded-xl bg-slate-50 px-3 py-2 text-xs text-slate-600">
					{pixAuto ? "Enter mostra o QR Code do Pix com o valor; a venda fecha sozinha quando o pagamento cair." : pix ? "Enter mostra o QR Code do Pix com o valor para o cliente pagar." : "Cadastre a chave Pix da loja em Configurações para mostrar o QR Code aqui."}
				</p>
			)}
			<button
				onClick={() => adicionar()}
				className="mt-4 w-full rounded-2xl bg-emerald-600 py-4 text-lg font-bold text-white shadow-lg shadow-emerald-600/25 hover:bg-emerald-500"
			>
				{forma === "PIX" && (pix || pixAuto)
					? "Mostrar QR Code do Pix"
					: Number.isFinite(parseCent(valor)) && parseCent(valor) < falta
						? `Receber ${brl(parseCent(valor))} e continuar`
						: "Confirmar pagamento"}
			</button>
			<p className="mt-3 hidden text-xs text-slate-500 lg:block">D Dinheiro · P Pix · B Débito · C Crédito · F Fiado · V Vale-troca · Enter confirma · Esc volta</p>
			</>
			)}
		</Modal>
	);
}

function Modal({ titulo, atalho, largo, children }: { titulo: string; atalho?: string; largo?: boolean; children: React.ReactNode }) {
	return (
		<div className="fixed inset-0 z-20 grid place-items-center bg-slate-900/50 p-2 sm:p-4 backdrop-blur-sm">
			<div className={`max-h-[calc(100dvh-1rem)] w-full overflow-y-auto ${largo ? "max-w-lg" : "max-w-md"} rounded-3xl bg-white p-5 shadow-2xl sm:p-6`}>
				<div className="mb-4 flex items-center justify-between gap-2">
					<h2 className="text-xl font-semibold">{titulo}</h2>
					<div className="flex items-center gap-2">
						{atalho && !TOQUE && <Tecla>{atalho}</Tecla>}
						<button
							type="button"
							onClick={() => window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }))}
							aria-label="Fechar"
							title="Fechar (Esc)"
							className="grid size-9 place-items-center rounded-lg text-lg text-slate-400 hover:bg-slate-100 hover:text-slate-700"
						>
							✕
						</button>
					</div>
				</div>
				{children}
			</div>
		</div>
	);
}

/* Ícones (traço simples, sem dependências) */
const svg = { fill: "none", stroke: "currentColor", strokeWidth: 1.8, strokeLinecap: "round" as const, strokeLinejoin: "round" as const };
function IconeWhats() {
	return (
		<svg viewBox="0 0 24 24" className="size-5" fill="currentColor" aria-hidden>
			<path d="M12 2a10 10 0 0 0-8.6 15.1L2 22l5-1.3A10 10 0 1 0 12 2Zm0 18.2c-1.5 0-3-.4-4.2-1.2l-.3-.2-3 .8.8-2.9-.2-.3A8.2 8.2 0 1 1 12 20.2Zm4.5-6.1c-.2-.1-1.5-.7-1.7-.8-.2-.1-.4-.1-.6.1l-.8 1c-.1.2-.3.2-.5.1a6.7 6.7 0 0 1-3.3-2.9c-.3-.4.2-.4.7-1.3.1-.2 0-.3 0-.4l-.8-1.8c-.2-.5-.4-.4-.6-.4h-.5a1 1 0 0 0-.7.3 3 3 0 0 0-.9 2.2c0 1.3.9 2.5 1 2.7.1.2 1.9 2.9 4.6 4 1.7.7 2.4.8 3.2.7.5-.1 1.5-.6 1.8-1.2.2-.6.2-1.1.1-1.2l-.5-.3Z" />
		</svg>
	);
}

function IconeScanner() {
	return (
		<svg viewBox="0 0 24 24" className="size-7 shrink-0 text-emerald-600" {...svg}>
			<path d="M3 7V5a2 2 0 0 1 2-2h2M17 3h2a2 2 0 0 1 2 2v2M21 17v2a2 2 0 0 1-2 2h-2M7 21H5a2 2 0 0 1-2-2v-2M7 8v8M10.5 8v8M14 8v8M17 8v8" />
		</svg>
	);
}
function IconeImpressora() {
	return (
		<svg viewBox="0 0 24 24" className="size-5" {...svg}>
			<path d="M7 9V3h10v6M7 17H5a2 2 0 0 1-2-2v-4a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2v4a2 2 0 0 1-2 2h-2M7 14h10v7H7z" />
		</svg>
	);
}
function IconeForma({ forma }: { forma: Forma }) {
	const d: Record<string, string> = {
		DINHEIRO: "M3 7h18v10H3zM12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6ZM6 10v4M18 10v4",
		PIX: "M12 3l9 9-9 9-9-9 9-9ZM8 12l4 4 4-4-4-4-4 4Z",
		DEBITO: "M3 6h18v12H3zM3 10h18M7 15h4",
		CREDITO: "M3 6h18v12H3zM3 10h18M7 15h2M12 15h2",
		FIADO: "M6 3h9l4 4v14H6zM9 10h7M9 14h7M9 18h4",
		VALE: "M3 8h18v8H3zM8 8v8M12 11h5M12 14h3",
	};
	return (
		<svg viewBox="0 0 24 24" className="size-6" {...svg}>
			<path d={d[forma] ?? d.DEBITO} />
		</svg>
	);
}

function IconeCamera() {
	return (
		<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" className="size-6" aria-hidden>
			<path d="M3 7V5a2 2 0 0 1 2-2h2M17 3h2a2 2 0 0 1 2 2v2M21 17v2a2 2 0 0 1-2 2h-2M7 21H5a2 2 0 0 1-2-2v-2" />
			<path d="M7 8v8M10 8v8M13 8v8M17 8v8" />
		</svg>
	);
}
