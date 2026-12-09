// Ponta a ponta do adicional Ordem de Serviço contra o dev server local (npm run dev), emissor simulado.
// Rodar: node tests/e2e-os.mjs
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
const hoje = new Date(Date.now() - 3 * 3600e3).toISOString().slice(0, 10);
const dia = (n) => new Date(Date.parse(`${hoje}T12:00:00Z`) + n * 86400e3).toISOString().slice(0, 10);
let r;

const L = client();
await L("/auth/signup", { body: { cnpj: `91234567${sfx}`, razaoSocial: "Assistência Técnica Ltda", uf: "SP", nome: "Otávio", email: `otavio${sfx}@os.test`, senha: "senha1234", pin: "1234" } });
ok((await L("/os")).status === 404, "sem o adicional, a OS nem existe (404)");
r = await L("/tenant/modulos");
const oferta = r.json.modulos.find((m) => m.modulo === "NOTAS");
ok(!r.json.modulos.some((m) => m.modulo === "OS"), "a OS não é vendida separada");
ok(/Ordem de serviço/.test(oferta?.nome ?? "") && oferta.precoCent === 2900 && oferta.testeDias === 7 && oferta.podeTestar, `oferta: pacote Notas + Ordem de serviço R$ 29/mês, 7 dias grátis (${JSON.stringify(oferta)})`);
ok((await L("/tenant/modulos/os/experimentar", { method: "POST" })).status === 404, "não há teste da OS sozinha");
ok((await L("/tenant/modulos/notas/experimentar", { method: "POST" })).status === 200 && (await L("/auth/me")).json.modulos.includes("OS"), "teste grátis do pacote de Notas libera o menu da OS");

// Cadastros: cliente, técnico (operador), peça com estoque e serviço
const cli = (await L("/clientes", { body: { nome: "Maria Souza", telefone: "11987654321", documento: "52998224725" } })).json.cliente;
const tecId = (await L("/users", { body: { nome: "Téo Técnico", pin: "4321" } })).json.id;
const tela = (await L("/products", { body: { descricao: "Tela iPhone 11", codigo: "T11", precoCent: 25000, ncm: "85177900", estoqueInicialMilesimos: 3000 } })).json.id;
let quemVe = L; // depois que L vira técnico (sem acesso ao estoque), o gerente G consulta
const estoque = async () => (await quemVe("/estoque")).json.produtos.find((p) => p.id === tela).estoque_milesimos;
r = await L("/os/servicos", { body: { descricao: "Troca de tela", valorCent: 8000, ctribNac: "14.01.01" } });
const servTroca = r.json.id;
ok(r.status === 201 && (await L("/os/servicos")).json.servicos.some((s) => s.id === servTroca && s.ctrib_nac === "140101"), "serviço cadastrado pela OS (código nacional opcional)");
ok((await L("/os/servicos", { body: { descricao: "Diagnóstico" } })).status === 201, "serviço sem código nacional também vale");
ok((await L("/os/tecnicos")).json.tecnicos.some((t) => t.id === tecId), "técnicos = operadores da loja");

// Abertura
ok((await L("/os", { body: { customerId: cli.id, objetoTipo: "Celular", defeito: "x" } })).status === 400, "defeito curto demais recusado");
r = await L("/os", { body: { customerId: cli.id, objetoTipo: "Celular", marca: "Apple", modelo: "iPhone 11", identificacao: "IMEI 356789", acessorios: "Capinha",
	estadoEntrada: "Tela trincada no canto", senha: "1234", defeito: "Tela quebrada, touch não funciona", prazo: dia(-1), tecnicoId: tecId, prioridade: "URGENTE" } });
