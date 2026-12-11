// Teste ponta a ponta contra o dev server: duas lojas, isolamento multi-tenant e emissão (mock).
const BASE = process.env.BASE ?? "http://localhost:5173/api";
/** SQL direto no D1 local do dev server (só para preparar cenários que exigiriam notas reais). */
const d1Local = (sql) => {
	const fs = require("node:fs"), os = require("node:os"), path = require("node:path"), { execSync } = require("node:child_process");
	const arq = path.join(os.tmpdir(), `e2e-${Date.now()}.sql`);
	fs.writeFileSync(arq, sql);
	try {
		execSync(`npx wrangler d1 execute pdvsigaexpress-db --local --file="${arq}"`, { stdio: "pipe" });
	} finally {
		fs.unlinkSync(arq);
	}
};
import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const ok = (c, m) => { if (!c) { console.error("FALHOU:", m); process.exitCode = 1; } else console.log("ok -", m); };

function client() { // eslint-disable-line
	let cookie = "";
	const f = async (path, { method, body } = {}) => {
		// cadastro de loja exige o aceite dos termos (o teste "sem aceitar" manda aceiteTermos: false)
		if (path === "/auth/signup" && body && !("aceiteTermos" in body)) body = { ...body, aceiteTermos: true };
		const r = await fetch(BASE + path, {
			method: method ?? (body ? "POST" : "GET"),
			headers: { ...(body ? { "content-type": "application/json" } : {}), ...(cookie ? { cookie } : {}) },
			body: body ? JSON.stringify(body) : undefined,
		});
		const sc = r.headers.get("set-cookie");
		if (sc) cookie = sc.split(";")[0];
		return { status: r.status, json: await r.json().catch(() => null) };
	};
	f.cookie = () => cookie;
	return f;
}

for (let i = 0; i < 60; i++) {
	try { if ((await fetch(BASE + "/health")).ok) break; } catch {}
	await new Promise((r) => setTimeout(r, 500));
}

const sfx = Date.now().toString().slice(-6);

// Administrador da plataforma (local): e-mail no ADMIN_EMAILS do .dev.vars
const ADMIN_EMAIL = "admin@pdvsiga.test";
const ADM = client();
if ((await ADM("/auth/login", { body: { email: ADMIN_EMAIL, senha: "admin-local-1234" } })).status !== 200) {
	await ADM("/auth/signup", { body: { cnpj: "10101010000110", razaoSocial: "Plataforma SigaExpress", uf: "SP", nome: "Admin", email: ADMIN_EMAIL, senha: "admin-local-1234", pin: "9090" } });
}
ok((await ADM("/auth/me")).json?.user?.admin === true, "administrador da plataforma reconhecido (ADMIN_EMAILS)");
/** Lojas de teste rodam no Prata (lojas novas começam no Básico, que tem só 2 usuários e não emite NFC-e). */
async function mudarPlano(cli, plano) {
	const id = (await cli("/auth/me")).json.tenant.id;
	return ADM(`/admin/lojas/${id}/plano`, { method: "PUT", body: { plano } });
}
const _client = client;
// eslint-disable-next-line no-func-assign
client = (basico = false) => {
	const f = _client();
	const g = async (path, opt) => {
		const r = await f(path, opt);
		if (path === "/auth/signup" && r.status === 201 && !basico) await mudarPlano(f, "PRATA");
		return r;
	};
	g.cookie = f.cookie;
	return g;
};

const A = client(), B = client();

let r = await A("/auth/signup", { body: { cnpj: `11222333${sfx}`, razaoSocial: "Mercadinho A Ltda", nomeFantasia: "Mercadinho A", uf: "SP", nome: "Ana", email: `ana${sfx}@a.test`, senha: "senha1234", pin: "1234" } });
ok(r.status === 201, `signup loja A (${r.status} ${JSON.stringify(r.json)})`);
r = await B("/auth/signup", { body: { cnpj: `99888777${sfx}`, razaoSocial: "Padaria B Ltda", uf: "PR", nome: "Bia", email: `bia${sfx}@b.test`, senha: "senha1234", pin: "4321" } });
ok(r.status === 201, "signup loja B");

r = await A("/auth/signup", { body: { cnpj: `11222333${sfx}`, razaoSocial: "Loja X", uf: "SP", nome: "Xavier", email: `x${sfx}@a.test`, senha: "senha1234", pin: "1111" } });
ok(r.status === 409, "CNPJ duplicado recusado");

r = await A("/auth/me");
ok(r.json?.tenant?.razao_social === "Mercadinho A Ltda" && r.json.user.papel === "GERENTE", "me da loja A");

const perfis = (await A("/fiscal-profiles")).json.profiles;
ok(perfis.length === 4, `loja A tem 4 perfis Simples (${perfis.length})`);

r = await A("/products", { body: { descricao: "Coca-Cola 2L", ean: "7894900011517", precoCent: 1099, unidade: "UN", ncm: "22021000", favorito: true } });
ok(r.status === 201, "produto criado na loja A");
const coca = r.json.id;
r = await A("/products", { body: { descricao: "Produto NCM ruim", codigo: "99", precoCent: 500, ncm: "00000000" } });
const ruim = r.json.id;
r = await A("/products", { body: { descricao: "x", precoCent: 1, ncm: "123" } });
ok(r.status === 400, "NCM inválido recusado pelo Zod");

// Isolamento
ok((await B("/products")).json.products.length === 0, "loja B NÃO vê produtos da loja A");
r = await B(`/products/${coca}`, { method: "PUT", body: { descricao: "hack", precoCent: 1, ncm: "22021000" } });
ok(r.status === 404, "loja B NÃO edita produto da loja A");
const saleB = crypto.randomUUID();
r = await B("/sales/sync", { body: { sales: [{ id: saleB, tipo: "GERENCIAL", criadoEm: new Date().toISOString(), itens: [{ productId: coca, qtdMilesimos: 1000, precoCent: 1099 }], pagamentos: [{ forma: "PIX", valorCent: 1099 }] }] } });
ok(r.json.result[0].ok === false, "loja B NÃO vende produto da loja A");

// Venda gerencial + idempotência
const s1 = crypto.randomUUID();
const venda = { id: s1, tipo: "GERENCIAL", criadoEm: new Date().toISOString(), itens: [{ productId: coca, qtdMilesimos: 2000, precoCent: 1099 }], pagamentos: [{ forma: "DINHEIRO", valorCent: 2500, trocoCent: 302 }] };
r = await A("/sales/sync", { body: { sales: [venda] } });
ok(r.json.result[0].ok, "venda gerencial sincronizada");
await A("/sales/sync", { body: { sales: [venda] } });
r = await A("/sales");
ok(r.json.sales.filter((s) => s.id === s1).length === 1, "reenvio não duplica (idempotente)");
r = await A("/sales/sync", { body: { sales: [{ ...venda, id: crypto.randomUUID(), pagamentos: [{ forma: "PIX", valorCent: 100 }] }] } });
ok(r.json.result[0].ok === false, "pagamento menor que o total recusado");

// NFC-e (mock): conversão da gerencial
r = await A(`/sales/${s1}/nfce`, { method: "POST" });
ok(r.status === 200 && r.json.status === "AUTORIZADA" && r.json.doc.numero === 1, `NFC-e nº1 autorizada (${JSON.stringify(r.json)})`);
r = await A(`/sales/${s1}/nfce`, { method: "POST" });
ok(r.json.doc?.numero === 1, "reemitir venda autorizada não gasta número");
ok((await B(`/sales/${s1}/nfce`, { method: "POST" })).json.ok === false, "loja B NÃO emite nota de venda da loja A");

// Rejeição traduzida
const s2 = crypto.randomUUID();
await A("/sales/sync", { body: { sales: [{ id: s2, tipo: "FISCAL", criadoEm: new Date().toISOString(), itens: [{ productId: ruim, qtdMilesimos: 1000, precoCent: 500 }], pagamentos: [{ forma: "DEBITO", valorCent: 500 }] }] } });
r = await A(`/sales/${s2}/nfce`, { method: "POST" });
ok(r.status === 422 && /NCM do item 1/.test(r.json.mensagem), `rejeição traduzida: "${r.json.mensagem}"`);

// Numeração independente por loja
const pB = (await B("/products", { body: { descricao: "Pão francês", codigo: "1", precoCent: 1590, unidade: "KG", ncm: "19059090" } })).json.id;
const sb = crypto.randomUUID();
await B("/sales/sync", { body: { sales: [{ id: sb, tipo: "FISCAL", criadoEm: new Date().toISOString(), itens: [{ productId: pB, qtdMilesimos: 350, precoCent: 1590 }], pagamentos: [{ forma: "PIX", valorCent: 557 }] }] } });
r = await B(`/sales/${sb}/nfce`, { method: "POST" });
ok(r.json.doc?.numero === 1, `loja B tem numeração própria (nº ${r.json.doc?.numero})`);

// Operador por PIN
const op = (await A("/users", { body: { nome: "Caio", pin: "5555" } })).json.id;
const bUsers = (await B("/users")).json.users;
ok(!bUsers.some((u) => u.id === op), "loja B não lista operadores da loja A");
r = await B("/auth/pin", { body: { userId: op, pin: "5555" } });
ok(r.status === 401, "loja B NÃO assume operador da loja A");
r = await A("/auth/pin", { body: { userId: op, pin: "5555" } });
ok(r.status === 200 && (await A("/auth/me")).json.user.nome === "Caio", "troca para operador por PIN");
ok((await A("/products", { body: { descricao: "y", precoCent: 1, ncm: "22021000" } })).status === 403, "operador não cadastra produto");

// MEI: regime próprio, perfis MEI e emissão
const M = client();
r = await M("/auth/signup", { body: { cnpj: `55666777${sfx}`, razaoSocial: "Joao da Silva 12345678900", nomeFantasia: "Açaí do João", uf: "SC", regime: "MEI", nome: "João", email: `joao${sfx}@m.test`, senha: "senha1234", pin: "2222" } });
ok(r.status === 201, "signup loja MEI");
ok((await M("/auth/me")).json.tenant.regime === "MEI", "loja gravada com regime MEI");
const perfisMei = (await M("/fiscal-profiles")).json.profiles;
ok(perfisMei.length === 3 && perfisMei.every((p) => p.nome.includes("MEI")), `loja MEI tem 3 perfis MEI (${perfisMei.length})`);
const pM = (await M("/products", { body: { descricao: "Açaí 500ml", codigo: "1", precoCent: 1800, ncm: "21069090" } })).json.id;
const sm = crypto.randomUUID();
await M("/sales/sync", { body: { sales: [{ id: sm, tipo: "FISCAL", criadoEm: new Date().toISOString(), itens: [{ productId: pM, qtdMilesimos: 1000, precoCent: 1800 }], pagamentos: [{ forma: "PIX", valorCent: 1800 }] }] } });
r = await M(`/sales/${sm}/nfce`, { method: "POST" });
ok(r.json.status === "AUTORIZADA", "MEI emite NFC-e");
r = await M("/auth/signup", { body: { cnpj: `55666777${sfx}`.replace(/.$/, "9"), razaoSocial: "Teste Regime", uf: "SC", regime: "LUCRO", nome: "Teste", email: `t${sfx}@m.test`, senha: "senha1234", pin: "2222" } });
ok(r.status === 400, "regime inválido recusado");

// Desconto: item + total (gerente), limite do operador, desconto inválido
const sd = crypto.randomUUID();
// 2 x 18,00 = 36,00; item -2,00; total -4,00 → 30,00
r = await M("/sales/sync", { body: { sales: [{ id: sd, tipo: "FISCAL", criadoEm: new Date().toISOString(), descontoCent: 400, itens: [{ productId: pM, qtdMilesimos: 2000, precoCent: 1800, descontoCent: 200 }], pagamentos: [{ forma: "DINHEIRO", valorCent: 5000, trocoCent: 2000 }] }] } });
ok(r.json.result[0].ok, `venda com desconto no item e no total aceita (${JSON.stringify(r.json.result[0])})`);
ok((await M(`/sales/${sd}`)).json.sale.total_cent === 3000, "total com desconto = R$ 30,00");
ok((await M(`/sales/${sd}/nfce`, { method: "POST" })).json.status === "AUTORIZADA", "NFC-e com desconto autorizada");
r = await M("/sales/sync", { body: { sales: [{ id: crypto.randomUUID(), tipo: "GERENCIAL", criadoEm: new Date().toISOString(), itens: [{ productId: pM, qtdMilesimos: 1000, precoCent: 1800, descontoCent: 1800 }], pagamentos: [{ forma: "PIX", valorCent: 1 }] }] } });
ok(r.json.result[0].ok === false, "desconto igual ao valor do item recusado");
// A está logado como operador Caio (limite padrão 5%): 10% deve ser recusado, 5% aceito
r = await A("/sales/sync", { body: { sales: [{ id: crypto.randomUUID(), tipo: "GERENCIAL", criadoEm: new Date().toISOString(), descontoCent: 110, itens: [{ productId: coca, qtdMilesimos: 1000, precoCent: 1099 }], pagamentos: [{ forma: "PIX", valorCent: 989 }] }] } });
ok(r.json.result[0].ok === false && /limite/.test(r.json.result[0].erro), "operador: desconto de 10% acima do limite recusado");
r = await A("/sales/sync", { body: { sales: [{ id: crypto.randomUUID(), tipo: "GERENCIAL", criadoEm: new Date().toISOString(), descontoCent: 50, itens: [{ productId: coca, qtdMilesimos: 1000, precoCent: 1099 }], pagamentos: [{ forma: "PIX", valorCent: 1049 }] }] } });
ok(r.json.result[0].ok, "operador: desconto dentro do limite aceito");
ok((await A("/auth/me")).json.user.limiteDescontoPct === 5, "me informa o limite de desconto do operador");

// Planos públicos para o site (sem login, CORS só para sigacerto.com.br)
{
	const rp = await fetch(BASE + "/publico/planos", { headers: { Origin: "https://sigacerto.com.br" } });
	const jp = await rp.json();
	ok(rp.status === 200 && jp.planos.length === 5 && jp.planos[3].codigo === "COMPLETO" && jp.planos[3].inclui.join() === "FINANCEIRO,NOTAS,COMPRAS" && jp.testeDias === 14 && jp.pacotesNfce.length > 0 && rp.headers.get("access-control-allow-origin") === "https://sigacerto.com.br", "planos públicos para o site, com CORS do sigacerto.com.br");
	ok(!(await fetch(BASE + "/publico/planos", { headers: { Origin: "https://outro.site" } })).headers.get("access-control-allow-origin"), "outro site não recebe CORS");
}

