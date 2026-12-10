// Filiais, Fase 2: cadastro de produtos compartilhado (opcional, loja por loja). Rodar com o dev server: node tests/e2e-grupo-cadastro.mjs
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
const prods = async (X) => (await X("/products")).json.products;
const achar = (lista, f) => lista.find(f);

// Matriz com 2 produtos
const M = client();
await M("/auth/signup", { body: { cnpj: `71234567${sfx}`, razaoSocial: "Rede Cad Matriz Ltda", nomeFantasia: "Cad Centro", uf: "SP", nome: "Dono", email: `dono${sfx}@cad.test`, senha: "senha1234", pin: "1234" } });
const matrizId = (await M("/auth/me")).json.tenant.id;
await M("/grupo", { body: { nome: "Rede Cad" } });
const A = (await M("/products", { body: { descricao: "Arroz 5 kg", ean: "7896006716112", precoCent: 2899, ncm: "10063021" } })).json.id;
const B = (await M("/products", { body: { descricao: "Feijão 1 kg", codigo: "FJ1", precoCent: 899, ncm: "07133319" } })).json.id;

// Filial nova (vazia) e loja que já existia (com o arroz e um produto só dela)
const f1 = (await M("/grupo/filial", { body: { cnpj: `72234567${sfx}`, razaoSocial: "Cad Bairro Ltda", nomeFantasia: "Cad Bairro", uf: "SP" } })).json.tenantId;
const L = client();
await L("/auth/signup", { body: { cnpj: `73234567${sfx}`, razaoSocial: "Cad Praia Ltda", nomeFantasia: "Cad Praia", uf: "SP", nome: "Lia", email: `lia${sfx}@cad.test`, senha: "senha1234", pin: "1234" } });
const arrozL = (await L("/products", { body: { descricao: "ARROZ TIPO 1 5KG", ean: "7896006716112", precoCent: 2700, ncm: "10063021" } })).json.id;
await L(`/estoque/${arrozL}/entrada`, { body: { qtdMilesimos: 10000 } });
const proprioL = (await L("/products", { body: { descricao: "Sorvete da casa", codigo: "SV1", precoCent: 1500, ncm: "21050010" } })).json.id;
const codigo = (await M("/grupo/convite", { method: "POST" })).json.codigo;
await L("/grupo/aceitar", { body: { codigo } });
const f2 = (await L("/auth/me")).json.tenant.id;

let g = (await M("/grupo")).json;
ok(g.lojas.every((l) => l.cadastro_modo === "PROPRIO"), "toda loja começa com cadastro próprio");
ok((await L("/auth/me")).json.cadastroModo === "PROPRIO", "/auth/me traz o modo do cadastro");
ok((await L(`/grupo/lojas/${f2}/cadastro`, { method: "PUT", body: { modo: "RECEBE" } })).status === 403, "só o dono muda o modo de uma loja");
ok((await M(`/grupo/lojas/${matrizId}/cadastro`, { method: "PUT", body: { modo: "RECEBE" } })).status === 409, "a matriz não recebe de si mesma");

// Liga: filial nova recebe tudo; a loja da praia fica no misto
let r = await M(`/grupo/lojas/${f1}/cadastro`, { method: "PUT", body: { modo: "RECEBE" } });
ok(r.status === 200 && r.json.envio.criados === 2, "filial nova recebe os 2 produtos da matriz na hora");
r = await M(`/grupo/lojas/${f2}/cadastro`, { method: "PUT", body: { modo: "MISTO" } });
ok(r.status === 200 && r.json.envio.criados === 1 && r.json.envio.atualizados === 1, "loja da praia: o arroz dela é ligado ao da matriz e o feijão é criado");
let pl = await prods(L);
const arroz2 = achar(pl, (p) => p.id === arrozL);
ok(arroz2.descricao === "Arroz 5 kg" && arroz2.preco_cent === 2899 && arroz2.origem_id === A, "o arroz da praia passa a ter descrição e preço da matriz");
const est = (await L("/estoque")).json;
const lin = (est.produtos ?? est.products ?? []).find((p) => p.id === arrozL);
ok(lin && lin.estoque_milesimos === 10000, "o estoque da praia (10) continua o mesmo");
ok(achar(pl, (p) => p.id === proprioL && !p.origem_id && p.ativo), "o produto só da praia continua lá");
g = (await M("/grupo")).json;
ok(g.lojas.find((l) => l.id === f2).produtos_da_matriz === 2 && g.lojas.find((l) => l.id === f2).produtos_proprios === 1, "lista de lojas mostra quantos vêm da matriz e quantos são próprios");