const os1 = r.json.id;
ok(r.status === 201 && r.json.numero === 1, "OS nº 1 aberta");
r = await L(`/os/${os1}`);
ok(r.json.os.status === "ABERTA" && r.json.os.tem_senha && !("senha_enc" in r.json.os) && r.json.os.tecnico_nome === "Téo Técnico" && r.json.os.cliente_fone === "11987654321" && r.json.os.garantia_dias === 90, "OS com cliente, técnico, senha guardada (não volta na consulta) e garantia padrão de 90 dias");
r = await L(`/os/${os1}/senha`);
ok(r.json.senha === "1234" && (await L(`/os/${os1}`)).json.eventos.some((e) => /senha/.test(e.texto ?? "")), "senha só quando pedida, e fica no histórico");
const os2 = (await L("/os", { body: { customerId: cli.id, objetoTipo: "Notebook", defeito: "Não liga de jeito nenhum" } })).json;
ok(os2.numero === 2, "numeração sequencial (OS nº 2)");

// Configuração: tipos da loja e próximo número
r = await L("/os/config");
ok(r.json.tipos.includes("Celular") && r.json.ultimoNumero === 2 && r.json.proximoNumero === 3, `config padrão: tipos sugeridos, próxima OS nº 3 (${r.json.proximoNumero})`);
ok((await L("/os/config", { method: "PUT", body: { termos: "", garantiaDias: 90, proximoNumero: 2 } })).status === 422, "próximo número igual/menor que a última OS recusado");
ok((await L("/os/config", { method: "PUT", body: { termos: "", garantiaDias: 90, tipos: ["Bicicleta", "bicicleta", " Relógio "], proximoNumero: 1200 } })).status === 200, "gerente salva tipos e próximo número");
r = await L("/os/config");
ok(JSON.stringify(r.json.tipos) === JSON.stringify(["Bicicleta", "Relógio"]) && r.json.proximoNumero === 1200, `tipos sem repetir e próximo nº 1200 (${JSON.stringify(r.json.tipos)} ${r.json.proximoNumero})`);
const osPulo = (await L("/os", { body: { customerId: cli.id, objetoTipo: "Bicicleta", defeito: "Corrente quebrada" } })).json;
const osSeguinte = (await L("/os", { body: { customerId: cli.id, objetoTipo: "Relógio", defeito: "Bateria fraca" } })).json;
ok(osPulo.numero === 1200 && osSeguinte.numero === 1201, `numeração continua do número configurado (${osPulo.numero}, ${osSeguinte.numero})`);
for (const o of [osPulo, osSeguinte]) await L(`/os/${o.id}/cancelar`, { body: { motivo: "Teste da numeração" } }); // não contam no painel
ok((await L("/os/config", { method: "PUT", body: { termos: "", garantiaDias: 90 } })).status === 200 && (await L("/os/config")).json.tipos.length === 2, "salvar sem mandar tipos não apaga a lista");

