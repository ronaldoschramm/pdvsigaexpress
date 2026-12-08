// Adapter da ACBr API contra um servidor falso (fetch substituído). Rodar: node tests/acbr-adapter.test.mts
import { AcbrProvider, ClienteAcbr, montarNfceAcbr, dataHoraSefaz, gtinValido, type CacheToken } from "../src/worker/fiscal/acbr.ts";

let falhas = 0;
const ok = (c: boolean, m: string) => { console.log(c ? "ok -" : "FALHOU:", m); if (!c) falhas++; };

const payload = (x: Record<string, unknown> = {}) => ({
	ambiente: "HOMOLOGACAO" as const,
	serie: 1,
	numero: 42,
	referencia: "venda-1",
	emitente: { cnpj: "08190426000167", ie: "123.456.789.110", razaoSocial: "Loja", uf: "SP", regime: "SIMPLES", crt: 1 as const, endereco: null, codigoMunicipio: "3528502" },
	destinatario: { documento: "529.982.247-25" },
	// 2 × 18,00 com 2,00 de desconto no item + 4,00 de rateio → 30,00 ; granola 0,350 kg × 15,99 = 5,60
	itens: [
		{ seq: 1, codigo: "A1", ean: "7891000100103", descricao: "Acai 500ml", ncm: "21069090", cest: null, cfop: "5102", csosnCst: "102", pisCofinsCst: "49", origem: 0, unidade: "UN", quantidade: 2, valorUnitario: 18, desconto: 6 },
		{ seq: 2, codigo: "G1", ean: "123", descricao: "Granola", ncm: "19042000", cest: null, cfop: "5405", csosnCst: "500", pisCofinsCst: "04", origem: 0, unidade: "KG", quantidade: 0.35, valorUnitario: 15.99, desconto: 0 },
	],
	pagamentos: [
		{ forma: "PIX", valor: 10, troco: 0 },
		{ forma: "DINHEIRO", valor: 25.6, troco: 14.4 },
	],
	informacoesComplementares: "Boas festas",
	...x,
});

