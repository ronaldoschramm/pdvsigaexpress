// Ponta a ponta do adicional Mesas e comandas contra o dev server local (npm run dev).
// Rodar: node tests/e2e-comandas.mjs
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
let r;

const G = client();
await G("/auth/signup", { body: { cnpj: `93234567${sfx}`, razaoSocial: "Lanchonete da Esquina Ltda", uf: "SP", nome: "Gina", email: `gina${sfx}@cmd.test`, senha: "senha1234", pin: "1234" } });
ok((await G("/comandas")).status === 404, "sem o adicional, as comandas nem existem (404)");
r = await G("/tenant/modulos");
const oferta = r.json.modulos.find((m) => m.modulo === "COMANDAS");
ok(oferta?.nome === "Mesas e comandas" && oferta.precoCent === 1900 && oferta.testeDias === 7 && oferta.podeTestar, `oferta: Mesas e comandas R$ 19/mês, 7 dias grátis (${JSON.stringify(oferta)})`);
ok((await G("/tenant/modulos/comandas/experimentar", { method: "POST" })).status === 200 && (await G("/auth/me")).json.modulos.includes("COMANDAS"), "teste grátis libera o menu");

const pastel = (await G("/products", { body: { descricao: "Pastel de carne", codigo: "10", precoCent: 900, ncm: "19022000", estoqueInicialMilesimos: 50000 } })).json.id;
const suco = (await G("/products", { body: { descricao: "Suco de laranja", codigo: "20", precoCent: 750, ncm: "20091200", estoqueInicialMilesimos: 50000 } })).json.id;
const garcomId = (await G("/users", { body: { nome: "Gabi Garçom", pin: "4321" } })).json.id;

// Abrir
ok((await G("/comandas", { body: { numero: 0 } })).status === 400, "número zero recusado");
r = await G("/comandas", { body: { numero: 12, nome: "Varanda" } });
const c12 = r.json.id;
ok(r.status === 201 && r.json.numero === 12 && r.json.status === "ABERTA" && r.json.totalCent === 0, "comanda 12 aberta");
ok((await G("/comandas", { body: { numero: 12 } })).status === 409, "não abre o mesmo número duas vezes");

// Lançar (preço vem do cadastro, não do aparelho)
r = await G(`/comandas/${c12}/itens`, { body: { itens: [{ productId: pastel, qtdMilesimos: 2000, obs: "bem frito", precoCent: 1 }, { productId: suco, qtdMilesimos: 1000 }] } });
ok(r.status === 200 && r.json.totalCent === 2550 && r.json.itens[0].obs === "bem frito" && r.json.itens[0].user_nome === "Gina", `2 pastéis + 1 suco = R$ 25,50 com observação (${r.json.totalCent})`);

// Garçom (operador) lança e só tira o que ele lançou
const W = client();
await W("/auth/login", { body: { email: `gina${sfx}@cmd.test`, senha: "senha1234" } });
ok((await W("/auth/pin", { body: { userId: garcomId, pin: "4321" } })).status === 200, "garçom entra com o PIN");
r = await W(`/comandas/${c12}/itens`, { body: { itens: [{ productId: suco, qtdMilesimos: 1000 }] } });
ok(r.json.totalCent === 3300 && r.json.itens[2].user_nome === "Gabi Garçom", "garçom lança outro suco (R$ 33,00)");
ok((await W(`/comandas/${c12}/itens/1`, { method: "DELETE" })).status === 403, "garçom não tira item lançado por outra pessoa");
r = await W(`/comandas/${c12}/itens/3`, { method: "DELETE" });
ok(r.status === 200 && r.json.totalCent === 2550 && r.json.itens[2].cancelado_por === "Gabi Garçom", "garçom tira o próprio item (fica riscado, com quem tirou)");
ok((await W(`/comandas/${c12}/cancelar`, { body: { motivo: "teste" } })).status === 403, "só o gerente cancela a comanda inteira");

// Mudar de mesa
const c5 = (await G("/comandas", { body: { numero: 5 } })).json.id;
ok((await G(`/comandas/${c5}`, { method: "PUT", body: { numero: 12 } })).status === 409, "não muda para um número já aberto");
r = await G(`/comandas/${c5}`, { method: "PUT", body: { numero: 7, nome: "Balcão" } });
ok(r.json.numero === 7 && r.json.nome === "Balcão", "comanda 5 virou 7 (Balcão)");
r = await G("/comandas");
ok(r.json.comandas.length === 2 && r.json.comandas[1].numero === 12 && r.json.comandas[1].total_cent === 2550 && r.json.comandas[1].itens === 2, "lista das abertas com total e itens");

// Caixa: carrega pelo número
ok((await G("/comandas/caixa", { body: { numero: 99 } })).status === 404, "comanda que não está aberta: 404");
ok((await G("/comandas/caixa", { body: { numero: 7 } })).status === 409, "comanda sem itens não vai ao caixa");
r = await G("/comandas/caixa", { body: { numero: 12 } });
ok(r.status === 200 && r.json.status === "NO_CAIXA" && r.json.itens.filter((i) => !i.cancelado_em).length === 2, "caixa carrega a comanda 12");
ok((await W(`/comandas/${c12}/itens`, { body: { itens: [{ productId: suco, qtdMilesimos: 1000 }] } })).status === 409, "no caixa, a comanda não recebe itens");
await G(`/comandas/${c12}/reabrir`, { method: "POST" });
ok((await G(`/comandas/${c12}`)).json.status === "ABERTA", "caixa devolveu (Esc): volta a receber itens");
await G("/comandas/caixa", { body: { numero: 12 } });

