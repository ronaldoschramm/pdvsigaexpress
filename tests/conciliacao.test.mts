// Regras da conciliação bancária. Rodar: node tests/conciliacao.test.mts
import { combina, paresAutomaticos, sugestoes } from "../src/worker/lib/conciliacao.ts";

let falhas = 0;
const ok = (c: boolean, m: string) => { console.log(c ? "ok -" : "FALHOU:", m); if (!c) falhas++; };

const l = (id: string, data: string, valorCent: number) => ({ id, data, valorCent });
const m = (id: string, data: string, tipo: string, valorCent: number) => ({ id, data, tipo, valorCent });

ok(combina(l("a", "2026-12-05", -8990), m("x", "2026-12-03", "SAIDA", 8990)), "saída do banco combina com saída do sistema 2 dias antes");
ok(!combina(l("a", "2026-12-05", -8990), m("x", "2026-12-05", "ENTRADA", 8990)), "sentido diferente não combina");
ok(!combina(l("a", "2026-12-05", -8990), m("x", "2026-12-01", "SAIDA", 8990)), "mais de 3 dias não combina sozinho");
ok(!combina(l("a", "2026-12-05", -8990), m("x", "2026-12-05", "SAIDA", 8991)), "1 centavo de diferença não combina");

const pares = paresAutomaticos(
	[l("energia", "2026-12-05", -8990), l("pix1", "2026-12-05", 5000), l("pix2", "2026-12-05", 5000), l("tarifa", "2026-12-05", -250)],
	[m("e", "2026-12-04", "SAIDA", 8990), m("p1", "2026-12-05", "ENTRADA", 5000), m("p2", "2026-12-06", "ENTRADA", 5000)],
);
ok(pares.length === 1 && pares[0].linhaId === "energia" && pares[0].lancamentoId === "e", `só o par sem dúvida é automático (${JSON.stringify(pares)})`);
ok(paresAutomaticos([l("a", "2026-12-05", 100)], [m("x", "2026-12-05", "ENTRADA", 100), m("y", "2026-12-05", "ENTRADA", 100)]).length === 0, "dois lançamentos iguais: o lojista escolhe");

const s = sugestoes(
	l("a", "2026-12-10", 15000),
	[m("longe", "2026-12-16", "ENTRADA", 15000), m("perto", "2026-12-11", "ENTRADA", 15000), m("saida", "2026-12-10", "SAIDA", 15000)],
	[
		{ id: "t1", tipo: "RECEBER", valorCent: 15000, vencimento: "2026-12-08" },
		{ id: "t2", tipo: "PAGAR", valorCent: 15000, vencimento: "2026-12-10" },
		{ id: "t3", tipo: "RECEBER", valorCent: 15000, vencimento: "2027-03-01" },
		{ id: "t4", tipo: "RECEBER", valorCent: 14999, vencimento: "2026-12-10" },
	],
);
ok(s.lancamentos.map((x) => x.id).join() === "perto,longe", "sugestões de lançamento: mesmo sentido, mais perto primeiro (até 7 dias)");
ok(s.titulos.map((x) => x.id).join() === "t1", "sugestões de conta: a receber, mesmo valor, vencimento até 45 dias");

process.exitCode = falhas ? 1 : 0;
