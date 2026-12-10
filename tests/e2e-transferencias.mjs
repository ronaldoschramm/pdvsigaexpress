// Filiais, Fase 3: transferência de estoque entre lojas do grupo. Rodar com o dev server: node tests/e2e-transferencias.mjs
const BASE = process.env.BASE ?? "http://localhost:5173/api";
const ok = (c, m) => { if (!c) { console.error("FALHOU:", m); process.exitCode = 1; } else console.log("ok -", m); };
function client() {
	let cookie = "";
	return async (path, { method, body } = {}) => {
		if (path === "/auth/signup" && body) body = { aceiteTermos: true, ...body };
		const r = await fetch(BASE + path, { method: method ?? (body ? "POST" : "GET"), headers: { ...(body ? { "content-type": "application/json" } : {}), ...(cookie ? { cookie } : {}) }, body: body ? JSON.stringify(body) : undefined });
		const sc = r.headers.get("set-cookie");
		if (sc) cookie = sc.split(";")[0];
		const text = await r.text();
		let json = null;
		try { json = JSON.parse(text); } catch { /* planilha */ }
		return { status: r.status, json, text, tipo: r.headers.get("content-type") };
	};
}
const sfx = Date.now().toString().slice(-6);
const estoque = async (X, id) => (await X("/estoque")).json.produtos.find((p) => p.id === id);

// Matriz (SP) e duas lojas: bairro (SP, convidada, com o arroz já cadastrado) e uma em MG
const M = client();
await M("/auth/signup", { body: { cnpj: `51234567${sfx}`, razaoSocial: "Rede Transf Matriz Ltda", nomeFantasia: "Transf Centro", uf: "SP", nome: "Dono", email: `tdono${sfx}@tr.test`, senha: "senha1234", pin: "1234" } });
const matrizId = (await M("/auth/me")).json.tenant.id;
const sozinha = await M("/transferencias");
ok(sozinha.status === 200 && sozinha.json.grupo === false, "loja fora de grupo: lista vazia, sem grupo");
await M("/grupo", { body: { nome: "Rede Transf" } });
const arroz = (await M("/products", { body: { descricao: "Arroz 5 kg", ean: "7896006716112", precoCent: 2899, ncm: "10063021", estoqueInicialMilesimos: 50000, custoCent: 2000 } })).json.id;
const cafe = (await M("/products", { body: { descricao: "Café 500 g", codigo: "CF5", precoCent: 1890, ncm: "09012100", estoqueInicialMilesimos: 20000, custoCent: 1200 } })).json.id;
const semEstoque = (await M("/products", { body: { descricao: "Sacola", codigo: "SAC", precoCent: 10, ncm: "39232190" } })).json.id;

const B = client();
await B("/auth/signup", { body: { cnpj: `52234567${sfx}`, razaoSocial: "Transf Bairro Ltda", nomeFantasia: "Transf Bairro", uf: "SP", nome: "Bia", email: `tbia${sfx}@tr.test`, senha: "senha1234", pin: "1234" } });
const arrozB = (await B("/products", { body: { descricao: "ARROZ 5KG", ean: "7896006716112", precoCent: 3000, ncm: "10063021", estoqueInicialMilesimos: 4000, custoCent: 2600 } })).json.id;
await B("/grupo/aceitar", { body: { codigo: (await M("/grupo/convite", { method: "POST" })).json.codigo } });
const bairroId = (await B("/auth/me")).json.tenant.id;
const mg = (await M("/grupo/filial", { body: { cnpj: `53234567${sfx}`, razaoSocial: "Transf Minas Ltda", nomeFantasia: "Transf Minas", uf: "MG" } })).json.tenantId;

let r = await M("/transferencias");
ok(r.json.grupo && r.json.lojas.length === 2 && !r.json.lojas.some((l) => l.id === matrizId), "lojas de destino: as outras 2 do grupo");
ok((await M("/transferencias", { body: { destinoId: matrizId, itens: [{ productId: arroz, qtdMilesimos: 1000 }] } })).status === 409, "não transfere para a própria loja");
ok((await M("/transferencias", { body: { destinoId: bairroId, itens: [{ productId: arroz, qtdMilesimos: 1000 }, { productId: arroz, qtdMilesimos: 1000 }] } })).status === 409, "produto repetido na lista é recusado");
const C = client();
await C("/auth/signup", { body: { cnpj: `54234567${sfx}`, razaoSocial: "Fora Ltda", uf: "SP", nome: "Ciro", email: `tciro${sfx}@tr.test`, senha: "senha1234", pin: "1234" } });
ok((await M("/transferencias", { body: { destinoId: (await C("/auth/me")).json.tenant.id, itens: [{ productId: arroz, qtdMilesimos: 1000 }] } })).status === 404, "não transfere para loja de fora do grupo");
ok((await M("/transferencias", { body: { destinoId: bairroId, nfe: true, itens: [{ productId: arroz, qtdMilesimos: 1000 }] } })).status === 409, "NF-e de transferência pede o adicional Notas");

