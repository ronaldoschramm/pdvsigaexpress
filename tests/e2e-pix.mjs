// Pix com confirmação automática no caixa (Asaas DA LOJA simulado na porta 5198, FIN_ASAAS_URL no .dev.vars).
// Rodar com o dev server no ar: node tests/e2e-pix.mjs (não junto com o e2e-financeiro, que usa a mesma porta)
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
const espera = (ms) => new Promise((r) => setTimeout(r, ms));

// ----- Asaas da loja simulado -----
const http = await import("node:http");
const CHAVE = `$aact_pix_${sfx}_0123456789abcdef`;
const fake = { qrs: [], pays: [], webhooks: [], apagados: [], n: 0, semChave: false };
const srv = http.createServer(async (req, res) => {
	let corpo = "";
	for await (const ch of req) corpo += ch;
	const b = corpo ? JSON.parse(corpo) : {};
	const env = (st, j) => { res.writeHead(st, { "content-type": "application/json" }); res.end(JSON.stringify(j)); };
	if (req.headers.access_token !== CHAVE) return env(401, { errors: [{ description: "A chave de API fornecida é inválida" }] });
	const u = new URL(req.url, "http://x");
	let x;
	if (req.method === "GET" && u.pathname === "/v3/customers") return env(200, { data: [] });
	if (req.method === "POST" && u.pathname === "/v3/webhooks") { fake.webhooks.push(b); return env(200, { id: `wh_${++fake.n}`, ...b }); }
	if (req.method === "GET" && u.pathname === "/v3/pix/addressKeys") return env(200, { data: fake.semChave ? [] : [{ id: "k1", key: "12345678000199", status: "ACTIVE" }] });
	if (req.method === "POST" && u.pathname === "/v3/pix/qrCodes/static") { x = { id: `qr_${sfx}_${++fake.n}`, payload: `00020126PIXAUTO${fake.n}`, ...b }; fake.qrs.push(x); return env(200, x); }
	if ((x = u.pathname.match(/^\/v3\/pix\/qrCodes\/static\/([^/]+)$/)) && req.method === "DELETE") { fake.apagados.push(x[1]); return env(200, { deleted: true, id: x[1] }); }
	if (req.method === "GET" && u.pathname === "/v3/payments") return env(200, { data: fake.pays.filter((p) => p.pixQrCodeId === u.searchParams.get("pixQrCodeId")) });
	env(404, { errors: [{ description: "rota simulada inexistente" }] });
});
await new Promise((r) => srv.listen(5198, "127.0.0.1", r));
/** Cliente pagou o QR: o Asaas cria o pagamento (consulta direta passa a achar). */
const pagar = (qr) => { const p = { id: `pay_${sfx}_${++fake.n}`, status: "RECEIVED", value: qr.value, pixQrCodeId: qr.id, billingType: "PIX", paymentDate: "2026-12-09" }; fake.pays.push(p); return p; };

