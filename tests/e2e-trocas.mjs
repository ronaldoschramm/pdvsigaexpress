// Ponta a ponta da troca e devolução no caixa contra o dev server local (npm run dev).
// Rodar: node tests/e2e-trocas.mjs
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
		const texto = await r.text();
		let json = null;
		try { json = JSON.parse(texto); } catch { /* não JSON */ }
		return { status: r.status, json };
	};
}
for (let i = 0; i < 60; i++) {
	try { if ((await fetch(BASE + "/health")).ok) break; } catch {}
	await new Promise((r) => setTimeout(r, 500));
}
const sfx = Date.now().toString().slice(-6);
const hoje = new Date(Date.now() - 3 * 3600e3).toISOString().slice(0, 10);
let r;

const G = client();
await G("/auth/signup", { body: { cnpj: `94234567${sfx}`, razaoSocial: "Moda da Praça Ltda", uf: "SP", nome: "Tina", email: `tina${sfx}@troca.test`, senha: "senha1234", pin: "1234" } });
const camiseta = (await G("/products", { body: { descricao: "Camiseta básica", codigo: "1", precoCent: 5000, ncm: "61091000", estoqueInicialMilesimos: 10000 } })).json.id;
const queijo = (await G("/products", { body: { descricao: "Queijo minas", codigo: "2", precoCent: 4000, unidade: "KG", ncm: "04069010", estoqueInicialMilesimos: 5000 } })).json.id;
const maria = (await G("/clientes", { body: { nome: "Maria Souza", documento: "52998224725" } })).json;
const mariaId = maria.id ?? maria.cliente?.id;
const opId = (await G("/users", { body: { nome: "Otto Operador", pin: "4321" } })).json.id;
ok((await G("/caixa/abrir", { body: { fundoCent: 10000 } })).status === 201, "caixa aberto com R$ 100,00");
const estoque = async (id) => (await G("/estoque")).json.produtos.find((p) => p.id === id)?.estoque_milesimos;

const venda = async (cli, itens, pagamentos, extra = {}) => {
	const id = crypto.randomUUID();
	const res = await cli("/sales/sync", { body: { sales: [{ id, tipo: "GERENCIAL", criadoEm: new Date().toISOString(), itens, pagamentos, ...extra }] } });
	return { id, res: res.json?.result?.[0] };
};

// Venda 1: 2 camisetas + 0,5 kg de queijo = R$ 120,00, desconto de R$ 12,00 no total
const v1 = await venda(G, [{ productId: camiseta, qtdMilesimos: 2000, precoCent: 5000 }, { productId: queijo, qtdMilesimos: 500, precoCent: 4000 }], [{ forma: "DINHEIRO", valorCent: 10800 }], { descontoCent: 1200 });
ok(v1.res?.ok, "venda de R$ 108,00 em dinheiro");
ok((await estoque(camiseta)) === 8000, "estoque de camisetas: 8");

// Busca
r = await G("/trocas/vendas?q=camiseta");
ok(r.status === 200 && r.json.vendas.some((v) => v.id === v1.id), "acha a venda pelo nome do produto");
ok((await G("/trocas/vendas?q=xyzabc")).json.vendas.length === 0, "busca sem resultado");
r = await G(`/trocas/vendas/${v1.id}`);
ok(r.json.itens[0].liquido_cent === 9000 && r.json.itens[1].liquido_cent === 1800, `desconto do total rateado nos itens (9000 / 1800: ${r.json.itens.map((i) => i.liquido_cent)})`);

// Troca por vale (operador pode)
const O = client();
await O("/auth/login", { body: { email: `tina${sfx}@troca.test`, senha: "senha1234" } });
ok((await O("/auth/pin", { body: { userId: opId, pin: "4321" } })).status === 200, "operador entra com o PIN");
ok((await O("/trocas", { body: { saleId: v1.id, itens: [{ seq: 1, qtdMilesimos: 1000 }], destino: "DINHEIRO" } })).status === 403, "operador não devolve dinheiro");
r = await O("/trocas", { body: { saleId: v1.id, itens: [{ seq: 1, qtdMilesimos: 1000 }], destino: "VALE", motivo: "Tamanho errado" } });
const codigo = r.json?.vale?.codigo;
ok(r.status === 201 && r.json.totalCent === 4500 && /^\d{8}$/.test(codigo ?? ""), `operador troca 1 camiseta por vale de R$ 45,00 (código ${codigo})`);
ok((await estoque(camiseta)) === 9000, "camiseta voltou ao estoque (9)");
ok((await G("/trocas", { body: { saleId: v1.id, itens: [{ seq: 1, qtdMilesimos: 2000 }], destino: "VALE" } })).status === 409, "não devolve mais do que sobrou");
ok((await G("/trocas", { body: { saleId: v1.id, itens: [{ seq: 1, qtdMilesimos: 1000 }], destino: "FIADO" } })).status === 409, "venda sem cliente não abate fiado");