// Configurações da loja + proteção de produção
r = await M("/tenant");
ok(r.json.tenant.ambiente === "SANDBOX", "loja nova começa em modo treino (SANDBOX)");
ok(!("devnota_token_enc" in r.json.tenant), "token DevNota nunca volta para o navegador");
r = await M("/tenant", { method: "PUT", body: { ambiente: "PRODUCAO" } });
ok(r.status === 422, "produção sem IE e UUID DevNota é recusada");
r = await M("/tenant", { method: "PUT", body: { devnotaCompanyUuid: "nao-e-uuid" } });
ok(r.status === 400, "UUID DevNota inválido recusado");
r = await M("/tenant/devnota");
ok(r.json.ok === true && /SIMULADO/.test(r.json.mensagem), `diagnóstico sem token: ${r.json.mensagem}`);
// produção só fora do teste grátis: a loja vira cortesia (ISENTA) pela administração
ok((await ADM(`/admin/lojas/${(await M("/auth/me")).json.tenant.id}/cobranca`, { method: "PUT", body: { cobranca: "ISENTA", motivo: "e2e" } })).status === 200, "administração isenta a loja (sai do teste grátis)");
r = await M("/tenant", { method: "PUT", body: { ie: "123456789", devnotaCompanyUuid: crypto.randomUUID(), ambiente: "PRODUCAO", chavePix: "pix@loja.test" } });
ok(r.status === 200, "configuração de produção salva");
const sp = crypto.randomUUID();
await M("/sales/sync", { body: { sales: [{ id: sp, tipo: "FISCAL", criadoEm: new Date().toISOString(), itens: [{ productId: pM, qtdMilesimos: 1000, precoCent: 1800 }], pagamentos: [{ forma: "PIX", valorCent: 1800 }] }] } });
r = await M(`/sales/${sp}/nfce`, { method: "POST" });
ok(r.json.ok === false && /não configurado/.test(r.json.mensagem), `produção sem token NÃO gera nota simulada: "${r.json.mensagem}"`);
ok((await A("/tenant", { method: "PUT", body: { ambiente: "SANDBOX" } })).status === 403, "operador não altera configurações");
ok((await A("/tenant/fiscal")).status === 403, "operador não vê o cadastro fiscal");
ok((await A("/tenant/fiscal/certificado", { body: { arquivoBase64: "A".repeat(200), senha: "x" } })).status === 403, "operador não envia certificado");
r = await M("/tenant/fiscal", { method: "PUT", body: { razaoSocial: "Loja M", ie: "123456789", cep: "88010000", logradouro: "Rua A", numero: "1", bairro: "Centro", municipio: "Florianópolis", codigoIbge: "4205407" } });
ok(r.status === 200 && r.json.enviadoDevnota === false, "sem DevNota na plataforma: cadastro fiscal fica salvo no PDV");

// F10: converter gerencial em NFC-e, cancelar NFC-e e venda gerencial (loja B, emissor simulado)
const g1 = crypto.randomUUID(), g2 = crypto.randomUUID();
const vendaB = (id) => ({ id, tipo: "GERENCIAL", criadoEm: new Date().toISOString(), itens: [{ productId: pB, qtdMilesimos: 500, precoCent: 1590 }], pagamentos: [{ forma: "PIX", valorCent: 795 }] });
await B("/sales/sync", { body: { sales: [vendaB(g1), vendaB(g2)] } });
r = await B(`/sales/${g1}/nfce`, { method: "POST", body: { customerDoc: "529.982.247-25" } });
ok(r.json.ok && r.json.status === "AUTORIZADA", "F10: venda gerencial convertida em NFC-e");
r = await B("/sales");
const lg1 = r.json.sales.find((x) => x.id === g1);
ok(lg1?.fiscal_status === "AUTORIZADA" && lg1.customer_doc === "52998224725" && lg1.numero > 0 && lg1.autorizado_em, "lista F10 traz número, CPF e hora da autorização");
ok(r.json.prazoCancelamentoMin === 30, "prazo de cancelamento informado (30 min)");
r = await M(`/sales/${g1}/cancelar`, { body: { justificativa: "tentativa de outra loja cancelar" } });
ok(r.status === 422 && /não encontrada/.test(r.json.mensagem), "gerente de outra loja não cancela a venda");
r = await A(`/sales/${g1}/cancelar`, { body: { justificativa: "operador tentando cancelar" } });
ok(r.status === 403, "operador não cancela venda");
r = await B(`/sales/${g1}/cancelar`, { body: { justificativa: "curta" } });
ok(r.status === 422 && /15 caracteres/.test(r.json.mensagem), "justificativa curta recusada");
r = await B(`/sales/${g1}/cancelar`, { body: { justificativa: "Cliente desistiu da compra após a emissão" } });
ok(r.status === 200 && r.json.status === "CANCELADA", `NFC-e cancelada: ${r.json.mensagem}`);
r = await B(`/sales/${g1}/nfce`, { method: "POST" });
ok(r.json.ok === false && /cancelada/.test(r.json.mensagem), "venda cancelada não emite NFC-e de novo");
r = await B(`/sales/${g2}/cancelar`, { body: {} });
ok(r.status === 200 && r.json.status === "CANCELADA", "venda gerencial cancelada");
r = await B("/sales");
ok(r.json.sales.filter((x) => x.id === g1 || x.id === g2).every((x) => x.status === "CANCELADA") && r.json.sales.find((x) => x.id === g1).fiscal_status === "CANCELADA", "lista mostra as duas como canceladas");

// Caixa: abertura, sangria, suprimento, fechamento cego (loja B, gerente)
r = await B("/caixa");
ok(r.json.caixa === null, "caixa começa fechado");
ok((await B("/caixa/movimento", { body: { tipo: "SANGRIA", valorCent: 100 } })).status === 409, "sangria sem caixa aberto é recusada");
ok((await B("/caixa/abrir", { body: { fundoCent: 10000 } })).status === 201, "caixa aberto com fundo de R$ 100,00");
ok((await B("/caixa/abrir", { body: { fundoCent: 0 } })).status === 409, "não abre dois caixas para o mesmo operador");
const c1 = crypto.randomUUID(), c2 = crypto.randomUUID(), c3 = crypto.randomUUID();
const vB = (id, pag) => ({ id, tipo: "GERENCIAL", criadoEm: new Date().toISOString(), itens: [{ productId: pB, qtdMilesimos: 1000, precoCent: 1590 }], pagamentos: [pag] });
await B("/sales/sync", { body: { sales: [vB(c1, { forma: "DINHEIRO", valorCent: 2000, trocoCent: 410 }), vB(c2, { forma: "PIX", valorCent: 1590 }), vB(c3, { forma: "DEBITO", valorCent: 1590 })] } });
await B(`/sales/${c3}/cancelar`, { body: {} });
r = await B("/caixa");
ok(r.json.caixa.qtdVendas === 2 && r.json.caixa.esperado.DINHEIRO === 11590 && r.json.caixa.esperado.PIX === 1590 && r.json.caixa.esperado.DEBITO === 0,
	`esperado = fundo + vendas líquidas de troco, sem a cancelada (${JSON.stringify(r.json.caixa.esperado)})`);
r = await B("/caixa/movimento", { body: { tipo: "SANGRIA", valorCent: 20000 } });
ok(r.status === 422, "sangria maior que o dinheiro da gaveta é recusada");
ok((await B("/caixa/movimento", { body: { tipo: "SANGRIA", valorCent: 5000, motivo: "cofre" } })).status === 201, "sangria de R$ 50,00");
ok((await B("/caixa/movimento", { body: { tipo: "SUPRIMENTO", valorCent: 1000 } })).status === 201, "suprimento de R$ 10,00");
r = await B("/caixa");
ok(r.json.caixa.esperado.DINHEIRO === 7590 && r.json.caixa.movimentos.length === 2, "esperado em dinheiro considera sangria e suprimento");
// operador (loja A) não vê o esperado: fechamento cego
ok((await A("/caixa/abrir", { body: { fundoCent: 5000 } })).status === 201, "operador abre o próprio caixa");
r = await A("/caixa");
ok(r.json.caixa && !("esperado" in r.json.caixa) && !("totalVendas" in r.json.caixa), "operador não vê o valor esperado (fechamento cego)");
ok((await M("/caixa")).json.caixa === null, "caixa de outra loja não aparece");
r = await B("/caixa/fechar", { body: { contado: { DINHEIRO: 7590, PIX: 1490, DEBITO: 0, CREDITO: 0 }, observacao: "faltou um Pix" } });
ok(r.status === 200 && r.json.relatorio.diferenca.DINHEIRO === 0 && r.json.relatorio.diferenca.PIX === -100, `fechamento calcula diferenças (${JSON.stringify(r.json.relatorio?.diferenca)})`);
ok(r.json.relatorio.vendas.qtd === 2 && r.json.relatorio.vendas.canceladas === 1, "relatório conta vendas e canceladas");
ok((await B("/caixa")).json.caixa === null && (await B("/caixa/fechar", { body: { contado: { DINHEIRO: 0, PIX: 0, DEBITO: 0, CREDITO: 0 } } })).status === 409, "caixa fechado; não fecha duas vezes");
ok((await A("/caixa/fechar", { body: { contado: { DINHEIRO: 5000, PIX: 0, DEBITO: 0, CREDITO: 0 } } })).json.relatorio?.diferenca.DINHEIRO === 0, "operador fecha o próprio caixa");

// Operadores: cadastro, permissões, bloqueio de PIN e desativação (loja B, gerente)
r = await B("/users");
const gerenteB = r.json.users.find((u) => u.papel === "GERENTE");
ok("tem_pin" in gerenteB && "ativo" in gerenteB && !("pin_hash" in gerenteB), "gerente vê a lista completa, sem hashes");
r = await A("/users");
ok(r.json.users.every((u) => !("limite_desconto_pct" in u) && !("email" in u)), "operador vê só nome e papel");
ok((await B("/users", { body: { nome: "Duda", pin: "12", papel: "OPERADOR" } })).status === 400, "PIN curto recusado");
ok((await B("/users", { body: { nome: "Duda", pin: "1234", papel: "OPERADOR", email: `duda${sfx}@b.test`, senha: "senha-forte-1" } })).status === 422, "operador não entra por e-mail");
r = await B("/users", { body: { nome: "Duda Lima", pin: "2468", papel: "OPERADOR", limiteDescontoPct: 10 } });
const duda = r.json.id;
ok(r.status === 201, "gerente cadastra operador");
ok((await A(`/users/${duda}`, { method: "PUT", body: { limiteDescontoPct: 100 } })).status === 403, "operador não altera usuários");
ok((await M(`/users/${duda}`, { method: "PUT", body: { ativo: false } })).status === 404, "gerente de outra loja não altera o operador");
ok((await B(`/users/${gerenteB.id}`, { method: "PUT", body: { papel: "OPERADOR" } })).status === 422, "gerente não tira o próprio acesso de gerente");
const C = client();
await C("/auth/login", { body: { email: `bia${sfx}@b.test`, senha: "senha1234" } });
let st = [];
for (let i = 0; i < 5; i++) st.push((await C("/auth/pin", { body: { userId: duda, pin: "0000" } })).status);
ok(st.every((x) => x === 401), "5 PINs errados → 401");
r = await C("/auth/pin", { body: { userId: duda, pin: "2468" } });
ok(r.status === 429 && /bloqueado/.test(r.json.erro), "6ª tentativa bloqueada mesmo com o PIN certo");
await B(`/users/${duda}`, { method: "PUT", body: { pin: "1357" } });
r = await C("/auth/pin", { body: { userId: duda, pin: "1357" } });
ok(r.status === 200 && (await C("/auth/me")).json.user.nome === "Duda Lima", "PIN novo do gerente libera o bloqueio e troca o operador");
await B(`/users/${duda}`, { method: "PUT", body: { ativo: false } });
ok((await C("/auth/me")).status === 401, "operador desativado perde a sessão na hora");

// Duas lojas com o mesmo nome fantasia (matriz 0001) não colidem no slug
{
	const X = client(), Y = client();
	const nome = `Loja Gemea ${sfx}`;
	const rx = await X("/auth/signup", { body: { cnpj: `12121212${sfx}`.slice(0, 14), razaoSocial: "Gemea X Ltda", nomeFantasia: nome, uf: "SP", nome: "Xis", email: `gx${sfx}@g.test`, senha: "senha1234", pin: "1234" } });
	const ry = await Y("/auth/signup", { body: { cnpj: `34343434${sfx}`.slice(0, 14), razaoSocial: "Gemea Y Ltda", nomeFantasia: nome, uf: "SP", nome: "Ypsilon", email: `gy${sfx}@g.test`, senha: "senha1234", pin: "1234" } });
	ok(rx.status === 201 && ry.status === 201 && rx.json.slug !== ry.json.slug, "lojas com o mesmo nome fantasia são criadas com slugs diferentes");
}

// Relatórios e pacote do contador (loja B, gerente)
{
	const hoje = new Date(Date.now() - 3 * 3600e3).toISOString().slice(0, 10);
	const mes = hoje.slice(0, 7);
	let r = await B(`/relatorios?de=${hoje}&ate=${hoje}`);
	ok(r.status === 200 && r.json.resumo.vendas >= 1 && Array.isArray(r.json.porForma) && Array.isArray(r.json.produtos), "relatório do dia com resumo, formas e produtos");
	const somaFormas = r.json.porForma.reduce((a, f) => a + f.total, 0);
	ok(somaFormas === r.json.resumo.total, `soma por forma (${somaFormas}) = total do período (${r.json.resumo.total})`);
	ok(r.json.porDia.length === 1 && r.json.porDia[0].dia === hoje, "vendas agrupadas no dia de Brasília");
	const totalB = r.json.resumo.total;
	ok((await M(`/relatorios?de=${hoje}&ate=${hoje}`)).json.resumo.total !== totalB || totalB === 0, "relatório de outra loja não mistura vendas");
	ok((await B(`/relatorios?de=${hoje}&ate=2020-01-01`)).status === 400, "período invertido recusado");
	ok((await B(`/relatorios?de=2020-01-01&ate=${hoje}`)).status === 422, "período maior que 400 dias recusado");
	const me = (await A("/auth/me")).json.user;
	if (me.papel === "OPERADOR") ok((await A(`/relatorios?de=${hoje}&ate=${hoje}`)).status === 403, "operador não vê relatórios");
	const res = await fetch(`${BASE}/relatorios/vendas.csv?de=${hoje}&ate=${hoje}`, { headers: { cookie: B.cookie() } });
	const bytes = new Uint8Array(await res.arrayBuffer());
	const texto = new TextDecoder().decode(bytes);
	ok(res.headers.get("content-type")?.includes("text/csv") && bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf && texto.includes("Data/hora;Situação"), "CSV de vendas para Excel (UTF-8 com BOM, separador ;)");
	r = await B(`/relatorios/contador?mes=${mes}`);
	ok(r.status === 200 && Array.isArray(r.json.notas), "lista de NFC-e do mês para o contador");
	const nNotas = r.json.notas.length;
	r = await B(`/relatorios/contador/preparar?mes=${mes}`, { method: "POST" });
	ok(r.status === 200 && r.json.faltam === 0, `XMLs do mês guardados (${r.json.baixados} baixados)`);
	r = await B(`/relatorios/contador/xmls?mes=${mes}`);
	ok(r.json.arquivos.length === nNotas && r.json.arquivos.every((a) => a.xml.includes(a.chave)), `${nNotas} XML(s) devolvidos, cada um com a sua chave`);
	ok((await B(`/relatorios/contador?mes=2026-13`)).status === 400, "mês inválido recusado");
}

