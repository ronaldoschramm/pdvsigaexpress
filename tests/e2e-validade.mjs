// Controle de validade por remessa (todos os planos). Rodar com o dev server: node tests/e2e-validade.mjs
const BASE = process.env.BASE ?? "http://localhost:5173/api";
const ok = (c, m) => { if (!c) { console.error("FALHOU:", m); process.exitCode = 1; } else console.log("ok -", m); };
function client() {
	let cookie = "";
	return async (path, { method, body } = {}) => {
		if (path === "/auth/signup" && body) body = { aceiteTermos: true, ...body };
		const r = await fetch(BASE + path, { method: method ?? (body ? "POST" : "GET"), headers: { ...(body ? { "content-type": "application/json" } : {}), ...(cookie ? { cookie } : {}) }, body: body ? JSON.stringify(body) : undefined });
		const sc = r.headers.get("set-cookie");
		if (sc) cookie = sc.split(";")[0];
		return { status: r.status, json: await r.json().catch(() => null), text: "" };
	};
}
const sfx = Date.now().toString().slice(-6);
const dia = (n) => new Date(Date.now() - 3 * 3600e3 + n * 864e5).toISOString().slice(0, 10);
const G = client();
await G("/auth/signup", { body: { cnpj: `76234567${sfx}`, razaoSocial: "Padaria Validade Ltda", uf: "SP", nome: "Val", email: `val${sfx}@val.test`, senha: "senha1234", pin: "1234" } });
const iog = (await G("/products", { body: { descricao: "Iogurte morango", codigo: "1", precoCent: 350, ncm: "04031000" } })).json.id;
const leite = (await G("/products", { body: { descricao: "Leite 1 L", codigo: "2", precoCent: 500, ncm: "04012010" } })).json.id;
const opId = (await G("/users", { body: { nome: "Caixa", pin: "4321" } })).json.id;
const remessas = async () => (await G("/validade")).json.remessas;

let r = await G(`/estoque/${iog}/entrada`, { body: { qtdMilesimos: 6000, validade: dia(3) } });
ok(r.status === 200, "entrada manual com validade");
await G(`/estoque/${iog}/entrada`, { body: { qtdMilesimos: 6000, validade: dia(20), lote: "L2" } });
ok((await G(`/estoque/${iog}/entrada`, { body: { qtdMilesimos: 1000, validade: "2027-02-30" } })).status === 400, "data de validade inválida é recusada");
let rs = await remessas();
ok(rs.length === 2 && rs[0].validade === dia(3) && rs[0].restante === 6000 && rs[0].dias === 3 && rs[1].lote === "L2", "duas remessas, a que vence primeiro no topo");
ok((await G("/validade/resumo")).json.vencendo === 1, "resumo: 1 produto vencendo em 7 dias");

const O = client();
await O("/auth/login", { body: { email: `val${sfx}@val.test`, senha: "senha1234" } });
await O("/auth/pin", { body: { userId: opId, pin: "4321" } });
ok((await O("/validade")).status === 403, "operador não vê a gestão de validade");
const venda = (q) => ({ id: crypto.randomUUID(), tipo: "GERENCIAL", criadoEm: new Date().toISOString(), customerDoc: null, descontoCent: 0, pediuNota: false, itens: [{ productId: iog, qtdMilesimos: q * 1000, precoCent: 350, descontoCent: 0 }], pagamentos: [{ forma: "DINHEIRO", valorCent: q * 350, trocoCent: 0 }] });
const v1 = venda(4);
r = await O("/sales/sync", { body: { sales: [v1] } });
ok(r.json?.result?.[0]?.ok, "venda de 4 iogurtes (o caixa não faz nada a mais)");
rs = await remessas();
ok(rs[0].validade === dia(3) && rs[0].restante === 2000 && rs[1].restante === 6000, "as 4 saíram da remessa que vence primeiro");
await O("/sales/sync", { body: { sales: [venda(3)] } });
rs = await remessas();
ok(rs.length === 1 && rs[0].validade === dia(20) && rs[0].restante === 5000, "vendeu mais 3: a primeira remessa acabou e sumiu da lista");