// --- Montagem da nota ---------------------------------------------------------
const m = montarNfceAcbr(payload(), "hom", new Date("2026-12-04T15:00:00Z"));
if ("erro" in m) throw new Error(m.erro);
const inf = m.pedido.infNFe;
const tot = inf.total.ICMSTot;
ok(tot.vProd === 41.6 && tot.vDesc === 6 && tot.vNF === 35.6, `totais: vProd ${tot.vProd}, vDesc ${tot.vDesc}, vNF ${tot.vNF}`);
const somaPag = inf.pag.detPag.reduce((a, p) => a + p.vPag, 0);
ok(Math.round((somaPag - (inf.pag.vTroco ?? 0)) * 100) === 3560 && inf.pag.vTroco === 14.4, `pagamentos − troco = vNF (vPag ${somaPag}, troco ${inf.pag.vTroco})`);
ok(inf.pag.detPag[0].tPag === "17" && (inf.pag.detPag[0] as { card?: { tpIntegra: number } }).card?.tpIntegra === 2, "Pix: tPag 17 com pagamento não integrado");
ok(inf.pag.detPag[1].tPag === "01" && inf.pag.detPag[1].vPag === 40, "dinheiro: valor entregue (com troco)");
ok(inf.ide.dhEmi === "2026-12-04T12:00:00-03:00" && inf.ide.cUF === 35 && inf.ide.tpAmb === 2 && inf.ide.mod === 65, "ide: horário de Brasília, UF 35, homologação, modelo 65");
ok(inf.det[0].prod.xProd.startsWith("NOTA FISCAL EMITIDA EM AMBIENTE DE HOMOLOGACAO"), "homologação: 1º item com o texto exigido pela SEFAZ");
ok(inf.det[1].prod.vProd === 5.6 && inf.det[1].prod.cEAN === "SEM GTIN", "item pesado: 0,350 × 15,99 = 5,60 e EAN inválido vira SEM GTIN");
ok(JSON.stringify(inf.det[1].imposto.ICMS) === JSON.stringify({ ICMSSN500: { orig: 0, CSOSN: "500" } }), "CSOSN 500 no grupo ICMSSN500");
ok("PISNT" in inf.det[1].imposto.PIS && "PISOutr" in inf.det[0].imposto.PIS, "PIS: CST 04 não tributado, 49 outras operações");
ok(inf.dest?.CPF === "52998224725" && inf.emit.IE === "123456789110", "destinatário CPF e IE só com números");
ok(inf.infAdic?.infCpl === "Boas festas", "mensagem da loja em infCpl");
const prod = montarNfceAcbr(payload(), "prod");
ok(!("erro" in prod) && prod.pedido.infNFe.det[0].prod.xProd === "Acai 500ml" && prod.pedido.ambiente === "producao", "produção: descrição real e ambiente producao");
ok("erro" in montarNfceAcbr(payload({ emitente: { ...payload().emitente, codigoMunicipio: null } }), "hom"), "sem código IBGE: erro claro antes de enviar");
// --- Regime normal (Lucro Presumido) ------------------------------------------------
// Item 1: 36,00 − 6,00 = 30,00, CST 00 a 18% → ICMS 5,40; PIS/COFINS sobre 24,60 → 0,16 e 0,74;
// IBS/CBS sobre 24,60 − 0,16 − 0,74 = 23,70 → IBS UF 0,1% = 0,02 e CBS 0,9% = 0,21 (2026).
// Item 2: 5,60 com ST (CST 60), PIS/COFINS não tributado (04) → IBS/CBS sobre 5,60 → 0,01 e 0,05.
const ibs = { situacaoTributaria: "000", classificacaoTributaria: "000001" };
const pNormal = (x: Record<string, unknown> = {}, itens?: Record<string, unknown>[]) =>
	payload({
		emitente: { ...payload().emitente, regime: "NORMAL", crt: 3, pisPct: 0.65, cofinsPct: 3 },
		itens: itens ?? [
			{ ...payload().itens[0], csosnCst: "00", pisCofinsCst: "01", icmsPct: 18, ibsCbs: ibs },
			{ ...payload().itens[1], csosnCst: "60", pisCofinsCst: "04", ibsCbs: ibs },
		],
		...x,
	});
