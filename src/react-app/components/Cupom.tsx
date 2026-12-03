import { brl } from "../lib/api";

export interface CupomDados {
	loja: string;
	cnpj: string;
	/** Razão social, IE, endereço e telefone da loja (lib/cupomLoja.ts: cabecalhoLoja). */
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
	fiscal: { chave: string; numero: number; serie: number; qrcode_url: string } | null;
	/** Mensagem da loja (ex.: "Boas Festas!"), já filtrada pelo período de validade. */
	mensagem?: string | null;
}

const cnpjFmt = (c: string) => c.replace(/^(\d{2})(\d{3})(\d{3})(\d{4})(\d{2})$/, "$1.$2.$3/$4-$5");

/**
 * Layout do cupom impresso. Papel (80 mm, 58 mm ou A4) e tamanho da página: lib/impressao.ts.
 * Versão MVP: o DANFE NFC-e oficial (com QR Code renderizado) entra na Sprint 4.
 */
export default function Cupom({ dados: d, logo, id = "cupom" }: { dados: CupomDados; logo?: string | null; id?: string }) {
	const linha = <div style={{ borderTop: "1px dashed #000", margin: "1.5mm 0" }} />;
	return (
		<div id={id}>
			{logo && <img src={logo} alt="" style={{ display: "block", margin: "0 auto 2mm", maxWidth: "48mm", maxHeight: "24mm" }} />}
			<div style={{ textAlign: "center", fontWeight: "bold" }}>{d.loja}</div>
			{d.razao && d.razao !== d.loja && <div style={{ textAlign: "center" }}>{d.razao}</div>}
			<div style={{ textAlign: "center" }}>
				CNPJ {cnpjFmt(d.cnpj)}
				{d.ie ? ` IE ${d.ie}` : ""}
			</div>
			{d.endereco?.map((l, n) => (
				<div key={n} style={{ textAlign: "center" }}>
					{l}
				</div>
			))}
			{d.telefone && <div style={{ textAlign: "center" }}>Tel/WhatsApp: {d.telefone}</div>}
			{linha}
			<div style={{ textAlign: "center", fontWeight: "bold" }}>
				{d.fiscal ? `NFC-e nº ${d.fiscal.numero} Série ${d.fiscal.serie}` : "COMPROVANTE GERENCIAL"}
			</div>
			{!d.fiscal && <div style={{ textAlign: "center" }}>*** SEM VALOR FISCAL ***</div>}
			{linha}
			{d.itens.map((i, n) => (
				<div key={n}>
					<div>
						{String(n + 1).padStart(3, "0")} {i.descricao}
					</div>
					<div style={{ display: "flex", justifyContent: "space-between" }}>
						<span>
							{i.qtd} {i.un} x {brl(i.unit)}
						</span>
						<span>{brl(i.total)}</span>
					</div>
				</div>
			))}
			{linha}
			{d.descontoCent > 0 && (
				<div style={{ display: "flex", justifyContent: "space-between" }}>
					<span>Desconto</span>
					<span>-{brl(d.descontoCent)}</span>
				</div>
			)}
			<div style={{ display: "flex", justifyContent: "space-between", fontWeight: "bold", fontSize: 14 }}>
				<span>TOTAL</span>
				<span>{brl(d.totalCent)}</span>
			</div>
			{d.pagamentos.map((p, n) => (
				<div key={n} style={{ display: "flex", justifyContent: "space-between" }}>
					<span>{p.forma}</span>
					<span>{brl(p.valorCent)}</span>
				</div>
			))}
			{d.pagamentos.some((p) => p.trocoCent > 0) && (
				<div style={{ display: "flex", justifyContent: "space-between" }}>
					<span>Troco</span>
					<span>{brl(d.pagamentos.reduce((a, p) => a + p.trocoCent, 0))}</span>
				</div>
			)}
			{linha}
			{d.cpf && <div>CONSUMIDOR: {d.cpf}</div>}
			{d.fiscal && (
				<>
					<div>Chave de acesso:</div>
					<div style={{ wordBreak: "break-all" }}>{d.fiscal.chave.replace(/(\d{4})/g, "$1 ")}</div>
					<div>Consulte pelo QR Code ou em:</div>
					<div style={{ wordBreak: "break-all" }}>{d.fiscal.qrcode_url}</div>
				</>
			)}
			<div>{new Date(d.data).toLocaleString("pt-BR")}</div>
			{d.mensagem && (
				<>
					{linha}
					<div style={{ textAlign: "center", whiteSpace: "pre-line", fontWeight: "bold" }}>{d.mensagem}</div>
				</>
			)}
		</div>
	);
}
