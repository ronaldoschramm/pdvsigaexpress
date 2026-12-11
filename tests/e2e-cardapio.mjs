// Adicional Cardápio digital (Fase 1): rodar com o dev server: node tests/e2e-cardapio.mjs
const RAIZ = process.env.RAIZ ?? "http://localhost:5173";
const BASE = `${RAIZ}/api`;
const ok = (c, m) => { if (!c) { console.error("FALHOU:", m); process.exitCode = 1; } else console.log("ok -", m); };
function client() {
	let cookie = "";
	return async (path, { method, body, raw, tipo } = {}) => {
		if (path === "/auth/signup" && body) body = { aceiteTermos: true, ...body };
		const r = await fetch(BASE + path, {
			method: method ?? (body || raw ? "POST" : "GET"),
			headers: { ...(body ? { "content-type": "application/json" } : raw ? { "content-type": tipo ?? "image/jpeg" } : {}), ...(cookie ? { cookie } : {}) },
			body: raw ?? (body ? JSON.stringify(body) : undefined),
		});
		const sc = r.headers.get("set-cookie");
		if (sc) cookie = sc.split(";")[0];
		return { status: r.status, json: await r.json().catch(() => null) };
	};
}
const pagina = async (slug) => {
	const r = await fetch(`${RAIZ}/c/${slug}`);
	return { status: r.status, html: await r.text(), cache: r.headers.get("cache-control"), tipo: r.headers.get("content-type") };
};
const sfx = Date.now().toString().slice(-6);
const slug = `lanche-teste-${sfx}`;
// JPEG mínimo (cabeçalho válido): o servidor só confere o tipo e o tamanho
const jpeg = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0, 16, 0x4a, 0x46, 0x49, 0x46, 0, 1, 1, 0, 0, 1, 0, 1, 0, 0, 0xff, 0xd9]);

const G = client();
await G("/auth/signup", { body: { cnpj: `61234567${sfx}`, razaoSocial: "Lanchonete Teste Ltda", nomeFantasia: "Lanche do Zé <b>", uf: "SP", nome: "Zé", email: `ze${sfx}@cd.test`, senha: "senha1234", pin: "1234" } });

ok((await G("/cardapio")).status === 404, "sem o adicional, a tela do cardápio não existe");
let m = (await G("/tenant/modulos")).json.modulos.find((x) => x.modulo === "CARDAPIO");
ok(m && m.precoCent === 1900 && m.testeDias === 7 && m.podeTestar, "adicional Cardápio digital à venda: R$ 19, 7 dias grátis");
ok((await G("/tenant/modulos/cardapio/experimentar", { method: "POST" })).status === 200, "liga o teste grátis");
ok((await G("/auth/me")).json.modulos.includes("CARDAPIO"), "/auth/me libera o menu");

const xb = (await G("/products", { body: { descricao: "X-Burger", codigo: "1", precoCent: 2500, ncm: "21069090" } })).json.id;
const xs = (await G("/products", { body: { descricao: "X-Salada", codigo: "2", precoCent: 2700, ncm: "21069090" } })).json.id;
const coca = (await G("/products", { body: { descricao: "Coca lata", codigo: "3", precoCent: 600, ncm: "22021000", estoqueInicialMilesimos: 0 } })).json.id;
const suco = (await G("/products", { body: { descricao: "Suco natural", codigo: "4", precoCent: 900, ncm: "20098990", estoqueInicialMilesimos: 5000 } })).json.id;
await G("/products", { body: { descricao: "Carvão (uso interno)", codigo: "5", precoCent: 3000, ncm: "44029000" } });

let r = await G("/cardapio");
ok(r.status === 200 && r.json.ativo === false && r.json.slug === null && r.json.sugestao === "lanche-do-ze-b", "começa desligado, com endereço sugerido pelo nome");
ok(r.json.produtos.length === 5 && r.json.produtos.every((p) => !p.cardapio), "todos os produtos começam fora do cardápio");

ok((await G("/cardapio", { method: "PUT", body: { ativo: true, slug: "Ab", cfg: {} } })).status === 409, "endereço curto demais é recusado");
ok((await G("/cardapio", { method: "PUT", body: { ativo: true, slug: "admin", cfg: {} } })).status === 409, "endereço reservado é recusado");
const horarios = [null, ...Array.from({ length: 6 }, () => ({ abre: "00:00", fecha: "23:59" }))];
const cfg = { categorias: ["Lanches", "Bebidas"], whatsapp: "(11) 98888-7777", pedirWhats: true, instagram: "@lanchedoze", esgotado: "MOSTRAR", aviso: "Entregamos no bairro", cor: "#dc2626", horarios };
ok((await G("/cardapio", { method: "PUT", body: { ativo: false, slug, cfg } })).status === 200, "salva desligado");
ok((await pagina(slug)).status === 404, "desligado: a página não abre");

