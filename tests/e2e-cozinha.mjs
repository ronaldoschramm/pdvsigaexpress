// Mesas e comandas: tela da cozinha (aparelho por código, pedidos, pronto, entregue, relatório). Rodar com o dev server.
const BASE = process.env.BASE ?? "http://localhost:5173/api";
const ok = (c, m) => { if (!c) { console.error("FALHOU:", m); process.exitCode = 1; } else console.log("ok -", m); };
function client(ip) {
	let cookies = {};
	return async (path, { method, body } = {}) => {
		if (path === "/auth/signup" && body) body = { aceiteTermos: true, ...body };
		const ck = Object.entries(cookies).map(([k, v]) => `${k}=${v}`).join("; ");
		const r = await fetch(BASE + path, { method: method ?? (body ? "POST" : "GET"), headers: { ...(body ? { "content-type": "application/json" } : {}), ...(ck ? { cookie: ck } : {}), ...(ip ? { "CF-Connecting-IP": ip } : {}) }, body: body ? JSON.stringify(body) : undefined });
		for (const sc of r.headers.getSetCookie?.() ?? []) { const [kv] = sc.split(";"); const [k, v] = kv.split("="); if (v) cookies[k] = v; else delete cookies[k]; }
		return { status: r.status, json: await r.json().catch(() => null) };
	};
}
const sfx = Date.now().toString().slice(-6);
const hoje = new Date(Date.now() - 3 * 3600e3).toISOString().slice(0, 10);
let r;
const G = client();
await G("/auth/signup", { body: { cnpj: `97234567${sfx}`, razaoSocial: "Bar da Cozinha Ltda", uf: "SP", nome: "Gina", email: `coz${sfx}@coz.test`, senha: "senha1234", pin: "1234" } });
ok((await G("/cozinha/config")).status === 404, "sem o adicional, a cozinha nem existe");
await G("/tenant/modulos/comandas/experimentar", { method: "POST" });
const lanche = (await G("/products", { body: { descricao: "X-salada", codigo: "1", precoCent: 2500, ncm: "16025000" } })).json.id;
const chope = (await G("/products", { body: { descricao: "Chope", codigo: "2", precoCent: 1200, ncm: "22030000" } })).json.id;
const lata = (await G("/products", { body: { descricao: "Refri lata", codigo: "3", precoCent: 600, ncm: "22021000" } })).json.id;
const garcomId = (await G("/users", { body: { nome: "Gabi Garçom", pin: "4321" } })).json.id;
const W = client();
await W("/auth/login", { body: { email: `coz${sfx}@coz.test`, senha: "senha1234" } });
await W("/auth/pin", { body: { userId: garcomId, pin: "4321" } });

// Gerente configura
ok((await W("/cozinha/config")).status === 403, "garçom não mexe na tela da cozinha");
r = await G("/cozinha/config");
ok(r.json.amareloMin === 10 && r.json.vermelhoMin === 20 && r.json.aparelhos.length === 0, "padrão: 10 e 20 minutos, nenhum aparelho");
ok((await G("/cozinha/produtos", { method: "PUT", body: { ids: [lanche], preparo: "COZINHA" } })).json.alterados === 1, "X-salada vai para a cozinha");
await G("/cozinha/produtos", { method: "PUT", body: { ids: [chope], preparo: "BAR" } });
ok((await G("/cozinha/config", { method: "PUT", body: { amareloMin: 20, vermelhoMin: 10 } })).status === 400, "vermelho antes do amarelo é recusado");

// Aparelhos por código
const K = client("10.0.0.1"), B = client("10.0.0.2"), X = client("10.0.0.3");
ok((await K("/cozinha-tela/pedidos")).status === 401, "aparelho sem código não vê nada");
const cod = (await G("/cozinha/codigo", { body: { nome: "TV da cozinha", setor: "COZINHA" } })).json.codigo;
ok(/^\d{6}$/.test(cod), "código de 6 dígitos");
r = await K("/cozinha-tela/parear", { body: { codigo: cod } });
ok(r.status === 200 && r.json.setor === "COZINHA", "TV da cozinha ligada");
ok((await X("/cozinha-tela/parear", { body: { codigo: cod } })).status === 400, "o código vale uma vez só");
const codBar = (await G("/cozinha/codigo", { body: { nome: "Tablet do bar", setor: "BAR" } })).json.codigo;
await B("/cozinha-tela/parear", { body: { codigo: codBar } });
ok((await G("/cozinha/config")).json.aparelhos.length === 2, "os dois aparelhos aparecem para o gerente");
ok((await K("/products")).status === 401 && (await K("/sales")).status === 401, "o aparelho não vê produtos nem vendas");
const T = client("10.9.9.9");
let trava = 0;
for (let i = 0; i < 11; i++) trava = (await T("/cozinha-tela/parear", { body: { codigo: "000000" } })).status;
ok(trava === 429, "10 códigos errados travam por 10 minutos");
const usuarios = (await G("/users")).json;
ok(!JSON.stringify(usuarios).includes("TV da cozinha"), "aparelho não conta como usuário");

