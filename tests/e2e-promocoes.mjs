// Promoções do caixa: cadastro (gerente), lista do caixa, venda com promoção (fora do limite do operador), desconto no Pix, orçamento e relatório.
// Rodar com o dev server: node tests/e2e-promocoes.mjs
const BASE = process.env.BASE ?? "http://localhost:5173/api";
const ok = (c, m) => { if (!c) { console.error("FALHOU:", m); process.exitCode = 1; } else console.log("ok -", m); };
function client() {
	let cookie = "";
	return async (path, { method, body } = {}) => {
		if (path === "/auth/signup" && body) body = { aceiteTermos: true, ...body };
		const r = await fetch(BASE + path, {
			method: method ?? (body ? "POST" : "GET"),
			headers: { ...(body ? { "content-type": "application/json" } : {}), ...(cookie ? { cookie } : {}) },
			body: body ? JSON.stringify(body) : undefined,
		});
		const sc = r.headers.get("set-cookie");
		if (sc) cookie = sc.split(";")[0];
		return { status: r.status, json: await r.json().catch(() => null) };
	};
}
for (let i = 0; i < 60; i++) {
	try { if ((await fetch(BASE + "/health")).ok) break; } catch {}
	await new Promise((r) => setTimeout(r, 500));
}
const sfx = Date.now().toString().slice(-6);
const hoje = new Date(Date.now() - 3 * 3600e3).toISOString().slice(0, 10);

const G = client();
await G("/auth/signup", { body: { cnpj: `74234567${sfx}`, razaoSocial: "Mercadinho Promo Ltda", uf: "SP", nome: "Pia", email: `pia${sfx}@promo.test`, senha: "senha1234", pin: "1234" } });
const cafe = (await G("/products", { body: { descricao: "Café 500 g", codigo: "1", precoCent: 1000, ncm: "09012100" } })).json.id;
const refri = (await G("/products", { body: { descricao: "Refrigerante 2 L", codigo: "2", precoCent: 600, ncm: "22021000" } })).json.id;
const agua = (await G("/products", { body: { descricao: "Água 500 ml", codigo: "3", precoCent: 200, ncm: "22011000" } })).json.id;
const opId = (await G("/users", { body: { nome: "Caio Caixa", pin: "4321" } })).json.id; // limite padrão: 5%

// ---------- Cadastro ----------
let r = await G("/promocoes", { body: { nome: "Café em oferta", tipo: "PRECO", produtos: [cafe], precoCent: 1100 } });
ok(r.status === 400 && /menor que o preço normal/.test(JSON.stringify(r.json)), "preço promocional maior que o normal é recusado");
ok((await G("/promocoes", { body: { nome: "x", tipo: "LEVE_PAGUE", produtos: [refri], leve: 2, pague: 2 } })).status === 400, "leve 2 pague 2 é recusado");
ok((await G("/promocoes", { body: { nome: "x", tipo: "PRECO", produtos: [], precoCent: 500 } })).status === 400, "promoção de produto sem produto é recusada");
ok((await G("/promocoes", { body: { nome: "x", tipo: "PAGAMENTO", pctBp: 500, formas: [] } })).status === 400, "desconto no pagamento sem forma é recusado");
ok((await G("/promocoes", { body: { nome: "x", tipo: "PRECO", produtos: [cafe], precoCent: 500, horaIni: "18:00" } })).status === 400, "horário pela metade é recusado");
const pCafe = (await G("/promocoes", { body: { nome: "Café em oferta", tipo: "PRECO", produtos: [cafe], precoCent: 800, fim: hoje } })).json?.id;
const pRefri = (await G("/promocoes", { body: { nome: "Refri leve 3 pague 2", tipo: "LEVE_PAGUE", produtos: [refri], leve: 3, pague: 2 } })).json?.id;
const pAgua = (await G("/promocoes", { body: { nome: "Água no fardo", tipo: "QUANTIDADE", produtos: [agua], faixas: [{ qtd: 6, precoCent: 150 }] } })).json?.id;
const pPix = (await G("/promocoes", { body: { nome: "5% no Pix", tipo: "PAGAMENTO", pctBp: 500, formas: ["PIX"] } })).json?.id;
const pFut = (await G("/promocoes", { body: { nome: "Natal", tipo: "PRECO", produtos: [cafe], precoCent: 500, inicio: "2099-12-01" } })).json?.id;
ok(pCafe && pRefri && pAgua && pPix && pFut, "5 promoções criadas (preço, leve/pague, quantidade, pagamento, futura)");
r = await G("/promocoes");
ok(r.json.promocoes.length === 5 && r.json.promocoes.every((p) => p.ativo), "gerente lista as 5 ligadas");
const fardo = r.json.promocoes.find((p) => p.id === pAgua);
ok(fardo.faixas?.[0]?.qtd === 6 && fardo.faixas[0].precoCent === 150 && fardo.produtos[0] === agua, "faixa de atacado gravada");
r = await G(`/promocoes/${pAgua}`, { method: "PUT", body: { nome: "Água no fardo", tipo: "QUANTIDADE", produtos: [agua], faixas: [{ qtd: 6, precoCent: 150 }, { qtd: 12, precoCent: 140 }] } });
ok(r.status === 200 && (await G("/promocoes")).json.promocoes.find((p) => p.id === pAgua).faixas.length === 2, "promoção editada (segunda faixa)");

