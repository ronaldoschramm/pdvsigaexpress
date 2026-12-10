// Mesas e comandas, fase 2: taxa de serviço (item da venda), pagamento parcial (cada um paga o seu) e repasse. Rodar com o dev server.
const BASE = process.env.BASE ?? "http://localhost:5173/api";
const ok = (c, m) => { if (!c) { console.error("FALHOU:", m); process.exitCode = 1; } else console.log("ok -", m); };
function client() {
	let cookie = "";
	return async (path, { method, body } = {}) => {
		if (path === "/auth/signup" && body) body = { aceiteTermos: true, ...body };
		const r = await fetch(BASE + path, { method: method ?? (body ? "POST" : "GET"), headers: { ...(body ? { "content-type": "application/json" } : {}), ...(cookie ? { cookie } : {}) }, body: body ? JSON.stringify(body) : undefined });
		const sc = r.headers.get("set-cookie");
		if (sc) cookie = sc.split(";")[0];
		return { status: r.status, json: await r.json().catch(() => null) };
	};
}
const sfx = Date.now().toString().slice(-6);
const hoje = new Date(Date.now() - 3 * 3600e3).toISOString().slice(0, 10);
let r;
const G = client();
await G("/auth/signup", { body: { cnpj: `95234567${sfx}`, razaoSocial: "Bar do Serviço Ltda", uf: "SP", nome: "Gina", email: `srv${sfx}@srv.test`, senha: "senha1234", pin: "1234" } });
await G("/tenant/modulos/comandas/experimentar", { method: "POST" });
const pastel = (await G("/products", { body: { descricao: "Pastel", codigo: "10", precoCent: 900, ncm: "19022000" } })).json.id;
const suco = (await G("/products", { body: { descricao: "Suco", codigo: "20", precoCent: 750, ncm: "20091200" } })).json.id;
const garcomId = (await G("/users", { body: { nome: "Gabi Garçom", pin: "4321" } })).json.id;
const W = client();
await W("/auth/login", { body: { email: `srv${sfx}@srv.test`, senha: "senha1234" } });
await W("/auth/pin", { body: { userId: garcomId, pin: "4321" } });

// Configuração
ok((await G("/comandas/config")).json.servicoBp === null, "taxa de serviço começa desligada");
ok((await W("/comandas/config", { method: "PUT", body: { servicoBp: 1000 } })).status === 403, "garçom não muda a taxa");
ok((await G("/comandas/config", { method: "PUT", body: { servicoBp: 2500 } })).status === 400, "taxa acima de 20% recusada");
r = await G("/comandas/config", { method: "PUT", body: { servicoBp: 1000 } });
const servicoId = r.json?.servico?.productId;
ok(r.status === 200 && r.json.servico.bp === 1000 && !!servicoId, "taxa de 10% ligada");
const item = (await G("/products")).json.products.find((p) => p.id === servicoId);
ok(item?.descricao === "Taxa de serviço" && item.servico === 1 && item.ncm === "00000000", "item \"Taxa de serviço\" criado (marcado como serviço)");
await G("/comandas/config", { method: "PUT", body: { servicoBp: null } });
r = await G("/comandas/config", { method: "PUT", body: { servicoBp: 1000 } });
ok(r.json.servico.productId === servicoId, "desligar e ligar de novo usa o mesmo item");

// Comanda com itens de duas pessoas
const c5 = (await G("/comandas", { body: { numero: 5 } })).json.id;
await G(`/comandas/${c5}/itens`, { body: { itens: [{ productId: pastel, qtdMilesimos: 2000 }] } }); // seq 1: 18,00 (Gina)
r = await W(`/comandas/${c5}/itens`, { body: { itens: [{ productId: suco, qtdMilesimos: 2000 }] } }); // seq 2: 15,00 (Gabi)
ok(r.json.totalCent === 3300 && r.json.servico?.bp === 1000, "comanda: R$ 33,00 e a taxa vem junto");
ok((await W(`/comandas/${c5}/itens`, { body: { itens: [{ productId: servicoId, qtdMilesimos: 1000 }] } })).status === 400, "garçom não lança a taxa como item");
r = await G("/comandas/copia");
ok(r.json.servico?.bp === 1000 && r.json.comandas[0].itens[0].seq === 1, "cópia do caixa (sem internet) leva a taxa e o nº de cada item");

