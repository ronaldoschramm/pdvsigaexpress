import { useEffect, useState } from "react";
import { api, brl } from "../lib/api";

interface Modulo { modulo: string; nome: string; precoCent: number; testeDias: number; notasMes?: number; status: string | null; testeAte: string | null; liberado: boolean; podeTestar: boolean; incluso?: boolean; planoNome?: string | null; avisos?: string[]; quantidade?: number; porQuantidade?: boolean }

const dataBr = (d: string | null) => (d ? new Date(`${d}T12:00:00Z`).toLocaleDateString("pt-BR", { timeZone: "UTC" }) : "");

const TEXTO: Record<string, { titulo: string; itens: string[] }> = {
	FINANCEIRO: {
		titulo: "Financeiro",
		itens: [
			"Contas a pagar e a receber, com parcelas e contas fixas",
			"Fluxo de caixa: o que entrou, o que saiu e o que vem por aí",
			"Vendas do caixa e NF-e de compra entram sozinhas",
			"Boleto e Pix pela sua conta Asaas, com baixa automática",
			"Lembretes de pagamento por e-mail para os clientes (inclusive do fiado)",
		],
	},
	COMPRAS: {
		titulo: "Compras",
		itens: [
			"O que comprar: sugestão pela venda dos últimos dias e pelo estoque mínimo",
			"Pedido de compra enviado ao fornecedor pelo WhatsApp ou impresso",
			"Conferência na chegada: o que faltou, o que sobrou e preço diferente",
			"Custo médio atualizado sozinho, com o frete rateado",
			"Preço de venda sugerido quando o custo sobe (você aprova)",
			"Fornecedores, histórico de compras e contas a pagar no Financeiro",
			"NF-e de compra emitidas contra o seu CNPJ buscadas na SEFAZ sozinhas, 1x por dia, com o XML guardado (depois de contratar; no teste, pelo botão \"Buscar agora\")",
		],
	},
	COMANDAS: {
		titulo: "Mesas e comandas",
		itens: [
			"Para bar, lanchonete, padaria com comanda e restaurante com mesas",
			"Abra a comanda pelo número do cartão ou da mesa, em qualquer celular ou computador da loja",
			"Lance os itens com observação (\"sem cebola\", \"bem passado\"); cada um fica com o nome de quem lançou",
			"Feche no caixa digitando o número: os itens entram na tela de pagamento de sempre",
			"NFC-e, Pix, cartão, fiado, estoque e fechamento de caixa como numa venda comum",
			"Lista de comandas abertas com o total de cada uma, para ninguém sair sem pagar",
			"Garçom e atendente usam o login de usuário do plano",
		],
	},
	ORCAMENTOS: {
		titulo: "Orçamentos",
		itens: [
			"Ideal para depósitos de material de construção",
			"Também para madeireiras, vidraçarias, marmorarias, casas de tintas, elétrica e hidráulica, autopeças, distribuidoras de bebidas, atacarejos, papelarias, lojas de móveis e colchões, informática, agropecuárias e encomendas (confeitaria, uniformes, gráfica)",
			"O vendedor monta o orçamento com os preços do dia, o cliente, a validade e o desconto",
			"Impresso (ou PDF) e enviado pelo WhatsApp com os itens, o total e a validade",
			"No caixa, O + número (ex.: O12) traz os itens com o preço combinado, dentro da validade",
			"Desconto aprovado no orçamento vale no caixa, mesmo com operador de limite menor",
			"Lista dos orçamentos em aberto, vencidos, vendidos e cancelados",
		],
	},
	CARDAPIO: {
		titulo: "Cardápio digital",
		itens: [
			"Para lanchonete, bar, pizzaria, açaí, padaria, restaurante e confeitaria",
			"Cardápio no celular do cliente por QR Code na mesa ou link no Instagram e no WhatsApp",
			"Fotos, categorias (Lanches, Bebidas...) e descrição de cada item",
			"Preço sempre igual ao do caixa: mudou no PDV, mudou no cardápio",
			"Promoções aparecem sozinhas; o que acabou no estoque fica como esgotado",
			"Horário de funcionamento com \"aberto agora\" e botão para pedir pelo WhatsApp",
			"QR Code pronto para imprimir",
		],
	},
	USUARIOS: {
		titulo: "Usuário adicional",
		itens: [
			"Mais uma pessoa no caixa, no balcão ou lançando comandas, sem mudar de plano",
			"Vale para qualquer plano, inclusive o Grátis",
			"Cada usuário tem nome e PIN próprios; as vendas ficam registradas com quem vendeu",
			"Contrate quantos precisar e mude a quantidade quando quiser",
			"A mensalidade chega junto com a cobrança da plataforma",
		],
	},
	NOTAS: {
		titulo: "Notas fiscais (NF-e e NFS-e) e Ordem de serviço",
		itens: [
			"NF-e (modelo 55) para empresas, entregas e vendas para outros estados",
			"Destinatário com endereço, frete, transportadora e volumes",
			"Venda a prazo com parcelas (duplicatas) que entram no Financeiro",
			"DANFE em PDF, XML, cancelamento e carta de correção",
			"NFS-e (nota de serviço) pelo padrão nacional, enviada à sua prefeitura",
			"Usa as notas do seu plano: NFC-e, NF-e e NFS-e somam na mesma franquia do mês",
			"Ordem de serviço: entrada do aparelho ou veículo com comprovante impresso",
			"Orçamento com serviços e peças, aprovação do cliente e aviso pelo WhatsApp",
			"Peças reservadas no estoque, entrega e recebimento no caixa (inclusive fiado)",
			"NFS-e da mão de obra e NF-e/NFC-e das peças direto da OS",
			"Relatórios por técnico, tempo médio e peças mais usadas",
		],
	},
};