// Orçamento
ok((await L(`/os/${os1}/status`, { body: { status: "ORCAMENTO" } })).status === 400, "não envia orçamento vazio");
ok((await L(`/os/${os1}/status`, { body: { status: "PRONTA" } })).status === 409, "não pula de aberta para pronta");
const itens = [
	{ tipo: "SERVICO", servicoId: servTroca, descricao: "Troca de tela", qtdMilesimos: 1000, precoCent: 8000 },
	{ tipo: "PECA", productId: tela, descricao: "Tela iPhone 11", qtdMilesimos: 1000, precoCent: 25000 },
];
r = await L(`/os/${os1}/itens`, { method: "PUT", body: { itens, descontoCent: 1000 } });
ok(r.status === 200 && r.json.totais.total === 32000 && r.json.totais.servicos === 8000 && r.json.totais.pecas === 25000, "orçamento: R$ 80 de serviço + R$ 250 de peça − R$ 10 = R$ 320");
ok((await L(`/os/${os1}/itens`, { method: "PUT", body: { itens: [{ tipo: "PECA", descricao: "sem produto", qtdMilesimos: 1000, precoCent: 1 }] } })).status === 400, "peça sem produto do cadastro recusada");
ok((await L(`/os/${os1}/status`, { body: { status: "ORCAMENTO" } })).status === 200, "orçamento enviado");
r = await L("/os/reservas");
ok(!r.json.reservas[tela], "orçamento enviado ainda não reserva a peça");
ok((await L(`/os/${os1}/aprovar`, { body: { por: "M", forma: "WHATSAPP" } })).status === 400, "aprovação sem nome de quem aprovou recusada");
ok((await L(`/os/${os1}/aprovar`, { body: { por: "Maria", forma: "WHATSAPP" } })).status === 200 && (await L(`/os/${os1}`)).json.os.status === "APROVADA", "cliente aprovou pelo WhatsApp");
r = await L("/os/reservas");
ok(r.json.reservas[tela] === 1000 && (await estoque()) === 3000, "aprovada: 1 tela reservada; estoque ainda não baixou");
ok((await L(`/os/${os1}/status`, { body: { status: "EXECUCAO" } })).status === 200, "em execução");
ok((await L(`/os/${os1}/faturar`, { body: { pagamentos: [{ forma: "PIX", valorCent: 32000 }] } })).status === 409, "não entrega antes de ficar pronta");
ok((await L(`/os/${os1}/status`, { body: { status: "PRONTA", texto: "Testado OK" } })).status === 200, "pronta");

// Resumo do painel e lista
r = await L("/os/resumo");
ok(r.json.abertas === 2 && r.json.prontas === 1 && r.json.atrasadas === 0, `painel: 2 abertas, 1 pronta (${JSON.stringify(r.json)})`);
await L(`/os/${os2.id}`, { method: "PUT", body: { customerId: cli.id, objetoTipo: "Notebook", defeito: "Não liga de jeito nenhum", prazo: dia(-2) } });
ok((await L("/os/resumo")).json.atrasadas === 1, "OS com prazo vencido conta como atrasada");
ok((await L("/os?q=IMEI 356789")).json.ordens.length === 1 && (await L("/os?status=PRONTA")).json.ordens[0]?.id === os1, "busca por IMEI e filtro por situação");

// Entregar e faturar: uma venda só (sem nota nas peças), no caixa aberto
await L("/caixa/abrir", { body: { fundoCent: 0 } });
ok((await L(`/os/${os1}/faturar`, { body: { pagamentos: [{ forma: "PIX", valorCent: 30000 }] } })).status === 400, "pagamento diferente do total recusado");
r = await L(`/os/${os1}/faturar`, { body: { pagamentos: [{ forma: "DINHEIRO", valorCent: 20000, trocoCent: 0 }, { forma: "PIX", valorCent: 12000 }], recebidoPor: "Maria" } });
ok(r.status === 200 && r.json.vendas.length === 1, `entregue e faturada numa venda (${r.status} ${JSON.stringify(r.json)})`);
r = await L(`/os/${os1}`);
ok(r.json.os.status === "ENTREGUE" && r.json.os.sale_id && r.json.os.entregue_em, "OS entregue com a venda ligada");
ok((await estoque()) === 2000 && !(await L("/os/reservas")).json.reservas[tela], "entrega baixou a tela do estoque e soltou a reserva");
const venda = (await L(`/sales/${r.json.os.sale_id}`)).json;
ok(venda.sale.total_cent === 32000 && venda.sale.desconto_cent === 1000 && venda.sale.customer_id === cli.id && venda.itens.some((i) => i.descricao === "Troca de tela (OS 1)" && i.product_id === null)
	&& venda.pagamentos.map((p) => `${p.forma}:${p.valor_cent}`).join() === "DINHEIRO:20000,PIX:12000", "venda do caixa: mão de obra (OS 1) + tela, desconto, cliente e pagamentos");
