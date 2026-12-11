// Tabela CEST: leitura da página do CONFAZ e da planilha. Rodar: node tests/cest.test.mts [cv142.html]
import { readFileSync } from "node:fs";
import { lerCsvCest, lerPaginaConfaz, prefixosNcm } from "../src/worker/lib/cest.ts";

let falhas = 0;
const ok = (c: boolean, m: string) => (c ? console.log("ok  ", m) : (falhas++, console.error("FALHA", m)));

ok(prefixosNcm("3815.12.10 3815.12.90").join() === "38151210,38151290", "vários NCM");
ok(prefixosNcm("4010.3 5910.00.00").join() === "40103,59100000", "prefixo curto");
ok(prefixosNcm("Capítulos 13 e 15 a 17").join() === "13,15,16,17", "capítulos com faixa");
ok(prefixosNcm("8704.31.30,").join() === "87043130", "vírgula sobrando");

let e = "";
try { lerCsvCest("CEST;NCM;DESC\n0300101;2202.10.00;Refri"); } catch (x) { e = (x as Error).message; }
ok(/só 1 CEST/.test(e), "planilha pequena demais recusada");

const arq = process.argv[2];
if (arq) {
	const t = lerPaginaConfaz(readFileSync(arq, "utf8"), "2026-12-11");
	ok(t.itens.length > 1000, `página real: ${t.itens.length} CEST`);
	const por = new Map(t.itens.map((i) => [i.cest, i]));
	ok(por.get("0301001")?.descricao === "Refrigerante em embalagem pet", `03.010.01 = ${por.get("0301001")?.descricao} (${por.get("0301001")?.segmento})`);
	ok(!por.has("0300100"), "03.001.00 revogado fica de fora");
	ok(!por.has("0101100") || por.get("0101100")!.descricao !== "REVOGADO", "01.110.00 revogado fica de fora");
	ok(por.get("0110600")?.ncms.join() === "57033900", `nova redação vale (01.106.00 → ${por.get("0110600")?.ncms})`);
	ok(!!por.get("2104601"), `item acrescido em 01.11.26 já vale: ${por.get("2104601")?.descricao}`);
	const fut = lerPaginaConfaz(readFileSync(arq, "utf8"), "2026-10-01");
	ok(!fut.itens.some((i) => i.cest === "2104601"), "antes de 01.11.26 o item acrescido ainda não vale");
	ok(t.itens.every((i) => /^\d{7}$/.test(i.cest) && i.ncms.length > 0), "todos com 7 dígitos e NCM");
	const cerveja = t.itens.filter((i) => i.ncms.some((n) => "22030000".startsWith(n)));
	ok(cerveja.length >= 5, `NCM 22030000 tem ${cerveja.length} CEST: ${cerveja.slice(0, 4).map((x) => `${x.cest} ${x.descricao}`).join(" | ")}`);
	const segs = new Set(t.itens.map((i) => i.segmento));
	ok(segs.size >= 20, `${segs.size} segmentos, ex.: ${[...segs].slice(0, 3).join(" · ")}`);
}
if (falhas) process.exit(1);
console.log("\nTudo certo.");