ok((await G("/cardapio/produtos", { method: "PUT", body: { itens: [
	{ id: xb, cardapio: true, categoria: "Lanches", descricaoCardapio: "Pão, carne 180 g & queijo" },
	{ id: xs, cardapio: true, categoria: "Lanches" },
	{ id: coca, cardapio: true, categoria: "Bebidas" },
	{ id: suco, cardapio: true, categoria: "Bebidas" },
] } })).status === 200, "marca 4 produtos com categoria e descrição");
r = await G(`/cardapio/produtos/${xb}/foto`, { method: "PUT", raw: jpeg });
ok(r.status === 200 && r.json.versao, "foto do X-Burger enviada");
ok((await G(`/cardapio/produtos/${xb}/foto`, { method: "PUT", raw: new Uint8Array([1, 2, 3, 4, 5]), tipo: "application/octet-stream" })).status === 415, "arquivo que não é imagem é recusado");
ok((await G(`/cardapio/produtos/${xb}/foto`, { method: "PUT", raw: new Uint8Array(500 * 1024).fill(0xff) })).status === 413, "foto maior que 400 KB é recusada");
const versao = r.json.versao;
await G("/promocoes", { body: { nome: "Burger em oferta", tipo: "PRECO", produtos: [xb], precoCent: 1990 } });
await G("/promocoes", { body: { nome: "Leve 2", tipo: "LEVE_PAGUE", produtos: [suco], leve: 2, pague: 1 } });
await G("/promocoes", { body: { nome: "5% no Pix", tipo: "PAGAMENTO", pctBp: 500, formas: ["PIX"] } });

ok((await G("/cardapio", { method: "PUT", body: { ativo: true, slug, cfg } })).status === 200, "liga o cardápio");
let p = await pagina(slug);
ok(p.status === 200 && /text\/html/.test(p.tipo) && /max-age=60/.test(p.cache), "página pública abre sem login (cache de 1 minuto)");
ok(p.html.includes("Lanche do Zé &lt;b&gt;") && !p.html.includes("Zé <b>"), "nome da loja escapado (sem HTML injetado)");
ok(p.html.indexOf(">Lanches</h2>") < p.html.indexOf(">Bebidas</h2>") && p.html.indexOf(">Lanches</h2>") > 0, "categorias na ordem escolhida (Lanches antes de Bebidas)");
ok(p.html.includes("Pão, carne 180 g &amp; queijo"), "descrição do item");
ok(/<s>R\$\s?25,00<\/s> <b class="promo">R\$\s?19,90<\/b>/.test(p.html), "promoção de preço: de R$ 25,00 por R$ 19,90");
ok(p.html.includes("leve 2, pague 1"), "leve e pague aparece no suco");
ok(p.html.includes("Promoção: 5% no Pix"), "desconto no Pix aparece no topo");
ok(/Coca lata[\s\S]{0,200}Esgotado/.test(p.html), "Coca sem estoque aparece como esgotado");
ok(!p.html.includes("Carvão"), "produto fora do cardápio não aparece");
ok(p.html.includes(`/api/publico/cardapio/${slug}/foto/${xb}?v=${versao}`), "foto com endereço versionado");
ok(p.html.includes("wa.me/5511988887777") && p.html.includes("instagram.com/lanchedoze"), "WhatsApp e Instagram");
ok(p.html.includes("Entregamos no bairro") && p.html.includes("--c:#dc2626"), "recado e cor da loja");
ok(/Aberto agora|Fechado agora/.test(p.html) && p.html.includes("Horários"), "horário de funcionamento");
ok(p.html.includes("Feito com"), "rodapé do PDV SigaExpress");
const foto = await fetch(`${BASE}/publico/cardapio/${slug}/foto/${xb}?v=${versao}`);
ok(foto.status === 200 && foto.headers.get("content-type") === "image/jpeg" && /immutable/.test(foto.headers.get("cache-control")), "foto pública com cache longo");
ok((await fetch(`${BASE}/publico/cardapio/${slug}/foto/${coca}`)).status === 404, "produto sem foto: 404");

// Esconder esgotados
await G("/cardapio", { method: "PUT", body: { ativo: true, slug, cfg: { ...cfg, esgotado: "ESCONDER" } } });
ok(!(await pagina(slug)).html.includes("Coca lata"), "esconder esgotados tira a Coca");

// Endereço de outra loja
const H = client();
await H("/auth/signup", { body: { cnpj: `62234567${sfx}`, razaoSocial: "Outra Ltda", uf: "SP", nome: "Ana", email: `ana${sfx}@cd.test`, senha: "senha1234", pin: "1234" } });
await H("/tenant/modulos/cardapio/experimentar", { method: "POST" });
ok((await H("/cardapio", { method: "PUT", body: { ativo: true, slug, cfg: {} } })).status === 409, "endereço já usado por outra loja é recusado");
ok((await H(`/cardapio/produtos/${xb}/foto`, { method: "PUT", raw: jpeg })).status === 404, "não envia foto para produto de outra loja");

// Tirar foto, cancelar o adicional
ok((await G(`/cardapio/produtos/${xb}/foto`, { method: "DELETE" })).status === 200, "tira a foto");
ok(!(await pagina(slug)).html.includes(`/foto/${xb}`), "sem foto na página");
ok((await G("/tenant/modulos/cardapio/cancelar", { method: "POST" })).status === 200, "cancela o adicional");
ok((await pagina(slug)).status === 404, "sem o adicional, a página sai do ar");
ok((await fetch(`${RAIZ}/c/nao-existe-${sfx}`)).status === 404, "endereço que não existe: página de indisponível");