// Matriz → bairro: arroz (já existe lá pelo EAN), café (não existe: é criado) e sacola (sem controle de estoque)
r = await M("/transferencias", { body: { destinoId: bairroId, observacao: "Reposição semanal", itens: [{ productId: arroz, qtdMilesimos: 10000 }, { productId: cafe, qtdMilesimos: 5000 }, { productId: semEstoque, qtdMilesimos: 100000 }] } });
ok(r.status === 201 && r.json.id && !r.json.nfeId, "matriz envia 10 arroz, 5 café e 100 sacolas para o bairro");
const t1 = r.json.id;
ok((await estoque(M, arroz)).estoque_milesimos === 40000 && (await estoque(M, cafe)).estoque_milesimos === 15000, "estoque da matriz baixou na hora (arroz 40, café 15)");
ok((await estoque(M, semEstoque)).estoque_milesimos === null, "produto sem controle de estoque continua sem controle");
ok((await estoque(B, arrozB)).estoque_milesimos === 4000, "no bairro nada entra antes de conferir");
r = await B("/transferencias");
const rec = r.json.recebidas.find((x) => x.id === t1);
ok(rec && rec.status === "ENVIADA" && rec.origem === "Transf Centro" && rec.itens === 3 && rec.total_cent === 26000, "bairro vê a transferência a receber (3 itens, R$ 260,00 pelo custo)");
ok((await M("/transferencias")).json.enviadas.some((x) => x.id === t1), "matriz vê nas enviadas");
r = await B(`/transferencias/${t1}`);
ok(r.status === 200 && r.json.itens.length === 3 && !r.json.transferencia.souOrigem, "bairro abre os itens");
ok((await M(`/transferencias/${t1}/receber`, { body: {} })).status === 403, "quem enviou não confere o recebimento");
ok((await B(`/transferencias/${t1}/cancelar`, { method: "POST" })).status === 403, "quem recebe não cancela");
ok((await C(`/transferencias/${t1}`)).status === 404, "loja de fora não vê a transferência");

// Bairro confere: faltou 1 café
r = await B(`/transferencias/${t1}/receber`, { body: { itens: [{ seq: 2, recebidoMilesimos: 4000 }] } });
ok(r.status === 200 && r.json.status === "RECEBIDA_DIFERENCA", "bairro recebe com diferença (veio 1 café a menos)");
const eb = (await B("/estoque")).json.produtos;
const arrozDepois = eb.find((p) => p.id === arrozB);
ok(arrozDepois.estoque_milesimos === 14000, "arroz do bairro: 4 + 10 = 14");
ok(arrozDepois.custo_cent === Math.round((4000 * 2600 + 10000 * 2000) / 14000), "custo médio do arroz no bairro recalculado com o custo da matriz");
const cafeB = eb.find((p) => p.descricao === "Café 500 g");
ok(cafeB && cafeB.estoque_milesimos === 4000 && cafeB.codigo === "CF5" && cafeB.custo_cent === 1200, "café criado no bairro com 4 em estoque e o custo da matriz");
const sacB = eb.find((p) => p.codigo === "SAC");
ok(sacB && sacB.estoque_milesimos === 100000, "sacola criada no bairro com 100");
ok((await B(`/transferencias/${t1}/receber`, { body: {} })).status === 409, "não recebe duas vezes");
ok((await M(`/transferencias/${t1}/cancelar`, { method: "POST" })).status === 409, "recebida não cancela mais");
r = await M(`/transferencias/${t1}`);
ok(r.json.itens.find((i) => i.seq === 2).recebido_milesimos === 4000, "matriz vê a quantidade conferida pelo bairro");

// Envio cancelado: o estoque volta
r = await M("/transferencias", { body: { destinoId: bairroId, itens: [{ productId: arroz, qtdMilesimos: 3000 }] } });
const t2 = r.json.id;
ok((await estoque(M, arroz)).estoque_milesimos === 37000, "nova saída de 3 arroz (37)");
ok((await M(`/transferencias/${t2}/cancelar`, { method: "POST" })).status === 200, "matriz cancela antes de o bairro conferir");
ok((await estoque(M, arroz)).estoque_milesimos === 40000, "o estoque volta para 40");
ok((await B(`/transferencias/${t2}/receber`, { body: {} })).status === 409, "cancelada não pode ser recebida");

// Do bairro de volta para a matriz: o café é ligado pelo código interno
r = await B("/transferencias", { body: { destinoId: matrizId, itens: [{ productId: cafeB.id, qtdMilesimos: 1000 }] } });
ok(r.status === 201, "filial também envia (bairro → matriz)");
ok((await M(`/transferencias/${r.json.id}/receber`, { body: {} })).json.status === "RECEBIDA", "matriz recebe tudo");
ok((await estoque(M, cafe)).estoque_milesimos === 16000, "café da matriz: 15 + 1 = 16 (mesmo produto pelo código interno)");

