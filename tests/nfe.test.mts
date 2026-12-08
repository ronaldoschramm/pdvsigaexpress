// NF-e modelo 55: montagem do pedido (ACBr), regras da tela e provider contra servidor falso. Rodar: node tests/nfe.test.mts
import { AcbrProvider, aliquotaInterestadual, calcularDifal, ClienteAcbr, cfopInterestadual, montarNfeAcbr, ratear, TEXTO_SIMPLES, type CacheToken } from "../src/worker/fiscal/acbr.ts";
import { itensNfe, nfeDadosSchema, payloadNfe, podeCancelarNfe, totalNfeCent, type ProdutoNfe } from "../src/worker/lib/nfe.ts";

let falhas = 0;
const ok = (c: boolean, m: string) => { console.log(c ? "ok -" : "FALHOU:", m); if (!c) falhas++; };

const emitente = { cnpj: "08190426000167", ie: "123.456.789.110", razaoSocial: "Loja", uf: "SP", regime: "SIMPLES", crt: 1 as const, endereco: null, codigoMunicipio: "3550308" };
const item = (x: Record<string, unknown> = {}) => ({
	seq: 1, codigo: "A1", ean: "7891000100103", descricao: "Cadeira", ncm: "94016100", cest: null, cfop: "5102", csosnCst: "102", pisCofinsCst: "49",
	origem: 0, unidade: "UN", quantidade: 2, valorUnitario: 100, desconto: 10, ...x,
});
const endereco = { logradouro: "Rua A", numero: "10", complemento: null, bairro: "Centro", codigoIbge: "3550308", municipio: "São Paulo", uf: "SP", cep: "01001-000", fone: "11999990000" };
const payload = (x: Record<string, unknown> = {}) => ({
	ambiente: "HOMOLOGACAO" as const, serie: 1, numero: 7, referencia: "nfe-1", emitente,
	natOp: "VENDA DE MERCADORIA", indFinal: 0 as const, indPres: 9 as const,
	destinatario: { documento: "11.222.333/0001-81", nome: "Cliente Ltda", indIEDest: 1 as const, ie: "110.042.490.114", email: "a@b.com", endereco },
	itens: [item(), item({ seq: 2, codigo: "B2", descricao: "Mesa", quantidade: 1, valorUnitario: 50, desconto: 0, ean: "" })],
	frete: 10, modFrete: 0 as const, transportadora: { nome: "Transp X", documento: "11222333000181", uf: "SP" }, volumes: { quantidade: 2, especie: "CAIXA", pesoBruto: 12.5 },
	pagamento: { tipo: "PRAZO" as const, forma: "BOLETO", duplicatas: [{ numero: "001", vencimento: "2027-01-10", valor: 125 }, { numero: "002", vencimento: "2027-02-10", valor: 125 }] },
	informacoesComplementares: "Pedido 55",
	...x,
});
const agora = new Date("2026-12-08T15:00:00Z");

// --- Rateio e CFOP ---------------------------------------------------------------
ok(JSON.stringify(ratear([19000, 5000], 1000)) === "[784,216]" || ratear([19000, 5000], 1000).reduce((a, v) => a + v, 0) === 1000, "rateio do frete fecha o total");
ok(JSON.stringify(ratear([100, 100, 100], 100)) === "[34,33,33]", "centavo que sobra vai para o maior/primeiro");
ok(cfopInterestadual("5102") === "6102" && cfopInterestadual("5405") === "6404" && cfopInterestadual("6102") === "6102", "CFOP interestadual");

