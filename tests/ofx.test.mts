// Leitura de extrato OFX. Rodar: node tests/ofx.test.mts
import { dataOfx, lerOfx, valorOfx } from "../src/worker/lib/ofx.ts";

let falhas = 0;
const ok = (c: boolean, m: string) => { console.log(c ? "ok -" : "FALHOU:", m); if (!c) falhas++; };

// OFX 1.x (SGML, sem fechar as tags), como o de Itaú/Bradesco/Sicoob
const sgml = `OFXHEADER:100
DATA:OFXSGML
VERSION:102
ENCODING:USASCII
CHARSET:1252

<OFX>
<SIGNONMSGSRSV1><SONRS><STATUS><CODE>0<SEVERITY>INFO</STATUS><DTSERVER>20261208</SONRS></SIGNONMSGSRSV1>
<BANKMSGSRSV1><STMTTRNRS><STMTRS><CURDEF>BRL
<BANKACCTFROM><BANKID>0756<ACCTID>12345-6<ACCTTYPE>CHECKING</BANKACCTFROM>
<BANKTRANLIST><DTSTART>20261201<DTEND>20261207
<STMTTRN><TRNTYPE>CREDIT<DTPOSTED>20261202100000[-3:BRT]<TRNAMT>150.00<FITID>A1<MEMO>PIX RECEBIDO MARIA</STMTTRN>
<STMTTRN><TRNTYPE>DEBIT<DTPOSTED>20261203<TRNAMT>-89,90<FITID>A2<NAME>ENERGIA ELETRICA<MEMO>DEB AUTOMATICO</STMTTRN>
<STMTTRN><TRNTYPE>DEBIT<DTPOSTED>20261203<TRNAMT>-2.50<FITID>T<MEMO>TARIFA PIX</STMTTRN>
<STMTTRN><TRNTYPE>DEBIT<DTPOSTED>20261203<TRNAMT>-2.50<FITID>T<MEMO>TARIFA PIX</STMTTRN>
<STMTTRN><TRNTYPE>OTHER<DTPOSTED>20261204<TRNAMT>0.00<FITID>Z<MEMO>SALDO</STMTTRN>
</BANKTRANLIST>
<LEDGERBAL><BALAMT>1057.60<DTASOF>20261207</LEDGERBAL>
</STMTRS></STMTTRNRS></BANKMSGSRSV1></OFX>`;

const e = lerOfx(sgml);
ok(e.banco === "0756" && e.conta === "12345-6" && e.inicio === "2026-12-01" && e.fim === "2026-12-07", "cabeçalho: banco, conta e período");
ok(e.linhas.length === 4, `4 lançamentos (o de valor zero fica fora): ${e.linhas.length}`);
ok(e.linhas[0].data === "2026-12-02" && e.linhas[0].valorCent === 15000 && e.linhas[0].descricao === "PIX RECEBIDO MARIA", "crédito: data com fuso, valor e histórico");
ok(e.linhas[1].valorCent === -8990 && e.linhas[1].descricao === "ENERGIA ELETRICA · DEB AUTOMATICO", "débito com vírgula decimal; nome + histórico");
ok(e.linhas[2].chave !== e.linhas[3].chave && e.linhas[2].chave.endsWith("#1") && e.linhas[3].chave.endsWith("#2"), "duas tarifas iguais com o mesmo FITID não se confundem");
ok(e.saldo?.valorCent === 105760 && e.saldo.data === "2026-12-07", "saldo final do banco");
ok(JSON.stringify(lerOfx(sgml).linhas.map((l) => l.chave)) === JSON.stringify(e.linhas.map((l) => l.chave)), "a mesma importação gera as mesmas chaves (não duplica)");

// OFX 2.x (XML)
const xml = `<?xml version="1.0" encoding="UTF-8"?><?OFX OFXHEADER="200" VERSION="220"?>
<OFX><BANKMSGSRSV1><STMTTRNRS><STMTRS><BANKACCTFROM><BANKID>341</BANKID><ACCTID>9988</ACCTID></BANKACCTFROM>
<BANKTRANLIST><DTSTART>20261101</DTSTART><DTEND>20261130</DTEND>
<STMTTRN><TRNTYPE>CREDIT</TRNTYPE><DTPOSTED>20261110</DTPOSTED><TRNAMT>1000.5</TRNAMT><FITID>X9</FITID><MEMO>TED Ana &amp; Cia</MEMO></STMTTRN>
</BANKTRANLIST><LEDGERBAL><BALAMT>-20.00</BALAMT><DTASOF>20261130</DTASOF></LEDGERBAL></STMTRS></STMTTRNRS></BANKMSGSRSV1></OFX>`;
const x = lerOfx(xml);
ok(x.linhas.length === 1 && x.linhas[0].valorCent === 100050 && x.linhas[0].descricao === "TED Ana & Cia" && x.banco === "341", "OFX em XML: valor e histórico com &amp;");
ok(x.saldo?.valorCent === -2000, "saldo negativo");

ok(valorOfx("-1.234,56") === -123456 && valorOfx("1234.5") === 123450 && valorOfx("abc") === null, "valores nos formatos dos bancos");
ok(dataOfx("20261301") === null && dataOfx("2026") === null, "data inválida recusada");
let erro = "";
try { lerOfx("Data;Valor\n01/12;10"); } catch (ex) { erro = (ex as Error).message; }
ok(/OFX/.test(erro), "CSV no lugar do OFX: mensagem clara");

process.exitCode = falhas ? 1 : 0;