const cx = (await L("/caixa")).json.caixa;
ok(cx.qtdVendas === 1 && cx.totalVendas === 32000, `caixa: a OS entra no fechamento (${JSON.stringify(cx.vendasPorForma)})`);
ok((await L(`/os/${os1}/faturar`, { body: { pagamentos: [{ forma: "PIX", valorCent: 32000 }] } })).status === 409, "não fatura duas vezes");
ok((await L(`/os/${os1}/itens`, { method: "PUT", body: { itens } })).status === 409, "OS entregue não muda mais");

// Recusada: devolve sem conserto, cobrando a taxa de diagnóstico no fiado
await L(`/os/${os2.id}/itens`, { method: "PUT", body: { itens: [{ tipo: "SERVICO", descricao: "Diagnóstico", qtdMilesimos: 1000, precoCent: 5000 }] } });
await L(`/os/${os2.id}/status`, { body: { status: "ORCAMENTO" } });
ok((await L(`/os/${os2.id}/recusar`, { body: { motivo: "Achou caro" } })).status === 200, "orçamento recusado");
const saldoAntes = (await L("/clientes")).json.clientes.find((c) => c.id === cli.id).saldo_cent;
r = await L(`/os/${os2.id}/faturar`, { body: { pagamentos: [{ forma: "FIADO", valorCent: 5000 }] } });
ok(r.status === 200 && (await L("/clientes")).json.clientes.find((c) => c.id === cli.id).saldo_cent === saldoAntes + 5000, "recusada: devolvida com a taxa de diagnóstico na conta (fiado) do cliente");

// Cancelamento e permissões do operador (técnico)
const os3 = (await L("/os", { body: { customerId: cli.id, objetoTipo: "Tablet", defeito: "Bateria estufada" } })).json.id;
r = await L("/auth/pin", { body: { userId: tecId, pin: "4321" } });
ok(r.status === 200, "técnico entra pelo PIN");
ok((await L("/os")).status === 200 && (await L(`/os/${os3}/status`, { body: { status: "DIAGNOSTICO" } })).status === 200, "técnico vê as OS e muda a situação");
ok((await L(`/os/${os3}/cancelar`, { body: { motivo: "Cliente desistiu" } })).status === 403, "técnico não cancela OS");
ok((await L(`/os/${os3}/itens`, { method: "PUT", body: { itens: [{ tipo: "SERVICO", descricao: "Troca de bateria", qtdMilesimos: 1000, precoCent: 10000, descontoCent: 5000 }] } })).status === 400, "desconto acima do limite do técnico recusado");
ok((await L("/os/servicos", { body: { descricao: "Outro" } })).status === 403, "técnico não cadastra serviço");
const G = client();
await G("/auth/login", { body: { email: `otavio${sfx}@os.test`, senha: "senha1234" } });
quemVe = G;
ok((await G(`/os/${os3}/cancelar`, { body: { motivo: "Cliente desistiu" } })).status === 200 && (await G(`/os/${os3}`)).json.os.status === "CANCELADA", "gerente cancela com motivo");

