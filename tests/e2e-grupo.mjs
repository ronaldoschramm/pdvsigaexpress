// Filiais, Fase 1: grupo de lojas (grátis). Rodar com o dev server: node tests/e2e-grupo.mjs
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
const venda = (productId, precoCent, q, forma = "DINHEIRO") => ({
	id: crypto.randomUUID(), tipo: "GERENCIAL", criadoEm: new Date().toISOString(), customerDoc: null, descontoCent: 0, pediuNota: false,
	itens: [{ productId, qtdMilesimos: q * 1000, precoCent, descontoCent: 0 }], pagamentos: [{ forma, valorCent: q * precoCent, trocoCent: 0 }],
});

// Matriz (dono) e uma loja independente (outro dono)
const M = client();
await M("/auth/signup", { body: { cnpj: `81234567${sfx}`, razaoSocial: "Rede Silva Matriz Ltda", nomeFantasia: "Silva Centro", uf: "SP", nome: "Silva", email: `silva${sfx}@grupo.test`, senha: "senha1234", pin: "1234" } });
const B = client();
await B("/auth/signup", { body: { cnpj: `82234567${sfx}`, razaoSocial: "Loja Bairro Ltda", nomeFantasia: "Silva Bairro", uf: "SP", nome: "Bia", email: `bia${sfx}@grupo.test`, senha: "senha1234", pin: "1234" } });

let r = await M("/grupo");
ok(r.status === 200 && r.json.grupo === null && r.json.podeCriar, "loja sem grupo pode criar um");
ok((await M("/auth/me")).json.grupo === null, "/auth/me sem grupo");
r = await M("/grupo", { body: { nome: "Rede Silva" } });
ok(r.status === 201, "matriz cria o grupo");
ok((await M("/grupo", { body: { nome: "Outro" } })).status === 409, "não cria dois grupos na mesma loja");
let me = (await M("/auth/me")).json;
ok(me.grupo?.dono && me.grupo.lojas.length === 1 && me.grupo.lojas[0].matriz, "/auth/me: dono do grupo, só a matriz por enquanto");
const matrizId = me.tenant.id;

// Nova filial pelo grupo
ok((await M("/grupo/filial", { body: { cnpj: `82234567${sfx}`, razaoSocial: "Xx Ltda", uf: "SP" } })).status === 409, "filial com CNPJ que já tem loja é recusada (use convite)");
r = await M("/grupo/filial", { body: { cnpj: `83234567${sfx}`, razaoSocial: "Silva Shopping Ltda", nomeFantasia: "Silva Shopping", uf: "SP", regime: "SIMPLES" } });
ok(r.status === 201 && r.json.tenantId, "dono cria a filial Silva Shopping");
const shopId = r.json.tenantId;
me = (await M("/auth/me")).json;
ok(me.grupo.lojas.length === 2, "agora são 2 lojas para trocar");

// Convite para a loja que já existe
r = await M("/grupo/convite", { method: "POST" });
ok(r.status === 201 && /^[A-Z2-9]{4}-[A-Z2-9]{4}$/.test(r.json.codigo), "código de convite XXXX-XXXX");
const codigo = r.json.codigo;
ok((await B("/grupo/convite", { method: "POST" })).status === 403, "loja fora do grupo não gera convite");
ok((await B("/grupo/aceitar", { body: { codigo: "AAAA-BBBB" } })).status === 400, "código errado é recusado");
r = await B("/grupo/aceitar", { body: { codigo: codigo.toLowerCase().replace("-", " ") } });
ok(r.status === 200, "loja do bairro entra no grupo com o código (aceita minúsculas e espaço)");
const C = client();
await C("/auth/signup", { body: { cnpj: `84234567${sfx}`, razaoSocial: "Terceira Ltda", uf: "SP", nome: "Ted", email: `ted${sfx}@grupo.test`, senha: "senha1234", pin: "1234" } });
ok((await C("/grupo/aceitar", { body: { codigo } })).status === 400, "código é de uso único");
const bairroId = (await B("/auth/me")).json.tenant.id;
let gb = (await B("/grupo")).json;
ok(!gb.dono && gb.grupo.nome === "Rede Silva" && gb.lojas.length === 2, "gerente da filial vê o grupo, mas não é dono (só a própria loja e a matriz)");
ok((await B("/grupo/painel?de=" + hoje + "&ate=" + hoje)).status === 403, "gerente da filial não vê o painel da rede");
ok((await B("/auth/me")).json.grupo.lojas === undefined, "gerente da filial não recebe a lista de lojas para trocar");
ok((await B("/grupo/entrar", { body: { tenantId: matrizId } })).status === 403, "gerente da filial não entra na matriz");

// Vendas em cada loja
const pM = (await M("/products", { body: { descricao: "Coca-Cola 2 L", ean: "7894900011517", precoCent: 1200, ncm: "22021000" } })).json.id;
await M("/sales/sync", { body: { sales: [venda(pM, 1200, 3), venda(pM, 1200, 1, "PIX")] } });
const pB = (await B("/products", { body: { descricao: "Refri Coca 2L", ean: "7894900011517", precoCent: 1300, ncm: "22021000" } })).json.id;
await B("/sales/sync", { body: { sales: [venda(pB, 1300, 2)] } });
const opB = (await B("/users", { body: { nome: "Caixa Bairro", pin: "5555" } })).json.id;
ok(!!opB, "filial cadastra o operador dela");

