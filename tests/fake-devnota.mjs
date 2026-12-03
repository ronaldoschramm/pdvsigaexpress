// Servidor falso da DevNota (formato da doc v2) para testar o adapter do PDV.
import http from "node:http";
import fs from "node:fs";
const LOG = process.argv[2] ?? "devnota-calls.log";
let proto = 100;
const protos = new Map();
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
		const m = /^\/v2\/consulta\/protocolo\/(\d+)$/.exec(req.url);
		if (m) {
			const e = protos.get(m[1]);
			if (!e) return send(404, { message: "nao encontrado" });
			if (e.polls++ < 1) return send(200, { protocolo: Number(m[1]), status: "processando" });
			if (e.rej) return send(200, { protocolo: Number(m[1]), status: "processado_com_erro", response: [{ codigo: "778", mensagem: "Rejeição: Informado NCM inexistente [nItem:1]", correcao: "Corrija o NCM do item 1 (itens.0.ncm) para um código válido da tabela TIPI." }] });
			return send(200, { protocolo: Number(m[1]), status: "processado", response: { id: `nota-${m[1]}`, numero: String(e.b.numero), serie: String(e.b.serie), chave: "4".repeat(44), status: "emitida" } });
		}
		const n = /^\/v2\/nfc\/(nota-\d+)$/.exec(req.url);
		if (n) return send(200, { id: n[1], chave: "4".repeat(44), status: "emitida", link: `https://app.devnota.com.br/nota/pdf/${n[1]}` });
		if (req.url === "/v2/empresas") return send(200, []);
		send(404, { message: "rota falsa nao implementada" });
	})
	.listen(5199, "127.0.0.1", () => console.log("fake devnota on 5199"));
