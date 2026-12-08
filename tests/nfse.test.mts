// NFS-e (DPS do padrão nacional): montagem do pedido e provider contra servidor falso. Rodar: node tests/nfse.test.mts
import { acbrAdmin, AcbrNfseProvider, ClienteAcbr, montarDpsAcbr, opSimpNac, type CacheToken, type NfsePayload } from "../src/worker/fiscal/acbr.ts";
import { nfseDadosSchema, payloadNfse, servicoSchema, totalNfseCent } from "../src/worker/lib/nfse.ts";

let falhas = 0;
const ok = (c: boolean, m: string) => { console.log(c ? "ok -" : "FALHOU:", m); if (!c) falhas++; };
const agora = new Date("2026-12-08T15:00:00Z");

const base = (x: Partial<NfsePayload> = {}): NfsePayload => ({
	referencia: "nfse-1",
	emitente: { cnpj: "08190426000167", uf: "SP", codigoMunicipio: "3550308", im: "1234567" },
	tomador: { documento: "11.222.333/0001-81", nome: "Cliente Ltda", email: "a@b.com", fone: "11999990000", endereco: { logradouro: "Rua A", numero: "10", bairro: "Centro", codigoIbge: "3550308", cep: "01001-000" } },
	servico: { descricao: "Manutenção de computadores", cTribNac: "140101", cnae: "9511-8/00", aliquotaIss: 2 },
	valor: 300, desconto: 20, issRetido: true, pedido: "OS-55", informacoesComplementares: "Garantia de 90 dias",
	...x,
});

const m = montarDpsAcbr(base(), "hom", agora);
if ("erro" in m) throw new Error(m.erro);
const inf = m.pedido.infDPS;
ok(m.pedido.provedor === "padrao" && m.pedido.ambiente === "homologacao" && inf.tpAmb === 2 && inf.dhEmi === "2026-12-08T12:00:00-03:00", "cabeçalho da DPS (provedor da prefeitura, homologação, horário de Brasília)");
ok(inf.prest.CNPJ === "08190426000167" && inf.toma?.CNPJ === "11222333000181" && inf.toma.end?.endNac.CEP === "01001000" && inf.toma.fone === "11999990000", "prestador e tomador com endereço");
ok(inf.serv.cServ.cTribNac === "140101" && inf.serv.cServ.CNAE === "9511800" && inf.serv.locPrest.cLocPrestacao === "3550308" && inf.serv.infoCompl?.xPed === "OS-55", "serviço, CNAE, local e pedido");
ok(inf.valores.vServPrest.vServ === 300 && inf.valores.vDescCondIncond?.vDescIncond === 20 && m.totalCent === 28000, "valor e desconto incondicionado");
ok(inf.valores.trib.tribMun.tpRetISSQN === 2 && inf.valores.trib.tribMun.pAliq === 2 && inf.valores.trib.totTrib.indTotTrib === 0, "ISS retido, alíquota e sem tributos estimados");
const cons = montarDpsAcbr(base({ tomador: null, issRetido: false }), "prod", agora);
ok(!("erro" in cons) && !cons.pedido.infDPS.toma && cons.pedido.infDPS.tpAmb === 1, "consumidor não identificado (sem tomador) em produção");
const erro = (x: Partial<NfsePayload>) => { const r = montarDpsAcbr(base(x), "hom", agora); return "erro" in r ? r.erro! : ""; };
ok(/6 números/.test(erro({ servico: { ...base().servico, cTribNac: "1401" } })), "código nacional com 6 dígitos");
ok(/ISS retido/.test(erro({ tomador: { ...base().tomador!, documento: "52998224725" } })), "ISS retido só com tomador CNPJ");
ok(/endereço/.test(erro({ tomador: { ...base().tomador!, endereco: null } })), "tomador CNPJ precisa de endereço");
ok(/Desconto/.test(erro({ desconto: 300 })), "desconto maior que o serviço");
ok(/IBGE/.test(erro({ emitente: { ...base().emitente, codigoMunicipio: null } })), "loja sem código IBGE");
ok(opSimpNac("MEI") === 2 && opSimpNac("SIMPLES") === 3 && opSimpNac("NORMAL") === 1, "situação no Simples para a configuração");

// Tela → pedido
ok(servicoSchema.safeParse({ descricao: "Conserto", ctribNac: "14.01.01" }).data?.ctribNac === "140101" && !servicoSchema.safeParse({ descricao: "Conserto", ctribNac: "1401" }).success, "serviço: código normalizado e validado");
const d = nfseDadosSchema.parse({ tomador: { documento: "529.982.247-25", nome: "Maria" }, servicoId: "s1", descricao: "", valorCent: 15000, descontoCent: 500 });
ok(totalNfseCent(d) === 14500, "total da tela");
const p = payloadNfse(d, { id: "s1", descricao: "Corte de cabelo", ctrib_nac: "060101", ctrib_mun: null, cnae: null, cnbs: null, aliquota_iss: null }, { referencia: "x", emitente: base().emitente });
ok(p.servico.descricao === "Corte de cabelo" && p.tomador?.documento === "52998224725" && !p.tomador.endereco && p.valor === 150, "descrição do cadastro quando vazia; CPF sem endereço");
ok(!("erro" in montarDpsAcbr(p, "hom", agora)), "pedido da tela monta");

