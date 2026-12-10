import { brl } from "../lib/api";
import QrCode from "./QrCode";

export interface CupomDados {
	loja: string;
	cnpj: string;
	/** Razão social, IE, endereço e telefone da loja (lib/cabecalho.ts: cabecalhoLoja). */
	razao?: string;
	ie?: string | null;
	endereco?: string[];
	telefone?: string | null;
	itens: { descricao: string; qtd: string; un: string; unit: number; total: number }[];
	descontoCent: number;
	totalCent: number;
	pagamentos: { forma: string; valorCent: number; trocoCent: number }[];
	cpf: string | null;
	data: string;
	fiscal: {
		chave: string; numero: number; serie: number; qrcode_url: string;
		protocolo?: string | null; autorizado_em?: string | null; url_consulta?: string | null;
		/** Fora de produção o DANFCE avisa que não tem valor fiscal. */
		ambiente?: "SANDBOX" | "HOMOLOGACAO" | "PRODUCAO";
		uf?: string;
	} | null;
	/** Mensagem da loja (ex.: "Boas Festas!"), já filtrada pelo período de validade. */
	mensagem?: string | null;
	/** Quanto o cliente economizou (promoções e descontos): "Você economizou R$ X". */
	economiaCent?: number;
	/** Venda no fiado: cliente e quanto ele passa a dever (com linha para assinatura). */
	fiado?: { cliente: string; saldoCent: number } | null;
	/** Conferência da conta da comanda (antes de pagar): não é cupom; mostra quanto fica para cada pessoa. */
	preConta?: { titulo: string; porPessoa: number[] } | null;
}

const cnpjFmt = (c: string) => c.replace(/^(\d{2})(\d{3})(\d{3})(\d{4})(\d{2})$/, "$1.$2.$3/$4-$5");
const docFmt = (d: string) => (d.length === 11 ? d.replace(/^(\d{3})(\d{3})(\d{3})(\d{2})$/, "$1.$2.$3-$4") : cnpjFmt(d));
const dataHora = (iso: string) => new Date(iso).toLocaleString("pt-BR", { timeZone: "America/Sao_Paulo" });
const FORMA: Record<string, string> = { DINHEIRO: "Dinheiro", PIX: "PIX", CREDITO: "Cartão de Crédito", DEBITO: "Cartão de Débito", FIADO: "Crédito Loja (fiado)", VALE: "Crédito Loja (vale-troca)" };

const centro = { textAlign: "center" } as const;
const entre = { display: "flex", justifyContent: "space-between", gap: "2mm" } as const;

/**
 * Layout do cupom impresso. Papel (80 mm, 58 mm ou A4) e tamanho da página: lib/impressao.ts.
 * Fiscal: DANFCE na ordem do Manual de Especificações do DANFE NFC-e (divisões I a IX).
 */