// NF-e de transferência (adicional Notas em teste) para outro estado: CFOP 6152
ok((await M("/tenant/modulos/notas/experimentar", { method: "POST" })).status === 200, "matriz liga o teste do adicional Notas");
r = await M("/transferencias", { body: { destinoId: mg, nfe: true, itens: [{ productId: arroz, qtdMilesimos: 2000 }] } });
ok(r.status === 201 && r.json.nfeId, "transferência para Minas com rascunho de NF-e");
ok(/endereço fiscal/.test(r.json.avisoNfe ?? ""), "avisa que o endereço da loja de destino está incompleto");
const t3 = r.json.id;
const nf = (await M(`/nfe/${r.json.nfeId}`)).json.nota;
ok(nf.status === "RASCUNHO" && nf.dados.cfop === "6152" && nf.natureza === "TRANSFERENCIA DE MERCADORIA", "rascunho com CFOP 6152 (outro estado) e natureza de transferência");
ok(nf.dados.baixarEstoque === false && nf.dados.pagamento.tipo === "SEM_PAGAMENTO" && nf.dados.consumidorFinal === false, "a nota não baixa o estoque de novo e é sem pagamento");
ok(nf.dados.itens[0].precoCent === 2000 && nf.dados.destinatario.documento === `53234567${sfx}`, "valor pelo custo e a filial como destinatária");
ok((await M("/transferencias")).json.enviadas.find((x) => x.id === t3).nfe_status === "RASCUNHO", "lista mostra a situação da NF-e");
ok((await M(`/transferencias/${t3}/cancelar`, { method: "POST" })).status === 200, "cancelar a transferência com a nota ainda em rascunho");
ok((await M(`/nfe/${nf.id}`)).json.nota.status === "DESCARTADA", "o rascunho da NF-e é descartado junto");
r = await M("/transferencias", { body: { destinoId: bairroId, nfe: true, itens: [{ productId: arroz, qtdMilesimos: 1000 }] } });
ok((await M(`/nfe/${r.json.nfeId}`)).json.nota.dados.cfop === "5152", "para loja do mesmo estado: CFOP 5152");

// Operador não transfere
const op = (await M("/users", { body: { nome: "Caixa", pin: "4321" } })).json.id;
const O = client();
await O("/auth/login", { body: { email: `tdono${sfx}@tr.test`, senha: "senha1234" } });
await O("/auth/pin", { body: { userId: op, pin: "4321" } });
ok((await O("/transferencias")).status === 403, "operador de caixa não vê transferências");

// Relatório de transferências e diferenças
const hoje = new Date(Date.now() - 3 * 3600e3).toISOString().slice(0, 10);
const per = `de=${hoje}&ate=${hoje}`;
r = await B(`/transferencias/relatorio?${per}`);
ok(r.status === 200 && !r.json.podeRede && !r.json.rede, "filial vê o relatório só da própria loja");
ok(r.json.resumo.com_diferenca === 1 && r.json.resumo.faltou_cent === -1200 && r.json.resumo.sobrou_cent === 0, "bairro: 1 transferência com diferença, faltou R$ 12,00 (1 café)");
ok(r.json.diferencas.length === 1 && r.json.diferencas[0].descricao === "Café 500 g" && r.json.diferencas[0].dif_milesimos === -1000, "diferença item a item: café, faltou 1");
ok(r.json.resumo.enviadas === 1 && r.json.resumo.enviadas_cent === 1200, "bairro enviou 1 transferência (R$ 12,00)");
ok(r.json.aCaminho.length === 1 && r.json.resumo.a_caminho === 1, "1 transferência ainda sem conferir no bairro");
ok((await B(`/transferencias/relatorio?${per}&escopo=rede`)).json.rede === false, "filial não vê a rede toda");
r = await M(`/transferencias/relatorio?${per}&escopo=rede`);
ok(r.json.podeRede && r.json.rede && r.json.resumo.canceladas === 2, "matriz vê a rede toda (2 canceladas)");
const rota = r.json.rotas.find((x) => x.origem === "Transf Centro" && x.destino === "Transf Bairro");
ok(rota && rota.transferencias === 2 && rota.diferenca_cent === -1200 && rota.a_caminho === 1, "rota Centro → Bairro: 2 transferências, diferença R$ -12,00, 1 a caminho");
ok(!r.json.rotas.some((x) => x.destino === "Transf Minas"), "a cancelada para Minas fica fora dos valores");
const planilha = await fetch(`${BASE}/transferencias/relatorio.csv?${per}`, { headers: { cookie: "" } });
ok(planilha.status === 401, "planilha pede login");
const csvB = await B(`/transferencias/relatorio.csv?${per}`);
ok(csvB.status === 200 && /text\/csv/.test(csvB.tipo) && /Recebida com diferença;Transf Centro;Transf Bairro;Café 500 g;CF5;;UN;5;4;-1;12,00;60,00;-12,00/.test(csvB.text), "planilha item a item com a diferença do café");
r = await B(`/transferencias/relatorio?de=${hoje}&ate=2000-01-01`);
ok(r.status === 400, "período invertido é recusado");
