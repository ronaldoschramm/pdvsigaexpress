// Ponta a ponta da grade de tamanho e cor contra o dev server local (npm run dev).
// Rodar: node tests/e2e-grade.mjs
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
const ean = `789${sfx}0001`.slice(0, 13);
let r;

const G = client();
await G("/auth/signup", { body: { cnpj: `96234567${sfx}`, razaoSocial: "Boutique Grade Ltda", uf: "SP", nome: "Gil", email: `gil${sfx}@grade.test`, senha: "senha1234", pin: "1234" } });
const produtos = async () => (await G("/products")).json.products;
const estoque = async (id) => (await G("/estoque")).json.produtos.find((p) => p.id === id)?.estoque_milesimos;

ok((await G("/products/grade", { body: { nome: "Sem nada", precoCent: 100, ncm: "61091000" } })).status === 400, "grade sem tamanho nem cor recusada");

r = await G("/products/grade", {
	body: {
		nome: "Camiseta lisa", codigoBase: "500", precoCent: 4990, ncm: "61091000", favorito: true,
		tamanhos: ["P", "M", "G", "p"], cores: ["Branca", "Preta"],
		variantes: [{ tam: "P", cor: "Branca", ean }, { tam: "M", cor: "Preta", estoqueInicialMilesimos: 5000 }],
	},
});
const gradeId = r.json?.gradeId;
ok(r.status === 201 && r.json.criadas === 6, `3 tamanhos × 2 cores = 6 produtos (tamanho repetido ignorado) (${JSON.stringify(r.json)})`);
let vs = (await produtos()).filter((p) => p.grade_id === gradeId);
const achar = (t, c) => vs.find((p) => p.grade_tam === t && p.grade_cor === c);
ok(vs.length === 6 && achar("P", "Branca").descricao === "Camiseta lisa P Branca" && achar("P", "Branca").ean === ean, "cada combinação tem descrição completa; EAN só no P Branca");
ok(vs.map((v) => v.codigo).sort().join() === "500-1,500-2,500-3,500-4,500-5,500-6", "códigos 500-1 a 500-6");
ok(vs.every((v) => v.preco_cent === 4990 && v.favorito === 1 && v.grade_nome === "Camiseta lisa"), "preço, favorito e nome do modelo em todas");
ok(achar("G", "Preta").grade_ordem > achar("P", "Branca").grade_ordem, "ordem guarda tamanho e cor");
const mPreta = achar("M", "Preta").id;
ok((await estoque(mPreta)) === 5000 && (await estoque(achar("P", "Preta").id)) == null, "estoque só onde foi informado");

ok((await G("/products/grade", { body: { nome: "Outra", precoCent: 100, ncm: "61091000", tamanhos: ["U"], variantes: [{ tam: "U", ean }] } })).status === 409, "EAN repetido recusado");

// Acrescentar tamanho
r = await G(`/products/grade/${gradeId}/variantes`, { body: { tamanhos: ["GG", "m"] } });
ok(r.json?.criadas === 2, "GG acrescentado nas 2 cores (M já existia)");
vs = (await produtos()).filter((p) => p.grade_id === gradeId);
ok(vs.length === 8 && achar("GG", "Preta").codigo === "500-8" && Math.floor(achar("GG", "Preta").grade_ordem / 1000) === 3, "GG vem depois do G, código continua a sequência");

// Editar o modelo
const gg = achar("GG", "Branca");
r = await G(`/products/grade/${gradeId}`, {
	method: "PUT",
	body: { nome: "Camiseta algodão", ncm: "61091000", favorito: false, precoCent: 5990, variantes: [{ id: gg.id, precoCent: 1, ativo: false }] },
});
ok(r.status === 200, "grade editada");
vs = (await produtos()).filter((p) => p.grade_id === gradeId);
ok(achar("M", "Preta").descricao === "Camiseta algodão M Preta" && vs.every((v) => v.preco_cent === 5990 && !v.favorito), "nome e preço novos em todas");
ok(achar("GG", "Branca").ativo === 0, "GG Branca excluída");
r = await G(`/products/grade/${gradeId}`, { method: "PUT", body: { nome: "Camiseta algodão", ncm: "61091000", variantes: [{ id: achar("GG", "Preta").id, precoCent: 6990 }] } });
vs = (await produtos()).filter((p) => p.grade_id === gradeId);
ok(achar("GG", "Preta").preco_cent === 6990 && achar("P", "Preta").preco_cent === 5990, "preço de uma combinação só");
r = await G(`/products/grade/${gradeId}/variantes`, { body: { cores: ["Branca"] } });
vs = (await produtos()).filter((p) => p.grade_id === gradeId);
ok(r.json.criadas === 0 && achar("GG", "Branca").ativo === 1, "acrescentar de novo traz de volta a combinação excluída");

