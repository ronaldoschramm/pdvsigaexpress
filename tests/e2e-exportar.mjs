// Engrenagem › Exportar dados: lista, cada planilha CSV, período, adicionais e permissão. Rodar com o dev server: node tests/e2e-exportar.mjs
const BASE = process.env.BASE ?? "http://localhost:5173/api";
const ok = (c, m) => { if (!c) { console.error("FALHOU:", m); process.exitCode = 1; } else console.log("ok -", m); };
function client() {
	let cookie = "";
	return async (path, { method, body, raw } = {}) => {
		if (path === "/auth/signup" && body) body = { aceiteTermos: true, ...body };
		const r = await fetch(BASE + path, {
			method: method ?? (body ? "POST" : "GET"),
			headers: { ...(body ? { "content-type": "application/json" } : {}), ...(cookie ? { cookie } : {}) },
			body: body ? JSON.stringify(body) : undefined,
		});
		const sc = r.headers.get("set-cookie");
		if (sc) cookie = sc.split(";")[0];
		if (raw) {
			const bytes = new Uint8Array(await r.arrayBuffer());
			return { status: r.status, headers: r.headers, bom: bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf, text: new TextDecoder().decode(bytes) };
		}
		return { status: r.status, json: await r.json().catch(() => null) };
	};
}
for (let i = 0; i < 60; i++) {
	try { if ((await fetch(BASE + "/health")).ok) break; } catch {}
	await new Promise((r) => setTimeout(r, 500));
}
const sfx = Date.now().toString().slice(-6);
const hoje = new Date(Date.now() - 3 * 3600e3).toISOString().slice(0, 10);
const linhas = (t) => t.replace(/^﻿/, "").split("\r\n");

const G = client();
await G("/auth/signup", { body: { cnpj: `76234567${sfx}`, razaoSocial: "Loja Exporta Ltda", uf: "SP", nome: "Eva", email: `eva${sfx}@exp.test`, senha: "senha1234", pin: "1234" } });
const arroz = (await G("/products", { body: { descricao: "Arroz; tipo 1 \"5kg\"", codigo: "001", ean: "7891000100103", precoCent: 2790, ncm: "10063021", estoqueInicialMilesimos: 20000, custoCent: 2150 } })).json.id;
await G("/products", { body: { descricao: "Pão francês", codigo: "002", precoCent: 1599, unidade: "KG", ncm: "19059090" } });
const cli = (await G("/clientes", { body: { nome: "Maria Silva", telefone: "11987654321", documento: "12345678909" } })).json;
const cliId = cli.id ?? cli.cliente?.id;
const pr = (await G("/promocoes", { body: { nome: "Arroz em oferta", tipo: "PRECO", produtos: [arroz], precoCent: 2500 } })).json.id;
const opId = (await G("/users", { body: { nome: "Olga", pin: "4321" } })).json.id;
const O = client();
await O("/auth/login", { body: { email: `eva${sfx}@exp.test`, senha: "senha1234" } });
await O("/auth/pin", { body: { userId: opId, pin: "4321" } });
const venda = {
	id: crypto.randomUUID(), tipo: "GERENCIAL", criadoEm: new Date().toISOString(), customerDoc: null, customerId: cliId, descontoCent: 0, pediuNota: false,
	itens: [{ productId: arroz, qtdMilesimos: 2000, precoCent: 2790, descontoCent: 0, descontoPromoCent: 580, promocaoId: pr }],
	pagamentos: [{ forma: "DINHEIRO", valorCent: 3000, trocoCent: 0 }, { forma: "FIADO", valorCent: 2000, trocoCent: 0 }],
};
ok((await O("/sales/sync", { body: { sales: [venda] } })).json.result[0].ok, "venda com promoção e fiado registrada");

// Lista
let r = await G("/exportar");
const ids = r.json.planilhas.map((p) => p.id);
ok(r.status === 200 && ["produtos", "estoque", "movimentos-estoque", "clientes", "fiado", "vendas", "itens-vendidos", "pagamentos", "caixas", "trocas", "promocoes"].every((x) => ids.includes(x)), "lista as planilhas do plano básico");
ok(!ids.includes("contas") && !ids.includes("orcamentos") && !ids.includes("fornecedores"), "planilhas de adicionais não aparecem sem o adicional");
ok((await G("/exportar/contas.csv", { raw: true })).status === 404, "planilha de adicional sem o adicional: 404");
ok((await O("/exportar")).status === 403 && (await O("/exportar/clientes.csv", { raw: true })).status === 403, "operador não exporta (só gerente)");