// validade informada para o que já está na prateleira (não mexe no estoque)
await G(`/estoque/${leite}`, { method: "PUT", body: { controlar: true, quantidade: 10000 } });
r = await G("/validade", { body: { productId: leite, validade: dia(-2) } });
ok(r.status === 200, "validade informada para o estoque atual (sem quantidade = tudo)");
const estoqueDe = async (id) => (await G("/estoque")).json.produtos.find((p) => p.id === id).estoque_milesimos;
ok((await estoqueDe(leite)) === 10000, "informar validade não muda o estoque");
ok((await G("/validade/resumo")).json.vencidos === 1, "resumo: 1 produto vencido em estoque");
const painel = (await G("/relatorios/painel")).json;
ok(painel?.alertas?.validade?.vencidos === 1, "Painel avisa do vencido");
const vLeite = (await remessas()).find((x) => x.product_id === leite);
r = await G(`/validade/${vLeite.id}/baixar`, { body: { perda: true } });
ok(r.status === 200 && r.json.perdaMilesimos === 10000 && (await estoqueDe(leite)) === 0, "baixar perda: os 10 saem do estoque");
const movs = (await G(`/estoque/${leite}/movimentos`)).json.movimentos;
ok(movs[0].tipo === "PERDA" && movs[0].qtd_milesimos === -10000 && /Perda por vencimento/.test(movs[0].motivo), "a perda fica no histórico do produto");
ok((await G(`/validade/${vLeite.id}/baixar`, { body: { perda: true } })).status === 404 && (await estoqueDe(leite)) === 0, "baixar de novo não tira duas vezes");
const g = (await G("/validade")).json;
ok(g.perdas30.remessas === 1 && !g.remessas.some((x) => x.product_id === leite), "perda contada nos 30 dias e fora da lista");

// corrigir data e tirar da lista sem mexer no estoque
const vIog = (await remessas())[0];
ok((await G(`/validade/${vIog.id}`, { method: "PUT", body: { validade: dia(25) } })).status === 200 && (await remessas())[0].validade === dia(25), "data corrigida");
r = await G(`/validade/${vIog.id}/baixar`, { body: { perda: false } });
ok(r.json.perdaMilesimos === 0 && (await estoqueDe(iog)) === 5000 && (await remessas()).length === 0, "tirar da lista não mexe no estoque");

// a remessa tirada da lista continua com a mercadoria dela: a nova não "herda" esse estoque
await G(`/estoque/${iog}/entrada`, { body: { qtdMilesimos: 2000, validade: dia(10) } });
ok((await remessas())[0].restante === 2000, "nova remessa de 2 (as 5 da remessa tirada da lista não entram nela)");
const v3 = venda(1);
await O("/sales/sync", { body: { sales: [v3] } });
ok((await remessas())[0].restante === 1000, "vendeu 1: sai da que vence primeiro");
r = await G(`/sales/${v3.id}/cancelar`, { body: { justificativa: "teste de cancelamento da venda" } });
ok(r.status === 200 && (await remessas())[0].restante === 2000, "venda cancelada: o item volta para a remessa");

// NF-e de compra: validade lida do grupo rastro
const xml = `<nfeProc xmlns="http://www.portalfiscal.inf.br/nfe"><NFe><infNFe Id="NFe3526129988877700016655001000009${sfx}1234567" versao="4.00">
<ide><mod>55</mod><serie>1</serie><nNF>9${sfx}</nNF></ide><emit><CNPJ>99888777000166</CNPJ><xNome>Laticinios Ltda</xNome></emit>
<det nItem="1"><prod><cProd>Y1</cProd><cEAN>SEM GTIN</cEAN><xProd>IOGURTE MORANGO</xProd><NCM>04031000</NCM><uCom>UN</uCom><qCom>12</qCom><vUnCom>1.50</vUnCom><vProd>18.00</vProd><rastro><nLote>A1</nLote><qLote>12</qLote><dFab>${dia(-5)}</dFab><dVal>${dia(40)}</dVal></rastro></prod><imposto/></det>
<det nItem="2"><prod><cProd>Y2</cProd><cEAN>SEM GTIN</cEAN><xProd>LEITE</xProd><NCM>04012010</NCM><uCom>UN</uCom><qCom>12</qCom><vUnCom>3.00</vUnCom><vProd>36.00</vProd></prod><imposto/></det>
<total><ICMSTot><vNF>54.00</vNF></ICMSTot></total></infNFe></NFe></nfeProc>`;
r = await G("/estoque/nfe/importar", { body: { xml, itens: [{ n: 1, productId: iog }, { n: 2, productId: leite, validade: dia(15) }] } });
ok(r.status === 200, "NF-e importada");
rs = await remessas();
const doXml = rs.find((x) => x.product_id === iog && x.validade === dia(40));
const digitada = rs.find((x) => x.product_id === leite);
ok(doXml && doXml.lote === "A1" && doXml.restante === 12000 && doXml.origem === "NFE", "validade e lote vieram do XML da nota");
ok(digitada && digitada.validade === dia(15) && digitada.restante === 12000, "validade digitada no item sem rastro");

// planilha (Exportar dados)
r = await G("/exportar");
ok(JSON.stringify(r.json).includes("validades.csv") || JSON.stringify(r.json).includes('"validades"'), "planilha Validades na lista de exportação");

if (process.exitCode) console.log("\nHOUVE FALHAS");
else console.log("\ntodos os testes de validade passaram");
