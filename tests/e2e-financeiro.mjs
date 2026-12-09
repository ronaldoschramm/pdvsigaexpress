// Ponta a ponta do adicional Financeiro contra o dev server local (npm run dev).
// Asaas DA LOJA simulado na porta 5198 (FIN_ASAAS_URL no .dev.vars). Rodar: node tests/e2e-financeiro.mjs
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

// ----- Asaas da loja simulado -----
const http = await import("node:http");
const fake = { customers: [], pays: [], webhooks: [], n: 0, apagados: [] };
const CHAVE = `$aact_teste_${sfx}_0123456789abcdef`;
const srv = http.createServer(async (req, res) => {
	let corpo = "";
	for await (const ch of req) corpo += ch;
	const b = corpo ? JSON.parse(corpo) : {};
	const env = (st, j) => { res.writeHead(st, { "content-type": "application/json" }); res.end(JSON.stringify(j)); };
	if (req.headers.access_token !== CHAVE) return env(401, { errors: [{ description: "A chave de API fornecida é inválida" }] });
	const u = new URL(req.url, "http://x");
	let x;
	if (req.method === "GET" && u.pathname === "/v3/customers") return env(200, { data: fake.customers.filter((c) => !u.searchParams.get("cpfCnpj") || c.cpfCnpj === u.searchParams.get("cpfCnpj")).slice(0, 1) });
	if (req.method === "POST" && u.pathname === "/v3/customers") { x = { id: `cus_${++fake.n}`, ...b }; fake.customers.push(x); return env(200, x); }
	if (req.method === "POST" && u.pathname === "/v3/webhooks") { fake.webhooks.push(b); return env(200, { id: `wh_${++fake.n}`, ...b }); }
	if (req.method === "POST" && u.pathname === "/v3/payments") { x = { id: `pay_${sfx}_${++fake.n}`, status: "PENDING", invoiceUrl: `https://asaas.test/i/${fake.n}`, bankSlipUrl: `https://asaas.test/b/${fake.n}`, ...b }; fake.pays.push(x); return env(200, x); }
	if ((x = u.pathname.match(/^\/v3\/payments\/([^/]+)\/pixQrCode$/))) return env(200, { payload: `00020126PIX${x[1]}` });
	if ((x = u.pathname.match(/^\/v3\/payments\/([^/]+)\/identificationField$/))) return env(200, { identificationField: `23790.00000 ${x[1]}` });
	if ((x = u.pathname.match(/^\/v3\/payments\/([^/]+)$/)) && req.method === "DELETE") { fake.apagados.push(x[1]); return env(200, { deleted: true, id: x[1] }); }
	env(404, { errors: [{ description: "rota simulada inexistente" }] });
});
await new Promise((r) => srv.listen(5198, "127.0.0.1", r));