export default function Cupom({ dados: d, logo, id = "cupom" }: { dados: CupomDados; logo?: string | null; id?: string }) {
	const linha = <div style={{ borderTop: "1px dashed #000", margin: "1.5mm 0" }} />;
	const f = d.fiscal;
	const semValor = f && f.ambiente && f.ambiente !== "PRODUCAO";
	const troco = d.pagamentos.reduce((a, p) => a + p.trocoCent, 0);
	const brutoItens = d.itens.reduce((a, i) => a + i.total, 0);

	return (
		<div id={id}>
			{/* I · Emitente */}
			{logo && <img src={logo} alt="" style={{ display: "block", margin: "0 auto 2mm", maxWidth: "48mm", maxHeight: "24mm" }} />}
			<div style={{ ...centro, fontWeight: "bold" }}>{d.loja}</div>
			{d.razao && d.razao !== d.loja && <div style={centro}>{d.razao}</div>}
			<div style={centro}>
				CNPJ {cnpjFmt(d.cnpj)}
				{d.ie ? ` IE ${d.ie}` : ""}
			</div>
			{d.endereco?.map((l, n) => (
				<div key={n} style={centro}>
					{l}
				</div>
			))}
			{d.telefone && <div style={centro}>Tel/WhatsApp: {d.telefone}</div>}
			{linha}

			{/* II · Identificação do documento */}
			{f ? (
				<>
					<div style={{ ...centro, fontWeight: "bold" }}>Documento Auxiliar da Nota Fiscal de Consumidor Eletrônica</div>
					{semValor && (
						<div style={{ ...centro, fontWeight: "bold" }}>
							{f.ambiente === "SANDBOX" ? "NOTA SIMULADA (TREINO)" : "EMITIDA EM AMBIENTE DE HOMOLOGAÇÃO"} - SEM VALOR FISCAL
						</div>
					)}
				</>
			) : d.preConta ? (
				<>
					<div style={{ ...centro, fontWeight: "bold" }}>CONFERÊNCIA DE CONTA</div>
					<div style={{ ...centro, fontWeight: "bold" }}>{d.preConta.titulo}</div>
					<div style={centro}>*** NÃO É DOCUMENTO FISCAL ***</div>
				</>
			) : (
				<>
					<div style={{ ...centro, fontWeight: "bold" }}>COMPROVANTE GERENCIAL</div>
					<div style={centro}>*** SEM VALOR FISCAL ***</div>
				</>
			)}
			{linha}

			{/* III · Itens */}
			{d.itens.map((i, n) => (
				<div key={n}>
					<div>
						{String(n + 1).padStart(3, "0")} {i.descricao}
					</div>
					<div style={entre}>
						<span>
							{i.qtd} {i.un} x {brl(i.unit)}
						</span>
						<span>{brl(i.total)}</span>
					</div>
				</div>
			))}
			{linha}

			{/* IV · Totais e pagamento */}
			<div style={entre}>
				<span>Qtde. total de itens</span>
				<span>{d.itens.length}</span>
			</div>
			{d.descontoCent > 0 && (
				<>
					<div style={entre}>
						<span>Valor total R$</span>
						<span>{brl(brutoItens)}</span>
					</div>
					<div style={entre}>
						<span>Desconto R$</span>
						<span>-{brl(d.descontoCent)}</span>
					</div>
				</>
			)}
			<div style={{ ...entre, fontWeight: "bold", fontSize: 14 }}>
				<span>{f ? "Valor a pagar R$" : "TOTAL"}</span>
				<span>{brl(d.totalCent)}</span>
			</div>
			{d.preConta && d.preConta.porPessoa.length > 1 && (
				<div style={{ ...entre, fontWeight: "bold" }}>
					<span>Dividido por {d.preConta.porPessoa.length}</span>
					<span>{d.preConta.porPessoa.every((v) => v === d.preConta!.porPessoa[0]) ? `${brl(d.preConta.porPessoa[0])} cada` : d.preConta.porPessoa.map(brl).join(" / ")}</span>
				</div>
			)}
			{!d.preConta && (
			<div style={{ ...entre, marginTop: "1mm" }}>
				<span>FORMA DE PAGAMENTO</span>
				<span>VALOR PAGO R$</span>
			</div>
			)}
			{d.pagamentos.map((p, n) => (
				<div key={n} style={entre}>
					<span>{FORMA[p.forma] ?? p.forma}</span>
					<span>{brl(p.valorCent)}</span>
				</div>
			))}
			{troco > 0 && (
				<div style={entre}>
					<span>Troco R$</span>
					<span>{brl(troco)}</span>
				</div>
			)}
			{linha}

			{f ? (
				<>
					{/* V · Consulta pela chave de acesso */}
					<div style={{ ...centro, fontWeight: "bold" }}>Consulte pela Chave de Acesso em</div>
					<div style={{ ...centro, wordBreak: "break-all" }}>{f.url_consulta || `portal da NFC-e da SEFAZ${f.uf ? `-${f.uf}` : ""}`}</div>
					<div style={{ ...centro, wordBreak: "break-all" }}>{f.chave.replace(/(\d{4})(?=\d)/g, "$1 ")}</div>
					{linha}

					{/* VI · Consumidor */}
					<div style={centro}>{d.cpf ? `CONSUMIDOR - ${d.cpf.length === 11 ? "CPF" : "CNPJ"} ${docFmt(d.cpf)}` : "CONSUMIDOR NÃO IDENTIFICADO"}</div>
					{linha}

					{/* VII · Identificação e autorização */}
					<div style={{ ...centro, fontWeight: "bold" }}>
						NFC-e nº {String(f.numero).padStart(9, "0")} Série {String(f.serie).padStart(3, "0")} {dataHora(d.data)}
					</div>
					{f.protocolo && <div style={centro}>Protocolo de autorização: {f.protocolo}</div>}
					{f.autorizado_em && <div style={centro}>Data de autorização: {dataHora(f.autorizado_em)}</div>}

					{/* VIII · QR Code */}
					{f.qrcode_url && (
						<div style={{ margin: "2mm 0" }}>
							<QrCode texto={f.qrcode_url} />
						</div>
					)}
				</>
			) : (
				<>
					{d.cpf && <div>CONSUMIDOR: {docFmt(d.cpf)}</div>}
					<div>{dataHora(d.data)}</div>
				</>
			)}

			{d.fiado && (
				<>
					{linha}
					<div style={{ fontWeight: "bold" }}>FIADO · CLIENTE: {d.fiado.cliente}</div>
					<div style={entre}>
						<span>Saldo devedor R$</span>
						<span>{brl(d.fiado.saldoCent)}</span>
					</div>
					<div style={{ marginTop: "8mm", borderTop: "1px solid #000", ...centro }}>Assinatura do cliente</div>
				</>
			)}

			{(d.economiaCent ?? 0) > 0 && (
				<>
					{linha}
					<div style={{ ...centro, fontWeight: "bold" }}>Você economizou {brl(d.economiaCent!)}</div>
				</>
			)}

			{/* IX · Mensagem da loja */}
			{d.mensagem && (
				<>
					{linha}
					<div style={{ ...centro, whiteSpace: "pre-line", fontWeight: "bold" }}>{d.mensagem}</div>
				</>
			)}
		</div>
	);
}
