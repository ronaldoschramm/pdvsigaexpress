const BASE = process.env.BASE ?? "http://localhost:5173/api";
for (let i = 0; i < 90; i++) { try { if ((await fetch(BASE + "/health")).ok) break; } catch {} await new Promise((r) => setTimeout(r, 1000)); }
let cookie = "";
const call = async (path, { method, body } = {}) => {
	const r = await fetch(BASE + path, { method: method ?? (body ? "POST" : "GET"), headers: { ...(body ? { "content-type": "application/json" } : {}), ...(cookie ? { cookie } : {}) }, body: body ? JSON.stringify(body) : undefined });
	const sc = r.headers.get("set-cookie"); if (sc) cookie = sc.split(";")[0];
	return { status: r.status, json: await r.json().catch(() => null) };
};
const ok = (c, m) => { console.log(c ? "ok -" : "FALHOU:", m); if (!c) process.exitCode = 1; };
const sfx = String(Date.now()).slice(-6);
await call("/auth/signup", { body: { cnpj: `77111222${sfx}`, razaoSocial: "Acai Teste MEI", uf: "SC", regime: "MEI", nome: "Teste", email: `dn${sfx}@t.test`, senha: "teste-local-123", pin: "1234", aceiteTermos: true } });
ok(/Token válido/.test((await call("/tenant/devnota")).json.mensagem), "diagnóstico usa a DevNota quando há token");
const p1 = (await call("/products", { body: { descricao: "Acai 500ml", codigo: "A1", ean: "7891000100103", precoCent: 1800, ncm: "21069090" } })).json.id;
const p2 = (await call("/products", { body: { descricao: "Granola", codigo: "G1", precoCent: 600, ncm: "00000000" } })).json.id;
// 2 açaí (36,00) -2,00 no item + granola 6,00; desconto no total 4,00 → 36,00. Dinheiro 50, troco 14.
const s1 = crypto.randomUUID();
await call("/sales/sync", { body: { sales: [{ id: s1, tipo: "FISCAL", criadoEm: new Date().toISOString(), customerDoc: "52998224725", descontoCent: 400, itens: [{ productId: p1, qtdMilesimos: 2000, precoCent: 1800, descontoCent: 200 }, { productId: p2, qtdMilesimos: 1000, precoCent: 600 }], pagamentos: [{ forma: "DINHEIRO", valorCent: 5000, trocoCent: 1400 }] }] } });
let r = await call(`/sales/${s1}/nfce`, { method: "POST" });
ok(r.json.status === "REJEITADA" && /Como corrigir/.test(r.json.mensagem), `rejeição com correção da DevNota: ${JSON.stringify(r.json.mensagem)}`);
const num1 = (await call(`/sales/${s1}`)).json.docs[0].numero;
await call(`/products/${p2}`, { method: "PUT", body: { descricao: "Granola", codigo: "G1", precoCent: 600, ncm: "19042000" } });
r = await call(`/sales/${s1}/nfce`, { method: "POST" });
ok(r.json.status === "AUTORIZADA" && r.json.emissor === "DevNota", `autorizada pela DevNota (${JSON.stringify(r.json)})`);
ok(r.json.doc?.numero === num1, `reenvio após correção reaproveita o número ${num1}`);
ok(/nota\/pdf/.test(r.json.doc?.danfe_url ?? ""), "link do DANFCE salvo");
const d = (await call(`/sales/${s1}`)).json;
ok(d.docs.length === 1 && d.docs[0].status === "AUTORIZADA", "uma única linha fiscal (sem número perdido)");
// Cancelamento assíncrono: POST /cancelar → protocolo → processado
r = await call(`/sales/${s1}/cancelar`, { body: { justificativa: "RECUSAR: teste de recusa da SEFAZ" } });
ok(r.status === 422 && r.json.status === "AUTORIZADA" && /Prazo de cancelamento superior/.test(r.json.mensagem), `recusa da SEFAZ mantém a nota autorizada: ${r.json.mensagem}`);
r = await call(`/sales/${s1}/cancelar`, { body: { justificativa: "Cliente desistiu da compra após a emissão" } });
ok(r.status === 200 && r.json.status === "CANCELADA", `cancelada após a SEFAZ confirmar: ${r.json.mensagem}`);
