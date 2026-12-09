// Orçamento / pré-venda: montar, enviar, finalizar no caixa (O + número). Rodar com o dev server: node tests/e2e-orcamentos.mjs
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
const dia = (n) => new Date(Date.parse(`${hoje}T12:00:00Z`) + n * 86400e3).toISOString().slice(0, 10);

const G = client();
await G("/auth/signup", { body: { cnpj: `64234567${sfx}`, razaoSocial: "Materiais Orçamento Ltda", uf: "SP", nome: "Gil", email: `gil${sfx}@orc.test`, senha: "senha1234", pin: "1234" } });
const cimento = (await G("/products", { body: { descricao: "Cimento 50 kg", codigo: "10", precoCent: 10000, ncm: "25232910" } })).json.id;
const areia = (await G("/products", { body: { descricao: "Areia média", codigo: "11", precoCent: 2000, unidade: "KG", ncm: "25059000" } })).json.id;
const cli = (await G("/clientes", { body: { nome: "Construtora Alfa", telefone: "11987654321", documento: "12345678909" } })).json;
const opId = (await G("/users", { body: { nome: "Vera Vendedora", pin: "4321" } })).json.id;

// Adicional Orçamentos (R$ 9/mês, 7 dias grátis)
let r = await G("/tenant/modulos");
const oferta = r.json.modulos.find((m) => m.modulo === "ORCAMENTOS");
ok(oferta?.precoCent === 900 && oferta.testeDias === 7 && oferta.nome === "Orçamentos" && !oferta.liberado, "oferta: Orçamentos R$ 9/mês com 7 dias grátis");
ok((await G("/orcamentos")).status === 404 && (await G("/orcamentos/caixa", { body: { numero: 1 } })).status === 404, "sem o adicional, orçamentos nem existem (404)");
ok((await G("/tenant/modulos/orcamentos/experimentar", { method: "POST" })).status === 200 && (await G("/auth/me")).json.modulos.includes("ORCAMENTOS"), "teste grátis libera o menu");

// Gerente monta o orçamento
r = await G("/orcamentos", { body: { customerId: cli.id ?? cli.cliente?.id, descontoCent: 3000, observacao: "Entrega em 3 dias", itens: [{ productId: cimento, qtdMilesimos: 2000 }, { productId: areia, qtdMilesimos: 1500 }] } });
const o1 = r.json;
ok(r.status === 201 && o1.numero === 1 && o1.status === "ABERTO", "orçamento nº 1 criado");
ok(o1.total_cent === 20000 && o1.desconto_cent === 3000 && o1.itens.length === 2 && o1.itens[0].preco_cent === 10000, "total = 230,00 − 30,00 de desconto");
ok(o1.validade === dia(7) && !o1.vencido, "validade padrão: 7 dias");
ok(o1.cliente_nome === "Construtora Alfa" && o1.cliente_telefone === "11987654321" && o1.cliente_doc === "12345678909", "dados do cliente do cadastro");
ok((await G("/orcamentos", { body: { validade: dia(-1), itens: [{ productId: cimento, qtdMilesimos: 1000 }] } })).status === 422, "validade no passado é recusada");
ok((await G("/orcamentos", { body: { itens: [] } })).status === 400 || (await G("/orcamentos", { body: { itens: [] } })).status === 422, "orçamento sem produto é recusado");

// Vendedora (operadora) com limite de 5%
const O = client();
await O("/auth/login", { body: { email: `gil${sfx}@orc.test`, senha: "senha1234" } });
ok((await O("/auth/pin", { body: { userId: opId, pin: "4321" } })).status === 200, "vendedora entra com o PIN");
r = await O("/orcamentos", { body: { clienteNome: "Rui", clienteTelefone: "(11) 91234-5678", descontoCent: 2000, itens: [{ productId: cimento, qtdMilesimos: 1000 }] } });
ok(r.status === 422 && /limite/.test(r.json?.erro ?? JSON.stringify(r.json)), "desconto acima do limite da vendedora é recusado");
r = await O("/orcamentos", { body: { clienteNome: "Rui", clienteTelefone: "(11) 91234-5678", descontoCent: 500, itens: [{ productId: cimento, qtdMilesimos: 1000 }] } });
const o2 = r.json;
ok(r.status === 201 && o2.numero === 2 && o2.vendedor === "Vera Vendedora" && o2.cliente_telefone === "11912345678", "vendedora faz o orçamento nº 2 (cliente avulso)");

// Lista e busca
r = await G("/orcamentos?status=ABERTO");
ok(r.json.orcamentos.length === 2 && r.json.orcamentos[0].numero === 2 && r.json.orcamentos[1].itens_qtd === 2, "lista os abertos, mais novo primeiro");
ok((await G("/orcamentos?status=TODOS&q=areia")).json.orcamentos.map((o) => o.numero).join() === "1", "busca pelo produto");
ok((await G("/orcamentos?status=TODOS&q=2")).json.orcamentos.map((o) => o.numero).join() === "2", "busca pelo número");
ok((await G("/orcamentos?status=TODOS&q=Rui")).json.orcamentos.map((o) => o.numero).join() === "2", "busca pelo cliente");

