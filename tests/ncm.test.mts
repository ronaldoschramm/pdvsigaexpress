// Tabela NCM: leitura do JSON do Siscomex e termos de busca. Rodar: node tests/ncm.test.mts [caminho do ncm.json]
import { readFileSync } from "node:fs";
import { montarTabela, normalizar, termosBusca } from "../src/worker/lib/ncm.ts";

let falhas = 0;
const ok = (c: boolean, m: string) => (c ? console.log("ok  ", m) : (falhas++, console.error("FALHA", m)));

ok(normalizar("Cerveja SEM Álcool!") === "cerveja sem alcool", "normalizar tira acento e pontuação");
ok(termosBusca("2202.91").codigo === "220291", "código com pontos vira prefixo");
ok(termosBusca("Cervejas sem álcool").palavras.flat().join(",") === "cerveja,alcool", "palavras, plural simples");

const mini = {
	Data_Ultima_Atualizacao_NCM: "Vigente em 01/01/2026",
	Ato: "Teste",
	Nomenclaturas: [
		{ Codigo: "22.02", Descricao: "Águas, incluindo as águas minerais...", Data_Inicio: "01/04/2022", Data_Fim: "31/12/9999" },
		{ Codigo: "2202.9", Descricao: "- Outras:", Data_Inicio: "01/04/2022", Data_Fim: "31/12/9999" },
		{ Codigo: "2202.91.00", Descricao: "-- Cerveja sem álcool", Data_Inicio: "01/04/2022", Data_Fim: "31/12/9999" },
		{ Codigo: "2202.99.00", Descricao: "-- Outras", Data_Inicio: "01/04/2022", Data_Fim: "31/12/9999" },
		{ Codigo: "2202.99.10", Descricao: "-- Vencida", Data_Inicio: "01/04/2020", Data_Fim: "31/12/2021" },
	],
};
let erro = "";
try {
	montarTabela(mini, "2026-12-11");
} catch (e) {
	erro = (e as Error).message;
}
ok(/só 2 códigos/.test(erro), `tabela pequena demais é recusada (${erro})`);
let erro2 = "";
try {
	montarTabela({ foo: 1 }, "2026-12-11");
} catch (e) {
	erro2 = (e as Error).message;
}
ok(/Nomenclaturas/.test(erro2), "arquivo errado é recusado");

const arq = process.argv[2];
if (arq) {
	const t = montarTabela(JSON.parse(readFileSync(arq, "utf8")), "2026-12-11");
	ok(t.itens.length > 10000, `tabela real: ${t.itens.length} códigos · ${t.vigencia} · ${t.ato}`);
	const cerveja = t.itens.find((i) => i.codigo === "22029100");
	ok(!!cerveja && cerveja.descricao === "Cerveja sem álcool", `22029100 = ${cerveja?.descricao} | ${cerveja?.caminho}`);
	const outras = t.itens.find((i) => i.codigo === "22029900");
	ok(!!outras?.caminho && /Águas/.test(outras.caminho), `"Outras" ganha caminho: ${outras?.caminho}`);
	const busca = (q: string) => {
		const { palavras } = termosBusca(q);
		return t.itens.filter((i) => palavras.every((alts) => alts.some((a) => i.busca.includes(a))));
	};
	for (const q of ["refrigerante", "parafuso", "camiseta algodão", "cervejas", "água mineral", "celular", "sabonete", "chinelo", "xampu"]) {
		const r = busca(q);
		ok(r.length > 0, `busca "${q}": ${r.length} resultado(s), ex.: ${r.slice(0, 2).map((x) => `${x.codigo} ${x.descricao}`).join(" / ")}`);
	}
	const maior = Math.max(...t.itens.map((i) => i.busca.length + i.caminho.length + i.descricao.length));
	ok(maior < 4000, `maior linha ${maior} caracteres`);
}

if (falhas) process.exit(1);
console.log("\nTudo certo.");
