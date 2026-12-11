// Mensagem de cobrança do fiado: rodar com o dev server: node tests/e2e-cobranca-fiado.mjs
const BASE = `${process.env.RAIZ ?? "http://localhost:5173"}/api`;
const ok = (c, m) => { if (!c) { console.error("FALHOU:", m); process.exitCode = 1; } else console.log("ok -", m); };
function client() {
	let cookie = "";
	return async (path, { method, body } = {}) => {
		if (path === "/auth/signup" && body) body = { aceiteTermos: true, ...body };
		const r = await fetch(BASE + path, { method: method ?? (body ? "POST" : "GET"), headers: { ...(body ? { "content-type": "application/json" } : {}), ...(cookie ? { cookie } : {}) }, body: body ? JSON.stringify(body) : undefined });
		const sc = r.headers.get("set-cookie");
		if (sc) cookie = sc.split(";")[0];
		return { status: r.status, json: await r.json().catch(() => null) };
	};
}
const sfx = Date.now().toString().slice(-6);
const G = client();
const s = await G("/auth/signup", { body: { cnpj: `71234567${sfx}`, razaoSocial: "Mercadinho Teste Ltda", nomeFantasia: "Mercadinho", uf: "SP", nome: "Zé", email: `ze${sfx}@cf.test`, senha: "senha1234", pin: "1234" } });
ok(s.status < 300, `cadastro (${s.status})`);
let me = await G("/auth/me");
ok(me.json?.tenant && me.json.tenant.fiado_msg_cobranca === null, "loja nova usa o texto padrão");
let r = await G("/tenant/cobranca-fiado", { method: "PUT", body: { mensagem: "Oi {nome},\r\n\r\ndeve {saldo}.  " } });
ok(r.status === 200 && r.json.mensagem === "Oi {nome},\n\ndeve {saldo}.", "gerente salva o texto");
me = await G("/auth/me");
ok(me.json.tenant.fiado_msg_cobranca === "Oi {nome},\n\ndeve {saldo}.", "texto volta no /auth/me");
r = await G("/tenant/cobranca-fiado", { method: "PUT", body: { mensagem: "x".repeat(1001) } });
ok(r.status === 400, `texto longo recusado (${r.status})`);
r = await G("/tenant/cobranca-fiado", { method: "PUT", body: { mensagem: "  " } });
ok(r.status === 200 && r.json.mensagem === null, "em branco volta ao padrão");
const A = client();
r = await A("/tenant/cobranca-fiado", { method: "PUT", body: { mensagem: "a" } });
ok(r.status === 401, `sem login recusado (${r.status})`);