// Reforma tributária (IBS/CBS)
{
	let r = await B("/tenant/fiscal/ibscbs");
	ok(r.status === 200 && r.json.loja.regime === "SIMPLES" && r.json.perfis.every((p) => p.ibscbs_cst === "000" && p.ibscbs_cclasstrib === "000001"), "perfis novos já vêm com 000/000001 (tributação integral)");
	ok(r.json.obrigatorioDesde === "2027-01-01" && r.json.prontidao.pendencias.some((p) => /DAS/.test(p)), "Simples: obrigatório em 01/01/2027 e aponta as alíquotas do DAS");
	ok((await B("/tenant/fiscal/ibscbs/aliquotas", { method: "PUT", body: { ibsSimplesPct: 0.5, cbsSimplesPct: 1.2, cbsPct: null, ibsUfPct: null, ibsMunPct: null } })).status === 200, "salva as alíquotas do DAS");
	ok((await B("/tenant/fiscal/ibscbs")).json.prontidao.pendencias.length === 0, "Simples com alíquotas: pronto para 2027");
	const perfil = r.json.perfis[0].id;
	ok((await B(`/tenant/fiscal/ibscbs/perfis/${perfil}`, { method: "PUT", body: { cst: "200", cclasstrib: "000001" } })).status === 400, "cClassTrib de outro CST recusado");
	ok((await M(`/tenant/fiscal/ibscbs/perfis/${perfil}`, { method: "PUT", body: { cst: "000", cclasstrib: "000001" } })).status === 404, "não altera perfil de outra loja");
	if ((await A("/auth/me")).json.user.papel === "OPERADOR") ok((await A("/tenant/fiscal/ibscbs")).status === 403, "operador não vê a configuração fiscal");
	r = await B("/tenant/fiscal/ibscbs/classificacoes");
	ok(r.status === 200 && r.json.tabela.some((t) => t.cst === "000" && t.classificacoes.some((c) => c.cClassTrib === "000001")), "tabela de CST/cClassTrib disponível");

	// Regime normal: o grupo IBSCBS sai em cada item (o emissor simulado rejeita com 1115 sem ele)
	const N = client();
	r = await N("/auth/signup", { body: { cnpj: `77888999${sfx}`, razaoSocial: "Mercado Normal Ltda", uf: "SP", regime: "NORMAL", nome: "Nina", email: `nina${sfx}@n.test`, senha: "senha1234", pin: "1234" } });
	ok(r.status === 201, "loja do regime normal criada");
	const prod = (await N("/products", { body: { descricao: "Arroz 5kg", codigo: "10", precoCent: 2990, unidade: "UN", ncm: "10063021" } })).json.id;
	await N("/caixa/abrir", { body: { fundoCent: 0 } });
	const vid = crypto.randomUUID();
	await N("/sales/sync", { body: { sales: [{ id: vid, tipo: "FISCAL", criadoEm: new Date().toISOString(), itens: [{ productId: prod, qtdMilesimos: 1000, precoCent: 2990 }], pagamentos: [{ forma: "PIX", valorCent: 2990, trocoCent: 0 }] }] } });
	r = await N(`/sales/${vid}/nfce`, { method: "POST" });
	ok(r.json.status === "AUTORIZADA", `regime normal: NFC-e autorizada com o grupo IBS/CBS (${r.json.status} ${r.json.mensagem ?? ""})`);
	const pn = (await N("/tenant/fiscal/ibscbs")).json;
	ok(pn.prontidao.pendencias.some((p) => /CBS/.test(p)), "regime normal: avisa que a CBS de 2027 precisa ser informada");
	await N(`/tenant/fiscal/ibscbs/perfis/${pn.perfis[0].id}`, { method: "PUT", body: { cst: "200", cclasstrib: "200028", reducaoPct: 60 } });
	ok((await N("/tenant/fiscal/ibscbs")).json.perfis[0].ibscbs_reducao_pct === 60, "perfil com redução de 60% salvo");
}

// Cupom: logotipo, mensagem e próxima NFC-e
{
	const P = client();
	let r = await P("/auth/signup", { body: { cnpj: `44555666${sfx}`, razaoSocial: "Loja do Cupom Ltda", uf: "SC", regime: "SIMPLES", nome: "Cris", email: `cris${sfx}@c.test`, senha: "senha1234", pin: "4321" } });
	ok(r.status === 201, "loja do cupom criada");
	r = await P("/tenant/cupom");
	ok(r.status === 200 && r.json.logoVersao === null && r.json.mensagem === "", "cupom começa sem logotipo e sem mensagem");
	ok((await P("/tenant/cupom", { method: "PUT", body: { mensagem: "a\nb\nc\nd", inicio: null, fim: null } })).status === 400, "mensagem com 4 linhas recusada");
	ok((await P("/tenant/cupom", { method: "PUT", body: { mensagem: "Oi", inicio: "2026-12-20", fim: "2026-12-10" } })).status === 400, "período invertido recusado");
	ok((await P("/tenant/cupom", { method: "PUT", body: { mensagem: "Boas Festas!\nFeliz 2027", inicio: "2026-12-01", fim: "2099-01-06" } })).status === 200, "mensagem de Boas Festas salva");
	r = await P("/auth/me");
	ok(r.json.tenant.cupom_mensagem === "Boas Festas!\nFeliz 2027" && r.json.tenant.cupom_msg_fim === "2099-01-06", "/me traz a mensagem do cupom");

	// logotipo: PNG 1x1
	const png = Uint8Array.from(atob("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAAAAAA6fptVAAAACklEQVR4nGNgAAAAAgABSK+kcQAAAABJRU5ErkJggg=="), (ch) => ch.charCodeAt(0));
	const subir = (corpo, tipo = "image/png") => fetch(BASE + "/tenant/cupom/logo", { method: "PUT", headers: { cookie: P.cookie(), "content-type": tipo }, body: corpo });
	ok((await subir("isto não é imagem", "text/plain")).status === 415, "arquivo que não é PNG/JPEG recusado");
	ok((await subir(new Uint8Array(210 * 1024).fill(1))).status === 413, "logotipo acima de 200 KB recusado");
	const up = await subir(png);
	const upj = await up.json();
	ok(up.status === 200 && /^[0-9a-f]{8}$/.test(upj.logoVersao) && typeof upj.devnota === "string", `logotipo salvo (${upj.devnota})`);
	const baixado = await fetch(`${BASE}/tenant/cupom/logo?v=${upj.logoVersao}`, { headers: { cookie: P.cookie() } });
	ok(baixado.status === 200 && (await baixado.arrayBuffer()).byteLength === png.length, "logotipo baixado igual ao enviado");
	ok((await fetch(`${BASE}/tenant/cupom/logo`)).status === 401, "logotipo exige login");
	ok((await fetch(`${BASE}/tenant/cupom/logo`, { headers: { cookie: B.cookie() } })).status === 404, "outra loja não vê este logotipo");
	ok((await P("/auth/me")).json.tenant.logo_versao === upj.logoVersao, "/me traz a versão do logotipo");
	// versão colorida da tela do caixa
	let tela = await fetch(BASE + "/tenant/cupom/logo/tela", { headers: { cookie: P.cookie() } });
	ok(tela.status === 200 && (await tela.arrayBuffer()).byteLength === png.length, "sem logotipo da tela, a tela usa o do cupom");
	const jpeg = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 4, 5]);
	r = await fetch(BASE + "/tenant/cupom/logo/tela", { method: "PUT", headers: { cookie: P.cookie(), "content-type": "image/jpeg" }, body: jpeg });
	ok(r.status === 200, "logotipo colorido da tela salvo");
	tela = await fetch(BASE + "/tenant/cupom/logo/tela", { headers: { cookie: P.cookie() } });
	ok(tela.headers.get("content-type") === "image/jpeg" && (await tela.arrayBuffer()).byteLength === jpeg.length, "tela recebe a versão colorida");
	ok((await fetch(BASE + "/tenant/cupom/logo/tela", { method: "PUT", headers: { cookie: P.cookie() }, body: new Uint8Array(410 * 1024).fill(1) })).status === 413, "logotipo da tela acima de 400 KB recusado");
	ok((await fetch(BASE + "/tenant/cupom/logo/tela", { headers: { cookie: B.cookie() } })).status === 404, "outra loja não vê o logotipo da tela");

	// próxima NFC-e
	const prod = (await P("/products", { body: { descricao: "Panetone", codigo: "1", precoCent: 3990, unidade: "UN", ncm: "19052090" } })).json.id;
	await P("/caixa/abrir", { body: { fundoCent: 0 } });
	const vender = async () => {
		const id = crypto.randomUUID();
		await P("/sales/sync", { body: { sales: [{ id, tipo: "FISCAL", criadoEm: new Date().toISOString(), itens: [{ productId: prod, qtdMilesimos: 1000, precoCent: 3990 }], pagamentos: [{ forma: "DINHEIRO", valorCent: 3990, trocoCent: 0 }] }] } });
		return (await P(`/sales/${id}/nfce`, { method: "POST" })).json;
	};
	r = await P("/tenant/numeracao");
	ok(r.json.proximo === 1 && r.json.minimo === 1 && r.json.serie === 1, "loja nova: próxima NFC-e nº 1");
	ok((await vender()).doc?.numero === 1, "primeira NFC-e nº 1");
	ok((await P("/tenant/numeracao", { method: "PUT", body: { proximo: 1 } })).status === 409, "não volta para número já emitido");
	ok((await P("/tenant/numeracao", { method: "PUT", body: { proximo: 1501 } })).status === 200, "continua a numeração do sistema anterior (1501)");
	ok((await vender()).doc?.numero === 1501, "NFC-e seguinte sai com nº 1501");
	r = await P("/tenant/numeracao");
	ok(r.json.proximo === 1502 && r.json.minimo === 1502, "próximo 1502 e mínimo 1502");
	ok((await P("/tenant/numeracao", { method: "PUT", body: { proximo: 1000 } })).status === 409, "não aceita número abaixo da última nota");
	ok((await P("/tenant/numeracao", { method: "PUT", body: { proximo: 0 } })).status === 400, "número zero recusado");

	r = await fetch(BASE + "/tenant/cupom/logo", { method: "DELETE", headers: { cookie: P.cookie() } });
	ok(r.status === 200 && (await P("/auth/me")).json.tenant.logo_versao === null, "logotipo removido");
	ok((await fetch(BASE + "/tenant/cupom/logo/tela", { headers: { cookie: P.cookie() } })).status === 404, "remover apaga também o logotipo da tela");

	// operador (troca de operador no mesmo caixa) não altera cupom nem numeração
	const op = (await P("/users", { body: { nome: "Op Cupom", papel: "OPERADOR", pin: "9876" } })).json;
	r = await P("/auth/pin", { body: { userId: op.id, pin: "9876" } });
	ok(r.status === 200 && (await P("/auth/me")).json.user.papel === "OPERADOR", "operador assumiu o caixa");
	ok((await P("/tenant/cupom", { method: "PUT", body: { mensagem: "x", inicio: null, fim: null } })).status === 403, "operador não altera a mensagem");
	ok((await P("/tenant/numeracao", { method: "PUT", body: { proximo: 9999 } })).status === 403, "operador não altera a numeração");
	ok((await P("/tenant/cupom")).status === 200, "operador lê a configuração do cupom (para imprimir)");
}

// Planos
{
	const Q = client(true);
	let r = await Q("/auth/signup", { body: { cnpj: `66777888${sfx}`, razaoSocial: "Loja do Plano Ltda", uf: "SP", nome: "Quim", email: `quim${sfx}@q.test`, senha: "senha1234", pin: "1234" } });
	ok(r.status === 201 && (await Q("/auth/me")).json.tenant.plano === "GRATIS" && (await Q("/auth/me")).json.cobranca.estado === "GRATIS", "loja nova começa no Plano Grátis");
	ok((await Q("/auth/me")).json.user.admin === false, "gerente comum não é administrador");
	r = await Q("/tenant/plano");
	ok(r.status === 200 && r.json.plano === "GRATIS" && r.json.planos.length === 5 && r.json.conta.totalCent === 0 && r.json.nfceMes === 0 && r.json.notaExtraCent === 69, "tela do plano: Grátis R$ 0,00, sem NFC-e");
	ok((await Q("/admin/lojas")).status === 403, "gerente comum não vê a administração");
	ok((await Q(`/admin/lojas/${(await Q("/auth/me")).json.tenant.id}/plano`, { method: "PUT", body: { plano: "PRATA" } })).status === 403, "gerente comum não muda o próprio plano");

	// 2 usuários no Básico
	ok((await Q("/users", { body: { nome: "Op 1", papel: "OPERADOR", pin: "1111" } })).status === 201, "Básico: 2º usuário aceito");
	r = await Q("/users", { body: { nome: "Op 2", papel: "OPERADOR", pin: "2222" } });
	ok(r.status === 409 && /2 usuários/.test(r.json?.erro ?? ""), "Básico: 3º usuário recusado");

	// NFC-e: no Treino pode (notas fictícias); fora dele o Básico não emite
	const pr = (await Q("/products", { body: { descricao: "Bala", codigo: "1", precoCent: 100, ncm: "17049020" } })).json.id;
	const venda = (tipo) => ({ id: crypto.randomUUID(), tipo, criadoEm: new Date().toISOString(), itens: [{ productId: pr, qtdMilesimos: 1000, precoCent: 100 }], pagamentos: [{ forma: "DINHEIRO", valorCent: 100 }] });
	ok((await Q("/sales/sync", { body: { sales: [venda("FISCAL")] } })).json.result[0].ok === true, "Básico no Treino: NFC-e fictícia liberada");
	r = await Q("/tenant", { method: "PUT", body: { ie: "123456789", devnotaCompanyUuid: crypto.randomUUID(), ambiente: "PRODUCAO" } });
	ok(r.status === 409 && /Plano Grátis não emite/.test(r.json?.erro ?? "") && (await Q("/tenant")).json.tenant.ambiente === "SANDBOX", "Plano Grátis: produção recusada");
	ok((await Q("/tenant", { method: "PUT", body: { ie: "123456789", devnotaCompanyUuid: crypto.randomUUID(), ambiente: "HOMOLOGACAO" } })).status === 200, "teste grátis: homologação liberada");
	ok((await ADM(`/admin/lojas/${(await Q("/auth/me")).json.tenant.id}/cobranca`, { method: "PUT", body: { cobranca: "ISENTA", motivo: "e2e" } })).status === 200, "administração isenta a loja (sai do teste grátis)");
	ok((await Q("/tenant", { method: "PUT", body: { ie: "123456789", devnotaCompanyUuid: crypto.randomUUID(), ambiente: "PRODUCAO" } })).status === 200, "fora do teste: Básico em produção");
	r = await Q("/sales/sync", { body: { sales: [venda("FISCAL"), venda("GERENCIAL")] } });
	ok(r.json.result[0].ok === false && /não emite NFC-e/.test(r.json.result[0].erro) && r.json.result[1].ok === true, "Básico em produção: NFC-e recusada, gerencial aceita");
	const g = venda("GERENCIAL");
	await Q("/sales/sync", { body: { sales: [g] } });
	ok((await Q(`/sales/${g.id}/nfce`, { body: {} })).status === 409, "Básico: não converte gerencial em NFC-e");

	// administrador muda para Essencial
	ok((await mudarPlano(Q, "OURO")).status === 400, "plano inexistente recusado");
	ok((await mudarPlano(Q, "ESSENCIAL")).status === 200 && (await Q("/auth/me")).json.tenant.plano === "ESSENCIAL", "administrador muda a loja para Essencial");
	ok((await Q("/users", { body: { nome: "Op 2", papel: "OPERADOR", pin: "2222" } })).status === 201, "Essencial: 3º usuário aceito");
	ok((await Q("/users", { body: { nome: "Op 3", papel: "OPERADOR", pin: "3333" } })).status === 409, "Essencial: 4º usuário recusado");
	ok((await Q("/sales/sync", { body: { sales: [venda("FISCAL")] } })).json.result[0].ok === true, "Essencial em produção: NFC-e aceita");
	r = await ADM("/admin/lojas");
	const loja = r.json?.lojas?.find((l) => l.razao_social === "Loja do Plano Ltda");
	ok(r.status === 200 && loja?.plano === "ESSENCIAL" && loja.usuarios === 3 && loja.conta.totalCent === 2900 && r.json.totalCent > 0, "administração lista a loja com plano, usuários e conta do mês");
	ok(loja && !("devnota_token_enc" in loja) && !("senha_hash" in loja), "administração não expõe segredos");
}