// Troca de loja
const antes = (await M("/users")).json.users.length;
r = await M("/grupo/entrar", { body: { tenantId: bairroId } });
ok(r.status === 200, "dono troca para a loja do bairro sem novo login");
me = (await M("/auth/me")).json;
ok(me.tenant.id === bairroId && me.user.papel === "GERENTE" && me.user.nome === "Silva", "dentro da filial como gerente, com o próprio nome");
ok(me.grupo.dono && me.grupo.lojas.length === 3, "dentro da filial continua dono do grupo (3 lojas)");
const usersB = (await M("/users")).json.users;
ok(!usersB.some((u) => u.nome === "Silva"), "o acesso do dono não aparece em Operadores da filial");
ok(!(await B("/users")).json.users.some((u) => u.nome === "Silva"), "nem para o gerente da filial");
const plB = (await B("/tenant/plano")).json;
ok(plB.uso.usuarios === 2, "o acesso do dono não conta no limite de usuários da filial (Bia + Caixa Bairro)");
r = await M("/products");
ok(r.json.products?.some((p) => p.descricao === "Refri Coca 2L") && !r.json.products?.some((p) => p.descricao === "Coca-Cola 2 L"), "dentro da filial vê só o cadastro da filial");
r = await M("/grupo/entrar", { body: { tenantId: shopId } });
ok(r.status === 200 && (await M("/auth/me")).json.tenant.id === shopId, "troca direto da filial para outra filial");
r = await M("/grupo/entrar", { body: { tenantId: matrizId } });
me = (await M("/auth/me")).json;
ok(me.tenant.id === matrizId && (await M("/users")).json.users.length === antes, "volta para a matriz com o usuário original");
ok((await M("/grupo/entrar", { body: { tenantId: (await C("/auth/me")).json.tenant.id } })).status === 404, "não entra em loja de fora do grupo");

// Painel da rede
r = await M(`/grupo/painel?de=${hoje}&ate=${hoje}`);
ok(r.status === 200 && r.json.lojas.length === 3, "painel da rede com as 3 lojas");
const lm = r.json.lojas.find((l) => l.id === matrizId), lb = r.json.lojas.find((l) => l.id === bairroId);
ok(lm.vendas === 2 && lm.total === 4800 && lb.vendas === 1 && lb.total === 2600, "vendas e total loja por loja");
ok(lm.porForma.find((f) => f.forma === "PIX")?.total === 1200, "formas de pagamento por loja");
const coca = r.json.produtos[0];
ok(coca && coca.lojas === 2 && coca.qtd_milesimos === 6000 && coca.total === 7400, "mais vendidos juntam o mesmo código de barras das lojas");
ok(r.json.porDia.length >= 2, "vendas por dia e loja");

// Gerente da filial desativa o acesso do dono
const espelho = (await B("/users")).json.users.find((u) => u.nome === "Silva");
ok(!espelho, "(o espelho não é listado, então o gerente da filial não o altera pela tela)");

// Remover filial sem gerente próprio
ok((await M("/grupo/remover", { body: { tenantId: shopId } })).status === 409, "filial sem gerente com e-mail não sai do grupo");
ok((await M("/grupo/remover", { body: { tenantId: matrizId } })).status === 409, "matriz não é removida");
ok((await M("/grupo/sair", { method: "POST" })).status === 409, "matriz não desfaz o grupo com filiais");

// Filial do bairro sai sozinha
const M2 = client();
await M2("/auth/login", { body: { email: `silva${sfx}@grupo.test`, senha: "senha1234" } });
await M2("/grupo/entrar", { body: { tenantId: bairroId } });
ok((await M2("/auth/me")).status === 200, "dono aberto na filial do bairro (outra sessão)");
r = await B("/grupo/sair", { method: "POST" });
ok(r.status === 200 && (await B("/grupo")).json.grupo === null, "a filial do bairro sai do grupo");
ok((await M2("/auth/me")).status === 401, "a sessão do dono dentro dela cai na hora");
ok((await M("/auth/me")).json.grupo.lojas.length === 2, "o grupo fica com 2 lojas");

// Operador da matriz não mexe no grupo
const opM = (await M("/users", { body: { nome: "Caixa Centro", pin: "7777" } })).json.id;
const O = client();
await O("/auth/login", { body: { email: `silva${sfx}@grupo.test`, senha: "senha1234" } });
await O("/auth/pin", { body: { userId: opM, pin: "7777" } });
ok((await O("/grupo")).status === 403 && (await O("/grupo/entrar", { body: { tenantId: shopId } })).status === 403, "operador não vê nem troca de loja");
ok(!(await O("/auth/me")).json.grupo?.lojas, "operador não recebe a lista de lojas");
