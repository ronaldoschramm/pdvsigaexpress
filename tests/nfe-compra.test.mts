import { lerNfeCompra, NfeInvalida, unidadePdv } from "../src/worker/lib/nfe-compra.ts";
let falhas = 0;
const ok = (c: boolean, m: string) => { console.log(c ? "ok -" : "FALHOU:", m); if (!c) falhas++; };

const xml = `<?xml version="1.0" encoding="UTF-8"?>
<nfeProc xmlns="http://www.portalfiscal.inf.br/nfe" versao="4.00"><NFe><infNFe Id="NFe35261299888777000166550010000045671000045678" versao="4.00">
<ide><cUF>35</cUF><mod>55</mod><serie>1</serie><nNF>4567</nNF><dhEmi>2026-12-02T10:15:00-03:00</dhEmi></ide>
<emit><CNPJ>99888777000166</CNPJ><xNome>Distribuidora Bom Gosto Ltda</xNome><xFant>Bom Gosto</xFant></emit>
<dest><CNPJ>12345678000190</CNPJ><xNome>Padaria</xNome></dest>
<det nItem="1"><prod><cProd>A-10</cProd><cEAN>7894900011517</cEAN><xProd>REFRIG COLA 2L</xProd><NCM>22021000</NCM><CEST>0300700</CEST><CFOP>5405</CFOP><uCom>CX</uCom><qCom>3.0000</qCom><vUnCom>59.8800000000</vUnCom><vProd>179.64</vProd><cEANTrib>7894900011517</cEANTrib></prod><imposto/></det>
<det nItem="2"><prod><cProd>B-7</cProd><cEAN>SEM GTIN</cEAN><xProd>QUEIJO MUSSARELA &amp; PRATO</xProd><NCM>04061010</NCM><uCom>kg</uCom><qCom>2.3500</qCom><vUnCom>38.9000</vUnCom><vProd>91.42</vProd><cEANTrib>SEM GTIN</cEANTrib></prod><imposto/></det>
<total><ICMSTot><vProd>271.06</vProd><vNF>271.06</vNF></ICMSTot></total>
</infNFe></NFe><protNFe/></nfeProc>`;

const n = lerNfeCompra(xml);
ok(n.chave === "35261299888777000166550010000045671000045678" && n.modelo === "55" && n.numero === "4567" && n.serie === "1", "chave, modelo, número e série");
ok(n.fornecedor.cnpj === "99888777000166" && n.fornecedor.nome === "Bom Gosto" && n.destinatarioDoc === "12345678000190", "fornecedor e destinatário");
ok(n.totalCent === 27106 && n.itens.length === 2, "total e 2 itens");
const [a, b] = n.itens;
ok(a.ean === "7894900011517" && a.codigo === "A-10" && a.unidade === "CX" && a.qtdMilesimos === 3000 && a.custoUnitCent === 5988 && a.cest === "0300700", "item 1: EAN, caixa, quantidade e custo");
ok(b.ean === null && b.descricao === "QUEIJO MUSSARELA & PRATO" && b.unidade === "KG" && b.qtdMilesimos === 2350 && b.custoUnitCent === 3890, "item 2: SEM GTIN, &amp; decodificado, KG fracionado");
let erro = "";
try { lerNfeCompra("<html>nada</html>"); } catch (e) { erro = e instanceof NfeInvalida ? e.message : "outro"; }
ok(/não é o XML de uma NF-e/.test(erro), "arquivo que não é NF-e recusado com mensagem clara");
ok(unidadePdv("UND") === "UN" && unidadePdv("Kg") === "KG" && unidadePdv("PCT") === "PC" && unidadePdv("L") === "LT" && unidadePdv("FD") === "UN", "unidades do fornecedor convertidas");
process.exitCode = falhas ? 1 : 0;