// Usar o vale
r = await G(`/trocas/vale/${codigo}`);
const valeId = r.json?.vale?.id;
ok(r.status === 200 && r.json.vale.saldo_cent === 4500, "vale conferido no caixa: R$ 45,00");
ok((await G("/trocas/vale/00000000")).status === 404 || codigo === "00000000", "vale inexistente: 404");
const falso = await venda(G, [{ productId: camiseta, qtdMilesimos: 1000, precoCent: 5000 }], [{ forma: "VALE", valorCent: 5000, valeId: crypto.randomUUID() }]);
ok(falso.res?.ok === false, "venda com vale que não existe é recusada");
const v2 = await venda(G, [{ productId: camiseta, qtdMilesimos: 1000, precoCent: 5000 }], [{ forma: "VALE", valorCent: 4500, valeId }, { forma: "DINHEIRO", valorCent: 500 }]);
ok(v2.res?.ok, "camiseta nova paga com o vale + R$ 5,00");
ok((await G(`/trocas/vale/${codigo}`)).status === 409, "vale usado não vale de novo");
r = await G(`/sales/${v2.id}/cancelar`, { body: { justificativa: "" } });
ok(r.status === 200 && (await G(`/trocas/vale/${codigo}`)).json?.vale?.saldo_cent === 4500, "venda paga com vale cancelada: o valor volta para o vale");

// Venda com troca não cancela inteira
r = await G(`/sales/${v1.id}/cancelar`, { body: { justificativa: "" } });
ok(r.status === 422 && /troca/.test(r.json.mensagem), "venda com troca não pode ser cancelada inteira");

// Dinheiro (gerente) e estorno; quantidades fracionadas
r = await G("/trocas", { body: { saleId: v1.id, itens: [{ seq: 1, qtdMilesimos: 1000 }, { seq: 2, qtdMilesimos: 200 }], destino: "DINHEIRO" } });
ok(r.status === 201 && r.json.totalCent === 4500 + 720, `gerente devolve a outra camiseta + 0,2 kg em dinheiro (${r.json?.totalCent})`);
r = await G("/trocas", { body: { saleId: v1.id, itens: [{ seq: 2, qtdMilesimos: 300 }], destino: "ESTORNO" } });
ok(r.status === 201 && r.json.totalCent === 1080, "resto do queijo estornado: R$ 10,80 (soma fecha os R$ 108,00)");
ok((await estoque(queijo)) === 5000, "queijo todo de volta ao estoque");
r = await G(`/trocas/vendas/${v1.id}`);
ok(r.json.itens.every((i) => i.resta_milesimos === 0) && r.json.trocas.length === 3, "venda toda devolvida, 3 trocas registradas");
ok((await G("/trocas", { body: { saleId: v1.id, itens: [{ seq: 1, qtdMilesimos: 1000 }], destino: "VALE" } })).status === 409, "nada mais a devolver");

// Caixa: dinheiro devolvido sai da gaveta; venda com vale não entra
r = await G("/caixa");
const c = r.json.caixa;
ok(c.esperado.DINHEIRO === 10000 + 10800 - 5220, `esperado em dinheiro = fundo + venda − devolução (${c.esperado.DINHEIRO})`);
ok(c.devolucoes.DINHEIRO === 5220 && c.devolucoes.ESTORNO === 1080 && !c.devolucoes.VALE, "caixa do gerente mostra as trocas dele por destino (o vale foi no do operador)");

// Fiado: devolução abate a dívida
const v3 = await venda(G, [{ productId: camiseta, qtdMilesimos: 1000, precoCent: 5000 }], [{ forma: "FIADO", valorCent: 5000 }], { customerId: mariaId });
ok(v3.res?.ok, "Maria leva uma camiseta no fiado");
r = await G("/trocas", { body: { saleId: v3.id, itens: [{ seq: 1, qtdMilesimos: 1000 }], destino: "FIADO" } });
ok(r.status === 201, "devolução abatida do fiado");
r = await G("/clientes");
ok(r.json.clientes.find((x) => x.id === mariaId)?.saldo_cent === 0, "Maria não deve mais nada");
ok((await G("/trocas/vendas?q=52998224725")).json.vendas.some((v) => v.id === v3.id), "acha a venda pelo CPF do cliente");

// Relatório e lista
r = await G(`/relatorios?de=${hoje}&ate=${hoje}`);
ok(r.json.devolucoes?.length === 4, `relatório do período tem as trocas por destino (${JSON.stringify(r.json.devolucoes)})`);
r = await G("/trocas");
ok(r.json.trocas.length === 4 && r.json.vales.some((v) => v.codigo === codigo), "lista de trocas e vales com saldo");

// Outra loja não vê
const X = client();
await X("/auth/signup", { body: { cnpj: `95234567${sfx}`, razaoSocial: "Outra Loja Ltda", uf: "SP", nome: "Xavier", email: `xa${sfx}@troca.test`, senha: "senha1234", pin: "1234" } });
ok((await X(`/trocas/vale/${codigo}`)).status === 404, "vale de outra loja não existe aqui");
ok((await X(`/trocas/vendas/${v1.id}`)).status === 404, "venda de outra loja não aparece");