// Fecha com a venda (mesmo fluxo da fila do caixa)
await G("/caixa/abrir", { body: { fundoCent: 0 } });
const vendaId = crypto.randomUUID();
const venda = {
	id: vendaId, tipo: "GERENCIAL", criadoEm: new Date().toISOString(), customerDoc: null, descontoCent: 0, pediuNota: false, comandaId: c12,
	itens: [{ productId: pastel, qtdMilesimos: 2000, precoCent: 900, descontoCent: 0 }, { productId: suco, qtdMilesimos: 1000, precoCent: 750, descontoCent: 0 }],
	pagamentos: [{ forma: "PIX", valorCent: 2550, trocoCent: 0 }],
};
r = await G("/sales/sync", { body: { sales: [venda] } });
ok(r.json.result[0].ok, "venda da comanda registrada");
r = await G(`/comandas/${c12}`);
ok(r.json.status === "FECHADA" && r.json.sale_id === vendaId, "comanda fechada e ligada à venda");
ok((await G("/sales/sync", { body: { sales: [venda] } })).json.result[0].ok && (await G("/caixa")).json.caixa.qtdVendas === 1, "reenvio da fila não duplica a venda");
ok(!(await G("/comandas")).json.comandas.some((c) => c.id === c12), "fechada sai da lista");
ok((await G("/comandas", { body: { numero: 12 } })).status === 201, "número 12 livre para o próximo cliente");

// Cancelar (gerente)
ok((await G(`/comandas/${c5}/cancelar`, { body: { motivo: "x" } })).status === 400, "cancelar exige motivo");
ok((await G(`/comandas/${c5}/cancelar`, { body: { motivo: "Aberta por engano" } })).status === 200 && (await G(`/comandas/${c5}`)).json.status === "CANCELADA", "gerente cancela a comanda");

// Outra loja não enxerga
const M = client();
await M("/auth/signup", { body: { cnpj: `93234568${sfx}`, razaoSocial: "Outro Bar Ltda", uf: "SP", nome: "Max", email: `max${sfx}@cmd.test`, senha: "senha1234", pin: "1234" } });
await M("/tenant/modulos/comandas/experimentar", { method: "POST" });
ok((await M(`/comandas/${c12}`)).status === 404 && (await M("/comandas")).json.comandas.length === 0, "outra loja não vê as comandas");
ok((await M("/comandas", { body: { numero: 12 } })).status === 201, "cada loja tem a sua numeração");
const c1M = (await M("/comandas", { body: { numero: 1 } })).json.id;
ok((await M(`/comandas/${c1M}/itens`, { body: { itens: [{ productId: pastel, qtdMilesimos: 1000 }] } })).status === 400, "não lança produto de outra loja");

// Sem internet: o caixa recebe pela cópia guardada no aparelho
const c20 = (await G("/comandas", { body: { numero: 20 } })).json.id;
await G(`/comandas/${c20}/itens`, { body: { itens: [{ productId: pastel, qtdMilesimos: 1000 }] } });
r = await G("/comandas/copia");
const copia1 = r.json;
ok(r.status === 200 && copia1.comandas.find((c) => c.numero === 20)?.itens.length === 1 && copia1.agora, "cópia das comandas abertas com os itens (para o caixa sem internet)");
const vendaOff = (id, cmd, copiaEm, valor) => ({
	id, tipo: "GERENCIAL", criadoEm: new Date().toISOString(), customerDoc: null, descontoCent: 0, pediuNota: false, comandaId: cmd, comandaCopiaEm: copiaEm,
	itens: [{ productId: pastel, qtdMilesimos: 1000, precoCent: 900, descontoCent: 0 }], pagamentos: [{ forma: "DINHEIRO", valorCent: valor, trocoCent: 0 }],
});
ok((await G("/sales/sync", { body: { sales: [vendaOff(crypto.randomUUID(), c20, copia1.agora, 900)] } })).json.result[0].ok && (await G(`/comandas/${c20}`)).json.status === "FECHADA", "paga pela cópia, sem nada novo: comanda fechada quando a internet volta");

const c21 = (await G("/comandas", { body: { numero: 21 } })).json.id;
await G(`/comandas/${c21}/itens`, { body: { itens: [{ productId: pastel, qtdMilesimos: 1000 }] } });
const copia2 = (await G("/comandas/copia")).json;
await new Promise((res) => setTimeout(res, 20));
await W(`/comandas/${c21}/itens`, { body: { itens: [{ productId: suco, qtdMilesimos: 1000 }] } }); // garçom lançou depois da cópia
ok((await G("/sales/sync", { body: { sales: [vendaOff(crypto.randomUUID(), c21, copia2.agora, 900)] } })).json.result[0].ok, "venda pela cópia registrada");
r = await G(`/comandas/${c21}`);
ok(r.json.status === "ABERTA" && r.json.totalCent === 750 && r.json.itens.find((i) => i.descricao === "Pastel de carne")?.cancelado_por === "Pago no caixa sem internet",
	`lançado depois da cópia: a comanda continua aberta só com o suco para cobrar (${r.json.status} ${r.json.totalCent})`);