/** Configurações › Adicionais: teste grátis, contratar e cancelar módulos pagos. */
export default function Adicionais({ onMudou }: { onMudou?: () => void }) {
	const [d, setD] = useState<{ modulos: Modulo[]; cobrancaConfigurada: boolean } | null>(null);
	const [erro, setErro] = useState("");
	const [aviso, setAviso] = useState("");
	const [ocupado, setOcupado] = useState(false);
	/** Quantidade escolhida no Usuário adicional (antes de contratar ou para mudar). */
	const [qtd, setQtd] = useState<number | null>(null);
	const carregar = () => api<{ modulos: Modulo[]; cobrancaConfigurada: boolean }>("/tenant/modulos").then(setD).catch((e) => setErro((e as Error).message));
	useEffect(() => {
		carregar();
	}, []);
	if (!d?.modulos.length) return erro ? <p className="rounded-xl bg-red-50 p-4 text-sm text-red-800">{erro}</p> : null;

	async function acao(m: Modulo, oque: "experimentar" | "contratar" | "cancelar" | "quantidade", ok: string, quantidade?: number) {
		if (oque === "cancelar" && !confirm(m.porQuantidade ? `Cancelar os usuários adicionais? A loja volta ao limite de usuários do plano.` : `Cancelar o ${m.nome}? O menu some, mas seus lançamentos ficam guardados caso volte a contratar.`)) return;
		setErro("");
		setAviso("");
		setOcupado(true);
		try {
			await api(`/tenant/modulos/${m.modulo.toLowerCase()}/${oque}`, { method: "POST", ...(quantidade ? { body: { quantidade } } : {}) });
			setQtd(null);
			setAviso(ok);
			await carregar();
			onMudou?.();
		} catch (e) {
			setErro((e as Error).message);
		} finally {
			setOcupado(false);
		}
	}

	return (
		<section className="space-y-3 rounded-xl bg-white p-5 shadow">
			<h2 className="text-lg font-semibold">Adicionais</h2>
			{aviso && <p className="rounded-lg bg-emerald-50 px-3 py-2 text-sm text-emerald-800">{aviso}</p>}
			{erro && <p className="rounded-lg bg-red-50 px-3 py-2 text-sm text-red-800">{erro}</p>}
			{d.modulos.map((m) => {
				const t = TEXTO[m.modulo] ?? { titulo: m.nome, itens: [] };
				const situacao =
					m.incluso ? [`Incluído no seu plano ${m.planoNome ?? ""}`.trim(), "bg-emerald-100 text-emerald-800"]
					: m.status === "ATIVO" ? ["Contratado", "bg-emerald-100 text-emerald-800"]
					: m.status === "CORTESIA" ? ["Liberado pela administração", "bg-emerald-100 text-emerald-800"]
					: m.status === "TESTE" && m.liberado ? [`Teste grátis até ${dataBr(m.testeAte)}`, "bg-sky-100 text-sky-800"]
					: m.status === "TESTE" ? ["Teste grátis acabou", "bg-amber-100 text-amber-800"]
					: m.status === "CANCELADO" ? ["Cancelado", "bg-slate-100 text-slate-600"]
					: null;
				return (
					<div key={m.modulo} className="rounded-xl p-4 ring-1 ring-slate-200">
						<div className="flex flex-wrap items-baseline justify-between gap-2">
							<div className="text-base font-semibold">{t.titulo}</div>
							{m.incluso ? <div className="text-sm font-medium text-emerald-700">no plano</div> : <div className="text-sm"><b className="text-lg">{brl(m.precoCent)}</b>/mês{m.porQuantidade ? " por usuário" : ""}</div>}
						</div>
						{situacao && <span className={`mt-1 inline-block rounded-full px-2 py-0.5 text-xs font-medium ${situacao[1]}`}>{situacao[0]}</span>}
						<ul className="mt-2 space-y-1 text-sm text-slate-600">
							{t.itens.map((x) => <li key={x}>✓ {x}</li>)}
							{m.notasMes ? <li>✓ Busca automática na SEFAZ: até {m.notasMes} notas de fornecedor por mês (passou disso, cada uma usa 1 nota avulsa). A entrada de notas por XML ou digitada é ilimitada.</li> : null}
							{m.avisos?.map((x) => <li key={x} className="rounded-lg bg-amber-50 p-2 text-amber-900">⚠ {x}</li>)}
						</ul>
						{m.porQuantidade && !m.incluso && m.status !== "CORTESIA" && d.cobrancaConfigurada && (() => {
							const ativo = m.status === "ATIVO";
							const atual = ativo ? m.quantidade ?? 1 : 1;
							const q = qtd ?? atual;
							const plural = (n: number) => `${n} usuário${n > 1 ? "s" : ""} adicional${n > 1 ? "is" : ""}`;
							return (
								<div className="mt-3 flex flex-wrap items-center gap-3 rounded-lg bg-slate-50 p-3">
									{ativo && <span className="text-sm">Contratado: <b>{plural(atual)}</b> · {brl(m.precoCent * atual)}/mês</span>}
									<div className="flex items-center gap-1">
										<button disabled={ocupado || q <= 1} onClick={() => setQtd(Math.max(1, q - 1))} className="h-9 w-9 rounded-lg bg-white text-lg font-bold ring-1 ring-slate-300 disabled:opacity-40" aria-label="Menos um usuário">−</button>
										<span className="w-10 text-center text-lg font-bold tabular-nums">{q}</span>
										<button disabled={ocupado || q >= 50} onClick={() => setQtd(Math.min(50, q + 1))} className="h-9 w-9 rounded-lg bg-white text-lg font-bold ring-1 ring-slate-300 disabled:opacity-40" aria-label="Mais um usuário">+</button>
									</div>
									<span className="text-sm text-slate-600">= <b>{brl(m.precoCent * q)}</b>/mês</span>
									{ativo ? (
										q !== atual && (
											<button disabled={ocupado} onClick={() => acao(m, "quantidade", `Agora são ${plural(q)}. A mensalidade do adicional passa a ${brl(m.precoCent * q)}.`, q)} className="rounded-xl bg-emerald-600 px-4 py-2 font-semibold text-white hover:bg-emerald-500 disabled:opacity-50">
												Mudar para {q}
											</button>
										)
									) : (
										<button disabled={ocupado} onClick={() => acao(m, "contratar", `${plural(q)} contratado${q > 1 ? "s" : ""}. Já dá para cadastrar em Operadores; a mensalidade chega junto com a cobrança da plataforma.`, q)} className="rounded-xl bg-emerald-600 px-4 py-2 font-semibold text-white hover:bg-emerald-500 disabled:opacity-50">
											Contratar {q}
										</button>
									)}
								</div>
							);
						})()}
						<div className="mt-3 flex flex-wrap gap-2">
							{m.podeTestar && (
								<button disabled={ocupado} onClick={() => acao(m, "experimentar", `${m.nome} liberado por ${m.testeDias} dias. Ele já aparece no menu.`)} className="rounded-xl bg-sky-600 px-4 py-2 font-semibold text-white hover:bg-sky-500 disabled:opacity-50">
									Testar {m.testeDias} dias grátis
								</button>
							)}
							{!m.porQuantidade && !m.incluso && m.status !== "ATIVO" && m.status !== "CORTESIA" && d.cobrancaConfigurada && (
								<button disabled={ocupado} onClick={() => acao(m, "contratar", `${m.nome} contratado. A mensalidade chega junto com a cobrança da plataforma${m.status === "TESTE" && m.liberado ? ", depois do teste" : ""}.`)} className="rounded-xl bg-emerald-600 px-4 py-2 font-semibold text-white hover:bg-emerald-500 disabled:opacity-50">
									Contratar
								</button>
							)}
							{!m.incluso && (m.status === "ATIVO" || (m.status === "TESTE" && m.liberado)) && (
								<button disabled={ocupado} onClick={() => acao(m, "cancelar", `${m.nome} cancelado.`)} className="rounded-xl bg-white px-4 py-2 font-medium text-red-700 ring-1 ring-slate-300 hover:bg-red-50 disabled:opacity-50">
									Cancelar
								</button>
							)}
						</div>
					</div>
				);
			})}
		</section>
	);
}