// Provider contra servidor falso
const chamadas: string[] = [];
let escopo = "";
let polls = 0;
let cidadesChamadas = 0;
let cfgNfse: Record<string, unknown> | null = null;
const json = (st: number, j: unknown) => new Response(JSON.stringify(j), { status: st, headers: { "content-type": "application/json" } });
globalThis.fetch = (async (url: string, init: RequestInit = {}) => {
	const u = new URL(url);
	const metodo = init.method ?? "GET";
	chamadas.push(`${metodo} ${u.pathname}`);
	if (u.host === "auth.test") { escopo = new URLSearchParams(String(init.body)).get("scope") ?? ""; return json(200, { access_token: "t", expires_in: 2592000 }); }
	const body = init.body ? JSON.parse(String(init.body)) : null;
	if (metodo === "POST" && u.pathname === "/nfse/dps") {
		if (body.infDPS.serv.cServ.cTribNac === "999999") return json(200, { id: "nfs_2", status: "negada", mensagens: [{ codigo: "E0310", descricao: "Código de tributação inexistente", correcao: "Use um código da lista nacional" }] });
		return json(200, { id: "nfs_1", status: "processando" });
	}
	if (u.pathname === "/nfse/nfs_1") return json(200, ++polls >= 2 ? { id: "nfs_1", status: "autorizada", numero: "123", codigo_verificacao: "ABC123", link_url: "https://pref.test/n/123" } : { id: "nfs_1", status: "processando" });
	if (u.pathname === "/nfse/nfs_1/xml") return new Response("<NFSe><nNFSe>123</nNFSe></NFSe>", { status: 200 });
	if (u.pathname === "/nfse/nfs_1/pdf") return new Response(new Uint8Array([37, 80]), { status: 200 });
	if (u.pathname === "/nfse/nfs_1/cancelamento" && metodo === "POST") return json(200, { id: "c1", status: "pendente" });
	if (u.pathname === "/nfse/nfs_1/cancelamento") return json(200, { id: "c1", status: "concluido" });
	if (u.pathname === "/nfse/cidades") { cidadesChamadas++; return json(200, { "@count": 2, data: ["3550308", "3304557"] }); }
	if (metodo === "PUT" && u.pathname === "/empresas/08190426000167/nfse") { cfgNfse = body; return json(200, body); }
	return json(404, { error: { code: "NotFound", message: `rota ${metodo} ${u.pathname}` } });
}) as typeof fetch;
const guardado = new Map<string, { valor: string; expiraEm: number }>();
const cache: CacheToken = { ler: async (k) => guardado.get(k) ?? null, gravar: async (k, valor, expiraEm) => void guardado.set(k, { valor, expiraEm }) };
const api = new ClienteAcbr({ clientId: "cid", clientSecret: "seg", baseUrl: "https://hom.test", authUrl: "https://auth.test/token", ambiente: "hom" }, cache, "empresa nfse");
const prov = new AcbrNfseProvider(api, "08190426000167", [0, 0, 0]);
const r = await prov.emitir(base());
ok(r.status === "AUTORIZADA" && r.numero === "123" && r.codigoVerificacao === "ABC123" && r.link === "https://pref.test/n/123" && !!r.xml, `NFS-e autorizada depois da fila (${JSON.stringify(r).slice(0, 120)})`);
ok(escopo === "empresa nfse" && chamadas.includes("POST /nfse/dps"), "token com escopo nfse e envio da DPS");
const neg = await prov.emitir(base({ servico: { ...base().servico, cTribNac: "999999" } }));
ok(neg.status === "REJEITADA" && /E0310/.test(neg.motivo) && /Como corrigir/.test(neg.motivo), `negada com a mensagem da prefeitura (${neg.status === "REJEITADA" ? neg.motivo : ""})`);
ok(!!(await prov.obterPdf("nfs_1")), "PDF da NFS-e");
const c = await prov.cancelar("nfs_1", "1", "Valor digitado errado na nota");
ok(c.status === "CANCELADA", "cancelamento concluído depois da fila");

// Login da prefeitura vai junto na configuração da NFS-e (campos vazios não vão)
await acbrAdmin.configurarNfse(api, "08190426000167", 3, { login: "loja01", senha: "s3nh@", token: "" });
const pref = cfgNfse?.prefeitura as Record<string, string> | undefined;
ok(pref?.login === "loja01" && pref.senha === "s3nh@" && !("token" in pref) && (cfgNfse?.regTrib as { opSimpNac: number }).opSimpNac === 3, "configuração com login da prefeitura");
await acbrAdmin.configurarNfse(api, "08190426000167", 1, null);
ok(!!cfgNfse && !("prefeitura" in cfgNfse), "sem login: configuração sem o grupo prefeitura");

// Cidades atendidas pela ACBr (lista guardada por 1 dia)
ok((await acbrAdmin.cidadeAtendidaNfse(api, cache, "3550308")) === true, "São Paulo atendida");
ok((await acbrAdmin.cidadeAtendidaNfse(api, cache, "1100015")) === false && cidadesChamadas === 1, "cidade fora da lista: não atendida (lista vinda do cache)");

process.exitCode = falhas ? 1 : 0;
