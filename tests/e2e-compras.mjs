// Ponta a ponta do adicional Compras contra o dev server local (npm run dev).
// Rodar: node tests/e2e-compras.mjs
const BASE = process.env.BASE ?? "http://localhost:5173/api";
const ok = (c, m) => { if (!c) { console.error("FALHOU:", m); process.exitCode = 1; } else console.log("ok -", m); };
function client() {
	let cookie = "";
	const f = async (path, { method, body } = {}) => {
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
	f.cookie = () => cookie;
	return f;
}
for (let i = 0; i < 60; i++) {
	try { if ((await fetch(BASE + "/health")).ok) break; } catch {}
	await new Promise((r) => setTimeout(r, 500));
}
const sfx = Date.now().toString().slice(-6);
const hoje = new Date(Date.now() - 3 * 3600e3).toISOString().slice(0, 10);
const dia = (n) => new Date(Date.parse(`${hoje}T12:00:00Z`) + n * 86400e3).toISOString().slice(0, 10);
let r;

const G = client();
const cnpjLoja = `81234567${sfx}`;
await G("/auth/signup", { body: { cnpj: cnpjLoja, razaoSocial: "Mercadinho Compras Ltda", uf: "SP", nome: "Gina", email: `gina${sfx}@compras.test`, senha: "senha1234", pin: "1234" } });
ok((await G("/compras/pedidos")).status === 404, "sem o adicional, Compras nem existe (404)");
ok((await G("/compras/sefaz")).status === 404, "sem o adicional, a busca de notas na SEFAZ também não existe");
r = await G("/tenant/modulos");
const oferta = r.json.modulos.find((m) => m.modulo === "COMPRAS");
ok(oferta?.nome === "Compras" && oferta.precoCent === 3900 && oferta.testeDias === 7 && oferta.podeTestar, `oferta: Compras R$ 39/mês, 7 dias grátis (${JSON.stringify(oferta)})`);
ok((await G("/tenant/modulos/compras/experimentar", { method: "POST" })).status === 200 && (await G("/auth/me")).json.modulos.includes("COMPRAS"), "teste grátis libera Compras");

// Cadastros
const cnpjForn = `99888${sfx}0001`.slice(0, 14).padEnd(14, "1");
r = await G("/compras/fornecedores", { body: { documento: cnpjForn, nome: "Distribuidora Boa Compra", telefone: "(11) 98888-7777", prazoDias: 5, condicao: "28 dias" } });
const forn = r.json?.id;
ok(r.status === 200 && !!forn, "fornecedor cadastrado");
ok((await G("/compras/fornecedores", { body: { documento: cnpjForn, nome: "Repetido" } })).status === 409, "mesmo CNPJ não cadastra duas vezes");
ok((await G("/compras/fornecedores", { body: { documento: "123", nome: "Doc ruim" } })).status === 400, "CPF/CNPJ inválido recusado");

// Busca pelo CNPJ (dados públicos da Receita)
ok((await G("/compras/cnpj/11222333000182")).status === 400, "CNPJ com dígito errado nem é consultado");
r = await G("/compras/cnpj/00000000000191");
if (r.status === 503) console.log("ok - (consulta do CNPJ fora do ar agora: pulada)");
else ok(r.status === 200 && /BANCO DO BRASIL/i.test(r.json.dados.razaoSocial) && r.json.jaCadastrado === null, `busca do CNPJ traz a razão social (${r.status} ${r.json?.dados?.razaoSocial ?? r.json?.erro})`);
const novoProd = async (descricao, precoCent, ean) => (await G("/products", { body: { descricao, precoCent, ncm: "22021000", ean, estoqueInicialMilesimos: 0 } })).json.id;
const agua = await novoProd(`Água 500ml ${sfx}`, 300, null);
const suco = await novoProd(`Suco uva ${sfx}`, 500, null);
await G(`/estoque/${agua}`, { method: "PUT", body: { controlar: true, quantidade: 40000, minimo: 5000, custoCent: 150 } });
await G(`/estoque/${suco}`, { method: "PUT", body: { controlar: true, quantidade: 2000, minimo: 3000, custoCent: 400 } });
const prod = async (id) => (await G("/estoque")).json.produtos.find((p) => p.id === id);

// vendas para a sugestão: 30 águas
const venda = { id: crypto.randomUUID(), tipo: "GERENCIAL", criadoEm: new Date().toISOString(), itens: [{ productId: agua, qtdMilesimos: 30000, precoCent: 300 }], pagamentos: [{ forma: "DINHEIRO", valorCent: 9000 }] };
await G("/sales/sync", { body: { sales: [venda] } });
ok((await prod(agua)).estoque_milesimos === 10000, "venda baixou a água para 10");

r = await G("/compras/sugestao?cobertura=30&base=60");
const sa = r.json.itens.find((i) => i.productId === agua), ss = r.json.itens.find((i) => i.productId === suco);
// água: 30 em 60 dias = 0,5/dia → 15 + mínimo 5 − 10 = 10; suco: sem venda, mínimo 3 − 2 = 1
ok(sa?.sugerido === 10000 && sa.diasRestantes === 20 && ss?.sugerido === 1000 && sa.custo_cent === 150, `sugestão de compra pela venda e pelo mínimo (${sa?.sugerido}, ${ss?.sugerido})`);

// Pedido
r = await G("/compras/pedidos", { body: { fornecedorId: forn, itens: [{ productId: agua, qtdMilesimos: 24000, custoCent: 150, fator: 12 }, { productId: suco, qtdMilesimos: 6000, custoCent: 400 }], freteCent: 500 } });
const ped = r.json.id;
ok(r.status === 200 && r.json.numero === 1, "pedido nº 1 criado");
r = await G(`/compras/pedidos/${ped}`);
ok(r.json.pedido.status === "RASCUNHO" && r.json.pedido.previsao === dia(5) && r.json.pedido.condicao === "28 dias" && r.json.pedido.total_cent === 3600 + 2400 + 500, "pedido em rascunho com previsão pelo prazo do fornecedor, condição e total com frete");
r = await G("/compras/sugestao?cobertura=30&base=60");
ok(!r.json.itens.some((i) => i.productId === agua || i.productId === suco), "o que já está pedido sai da sugestão");

// Operador: rascunho sim; custo, envio e fornecedor não
const opId = (await G("/users", { body: { nome: "Otto Operador", pin: "4321" } })).json.id;
const O = client();
await O("/auth/login", { body: { email: `gina${sfx}@compras.test`, senha: "senha1234" } });
ok((await O("/auth/pin", { body: { userId: opId, pin: "4321" } })).status === 200, "operador assume o PDV");
r = await O(`/compras/pedidos/${ped}`);
ok(r.status === 200 && !("custo_cent" in r.json.itens[0]) && !("total_cent" in r.json.pedido), "operador vê o pedido sem custos");
ok((await O(`/compras/pedidos/${ped}/enviar`, { method: "POST" })).status === 403, "operador não envia pedido");
ok((await O("/compras/fornecedores", { body: { nome: "X Ltda" } })).status === 403, "operador não cadastra fornecedor");
ok((await O("/compras/cnpj/00000000000191")).status === 403, "operador não consulta CNPJ");
ok((await O("/compras/precos")).status === 403 && (await O("/compras/relatorio")).status === 403, "operador não vê preços sugeridos nem relatório");
ok((await O("/compras/sefaz")).status === 403 && (await O("/compras/sefaz/buscar", { method: "POST" })).status === 403, "operador não vê nem busca notas na SEFAZ");
r = await O("/compras/pedidos", { body: { fornecedorId: forn, itens: [{ productId: suco, qtdMilesimos: 1000, custoCent: 1 }] } });
const pedOp = r.json.id;
ok(r.status === 200 && (await G(`/compras/pedidos/${pedOp}`)).json.itens[0].custo_cent === 400, "operador monta rascunho; o custo vem do produto (o que ele digitar é ignorado)");
ok((await O(`/compras/pedidos/${pedOp}/cancelar`, { method: "POST", body: { motivo: "x" } })).status === 403, "operador não cancela pedido");
ok((await G(`/compras/pedidos/${pedOp}/cancelar`, { body: { motivo: "Duplicado" } })).status === 200 && (await G(`/compras/pedidos/${pedOp}`)).json.pedido.status === "CANCELADO", "gerente cancela o pedido");

ok((await G(`/compras/pedidos/${ped}/enviar`, { method: "POST" })).status === 200 && (await G(`/compras/pedidos/${ped}`)).json.pedido.status === "ENVIADO", "gerente marca o pedido como enviado");

// Recebimento manual parcial pelo operador (sem ver custo): água chega pela metade
r = await O("/compras/recebimentos", { body: { pedidoId: ped, itens: [{ productId: agua, qtdMilesimos: 12000, custoCent: 999 }] } });
ok(r.status === 200 && r.json.divergencias.length === 2 && !("totalCent" in r.json) && r.json.precos.length === 0, "operador recebe em parte: conferência aponta a água pela metade e o suco que não veio");
r = await G(`/compras/pedidos/${ped}`);
ok(r.json.pedido.status === "PARCIAL" && r.json.itens.find((i) => i.product_id === agua).recebido_milesimos === 12000, "pedido fica recebido em parte");
let pa = await prod(agua);
ok(pa.estoque_milesimos === 22000 && pa.custo_cent === 150, "estoque da água 10 + 12 = 22; custo do pedido (o do operador é ignorado), média continua 1,50");

// NF-e do restante, ligada ao pedido: o fornecedor fica conhecido e o código dele é aprendido
const xml = (chaveSfx, cnpj, itens) => `<nfeProc xmlns="http://www.portalfiscal.inf.br/nfe"><NFe><infNFe Id="NFe352612${cnpj}55001${chaveSfx.slice(-9)}1000000000" versao="4.00">
<ide><mod>55</mod><serie>1</serie><nNF>9${chaveSfx.slice(-3)}</nNF><dhEmi>2026-12-08T10:15:00-03:00</dhEmi></ide>
<emit><CNPJ>${cnpj}</CNPJ><xNome>Distribuidora Boa Compra Ltda</xNome></emit><dest><CNPJ>${cnpjLoja}</CNPJ></dest>
${itens.map((i, k) => `<det nItem="${k + 1}"><prod><cProd>${i.cod}</cProd><cEAN>SEM GTIN</cEAN><xProd>${i.desc}</xProd><NCM>22021000</NCM><uCom>${i.un}</uCom><qCom>${i.q}</qCom><vUnCom>${i.v}</vUnCom><vProd>${(i.q * i.v).toFixed(2)}</vProd></prod></det>`).join("\n")}
<total><ICMSTot><vNF>${itens.reduce((a, i) => a + i.q * i.v, 0).toFixed(2)}</vNF></ICMSTot></total></infNFe></NFe></nfeProc>`;
const previa = async (x) => fetch(BASE + "/estoque/nfe/previa", { method: "POST", headers: { cookie: G.cookie(), "content-type": "application/xml" }, body: x }).then(async (y) => ({ status: y.status, json: await y.json() }));
const x1 = xml(`${sfx}01`.padStart(15, "0"), cnpjForn, [{ cod: "AG-12", desc: "AGUA 500ML CX12", un: "CX", q: 1, v: 21.6 }, { cod: "SU-1", desc: "SUCO UVA", un: "UN", q: 6, v: 4.5 }]);
r = await previa(x1);
ok(r.status === 200 && r.json.compras?.fornecedorId === forn && r.json.compras.pedidos.some((p) => p.id === ped && p.itens.length === 2), "prévia do XML: reconhece o fornecedor e mostra o pedido em aberto");
r = await G("/estoque/nfe/importar", { body: { xml: x1, pedidoId: ped, itens: [{ n: 1, productId: agua, fator: 12 }, { n: 2, productId: suco, fator: 1 }] } });
ok(r.status === 200 && r.json.pedidoNumero === 1 && r.json.divergencias.length === 2, `NF-e importada no pedido; conferência aponta os dois preços diferentes (${JSON.stringify(r.json.divergencias)})`);
ok(r.json.precos.length === 1 && r.json.precos[0].productId === suco && r.json.precos[0].sugerido === 660 && /^Suco uva/.test(r.json.precos[0].descricao), `suco: custo médio subiu para R$ 4,38, sugere R$ 6,60 para manter 50% (${JSON.stringify(r.json.precos)})`);
ok((await G(`/compras/pedidos/${ped}`)).json.pedido.status === "RECEBIDO", "pedido totalmente recebido");
pa = await prod(agua);
const ps = await prod(suco);
// água: (22 × 1,50 + 12 × 1,80) / 34 = 1,6059 → 161; suco: (2 × 4,00 + 6 × 4,50) / 8 = 4,375 → 438
ok(pa.estoque_milesimos === 34000 && pa.custo_cent === 161 && ps.estoque_milesimos === 8000 && ps.custo_cent === 438, `custo médio ponderado após a NF-e (água ${pa.custo_cent}, suco ${ps.custo_cent})`);

const x2 = xml(`${sfx}02`.padStart(15, "0"), cnpjForn, [{ cod: "SU-1", desc: "SUCO UVA", un: "UN", q: 1, v: 4.5 }]);
r = await previa(x2);
ok(r.json.itens[0].sugestao?.id === suco, "na próxima nota o código do fornecedor (sem código de barras) já casa com o produto");
const x3 = xml(`${sfx}03`.padStart(15, "0"), "11222333000181", [{ cod: "Z", desc: "OUTRA", un: "UN", q: 1, v: 1 }]);
r = await G("/compras/pedidos", { body: { fornecedorId: forn, itens: [{ productId: agua, qtdMilesimos: 1000 }] } });
const ped2 = r.json.id;
ok((await G("/estoque/nfe/importar", { body: { xml: x3, pedidoId: ped2, itens: [{ n: 1, productId: agua, fator: 1 }] } })).status === 409, "nota de outro fornecedor não entra no pedido");
ok((await G(`/compras/pedidos/${ped2}`)).json.pedido.status === "RASCUNHO" && (await prod(agua)).estoque_milesimos === 34000, "e nada entrou no estoque");

// Preços sugeridos
r = await G("/compras/precos");
ok(r.json.produtos.some((p) => p.id === suco && p.preco_sugerido_cent === 660 && p.preco_cent === 500), "suco na lista de preços sugeridos");
ok((await G("/compras/precos/aplicar", { body: { itens: [{ productId: suco }] } })).status === 200 && (await prod(suco)).preco_cent === 660 && !(await G("/compras/precos")).json.produtos.some((p) => p.id === suco), "gerente aceita: preço novo aplicado e sai da lista");

// Recebimento manual com frete e contas a pagar (com o Financeiro)
await G("/tenant/modulos/financeiro/experimentar", { method: "POST" });
r = await G("/compras/recebimentos", { body: { fornecedorId: forn, numeroNota: "123", freteCent: 300, itens: [{ productId: agua, qtdMilesimos: 6000, custoCent: 200 }], parcelas: [{ vencimento: dia(28), valorCent: 750 }, { vencimento: dia(56), valorCent: 750 }] } });
ok(r.status === 200 && r.json.contasPagar === 2 && r.json.totalCent === 1500 && r.json.divergencias.length === 0, "recebimento sem pedido, com frete, vira 2 contas a pagar");
const titulos = (await G(`/financeiro/titulos?tipo=PAGAR`)).json;
ok(JSON.stringify(titulos).includes("Compra · NF 123 · 1/2"), "contas a pagar no Financeiro");
pa = await prod(agua);
// custo com frete: (12,00 + 3,00) / 6 = 2,50; média (34 × 1,61 + 6 × 2,50) / 40 = 1,7435 → 174
ok(pa.estoque_milesimos === 40000 && pa.custo_cent === 174, `frete entra no custo e na média (${pa.custo_cent})`);

// Relatório, resumo e listas
r = await G(`/compras/relatorio?de=${hoje}&ate=${hoje}`);
ok(r.json.recebimentos === 3 && r.json.porFornecedor[0].fornecedor === "Distribuidora Boa Compra" && r.json.produtos.length === 2, "relatório de compras por fornecedor e produto");
ok((await G("/compras/recebimentos")).json.recebimentos.length === 3 && (await G(`/compras/fornecedores/${forn}/produtos`)).json.produtos.length === 2, "histórico de recebimentos e produtos do fornecedor");
r = await G("/compras/resumo");
ok(r.json.rascunhos === 1 && r.json.abertos === 0, "resumo para o Painel");
r = await G("/compras/config", { method: "PUT", body: { margemPct: 40, diasCobertura: 15, operadorVeCusto: true } });
ok(r.status === 200 && (await O("/compras/config")).json.veCusto === true, "gerente libera custo para o operador");
ok((await O(`/compras/pedidos/${ped}`)).json.itens[0].custo_cent === 150, "operador passa a ver o custo");

// Isolamento entre lojas
const B = client();
await B("/auth/signup", { body: { cnpj: `71234567${sfx}`, razaoSocial: "Outra Loja", uf: "SP", nome: "Beto", email: `beto${sfx}@compras.test`, senha: "senha1234", pin: "1234" } });
await B("/tenant/modulos/compras/experimentar", { method: "POST" });
ok((await B(`/compras/pedidos/${ped}`)).status === 404 && (await B("/compras/fornecedores")).json.fornecedores.length === 0, "outra loja não vê pedidos nem fornecedores");
ok((await B("/compras/recebimentos", { body: { fornecedorId: forn, itens: [{ productId: agua, qtdMilesimos: 1000, custoCent: 1 }] } })).status === 404, "outra loja não recebe no fornecedor/produto alheio");

// Notas na SEFAZ (a busca real depende do ambiente criptografado; aqui, a loja em modo treino)
r = await G("/compras/sefaz");
ok(r.status === 200 && r.json.ativo === false && r.json.ambiente === "SANDBOX" && Array.isArray(r.json.notas) && r.json.notas.length === 0, "situação: busca desligada, sem notas");
ok(r.json.intervaloHoras === 0 && (await G("/compras/config")).json.buscaAutomatica === false, "no teste grátis do Compras, a busca na SEFAZ é só pelo botão");
const cfgC = (await G("/compras/config")).json;
const baseCfg = { margemPct: cfgC.margemPct, diasCobertura: cfgC.diasCobertura, operadorVeCusto: cfgC.operadorVeCusto };
ok((await G("/compras/config", { method: "PUT", body: { ...baseCfg, sefazIntervaloHoras: 1 } })).status === 200 && (await G("/compras/sefaz")).json.intervaloHoras === 0, "o gerente não muda o intervalo da busca (campo ignorado)");
ok(!(await G("/tenant/modulos")).json.modulos.some((m) => m.modulo === "SEFAZ_AUTO"), "a busca automática não é um adicional separado");
const idG = (await G("/auth/me")).json.tenant.id;
ok((await G(`/admin/lojas/${idG}/sefaz-intervalo`, { method: "PUT", body: { horas: 12 } })).status === 403, "gerente não muda o intervalo pela administração");
const ADM = client();
if ((await ADM("/auth/login", { body: { email: "admin@pdvsiga.test", senha: "admin-local-1234" } })).status !== 200) {
	await ADM("/auth/signup", { body: { cnpj: "10101010000110", razaoSocial: "Plataforma SigaExpress", uf: "SP", nome: "Admin", email: "admin@pdvsiga.test", senha: "admin-local-1234", pin: "9090" } });
}
// contratado (aqui, cortesia da administração): busca automática 1x por dia, já configurada
ok((await ADM(`/admin/lojas/${idG}/modulos/compras`, { method: "PUT", body: { acao: "CORTESIA" } })).status === 200, "administração libera o Compras como cortesia");
r = await G("/compras/sefaz");
ok(r.json.intervaloHoras === 24 && (await G("/compras/config")).json.buscaAutomatica === true, "Compras contratado: busca automática 1x por dia");
ok((await ADM(`/admin/lojas/${idG}/sefaz-intervalo`, { method: "PUT", body: { horas: 5 } })).status === 400, "administração: intervalo fora da lista (5 h) recusado");
ok((await ADM(`/admin/lojas/${idG}/sefaz-intervalo`, { method: "PUT", body: { horas: 12 } })).status === 200 && (await G("/compras/sefaz")).json.intervaloHoras === 12, "administração muda a busca da loja para a cada 12 horas");
ok((await ADM("/admin/lojas")).json.lojas.find((l) => l.id === idG)?.sefaz_dist_intervalo === 12, "administração vê o intervalo na lista de lojas");
ok((await ADM(`/admin/lojas/${idG}/sefaz-intervalo`, { method: "PUT", body: { horas: 0 } })).status === 200 && (await G("/compras/sefaz")).json.intervaloHoras === 24, "intervalo 0 volta ao padrão (1x por dia)");
// Franquia de notas de fornecedor: 120 por mês; passou disso e sem avulsas, a busca é recusada (não gasta crédito)
r = await G("/compras/sefaz");
ok(r.json.cota?.franquia === 120 && r.json.cota.usadas === 0 && !r.json.cota.bloqueada, `franquia do Compras: 120 notas de fornecedor/mês (${JSON.stringify(r.json.cota)})`);
{
	const { execSync } = await import("node:child_process"), fs = await import("node:fs"), os = await import("node:os"), path = await import("node:path");
	const linhas = [`UPDATE tenants SET sefaz_dist_ativo = 1 WHERE id = '${idG}';`];
	for (let n = 0; n < 120; n++) linhas.push(`INSERT INTO compras_sefaz_notas (tenant_id, chave) VALUES ('${idG}', '35261200000000000000550010000${String(n).padStart(5, "0")}10000000${String(n % 10)}');`);
	const arq = path.join(os.tmpdir(), `e2e-compras-${Date.now()}.sql`);
	fs.writeFileSync(arq, linhas.join("\n"));
	try { execSync(`npx wrangler d1 execute pdvsigaexpress-db --local --file="${arq}"`, { stdio: "pipe" }); } finally { fs.unlinkSync(arq); }
}
r = await G("/compras/sefaz");
ok(r.json.cota.usadas === 120 && r.json.cota.bloqueada && /120 notas de fornecedor/.test(r.json.cota.mensagem ?? ""), "120 notas no mês e sem avulsas: limite atingido, com aviso");
r = await G("/compras/sefaz/buscar", { method: "POST" });
ok(r.status === 409 && /notas avulsas/.test(r.json?.erro ?? ""), `buscar além do limite é recusado sem gastar crédito (${r.status})`);
await (async () => {
	const { execSync } = await import("node:child_process");
	execSync(`npx wrangler d1 execute pdvsigaexpress-db --local --command "DELETE FROM compras_sefaz_notas WHERE tenant_id = '${idG}'; UPDATE tenants SET sefaz_dist_ativo = 0 WHERE id = '${idG}'"`, { stdio: "pipe" });
})();
r = await G("/compras/sefaz/ativar", { body: {} });
ok(r.status === 409 && /modo treino/.test(r.json.erro ?? ""), `modo treino não liga a busca (${r.status} ${r.json.erro})`);
ok((await G("/compras/sefaz/buscar", { method: "POST" })).status === 409, "buscar com a busca desligada é recusado");
ok((await G("/compras/sefaz/notas/35261212345678000195550010000012341000012345/xml")).status === 404, "XML de nota que não existe: 404");
ok((await G("/compras/sefaz/xmls?mes=2026-13")).status === 400, "pacote de XML: mês inválido recusado");
r = await G("/compras/sefaz/xmls/preparar?mes=2026-12", { method: "POST" });
ok(r.status === 200 && r.json.faltam === 0 && (await G("/compras/sefaz/xmls?mes=2026-12")).json.arquivos.length === 0 && (await G("/compras/sefaz/xmls/notas?mes=2026-12")).json.notas.length === 0, "pacote de XML de um mês sem notas: vazio");
ok((await O("/compras/sefaz/xmls?mes=2026-12")).status === 403, "operador não baixa o pacote de XML");
ok((await G("/compras/sefaz/notas/35261212345678000195550010000012341000012345/manifestar", { body: { tipo: "NAO_REALIZADA", justificativa: "curta" } })).status === 422, "não realizada exige justificativa de 15 letras");