const n = montarNfceAcbr(pNormal(), "hom", new Date("2026-12-07T15:00:00Z"));
if ("erro" in n) throw new Error(n.erro);
const ni = n.pedido.infNFe;
const imp0 = ni.det[0].imposto as Record<string, any>;
const imp1 = ni.det[1].imposto as Record<string, any>;
ok(ni.emit.CRT === 3, "regime normal: CRT 3");
ok(JSON.stringify(imp0.ICMS) === JSON.stringify({ ICMS00: { orig: 0, CST: "00", modBC: 3, vBC: 30, pICMS: 18, vICMS: 5.4 } }), `CST 00: ICMS 18% sobre 30,00 (${JSON.stringify(imp0.ICMS)})`);
ok(imp0.PIS.PISAliq.vBC === 24.6 && imp0.PIS.PISAliq.vPIS === 0.16 && imp0.COFINS.COFINSAliq.vCOFINS === 0.74, "PIS/COFINS cumulativo sobre o valor sem ICMS");
const g0 = imp0.IBSCBS.gIBSCBS;
ok(imp0.IBSCBS.CST === "000" && imp0.IBSCBS.cClassTrib === "000001" && g0.vBC === 23.7, `IBS/CBS: base sem ICMS/PIS/COFINS (${g0.vBC})`);
ok(g0.gIBSUF.pIBSUF === 0.1 && g0.gIBSUF.vIBSUF === 0.02 && g0.gIBSMun.vIBSMun === 0 && g0.gCBS.pCBS === 0.9 && g0.gCBS.vCBS === 0.21 && g0.vIBS === 0.02, "IBS/CBS: alíquotas de referência de 2026");
ok("ICMS60" in imp1.ICMS && "PISNT" in imp1.PIS && imp1.IBSCBS.gIBSCBS.vBC === 5.6, "CST 60 (ST): sem ICMS próprio, IBS/CBS sobre o valor do item");
const tn = ni.total as Record<string, any>;
ok(tn.ICMSTot.vBC === 30 && tn.ICMSTot.vICMS === 5.4 && tn.ICMSTot.vPIS === 0.16 && tn.ICMSTot.vCOFINS === 0.74 && tn.ICMSTot.vNF === 35.6, "totais do ICMS/PIS/COFINS; vNF não muda");
ok(tn.IBSCBSTot.vBCIBSCBS === 29.3 && tn.IBSCBSTot.gIBS.vIBS === 0.03 && tn.IBSCBSTot.gIBS.gIBSUF.vIBSUF === 0.03 && tn.IBSCBSTot.gCBS.vCBS === 0.26, `IBSCBSTot soma os itens (${JSON.stringify(tn.IBSCBSTot)})`);
const n27 = montarNfceAcbr(pNormal({ emitente: { ...pNormal().emitente } }, [{ ...payload().itens[0], csosnCst: "00", pisCofinsCst: "01", icmsPct: 18, ibsCbs: { ...ibs, aliquotaCBS: 8.8 } }]), "hom", new Date("2027-02-01T15:00:00Z"));
ok(!("erro" in n27) && (n27.pedido.infNFe.det[0].imposto as any).IBSCBS.gIBSCBS.gIBSMun.pIBSMun === 0.05 && (n27.pedido.infNFe.det[0].imposto as any).IBSCBS.gIBSCBS.gCBS.pCBS === 8.8, "2027: IBS 0,05% + 0,05% e CBS da loja");
const red = montarNfceAcbr(pNormal({}, [{ ...payload().itens[0], csosnCst: "60", pisCofinsCst: "04", ibsCbs: { situacaoTributaria: "200", classificacaoTributaria: "200003", percentualReducaoCBS: 60 } }]), "hom", new Date("2026-12-07T15:00:00Z"));
ok(!("erro" in red) && JSON.stringify((red.pedido.infNFe.det[0].imposto as any).IBSCBS.gIBSCBS.gCBS.gRed) === JSON.stringify({ pRedAliq: 60, pAliqEfet: 0.36 }), "CST 200: redução de 60% na alíquota");
const erroN = (itens: Record<string, unknown>[], x: Record<string, unknown> = {}) => {
	const r = montarNfceAcbr(pNormal(x, itens), "hom", new Date("2026-12-07T15:00:00Z"));
	return "erro" in r ? r.erro : "";
};
ok(/alíquota do ICMS/.test(erroN([{ ...payload().itens[0], csosnCst: "00", pisCofinsCst: "01", ibsCbs: ibs }])), "CST 00 sem alíquota: erro claro");
ok(/CSOSN 102/.test(erroN([{ ...payload().itens[0], csosnCst: "102", pisCofinsCst: "01", icmsPct: 18, ibsCbs: ibs }])), "perfil ainda com CSOSN do Simples: erro claro");
ok(/IBS\/CBS/.test(erroN([{ ...payload().itens[0], csosnCst: "60", pisCofinsCst: "01" }])), "sem grupo IBS/CBS: erro claro");
ok(/PIS/.test(erroN([{ ...payload().itens[0], csosnCst: "60", pisCofinsCst: "01", ibsCbs: ibs }], { emitente: { ...payload().emitente, crt: 3 } })), "sem alíquota de PIS da loja: erro claro");
const sn = montarNfceAcbr(payload({ itens: [{ ...payload().itens[0], ibsCbs: ibs }] }), "hom");
ok(!("erro" in sn) && !("IBSCBS" in sn.pedido.infNFe.det[0].imposto) && !("IBSCBSTot" in sn.pedido.infNFe.total), "Simples: nota continua sem IBS/CBS");
// GTIN: dígito verificador e prefixo GS1
ok(gtinValido("7898953501254") && gtinValido("7908778800309") && gtinValido("012345678905") && gtinValido("17891000100100"), "GTIN válidos (EAN-13, UPC-12, GTIN-14)");
ok(!gtinValido("7898953501255"), "dígito verificador errado: inválido");
ok(!gtinValido("2000000000015") && !gtinValido("2900000000018"), "prefixo 2 (código interno da loja): inválido");
ok(!gtinValido("0400000000005") && !gtinValido("9800000000006"), "prefixos restritos e de cupons: inválidos");
ok(!gtinValido("0000000000000") && !gtinValido("123") && !gtinValido(null), "zeros, tamanho errado e vazio: inválidos");
const comInterno = montarNfceAcbr(payload({ itens: [{ ...payload().itens[0], ean: "2000000000015" }] }), "hom");
ok(!("erro" in comInterno) && comInterno.pedido.infNFe.det[0].prod.cEAN === "SEM GTIN" && comInterno.pedido.infNFe.det[0].prod.cEANTrib === "SEM GTIN", "código interno vai como SEM GTIN");
ok(dataHoraSefaz("AM", new Date("2026-12-04T15:00:00Z")) === "2026-12-04T11:00:00-04:00", "fuso do Amazonas");