// Pedido
const c12 = (await G("/comandas", { body: { numero: 12, nome: "Mesa 12" } })).json.id;
await W(`/comandas/${c12}/itens`, { body: { itens: [{ productId: lanche, qtdMilesimos: 2000, obs: "sem cebola" }, { productId: chope, qtdMilesimos: 1000 }, { productId: lata, qtdMilesimos: 1000 }] } });
r = await K("/cozinha-tela/pedidos");
ok(r.json.pendentes.length === 1 && r.json.pendentes[0].itens.length === 1 && r.json.pendentes[0].itens[0].obs === "sem cebola" && r.json.pendentes[0].garcom === "Gabi Garçom", "cozinha vê só o X-salada, com a observação e o garçom");
ok(!JSON.stringify(r.json).includes("preco") && !JSON.stringify(r.json).includes("2500"), "a tela não mostra valores");
const bar = (await B("/cozinha-tela/pedidos")).json;
ok(bar.pendentes.length === 1 && bar.pendentes[0].itens[0].descricao === "Chope", "bar vê só o chope; refri lata não vai para tela nenhuma");
await W(`/comandas/${c12}/itens`, { body: { itens: [{ productId: lanche, qtdMilesimos: 1000 }] } });
r = await K("/cozinha-tela/pedidos");
ok(r.json.pendentes.length === 2, "pedido feito depois vira outro cartão");
const [primeiro, segundo] = r.json.pendentes;

// Pronto
ok((await B("/cozinha-tela/pronto", { body: { comandaId: c12, seqs: [1] } })).status === 200 && (await K("/cozinha-tela/pedidos")).json.pendentes.length === 2, "o bar não marca item da cozinha");
await K("/cozinha-tela/pronto", { body: { comandaId: c12, seqs: primeiro.itens.map((i) => i.seq) } });
r = await K("/cozinha-tela/pedidos");
ok(r.json.pendentes.length === 1 && r.json.prontos.length === 1, "tudo pronto: o cartão vai para Prontos");
r = (await G("/comandas")).json.comandas.find((x) => x.id === c12);
ok(r.prontos === 1, "a lista de comandas mostra PRONTO: 1");
r = await G(`/comandas/${c12}`);
ok(r.json.itens[0].pronto_em && !r.json.itens[3].pronto_em, "na comanda: X-salada pronto, o segundo ainda na cozinha");
await K("/cozinha-tela/pronto", { body: { comandaId: c12, seqs: primeiro.itens.map((i) => i.seq), desfazer: true } });
ok((await K("/cozinha-tela/pedidos")).json.pendentes.length === 2, "desfazer volta para a fila");
await K("/cozinha-tela/pronto", { body: { comandaId: c12, seqs: [1] } });

// Garçom leva
r = await W(`/comandas/${c12}/entregue`, { method: "POST", body: {} });
ok(r.json.itens[0].entregue_em && (await G("/comandas")).json.comandas.find((x) => x.id === c12).prontos === 0, "garçom levou: some o PRONTO");

// Cancelado
await G(`/comandas/${c12}/itens/${segundo.itens[0].seq}`, { method: "DELETE" });
r = await K("/cozinha-tela/pedidos");
const canc = r.json.pendentes.find((c) => c.id === segundo.id);
ok(canc && canc.itens[0].canceladoEm, "item tirado aparece como CANCELADO para a cozinha");
await K("/cozinha-tela/pronto", { body: { comandaId: c12, seqs: [segundo.itens[0].seq] } });
ok((await K("/cozinha-tela/pedidos")).json.pendentes.length === 0, "\"OK, visto\" tira o cancelado da tela");

// Relatório
r = await G(`/cozinha/relatorio?de=${hoje}&ate=${hoje}`);
ok(r.json.itens === 1 && r.json.pedidos === 1 && r.json.maisDemorados[0].descricao === "X-salada", `relatório de tempo (${JSON.stringify(r.json).slice(0, 120)})`);

// Desligar
const ap = (await G("/cozinha/config")).json.aparelhos.find((a) => a.nome === "TV da cozinha");
await G(`/cozinha/aparelhos/${ap.id}`, { method: "DELETE" });
r = await K("/cozinha-tela/pedidos");
ok(r.status === 401 && /desligado/.test(r.json.erro), "gerente desliga o aparelho: ele para na hora");
ok((await B("/cozinha-tela/pedidos")).status === 200, "o outro aparelho continua");

if (process.exitCode) console.log("\nHOUVE FALHAS");
else console.log("\ntodos os testes da tela da cozinha passaram");
