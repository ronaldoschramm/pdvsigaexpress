// Controle de validade: quanto resta de cada remessa (vende primeiro o que vence antes) e a leitura da validade no XML.
import { comRestante, dataValida, diasPara, hojeBrasilia, restantes } from "../src/worker/lib/validade.ts";
import { lerNfeCompra } from "../src/worker/lib/nfe-compra.ts";
let falhas = 0;
const ok = (c: boolean, m: string) => { console.log(c ? "ok -" : "FALHOU:", m); if (!c) falhas++; };
const R = (id: string, validade: string, qtd: number, criado = "2026-12-01T10:00:00Z", product_id = "p") => ({ id, product_id, validade, qtd_milesimos: qtd * 1000, criado_em: criado });
const resto = (est: number | null, rs: ReturnType<typeof R>[]) => Object.fromEntries(restantes(est === null ? null : est * 1000, rs).map((r) => [r.id, r.restante / 1000]));

const jan = R("jan", "2027-01-10", 6), fev = R("fev", "2027-02-10", 6);
ok(JSON.stringify(resto(12, [jan, fev])) === JSON.stringify({ jan: 6, fev: 6 }), "nada vendido: as duas remessas inteiras");
ok(JSON.stringify(resto(8, [jan, fev])) === JSON.stringify({ jan: 2, fev: 6 }), "vendeu 4: saíram da que vence primeiro");
ok(JSON.stringify(resto(5, [jan, fev])) === JSON.stringify({ jan: 0, fev: 5 }), "vendeu 7: a de janeiro acabou, a de fevereiro tem 5");
ok(JSON.stringify(resto(0, [jan, fev])) === JSON.stringify({ jan: 0, fev: 0 }) && JSON.stringify(resto(-3, [jan, fev])) === JSON.stringify({ jan: 0, fev: 0 }), "estoque zerado ou negativo: nada resta");
ok(JSON.stringify(resto(20, [jan, fev])) === JSON.stringify({ jan: 6, fev: 6 }), "estoque maior que as remessas: o resto é mercadoria sem validade informada");
ok(JSON.stringify(resto(null, [jan, fev])) === JSON.stringify({ jan: 6, fev: 6 }), "produto sem controle de estoque: vale o que entrou");
const a = R("a", "2027-01-10", 5, "2026-12-01T10:00:00Z"), b = R("b", "2027-01-10", 5, "2026-12-05T10:00:00Z");
ok(JSON.stringify(resto(7, [a, b])) === JSON.stringify({ a: 2, b: 5 }), "mesma validade: a remessa mais antiga sai primeiro");
const misto = comRestante([R("x1", "2027-01-01", 3, undefined, "x"), R("y1", "2027-01-01", 3, undefined, "y")], new Map([["x", 1000], ["y", null]]));
ok(misto.find((r) => r.id === "x1")!.restante === 1000 && misto.find((r) => r.id === "y1")!.restante === 3000, "vários produtos: cada um com o seu estoque");
ok(diasPara("2026-12-10", "2026-12-10") === 0 && diasPara("2026-12-17", "2026-12-10") === 7 && diasPara("2026-12-08", "2026-12-10") === -2 && diasPara("2027-03-01", "2027-02-28") === 1, "dias para vencer");
ok(hojeBrasilia(new Date("2026-12-11T02:30:00Z")) === "2026-12-10", "hoje em Brasília (23h30 ainda é o dia anterior)");
ok(dataValida("2027-02-28") && !dataValida("2027-02-30") && !dataValida("28/02/2027") && !dataValida(null), "data de validade válida");

const xml = `<nfeProc><NFe><infNFe Id="NFe35261299888777000166550010000045671000045678" versao="4.00"><ide><mod>55</mod><nNF>1</nNF><serie>1</serie></ide><emit><CNPJ>99888777000166</CNPJ><xNome>X</xNome></emit>
<det nItem="1"><prod><cProd>1</cProd><cEAN>SEM GTIN</cEAN><xProd>IOGURTE</xProd><NCM>04031000</NCM><uCom>UN</uCom><qCom>12</qCom><vUnCom>2</vUnCom><vProd>24</vProd>
<rastro><nLote>L77</nLote><qLote>6</qLote><dFab>2026-11-20</dFab><dVal>2027-01-15</dVal></rastro><rastro><nLote>L76</nLote><qLote>6</qLote><dFab>2026-11-10</dFab><dVal>2027-01-05</dVal></rastro></prod><imposto/></det>
<det nItem="2"><prod><cProd>2</cProd><cEAN>SEM GTIN</cEAN><xProd>SABAO</xProd><NCM>34011190</NCM><uCom>UN</uCom><qCom>1</qCom><vUnCom>3</vUnCom><vProd>3</vProd></prod><imposto/></det>
<total><ICMSTot><vNF>27</vNF></ICMSTot></total></infNFe></NFe></nfeProc>`;
const [i1, i2] = lerNfeCompra(xml).itens;
ok(i1.validade === "2027-01-05" && i1.lote === "L77, L76", "XML com rastro: a validade mais próxima e os lotes");
ok(i2.validade === null && i2.lote === null, "XML sem rastro: sem validade");

if (falhas) { console.log(`${falhas} falha(s)`); process.exit(1); }
console.log("todos os testes passaram");
