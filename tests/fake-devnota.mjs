// Servidor falso da DevNota (formato da doc v2) para testar o adapter do PDV.
import http from "node:http";
import fs from "node:fs";
const LOG = process.argv[2] ?? "devnota-calls.log";
let proto = 100;
const protos = new Map();
const empresas = new Map();
const comProntidao = (e) => {
	const falta = [...(e.status_certificado?.validade ? [] : ["certificado"]), ...(e.ie ? [] : ["ie"]), ...(e.csc_id ? [] : ["csc"])];
	return { ...e, prontidao: { nfce: { sandbox: true, homologacao: falta.length ? falta : true, producao: falta.length ? falta : true } } };
};
http
	.createServer(async (req, res) => {
		let body = "";
		for await (const ch of req) body += ch;
		const send = (st, j) => { res.writeHead(st, { "content-type": "application/json" }); res.end(JSON.stringify(j)); };
		fs.appendFileSync(LOG, JSON.stringify({ m: req.method, url: req.url, auth: req.headers.authorization ? "Bearer ***" : null, company: req.headers["company-uuid"] ?? null, body: body ? JSON.parse(body) : null }) + "\n");
		if (req.method === "POST" && req.url === "/v2/nfc/gerar") {
			const b = JSON.parse(body);
			const p = ++proto;
			const rej = b.itens.find((i) => i.ncm === "00000000");
			protos.set(String(p), { b, polls: 0, rej });
			return send(201, { empresa: { uuid: "x", cnpj: "1" }, protocolo: p, status: "criado" });
		}
		const canc = /^\/v2\/nfc\/(nota-\d+)\/cancelar$/.exec(req.url);
		if (req.method === "POST" && canc) {
			const b = JSON.parse(body);
			if (!b.justificativa) return send(422, { message: "The justificativa field is required.", errors: { justificativa: ["The justificativa field is required."] } });
			const p = ++proto;
			protos.set(String(p), { cancel: true, recusar: /RECUSAR/.test(b.justificativa), polls: 0 });
			return send(201, { empresa: { uuid: "x", cnpj: "1" }, protocolo: p, status: "criado" });
		}
		const m = /^\/v2\/consulta\/protocolo\/(\d+)$/.exec(req.url);
		if (m) {
			const e = protos.get(m[1]);
			if (!e) return send(404, { message: "nao encontrado" });
			if (e.cancel) {
				if (e.polls++ < 1) return send(200, { protocolo: Number(m[1]), status: "processando" });
				if (e.recusar) return send(200, { protocolo: Number(m[1]), status: "processado_com_erro", response: [{ codigo: "501", mensagem: "Rejeição: Prazo de cancelamento superior ao previsto na legislação" }] });
				return send(200, { protocolo: Number(m[1]), status: "processado", response: { status: "cancelada" } });
			}
			if (e.polls++ < 1) return send(200, { protocolo: Number(m[1]), status: "processando" });
			if (e.rej) return send(200, { protocolo: Number(m[1]), status: "processado_com_erro", response: [{ codigo: "778", mensagem: "Rejeição: Informado NCM inexistente [nItem:1]", correcao: "Corrija o NCM do item 1 (itens.0.ncm) para um código válido da tabela TIPI." }] });
			return send(200, { protocolo: Number(m[1]), status: "processado", response: { id: `nota-${m[1]}`, numero: String(e.b.numero), serie: String(e.b.serie), chave: "4".repeat(44), status: "emitida" } });
		}
		const n = /^\/v2\/nfc\/(nota-\d+)$/.exec(req.url);
		if (n) return send(200, { id: n[1], chave: "4".repeat(44), status: "emitida", link: `https://app.devnota.com.br/nota/pdf/${n[1]}` });
		if (req.method === "GET" && req.url === "/v2/empresas") return send(200, [...empresas.values()].map(comProntidao));
		if (req.method === "POST" && req.url === "/v2/empresas") {
			const b = JSON.parse(body);
			const falta = ["natureza", "nome", "cnpj", "codigo_ibge", "regime"].filter((k) => !b[k]);
			if (falta.length) return send(422, { message: "invalido", errors: Object.fromEntries(falta.map((k) => [k, [`O campo ${k} é obrigatório.`]])) });
			if ([...empresas.values()].some((e) => e.cnpj === b.cnpj)) return send(422, { message: "CNPJ já cadastrado", errors: { cnpj: ["CNPJ já cadastrado."] } });
			const e = { uuid: crypto.randomUUID(), ...b, status_certificado: { tipo: "none", validade: null } };
			empresas.set(e.uuid, e);
			return send(201, comProntidao(e));
		}
		const emp = /^\/v2\/empresas\/([0-9a-f-]{36})(\/certificado)?$/.exec(req.url);
		if (emp) {
			const e = empresas.get(emp[1]);
			if (!e) return send(404, { message: "Not found." });
			if (emp[2]) {
				const b = JSON.parse(body);
				if (b.cert_pass !== "senha-certa") return send(422, { message: "Senha do certificado incorreta", errors: { cert_pass: ["Senha do certificado incorreta."] } });
				e.status_certificado = { tipo: "a1", validade: "2027-01-10T00:00:00.000000Z" };
				return send(201, { id: 1, empresa_id: 1, validade: "2027-01-10", ativo: true });
			}
			Object.assign(e, JSON.parse(body));
			return send(200, comProntidao(e));
		}
		send(404, { message: "rota falsa nao implementada" });
	})
	.listen(5199, "127.0.0.1", () => console.log("fake devnota on 5199"));