// Telefone da loja no cupom
{
	const A = client();
	await A("/auth/signup", { body: { cnpj: `22333444${sfx}`, razaoSocial: "Loja do Telefone Ltda", nomeFantasia: "Mercadinho A", uf: "SP", nome: "Tel", email: `tel${sfx}@t.test`, senha: "senha1234", pin: "1234" } });
	let r = await A("/tenant", { method: "PUT", body: { telefone: "(11) 98765-4321" } });
	ok(r.status === 200 && (await A("/auth/me")).json.tenant.telefone === "11987654321", "telefone da loja salvo (só dígitos)");
	ok((await A("/tenant", { method: "PUT", body: { telefone: "123" } })).status === 400, "telefone sem DDD recusado");
	ok((await A("/tenant", { method: "PUT", body: { nomeFantasia: "Mercadinho A" } })).status === 200 && (await A("/auth/me")).json.tenant.telefone === "11987654321", "salvar outra configuração mantém o telefone");
	await A("/tenant", { method: "PUT", body: { telefone: "" } });
	ok((await A("/auth/me")).json.tenant.telefone === null, "telefone removido");
	const me = (await A("/auth/me")).json.tenant;
	ok("logradouro" in me && "bairro" in me && "cep" in me && "ie" in me, "/me traz endereço e IE para o topo do cupom");
}

// DANFCE: dados para o QR Code e a autorização
{
	const D = client();
	await D("/auth/signup", { body: { cnpj: `33444555${sfx}`, razaoSocial: "Loja do DANFCE Ltda", uf: "SP", nome: "Dani", email: `dani${sfx}@d.test`, senha: "senha1234", pin: "1234" } });
	const pr = (await D("/products", { body: { descricao: "Agua", codigo: "1", precoCent: 300, ncm: "22011000" } })).json.id;
	const v = { id: crypto.randomUUID(), tipo: "FISCAL", criadoEm: new Date().toISOString(), itens: [{ productId: pr, qtdMilesimos: 1000, precoCent: 300 }], pagamentos: [{ forma: "PIX", valorCent: 300 }] };
	await D("/sales/sync", { body: { sales: [v] } });
	const r = await D(`/sales/${v.id}/nfce`, { body: {} });
	const doc = r.json?.doc;
	ok(r.status === 200 && doc?.qrcode_url && doc.autorizado_em && doc.ambiente === "SANDBOX" && "protocolo" in doc && "url_consulta" in doc, "emissão devolve QR Code, autorização e ambiente para o DANFCE");
	const de = (await D(`/sales/${v.id}`)).json.docs.at(-1);
	ok(de.autorizado_em && de.ambiente === "SANDBOX" && "url_consulta" in de, "reimpressão traz os mesmos dados do DANFCE");
	const again = await D(`/sales/${v.id}/nfce`, { body: {} });
	ok(again.json?.doc?.qrcode_url === doc.qrcode_url && again.json.doc.ambiente === "SANDBOX", "nota já autorizada devolve os dados do DANFCE (sem reemitir)");
}

// Estoque e importação do XML de compra
{
	const E = client();
	const cnpjE = `55443322${sfx}`;
	await E("/auth/signup", { body: { cnpj: cnpjE, razaoSocial: "Mercado do Estoque Ltda", uf: "SP", nome: "Edu", email: `edu${sfx}@e.test`, senha: "senha1234", pin: "1234" } });
	const coca = (await E("/products", { body: { descricao: "Coca 2L", ean: "7894900011517", precoCent: 1099, ncm: "22021000" } })).json.id;
	const estoque = async (id) => (await E("/estoque")).json.produtos.find((p) => p.id === id)?.estoque_milesimos;
	ok((await estoque(coca)) === null, "produto novo sem controle de estoque");
	ok((await E(`/estoque/${coca}`, { method: "PUT", body: { controlar: true, quantidade: 10000, minimo: 2000 } })).status === 200 && (await estoque(coca)) === 10000, "saldo inicial 10 UN");

	const venda = { id: crypto.randomUUID(), tipo: "GERENCIAL", criadoEm: new Date().toISOString(), itens: [{ productId: coca, qtdMilesimos: 3000, precoCent: 1099 }], pagamentos: [{ forma: "DINHEIRO", valorCent: 3297 }] };
	await E("/sales/sync", { body: { sales: [venda] } });
	ok((await estoque(coca)) === 7000, "venda de 3 baixa o estoque (10 → 7)");
	await E("/sales/sync", { body: { sales: [venda] } });
	ok((await estoque(coca)) === 7000, "mesma venda reenviada pela fila offline não baixa de novo");
	let r = await E(`/sales/${venda.id}/cancelar`, { body: { justificativa: "Cliente desistiu da compra" } });
	ok(r.status === 200 && (await estoque(coca)) === 10000, "venda cancelada devolve ao estoque (7 → 10)");

	const xml = `<nfeProc xmlns="http://www.portalfiscal.inf.br/nfe"><NFe><infNFe Id="NFe3526129988877700016655001000004567${sfx}4567" versao="4.00">
<ide><mod>55</mod><serie>1</serie><nNF>4567</nNF><dhEmi>2026-12-02T10:15:00-03:00</dhEmi></ide>
<emit><CNPJ>99888777000166</CNPJ><xNome>Distribuidora Bom Gosto Ltda</xNome></emit><dest><CNPJ>${cnpjE}</CNPJ></dest>
<det nItem="1"><prod><cProd>A-10</cProd><cEAN>7894900011517</cEAN><xProd>REFRIG COLA 2L CX 12</xProd><NCM>22021000</NCM><uCom>CX</uCom><qCom>3.0000</qCom><vUnCom>59.88</vUnCom><vProd>179.64</vProd></prod></det>
<det nItem="2"><prod><cProd>B-7</cProd><cEAN>SEM GTIN</cEAN><xProd>QUEIJO MUSSARELA</xProd><NCM>04061010</NCM><uCom>KG</uCom><qCom>2.3500</qCom><vUnCom>38.90</vUnCom><vProd>91.42</vProd></prod></det>
<total><ICMSTot><vNF>271.06</vNF></ICMSTot></total></infNFe></NFe></nfeProc>`;
	const previa = async () => fetch(BASE + "/estoque/nfe/previa", { method: "POST", headers: { cookie: E.cookie(), "content-type": "application/xml" }, body: xml }).then(async (x) => ({ status: x.status, json: await x.json() }));
	r = await previa();
	ok(r.status === 200 && r.json.itens.length === 2 && r.json.itens[0].sugestao?.id === coca && r.json.itens[1].sugestao === null && r.json.itens[1].unidadePdv === "KG", "prévia: reconhece a Coca pelo código de barras; queijo é novo");
	ok(r.json.jaImportadaEm === null && r.json.outroDestinatario === false && r.json.nfe.fornecedor.nome === "Distribuidora Bom Gosto Ltda", "prévia: nota nova, destinada a esta loja");
	const itens = [
		{ n: 1, productId: coca, fator: 12 },
		{ n: 2, novo: { descricao: "Queijo mussarela", precoCent: 5990, unidade: "KG", ncm: "04061010" }, fator: 1 },
	];
	r = await E("/estoque/nfe/importar", { body: { xml, itens } });
	ok(r.status === 200 && r.json.itens === 2 && r.json.criados === 1, "importação: 2 itens, 1 produto cadastrado");
	const prods = (await E("/estoque")).json.produtos;
	const c2 = prods.find((p) => p.id === coca), queijo = prods.find((p) => p.descricao === "Queijo mussarela");
	ok(c2.estoque_milesimos === 10000 + 36000 && c2.custo_cent === 499, "Coca: 3 caixas × 12 = +36 UN, custo R$ 59,88 / 12 = R$ 4,99");
	ok(queijo?.estoque_milesimos === 2350 && queijo.custo_cent === 3890 && queijo.unidade === "KG", "queijo cadastrado com 2,350 KG e custo");
	ok((await E("/estoque/nfe/importar", { body: { xml, itens } })).status === 409 && (await estoque(coca)) === 46000, "a mesma NF-e não entra duas vezes");
	ok((await previa()).json.jaImportadaEm !== null, "prévia avisa que a nota já foi importada");
	r = await fetch(BASE + "/estoque/nfe/previa", { method: "POST", headers: { cookie: E.cookie() }, body: "<html/>" });
	ok(r.status === 400, "arquivo que não é NF-e recusado");
	ok((await E(`/estoque/${coca}/entrada`, { body: { qtdMilesimos: 4000, motivo: "Bonificação" } })).status === 200 && (await estoque(coca)) === 50000, "entrada manual +4");
	const movs = (await E(`/estoque/${coca}/movimentos`)).json.movimentos.map((m) => m.tipo);
	ok(["ENTRADA", "COMPRA", "CANCELAMENTO", "VENDA", "AJUSTE"].every((t) => movs.includes(t)), `histórico com todos os movimentos (${movs.join(", ")})`);
	ok((await E(`/estoque/${coca}`, { method: "PUT", body: { controlar: false } })).status === 200 && (await estoque(coca)) === null, "desligar o controle de estoque");
	const B2 = client();
	await B2("/auth/signup", { body: { cnpj: `55443321${sfx}`, razaoSocial: "Outra Loja Ltda", uf: "SP", nome: "Outro", email: `outro${sfx}@e.test`, senha: "senha1234", pin: "1234" } });
	ok((await B2(`/estoque/${coca}`, { method: "PUT", body: { controlar: true, quantidade: 1 } })).status === 404, "outra loja não mexe no estoque desta");
}