// ---------- Operador ----------
const O = client();
await O("/auth/login", { body: { email: `pia${sfx}@promo.test`, senha: "senha1234" } });
ok((await O("/auth/pin", { body: { userId: opId, pin: "4321" } })).status === 200, "operador entra com o PIN");
r = await O("/promocoes/caixa");
ok(r.status === 200 && r.json.promocoes.length === 5, "caixa baixa as promoções ligadas (guarda no aparelho)");
ok((await O("/promocoes", { body: { nome: "x", tipo: "PAGAMENTO", pctBp: 100, formas: ["PIX"] } })).status === 403 && (await O("/promocoes")).status === 403, "operador não cadastra nem vê a gestão");

// Café 2 un (−4,00), refri 3 un (−6,00), água 6 un (−3,00): 13,00 de promoção em 50,00 (26%, acima dos 5% do operador): paga 37,00
const itensBase = () => [
	{ productId: cafe, qtdMilesimos: 2000, precoCent: 1000, descontoCent: 0, descontoPromoCent: 400, promocaoId: pCafe },
	{ productId: refri, qtdMilesimos: 3000, precoCent: 600, descontoCent: 0, descontoPromoCent: 600, promocaoId: pRefri },
	{ productId: agua, qtdMilesimos: 6000, precoCent: 200, descontoCent: 0, descontoPromoCent: 300, promocaoId: pAgua },
];
const venda = (extra = {}) => ({
	id: crypto.randomUUID(), tipo: "GERENCIAL", criadoEm: new Date().toISOString(), customerDoc: null, descontoCent: 0, pediuNota: false,
	itens: itensBase(), pagamentos: [{ forma: "DINHEIRO", valorCent: 3700, trocoCent: 0 }], ...extra,
});
const sync = async (v) => (await O("/sales/sync", { body: { sales: [v] } })).json.result[0];
let res = await sync(venda());
ok(res.ok, "venda com 26% de promoção passa (promoção não gasta o limite do operador)");
const comManual = (cent, pago) => venda({ itens: itensBase().map((i, k) => ({ ...i, descontoCent: k === 0 ? cent : 0 })), pagamentos: [{ forma: "DINHEIRO", valorCent: pago, trocoCent: 0 }] });
ok((await sync(comManual(200, 3500))).ok, "desconto manual (F4) de 2,00 (4%) por cima da promoção passa");
res = await sync(comManual(300, 3400));
ok(res.ok === false && /limite/.test(res.erro), "desconto manual de 3,00 (6%) passa do limite do operador");
res = await sync(venda({ itens: [{ productId: cafe, qtdMilesimos: 2000, precoCent: 1000, descontoCent: 0, descontoPromoCent: 1000, promocaoId: pCafe }], pagamentos: [{ forma: "DINHEIRO", valorCent: 1000, trocoCent: 0 }] }));
ok(res.ok === false && /limite/.test(res.erro), "\"promoção\" maior que a cadastrada conta como desconto manual (recusada)");
res = await sync(venda({ itens: [{ productId: cafe, qtdMilesimos: 1000, precoCent: 1000, descontoCent: 0, descontoPromoCent: 500, promocaoId: pFut }], pagamentos: [{ forma: "DINHEIRO", valorCent: 500, trocoCent: 0 }] }));
ok(res.ok === false, "promoção que ainda não começou não vale");