// --- Provider contra servidor falso -----------------------------------------------
const chamadas: string[] = [];
let tokens = 0;
let token401 = false;
const notas = new Map<string, { status: string; polls: number; ref: string; rejeitar: boolean }>();
let seq = 0;
const json = (st: number, j: unknown) => new Response(JSON.stringify(j), { status: st, headers: { "content-type": "application/json" } });
globalThis.fetch = (async (url: string, init: RequestInit = {}) => {
	const u = new URL(url);
	const metodo = init.method ?? "GET";
	chamadas.push(`${metodo} ${u.pathname}`);
	if (u.host === "auth.test") {
		tokens++;
		return json(200, { access_token: `tok${tokens}`, expires_in: 2592000 });
	}
	const auth = (init.headers as Record<string, string>).Authorization;
	if (token401 && auth === "Bearer tok1") return json(401, { error: { code: "Unauthorized", message: "token" } });
	const body = init.body ? JSON.parse(String(init.body)) : null;
	if (metodo === "POST" && u.pathname === "/nfce") {
		if ([...notas.values()].some((n) => n.ref === body.referencia)) return json(400, { error: { code: "DuplicatedReference", message: "Referência já utilizada" } });
		const id = `nfc_${++seq}`;
		notas.set(id, { status: "pendente", polls: 0, ref: body.referencia, rejeitar: body.infNFe.det.some((d: { prod: { NCM: string } }) => d.prod.NCM === "00000000") });
		return json(200, { id, status: "pendente", ambiente: body.ambiente });
	}
	if (metodo === "GET" && u.pathname === "/nfce") {
		const data = [...notas.entries()].filter(([, n]) => n.ref === u.searchParams.get("referencia")).map(([id, n]) => ({ id, status: n.status }));
		return json(200, { data });
	}
	let r = /^\/nfce\/(nfc_\d+)$/.exec(u.pathname);
	if (r) {
		const n = notas.get(r[1])!;
		if (n.status === "pendente" && ++n.polls >= 2) n.status = n.rejeitar ? "rejeitado" : "autorizado";
		if (n.status === "rejeitado") return json(200, { id: r[1], status: "rejeitado", autorizacao: { status: "rejeitado", codigo_status: 778, motivo_status: "Informado NCM inexistente [nItem:1]" } });
		return json(200, { id: r[1], status: n.status, numero: 42, chave: "35261208190426000167650010000000421000000425", autorizacao: { numero_protocolo: "135260000000001" } });
	}
	r = /^\/nfce\/(nfc_\d+)\/xml$/.exec(u.pathname);
	if (r) return new Response(`<nfeProc><qrCode>https://qr</qrCode><chNFe>${r[1]}</chNFe></nfeProc>`, { status: 200, headers: { "content-type": "application/xml" } });
	r = /^\/nfce\/(nfc_\d+)\/cancelamento$/.exec(u.pathname);
	if (r && metodo === "POST") return json(200, { id: "evt1", status: "pendente" });
	if (r && metodo === "GET") return json(200, { id: "evt1", status: "registrado", numero_protocolo: "135260000000099" });
	if (metodo === "POST" && u.pathname === "/nfce/inutilizacoes") {
		return json(200, { id: "inu1", status: "rejeitado", codigo_status: 998, motivo_status: "Servico Desativado", mensagem: "Inutilização desativada pela SEFAZ-SP desde 11/11/2026" });
	}
	return json(404, { error: { code: "NotFound", message: `rota ${metodo} ${u.pathname}` } });
}) as typeof fetch;

