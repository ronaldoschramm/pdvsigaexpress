// Adicional "Usuário adicional" (R$ 9,90/mês por usuário, qualquer plano). Rodar com o dev server: node tests/e2e-usuarios.mjs
// Usa o Asaas simulado na porta 5199 (como o tests/e2e.mjs); sem ele, o teste é pulado.
import fs from "node:fs";
import http from "node:http";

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
const vars = fs.existsSync(".dev.vars") ? fs.readFileSync(".dev.vars", "utf8") : "";
const v = (k) => vars.match(new RegExp(`^${k}=(.*)$`, "m"))?.[1]?.trim();
if (!BASE.includes("localhost") || !v("ASAAS_WEBHOOK_TOKEN")) {
	console.log("ok - (pulado: sem Asaas simulado)");
	process.exit(0);
}
for (let i = 0; i < 60; i++) {
	try { if ((await fetch(BASE + "/health")).ok) break; } catch {}
	await new Promise((r) => setTimeout(r, 500));
}
const sfx = Date.now().toString().slice(-6);

// Asaas simulado: só o que este teste usa
const m = { subs: [], n: 0 };
const srv = http.createServer(async (req, res) => {
	let corpo = "";
	for await (const ch of req) corpo += ch;
	const b = corpo ? JSON.parse(corpo) : {};
	const env = (st, j) => { res.writeHead(st, { "content-type": "application/json" }); res.end(JSON.stringify(j)); };
	if (req.headers.access_token !== v("ASAAS_API_KEY")) return env(401, { errors: [{ description: "chave inválida" }] });
	const u = new URL(req.url, "http://x");
	let x;
	if (req.method === "POST" && u.pathname === "/v3/customers") return env(200, { id: `cus_${sfx}_${++m.n}`, ...b });
	if (req.method === "POST" && u.pathname === "/v3/subscriptions") { x = { id: `sub_${sfx}_${++m.n}`, ...b }; m.subs.push(x); return env(200, x); }
	if ((x = u.pathname.match(/^\/v3\/subscriptions\/([^/]+)$/))) {
		const s = m.subs.find((s) => s.id === x[1]);
		if (!s) return env(404, { errors: [{ description: "assinatura inexistente" }] });
		if (req.method === "PUT") { const { updatePendingPayments, ...campos } = b; Object.assign(s, campos, { atualizouPendentes: updatePendingPayments }); return env(200, s); }
		if (req.method === "DELETE") { s.deleted = true; return env(200, { deleted: true, id: s.id }); }
	}
	env(404, { errors: [{ description: "rota simulada inexistente" }] });
});
await new Promise((r) => srv.listen(5199, "127.0.0.1", r));

