/**
 * Leitura do extrato bancário em OFX (o arquivo "Money/OFX" que todo banco exporta).
 * Aceita o OFX 1.x (SGML, tags sem fechamento) e o 2.x (XML). Funções puras, sem I/O.
 */

export interface LinhaOfx {
	/** Chave para não importar a mesma linha duas vezes (FITID + data + valor + histórico + ordem). */
	chave: string;
	data: string; // AAAA-MM-DD
	valorCent: number; // positivo = entrada, negativo = saída
	descricao: string;
	tipo: string; // TRNTYPE do banco (CREDIT, DEBIT, PAYMENT…)
}

export interface ExtratoOfx {
	banco: string | null;
	conta: string | null;
	inicio: string | null;
	fim: string | null;
	saldo: { valorCent: number; data: string } | null;
	linhas: LinhaOfx[];
}

/** Valor de uma tag (SGML: até o fim da linha ou a próxima tag; XML: até o fechamento). */
function tag(bloco: string, nome: string): string | null {
	const m = bloco.match(new RegExp(`<${nome}>([^<\\r\\n]*)`, "i"));
	const v = m?.[1]?.trim();
	return v ? decodificar(v) : null;
}

const decodificar = (s: string) =>
	s.replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/\s+/g, " ").trim();

/** 20261205120000[-3:BRT] → 2026-12-05. */
export function dataOfx(s: string | null): string | null {
	const m = s?.match(/^(\d{4})(\d{2})(\d{2})/);
	if (!m) return null;
	const [, a, mes, d] = m;
	if (+mes < 1 || +mes > 12 || +d < 1 || +d > 31) return null;
	return `${a}-${mes}-${d}`;
}

/** "-1234.56" | "1234,56" | "-1.234,56" → centavos. */
export function valorOfx(s: string | null): number | null {
	if (!s) return null;
	let t = s.replace(/\s/g, "");
	if (t.includes(",")) t = t.replace(/\./g, "").replace(",", ".");
	const n = Number(t);
	return Number.isFinite(n) ? Math.round(n * 100) : null;
}

export function lerOfx(texto: string): ExtratoOfx {
	if (!/<OFX>/i.test(texto)) throw new Error("O arquivo não parece um extrato OFX. No banco, exporte o extrato no formato OFX (Money).");
	const blocos = texto.split(/<STMTTRN>/i).slice(1).map((b) => b.split(/<\/STMTTRN>|<\/BANKTRANLIST>/i)[0]);
	const vistos = new Map<string, number>();
	const linhas: LinhaOfx[] = [];
	for (const b of blocos) {
		const data = dataOfx(tag(b, "DTPOSTED"));
		const valorCent = valorOfx(tag(b, "TRNAMT"));
		if (!data || valorCent == null || valorCent === 0) continue;
		const memo = tag(b, "MEMO");
		const nome = tag(b, "NAME");
		const descricao = ([nome, memo].filter((x, i, a) => x && a.indexOf(x) === i).join(" · ") || tag(b, "TRNTYPE") || "Lançamento do banco").slice(0, 200);
		// alguns bancos repetem o FITID em lançamentos diferentes: a chave junta tudo e numera os iguais
		const base = `${tag(b, "FITID") ?? ""}|${data}|${valorCent}|${descricao}`;
		const n = (vistos.get(base) ?? 0) + 1;
		vistos.set(base, n);
		linhas.push({ chave: `${base}#${n}`.slice(0, 400), data, valorCent, descricao, tipo: (tag(b, "TRNTYPE") ?? "").toUpperCase() });
	}
	const saldoBloco = texto.match(/<LEDGERBAL>([\s\S]*?)(<\/LEDGERBAL>|<AVAILBAL>|<\/STMTRS>)/i)?.[1] ?? "";
	const saldoValor = valorOfx(tag(saldoBloco, "BALAMT"));
	const saldoData = dataOfx(tag(saldoBloco, "DTASOF"));
	return {
		banco: tag(texto, "BANKID") ?? tag(texto, "ORG"),
		conta: tag(texto, "ACCTID"),
		inicio: dataOfx(tag(texto, "DTSTART")),
		fim: dataOfx(tag(texto, "DTEND")),
		saldo: saldoValor != null && saldoData ? { valorCent: saldoValor, data: saldoData } : null,
		linhas,
	};
}