// Venda de uma combinação baixa o estoque dela
const id = crypto.randomUUID();
r = await G("/sales/sync", { body: { sales: [{ id, tipo: "GERENCIAL", criadoEm: new Date().toISOString(), itens: [{ productId: mPreta, qtdMilesimos: 1000, precoCent: 5990 }], pagamentos: [{ forma: "DINHEIRO", valorCent: 5990 }] }] } });
ok(r.json.result[0].ok && (await estoque(mPreta)) === 4000, "venda da M Preta: estoque 5 → 4");
r = await G(`/sales/${id}`);
ok(r.json.itens[0].descricao === "Camiseta algodão M Preta", "cupom/NFC-e sai com tamanho e cor");

// Só cores
r = await G("/products/grade", { body: { nome: "Caneca", precoCent: 2500, ncm: "69120000", cores: ["Azul", "Vermelha"] } });
vs = (await produtos()).filter((p) => p.grade_id === r.json.gradeId);
ok(vs.length === 2 && vs.every((v) => v.grade_tam === null) && vs.some((v) => v.descricao === "Caneca Azul") && vs.every((v) => v.codigo === null), "grade só de cores, sem código interno");

// Permissões e isolamento
const opId = (await G("/users", { body: { nome: "Olga", pin: "4321" } })).json.id;
const O = client();
await O("/auth/login", { body: { email: `gil${sfx}@grade.test`, senha: "senha1234" } });
await O("/auth/pin", { body: { userId: opId, pin: "4321" } });
ok((await O("/products/grade", { body: { nome: "X", precoCent: 1, ncm: "61091000", tamanhos: ["U"] } })).status === 403, "operador não cadastra grade");
const X = client();
await X("/auth/signup", { body: { cnpj: `97234567${sfx}`, razaoSocial: "Outra Ltda", uf: "SP", nome: "Xan", email: `xan${sfx}@grade.test`, senha: "senha1234", pin: "1234" } });
ok((await X(`/products/grade/${gradeId}/variantes`, { body: { tamanhos: ["XG"] } })).status === 404, "outra loja não mexe na grade");
r = await X(`/products/grade/${gradeId}`, { method: "PUT", body: { nome: "Hack", ncm: "61091000" } });
ok(r.status === 404, "outra loja não edita a grade");

// Estoque e relatório agrupados por modelo
{
	const hoje = new Date(Date.now() - 3 * 3600e3).toISOString().slice(0, 10);
	const ggPreta = (await produtos()).find((p) => p.grade_id === gradeId && p.grade_tam === "GG" && p.grade_cor === "Preta");
	const id2 = crypto.randomUUID();
	r = await G("/sales/sync", { body: { sales: [{ id: id2, tipo: "GERENCIAL", criadoEm: new Date().toISOString(), itens: [{ productId: ggPreta.id, qtdMilesimos: 2000, precoCent: 6990 }], pagamentos: [{ forma: "DINHEIRO", valorCent: 13980 }] }] } });
	ok(r.json.result[0].ok, "vende 2 GG Preta");
	const est = (await G("/estoque")).json.produtos.filter((p) => p.grade_id === gradeId);
	ok(est.length === 8 && est.every((p) => p.grade_nome === "Camiseta algodão" && "grade_ordem" in p), "estoque traz tamanho/cor de cada combinação");
	r = await G(`/relatorios?de=${hoje}&ate=${hoje}`);
	const linha = r.json.produtos.filter((p) => p.grade_id === gradeId);
	ok(linha.length === 1 && linha[0].descricao === "Camiseta algodão" && linha[0].qtd_milesimos === 3000 && linha[0].total === 5990 + 13980, `mais vendidos soma o modelo (${JSON.stringify(linha)})`);
	const gv = r.json.gradeVendas.filter((x) => x.grade_id === gradeId);
	ok(gv.length === 2 && gv.find((x) => x.tam === "GG" && x.cor === "Preta")?.qtd_milesimos === 2000, "vendas por tamanho/cor para a tabela");
}
