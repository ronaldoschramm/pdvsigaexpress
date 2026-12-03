/**
 * Pix "copia e cola" estático com valor (BR Code, padrão EMV do Banco Central).
 * O cliente paga lendo o QR no app do banco; o dinheiro cai direto na conta da loja
 * (sem intermediário). A confirmação é feita pelo operador olhando o app/extrato.
 */

/** Remove acentos e caracteres fora do conjunto aceito pelos bancos. */
function limpar(s: string, max: number) {
	return s
		.normalize("NFD")
		.replace(/[̀-ͯ]/g, "")
		.replace(/[^A-Za-z0-9 .\-]/g, "")
		.replace(/\s+/g, " ")
		.trim()
		.slice(0, max);
}

const campo = (id: string, valor: string) => `${id}${String(valor.length).padStart(2, "0")}${valor}`;

/** CRC16-CCITT-FALSE (poly 0x1021, início 0xFFFF), exigido no campo 63. */
export function crc16(s: string) {
	let crc = 0xffff;
	for (const b of new TextEncoder().encode(s)) {
		crc ^= b << 8;
		for (let i = 0; i < 8; i++) crc = crc & 0x8000 ? ((crc << 1) ^ 0x1021) & 0xffff : (crc << 1) & 0xffff;
	}
	return crc.toString(16).toUpperCase().padStart(4, "0");
}

function cpfValido(d: string) {
	if (!/^\d{11}$/.test(d) || /^(\d)\1{10}$/.test(d)) return false;
	const dv = (n: number) => {
		let s = 0;
		for (let i = 0; i < n; i++) s += Number(d[i]) * (n + 1 - i);
		const r = (s * 10) % 11;
		return r === 10 ? 0 : r;
	};
	return dv(9) === Number(d[9]) && dv(10) === Number(d[10]);
}

export type TipoChave = "CPF" | "CNPJ" | "EMAIL" | "TELEFONE" | "ALEATORIA";

/** Normaliza a chave como o DICT espera. Retorna null se não parece uma chave válida. */
export function normalizarChavePix(bruta: string): { chave: string; tipo: TipoChave } | null {
	const s = bruta.trim();
	if (!s) return null;
	if (/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(s)) return { chave: s.toLowerCase(), tipo: "ALEATORIA" };
	if (s.includes("@")) return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(s) && s.length <= 77 ? { chave: s.toLowerCase(), tipo: "EMAIL" } : null;
	const d = s.replace(/\D/g, "");
	if (s.startsWith("+")) return /^\+55\d{10,11}$/.test(`+${d}`) ? { chave: `+${d}`, tipo: "TELEFONE" } : null;
	if (d.length === 14 && !/[a-z]/i.test(s)) return { chave: d, tipo: "CNPJ" };
	if (d.length === 11 && cpfValido(d)) return { chave: d, tipo: "CPF" };
	// Celular com DDD (10 ou 11 dígitos) ou já com 55 na frente
	if (/^\d{10,11}$/.test(d)) return { chave: `+55${d}`, tipo: "TELEFONE" };
	if (/^55\d{10,11}$/.test(d)) return { chave: `+${d}`, tipo: "TELEFONE" };
	return null;
}

export interface PixParams {
	chave: string;
	nome: string;
	cidade: string;
	valorCent?: number;
	/** Identificador da cobrança (até 25 letras/números). "***" = sem identificador. */
	txid?: string;
}

export function brCodePix({ chave, nome, cidade, valorCent, txid = "***" }: PixParams) {
	const conta = campo("00", "br.gov.bcb.pix") + campo("01", chave);
	const id = txid === "***" ? txid : txid.replace(/[^A-Za-z0-9]/g, "").slice(0, 25) || "***";
	const corpo =
		campo("00", "01") +
		campo("26", conta) +
		campo("52", "0000") +
		campo("53", "986") +
		(valorCent && valorCent > 0 ? campo("54", (valorCent / 100).toFixed(2)) : "") +
		campo("58", "BR") +
		campo("59", limpar(nome, 25) || "LOJA") +
		campo("60", limpar(cidade, 15) || "BRASIL") +
		campo("62", campo("05", id)) +
		"6304";
	return corpo + crc16(corpo);
}

/** Identificador curto para a cobrança aparecer no extrato da loja. */
export const novoTxid = () => "PDV" + crypto.randomUUID().replace(/-/g, "").slice(0, 16).toUpperCase();
