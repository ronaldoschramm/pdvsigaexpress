// Relatórios gerenciais (estoque, devedores, repor, lucro) e liberação pelo plano.
// Rodar com o dev server e o D1 local: node tests/e2e-gerenciais.mjs
import { execFileSync } from "node:child_process";
import { rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
const BASE = `${process.env.RAIZ ?? "http://localhost:5173"}/api`;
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
const sql = (q) => {
	const arq = join(tmpdir(), `e2e-gerenciais-${process.pid}.sql`);
	writeFileSync(arq, q);
	try {
		execFileSync(process.platform === "win32" ? "npx.cmd" : "npx", ["wrangler", "d1", "execute", "pdvsigaexpress-db", "--local", "--file", arq], { stdio: "pipe", shell: process.platform === "win32" });
	} finally {
		rmSync(arq, { force: true });
	}
};
const sfx = Date.now().toString().slice(-6);
const G = client();
await G("/auth/signup", { body: { cnpj: `91234567${sfx}`, razaoSocial: "Mercado Relatório Ltda", nomeFantasia: "Mercado Rel", uf: "SP", nome: "Zé", email: `rel${sfx}@x.test`, senha: "senha1234", pin: "1234" } });
let me = (await G("/auth/me")).json;
const T = me.tenant.id;
ok(me.tenant.plano === "GRATIS" || me.tenant.relatoriosGerenciais === false, `plano inicial (${me.tenant.plano}) sem relatórios: ${me.tenant.relatoriosGerenciais}`);
let r = await G("/relatorios/gerenciais/estoque");
ok(r.status === 403, `bloqueado no plano sem relatórios (${r.status})`);

// Plano de R$ 29 e dados de teste
const dias = (n) => new Date(Date.now() - n * 864e5).toISOString();
sql(`UPDATE tenants SET plano = 'ESSENCIAL' WHERE id = '${T}';
INSERT INTO products (id, tenant_id, descricao, preco_cent, unidade, ncm, estoque_milesimos, estoque_minimo_milesimos, custo_cent, categoria) VALUES
 ('${T}-a', '${T}', 'Arroz 5kg', 3000, 'UN', '10063021', 10000, 5000, 2000, 'Mercearia'),
 ('${T}-b', '${T}', 'Feijão 1kg', 900, 'UN', '07133399', 2000, 5000, 500, 'Mercearia'),
 ('${T}-c', '${T}', 'Refrigerante', 800, 'UN', '22021000', -1000, NULL, NULL, 'Bebidas'),
 ('${T}-d', '${T}', 'Sem controle', 100, 'UN', '22021000', NULL, NULL, 50, 'Bebidas');
INSERT INTO sales (id, tenant_id, tipo, status, total_cent, desconto_cent, criado_em) VALUES
 ('${T}-v1', '${T}', 'GERENCIAL', 'GERENCIAL_CONCLUIDA', 3600, 0, '${dias(2)}'),
 ('${T}-v2', '${T}', 'GERENCIAL', 'CANCELADA', 3000, 0, '${dias(1)}');
INSERT INTO sale_items (sale_id, tenant_id, seq, product_id, descricao, qtd_milesimos, preco_cent, desconto_cent, unidade, ncm, cfop, csosn_cst) VALUES
 ('${T}-v1', '${T}', 1, '${T}-a', 'Arroz 5kg', 1000, 3000, 0, 'UN', '10063021', '5102', '102'),
 ('${T}-v1', '${T}', 2, '${T}-b', 'Feijão 1kg', 1000, 900, 0, 'UN', '07133399', '5102', '102'),
 ('${T}-v2', '${T}', 1, '${T}-a', 'Arroz 5kg', 1000, 3000, 0, 'UN', '10063021', '5102', '102');
INSERT INTO stock_moves (id, tenant_id, product_id, tipo, qtd_milesimos, criado_em) VALUES ('${T}-m1', '${T}', '${T}-b', 'VENDA', -30000, '${dias(10)}');
INSERT INTO customers (id, tenant_id, nome, telefone, saldo_cent, limite_cent) VALUES
 ('${T}-c1', '${T}', 'Maria', '11988887777', 3000, 3000), ('${T}-c2', '${T}', 'João', NULL, 500, NULL), ('${T}-c3', '${T}', 'Quitado', NULL, 0, NULL);
INSERT INTO customer_moves (id, tenant_id, customer_id, tipo, valor_cent, criado_em) VALUES
 ('${T}-f1', '${T}', '${T}-c1', 'COMPRA', 5000, '${dias(45)}'), ('${T}-f2', '${T}', '${T}-c1', 'COMPRA', 2000, '${dias(20)}'),
 ('${T}-f3', '${T}', '${T}-c1', 'PAGAMENTO', -4000, '${dias(10)}'), ('${T}-f4', '${T}', '${T}-c2', 'COMPRA', 500, '${dias(3)}');
INSERT INTO products (id, tenant_id, descricao, preco_cent, unidade, ncm, estoque_milesimos, custo_cent, categoria, updated_at) VALUES
 ('${T}-e', '${T}', 'Parado na prateleira', 500, 'UN', '22021000', 5000, 300, 'Bebidas', '${dias(100)}');
INSERT INTO sales (id, tenant_id, tipo, status, total_cent, desconto_cent, criado_em, customer_id) VALUES
 ('${T}-s3', '${T}', 'GERENCIAL', 'GERENCIAL_CONCLUIDA', 1000, 0, '${dias(70)}', '${T}-c1'),
 ('${T}-s4', '${T}', 'GERENCIAL', 'GERENCIAL_CONCLUIDA', 1000, 0, '${dias(65)}', '${T}-c1'),
 ('${T}-s5', '${T}', 'GERENCIAL', 'GERENCIAL_CONCLUIDA', 1000, 0, '${dias(61)}', '${T}-c1'),
 ('${T}-s6', '${T}', 'GERENCIAL', 'GERENCIAL_CONCLUIDA', 2000, 0, '${dias(3)}', '${T}-c2'),
 ('${T}-s7', '${T}', 'GERENCIAL', 'CANCELADA', 9000, 0, '${dias(2)}', '${T}-c2');`);
ok(true, "dados de teste gravados");
me = (await G("/auth/me")).json;
ok(me.tenant.relatoriosGerenciais === true, "plano de R$ 29 libera os relatórios");

r = (await G("/relatorios/gerenciais/estoque")).json;
ok(r.totais.produtos === 4, `estoque: só produtos com controle (${r.totais.produtos})`);
// as vendas gravadas baixam o estoque (gatilho): arroz 10 − 2 = 8, feijão 2 − 1 = 1; mais o produto parado (5 a R$ 3)
ok(r.totais.valorCusto === 8 * 2000 + 1 * 500 + 5 * 300, `valor a custo ${r.totais.valorCusto}`);
ok(r.totais.valorVenda === 8 * 3000 + 1 * 900 + 5 * 500, `valor a preço de venda (negativo conta zero) ${r.totais.valorVenda}`);
ok(r.totais.negativos === 1, "aponta o estoque negativo");
r = (await G("/relatorios/gerenciais/estoque?categoria=Bebidas")).json;
ok(r.itens.map((i) => i.descricao).sort().join() === "Parado na prateleira,Refrigerante", "filtro de categoria");
ok((await G("/relatorios/gerenciais/categorias")).json.categorias.join() === "Bebidas,Mercearia", "lista de categorias");

r = (await G("/relatorios/gerenciais/devedores")).json;
ok(r.totais.clientes === 2 && r.totais.total === 3500, `devedores: 2 clientes, R$ 35 (${r.totais.clientes}, ${r.totais.total})`);
const maria = r.itens.find((i) => i.nome === "Maria");
ok(maria.dias === 45 && maria.acimaLimite === true, `Maria: pagou R$ 40 de uma compra de R$ 50, então está em aberto desde a compra de 45 dias, e no limite (${maria.dias})`);
ok(r.totais.mais30 === 3000, "R$ 30 em aberto há mais de 30 dias");

r = (await G("/relatorios/gerenciais/repor?base=30&cobertura=15")).json;
const feijao = r.itens.find((i) => i.descricao === "Feijão 1kg");
// 31 vendidos em 30 dias (30 + 1 da venda), estoque 1, mínimo 5: 1,033 × 15 + 5 − 1 = 19,5 → 20 unidades
ok(feijao && feijao.abaixoMinimo && feijao.porDia === 1033 && feijao.sugerido === 20000, `feijão: abaixo do mínimo, comprar 20 (${feijao?.porDia}, ${feijao?.sugerido})`);
ok(!r.itens.some((i) => i.descricao === "Arroz 5kg"), "arroz acima do mínimo e sem venda: fora da lista");

const hoje = new Date(Date.now() - 3 * 3600e3).toISOString().slice(0, 10);
const de = new Date(Date.now() - 3 * 3600e3 - 7 * 864e5).toISOString().slice(0, 10);
r = (await G(`/relatorios/gerenciais/lucro?de=${de}&ate=${hoje}`)).json;
ok(r.totais.receita === 3600, `lucro: receita pelo total pago, sem a cancelada (${r.totais.receita})`);
ok(r.totais.custo === 2500 && r.totais.lucro === 1100, `custo gravado na venda pelo gatilho (${r.totais.custo})`);
ok(r.totais.custoAtual === 0, "custo veio da venda, não do custo atual");
const arroz = r.itens.find((i) => i.descricao === "Arroz 5kg");
// venda de R$ 39 em itens paga por R$ 36: o desconto de R$ 3 é repartido, arroz fica com 30 × 36/39 = 27,69
ok(arroz.receita === 2769 && arroz.margemBp === 2777, `arroz: receita 27,69 e margem 27,8% (${arroz.receita}, ${arroz.margemBp})`);
r = (await G(`/relatorios/gerenciais/lucro?de=${de}&ate=${hoje}&agrupar=categoria`)).json;
ok(r.itens.length === 1 && r.itens[0].categoria === "Mercearia", "lucro por categoria");
r = await G(`/relatorios/gerenciais/lucro?de=${hoje}&ate=${de}`);
ok(r.status === 400 || r.status === 422, `período invertido recusado (${r.status})`);

// ----- segunda leva -----
r = (await G("/relatorios/gerenciais/parados?dias=60")).json;
ok(r.itens.length === 1 && r.itens[0].descricao === "Parado na prateleira" && r.itens[0].ultima === null, `parados: só o produto sem venda há 100 dias (${r.itens.map((i) => i.descricao)})`);
ok(r.totais.valorCusto === 1500 && r.totais.nuncaVendidos === 1, `dinheiro parado a custo ${r.totais.valorCusto}`);
r = (await G("/relatorios/gerenciais/parados?dias=365")).json;
ok(r.itens.length === 0, "parados: nada sem venda há mais de 365 dias");

r = (await G(`/relatorios/gerenciais/abc?de=${de}&ate=${hoje}`)).json;
ok(r.itens[0].descricao === "Arroz 5kg" && r.itens[0].classe === "A" && r.itens.at(-1).acumuladoBp === 10000, `curva ABC: arroz é A (${r.itens.map((i) => i.descricao + i.classe)})`);
ok(r.totais.receita === 3600, `ABC: faturamento sem a cancelada (${r.totais.receita})`);

r = (await G("/relatorios/gerenciais/fiado-idade")).json;
const mi = r.itens.find((i) => i.nome === "Maria");
ok(mi.ate30 === 2000 && mi.de31a60 === 1000 && mi.de61a90 === 0 && mi.mais90 === 0, `idade: Maria tem 20 até 30 dias e 10 de 31 a 60 (${JSON.stringify(mi)})`);
ok(r.totais.ate30 === 2500 && r.totais.de31a60 === 1000 && r.totais.total === 3500, "idade: totais por faixa");

r = (await G(`/relatorios/gerenciais/melhores-clientes?de=${de}&ate=${hoje}`)).json;
ok(r.itens.length === 1 && r.itens[0].nome === "João" && r.itens[0].total === 2000 && r.itens[0].compras === 1, `melhores: só João no período, sem a cancelada (${JSON.stringify(r.itens)})`);
ok(r.totais.vendasLoja === 5600, `melhores: vendas da loja no período ${r.totais.vendasLoja}`);

r = (await G("/relatorios/gerenciais/sumidos?dias=45&minimo=3")).json;
ok(r.itens.length === 1 && r.itens[0].nome === "Maria" && r.itens[0].dias === 61 && r.itens[0].compras === 3, `sumidos: Maria, 3 compras, sumida há 61 dias (${JSON.stringify(r.itens)})`);
r = (await G("/relatorios/gerenciais/sumidos?dias=90&minimo=3")).json;
ok(r.itens.length === 0, "sumidos: ninguém sumido há mais de 90 dias");

// ----- Kardex -----
sql(`INSERT INTO stock_moves (id, tenant_id, product_id, tipo, qtd_milesimos, motivo, criado_em) VALUES
 ('${T}-k1', '${T}', '${T}-a', 'COMPRA', 4000, 'NF-e 55 · Atacado', '${dias(20)}'),
 ('${T}-k2', '${T}', '${T}-a', 'AJUSTE', -500, 'Inventário', '${dias(15)}');
UPDATE products SET estoque_milesimos = estoque_milesimos + 3500 WHERE tenant_id = '${T}' AND id = '${T}-a';`);
r = await G(`/relatorios/gerenciais/kardex/produtos?q=arr`);
ok(r.json.produtos.length === 1 && r.json.produtos[0].id === `${T}-a`, `kardex: busca "arr" acha o arroz (${r.json.produtos.map((p) => p.descricao)})`);
ok((await G(`/relatorios/gerenciais/kardex/produtos?q=Sem controle`)).json.produtos.length === 0, "kardex: produto sem controle e sem movimento fica fora da busca");
r = (await G(`/relatorios/gerenciais/kardex/produtos`)).json.produtos;
ok(r.length === 4 && !r.some((p) => p.descricao === "Sem controle") && r[0].descricao === "Arroz 5kg", `kardex: lista toda para o combo, em ordem alfabética (${r.map((p) => p.descricao)})`);
await G(`/estoque/${T}-a/entrada`, { body: { qtdMilesimos: 2000, motivo: "Reposição" } });
r = (await G(`/relatorios/gerenciais/kardex?produto=${T}-a&de=${de}&ate=${hoje}`)).json;
// antes do período: 10 iniciais + 4 da compra − 0,5 do ajuste = 13,5; no período: 2 vendas (uma depois cancelada, mas cadastrada já cancelada) e a entrada de 2
ok(r.saldoAnterior === 13500, `kardex: saldo anterior 13,5 (${r.saldoAnterior})`);
ok(r.totais.entradas === 2000 && r.totais.saidas === 2000 && r.totais.saldoFinal === 13500, `kardex: entradas, saídas e saldo final (${JSON.stringify(r.totais)})`);
ok(r.totais.saldoFinal === r.produto.estoque, "kardex: saldo final bate com o estoque de agora");
const ent = r.movimentos.find((m) => m.tipo === "ENTRADA");
ok(ent && ent.usuario === "Zé" && ent.documento === "Reposição" && ent.saldo === 13500, `kardex: entrada com usuário, motivo e saldo (${JSON.stringify(ent)})`);
ok(r.movimentos.filter((m) => m.tipo === "VENDA").every((m) => m.documento === "Cupom gerencial"), "kardex: venda sem NFC-e aparece como cupom gerencial");
r = (await G(`/relatorios/gerenciais/kardex?produto=${T}-a&de=${new Date(Date.now() - 3 * 3600e3 - 30 * 864e5).toISOString().slice(0, 10)}&ate=${hoje}`)).json;
ok(r.saldoAnterior === 10000 && r.movimentos.length === 5 && r.movimentos[1].saldo === 13500, `kardex 30 dias: começa em 10 e passa por compra e ajuste (${r.movimentos.map((m) => m.tipo + ":" + m.saldo)})`);
ok((await G(`/relatorios/gerenciais/kardex?produto=nao-existe&de=${de}&ate=${hoje}`)).status === 404, "kardex: produto de outra loja ou inexistente dá 404");