// --- Montagem ---------------------------------------------------------------------
const m = montarNfeAcbr(payload(), "hom", agora);
if ("erro" in m) throw new Error(m.erro);
const inf = m.pedido.infNFe;
ok(inf.ide.mod === 55 && inf.ide.tpImp === 1 && inf.ide.idDest === 1 && inf.ide.indFinal === 0 && inf.ide.indPres === 9 && inf.ide.indIntermed === 0, "ide da NF-e (modelo 55, DANFE retrato, operação interna)");
ok(inf.dest.xNome === "NF-E EMITIDA EM AMBIENTE DE HOMOLOGACAO - SEM VALOR FISCAL" && inf.dest.CNPJ === "11222333000181" && inf.dest.IE === "110042490114" && inf.dest.indIEDest === 1, "destinatário contribuinte (texto da homologação no nome)");
ok(inf.dest.enderDest.cMun === "3550308" && inf.dest.enderDest.CEP === "01001000" && inf.dest.enderDest.fone === "11999990000", "endereço do destinatário");
// produtos 200 + 50 = 250; desconto 10; frete 10 → 250
ok(inf.total.ICMSTot.vProd === 250 && inf.total.ICMSTot.vDesc === 10 && inf.total.ICMSTot.vFrete === 10 && inf.total.ICMSTot.vNF === 250 && m.totalCent === 25000, `totais (vNF ${inf.total.ICMSTot.vNF})`);
const fretes = inf.det.map((d: { prod: { vFrete?: number } }) => d.prod.vFrete ?? 0);
ok(Math.round((fretes[0] + fretes[1]) * 100) === 1000 && fretes[0] > fretes[1], `frete rateado nos itens (${fretes})`);
ok(inf.det[1].prod.cEAN === "SEM GTIN" && inf.det[0].prod.xProd === "Cadeira", "sem GTIN e descrição real (na NF-e o texto da homologação vai no destinatário)");
ok(inf.cobr?.fat.vLiq === 250 && inf.cobr.dup.length === 2 && inf.cobr.dup[1].nDup === "002" && inf.cobr.dup[0].dVenc === "2027-01-10", "fatura e duplicatas");
ok(inf.pag.detPag[0].indPag === 1 && inf.pag.detPag[0].tPag === "15" && inf.pag.detPag[0].vPag === 250, "pagamento a prazo por boleto");
ok(inf.transp.modFrete === 0 && inf.transp.transporta?.CNPJ === "11222333000181" && inf.transp.vol?.[0].pesoB === 12.5, "transporte com transportadora e volumes");
ok(inf.infAdic?.infCpl.startsWith(TEXTO_SIMPLES) && inf.infAdic.infCpl.endsWith("Pedido 55"), "texto obrigatório do Simples + informações da loja");