// Pagamento parcial: Ana paga 1 pastel + 1 suco (16,50) + 10% = 18,15
r = await G("/comandas/caixa", { body: { numero: 5 } });
ok(r.json.status === "NO_CAIXA" && r.json.servico.productId === servicoId, "caixa carrega a comanda com a taxa");
const venda = (itens, pagos, extra = {}) => ({
	id: crypto.randomUUID(), tipo: "GERENCIAL", criadoEm: new Date().toISOString(), customerDoc: null, descontoCent: 0, pediuNota: false, comandaId: c5, itens,
	pagamentos: [{ forma: "DINHEIRO", valorCent: pagos, trocoCent: 0 }], ...extra,
});
const sync = async (v) => (await G("/sales/sync", { body: { sales: [v] } })).json.result[0];
const exagero = venda([{ productId: pastel, qtdMilesimos: 1000, precoCent: 900 }, { productId: servicoId, qtdMilesimos: 1000, precoCent: 300 }], 1200, { comandaParcial: true, comandaItens: [{ seq: 1, qtdMilesimos: 1000 }] });
ok((await sync(exagero)).ok === false, "taxa de serviço acima de 20% do consumo é recusada");
const vAna = venda([{ productId: pastel, qtdMilesimos: 1000, precoCent: 900 }, { productId: suco, qtdMilesimos: 1000, precoCent: 750 }, { productId: servicoId, qtdMilesimos: 1000, precoCent: 165 }], 1815, {
	comandaParcial: true, comandaItens: [{ seq: 1, qtdMilesimos: 1000 }, { seq: 2, qtdMilesimos: 1000 }],
});
ok((await sync(vAna)).ok, "Ana paga a parte dela: R$ 16,50 + serviço R$ 1,65");
ok((await sync(vAna)).ok, "reenvio da mesma venda (fila offline) não paga duas vezes");
r = await G(`/comandas/${c5}`);
ok(r.json.status === "NO_CAIXA" && r.json.totalCent === 1650 && r.json.pagoCent === 1650 && r.json.itens[0].pago_milesimos === 1000, "a comanda continua com R$ 16,50 em aberto (o pago fica marcado)");
ok((await G("/comandas")).json.comandas.find((x) => x.id === c5).total_cent === 1650, "lista mostra só o que falta pagar");
const vendaAna = (await G(`/sales/${vAna.id}`)).json;
ok(JSON.stringify(vendaAna).includes("Taxa de serviço"), "a taxa sai como item da venda");

// devolvida ao garçom: item já pago não pode ser tirado
await G(`/comandas/${c5}/reabrir`, { method: "POST" });
ok((await G(`/comandas/${c5}/itens/1`, { method: "DELETE" })).status === 409, "item com parte paga não pode ser tirado");

// Bia paga o resto e não quer a taxa
await G("/comandas/caixa", { body: { numero: 5 } });
const vBia = venda([{ productId: pastel, qtdMilesimos: 1000, precoCent: 900 }, { productId: suco, qtdMilesimos: 1000, precoCent: 750 }], 1650, { servicoTirado: true });
ok((await sync(vBia)).ok, "Bia paga o resto sem a taxa");
r = await G(`/comandas/${c5}`);
ok(r.json.status === "FECHADA", "comanda fechada no último pagamento");

// Relatório e repasse
r = await G(`/comandas/servico?de=${hoje}&ate=${hoje}`);
ok(r.json.servicoCent === 165 && r.json.contas === 1 && r.json.semTaxa === 1, `taxa recebida R$ 1,65, 1 conta, 1 recusa (${JSON.stringify(r.json)})`);
const gina = r.json.porPessoa.find((p) => p.nome === "Gina"), gabi = r.json.porPessoa.find((p) => p.nome === "Gabi Garçom");
ok(gina?.servicoCent === 90 && gabi?.servicoCent === 75, "repasse pelo que cada um lançou: R$ 0,90 e R$ 0,75");
ok((await W(`/comandas/servico?de=${hoje}&ate=${hoje}`)).status === 403, "garçom não vê o relatório");

// Cancelar a venda parcial devolve os itens à comanda
r = await G(`/sales/${vAna.id}/cancelar`, { body: { justificativa: "teste do pagamento parcial" } });
r = await G(`/comandas/${c5}`);
ok(r.json.itens.every((i) => i.pago_milesimos === 0), "venda parcial cancelada: os itens deixam de constar como pagos");

// NFC-e (modo Treino) com a taxa como item
const c7 = (await G("/comandas", { body: { numero: 7 } })).json.id;
await G(`/comandas/${c7}/itens`, { body: { itens: [{ productId: pastel, qtdMilesimos: 1000 }] } });
await G("/comandas/caixa", { body: { numero: 7 } });
await G("/comandas/config", { method: "PUT", body: { servicoBp: 1000, ncm: "21069090" } });
const vF = { ...venda([{ productId: pastel, qtdMilesimos: 1000, precoCent: 900 }, { productId: servicoId, qtdMilesimos: 1000, precoCent: 90 }], 990), comandaId: c7, tipo: "FISCAL" };
const sf = await sync(vF);
r = await G(`/sales/${vF.id}/nfce`, { method: "POST" });
ok(sf.ok && r.status === 200 && r.json.ok, `NFC-e de treino com o item da taxa autorizada (${JSON.stringify(sf)} ${r.status} ${JSON.stringify(r.json).slice(0, 160)})`);

if (process.exitCode) console.log("\nHOUVE FALHAS");
else console.log("\ntodos os testes de taxa de serviço e divisão passaram");