// Cada planilha
r = await G("/exportar/produtos.csv", { raw: true });
let l = linhas(r.text);
ok(r.status === 200 && r.bom && /text\/csv/.test(r.headers.get("content-type")) && /produtos\.csv/.test(r.headers.get("content-disposition")), "produtos.csv com BOM e nome de arquivo");
ok(l[0].startsWith("Código;Código de barras;Descrição;Preço;Unidade;NCM;CEST;Estoque;Custo"), "produtos: mesmas colunas da importação");
ok(l.some((x) => x.startsWith(`001;'7891000100103;"Arroz; tipo 1 ""5kg""";27,90;UN;10063021;;18;21,50`)), "produtos: texto com ; e aspas protegido, EAN com apóstrofo, estoque após a venda");
r = await G("/exportar/estoque.csv", { raw: true });
ok(linhas(r.text).some((x) => /Arroz/.test(x) && x.includes(";18;") && x.includes(";387,00;")), "estoque: saldo 18 e valor a custo 387,00");
ok(!/Pão francês/.test(r.text), "estoque: produto sem controle de estoque fica de fora");
r = await G("/exportar/clientes.csv", { raw: true });
ok(linhas(r.text).some((x) => x.startsWith("Maria Silva;'12345678909") && x.includes(";20,00;")), "clientes: CPF e saldo do fiado 20,00");
r = await G("/exportar/fiado.csv", { raw: true });
ok(linhas(r.text).length === 2 && /Maria Silva/.test(r.text) && /20,00/.test(r.text), "fiado: compra de 20,00");
r = await G("/exportar/vendas.csv", { raw: true });
l = linhas(r.text);
ok(l.length === 2 && l[1].includes(";50,00;5,80;5,80;") && /Olga/.test(l[1]) && /Maria Silva/.test(l[1]), "vendas: total 50,00, desconto 5,80 (promoção), operador e cliente");
r = await G("/exportar/itens-vendidos.csv", { raw: true });
ok(linhas(r.text).some((x) => x.includes(";2;27,90;55,80;5,80;5,80;Arroz em oferta;50,00;")), "itens vendidos: bruto 55,80, promoção 5,80 com nome, líquido 50,00");
r = await G("/exportar/pagamentos.csv", { raw: true });
ok(linhas(r.text).length === 3 && /DINHEIRO;30,00/.test(r.text) && /FIADO;20,00/.test(r.text), "pagamentos: dinheiro e fiado");
r = await G("/exportar/promocoes.csv", { raw: true });
ok(linhas(r.text).some((x) => x.startsWith("Arroz em oferta;Preço promocional;por 25,00;") && x.includes(";5,80;")), "promoções: regra e desconto dado");
r = await G("/exportar/movimentos-estoque.csv", { raw: true });
ok(linhas(r.text).length >= 3 && /VENDA/.test(r.text), "movimentos de estoque: saldo inicial e venda");
for (const id of ["caixas", "trocas"]) ok((await G(`/exportar/${id}.csv`, { raw: true })).status === 200, `${id}.csv responde`);

// Período
r = await G("/exportar/vendas.csv?de=2020-01-01&ate=2020-01-31", { raw: true });
ok(linhas(r.text).length === 1 && /vendas-2020-01-01-a-2020-01-31\.csv/.test(r.headers.get("content-disposition")), "período sem vendas: só o cabeçalho");
r = await G(`/exportar/vendas.csv?de=${hoje}&ate=${hoje}`, { raw: true });
ok(linhas(r.text).length === 2, "período de hoje: a venda aparece");
ok((await G("/exportar/vendas.csv?de=2026-02-01&ate=2026-01-01", { raw: true })).status === 422, "período invertido é recusado");
ok((await G("/exportar/nada.csv", { raw: true })).status === 404, "planilha inexistente: 404");

// Com adicional, a planilha dele aparece
await G("/tenant/modulos/orcamentos/experimentar", { method: "POST" });
ok((await G("/exportar")).json.planilhas.some((p) => p.id === "orcamentos") && (await G("/exportar/orcamentos.csv", { raw: true })).status === 200, "com Orçamentos, a planilha de orçamentos aparece");

// Outra loja não vê nada desta
const X = client();
await X("/auth/signup", { body: { cnpj: `86234567${sfx}`, razaoSocial: "Outra Loja Ltda", uf: "SP", nome: "Xavier", email: `x${sfx}@exp.test`, senha: "senha1234", pin: "1234" } });
ok(linhas((await X("/exportar/clientes.csv", { raw: true })).text).length === 1 && linhas((await X("/exportar/vendas.csv", { raw: true })).text).length === 1, "dados isolados por loja");

if (process.exitCode) console.log("\nHOUVE FALHAS");
else console.log("\ntodos os testes de exportação passaram");