// Dono dentro da filial que só recebe
await M("/grupo/entrar", { body: { tenantId: f1 } });
ok((await M("/auth/me")).json.cadastroModo === "RECEBE", "dentro da filial: modo Recebe da matriz");
let pf = await prods(M);
const A1 = achar(pf, (p) => p.origem_id === A);
ok(A1 && achar(pf, (p) => p.origem_id === B), "a filial vê os produtos da matriz");
ok((await M("/products", { body: { descricao: "Novo", precoCent: 100, ncm: "10063021" } })).status === 409, "filial que só recebe não cria produto");
ok((await M(`/products/${A1.id}`, { method: "PUT", body: { descricao: "Mudado", ean: "7896006716112", precoCent: 1, unidade: "UN", ncm: "10063021" } })).status === 409, "nem altera produto da matriz");
ok((await M(`/products/${A1.id}`, { method: "DELETE" })).status === 409, "nem exclui produto da matriz");
ok((await M(`/estoque/${A1.id}/entrada`, { body: { qtdMilesimos: 5000 } })).status === 200, "mas dá entrada no estoque dela");
ok((await M("/products/importar", { body: { itens: [{ descricao: "Xis", precoCent: 1, unidade: "UN", ncm: "10063021" }] } })).status === 409, "nem importa planilha");
await M("/grupo/entrar", { body: { tenantId: matrizId } });

// Matriz muda o preço: as filiais pegam ao abrir o catálogo
await M(`/products/${A}`, { method: "PUT", body: { descricao: "Arroz 5 kg", ean: "7896006716112", precoCent: 3099, unidade: "UN", ncm: "10063021" } });
pl = await prods(L);
ok(achar(pl, (p) => p.id === arrozL).preco_cent === 3099, "a praia pega o preço novo da matriz ao abrir o catálogo");

// Misto: preço próprio
r = await L(`/products/${arrozL}`, { method: "PUT", body: { descricao: "Tentou mudar", ean: "7896006716112", precoCent: 2999, unidade: "UN", ncm: "10063021" } });
ok(r.status === 200 && r.json.aviso, "no misto, alterar produto da matriz muda só o preço (com aviso)");
pl = await prods(L);
let a2 = achar(pl, (p) => p.id === arrozL);
ok(a2.preco_cent === 2999 && a2.descricao === "Arroz 5 kg" && a2.preco_local === 1, "preço próprio gravado; a descrição continua a da matriz");
await M(`/products/${A}`, { method: "PUT", body: { descricao: "Arroz Tipo 1 5 kg", ean: "7896006716112", precoCent: 3199, unidade: "UN", ncm: "10063021" } });
a2 = achar(await prods(L), (p) => p.id === arrozL);
ok(a2.preco_cent === 2999 && a2.descricao === "Arroz Tipo 1 5 kg", "matriz muda preço e nome: a praia mantém o preço dela e recebe o nome novo");
ok((await L(`/products/${arrozL}/preco-matriz`, { method: "POST" })).status === 200, "volta a usar o preço da matriz");
a2 = achar(await prods(L), (p) => p.id === arrozL);
ok(a2.preco_cent === 3199 && a2.preco_local === 0, "preço da matriz de novo");
ok((await L("/products", { body: { descricao: "Picolé da casa", codigo: "PC1", precoCent: 500, ncm: "21050010" } })).status === 201, "no misto a loja cria produtos só dela");
ok((await L(`/products/${arrozL}`, { method: "DELETE" })).status === 409, "no misto também não exclui produto da matriz");

// Matriz exclui o feijão: sai das filiais
await M(`/products/${B}`, { method: "DELETE" });
ok(achar(await prods(L), (p) => p.origem_id === B).ativo === 0, "produto excluído na matriz sai da praia");
r = await M(`/grupo/lojas/${f1}/enviar`, { method: "POST" });
ok(r.status === 200 && r.json.envio, "enviar agora para a filial");
await M("/grupo/entrar", { body: { tenantId: f1 } });
pf = await prods(M);
ok(achar(pf, (p) => p.origem_id === B).ativo === 0 && achar(pf, (p) => p.origem_id === A).preco_cent === 3199, "filial nova: feijão fora e arroz com o preço novo");
await M("/grupo/entrar", { body: { tenantId: matrizId } });

// Volta para cadastro próprio: a filial passa a editar tudo
await M(`/grupo/lojas/${f1}/cadastro`, { method: "PUT", body: { modo: "PROPRIO" } });
await M("/grupo/entrar", { body: { tenantId: f1 } });
ok((await M(`/products/${A1.id}`, { method: "PUT", body: { descricao: "Arroz da filial", ean: "7896006716112", precoCent: 2500, unidade: "UN", ncm: "10063021" } })).status === 200, "de volta ao cadastro próprio, a filial altera o produto");
ok((await M("/products", { body: { descricao: "Produto da filial", precoCent: 100, ncm: "10063021" } })).status === 201, "e cria produtos");
await M("/grupo/entrar", { body: { tenantId: matrizId } });
await M(`/products/${A}`, { method: "PUT", body: { descricao: "Arroz Tipo 1 5 kg", ean: "7896006716112", precoCent: 3299, unidade: "UN", ncm: "10063021" } });
await M("/grupo/entrar", { body: { tenantId: f1 } });
ok(achar(await prods(M), (p) => p.id === A1.id).preco_cent === 2500, "com cadastro próprio a matriz não mexe mais no produto da filial");