// Peças com NFC-e + mão de obra (duas vendas) e NFS-e/NF-e com o adicional de Notas
ok((await G("/auth/me")).json.modulos.includes("NOTAS"), "pacote de Notas já liberado (NF-e/NFS-e junto com a OS)");
const os4 = (await G("/os", { body: { customerId: cli.id, objetoTipo: "Celular", modelo: "iPhone 11", defeito: "Tela quebrada de novo", laudo: "Tela substituída e testada" } })).json.id;
await G(`/os/${os4}/itens`, { method: "PUT", body: { itens, descontoCent: 0 } });
await G(`/os/${os4}/aprovar`, { body: { por: "Maria", forma: "BALCAO" } });
await G(`/os/${os4}/status`, { body: { status: "PRONTA" } });
r = await G(`/os/${os4}/faturar`, { body: { pagamentos: [{ forma: "CREDITO", valorCent: 33000 }], docPecas: "NFCE", gerarNfse: true } });
ok(r.status === 200 && r.json.vendas.length === 2 && r.json.nfseId, `peças e mão de obra em vendas separadas + NFS-e em rascunho (${JSON.stringify(r.json).slice(0, 300)})`);
const o4 = (await G(`/os/${os4}`)).json.os;
ok(o4.sale_pecas_id && o4.sale_id && o4.sale_pecas_id !== o4.sale_id, "OS guarda a venda das peças e a da mão de obra");
const nfse = (await G(`/nfse/${r.json.nfseId}`)).json.nota;
ok(nfse.status === "RASCUNHO" && nfse.total_cent === 8000 && nfse.dados.pedido === `OS ${o4.numero}`, `NFS-e da mão de obra: R$ 80, pedido = número da OS (${nfse.total_cent} ${nfse.dados.pedido})`);
ok(/Laudo: Tela substituída/.test(nfse.dados.descricao) && nfse.dados.servicoId === servTroca && nfse.dados.tomador.documento === "52998224725", "NFS-e com o laudo, o serviço e o cliente como tomador");
r = await G(`/sales/${o4.sale_pecas_id}`);
ok(r.json.sale.tipo === "FISCAL" && r.json.sale.status === "AUTORIZADA" && r.json.docs[0]?.status === "AUTORIZADA" && r.json.itens.length === 1 && r.json.sale.total_cent === 25000, `venda das peças saiu como NFC-e autorizada, só com a tela (${r.json.sale.status})`);
const sv = (await G(`/sales/${o4.sale_id}`)).json;
ok(sv.sale.tipo === "GERENCIAL" && sv.sale.total_cent === 8000 && sv.itens[0].product_id === null && sv.pagamentos[0].forma === "CREDITO", "mão de obra numa venda gerencial de R$ 80 (crédito dividido entre as duas)");
ok((await estoque()) === 1000, "segunda tela baixada do estoque");

const os5 = (await G("/os", { body: { customerId: cli.id, objetoTipo: "Celular", defeito: "Troca de tela para empresa" } })).json.id;
await G(`/os/${os5}/itens`, { method: "PUT", body: { itens: [itens[1]] } });
await G(`/os/${os5}/aprovar`, { body: { por: "Maria", forma: "TELEFONE" } });
await G(`/os/${os5}/status`, { body: { status: "PRONTA" } });
r = await G(`/os/${os5}/faturar`, { body: { pagamentos: [{ forma: "PIX", valorCent: 25000 }], docPecas: "NFE" } });
ok(r.status === 200 && r.json.nfeId && (await G(`/nfe/${r.json.nfeId}`)).json.nota.status === "RASCUNHO", `peças com NF-e: rascunho criado a partir da venda (${JSON.stringify(r.json).slice(0, 200)})`);

// Relatório
r = await G(`/os/relatorio?de=${dia(-1)}&ate=${dia(1)}`);
ok(r.json.entregues === 4 && r.json.servicosCent === 8000 + 5000 + 8000 && r.json.pecas.some((p) => p.descricao === "Tela iPhone 11"), `relatório: 4 entregues, serviços e peças (${JSON.stringify(r.json).slice(0, 300)})`);
ok(r.json.tecnicos.some((t) => t.tecnico === "Téo Técnico"), "relatório por técnico");

// Outra loja não enxerga
const M = client();
await M("/auth/signup", { body: { cnpj: `91234568${sfx}`, razaoSocial: "Outra Loja Ltda", uf: "SP", nome: "Max", email: `max${sfx}@os.test`, senha: "senha1234", pin: "1234" } });
await M("/tenant/modulos/notas/experimentar", { method: "POST" });
ok((await M(`/os/${os1}`)).status === 404 && (await M("/os")).json.ordens.length === 0, "outra loja não vê as OS");
const osM = (await M("/os", { body: { customerId: cli.id, objetoTipo: "Celular", defeito: "Cliente de outra loja" } }));
ok(osM.status === 400, "não abre OS com cliente de outra loja");
