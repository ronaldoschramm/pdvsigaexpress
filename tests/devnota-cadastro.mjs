// Cadastro fiscal + certificado pelo PDV, contra a DevNota falsa (tests/fake-devnota.mjs).
const BASE = process.env.BASE ?? "http://localhost:5173/api";
let cookie = "";
const call = async (path, { method, body } = {}) => {
	const r = await fetch(BASE + path, { method: method ?? (body ? "POST" : "GET"), headers: { ...(body ? { "content-type": "application/json" } : {}), ...(cookie ? { cookie } : {}) }, body: body ? JSON.stringify(body) : undefined });
	const sc = r.headers.get("set-cookie"); if (sc) cookie = sc.split(";")[0];
	return { status: r.status, json: await r.json().catch(() => null) };
};
const ok = (c, m) => { console.log(c ? "ok -" : "FALHOU:", m); if (!c) process.exitCode = 1; };
const sfx = String(Date.now()).slice(-6);
await call("/auth/signup", { body: { cnpj: `66111222${sfx}`, razaoSocial: "Mercadinho Teste", uf: "SC", regime: "SIMPLES", nome: "Gerente", email: `cf${sfx}@t.test`, senha: "teste-local-123", pin: "1234", aceiteTermos: true } });
const dados = { razaoSocial: "Mercadinho Teste LTDA", nomeFantasia: "Mercadinho", ie: "254.123.456", email: "", cnae: "4712-1/00", cep: "88010-000", logradouro: "Rua Felipe Schmidt", numero: "10", bairro: "Centro", municipio: "Florianópolis", codigoIbge: "4205407" };

let r = await call("/tenant/fiscal", { method: "PUT", body: { ...dados, cep: "123" } });
ok(r.status === 400, "CEP inválido recusado");
r = await call("/tenant/fiscal/certificado", { body: { arquivoBase64: "A".repeat(500), senha: "x" } });
ok(r.status === 409, "certificado antes do cadastro é recusado");
r = await call("/tenant/fiscal", { method: "PUT", body: { ...dados, csc: { id: "1", homologacao: "CSC-HOMOLOG-123" } } });
ok(r.status === 200 && r.json.enviadoDevnota && /^[0-9a-f-]{36}$/.test(r.json.devnotaCompanyUuid), `empresa criada na DevNota, UUID ${r.json.devnotaCompanyUuid}`);
ok(r.json.prontidao?.homologacao.join() === "certificado", `prontidão: falta só o certificado (${JSON.stringify(r.json.prontidao)})`);
const uuid1 = r.json.devnotaCompanyUuid;
r = await call("/tenant");
ok(r.json.tenant.devnota_company_uuid === uuid1 && r.json.tenant.ie === "254123456", "UUID e IE gravados na loja");
r = await call("/tenant/fiscal", { method: "PUT", body: { ...dados, numero: "20" } });
ok(r.json.devnotaCompanyUuid === uuid1, "salvar de novo atualiza a mesma empresa (não duplica)");

const pfx = Buffer.from("conteudo-binario-do-certificado-de-teste".repeat(10)).toString("base64");
r = await call("/tenant/fiscal/certificado", { body: { arquivoBase64: `data:application/x-pkcs12;base64,${pfx}`, senha: "senha-errada" } });
ok(r.status === 422 && /Senha do certificado incorreta/.test(r.json.erro), `senha errada: ${r.json.erro}`);
r = await call("/tenant/fiscal/certificado", { body: { arquivoBase64: `data:application/x-pkcs12;base64,${pfx}`, senha: "senha-certa" } });
ok(r.status === 200 && r.json.validade === "2027-01-10", "certificado aceito, validade 2027-01-10");
r = await call("/tenant/fiscal");
ok(r.json.devnota.prontidao.homologacao.length === 0 && r.json.cadastro.certificado_validade === "2027-01-10", "cadastro pronto para homologação");
r = await call("/auth/me");
ok(r.json.tenant.certificado_validade === "2027-01-10", "validade disponível para o aviso de vencimento");
console.log("PFX_MARCA=" + pfx.slice(0, 30));