// Interestadual para contribuinte: CFOP 6xxx
const inter = montarNfeAcbr(payload({ destinatario: { ...payload().destinatario, endereco: { ...endereco, uf: "MG", codigoIbge: "3106200" } } }), "hom", agora);
ok(!("erro" in inter) && inter.pedido.infNFe.ide.idDest === 2 && inter.pedido.infNFe.det[0].prod.CFOP === "6102", "venda para contribuinte de outro estado: idDest 2 e CFOP 6102");
// --- DIFAL e ICMS interestadual -------------------------------------------------------
ok(aliquotaInterestadual("SP", "BA", 0) === 7 && aliquotaInterestadual("SP", "MG", 0) === 12 && aliquotaInterestadual("BA", "SP", 0) === 12 && aliquotaInterestadual("SP", "ES", 0) === 7 && aliquotaInterestadual("SP", "BA", 1) === 4, "alíquota interestadual 4/7/12");
ok(JSON.stringify(calcularDifal(10000, 7, 20.5, 0, false)) === JSON.stringify({ vBC: 10000, vICMSUFDest: 1350, vFCP: 0 }), "DIFAL base única: 100 × (20,5% − 7%) = 13,50");
ok(calcularDifal(10000, 7, 20.5, 0, true).vICMSUFDest === 1698 && calcularDifal(10000, 7, 20.5, 0, true).vBC === 11698, "DIFAL base dupla: 16,98 sobre base 116,98");
ok(calcularDifal(10000, 12, 20, 2, false).vFCP === 200, "FCP do destino");
ok(cfopInterestadual("5102", true) === "6108" && cfopInterestadual("5101", true) === "6107", "não contribuinte de outro estado: CFOP 6108/6107");
const consumidorBA = { ...payload().destinatario, documento: "52998224725", indIEDest: 9 as const, endereco: { ...endereco, uf: "BA", codigoIbge: "2927408" } };
// Simples: sai sem o grupo do DIFAL
const difalSimples = montarNfeAcbr(payload({ indFinal: 1, destinatario: consumidorBA }), "hom", agora);
ok(!("erro" in difalSimples) && !difalSimples.pedido.infNFe.det[0].imposto.ICMSUFDest && difalSimples.pedido.infNFe.det[0].prod.CFOP === "6108" && difalSimples.difalCent === 0, "Simples para consumidor de outro estado: sem grupo DIFAL, CFOP 6108");
// Regime normal: grupo ICMSUFDest e ICMS próprio pela alíquota interestadual
const emitNormal = { ...emitente, crt: 3 as const, regime: "NORMAL", pisPct: 0.65, cofinsPct: 3 };
const itemNormal = item({ csosnCst: "00", icmsPct: 18, pisCofinsCst: "01", ibsCbs: { situacaoTributaria: "000", classificacaoTributaria: "000001" }, desconto: 0, quantidade: 1, valorUnitario: 100 });
const semDifal = montarNfeAcbr(payload({ emitente: emitNormal, indFinal: 1, destinatario: consumidorBA, itens: [itemNormal], frete: 0, modFrete: 9, pagamento: { tipo: "AVISTA", forma: "PIX", duplicatas: [] } }), "hom", agora);
ok("erro" in semDifal && /alíquota interna/.test(semDifal.erro!), "regime normal sem alíquota do destino: pede o dado do DIFAL");
const comDifal = montarNfeAcbr(payload({ emitente: emitNormal, indFinal: 1, destinatario: consumidorBA, itens: [itemNormal], frete: 0, modFrete: 9, pagamento: { tipo: "AVISTA", forma: "PIX", duplicatas: [] }, difal: { pICMSUFDest: 20.5, pFCPUFDest: 0, baseDupla: false } }), "hom", agora);
if ("erro" in comDifal) throw new Error(comDifal.erro);
const g = comDifal.pedido.infNFe.det[0].imposto;
ok(g.ICMS.ICMS00.pICMS === 7 && g.ICMS.ICMS00.vICMS === 7, `ICMS próprio pela interestadual de 7% (${JSON.stringify(g.ICMS)})`);
ok(g.ICMSUFDest?.vICMSUFDest === 13.5 && g.ICMSUFDest.pICMSInter === 7 && g.ICMSUFDest.pICMSInterPart === 100 && g.ICMSUFDest.vICMSUFRemet === 0, `grupo ICMSUFDest (${JSON.stringify(g.ICMSUFDest)})`);
const tot = comDifal.pedido.infNFe.total.ICMSTot;
ok(tot.vICMSUFDest === 13.5 && tot.vNF === 100 && comDifal.difalCent === 1350, "DIFAL nos totais, fora do valor da nota");
const interNormal = montarNfeAcbr(payload({ emitente: emitNormal, itens: [itemNormal], frete: 0, modFrete: 9, pagamento: { tipo: "AVISTA", forma: "PIX", duplicatas: [] }, destinatario: { ...payload().destinatario, endereco: { ...endereco, uf: "MG", codigoIbge: "3106200" } } }), "hom", agora);
ok(!("erro" in interNormal) && interNormal.pedido.infNFe.det[0].imposto.ICMS.ICMS00.pICMS === 12 && !interNormal.pedido.infNFe.det[0].imposto.ICMSUFDest, "contribuinte de outro estado (regime normal): ICMS 12%, sem DIFAL");
// CPF vira não contribuinte e consumidor final
const cpf = montarNfeAcbr(payload({ destinatario: { ...payload().destinatario, documento: "529.982.247-25", indIEDest: 1 } }), "prod", agora);
ok(!("erro" in cpf) && cpf.pedido.infNFe.dest.CPF === "52998224725" && cpf.pedido.infNFe.dest.indIEDest === 9 && cpf.pedido.infNFe.ide.indFinal === 1 && !cpf.pedido.infNFe.dest.IE, "CPF: não contribuinte e consumidor final");
ok(!("erro" in cpf) && cpf.pedido.infNFe.dest.xNome === "Cliente Ltda" && cpf.pedido.infNFe.ide.tpAmb === 1, "produção usa o nome real");