// Estoque inicial no cadastro, inutilização de numeração, clientes/fiado e painel do dono
{
	const N = client(), O = client();
	const cnpjN = `33221100${sfx}`;
	const sN = await N("/auth/signup", { body: { cnpj: cnpjN, razaoSocial: "Mercearia do Fiado Ltda", uf: "SP", nome: "Nina", email: `fiado${sfx}@f.test`, senha: "senha1234", pin: "1234" } });
	ok(sN.status === 201, `loja do fiado criada (${sN.status} ${JSON.stringify(sN.json)})`);
	await O("/auth/signup", { body: { cnpj: `33221199${sfx}`, razaoSocial: "Outra Loja Ltda", uf: "SP", nome: "Otto", email: `otto${sfx}@o.test`, senha: "senha1234", pin: "1234" } });

	// Estoque inicial direto no cadastro
	let r = await N("/products", { body: { descricao: "Arroz 5kg", precoCent: 2500, ncm: "10063021", estoqueInicialMilesimos: 12000, custoCent: 1800 } });
	const arroz = r.json.id;
	const rEst = await N("/estoque");
	let est = rEst.json?.produtos?.find((p) => p.id === arroz);
	ok(r.status === 201 && rEst.status === 200 && est?.estoque_milesimos === 12000 && est.custo_cent === 1800, "produto cadastrado já com estoque inicial 12 e custo");
	ok((await N(`/estoque/${arroz}/movimentos`)).json.movimentos.some((m) => m.tipo === "AJUSTE" && m.motivo === "Saldo inicial"), "estoque inicial fica no histórico como saldo inicial");
	const semEst = (await N("/products", { body: { descricao: "Sacola", precoCent: 10, ncm: "39232190" } })).json.id;
	ok((await N("/estoque")).json.produtos.find((p) => p.id === semEst)?.estoque_milesimos === null, "sem estoque inicial: produto continua sem controle");

	// Inutilização: nota rejeitada (nº 1) e autorizada (nº 2)
	const ruimN = (await N("/products", { body: { descricao: "NCM errado", precoCent: 500, ncm: "00000000" } })).json.id;
	const fiscal = (id, prod, valor) => ({ id, tipo: "FISCAL", criadoEm: new Date().toISOString(), itens: [{ productId: prod, qtdMilesimos: 1000, precoCent: valor }], pagamentos: [{ forma: "PIX", valorCent: valor }] });
	const rej = crypto.randomUUID(), boa = crypto.randomUUID();
	await N("/sales/sync", { body: { sales: [fiscal(rej, ruimN, 500), fiscal(boa, arroz, 2500)] } });
	ok((await N(`/sales/${rej}/nfce`, { method: "POST" })).status === 422, "nota nº 1 rejeitada");
	ok((await N(`/sales/${boa}/nfce`, { method: "POST" })).json.doc?.numero === 2, "nota nº 2 autorizada");
	r = await N("/tenant/numeracao/inutilizacoes");
	ok(r.status === 200 && r.json.sobras.length === 1 && r.json.sobras[0].inicial === 1 && r.json.sobras[0].rejeitada, `nº 1 aparece para inutilizar (${JSON.stringify(r.json.sobras)})`);
	const serieN = r.json.serie;
	const inut = (a, b, justificativa = "Numeracao nao utilizada por rejeicao da SEFAZ") => N("/tenant/numeracao/inutilizar", { body: { serie: serieN, numeroInicial: a, numeroFinal: b, justificativa } });
	ok((await inut(1, 1, "curta")).status === 400, "justificativa curta recusada");
	ok((await inut(2, 2)).status === 422, "não inutiliza número com nota autorizada");
	ok((await inut(5, 4)).status === 400 || (await inut(5, 4)).status === 422, "faixa invertida recusada");
	ok((await inut(10, 1200)).status === 422, "mais de 1000 números recusado");
	r = await inut(1, 1);
	ok(r.status === 200 && r.json.status === "INUTILIZADA", `nº 1 inutilizado (${JSON.stringify(r.json)})`);
	r = await inut(1, 1);
	ok(r.status === 422, `não inutiliza a mesma faixa duas vezes (${r.status} ${JSON.stringify(r.json)})`);
	r = await N("/tenant/numeracao/inutilizacoes");
	ok(r.json.sobras.length === 0 && r.json.historico.length === 1 && r.json.historico[0].status === "INUTILIZADA", "sequência completa e inutilização no histórico");
	ok((await O("/tenant/numeracao/inutilizacoes")).json.historico.length === 0, "outra loja não vê as inutilizações");
	// faixa à frente da numeração: o próximo número pula para depois dela
	ok((await inut(3, 4)).status === 200 && (await N("/tenant/numeracao")).json.proximo === 5, "inutilizar 3 e 4 (à frente) faz a próxima NFC-e ser a nº 5");
	// venda rejeitada corrigida depois da inutilização recebe número novo
	await N(`/products/${ruimN}`, { method: "PUT", body: { descricao: "NCM certo", precoCent: 500, ncm: "22021000" } });
	r = await N(`/sales/${rej}/nfce`, { method: "POST" });
	ok(r.status === 200 && r.json.doc?.numero === 5, `venda rejeitada reenviada sai com número novo (${r.json.doc?.numero})`);

	// Clientes e fiado
	ok((await N("/clientes", { body: { nome: "Zé", documento: "123" } })).status === 400, "CPF inválido recusado");
	r = await N("/clientes", { body: { nome: "José da Silva", documento: "529.982.247-25", telefone: "(11) 98888-7777", limiteCent: 20000 } });
	const ze = r.json.cliente;
	ok(r.status === 201 && ze.documento === "52998224725" && ze.telefone === "11988887777" && ze.limite_cent === 20000 && ze.saldo_cent === 0, "cliente cadastrado com limite de R$ 200");
	ok((await N("/clientes", { body: { nome: "Outro José", documento: "52998224725" } })).status === 409, "CPF repetido recusado");
	ok((await O("/clientes")).json.clientes.length === 0, "outra loja não vê os clientes");
	r = await N("/clientes", { body: { nome: "Maria do Caderno", saldoInicialCent: 1200 } });
	const ext = (await N(`/clientes/${r.json.cliente?.id}/extrato`)).json;
	ok(r.status === 201 && r.json.cliente.saldo_cent === 1200 && ext.movimentos.length === 1 && ext.movimentos[0].valor_cent === 1200, "cadastro com dívida inicial de R$ 12 lança no saldo e no extrato");
	const fiado = (id, valor, extra = {}) => ({ id, tipo: "GERENCIAL", criadoEm: new Date().toISOString(), customerId: ze.id, itens: [{ productId: arroz, qtdMilesimos: 1000, precoCent: valor }], pagamentos: [{ forma: "FIADO", valorCent: valor }], ...extra });
	const f1 = fiado(crypto.randomUUID(), 2500);
	r = await N("/sales/sync", { body: { sales: [f1] } });
	await N("/sales/sync", { body: { sales: [f1] } }); // reenvio da fila offline
	const saldo = async () => (await N(`/clientes/${ze.id}/extrato`)).json.cliente.saldo_cent;
	ok(r.json.result[0].ok && (await saldo()) === 2500, "venda no fiado lança R$ 25 na conta (reenvio não duplica)");
	r = await N("/sales/sync", { body: { sales: [fiado(crypto.randomUUID(), 2500, { customerId: null })] } });
	ok(r.json.result[0].ok === false && /sem cliente/.test(r.json.result[0].erro), "fiado sem cliente recusado");
	r = await O("/sales/sync", { body: { sales: [{ ...fiado(crypto.randomUUID(), 100), itens: [{ productId: (await O("/products", { body: { descricao: "x1", precoCent: 100, ncm: "22021000" } })).json.id, qtdMilesimos: 1000, precoCent: 100 }] }] } });
	ok(r.json.result[0].ok === false && /Cliente não pertence/.test(r.json.result[0].erro), "outra loja não vende no fiado para cliente desta loja");
	const f2 = fiado(crypto.randomUUID(), 2500);
	await N("/sales/sync", { body: { sales: [f2] } });
	ok((await saldo()) === 5000, "segunda compra: deve R$ 50");
	ok((await N(`/sales/${f2.id}/cancelar`, { body: {} })).json.status === "CANCELADA" && (await saldo()) === 2500, "venda cancelada sai da conta do cliente");
	ok((await N(`/clientes/${ze.id}/pagamento`, { body: { valorCent: 1000, forma: "DINHEIRO" } })).status === 409, "sem caixa aberto não recebe pagamento");
	await N("/caixa/abrir", { body: { fundoCent: 5000 } });
	ok((await N(`/clientes/${ze.id}/pagamento`, { body: { valorCent: 3000, forma: "DINHEIRO" } })).status === 422, "pagamento maior que a dívida recusado");
	r = await N(`/clientes/${ze.id}/pagamento`, { body: { valorCent: 1000, forma: "DINHEIRO" } });
	ok(r.status === 201 && r.json.cliente.saldo_cent === 1500, "recebeu R$ 10 em dinheiro: ainda deve R$ 15");
	const f3 = fiado(crypto.randomUUID(), 2500, { pagamentos: [{ forma: "DINHEIRO", valorCent: 1000 }, { forma: "FIADO", valorCent: 1500 }] });
	await N("/sales/sync", { body: { sales: [f3] } });
	const cx = (await N("/caixa")).json.caixa;
	ok(cx.esperado.DINHEIRO === 5000 + 1000 + 1000 && cx.fiado === 1500 && cx.recebimentosFiado.DINHEIRO === 1000, `caixa: fundo + venda em dinheiro + fiado recebido; fiado fora da gaveta (${JSON.stringify(cx.esperado)})`);
	ok((await saldo()) === 3000, "venda parte dinheiro, parte fiado: só o fiado vai para a conta");
	ok((await N(`/clientes/${ze.id}/ajuste`, { body: { valorCent: -5000, obs: "perdão" } })).status === 422, "ajuste não deixa o saldo negativo");
	ok((await N(`/clientes/${ze.id}/ajuste`, { body: { valorCent: -500, obs: "desconto de pontualidade" } })).status === 200 && (await saldo()) === 2500, "ajuste do gerente");
	const tipos = (await N(`/clientes/${ze.id}/extrato`)).json.movimentos.map((m) => m.tipo);
	ok(["COMPRA", "ESTORNO", "PAGAMENTO", "AJUSTE"].every((t) => tipos.includes(t)), `extrato com compras, estorno, pagamento e ajuste (${tipos.join(",")})`);
	ok((await N(`/clientes/${ze.id}`, { method: "PUT", body: { nome: ze.nome, ativo: false } })).status === 422, "não desativa cliente que ainda deve");
	r = await N(`/clientes/${ze.id}/compra/${f1.id}`);
	ok(r.status === 200 && r.json.itens[0].descricao === "Arroz 5kg", "itens de uma compra no fiado");

	// Lançar no fiado sem produto (F7 › Lançar no fiado)
	ok((await N(`/clientes/${ze.id}/lancamento`, { body: { valorCent: 1000, descricao: "x" } })).status === 400, "lançamento sem descrição recusado");
	const opN = (await N("/users", { body: { nome: "Olga Caixa", pin: "8642" } })).json.id;
	const K = client();
	await K("/auth/login", { body: { email: `fiado${sfx}@f.test`, senha: "senha1234" } });
	await K("/auth/pin", { body: { userId: opN, pin: "8642" } });
	r = await K(`/clientes/${ze.id}/lancamento`, { body: { valorCent: 18000, descricao: "Compras do mês" } });
	ok(r.status === 422 && /limite/.test(r.json.erro ?? "") && (await saldo()) === 2500, `operador não passa do limite (${r.status} ${r.json.erro})`);
	r = await K(`/clientes/${ze.id}/lancamento`, { body: { valorCent: 2000, descricao: "Botijão de gás" } });
	ok(r.status === 201 && r.json.cliente.saldo_cent === 4500, "operador lança R$ 20 no fiado sem produto");
	const lanc = (await N(`/clientes/${ze.id}/extrato`)).json.movimentos.find((m) => m.obs === "Botijão de gás");
	ok(lanc?.tipo === "COMPRA" && lanc.valor_cent === 2000 && !lanc.sale_id && lanc.usuario === "Olga Caixa", "lançamento no extrato como compra, com a descrição e quem lançou");
	r = await N(`/clientes/${ze.id}/lancamento`, { body: { valorCent: 20000, descricao: "Material da reforma" } });
	ok(r.status === 201 && r.json.cliente.saldo_cent === 24500, "gerente pode passar do limite");
	ok((await O(`/clientes/${ze.id}/lancamento`, { body: { valorCent: 100, descricao: "Outra loja" } })).status === 404, "outra loja não lança no fiado deste cliente");
	await N(`/clientes/${ze.id}/ajuste`, { body: { valorCent: -22000, obs: "desfaz o teste de lançamento" } }); // volta a R$ 25 para o painel abaixo

	// NFC-e no fiado (crédito loja)
	const ff = fiado(crypto.randomUUID(), 2500, { tipo: "FISCAL" });
	await N("/sales/sync", { body: { sales: [ff] } });
	ok((await N(`/sales/${ff.id}/nfce`, { method: "POST" })).json.status === "AUTORIZADA", "NFC-e com pagamento no fiado autorizada");

	// Painel do dono
	r = await N("/relatorios/painel");
	ok(r.status === 200 && r.json.hoje.vendas >= 4 && r.json.porForma.some((f) => f.forma === "FIADO") && r.json.alertas.fiado.total === 6200 && r.json.alertas.fiado.clientes === 2 && r.json.caixas.length === 1 && r.json.ultimas.length > 0,
		`painel: vendas de hoje, formas, fiado a receber e caixa aberto (${JSON.stringify({ hoje: r.json.hoje, fiado: r.json.alertas.fiado })})`);
	ok((await O("/relatorios/painel")).json.alertas.fiado.total === 0, "painel da outra loja não mistura dados");
}

// Termos de uso, esqueci minha senha, bloqueio do login e importação de produtos por planilha
{
	const T = client();
	const email = `tina${sfx}@t.test`;
	const base = { cnpj: `13579246${sfx}`, razaoSocial: "Loja da Senha Ltda", uf: "SP", nome: "Tina", email, senha: "senha1234", pin: "1234" };
	r = await T("/auth/signup", { body: { ...base, aceiteTermos: false } });
	ok(r.status === 400, "sem aceitar os termos a loja não é criada");
	ok((await T("/auth/signup", { body: base })).status === 201, "loja criada aceitando os termos");

	// Importação da planilha
	ok((await T("/products", { body: { descricao: "Arroz antigo", ean: "7891000100103", precoCent: 2000, ncm: "10063021" } })).status === 201, "produto já cadastrado antes da planilha");
	r = await T("/products/importar", {
		body: {
			itens: [
				{ ean: "7891000100103", codigo: "001", descricao: "Arroz Tipo 1 5kg", precoCent: 2790, unidade: "UN", ncm: "10063021", estoqueMilesimos: 99000 },
				{ codigo: "002", descricao: "Pão francês", precoCent: 1599, unidade: "KG", ncm: "19059090", estoqueMilesimos: 2350, custoCent: 900 },
			],
		},
	});
	ok(r.status === 200 && r.json.criados === 1 && r.json.atualizados === 1, `planilha: 1 novo e 1 atualizado (${JSON.stringify(r.json)})`);
	const prods = (await T("/products")).json.products;
	const arroz = prods.find((p) => p.ean === "7891000100103"), pao = prods.find((p) => p.codigo === "002");
	ok(prods.length === 2 && arroz.preco_cent === 2790 && arroz.descricao === "Arroz Tipo 1 5kg" && arroz.codigo === "001", "produto existente: preço, descrição e código atualizados");
	const est = (await T("/estoque")).json;
	const lista = est.produtos;
	const paoEst = lista.find((p) => p.id === pao.id), arrozEst = lista.find((p) => p.id === arroz.id);
	ok(paoEst?.estoque_milesimos === 2350 && arrozEst?.estoque_milesimos == null, "produto novo entra com o estoque da planilha; o existente não muda");
	r = await T("/products/importar", { body: { itens: Array.from({ length: 21 }, (_, i) => ({ descricao: `P${i}`, precoCent: 100, unidade: "UN", ncm: "10063021" })) } });
	ok(r.status === 400, "lote com mais de 20 linhas recusado");
	r = await T("/products/importar", { body: { itens: [{ ean: "7891000100103", codigo: "002", descricao: "Conflito", precoCent: 1, unidade: "UN", ncm: "10063021" }] } });
	const arroz2 = (await T("/products")).json.products.find((p) => p.id === arroz.id);
	ok(r.status === 200 && r.json.criados === 0 && r.json.atualizados === 0 && r.json.erros?.[0]?.indice === 0 && arroz2.preco_cent === 2790,
		`EAN de um produto com o código interno de outro: linha pulada e avisada, nada estragado (${JSON.stringify(r.json)})`);

	// Bloqueio do login por senha errada
	const L = client();
	for (let i = 0; i < 10; i++) await L("/auth/login", { body: { email, senha: "errada" } });
	r = await L("/auth/login", { body: { email, senha: "senha1234" } });
	ok(r.status === 429, "10 senhas erradas: login bloqueado por 15 minutos (até com a senha certa)");

	// Esqueci minha senha
	const R = client();
	r = await R("/auth/esqueci", { body: { email: `ninguem${sfx}@t.test` } });
	ok(r.status === 200 && !r.json.devLink, "e-mail sem conta: mesma resposta, sem link");
	r = await R("/auth/esqueci", { body: { email } });
	const token = r.json?.devLink && new URL(r.json.devLink).searchParams.get("redefinir");
	ok(r.status === 200 && !!token, "pedido de nova senha gera o link (no dev ele volta na resposta)");
	ok((await R("/auth/redefinir", { body: { token, senha: "curta" } })).status === 400, "nova senha curta recusada");
	ok((await R("/auth/redefinir", { body: { token: "x".repeat(43), senha: "nova-senha-123" } })).status === 400, "link inventado recusado");
	r = await R("/auth/redefinir", { body: { token, senha: "nova-senha-123" } });
	ok(r.status === 200 && (await R("/auth/me")).status === 200, "nova senha salva e já entra");
	ok((await T("/auth/me")).status === 401, "sessões antigas derrubadas ao trocar a senha");
	ok((await R("/auth/redefinir", { body: { token, senha: "outra-senha-123" } })).status === 400, "link só vale uma vez");
	ok((await client()("/auth/login", { body: { email, senha: "senha1234" } })).status === 401, "senha antiga não entra mais");
	ok((await client()("/auth/login", { body: { email, senha: "nova-senha-123" } })).status === 200, "senha nova entra (e o bloqueio por tentativas foi liberado)");
	for (let i = 0; i < 2; i++) await R("/auth/esqueci", { body: { email } });
	r = await R("/auth/esqueci", { body: { email } });
	ok(r.status === 200 && !r.json.devLink, "mais de 3 pedidos na mesma hora: não manda outro e-mail");
}