try {
	const G = client();
	await G("/auth/signup", { body: { cnpj: `65234567${sfx}`, razaoSocial: "Loja Usuários Ltda", uf: "SP", nome: "Ugo", email: `ugo${sfx}@usu.test`, senha: "senha1234", pin: "1234" } });
	let pl = (await G("/tenant/plano")).json;
	const base = pl.usuariosMax;
	ok(pl.plano === "GRATIS" && base >= 1 && pl.usuariosAdicionais === 0, `loja nova no Plano Grátis com ${base} usuário(s)`);

	// enche as vagas do plano
	const ids = [];
	for (let i = pl.uso.usuarios; i < base; i++) ids.push((await G("/users", { body: { nome: `Op ${i}`, pin: String(5000 + i) } })).json.id);
	let r = await G("/users", { body: { nome: "Sem vaga", pin: "6001" } });
	ok(r.status === 409 && /Usuário adicional/.test(JSON.stringify(r.json)) && /9,90/.test(JSON.stringify(r.json)), "plano cheio: o erro indica o Usuário adicional e o preço");

	// oferta
	r = await G("/tenant/modulos");
	const of = r.json.modulos.find((x) => x.modulo === "USUARIOS");
	ok(of && of.precoCent === 990 && of.testeDias === 0 && !of.podeTestar && of.porQuantidade && of.nome === "Usuário adicional", "oferta: R$ 9,90 por usuário, sem teste grátis");
	ok((await G("/tenant/modulos/usuarios/experimentar", { method: "POST" })).status === 409, "não tem teste grátis");
	ok((await G("/tenant/modulos/usuarios/quantidade", { body: { quantidade: 2 } })).status === 409, "mudar quantidade antes de contratar é recusado");
	ok([400, 422].includes((await G("/tenant/modulos/usuarios/contratar", { body: { quantidade: 51 } })).status), "no máximo 50 usuários adicionais");

	// contrata 2 (no Plano Grátis)
	r = await G("/tenant/modulos/usuarios/contratar", { body: { quantidade: 2 } });
	ok(r.status === 200, "contrata 2 usuários adicionais no Plano Grátis");
	let sub = m.subs.at(-1);
	ok(sub && sub.value === 19.8 && sub.cycle === "MONTHLY" && /2 usuário\(s\) adicional/.test(sub.description) && sub.externalReference.endsWith(":modulo:USUARIOS"), "assinatura no Asaas de R$ 19,80/mês");
	pl = (await G("/tenant/plano")).json;
	ok(pl.usuariosMax === base + 2 && pl.usuariosAdicionais === 2, "limite passa a plano + 2");
	ok((await G("/tenant/modulos")).json.modulos.find((x) => x.modulo === "USUARIOS").quantidade === 2, "tela de adicionais mostra 2 contratados");
	ok((await G("/tenant/modulos/usuarios/contratar", { body: { quantidade: 1 } })).status === 409, "contratar de novo é recusado (muda a quantidade)");

	ids.push((await G("/users", { body: { nome: "Extra 1", pin: "7001" } })).json.id);
	const extra2 = (await G("/users", { body: { nome: "Extra 2", pin: "7002" } }));
	ok(extra2.status === 201 || extra2.status === 200, "cadastra os 2 usuários a mais");
	ok((await G("/users", { body: { nome: "Extra 3", pin: "7003" } })).status === 409, "o 3º a mais não cabe");

	// diminuir com todos ativos: recusado
	r = await G("/tenant/modulos/usuarios/quantidade", { body: { quantidade: 1 } });
	ok(r.status === 409 && /Desative 1 usuário/.test(JSON.stringify(r.json)), "diminuir sem vaga pede para desativar 1 usuário");
	ok((await G(`/users/${extra2.json.id}`, { method: "PUT", body: { ativo: false } })).status === 200, "desativa um usuário");
	ok((await G("/tenant/modulos/usuarios/quantidade", { body: { quantidade: 1 } })).status === 200, "diminui para 1");
	ok(sub.value === 9.9 && sub.atualizouPendentes === true && /1 usuário\(s\)/.test(sub.description), "assinatura passa a R$ 9,90, inclusive a mensalidade em aberto");
	ok((await G(`/users/${extra2.json.id}`, { method: "PUT", body: { ativo: true } })).status === 409, "reativar além do limite é recusado");

	ok((await G("/tenant/modulos/usuarios/quantidade", { body: { quantidade: 3 } })).status === 200 && sub.value === 29.7, "aumenta para 3: R$ 29,70");
	ok((await G(`/users/${extra2.json.id}`, { method: "PUT", body: { ativo: true } })).status === 200, "agora reativa");
	ok((await G("/tenant/plano")).json.usuariosMax === base + 3, "limite plano + 3");

	// cancelar com usuários além do plano: recusado
	r = await G("/tenant/modulos/usuarios/cancelar", { method: "POST" });
	ok(r.status === 409 && /Desative 2 usuário/.test(JSON.stringify(r.json)), "cancelar pede para desativar os usuários a mais");
	for (const id of [ids.at(-1), extra2.json.id]) await G(`/users/${id}`, { method: "PUT", body: { ativo: false } });
	ok((await G("/tenant/modulos/usuarios/cancelar", { method: "POST" })).status === 200 && sub.deleted === true, "cancela: assinatura apagada no Asaas");
	pl = (await G("/tenant/plano")).json;
	ok(pl.usuariosMax === base && pl.usuariosAdicionais === 0, "limite volta ao do plano");

	// recontratar depois de cancelar
	ok((await G("/tenant/modulos/usuarios/contratar", { body: {} })).status === 200 && m.subs.at(-1).value === 9.9, "recontrata (padrão: 1 usuário)");
	ok((await G("/tenant/plano")).json.usuariosMax === base + 1, "limite plano + 1");
	const me = (await G("/auth/me")).json;
	ok(!JSON.stringify(me.modulos ?? []).includes("ORCAMENTOS"), "os outros adicionais não são liberados junto");
} finally {
	srv.close();
}