const erro = (x: Record<string, unknown>) => { const r = montarNfeAcbr(payload(x), "hom", agora); return "erro" in r ? r.erro! : ""; };
ok(/Inscrição Estadual/.test(erro({ destinatario: { ...payload().destinatario, ie: "" } })), "contribuinte sem IE: erro");
ok(/IBGE/.test(erro({ destinatario: { ...payload().destinatario, endereco: { ...endereco, codigoIbge: "" } } })), "destinatário sem código IBGE: erro");
ok(/soma das parcelas/.test(erro({ pagamento: { tipo: "PRAZO", forma: "BOLETO", duplicatas: [{ numero: "1", vencimento: "2027-01-10", valor: 100 }] } })), "parcelas que não fecham o total: erro");
ok(/hoje ou depois/.test(erro({ pagamento: { tipo: "PRAZO", forma: "BOLETO", duplicatas: [{ numero: "1", vencimento: "2026-01-10", valor: 250 }] } })), "parcela vencida: erro");
const sem = montarNfeAcbr(payload({ pagamento: { tipo: "SEM_PAGAMENTO", forma: "", duplicatas: [] }, frete: 0, modFrete: 9 }), "hom", agora);
ok(!("erro" in sem) && sem.pedido.infNFe.pag.detPag[0].tPag === "90" && !sem.pedido.infNFe.cobr, "sem pagamento: tPag 90 e sem cobrança");

// Regime normal: ICMS 00 com o frete na base
const normal = montarNfeAcbr(payload({
	emitente: { ...emitente, crt: 3, regime: "NORMAL", pisPct: 0.65, cofinsPct: 3 },
	itens: [item({ csosnCst: "00", icmsPct: 18, pisCofinsCst: "01", ibsCbs: { situacaoTributaria: "000", classificacaoTributaria: "000001" }, desconto: 0, quantidade: 1 })],
	frete: 10, pagamento: { tipo: "AVISTA", forma: "PIX", duplicatas: [] },
}), "hom", agora);
if ("erro" in normal) throw new Error(normal.erro);
const icms = normal.pedido.infNFe.det[0].imposto.ICMS.ICMS00;
ok(icms.vBC === 110 && icms.vICMS === 19.8 && normal.pedido.infNFe.total.ICMSTot.vNF === 110, `regime normal: ICMS sobre produto + frete (${JSON.stringify(icms)})`);
ok(normal.pedido.infNFe.infAdic?.infCpl === "Pedido 55", "regime normal sem o texto do Simples");

// --- Tela: dados digitados → pedido ---------------------------------------------------
const dados = nfeDadosSchema.parse({
	destinatario: { documento: "11222333000181", nome: "Cliente Ltda", contribuinte: "ISENTO", cep: "01001000", logradouro: "Rua A", numero: "1", bairro: "Centro", municipio: "São Paulo", codigoIbge: "3550308", uf: "sp" },
	itens: [{ productId: "p1", quantidade: 1.5, precoCent: 1999, descontoCent: 99 }],
	freteCent: 500,
});
ok(totalNfeCent(dados) === 2999 - 99 + 500, `total da tela (${totalNfeCent(dados)})`);
ok(dados.baixarEstoque && dados.pagamento.tipo === "AVISTA" && dados.modFrete === 9, "padrões do rascunho");
const prod: ProdutoNfe = { id: "p1", codigo: "P1", descricao: "Tinta", ean: null, ncm: "32091010", cest: null, unidade: "LT", cfop: "5102", csosn_cst: "102", pis_cofins_cst: "49", origem: 0, icms_pct: null, ibscbs_cst: null, ibscbs_cclasstrib: null, ibscbs_reducao_pct: null };
const its = itensNfe(dados, new Map([["p1", prod]]), [null]);
ok(!("erro" in its) && its[0].quantidade === 1.5 && its[0].valorUnitario === 19.99 && its[0].desconto === 0.99, "itens a partir do cadastro");
ok("erro" in itensNfe(dados, new Map([["p1", { ...prod, ncm: "" }]]), [null]), "produto sem NCM: erro");
ok("erro" in itensNfe(dados, new Map(), [null]), "produto excluído: erro");
const pl = payloadNfe(dados, { ambiente: "HOMOLOGACAO", serie: 1, numero: 1, referencia: "x", emitente }, its as never);
ok(pl.destinatario.indIEDest === 2 && pl.destinatario.endereco.uf === "SP" && pl.modFrete === 0 && pl.frete === 5, "isento = indIEDest 2; frete cobrado sem modalidade vira 'por conta da loja'");
const mp = montarNfeAcbr(pl, "hom", agora);
ok(!("erro" in mp) && mp.totalCent === 3400, `pedido da tela monta (${"erro" in mp ? mp.erro : mp.totalCent})`);