// Cobrança dos planos (Asaas simulado na porta 5199; só roda contra o dev server local)
{
	const fs = await import("node:fs");
	const vars = fs.existsSync(".dev.vars") ? fs.readFileSync(".dev.vars", "utf8") : "";
	const v = (k) => vars.match(new RegExp(`^${k}=(.*)$`, "m"))?.[1]?.trim();
	if (!BASE.includes("localhost") || !v("ASAAS_WEBHOOK_TOKEN")) {
		console.log("ok - (cobrança: pulado, sem Asaas simulado)");
	} else {
		const http = await import("node:http");
		const m = { customers: [], subs: [], pays: [], n: 0 };
		const novoPay = (o) => { const p = { id: `pay_${sfx}_${++m.n}`, status: "PENDING", invoiceUrl: `https://asaas.test/i/${m.n}`, ...o }; m.pays.push(p); return p; };
		const srv = http.createServer(async (req, res) => {
			let corpo = "";
			for await (const ch of req) corpo += ch;
			const b = corpo ? JSON.parse(corpo) : {};
			const env = (st, j) => { res.writeHead(st, { "content-type": "application/json" }); res.end(JSON.stringify(j)); };
			if (req.headers.access_token !== v("ASAAS_API_KEY")) return env(401, { errors: [{ description: "chave inválida" }] });
			const u = new URL(req.url, "http://x");
			let x;
			if (req.method === "POST" && u.pathname === "/v3/customers") { x = { id: `cus_${sfx}_${++m.n}`, ...b }; m.customers.push(x); return env(200, x); }
			if (req.method === "POST" && u.pathname === "/v3/subscriptions") {
				x = { id: `sub_${sfx}_${++m.n}`, ...b }; m.subs.push(x);
				novoPay({ customer: b.customer, subscription: x.id, value: b.value, dueDate: b.nextDueDate, description: b.description });
				return env(200, x);
			}
			if ((x = u.pathname.match(/^\/v3\/subscriptions\/([^/]+)$/)) && req.method === "PUT") {
				const s = m.subs.find((s) => s.id === x[1]);
				if (!s) return env(404, { errors: [{ description: "assinatura inexistente" }] }); // de rodadas anteriores do teste
				const { updatePendingPayments, ...campos } = b; Object.assign(s, campos);
				if (updatePendingPayments) m.pays.filter((p) => p.subscription === s.id && p.status === "PENDING").forEach((p) => Object.assign(p, { value: b.value, description: b.description }));
				return env(200, s);
			}
			if ((x = u.pathname.match(/^\/v3\/subscriptions\/([^/]+)$/)) && req.method === "DELETE") {
				const s = m.subs.find((s) => s.id === x[1]);
				if (!s) return env(404, { errors: [{ description: "assinatura inexistente" }] });
				s.deleted = true;
				m.pays = m.pays.filter((p) => !(p.subscription === s.id && p.status === "PENDING"));
				return env(200, { deleted: true, id: s.id });
			}
			if ((x = u.pathname.match(/^\/v3\/subscriptions\/([^/]+)\/payments$/))) return env(200, { data: m.pays.filter((p) => p.subscription === x[1]) });
			if (u.pathname === "/v3/payments" && req.method === "GET") return env(200, { data: m.pays.filter((p) => p.customer === u.searchParams.get("customer")) });
			if (u.pathname === "/v3/payments" && req.method === "POST") return env(200, novoPay({ ...b }));
			if ((x = u.pathname.match(/^\/v3\/payments\/([^/]+)\/pixQrCode$/))) return env(200, { encodedImage: "iVBORw0KGgo=", payload: `00020126pix${x[1]}`, expirationDate: "2099-01-01 23:59:59" });
			if ((x = u.pathname.match(/^\/v3\/payments\/([^/]+)$/)) && req.method === "GET") {
				const p = m.pays.find((p) => p.id === x[1]);
				return p ? env(200, p) : env(404, { errors: [{ description: "cobrança inexistente" }] });
			}
			env(404, { errors: [{ description: "rota simulada inexistente" }] });
		});
		await new Promise((r) => srv.listen(5199, "127.0.0.1", r));
		const hoje = new Date(Date.now() - 3 * 3600e3).toISOString().slice(0, 10);
		const dia = (n) => new Date(Date.parse(`${hoje}T12:00:00Z`) + n * 86400e3).toISOString().slice(0, 10);
		const webhook = (evento, payment, token = v("ASAAS_WEBHOOK_TOKEN"), id = `evt_${Math.random().toString(36).slice(2)}`) =>
			fetch(BASE + "/webhooks/asaas", { method: "POST", headers: { "content-type": "application/json", "asaas-access-token": token }, body: JSON.stringify({ id, event: evento, payment }) }).then(async (r) => ({ status: r.status, json: await r.json() }));

		try {
			const F = client(true);
			const cnpjF = `66554433${sfx}`;
			await F("/auth/signup", { body: { cnpj: cnpjF, razaoSocial: "Loja Assinante Ltda", uf: "SP", nome: "Fábio", email: `fabio${sfx}@f.test`, senha: "senha1234", pin: "1234" } });
			let me = (await F("/auth/me")).json;
			ok(me.cobranca?.estado === "GRATIS" && !me.cobranca.bloqueado && me.tenant.plano === "GRATIS", "loja nova: Plano Grátis, sem teste");
			ok((await ADM(`/admin/lojas/${me.tenant.id}/cobranca`, { method: "PUT", body: { cobranca: "TESTE", testeAte: dia(13) } })).status === 200, "admin dá 14 dias de teste à loja");
			me = (await F("/auth/me")).json;
			ok(me.cobranca?.estado === "TESTE" && me.cobranca.diasTeste === 14 && me.cobranca.testeAte === dia(13) && !me.cobranca.bloqueado, "loja em teste: 14 dias");
			let pl = (await F("/tenant/plano")).json;
			ok(pl.cobranca.configurada === true && pl.cobranca.pagamentos.length === 0, "tela do plano: cobrança configurada, sem mensalidades");

			let r = await F("/tenant/plano/assinar", { body: { plano: "ESSENCIAL" } });
			ok(r.status === 200, `assinar Essencial (${r.status} ${JSON.stringify(r.json)})`);
			const cus = m.customers.find((c) => c.cpfCnpj === cnpjF), sub = m.subs.find((s) => s.customer === cus?.id);
			ok(cus?.name === "Loja Assinante Ltda" && cus.email === `fabio${sfx}@f.test` && cus.externalReference === me.tenant.id, "cliente criado no Asaas com CNPJ, razão social e e-mail do gerente");
			ok(sub?.value === 29 && sub.cycle === "MONTHLY" && sub.billingType === "UNDEFINED" && sub.nextDueDate === dia(14), "assinatura mensal de R$ 29, 1º vencimento no dia seguinte ao fim do teste");
			pl = (await F("/tenant/plano")).json;
			ok(pl.plano === "ESSENCIAL" && pl.cobranca.estado === "EM_DIA" && pl.cobranca.diasTeste === 14 && pl.cobranca.pagamentos[0]?.valor_cent === 2900 && pl.cobranca.pagamentos[0].link, "plano Essencial ativo, ainda no teste, mensalidade com link de pagamento");
			ok((await F("/tenant/plano/assinar", { body: { plano: "ESSENCIAL" } })).status === 409, "assinar o mesmo plano de novo é recusado");
			ok((await F("/tenant/plano/assinar", { body: { plano: "PRATA" } })).status === 200 && sub.value === 79 && m.customers.filter((c) => c.cpfCnpj === cnpjF).length === 1, "mudar para Prata: atualiza a mesma assinatura, sem cliente duplicado");
			ok((await F("/tenant/plano")).json.cobranca.pagamentos[0].valor_cent === 7900, "mensalidade em aberto passa para R$ 79");
			await F("/users", { body: { nome: "Op1", pin: "5551" } });
			await F("/users", { body: { nome: "Op2", pin: "5552" } });
			r = await F("/tenant/plano/assinar", { body: { plano: "BASICO" } });
			ok(r.status === 409 && /Desative usuários/.test(r.json.erro), "não desce para o Básico com 3 usuários ativos");
			r = await mudarPlano(F, "BASICO");
			ok(r.status === 409 && /Desative usuários/.test(r.json.erro), "administrador também respeita o limite de usuários");
			r = await mudarPlano(F, "ESSENCIAL");
			ok(r.status === 200 && r.json.assinou && sub.value === 29 && (await F("/tenant/plano")).json.plano === "ESSENCIAL", "administrador muda o plano do assinante e a assinatura no Asaas acompanha");
			ok((await mudarPlano(F, "PRATA")).status === 200 && sub.value === 79, "administrador volta o assinante para o Prata");

			const prodF = (await F("/products", { body: { descricao: "Pão", precoCent: 100, ncm: "19059090" } })).json.id;
			const atrasada = { id: `pay_atraso_${sfx}`, customer: cus.id, subscription: sub.id, value: 79, dueDate: dia(-10), status: "OVERDUE", invoiceUrl: "https://asaas.test/i/atraso", description: "Mensalidade" };
			ok((await webhook("PAYMENT_OVERDUE", atrasada, "token-errado-123")).status === 401, "webhook com token errado recusado");
			ok((await webhook("PAYMENT_OVERDUE", atrasada)).status === 200, "webhook: mensalidade vencida há 10 dias");
			me = (await F("/auth/me")).json;
			ok(me.cobranca.estado === "BLOQUEADA" && me.cobranca.bloqueado && me.cobranca.atrasoDesde === dia(-10), "10 dias de atraso (carência de 5): loja bloqueada");
			ok((await F("/products")).status === 402 && (await F("/tenant/plano")).status === 200, "bloqueada: cadastro fechado (402), tela do plano aberta para pagar");
			r = await F("/sales/sync", { body: { sales: [{ id: crypto.randomUUID(), tipo: "GERENCIAL", criadoEm: new Date().toISOString(), itens: [{ productId: prodF, qtdMilesimos: 1000, precoCent: 100 }], pagamentos: [{ forma: "DINHEIRO", valorCent: 100 }] }] } });
			ok(r.status === 200, `bloqueada: vendas já feitas offline ainda sobem (${r.status})`);
			r = await webhook("PAYMENT_RECEIVED", { ...atrasada, status: "RECEIVED", paymentDate: hoje });
			ok(r.status === 200 && (await F("/auth/me")).json.cobranca.bloqueado === false && (await F("/products")).status === 200, "pagou (webhook RECEIVED): desbloqueia na hora");
			await webhook("PAYMENT_OVERDUE", atrasada);
			ok((await F("/auth/me")).json.cobranca.estado === "EM_DIA", "evento de vencida chegando atrasado não desfaz o pagamento");
			ok((await webhook("PAYMENT_RECEIVED", { id: "pay_x", customer: "cus_de_outro_sistema", value: 10, dueDate: hoje, status: "RECEIVED" })).json.ignorado, "cobrança de outro cliente da conta Asaas é ignorada");
			atrasada.status = "RECEIVED";

			// Cobrança vencida há 2 dias: dentro da carência, avisa sem bloquear
			novoPay({ customer: cus.id, subscription: sub.id, value: 79, dueDate: dia(-2), description: "Mensalidade" });
			ok((await F("/tenant/plano/sincronizar", { body: {} })).status === 200, "\"Já paguei\": busca a situação no Asaas");
			me = (await F("/auth/me")).json;
			ok(me.cobranca.estado === "ATRASADA" && !me.cobranca.bloqueado && me.cobranca.bloqueiaEm === dia(4), "2 dias de atraso: aviso, bloqueio só depois da carência");

			// Plano Grátis: sem mensalidade e sem NFC-e
			r = await F("/tenant/plano/assinar", { body: { plano: "GRATIS" } });
			ok(r.status === 409 && /mensalidade vencida/.test(r.json.erro), "com mensalidade vencida não muda para o Grátis");
			const K = client(true);
			await K("/auth/signup", { body: { cnpj: `66554421${sfx}`, razaoSocial: "Loja Gratis Ltda", uf: "SP", nome: "Kika", email: `kika${sfx}@k.test`, senha: "senha1234", pin: "1234" } });
			const kid = (await K("/auth/me")).json.tenant.id;
			await ADM(`/admin/lojas/${kid}/cobranca`, { method: "PUT", body: { cobranca: "TESTE", testeAte: dia(-1) } });
			ok((await K("/products")).status === 402, "Grátis: loja com teste vencido está bloqueada");
			pl = (await K("/tenant/plano")).json;
			const gr = pl.planos.find((p) => p.codigo === "GRATIS");
			ok(gr && gr.precoCent === 0 && gr.nfceMes === 0 && gr.usuarios === pl.planos.find((p) => p.codigo === "BASICO").usuarios && pl.planos[0].codigo === "GRATIS", "Grátis no catálogo: R$ 0, sem NFC-e, usuários iguais ao MEI, primeiro da lista");
			r = await K("/tenant/plano/assinar", { body: { plano: "GRATIS" } });
			me = (await K("/auth/me")).json;
			ok(r.status === 200 && me.cobranca.estado === "GRATIS" && !me.cobranca.bloqueado && me.tenant.nfceMes === 0 && (await K("/products")).status === 200, "escolheu o Grátis: desbloqueia, sem NFC-e");
			ok(!m.customers.some((c) => c.cpfCnpj === `66554421${sfx}`), "Grátis não cria nada no Asaas");
			ok((await K("/tenant/plano/assinar", { body: { plano: "GRATIS" } })).status === 409, "Grátis de novo: já está no plano");
			ok((await ADM(`/admin/lojas/${kid}/nfce-franquia`, { method: "PUT", body: { nfceMes: 30 } })).status === 200 && (await K("/auth/me")).json.tenant.nfceMes === 0, "franquia especial não dá NFC-e no Grátis");
			await ADM(`/admin/lojas/${kid}/nfce-franquia`, { method: "PUT", body: { nfceMes: null } });
			r = await K("/tenant/plano/assinar", { body: { plano: "ESSENCIAL" } });
			const subK = m.subs.find((s) => s.customer === m.customers.find((c) => c.cpfCnpj === `66554421${sfx}`)?.id);
			ok(r.status === 200 && subK?.value === 29 && subK.nextDueDate === hoje && (await K("/auth/me")).json.cobranca.estado === "EM_DIA", "do Grátis para o Essencial: assinatura no Asaas vencendo hoje");
			r = await K("/tenant/plano/assinar", { body: { plano: "GRATIS" } });
			pl = (await K("/tenant/plano")).json;
			ok(r.status === 200 && subK.deleted && pl.plano === "GRATIS" && pl.cobranca.estado === "GRATIS" && !pl.cobranca.pagamentos.some((p) => p.status === "PENDING"), "assinante em dia volta ao Grátis: assinatura cancelada, sem mensalidade em aberto");
			r = await K("/tenant/plano/assinar", { body: { plano: "GRATIS" } });
			ok(r.status === 409, "Grátis de novo depois de cancelar: já está no plano");
			r = await mudarPlano(K, "BASICO");
			me = (await K("/auth/me")).json;
			ok(r.status === 200 && me.tenant.plano === "BASICO" && me.cobranca.estado === "TESTE" && me.cobranca.diasTeste === 14, "administrador libera plano pago para loja do Grátis: 14 dias de teste, sem cobrança");
				// Combo Loja Completa: Financeiro, Notas e Compras dentro do plano, numa mensalidade só
				ok((await K("/tenant/modulos/financeiro/experimentar", { body: {} })).status === 200, "Loja Completa: loja testa o Financeiro antes");
				ok((await K("/tenant/modulos/compras/contratar", { body: {} })).status === 200, "Loja Completa: loja paga o Compras à parte antes");
				const subCompK = m.subs.find((s) => s.externalReference === `${kid}:modulo:COMPRAS`);
				r = await K("/tenant/plano/assinar", { body: { plano: "COMPLETO" } });
				const subPlanoK = m.subs.find((s) => s.externalReference === kid && !s.deleted);
				ok(r.status === 200 && subPlanoK?.value === 69 && subCompK?.deleted, `assina o Loja Completa (R$ 69) e a assinatura avulsa do Compras é cancelada (${r.status} ${JSON.stringify(r.json)})`);
				me = (await K("/auth/me")).json;
				ok(["FINANCEIRO", "NOTAS", "OS", "COMPRAS"].every((x) => me.modulos.includes(x)) && !me.modulos.includes("ORCAMENTOS") && me.tenant.nfceMes === 50, `Loja Completa libera Financeiro, Notas (com OS) e Compras, com 50 notas (${me.modulos})`);
				let modsK = (await K("/tenant/modulos")).json.modulos;
				const mk = (x) => modsK.find((y) => y.modulo === x);
				ok(["FINANCEIRO", "NOTAS", "COMPRAS"].every((x) => mk(x).incluso && mk(x).liberado && !mk(x).podeTestar && mk(x).planoNome) && !mk("ORCAMENTOS").incluso && mk("ORCAMENTOS").podeTestar, "tela de adicionais: os três aparecem como incluídos no plano; Orçamentos continua à parte");
				r = await K("/tenant/modulos/notas/experimentar", { body: {} });
				ok(r.status === 409 && /já vem no seu plano/.test(r.json.erro), "adicional incluído não é testado à parte");
				ok((await K("/tenant/modulos/compras/contratar", { body: {} })).status === 409, "adicional incluído não é contratado à parte");
				ok((await K("/compras/config")).status === 200 && (await K("/financeiro/contas")).status === 200, "rotas do Compras e do Financeiro abertas no combo");
				ok((await K("/tenant/plano/assinar", { body: { plano: "ESSENCIAL" } })).status === 200 && subPlanoK.value === 29, "sai do combo para o Loja: mensalidade volta a R$ 29");
				me = (await K("/auth/me")).json;
				modsK = (await K("/tenant/modulos")).json.modulos;
				ok(!["FINANCEIRO", "NOTAS", "COMPRAS"].some((x) => me.modulos.includes(x)) && mk("COMPRAS").status === "CANCELADO" && !mk("COMPRAS").podeTestar && !m.subs.some((s) => s.externalReference?.startsWith(`${kid}:modulo:`) && !s.deleted), "fora do combo: os três ficam desligados, sem assinatura avulsa nova");
				ok((await K("/compras/config")).status === 404, "fora do combo: rotas do Compras somem");

			// Teste vencido e isenção pelo administrador
			const G = client(true);
			await G("/auth/signup", { body: { cnpj: `66554432${sfx}`, razaoSocial: "Loja Teste Ltda", uf: "SP", nome: "Gil", email: `gil${sfx}@g.test`, senha: "senha1234", pin: "1234" } });
			const gid = (await G("/auth/me")).json.tenant.id;
			ok((await ADM(`/admin/lojas/${gid}/cobranca`, { method: "PUT", body: { cobranca: "TESTE", testeAte: dia(-1) } })).status === 200, "admin ajusta o fim do teste");
			me = (await G("/auth/me")).json;
			ok(me.cobranca.estado === "TESTE_ACABOU" && (await G("/products")).status === 402, "teste acabou sem assinar: bloqueia");
			const lojaG = (await ADM("/admin/lojas")).json.lojas.find((l) => l.id === gid);
			ok(lojaG?.situacao?.estado === "TESTE_ACABOU", "tela Lojas mostra a situação da cobrança");
			ok((await ADM(`/admin/lojas/${gid}/cobranca`, { method: "PUT", body: { cobranca: "ISENTA" } })).status === 200 && (await G("/products")).status === 200, "admin isenta: libera");
			ok((await G("/tenant/plano/assinar", { body: { plano: "PRATA" } })).status === 409, "loja isenta não assina sozinha");
			ok((await ADM(`/admin/lojas/${me.tenant.id === gid ? (await F("/auth/me")).json.tenant.id : ""}/cobranca`, { method: "PUT", body: { cobranca: "ISENTA" } })).status === 409, "assinante não é isentado sem cancelar no Asaas");

			// Dia fixo de vencimento escolhido pelo administrador
			const proxDia = (diaN, de) => { const [a, mm, dd] = de.split("-").map(Number); return new Date(Date.UTC(a, mm - 1 + (dd > diaN ? 1 : 0), diaN, 12)).toISOString().slice(0, 10); };
			const H = client(true);
			const cnpjH = `66554431${sfx}`;
			await H("/auth/signup", { body: { cnpj: cnpjH, razaoSocial: "Loja Dia Fixo Ltda", uf: "SP", nome: "Hugo", email: `hugo${sfx}@h.test`, senha: "senha1234", pin: "1234" } });
			const hid = (await H("/auth/me")).json.tenant.id;
			await ADM(`/admin/lojas/${hid}/cobranca`, { method: "PUT", body: { cobranca: "TESTE", testeAte: dia(13) } });
			ok((await ADM(`/admin/lojas/${hid}/vencimento`, { method: "PUT", body: { dia: 31 } })).status === 400, "dia de vencimento só de 1 a 28");
			r = await ADM(`/admin/lojas/${hid}/vencimento`, { method: "PUT", body: { dia: 10 } });
			ok(r.status === 200 && r.json.proximoVencimento === null && (await H("/tenant/plano")).json.cobranca.diaVencimento === 10, "admin fixa o vencimento no dia 10 (loja ainda em teste)");
			ok((await H("/tenant/plano/assinar", { body: { plano: "BASICO" } })).status === 200, "loja com dia fixo assina");
			const subH = m.subs.find((s) => s.customer === m.customers.find((c) => c.cpfCnpj === cnpjH)?.id);
			ok(subH?.nextDueDate === proxDia(10, dia(14)), `1ª mensalidade no primeiro dia 10 depois do teste (${subH?.nextDueDate})`);
			const fid = (await F("/auth/me")).json.tenant.id;
			r = await ADM(`/admin/lojas/${fid}/vencimento`, { method: "PUT", body: { dia: 5 } });
			ok(r.status === 200 && sub.nextDueDate === r.json.proximoVencimento && r.json.proximoVencimento.endsWith("-05") && r.json.proximoVencimento > dia(14), `assinante: Asaas passa a vencer todo dia 5, depois da mensalidade já gerada (${r.status} ${JSON.stringify(r.json)} sub=${sub.nextDueDate})`);
			ok((await ADM(`/admin/lojas/${fid}/vencimento`, { method: "PUT", body: { dia: null } })).status === 200 && (await F("/tenant/plano")).json.cobranca.diaVencimento === null, "voltar ao vencimento automático");

			// Plano em cortesia (cliente estratégico) para uma loja que já paga
			ok((await ADM(`/admin/lojas/${hid}/cobranca`, { method: "PUT", body: { cobranca: "ISENTA", motivo: "Cliente estratégico" } })).status === 409, "assinante: cortesia só confirmando o cancelamento da assinatura");
			r = await ADM(`/admin/lojas/${hid}/cobranca`, { method: "PUT", body: { cobranca: "ISENTA", motivo: "Cliente estratégico - rede de lojas", cancelarAssinatura: true } });
			ok(r.status === 200 && subH?.deleted === true && !m.pays.some((p) => p.subscription === subH.id && p.status === "PENDING"), `cortesia cancela a assinatura no Asaas (${r.status} ${JSON.stringify(r.json)})`);
			let lojasAdm = (await ADM("/admin/lojas")).json;
			const lojaH = lojasAdm.lojas.find((l) => l.id === hid);
			ok(lojaH?.cobranca === "ISENTA" && lojaH.cortesia_motivo === "Cliente estratégico - rede de lojas" && lojaH.situacao.estado === "ISENTA", "tela Lojas: cortesia com o motivo");
			ok(lojasAdm.totalCent === lojasAdm.lojas.reduce((a, l) => a + (l.cobranca === "ISENTA" ? 0 : l.conta.totalCent), 0), "loja em cortesia fora do total a receber");
			ok((await H("/tenant/plano")).json.cobranca.estado === "ISENTA" && (await H("/products")).status === 200, "loja em cortesia usa normalmente");
			ok((await ADM(`/admin/lojas/${hid}/cobranca`, { method: "PUT", body: { cobranca: "TESTE", testeAte: dia(13) } })).status === 200, "encerrar cortesia: volta para teste");
			lojasAdm = (await ADM("/admin/lojas")).json;
			ok(lojasAdm.lojas.find((l) => l.id === hid)?.cortesia_motivo === null && (await H("/tenant/plano/assinar", { body: { plano: "BASICO" } })).status === 200, "sem cortesia: motivo limpo e a loja assina de novo");

			// Adicional pago → cortesia direto pela administração (cancela a assinatura do adicional)
			r = await H("/tenant/modulos/notas/contratar", { method: "POST" });
			const subNotas = m.subs.filter((x) => (x.externalReference ?? "").endsWith(":modulo:NOTAS")).at(-1);
			ok(r.status === 200 && subNotas && (await ADM("/admin/lojas")).json.lojas.find((l) => l.id === hid)?.modulos?.find((x) => x.modulo === "NOTAS")?.status === "ATIVO", `loja contrata NF-e/NFS-e (pago) (${r.status} ${JSON.stringify(r.json)})`);
			ok((await ADM(`/admin/lojas/${hid}/modulos/notas`, { method: "PUT", body: { acao: "CORTESIA" } })).status === 409, "pago: cortesia só confirmando o cancelamento");
			r = await ADM(`/admin/lojas/${hid}/modulos/notas`, { method: "PUT", body: { acao: "CORTESIA", cancelarAssinatura: true } });
			{
				const stNotas = (await ADM("/admin/lojas")).json.lojas.find((l) => l.id === hid)?.modulos?.find((x) => x.modulo === "NOTAS")?.status;
				const tela = await H("/nfse");
				ok(r.status === 200 && subNotas?.deleted === true && stNotas === "CORTESIA" && tela.status === 200, `pago → cortesia: assinatura do adicional cancelada, telas continuam liberadas (${r.status} ${JSON.stringify(r.json)} deleted=${subNotas?.deleted} status=${stNotas} nfse=${tela.status} ${JSON.stringify(tela.json).slice(0, 120)})`);
			}

			// Administrador assina pela loja
			const I = client(true);
			const cnpjI = `66554430${sfx}`;
			await I("/auth/signup", { body: { cnpj: cnpjI, razaoSocial: "Loja Assinada Pelo Admin Ltda", uf: "SP", nome: "Iris", email: `iris${sfx}@i.test`, senha: "senha1234", pin: "1234" } });
			const iid = (await I("/auth/me")).json.tenant.id;
			ok((await ADM(`/admin/lojas/${iid}/plano`, { method: "PUT", body: { plano: "ESSENCIAL" } })).status === 200 && !m.customers.some((c) => c.cpfCnpj === cnpjI), "admin muda o plano de loja em teste sem assinar: nada no Asaas");
			r = await ADM(`/admin/lojas/${iid}/plano`, { method: "PUT", body: { plano: "ESSENCIAL", assinar: true } });
			const cusI = m.customers.find((c) => c.cpfCnpj === cnpjI), subI = m.subs.find((x) => x.customer === cusI?.id);
			ok(r.status === 200 && cusI?.email === `iris${sfx}@i.test` && subI?.value === 29 && subI.nextDueDate === dia(14), "admin assina pela loja: cliente com o e-mail do gerente, 1ª mensalidade depois do teste");
			pl = (await I("/tenant/plano")).json;
			ok(pl.plano === "ESSENCIAL" && pl.cobranca.estado === "EM_DIA" && pl.cobranca.pagamentos[0]?.link, "gerente vê a assinatura e o link de pagamento na tela dele");
			ok((await ADM(`/admin/lojas/${gid}/plano`, { method: "PUT", body: { plano: "PRATA", assinar: true } })).status === 409, "loja isenta não é assinada sem antes dar um teste");

			// Administração › Planos: preço, franquia e usuários editáveis; assinaturas só mudam quando o admin manda
			r = await ADM("/admin/planos");
			const orig = r.json;
			ok(r.status === 200 && orig.planos.length === 5 && orig.notaExtraCent === 69 && orig.planos[4].precoCent === 7900 && orig.planos[3].precoCent === 6900 && orig.planos[0].codigo === "GRATIS", "admin vê a tabela de planos (padrão)");
			const compras0 = orig.adicionais?.find((a) => a.codigo === "COMPRAS");
			ok(orig.adicionais?.length === 7 && orig.adicionais.find((a) => a.codigo === "CARDAPIO")?.precoCent === 1900 && orig.adicionais.find((a) => a.codigo === "USUARIOS")?.precoCent === 990 && compras0?.precoCent === 3900 && compras0.notasMes === 120 && orig.adicionais.find((a) => a.codigo === "ORCAMENTOS")?.notasMes === undefined, "admin vê os adicionais (preço, teste e franquia do Compras)");
			ok((await F("/admin/planos")).status === 403, "gerente comum não vê nem altera os planos");
			const cfg = (mod = {}) => ({
				planos: Object.fromEntries(orig.planos.map((p) => [p.codigo, { nome: p.nome, precoCent: p.precoCent, usuarios: p.usuarios, nfceMes: p.nfceMes, descricao: p.descricao, ...(mod[p.codigo] ?? {}) }])),
				notaExtraCent: mod.extra ?? orig.notaExtraCent,
				pacotesNfce: mod.pacotes ?? orig.pacotesNfce,
				validadeCreditosDias: mod.validade ?? orig.validadeCreditosDias,
			});
			try {
				ok((await ADM("/admin/planos", { method: "PUT", body: cfg({ PRATA: { usuarios: 0 } }) })).status === 400, "plano com 0 usuários recusado");
				ok((await ADM("/admin/planos", { method: "PUT", body: { ...cfg(), adicionais: { FINANCEIRO: { precoCent: 50, testeDias: 7 } } } })).status === 400, "adicional abaixo de R$ 1,00 recusado");
				r = await ADM("/admin/planos", { method: "PUT", body: { ...cfg(), adicionais: { FINANCEIRO: { precoCent: 1200, testeDias: 10 }, COMPRAS: { precoCent: 2400, testeDias: 7, notasMes: 60 } } } });
				const modsF = (await F("/tenant/modulos")).json.modulos;
				const finF = modsF.find((x) => x.modulo === "FINANCEIRO"), comF = modsF.find((x) => x.modulo === "COMPRAS");
				ok(r.status === 200 && finF.precoCent === 1200 && finF.testeDias === 10 && comF.precoCent === 2400 && comF.notasMes === 60 && modsF.find((x) => x.modulo === "COMANDAS").precoCent === 1900, "adicionais editados valem para a loja (os não editados ficam no padrão)");
				r = await ADM("/admin/planos", { method: "PUT", body: cfg({ BASICO: { nfceMes: 10 } }) });
				ok((await ADM("/admin/planos")).json.adicionais.find((a) => a.codigo === "FINANCEIRO").precoCent === 1200, "salvar só os planos mantém os adicionais editados");
				r = await ADM("/admin/planos", { method: "PUT", body: cfg({ PRATA: { nome: "Prata Plus", precoCent: 8900, nfceMes: 150 }, BASICO: { nfceMes: 5 }, extra: 59 }) });
				ok(r.status === 200 && r.json.desatualizadas >= 1, `planos salvos; aponta assinaturas com preço antigo (${r.json.desatualizadas})`);
				pl = (await F("/tenant/plano")).json;
				const prata = pl.planos.find((p) => p.codigo === "PRATA");
				ok(prata.nome === "Prata Plus" && prata.precoCent === 8900 && prata.nfceMes === 150 && pl.notaExtraCent === 59, "tela do cliente já mostra os valores novos");
				ok(sub.value === 79, "assinatura existente não muda sozinha");
				r = await ADM("/admin/planos/aplicar-assinaturas", { body: {} });
				ok(r.status === 200 && r.json.atualizadas >= 1 && sub.value === 89 && /Prata Plus/.test(sub.description), `admin leva o preço novo à assinatura no Asaas (${r.json.atualizadas} atualizadas)`);
				ok(m.pays.filter((p) => p.subscription === sub.id && p.status === "PENDING").every((p) => p.value !== 89), "mensalidade já gerada fica com o valor antigo");
				ok((await ADM("/admin/planos")).json.desatualizadas === r.json.desatualizadas, "assinatura atualizada sai da lista de pendentes");
			} finally {
				const padraoAd = Object.fromEntries(orig.adicionais.map((a) => [a.codigo, { precoCent: a.precoCent, testeDias: a.testeDias, ...(a.notasMes !== undefined ? { notasMes: a.notasMes } : {}) }]));
				ok((await ADM("/admin/planos", { method: "PUT", body: { ...cfg(), adicionais: padraoAd } })).status === 200, "planos e adicionais voltam ao padrão");
			}

			// Notas avulsas: franquia acabou → NFC-e bloqueada; pacote por Pix libera na hora; cortesia do administrador
			ok(orig.pacotesNfce.join() === "5,10,25,50,100" && orig.validadeCreditosDias === 90, "pacotes padrão 5/10/25/50/100 e validade de 90 dias");
			ok((await ADM("/admin/planos", { method: "PUT", body: cfg({ pacotes: [] }) })).status === 400, "sem nenhum pacote recusado");
			const J = client(true);
			const cnpjJ = `66554429${sfx}`;
			await J("/auth/signup", { body: { cnpj: cnpjJ, razaoSocial: "Loja Notas Avulsas Ltda", uf: "SP", nome: "Júlia", email: `julia${sfx}@j.test`, senha: "senha1234", pin: "1234" } });
			const jid = (await J("/auth/me")).json.tenant.id;
			await ADM(`/admin/lojas/${jid}/plano`, { method: "PUT", body: { plano: "ESSENCIAL" } });
			d1Local(`UPDATE tenants SET cobranca = 'ASSINANTE' WHERE id = '${jid}';`);
			ok((await J("/tenant", { method: "PUT", body: { ie: "123456789", devnotaCompanyUuid: crypto.randomUUID(), ambiente: "PRODUCAO" } })).status === 200, "loja de notas avulsas em produção");
			const pj = (await J("/products", { body: { descricao: "Pão", codigo: "1", precoCent: 100, ncm: "19059090" } })).json.id;
			const vendaJ = () => ({ id: crypto.randomUUID(), tipo: "FISCAL", criadoEm: new Date().toISOString(), itens: [{ productId: pj, qtdMilesimos: 1000, precoCent: 100 }], pagamentos: [{ forma: "DINHEIRO", valorCent: 100 }] });
			r = await J("/tenant/nfce-creditos");
			ok(r.status === 200 && r.json.cota.franquia === 20 && r.json.cota.disponivel === 20 && r.json.pacotes.length === 5 && r.json.pacotes[0].valorCent === 345 && r.json.producao, "loja vê franquia 20, pacotes e preços (5 = R$ 3,45)");
			// 20 NFC-e de produção autorizadas neste mês (franquia esgotada)
			const sqlJ = [`INSERT INTO sales (tenant_id, id, user_id, tipo, status, total_cent, criado_em) SELECT '${jid}', 'sv-${sfx}', id, 'FISCAL', 'AUTORIZADA', 100, strftime('%Y-%m-%dT%H:%M:%fZ','now') FROM users WHERE tenant_id = '${jid}' LIMIT 1;`];
			for (let n = 1; n <= 20; n++)
				sqlJ.push(`INSERT INTO fiscal_docs (id, tenant_id, sale_id, serie, numero, status, ambiente, autorizado_em) VALUES ('fd-${sfx}-${n}', '${jid}', 'sv-${sfx}', 77, ${n}, 'AUTORIZADA', 'PRODUCAO', strftime('%Y-%m-%dT%H:%M:%fZ','now'));`);
			d1Local(sqlJ.join("\n"));
			r = await J("/tenant/nfce-creditos");
			ok(r.json.cota.usadas === 20 && r.json.cota.disponivel === 0, `franquia esgotada: 0 disponível (${JSON.stringify(r.json.cota)})`);
			const vb = vendaJ();
			ok((await J("/sales/sync", { body: { sales: [vb] } })).json.result[0].ok, "venda fiscal registrada no aparelho");
			r = await J(`/sales/${vb.id}/nfce`, { method: "POST" });
			ok(r.json.ok === false && r.json.status === "SEM_NOTAS" && /Plano e adicionais/.test(r.json.mensagem), `sem notas: NFC-e bloqueada (${r.json.status})`);
			let det = (await J(`/sales/${vb.id}`)).json.sale;
			ok(det.status === "GERENCIAL_CONCLUIDA" && det.pediu_nota === 1, "venda bloqueada vira gerencial com nota pedida (Pendências)");

			ok((await J("/tenant/nfce-creditos/comprar", { body: { quantidade: 7 } })).status === 400, "pacote fora da lista recusado");
			r = await J("/tenant/nfce-creditos/comprar", { body: { quantidade: 5 } });
			const payJ = m.pays.find((p) => p.externalReference === `${jid}:nfce:${r.json.id}`);
			ok(r.status === 201 && r.json.pix?.imagem && r.json.pix.copiaECola && payJ?.billingType === "PIX" && payJ.value === 3.45, `compra de 5 notas gera Pix de R$ 3,45 (${r.status})`);
			const lote5 = r.json.id;
			ok((await J(`/tenant/nfce-creditos/${lote5}`)).json.status === "AGUARDANDO_PAGAMENTO" && (await J("/tenant/nfce-creditos")).json.cota.disponivel === 0, "antes do Pix: nada liberado");
			ok((await webhook("PAYMENT_OVERDUE", { ...payJ, status: "OVERDUE", dueDate: dia(-3) })).status === 200 && !(await J("/auth/me")).json.cobranca.bloqueado, "Pix de pacote vencido não bloqueia a loja");
			ok(!(await J("/tenant/plano")).json.cobranca.pagamentos.some((p) => p.id === payJ.id), "pacote não aparece nas mensalidades");
			r = await webhook("PAYMENT_RECEIVED", { ...payJ, status: "RECEIVED" });
			ok(r.status === 200 && r.json.pacote === true, "webhook do Pix do pacote");
			r = await J("/tenant/nfce-creditos");
			ok(r.json.cota.saldo === 5 && r.json.cota.disponivel === 5 && r.json.cota.venceEm > new Date(Date.now() + 89 * 864e5).toISOString(), "pago: 5 notas liberadas na hora, valem 90 dias");
			await webhook("PAYMENT_RECEIVED", { ...payJ, status: "RECEIVED" });
			ok((await J("/tenant/nfce-creditos")).json.cota.saldo === 5, "webhook repetido não libera em dobro");
			r = await J(`/sales/${vb.id}/nfce`, { body: {} });
			ok(r.json.status !== "SEM_NOTAS" && /não configurado/.test(r.json.mensagem ?? ""), `com notas avulsas a NFC-e volta a seguir para o emissor (${r.json.mensagem})`);

			// compra liberada pela consulta da tela (sem webhook)
			r = await J("/tenant/nfce-creditos/comprar", { body: { quantidade: 10 } });
			m.pays.find((p) => p.externalReference === `${jid}:nfce:${r.json.id}`).status = "RECEIVED";
			ok((await J(`/tenant/nfce-creditos/${r.json.id}`)).json.status === "ATIVO" && (await J("/tenant/nfce-creditos")).json.cota.saldo === 15, "Pix confirmado na consulta da tela: +10 notas");

			// cortesia
			ok((await J(`/admin/lojas/${jid}/nfce-cortesia`, { body: { quantidade: 3 } })).status === 403, "gerente comum não dá cortesia");
			ok((await ADM(`/admin/lojas/${jid}/nfce-cortesia`, { body: { quantidade: 0 } })).status === 400, "cortesia de 0 notas recusada");
			r = await ADM(`/admin/lojas/${jid}/nfce-cortesia`, { body: { quantidade: 3, validadeDias: 30, observacao: "boas-vindas" } });
			ok(r.status === 201 && r.json.cota.saldo === 18, "admin libera 3 notas de cortesia");
			const lj = (await ADM("/admin/lojas")).json.lojas.find((l) => l.id === jid);
			ok(lj?.avulsas === 18, "tela Lojas mostra o saldo de avulsas");
			r = await ADM(`/admin/lojas/${jid}/nfce-creditos`);
			ok(r.json.lotes.some((l) => l.origem === "CORTESIA" && l.validade_dias === 30 && l.observacao === "boas-vindas"), "lote de cortesia com validade e observação");
			ok((await ADM(`/admin/lojas/${jid}/nfce-creditos/${r.json.lotes.find((l) => l.origem === "CORTESIA").id}`, { method: "DELETE" })).status === 200 && (await J("/tenant/nfce-creditos")).json.cota.saldo === 15, "cortesia retirada");
			ok((await ADM(`/admin/lojas/${jid}/nfce-creditos/${lote5}`, { method: "DELETE" })).status === 404, "pacote pago não pode ser retirado"); 

			// ajustes diretos do administrador: franquia mensal da loja e saldo de avulsas
			ok((await J(`/admin/lojas/${jid}/nfce-franquia`, { method: "PUT", body: { nfceMes: 50 } })).status === 403, "gerente comum não muda a franquia");
			r = await ADM(`/admin/lojas/${jid}/nfce-franquia`, { method: "PUT", body: { nfceMes: 50 } });
			ok(r.status === 200 && r.json.cota.franquia === 50 && r.json.cota.disponivel === 30 + 15, `franquia da loja 50: 30 do mês + 15 avulsas (${JSON.stringify(r.json.cota)})`);
			ok((await J("/auth/me")).json.tenant.nfceMes === 50 && (await J("/tenant/plano")).json.nfcePersonalizada === true, "loja vê a franquia especial");
			ok((await ADM("/admin/lojas")).json.lojas.find((l) => l.id === jid)?.nfceMes === 50, "tela Lojas mostra a franquia da loja");
			ok((await ADM(`/admin/lojas/${jid}/nfce-franquia`, { method: "PUT", body: { nfceMes: null } })).json.cota.franquia === 20, "vazio: volta à franquia do plano (20)");
			r = await ADM(`/admin/lojas/${jid}/nfce-saldo`, { method: "PUT", body: { saldo: 40 } });
			ok(r.status === 200 && r.json.cota.saldo === 40, "saldo de avulsas ajustado para mais (15 → 40)");
			r = await ADM(`/admin/lojas/${jid}/nfce-saldo`, { method: "PUT", body: { saldo: 4 } });
			ok(r.status === 200 && r.json.cota.saldo === 4, "saldo de avulsas ajustado para menos (40 → 4)");
			ok((await ADM(`/admin/lojas/${jid}/nfce-saldo`, { method: "PUT", body: { saldo: -1 } })).status === 400, "saldo negativo recusado");
			ok((await ADM(`/admin/lojas/${jid}/nfce-saldo`, { method: "PUT", body: { saldo: 0 } })).json.cota.saldo === 0, "saldo zerado");

			// limite de usuários só desta loja (sem mudar o preço)
			ok((await J(`/admin/lojas/${jid}/usuarios`, { method: "PUT", body: { usuarios: 9 } })).status === 403, "gerente comum não muda o limite de usuários");
			ok((await ADM(`/admin/lojas/${jid}/usuarios`, { method: "PUT", body: { usuarios: 0 } })).status === 400, "limite de 0 usuários recusado");
			r = await ADM(`/admin/lojas/${jid}/usuarios`, { method: "PUT", body: { usuarios: 1 } });
			ok(r.status === 200 && r.json.limite === 1 && r.json.ativos === 1, "loja limitada a 1 usuário");
			r = await J("/users", { body: { nome: "Op J", papel: "OPERADOR", pin: "4321" } });
			ok(r.status === 409 && /Sua loja permite 1 usuários/.test(r.json.erro ?? ""), `limite da loja barra o 2º usuário (${r.json.erro})`);
			await ADM(`/admin/lojas/${jid}/usuarios`, { method: "PUT", body: { usuarios: 8 } });
			pl = (await J("/tenant/plano")).json;
			ok(pl.usuariosMax === 8 && pl.usuariosPersonalizado && pl.planos.find((p) => p.codigo === "ESSENCIAL").precoCent === 2900, "loja vê limite especial de 8, preço do plano igual");
			for (let i = 0; i < 4; i++) await J("/users", { body: { nome: `Op J${i}`, papel: "OPERADOR", pin: `55${i}0` } });
			ok((await J("/users")).json.filter?.((u) => u.ativo).length === 5 || (await ADM("/admin/lojas")).json.lojas.find((l) => l.id === jid)?.usuarios === 5, "acima do plano (3): 5 usuários aceitos com o limite especial");
			const lu = (await ADM("/admin/lojas")).json.lojas.find((l) => l.id === jid);
			ok(lu?.usuariosMax === 8 && lu.usuarios_custom === 8, "tela Lojas mostra o limite da loja");
			r = await ADM(`/admin/lojas/${jid}/usuarios`, { method: "PUT", body: { usuarios: null } });
			ok(r.json.limite === 3 && (await J("/users", { body: { nome: "Op J9", papel: "OPERADOR", pin: "9990" } })).status === 409, "vazio: volta ao limite do plano (3) e barra novos");
		} finally {
			srv.close();
		}
	}
}