try {
	const L = client();
	await L("/auth/signup", { body: { cnpj: `71234567${sfx}`, razaoSocial: "Loja Financeiro Ltda", uf: "SP", nome: "Lia", email: `lia${sfx}@f.test`, senha: "senha1234", pin: "1234" } });
	let me = (await L("/auth/me")).json;
	ok(Array.isArray(me.modulos) && me.modulos.length === 0, "loja nova: sem adicionais");
	ok((await L("/financeiro/resumo")).status === 404, "sem o adicional, o Financeiro nem existe (404)");
	let r = await L("/tenant/modulos");
	const fin = r.json.modulos.find((m) => m.modulo === "FINANCEIRO");
	ok(fin?.precoCent === 1900 && fin.testeDias === 7 && fin.podeTestar && !fin.liberado, "oferta: Financeiro R$ 19/mês com 7 dias grátis");

	r = await L("/tenant/modulos/financeiro/experimentar", { method: "POST" });
	ok(r.status === 200 && r.json.testeAte === dia(6), `teste grátis de 7 dias: até ${r.json?.testeAte}`);
	ok((await L("/tenant/modulos/financeiro/experimentar", { method: "POST" })).status === 409, "teste grátis só uma vez");
	me = (await L("/auth/me")).json;
	ok(me.modulos.includes("FINANCEIRO"), "/auth/me já libera o menu Financeiro");

	const contas = (await L("/financeiro/contas")).json.contas;
	const caixa = contas.find((c) => c.tipo === "CAIXA"), banco = contas.find((c) => c.tipo === "BANCO");
	ok(caixa && banco, `contas padrão criadas (${contas.map((c) => c.nome).join(", ")})`);
	const cats = (await L("/financeiro/categorias")).json.categorias;
	ok(cats.some((c) => c.nome === "Vendas") && cats.some((c) => c.tipo === "DESPESA"), `categorias padrão (${cats.length})`);

	// conta a receber parcelada
	r = await L("/financeiro/titulos", { body: { tipo: "RECEBER", descricao: "Venda a prazo", valorCent: 10000, vencimento: dia(5), modo: "PARCELADO", parcelas: 3, pessoa: { nome: "Carla", doc: "529.982.247-25", email: "carla@cliente.test" } } });
	ok(r.status === 201 && r.json.ids.length === 3, "a receber: R$ 100 em 3 parcelas");
	let lista = (await L("/financeiro/titulos?tipo=RECEBER")).json;
	ok(lista.total === 10000 && lista.titulos[0].valor_cent === 3334 && lista.titulos[1].valor_cent === 3333 && lista.titulos[1].vencimento > lista.titulos[0].vencimento, "parcelas somam o total; centavo a mais na 1ª")
	const p1 = lista.titulos[0];
	r = await L(`/financeiro/titulos/${p1.id}/baixar`, { body: { contaId: banco.id, valorCent: 3334, data: hoje, forma: "PIX" } });
	ok(r.status === 200, "recebeu a 1ª parcela no banco");
	ok((await L(`/financeiro/titulos/${p1.id}/baixar`, { body: { contaId: banco.id, valorCent: 3334, data: hoje } })).status === 409, "não baixa duas vezes");
	const saldoBanco = async () => (await L("/financeiro/contas")).json.contas.find((c) => c.id === banco.id).saldo_cent;
	ok((await saldoBanco()) === 3334, "saldo do banco subiu R$ 33,34");
	ok((await L(`/financeiro/titulos/${p1.id}/estornar`, { method: "POST" })).status === 200 && (await saldoBanco()) === 0, "estorno desfaz a baixa e o saldo");
	r = await L(`/financeiro/titulos/${p1.id}/baixar`, { body: { contaId: banco.id, valorCent: 2000, data: hoje, restanteEmAberto: true } });
	lista = (await L("/financeiro/titulos?tipo=RECEBER")).json;
	ok(r.status === 200 && lista.titulos.some((t) => t.valor_cent === 1334 && /restante/.test(t.descricao)), "pagamento parcial deixa o restante em aberto");

	// conta a pagar vencida
	await L("/financeiro/titulos", { body: { tipo: "PAGAR", descricao: "Energia", valorCent: 5000, vencimento: dia(-1) } });
	let res = (await L("/financeiro/resumo")).json;
	ok(res.pagar.vencidos === 5000 && res.receber.total === 10000 - 2000, `painel: a pagar vencido R$ 50, a receber R$ 80 (${JSON.stringify(res.receber)})`);
	ok((await L("/financeiro/titulos", { body: { tipo: "PAGAR", descricao: "Teste", valorCent: 100, vencimento: hoje, contaId: "outra-coisa" } })).status === 404, "conta inexistente recusada");

	// vendas do caixa entram sozinhas
	const prod = (await L("/products", { body: { descricao: `Arroz ${sfx}`, precoCent: 2500, ncm: "10063021" } })).json.id;
	await L("/caixa/abrir", { body: { fundoCent: 0 } });
	await L("/sales/sync", { body: { sales: [{ id: crypto.randomUUID(), tipo: "GERENCIAL", criadoEm: new Date().toISOString(), itens: [{ productId: prod, qtdMilesimos: 2000, precoCent: 2500 }], pagamentos: [{ forma: "DINHEIRO", valorCent: 3000 }, { forma: "PIX", valorCent: 2000 }] }] } });
	const movs = (await L("/financeiro/movimentos")).json.movimentos;
	ok(movs.some((m) => m.id === `vendas:${hoje}:DINHEIRO` && m.valor_cent === 3000 && m.conta_id === caixa.id) && movs.some((m) => m.id === `vendas:${hoje}:PIX` && m.valor_cent === 2000 && m.conta_id === banco.id), "venda do caixa: dinheiro no Caixa, Pix no banco");
	ok((await L(`/financeiro/movimentos/${encodeURIComponent(`vendas:${hoje}:PIX`)}`, { method: "DELETE" })).status === 409, "lançamento automático de vendas não se apaga");

	// fiado → conta a receber, Asaas, webhook
	const cli = (await L("/clientes", { body: { nome: "Zé do Fiado", documento: "111.444.777-35", saldoInicialCent: 8000 } })).json.cliente;
	const fiados = (await L("/financeiro/fiado")).json.clientes;
	ok(fiados.some((c) => c.id === cli.id && c.saldo_cent === 8000 && c.cobrando_cent === 0), "fiado: Zé deve R$ 80");
	r = await L(`/financeiro/fiado/${cli.id}/cobrar`, { body: { vencimento: dia(3), email: "ze@cliente.test" } });
	ok(r.status === 201, "fiado vira conta a receber");
	ok((await L(`/financeiro/fiado/${cli.id}/cobrar`, { body: { vencimento: dia(3) } })).status === 409, "não cobra duas vezes o mesmo fiado");
	const tFiado = r.json.id;

	ok((await L(`/financeiro/titulos/${tFiado}/cobranca`, { method: "POST" })).status === 409, "sem Asaas ligado: pede para ligar");
	ok((await L("/financeiro/integracoes/asaas", { method: "PUT", body: { chave: "$aact_errada_000000000000000", ambiente: "SANDBOX" } })).status === 422, "chave errada do Asaas recusada");
	r = await L("/financeiro/integracoes/asaas", { method: "PUT", body: { chave: CHAVE, ambiente: "SANDBOX" } });
	const wh = fake.webhooks.at(-1);
	ok(r.status === 200 && r.json.webhookOk && wh?.url.endsWith(`/api/webhooks/financeiro/asaas/${me.tenant.id}`) && wh.authToken?.length >= 32, "Asaas ligado e aviso de pagamento cadastrado sozinho");
	const cfg = (await L("/financeiro/config")).json;
	ok(cfg.asaas?.ambiente === "SANDBOX" && !JSON.stringify(cfg).includes(CHAVE), "configuração não devolve a chave");

	r = await L(`/financeiro/titulos/${tFiado}/cobranca`, { method: "POST" });
	const pay = fake.pays.at(-1);
	ok(r.status === 201 && r.json.cobranca.pix?.startsWith("00020126") && r.json.cobranca.linha && pay.value === 80 && pay.externalReference === `fin:${tFiado}` && pay.fine.value === 2, "boleto/Pix emitido no Asaas da loja com multa e juros");
	ok(fake.customers.at(-1)?.cpfCnpj === "11144477735" && fake.customers.at(-1).notificationDisabled === true, "cliente criado no Asaas sem as notificações dele (quem avisa é o PDV)");
	ok((await L(`/financeiro/titulos/${tFiado}/cobranca`, { method: "POST" })).status === 409, "não emite dois boletos para a mesma conta");

	const webhook = (evento, payment, token = wh.authToken, tenant = me.tenant.id) =>
		fetch(`${BASE}/webhooks/financeiro/asaas/${tenant}`, { method: "POST", headers: { "content-type": "application/json", "asaas-access-token": token }, body: JSON.stringify({ event: evento, payment }) }).then((x) => x.status);
	ok((await webhook("PAYMENT_RECEIVED", { ...pay, value: 80 }, "token-errado-".padEnd(wh.authToken.length, "x"))) === 401, "aviso com token errado recusado");
	ok((await webhook("PAYMENT_RECEIVED", { ...pay, value: 80, billingType: "PIX", paymentDate: hoje })) === 200, "aviso de pagamento aceito");
	await webhook("PAYMENT_RECEIVED", { ...pay, value: 80, billingType: "PIX", paymentDate: hoje }); // repetido
	let det = (await L(`/financeiro/titulos/${tFiado}`)).json;
	const ext = (await L(`/clientes/${cli.id}/extrato`)).json;
	ok(det.titulo.status === "PAGO" && det.movimentos.length === 1 && det.cobrancas[0].status === "PAGA", "pago pelo Asaas: conta baixada uma vez só (aviso repetido não duplica)");
	ok(ext.cliente.saldo_cent === 0, `fiado do Zé zerado (${ext.cliente.saldo_cent})`);
	const asaasConta = (await L("/financeiro/contas")).json.contas.find((c) => c.nome === "Asaas");
	ok(asaasConta?.saldo_cent === 8000, "dinheiro na carteira Asaas");
	ok((await webhook("PAYMENT_REFUNDED", pay)) === 200 && (await L(`/financeiro/titulos/${tFiado}`)).json.titulo.status === "ABERTO" && (await L(`/clientes/${cli.id}/extrato`)).json.cliente.saldo_cent === 8000, "estorno no Asaas reabre a conta e a dívida");

	// WhatsApp do lojista (link wa.me com a mensagem pronta)
	ok((await L(`/financeiro/titulos/${tFiado}/whatsapp`, { method: "POST" })).status === 422, "WhatsApp sem celular: pede o celular");
	await L(`/financeiro/titulos/${tFiado}`, { method: "PUT", body: { descricao: "Fiado", valorCent: 8000, vencimento: dia(3), pessoa: { telefone: "(11) 97777-6666" } } });
	r = await L(`/financeiro/titulos/${tFiado}/whatsapp`, { method: "POST" });
	ok(r.status === 200 && r.json.link.startsWith("https://wa.me/5511977776666?text=") && r.json.texto.includes("Zé do Fiado") && r.json.texto.includes("80,00"), "WhatsApp: link com o celular e a mensagem do lembrete");
	await L(`/financeiro/titulos/${tFiado}/whatsapp`, { method: "POST" });
	ok((await L(`/financeiro/titulos/${tFiado}`)).json.lembretes.filter((l) => l.canal === "WHATSAPP").length === 1, "WhatsApp fica no histórico (sem repetir no mesmo dia)");

	// fiado pago no caixa abate a conta a receber e cancela o boleto
	r = await L(`/financeiro/titulos/${tFiado}/cobranca`, { method: "POST" });
	const pay2 = fake.pays.at(-1);
	ok(r.status === 201, "novo boleto emitido");
	await L(`/clientes/${cli.id}/pagamento`, { body: { valorCent: 8000, forma: "DINHEIRO" } });
	await new Promise((x) => setTimeout(x, 500));
	det = (await L(`/financeiro/titulos/${tFiado}`)).json;
	ok(det.titulo.status === "PAGO" && det.cobrancas.find((c) => c.status === "PENDENTE") === undefined && fake.apagados.includes(pay2.id), "fiado pago no caixa: conta quitada e boleto cancelado no Asaas");

	// fluxo de caixa
	const fl = (await L(`/financeiro/fluxo?de=${hoje}&ate=${dia(40)}`)).json;
	const lh = fl.linhas.find((l) => l.periodo === hoje);
	ok(lh && lh.entradas >= 5000 && lh.aPagar === 5000 && fl.linhas.length === 41, `fluxo: hoje entrou ${lh?.entradas}, a pagar vencido aparece hoje`);
	ok((await L(`/financeiro/fluxo?de=${hoje}&agrupar=mes&ate=${dia(90)}`)).json.linhas.length >= 3, "fluxo por mês");

	// NF-e de compra: as duplicatas viram contas a pagar ao fornecedor
	const cnpjL = (await L("/auth/me")).json.tenant.cnpj;
	const xml = `<nfeProc xmlns="http://www.portalfiscal.inf.br/nfe"><NFe><infNFe Id="NFe3526129988877700016655001000007788${sfx}7788" versao="4.00">
<ide><mod>55</mod><serie>1</serie><nNF>7788</nNF><dhEmi>2026-12-02T10:15:00-03:00</dhEmi></ide>
<emit><CNPJ>99888777000166</CNPJ><xNome>Distribuidora Bom Gosto Ltda</xNome></emit><dest><CNPJ>${cnpjL}</CNPJ></dest>
<det nItem="1"><prod><cProd>B-7</cProd><cEAN>SEM GTIN</cEAN><xProd>FEIJAO 1KG</xProd><NCM>07133319</NCM><uCom>UN</uCom><qCom>10.0000</qCom><vUnCom>30.00</vUnCom><vProd>300.00</vProd></prod></det>
<total><ICMSTot><vNF>300.00</vNF></ICMSTot></total>
<cobr><fat><nFat>7788</nFat><vOrig>300.00</vOrig><vLiq>300.00</vLiq></fat><dup><nDup>001</nDup><dVenc>${dia(28)}</dVenc><vDup>150.00</vDup></dup><dup><nDup>002</nDup><dVenc>${dia(56)}</dVenc><vDup>150.00</vDup></dup></cobr>
</infNFe></NFe></nfeProc>`;
	r = await L("/estoque/nfe/importar", { body: { xml, itens: [{ n: 1, novo: { descricao: `Feijão ${sfx}`, precoCent: 899, unidade: "UN", ncm: "07133319" }, fator: 1 }] } });
	const pagar = (await L("/financeiro/titulos?tipo=PAGAR&q=7788")).json.titulos;
	ok(r.status === 200 && r.json.contasPagar === 2 && pagar.length === 2 && pagar[0].valor_cent === 15000 && pagar[0].vencimento === dia(28) && pagar[0].origem === "NFE_COMPRA" && pagar[0].pessoa_nome === "Distribuidora Bom Gosto Ltda", "NF-e importada: 2 duplicatas viram contas a pagar ao fornecedor");

	// ----- Fase 2: conciliação bancária (OFX) -----
	{
		const tAluguel = (await L("/financeiro/titulos", { body: { tipo: "PAGAR", descricao: "Aluguel", valorCent: 123456, vencimento: dia(-2), pessoa: { nome: "Imobiliária" } } })).json.ids[0];
		await L("/financeiro/movimentos", { body: { contaId: banco.id, tipo: "SAIDA", valorCent: 8991, data: dia(-1), descricao: "Energia (lançada à mão)" } });
		const d8 = (n) => dia(n).replace(/-/g, "");
		const ofx = `OFXHEADER:100\nDATA:OFXSGML\nCHARSET:1252\n\n<OFX><BANKMSGSRSV1><STMTTRNRS><STMTRS><BANKACCTFROM><BANKID>0756<ACCTID>1-${sfx}</BANKACCTFROM>
<BANKTRANLIST><DTSTART>${d8(-5)}<DTEND>${d8(0)}
<STMTTRN><TRNTYPE>DEBIT<DTPOSTED>${d8(-1)}<TRNAMT>-1234.56<FITID>F1<MEMO>TED IMOBILIARIA</STMTTRN>
<STMTTRN><TRNTYPE>DEBIT<DTPOSTED>${d8(0)}<TRNAMT>-89.91<FITID>F2<MEMO>DEB AUT ENERGIA</STMTTRN>
<STMTTRN><TRNTYPE>DEBIT<DTPOSTED>${d8(0)}<TRNAMT>-2.50<FITID>F3<MEMO>TARIFA PACOTE</STMTTRN>
<STMTTRN><TRNTYPE>CREDIT<DTPOSTED>${d8(0)}<TRNAMT>50.00<FITID>F4<MEMO>PIX RECEBIDO CLIENTE</STMTTRN>
</BANKTRANLIST><LEDGERBAL><BALAMT>999.99<DTASOF>${d8(0)}</LEDGERBAL></STMTRS></STMTTRNRS></BANKMSGSRSV1></OFX>`;
		ok((await L("/financeiro/conciliacao/importar", { body: { contaId: banco.id, texto: "Data;Valor;Historico\n01/12;10;x" } })).status === 422, "conciliação: arquivo que não é OFX recusado");
		r = await L("/financeiro/conciliacao/importar", { body: { contaId: banco.id, texto: ofx } });
		ok(r.status === 200 && r.json.novas === 4 && r.json.conciliadas === 1, `OFX importado: 4 linhas, energia conciliada sozinha (${JSON.stringify(r.json)})`);
		r = await L("/financeiro/conciliacao/importar", { body: { contaId: banco.id, texto: ofx } });
		ok(r.json.novas === 0 && r.json.repetidas === 4, "o mesmo extrato importado de novo não duplica");
		let cc = (await L(`/financeiro/conciliacao?conta=${banco.id}`)).json;
		const lin = (txt) => cc.linhas.find((l) => l.descricao.includes(txt));
		ok(cc.linhas.length === 3 && cc.contagem.CONCILIADO === 1 && cc.banco?.saldoCent === 99999, "3 pendentes; saldo do banco guardado para comparar");
		ok(lin("IMOBILIARIA")?.sugestoes.titulos[0]?.id === tAluguel, "sugere baixar o aluguel (mesmo valor, venceu há 2 dias)");
		ok((await L(`/financeiro/conciliacao/${lin("IMOBILIARIA").id}/baixar`, { body: { tituloId: tAluguel } })).status === 200, "baixa o aluguel pela linha do banco");
		const al = (await L(`/financeiro/titulos/${tAluguel}`)).json.titulo;
		ok(al.status === "PAGO" && al.pago_em === dia(-1) && al.pago_cent === 123456, "aluguel pago com a data e o valor do banco");
		const catTarifa = (await L("/financeiro/categorias")).json.categorias.find((c) => c.nome === "Taxas de banco e cartão");
		ok((await L(`/financeiro/conciliacao/${lin("TARIFA").id}/lancar`, { body: { categoriaId: catTarifa.id } })).status === 200, "tarifa lançada no sistema pela linha");
		ok((await L(`/financeiro/conciliacao/${lin("PIX RECEBIDO").id}/ignorar`, { method: "POST" })).status === 200, "Pix de venda ignorado");
		ok((await L(`/financeiro/conciliacao/${lin("PIX RECEBIDO").id}/ignorar`, { method: "POST" })).status === 409, "linha já resolvida não muda sem desfazer");
		cc = (await L(`/financeiro/conciliacao?conta=${banco.id}&situacao=todas`)).json;
		ok(cc.contagem.PENDENTE === undefined && cc.contagem.CONCILIADO === 3 && cc.contagem.IGNORADO === 1, "tudo resolvido");
		const movTarifa = (await L("/financeiro/movimentos")).json.movimentos.find((m) => m.descricao === "TARIFA PACOTE");
		ok(movTarifa?.valor_cent === 250 && movTarifa.categoria_id === catTarifa.id, "tarifa virou lançamento com categoria");
		await L(`/financeiro/conciliacao/${lin("TARIFA").id}/desfazer`, { method: "POST" });
		ok(!(await L("/financeiro/movimentos")).json.movimentos.some((m) => m.descricao === "TARIFA PACOTE"), "desfazer apaga o lançamento criado pela linha");
		await L(`/financeiro/titulos/${tAluguel}/estornar`, { method: "POST" });
		cc = (await L(`/financeiro/conciliacao?conta=${banco.id}`)).json;
		ok(cc.linhas.some((l) => l.descricao === "TED IMOBILIARIA"), "estornou o aluguel: a linha do banco volta a pendente");
		ok((await L(`/financeiro/conciliacao?conta=nao-existe`)).status === 404, "conta inexistente: 404");
	}

	// ----- Fase 2: resultado (DRE) -----
	{
		const dre = (await L("/financeiro/dre?meses=1")).json;
		const mes = hoje.slice(0, 7);
		const vendas = dre.receitas.find((x) => x.nome === "Vendas");
		ok(dre.meses.length === 1 && dre.meses[0] === mes && vendas?.valores[mes] >= 5000, `resultado: vendas do caixa nas receitas (${vendas?.valores[mes]})`);
		ok(dre.resultado[mes] === dre.totalReceitas[mes] - dre.totalDespesas[mes], "resultado = receitas − despesas");
		ok(dre.margem[mes].vendidoCent >= 5000 && dre.margem[mes].semCustoCent >= 5000, "margem: vendas de produto sem custo aparecem à parte");
		ok((await L("/financeiro/dre?meses=12")).json.meses.length === 12, "resultado em 12 meses");
	}

	// ----- Fase 2: carnê -----
	{
		r = await L("/financeiro/titulos", { body: { tipo: "RECEBER", descricao: "Geladeira", valorCent: 30000, vencimento: dia(10), modo: "PARCELADO", parcelas: 3, pessoa: { nome: "Beto Carnê", doc: "390.533.447-05" } } });
		const g = (await L(`/financeiro/titulos/${r.json.ids[0]}`)).json.titulo.grupo_id;
		const clientesAntes = fake.customers.length;
		r = await L(`/financeiro/grupos/${g}/cobrancas`, { method: "POST" });
		ok(r.status === 200 && r.json.emitidas === 3 && r.json.puladas.length === 0, "carnê: boleto/Pix das 3 parcelas");
		ok(fake.customers.length === clientesAntes + 1, "cliente do Asaas criado uma vez só para o carnê");
		const carne = (await L(`/financeiro/grupos/${g}`)).json;
		ok(carne.titulos.length === 3 && carne.titulos.every((t) => t.cobranca?.pix_copia_cola && t.cobranca.linha_digitavel) && carne.loja?.razao_social, "carnê para imprimir: 3 parcelas com Pix e linha digitável");
		ok((await L(`/financeiro/grupos/${g}/cobrancas`, { method: "POST" })).json.emitidas === 0, "carnê de novo não emite boleto repetido");
	}

	// outra loja e administração
	const M = client();
	await M("/auth/signup", { body: { cnpj: `72234567${sfx}`, razaoSocial: "Outra Loja Ltda", uf: "SP", nome: "Max", email: `max${sfx}@f.test`, senha: "senha1234", pin: "1234" } });
	const mId = (await M("/auth/me")).json.tenant.id;
	ok((await M("/financeiro/titulos")).status === 404, "outra loja sem o adicional: 404");
	ok((await webhook("PAYMENT_RECEIVED", pay, wh.authToken, mId)) === 401, "token de uma loja não vale para outra");
	const ADM = client();
	await ADM("/auth/login", { body: { email: "admin@pdvsiga.test", senha: "admin-local-1234" } });
	ok((await ADM(`/admin/lojas/${mId}/modulos/financeiro`, { method: "PUT", body: { acao: "CORTESIA" } })).status === 200, "administração libera o Financeiro como cortesia");
	ok((await M("/financeiro/titulos")).status === 200 && (await M("/financeiro/titulos?tipo=RECEBER")).json.titulos.length === 0, "cortesia liberada; não vê as contas da outra loja");
	ok((await M(`/financeiro/titulos/${tFiado}`)).status === 404, "título de outra loja: 404");
	ok((await M("/tenant/modulos/financeiro/cancelar", { method: "POST" })).status === 409, "cortesia só a administração desliga");
	ok((await ADM(`/admin/lojas/${mId}/modulos/financeiro`, { method: "PUT", body: { acao: "DESLIGAR" } })).status === 200 && (await M("/financeiro/titulos")).status === 404, "administração desliga: some de novo");
	ok((await M("/nfse")).status === 404, "sem o adicional de notas: NFS-e 404");
	ok((await ADM(`/admin/lojas/${mId}/modulos/notas`, { method: "PUT", body: { acao: "TESTE", dias: 10 } })).status === 200 && (await M("/nfse")).status === 200 && (await M("/nfe")).status === 200, "administração dá teste de NF-e/NFS-e: telas liberadas");
	ok((await ADM("/admin/lojas")).json.lojas.find((l) => l.id === mId)?.modulos?.find((m) => m.modulo === "NOTAS")?.status === "TESTE", "tela Lojas mostra o adicional de notas");
	ok((await ADM(`/admin/lojas/${mId}/modulos/notas`, { method: "PUT", body: { acao: "DESLIGAR" } })).status === 200 && (await M("/nfse")).status === 404, "administração desliga as notas");
	ok((await L("/tenant/modulos/financeiro/cancelar", { method: "POST" })).status === 200 && (await L("/financeiro/resumo")).status === 404 && (await L("/auth/me")).json.modulos.length === 0, "loja cancela o teste: menu some");
	const lojas = (await ADM("/admin/lojas")).json.lojas;
	ok(lojas.find((l) => l.id === me.tenant.id)?.modulos?.[0]?.status === "CANCELADO", "tela Lojas mostra a situação do adicional");
} finally {
	srv.close();
}