ok(podeCancelarNfe(new Date(Date.now() - 23 * 3600e3).toISOString()) && !podeCancelarNfe(new Date(Date.now() - 25 * 3600e3).toISOString()) && !podeCancelarNfe(null), "prazo de cancelamento de 24 h");

// --- Provider (doc "nfe") contra servidor falso --------------------------------------------
const chamadas: string[] = [];
let escopo = "";
const json = (st: number, j: unknown) => new Response(JSON.stringify(j), { status: st, headers: { "content-type": "application/json" } });
globalThis.fetch = (async (url: string, init: RequestInit = {}) => {
	const u = new URL(url);
	const metodo = init.method ?? "GET";
	chamadas.push(`${metodo} ${u.pathname}`);
	if (u.host === "auth.test") {
		escopo = new URLSearchParams(String(init.body)).get("scope") ?? "";
		return json(200, { access_token: "tokNfe", expires_in: 2592000 });
	}
	if (metodo === "POST" && u.pathname === "/nfe") return json(200, { id: "nfe_1", status: "autorizado", numero: 7, chave: "35261208190426000167550010000000071000000079", autorizacao: { numero_protocolo: "135260000000777" } });
	if (u.pathname === "/nfe/nfe_1/xml") return new Response("<nfeProc><chNFe>x</chNFe></nfeProc>", { status: 200 });
	if (u.pathname === "/nfe/nfe_1/pdf") return new Response(new Uint8Array([37, 80, 68, 70]), { status: 200, headers: { "content-type": "application/pdf" } });
	if (u.pathname === "/nfe/nfe_1/carta-correcao" && metodo === "POST") return json(200, { id: "cce1", status: "pendente" });
	if (u.pathname === "/nfe/nfe_1/carta-correcao") return json(200, { id: "cce1", status: "registrado", numero_protocolo: "135260000000888" });
	if (u.pathname === "/nfe/nfe_1/cancelamento") return json(200, { id: "c1", status: "registrado", numero_protocolo: "135260000000999" });
	return json(404, { error: { code: "NotFound", message: `rota ${metodo} ${u.pathname}` } });
}) as typeof fetch;
const guardado = new Map<string, { valor: string; expiraEm: number }>();
const cache: CacheToken = { ler: async (k) => guardado.get(k) ?? null, gravar: async (k, valor, expiraEm) => void guardado.set(k, { valor, expiraEm }) };
const api = new ClienteAcbr({ clientId: "cid", clientSecret: "seg", baseUrl: "https://hom.test", authUrl: "https://auth.test/token", ambiente: "hom" }, cache, "empresa nfe");
const prov = new AcbrProvider(api, emitente.cnpj, [0, 0], "nfe");
const e = await prov.emitirNfe(payload());
ok(e.status === "AUTORIZADA" && e.notaId === "nfe_1" && !!e.xml && e.protocolo === "135260000000777", `NF-e autorizada (${JSON.stringify(e).slice(0, 100)})`);
ok(chamadas.includes("POST /nfe") && !chamadas.some((c) => c.includes("/nfce")), "usa os caminhos /nfe");
ok(escopo === "empresa nfe" && [...guardado.keys()][0].endsWith(":empresa nfe"), "token com escopo nfe guardado separado do da NFC-e");
const pdf = await prov.obterPdf("nfe_1");
ok(!!pdf && new Uint8Array(pdf)[0] === 37, "DANFE em PDF");
const cce = await prov.cartaCorrecao("nfe_1", "Corrigir o complemento do endereço para sala 2");
ok(cce.status === "REGISTRADA" && cce.protocolo === "135260000000888", `carta de correção registrada após a fila (${JSON.stringify(cce)})`);
const canc = await prov.cancelar("nfe_1", "Cliente desistiu da compra");
ok(canc.status === "CANCELADA", "cancelamento da NF-e");

process.exitCode = falhas ? 1 : 0;