// Editar e cancelar
r = await G(`/orcamentos/${o1.id}`, { method: "PUT", body: { customerId: o1.customer_id, descontoCent: 3000, observacao: "Entrega em 3 dias", itens: [{ productId: cimento, qtdMilesimos: 3000 }, { productId: areia, qtdMilesimos: 1500 }] } });
ok(r.status === 200 && r.json.total_cent === 30000 && r.json.numero === 1, "editado: 3 sacos de cimento, total 300,00");
r = await G(`/orcamentos/${o2.id}/cancelar`, { method: "POST" });
ok(r.json.status === "CANCELADO", "orçamento 2 cancelado");
ok((await G(`/orcamentos/${o2.id}`, { method: "PUT", body: { itens: [{ productId: cimento, qtdMilesimos: 1000 }] } })).status === 409, "cancelado não se edita");
r = await G("/orcamentos/caixa", { body: { numero: 2 } });
ok(r.status === 409 && /cancelado/.test(JSON.stringify(r.json)), "caixa: orçamento cancelado não abre");
ok((await G("/orcamentos/caixa", { body: { numero: 99 } })).status === 404, "caixa: número que não existe");

// Preço sobe depois do orçamento: dentro da validade vale o do orçamento
r = await G(`/products/${cimento}`, { method: "PUT", body: { descricao: "Cimento 50 kg", codigo: "10", precoCent: 12000, ncm: "25232910" } });
ok(r.status === 200, "preço do cimento sobe para 120,00");
r = await G("/orcamentos/caixa", { body: { numero: 1 } });
ok(r.status === 200 && r.json.itens[0].preco_cent === 10000 && r.json.desconto_cent === 3000 && !r.json.vencido, "caixa: preço e desconto do orçamento valem até a validade");

// Vendedora finaliza no caixa: desconto do orçamento (10%) passa do limite dela (5%), mas foi aprovado
const venda = (orcamentoId) => ({
	id: crypto.randomUUID(), tipo: "GERENCIAL", criadoEm: new Date().toISOString(), descontoCent: 3000, customerId: o1.customer_id, orcamentoId,
	itens: [{ productId: cimento, qtdMilesimos: 3000, precoCent: 10000 }, { productId: areia, qtdMilesimos: 1500, precoCent: 2000 }],
	pagamentos: [{ forma: "DINHEIRO", valorCent: 30000 }],
});
r = await O("/sales/sync", { body: { sales: [venda(null)] } });
ok(r.json.result[0].ok === false && /limite/.test(r.json.result[0].erro), "sem o orçamento, o mesmo desconto passa do limite da vendedora");
const v1 = venda(o1.id);
r = await O("/sales/sync", { body: { sales: [v1] } });
ok(r.json.result[0].ok, "com o orçamento, a venda fecha com o desconto aprovado");
r = await G(`/orcamentos/${o1.id}`);
ok(r.json.status === "VENDIDO" && r.json.sale_id === v1.id, "orçamento 1 marcado como vendido");
r = await G("/orcamentos/caixa", { body: { numero: 1 } });
ok(r.status === 409 && /vendido/.test(JSON.stringify(r.json)), "caixa: orçamento vendido não abre de novo");
const extra = { ...venda(o1.id), id: crypto.randomUUID(), descontoCent: 6000, pagamentos: [{ forma: "DINHEIRO", valorCent: 27000 }] };
r = await O("/sales/sync", { body: { sales: [extra] } });
ok(r.json.result[0].ok === false, "desconto maior que o do orçamento volta a respeitar o limite");

// Venda cancelada: o orçamento volta a ficar em aberto
r = await G(`/sales/${v1.id}/cancelar`, { body: { justificativa: "" } });
ok(r.status === 200, "venda do orçamento cancelada");
r = await G(`/orcamentos/${o1.id}`);
ok(r.json.status === "ABERTO" && !r.json.sale_id, "orçamento volta a ficar em aberto");

// Vencido: caixa usa o preço de hoje e tira o desconto
await G(`/orcamentos/${o1.id}`, { method: "PUT", body: { customerId: o1.customer_id, descontoCent: 3000, validade: dia(-1), itens: [{ productId: cimento, qtdMilesimos: 3000 }, { productId: areia, qtdMilesimos: 1500 }] } });
r = await G("/orcamentos/caixa", { body: { numero: 1 } });
ok(r.json.vencido && r.json.itens[0].preco_cent === 12000 && r.json.desconto_cent === 0 && r.json.total_cent === 39000, "vencido: preço de hoje, sem desconto");
ok((await G("/orcamentos?status=ABERTO")).json.orcamentos.find((o) => o.numero === 1)?.vencido === true, "lista marca o vencido");

// Outra loja
const X = client();
await X("/auth/signup", { body: { cnpj: `65234567${sfx}`, razaoSocial: "Outra Ltda", uf: "SP", nome: "Xu", email: `xu${sfx}@orc.test`, senha: "senha1234", pin: "1234" } });
await X("/tenant/modulos/orcamentos/experimentar", { method: "POST" });
ok((await X(`/orcamentos/${o1.id}`)).status === 404 && (await X("/orcamentos/caixa", { body: { numero: 1 } })).status === 404, "outra loja não enxerga o orçamento");
ok((await X("/orcamentos", { body: { itens: [{ productId: cimento, qtdMilesimos: 1000 }] } })).status === 422, "outra loja não orça produto alheio");

// Loja cancela o adicional: o menu some, os orçamentos ficam guardados
ok((await G("/tenant/modulos/orcamentos/cancelar", { method: "POST" })).status === 200 && (await G("/orcamentos")).status === 404 && !(await G("/auth/me")).json.modulos.includes("ORCAMENTOS"), "cancelou o teste: menu e rotas somem");
