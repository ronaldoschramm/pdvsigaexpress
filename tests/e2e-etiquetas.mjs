// Etiquetas: o servidor marca quando o produto entrou ou o preço mudou (filtro "preço novo ou alterado desde"). Rodar com o dev server.
const BASE = process.env.BASE ?? "http://localhost:5173/api";
const ok = (c, m) => { if (!c) { console.error("FALHOU:", m); process.exitCode = 1; } else console.log("ok -", m); };
let cookie = "";
const G = async (path, { method, body } = {}) => {
	if (path === "/auth/signup") body = { aceiteTermos: true, ...body };
	const r = await fetch(BASE + path, { method: method ?? (body ? "POST" : "GET"), headers: { ...(body ? { "content-type": "application/json" } : {}), ...(cookie ? { cookie } : {}) }, body: body ? JSON.stringify(body) : undefined });
	const sc = r.headers.get("set-cookie");
	if (sc) cookie = sc.split(";")[0];
	return { status: r.status, json: await r.json().catch(() => null) };
};
const espera = (ms) => new Promise((r) => setTimeout(r, ms));
const sfx = Date.now().toString().slice(-6);
await G("/auth/signup", { body: { cnpj: `77234567${sfx}`, razaoSocial: "Loja Etiqueta Ltda", uf: "SP", nome: "Eti", email: `eti${sfx}@etq.test`, senha: "senha1234", pin: "1234" } });
const id = (await G("/products", { body: { descricao: "Feijão 1 kg", codigo: "10", precoCent: 899, ncm: "07133319" } })).json.id;
const prod = async () => (await G("/products")).json.products.find((p) => p.id === id);
const p1 = await prod();
ok(!!p1.preco_alterado_em, "produto novo já sai marcado (entra no \"preço novo ou alterado\")");
await espera(30);
await G(`/products/${id}`, { method: "PUT", body: { codigo: "10", descricao: "Feijão carioca 1 kg", precoCent: 899, unidade: "UN", ncm: "07133319" } });
const p2 = await prod();
ok(p2.descricao === "Feijão carioca 1 kg" && p2.preco_alterado_em === p1.preco_alterado_em, "mudar só a descrição não marca preço alterado");
await espera(30);
await G(`/products/${id}`, { method: "PUT", body: { codigo: "10", descricao: "Feijão carioca 1 kg", precoCent: 949, unidade: "UN", ncm: "07133319" } });
const p3 = await prod();
ok(p3.preco_cent === 949 && p3.preco_alterado_em > p1.preco_alterado_em, "mudar o preço marca a hora da mudança");
await G("/products/importar", { body: { itens: [{ codigo: "10", descricao: "Feijão carioca 1 kg", precoCent: 979, unidade: "UN", ncm: "07133319" }] } });
const p4 = await prod();
ok(p4.preco_cent === 979 && p4.preco_alterado_em > p3.preco_alterado_em, "preço mudado pela planilha também marca");

if (process.exitCode) console.log("\nHOUVE FALHAS");
else console.log("\ntodos os testes de etiquetas passaram");