try {
	const ADM = client();
	const ADMIN_EMAIL = "admin@pdvsiga.test";
	if ((await ADM("/auth/login", { body: { email: ADMIN_EMAIL, senha: "admin-local-1234" } })).status !== 200) {
		await ADM("/auth/signup", { body: { cnpj: "10101010000110", razaoSocial: "Plataforma SigaExpress", uf: "SP", nome: "Admin", email: ADMIN_EMAIL, senha: "admin-local-1234", pin: "9090" } });
	}

	const G = client();
	await G("/auth/signup", { body: { cnpj: `61234567${sfx}`, razaoSocial: "Loja Pix Ltda", uf: "SP", nome: "Pia", email: `pia${sfx}@pix.test`, senha: "senha1234", pin: "1234" } });
	let me = (await G("/auth/me")).json;
	const tenant = me.tenant.id;
	ok(!me.tenant.pix_auto && !me.tenant.pix_auto_liberado, "loja nova: Pix automático desligado");
	let r = await G("/pix-auto");
	ok(r.json.liberado === false && r.json.ligado === false, "situação: não liberado");
	r = await G("/pix-auto/integracao", { method: "PUT", body: { chave: CHAVE, ambiente: "SANDBOX" } });
	ok(r.status === 403, "sem liberação da administração, a loja não consegue ligar");
	ok((await G("/pix-auto/cobrancas", { body: { valorCent: 1000 } })).status === 403, "sem liberação, não gera cobrança");
	ok((await G(`/admin/lojas/${tenant}/pix-auto`, { method: "PUT", body: { liberado: true } })).status === 403, "gerente da loja não libera sozinho");

	r = await ADM(`/admin/lojas/${tenant}/pix-auto`, { method: "PUT", body: { liberado: true } });
	ok(r.status === 200, "administração libera o Pix automático");
	let loja = (await ADM("/admin/lojas")).json.lojas.find((l) => l.id === tenant);
	ok(loja.pix_auto_liberado === 1 && !loja.asaas_ligado, "lista da administração: liberado, falta ligar o Asaas");
	me = (await G("/auth/me")).json;
	ok(me.tenant.pix_auto_liberado === 1 && !me.tenant.pix_auto, "liberado, mas o caixa só usa depois de ligar o Asaas");
	ok((await G("/pix-auto/cobrancas", { body: { valorCent: 1000 } })).status === 409, "sem Asaas ligado: pede para ligar");

	r = await G("/pix-auto/integracao", { method: "PUT", body: { chave: "chave-errada-0123456789abc", ambiente: "SANDBOX" } });
	ok(r.status === 422, "chave errada do Asaas é recusada");
	r = await G("/pix-auto/integracao", { method: "PUT", body: { chave: CHAVE, ambiente: "SANDBOX" } });
	const wh = fake.webhooks.at(-1);
	ok(r.status === 200 && r.json.webhookOk && wh?.url.endsWith(`/api/webhooks/financeiro/asaas/${tenant}`) && wh.events.includes("PAYMENT_RECEIVED"), "Asaas ligado e aviso de pagamento cadastrado");
	me = (await G("/auth/me")).json;
	ok(me.tenant.pix_auto === 1, "caixa passa a usar o Pix automático");
	loja = (await ADM("/admin/lojas")).json.lojas.find((l) => l.id === tenant);
	ok(loja.asaas_ligado === 1, "administração vê o Asaas ligado");

	// cobrança paga pela consulta direta (sem aviso)
	r = await G("/pix-auto/cobrancas", { body: { valorCent: 4590 } });
	const c1 = r.json;
	const qr1 = fake.qrs.at(-1);
	ok(r.status === 201 && c1.status === "PENDENTE" && c1.payload === qr1.payload && c1.valorCent === 4590, "gera o QR com o valor");
	ok(qr1.value === 45.9 && qr1.allowsMultiplePayments === false && qr1.addressKey === "12345678000199" && qr1.expirationSeconds === 1800 && qr1.format === "PAYLOAD", "QR de uso único, na chave Pix da conta, vale 30 min");
	r = await G(`/pix-auto/cobrancas/${c1.id}`);
	ok(r.json.status === "PENDENTE", "antes de pagar: pendente");
	pagar(qr1);
	r = await G(`/pix-auto/cobrancas/${c1.id}`);
	ok(r.json.status === "PENDENTE", "consulta direta respeita o intervalo (não martela o Asaas)");
	await espera(4200);
	r = await G(`/pix-auto/cobrancas/${c1.id}`);
	ok(r.json.status === "PAGO" && r.json.pagoCent === 4590, "pago: confirmado pela consulta direta ao Asaas");

	// venda com o Pix confirmado
	const prod = (await G("/products", { body: { descricao: "Bolo de pote", codigo: "1", precoCent: 4590, ncm: "19059090" } })).json.id;
	const venda = crypto.randomUUID();
	r = await G("/sales/sync", { body: { sales: [{ id: venda, tipo: "GERENCIAL", criadoEm: new Date().toISOString(), itens: [{ productId: prod, qtdMilesimos: 1000, precoCent: 4590 }], pagamentos: [{ forma: "PIX", valorCent: 4590, pixCobrancaId: c1.id }] }] } });
	ok(r.json.result[0].ok, "venda fecha com o Pix automático");

	// cobrança paga pelo aviso do Asaas (webhook)
	const c2 = (await G("/pix-auto/cobrancas", { body: { valorCent: 1200 } })).json;
	const qr2 = fake.qrs.at(-1);
	const p2 = { id: `pay_wh_${sfx}`, status: "RECEIVED", value: 12, pixQrCodeId: qr2.id, billingType: "PIX" };
	const aviso = (token) => fetch(`${BASE}/webhooks/financeiro/asaas/${tenant}`, { method: "POST", headers: { "content-type": "application/json", "asaas-access-token": token }, body: JSON.stringify({ event: "PAYMENT_RECEIVED", payment: p2 }) }).then((x) => x.status);
	ok((await aviso("token-falso")) === 401, "aviso com token errado é recusado");
	ok((await aviso(wh.authToken)) === 200, "aviso do Asaas aceito");
	r = await G(`/pix-auto/cobrancas/${c2.id}`);
	ok(r.json.status === "PAGO" && r.json.pagoCent === 1200, "pago: confirmado pelo aviso, sem esperar a consulta");

	// desistir: apaga o QR no Asaas
	const c3 = (await G("/pix-auto/cobrancas", { body: { valorCent: 777 } })).json;
	const qr3 = fake.qrs.at(-1);
	r = await G(`/pix-auto/cobrancas/${c3.id}`, { method: "DELETE" });
	ok(r.json.status === "CANCELADO" && fake.apagados.includes(qr3.id), "desistiu: QR apagado no Asaas e cobrança cancelada");
	// desistir depois que o cliente já pagou: não cancela, confirma
	const c4 = (await G("/pix-auto/cobrancas", { body: { valorCent: 888 } })).json;
	const qr4 = fake.qrs.at(-1);
	pagar(qr4);
	r = await G(`/pix-auto/cobrancas/${c4.id}`, { method: "DELETE" });
	ok(r.json.status === "PAGO" && !fake.apagados.includes(qr4.id), "desistiu mas já tinha caído: fica pago e a venda segue");

	// conta Asaas sem chave Pix
	fake.semChave = true;
	r = await G("/pix-auto/cobrancas", { body: { valorCent: 500 } });
	ok(r.status === 422 && /chave Pix/.test(r.json.erro ?? r.json.message ?? JSON.stringify(r.json)), "conta Asaas sem chave Pix: mensagem clara");
	fake.semChave = false;

	// outra loja não enxerga a cobrança
	const O = client();
	await O("/auth/signup", { body: { cnpj: `62234567${sfx}`, razaoSocial: "Outra Loja Ltda", uf: "SP", nome: "Oto", email: `oto${sfx}@pix.test`, senha: "senha1234", pin: "1234" } });
	ok((await O(`/pix-auto/cobrancas/${c1.id}`)).status === 404, "outra loja não vê a cobrança");

	// administração desliga: o caixa volta ao Pix manual
	await ADM(`/admin/lojas/${tenant}/pix-auto`, { method: "PUT", body: { liberado: false } });
	me = (await G("/auth/me")).json;
	ok(!me.tenant.pix_auto, "administração desligou: caixa volta ao Pix com confirmação manual");
	ok((await G("/pix-auto/cobrancas", { body: { valorCent: 1000 } })).status === 403, "desligado: não gera mais cobrança");
} finally {
	srv.close();
}