const guardado = new Map<string, { valor: string; expiraEm: number }>();
const cache: CacheToken = { ler: async (k) => guardado.get(k) ?? null, gravar: async (k, valor, expiraEm) => void guardado.set(k, { valor, expiraEm }) };
const api = new ClienteAcbr({ clientId: "cid", clientSecret: "seg", baseUrl: "https://hom.test", authUrl: "https://auth.test/token", ambiente: "hom" }, cache);
const prov = new AcbrProvider(api, "08190426000167", [0, 0, 0]);

let e = await prov.emitir(payload());
ok(e.status === "AUTORIZADA" && e.notaId === "nfc_1" && e.protocolo === "135260000000001", `autorizada após a fila (${JSON.stringify(e).slice(0, 120)})`);
ok(e.status === "AUTORIZADA" && !!e.xml?.includes("<qrCode>"), "XML baixado junto com a autorização (para o R2 e o QR Code)");
e = await prov.emitir(payload({ referencia: "venda-2" }));
ok(tokens === 1 && guardado.size === 1, `token pedido uma vez só e guardado (${tokens} pedidos)`);

// Rejeição e reenvio da mesma venda depois de corrigir: referência repetida → nota nova com outra referência
const ruim = payload({ referencia: "venda-3", itens: [{ ...payload().itens[0], ncm: "00000000" }] });
e = await prov.emitir(ruim);
ok(e.status === "REJEITADA" && e.codigo === "778" && /NCM inexistente/.test(e.motivo), `rejeição da SEFAZ com código e motivo (${JSON.stringify(e)})`);
e = await prov.emitir(payload({ referencia: "venda-3" }));
ok(e.status === "AUTORIZADA", `reenvio após correção autoriza (${e.status})`);
ok([...notas.values()].filter((n) => n.ref.startsWith("venda-3")).length === 2, "o reenvio usou uma referência nova (a rejeitada continua registrada)");
// Reenvio de venda já autorizada: não emite outra nota
const antes = notas.size;
e = await prov.emitir(payload({ referencia: "venda-1" }));
ok(e.status === "AUTORIZADA" && e.notaId === "nfc_1" && notas.size === antes, "venda já autorizada não gera nota duplicada");

// Consulta pelo cron: por id e pela referência
e = await prov.consultar({ protocolo: null, referencia: "venda-2", ambiente: "HOMOLOGACAO" });
ok(e.status === "AUTORIZADA" && e.notaId === "nfc_2", "consulta pela referência (quando a emissão ficou sem resposta)");

// Token revogado: renova uma vez e repete a chamada
token401 = true;
e = await prov.consultar({ protocolo: "nfc_1", referencia: "", ambiente: "HOMOLOGACAO" });
ok(e.status === "AUTORIZADA" && tokens === 2, `401 renova o token e repete (${tokens} pedidos de token)`);

const c = await prov.cancelar("nfc_1", "Cliente desistiu da compra após a emissão");
ok(c.status === "CANCELADA" && c.protocolo === "135260000000099", `cancelamento registrado (${JSON.stringify(c)})`);
const inu = await prov.inutilizar({ ambiente: "HOMOLOGACAO", serie: 1, numeroInicial: 5, numeroFinal: 6, justificativa: "Falha no sistema ao emitir" });
ok(inu.status === "RECUSADA" && /998/.test(inu.motivo) && /SEFAZ-SP/.test(inu.motivo), `inutilização recusada mostra o aviso da ACBr (${inu.status === "RECUSADA" ? inu.motivo : ""})`);

process.exitCode = falhas ? 1 : 0;