// Desconto no Pix por cima: 37,00 − 5% = 35,15
ok((await sync(venda({ descontoPromoCent: 185, promocaoId: pPix, pagamentos: [{ forma: "PIX", valorCent: 3515, trocoCent: 0 }] }))).ok, "5% no Pix por cima das promoções dos produtos");
// Parte no crédito: o "desconto do Pix" não vale e vira desconto manual (1,85 de 50,00 = 3,7%: passa, mas não conta como promoção)
const vMisto = venda({ descontoPromoCent: 185, promocaoId: pPix, pagamentos: [{ forma: "PIX", valorCent: 2000, trocoCent: 0 }, { forma: "CREDITO", valorCent: 1515, trocoCent: 0 }] });
ok((await sync(vMisto)).ok, "venda com parte no crédito passa (o desconto fica como manual, dentro do limite)");

// ---------- Relatório ----------
r = await G(`/promocoes/relatorio?de=${hoje}&ate=${hoje}`);
const linha = (id) => r.json.linhas.find((l) => l.id === id);
ok(r.status === 200 && linha(pCafe)?.vendas === 4 && linha(pCafe).descontoCent === 1600, "relatório: café em 4 vendas, 16,00 de desconto");
ok(linha(pPix)?.vendas === 1 && linha(pPix).descontoCent === 185, "relatório: Pix conta só a venda paga toda no Pix");
ok(!linha(pFut), "promoção recusada não entra no relatório");
ok((await O(`/promocoes/relatorio?de=${hoje}&ate=${hoje}`)).status === 403, "operador não vê o relatório");

// ---------- Orçamento: guarda o preço promocional do dia ----------
await G("/tenant/modulos/orcamentos/experimentar", { method: "POST" });
r = await G("/orcamentos", { body: { clienteNome: "Rui", itens: [{ productId: cafe, qtdMilesimos: 2000 }, { productId: refri, qtdMilesimos: 1000 }] } });
const orc = r.json;
ok(r.status === 201 && orc.total_cent === 2200 && orc.itens[0].desconto_promo_cent === 400 && orc.itens[0].promocao_id === pCafe, "orçamento com a promoção do dia: 20,00 − 4,00 + 6,00 = 22,00");
ok((await G(`/promocoes/${pCafe}/ativo`, { body: { ativo: false } })).status === 200, "gerente desliga a promoção do café");
ok((await O("/promocoes/caixa")).json.promocoes.length === 4, "caixa deixa de receber a promoção desligada");
r = await O("/orcamentos/caixa", { body: { numero: orc.numero } });
ok(r.status === 200 && r.json.itens[0].desconto_promo_cent === 400, "no caixa o orçamento mantém o preço promocional (dentro da validade)");
const vOrc = {
	id: crypto.randomUUID(), tipo: "GERENCIAL", criadoEm: new Date().toISOString(), customerDoc: null, descontoCent: 0, pediuNota: false, orcamentoId: orc.id,
	itens: [
		{ productId: cafe, qtdMilesimos: 2000, precoCent: 1000, descontoCent: 0, descontoPromoCent: 400, promocaoId: pCafe },
		{ productId: refri, qtdMilesimos: 1000, precoCent: 600, descontoCent: 0, descontoPromoCent: 0 },
	],
	pagamentos: [{ forma: "DINHEIRO", valorCent: 2200, trocoCent: 0 }],
};
ok((await sync(vOrc)).ok && (await G(`/orcamentos/${orc.id}`)).json.status === "VENDIDO", "venda do orçamento com a promoção já desligada fecha");

// ---------- Excluir ----------
ok((await G(`/promocoes/${pFut}`, { method: "DELETE" })).status === 200, "promoção excluída");
r = await G("/promocoes");
ok(r.json.promocoes.length === 4 && !r.json.promocoes.some((p) => p.id === pFut), "excluída some da lista");
ok((await G(`/promocoes/${pFut}`, { method: "PUT", body: { nome: "Natal", tipo: "PRECO", produtos: [cafe], precoCent: 500 } })).status === 404, "excluída não se edita");

// ---------- Outra loja não enxerga ----------
const X = client();
await X("/auth/signup", { body: { cnpj: `84234567${sfx}`, razaoSocial: "Outra Loja Ltda", uf: "SP", nome: "Xavier", email: `x${sfx}@promo.test`, senha: "senha1234", pin: "1234" } });
ok((await X("/promocoes")).json.promocoes.length === 0 && (await X(`/promocoes/${pRefri}/ativo`, { body: { ativo: false } })).status === 404, "promoções isoladas por loja");

if (process.exitCode) console.log("\nHOUVE FALHAS");
else console.log("\ntodos os testes de promoções passaram");
