// Ponta a ponta do adicional de notas (NF-e modelo 55) contra o dev server local (npm run dev), emissor simulado.
// Rodar: node tests/e2e-nfe.mjs
import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const BASE = process.env.BASE ?? "http://localhost:5173/api";
const ok = (c, m) => { if (!c) { console.error("FALHOU:", m); process.exitCode = 1; } else console.log("ok -", m); };
const d1Local = (sql) => {
	const fs = require("node:fs"), os = require("node:os"), path = require("node:path"), { execSync } = require("node:child_process");
	const arq = path.join(os.tmpdir(), `e2e-nfe-${Date.now()}.sql`);
	fs.writeFileSync(arq, sql);
	try { execSync(`npx wrangler d1 execute pdvsigaexpress-db --local --file="${arq}"`, { stdio: "pipe" }); } finally { fs.unlinkSync(arq); }
};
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
		const texto = await r.text();
		let json = null;
		try { json = JSON.parse(texto); } catch { /* XML/PDF */ }
		return { status: r.status, json, texto, tipo: r.headers.get("content-type") };
	};
}
for (let i = 0; i < 60; i++) {
	try { if ((await fetch(BASE + "/health")).ok) break; } catch {}
	await new Promise((r) => setTimeout(r, 500));
}
const sfx = Date.now().toString().slice(-6);
const hoje = new Date(Date.now() - 3 * 3600e3).toISOString().slice(0, 10);
const dia = (n) => new Date(Date.parse(`${hoje}T12:00:00Z`) + n * 86400e3).toISOString().slice(0, 10);

const L = client();
await L("/auth/signup", { body: { cnpj: `81234567${sfx}`, razaoSocial: "Loja NF-e Ltda", uf: "SP", nome: "Nina", email: `nina${sfx}@n.test`, senha: "senha1234", pin: "1234" } });
const tid = (await L("/auth/me")).json.tenant.id;
ok((await L("/nfe")).status === 404, "sem o adicional, a NF-e nem existe (404)");
let r = await L("/tenant/modulos");
const notas = r.json.modulos.find((m) => m.modulo === "NOTAS");
ok(notas?.precoCent === 2900 && notas.testeDias === 7 && notas.podeTestar && notas.nome === "Nota fiscal NF-e", `oferta: NF-e R$ 29/mês com 7 dias grátis (${JSON.stringify(notas)})`);
ok((await L("/tenant/modulos/notas/experimentar", { method: "POST" })).status === 200, "teste grátis da NF-e");
ok((await L("/tenant/modulos/financeiro/experimentar", { method: "POST" })).status === 200, "teste grátis do Financeiro (parcelas da NF-e)");
ok((await L("/auth/me")).json.modulos.includes("NOTAS"), "/auth/me libera o menu NF-e");

const cadeira = (await L("/products", { body: { descricao: "Cadeira", codigo: "C1", precoCent: 10000, ncm: "94016100", estoqueInicialMilesimos: 10000 } })).json.id;
const ruim = (await L("/products", { body: { descricao: "Produto NCM ruim", codigo: "R1", precoCent: 500, ncm: "00000000" } })).json.id;
const estoque = async () => (await L("/estoque")).json.produtos.find((p) => p.id === cadeira).estoque_milesimos;

r = await L("/nfe/config");
ok(r.status === 200 && r.json.ambiente === "SANDBOX" && r.json.numeracao.proximo === 1 && r.json.numeracao.serie === 1, `config: modo treino, série 1, próxima nº 1 (${JSON.stringify(r.json.numeracao)})`);

const dest = { documento: "11.222.333/0001-81", nome: "Cliente Atacado Ltda", contribuinte: "CONTRIBUINTE", ie: "110.042.490.114", email: "compras@cliente.test", telefone: "11988887777",
	cep: "01001-000", logradouro: "Praça da Sé", numero: "100", bairro: "Sé", municipio: "São Paulo", codigoIbge: "3550308", uf: "SP" };
const nota1 = {
	consumidorFinal: false, presenca: "OUTROS", destinatario: dest,
	itens: [{ productId: cadeira, quantidade: 2, precoCent: 10000, descontoCent: 0 }],
	freteCent: 1000, modFrete: 0,
	pagamento: { tipo: "PRAZO", forma: "BOLETO", parcelas: [{ vencimento: dia(30), valorCent: 10500 }, { vencimento: dia(60), valorCent: 10500 }] },
	informacoes: "Pedido 123",
};
r = await L("/nfe", { body: nota1 });
ok(r.status === 201 && r.json.id, "rascunho criado");
const n1 = r.json.id;
r = await L(`/nfe/${n1}`);
ok(r.json.nota.status === "RASCUNHO" && r.json.nota.total_cent === 21000 && r.json.nota.numero === null && r.json.nota.dados.destinatario.customerId, "rascunho: total R$ 210 (2 × 100 + frete 10), sem número, cliente cadastrado");
r = await L("/nfe/clientes?q=Atacado");
ok(r.json.clientes[0]?.codigo_ibge === "3550308" && r.json.clientes[0].ie === "110042490114", "destinatário salvo no cadastro de clientes com endereço e IE");

r = await L(`/nfe/${n1}/emitir`, { method: "POST" });
ok(r.json.ok && r.json.status === "AUTORIZADA" && r.json.nota.numero === 1 && r.json.nota.chave?.slice(20, 22) === "55", `NF-e nº 1 autorizada, chave modelo 55 (${r.json.mensagem ?? r.json.nota.chave})`);
ok(r.json.nota.podeCancelar === true, "dentro do prazo de cancelamento");
ok((await estoque()) === 8000, "estoque baixou 2 cadeiras");
let tits = (await L("/financeiro/titulos?tipo=RECEBER")).json.titulos.filter((t) => t.descricao === "NF-e 1");
ok(tits.length === 2 && tits[0].valor_cent === 10500 && tits.every((t) => t.origem === "NFE_VENDA" && t.status === "ABERTO") && tits[0].pessoa_doc === "11222333000181", "parcelas lançadas em Contas a receber");
ok((await L(`/nfe/${n1}/emitir`, { method: "POST" })).json.status === "AUTORIZADA" && (await L("/financeiro/titulos?tipo=RECEBER")).json.titulos.filter((t) => t.descricao === "NF-e 1").length === 2 && (await estoque()) === 8000, "emitir de novo não duplica nota, parcelas nem baixa de estoque");
r = await L(`/nfe/${n1}/xml`);
ok(r.status === 200 && r.texto.includes("<chNFe>") && /attachment/.test(r.tipo ?? "") === false, "XML para baixar");
ok((await L(`/nfe/${n1}/pdf`)).status === 404, "modo treino: sem DANFE em PDF (a tela imprime o espelho)");
ok((await L(`/nfe/${n1}`, { method: "PUT", body: nota1 })).status === 409, "nota autorizada não pode ser alterada");

// Carta de correção
ok((await L(`/nfe/${n1}/carta-correcao`, { body: { correcao: "curto" } })).status === 400, "carta de correção curta recusada");
r = await L(`/nfe/${n1}/carta-correcao`, { body: { correcao: "Complemento do endereço de entrega: fundos, portão azul" } });
ok(r.json.ok && r.json.nota.cce_seq === 1 && /portão azul/.test(r.json.nota.cce_texto), "carta de correção registrada");

// Cancelamento
ok((await L(`/nfe/${n1}/cancelar`, { body: { justificativa: "curto" } })).status === 400, "justificativa curta recusada");
r = await L(`/nfe/${n1}/cancelar`, { body: { justificativa: "Cliente desistiu da compra antes da entrega" } });
ok(r.json.ok && r.json.nota.status === "CANCELADA" && !r.json.nota.podeCancelar, "NF-e cancelada");
ok((await estoque()) === 10000, "cancelada: estoque voltou");
tits = (await L("/financeiro/titulos?tipo=RECEBER&status=TODOS")).json.titulos.filter((t) => t.descricao === "NF-e 1");
ok(tits.length === 0 || tits.every((t) => t.status === "CANCELADO"), `cancelada: parcelas canceladas (${tits.map((t) => t.status)})`);
ok((await L(`/nfe/${n1}/carta-correcao`, { body: { correcao: "Outra correção qualquer na nota" } })).json.ok === false, "nota cancelada não aceita carta de correção");

// Rejeição: corrige e emite de novo com o mesmo número
r = await L("/nfe", { body: { ...nota1, itens: [{ productId: ruim, quantidade: 1, precoCent: 500, descontoCent: 0 }], pagamento: { tipo: "AVISTA", forma: "PIX", parcelas: [] }, freteCent: 0, modFrete: 9 } });
const n2 = r.json.id;
r = await L(`/nfe/${n2}/emitir`, { method: "POST" });
ok(!r.json.ok && r.json.status === "REJEITADA" && r.json.nota.numero === 2 && /NCM/.test(r.json.mensagem), `rejeitada pela SEFAZ (simulada) com o nº 2 (${r.json.mensagem})`);
ok((await L(`/nfe/${n2}`, { method: "PUT", body: { ...nota1, pagamento: { tipo: "AVISTA", forma: "PIX", parcelas: [] }, baixarEstoque: false } })).status === 200, "nota rejeitada pode ser corrigida");
r = await L(`/nfe/${n2}/emitir`, { method: "POST" });
ok(r.json.ok && r.json.nota.numero === 2, "reenvio autoriza reaproveitando o nº 2");
ok((await estoque()) === 10000, "sem baixar estoque quando desmarcado");

// Erro de preenchimento: barrado antes de gastar número
r = await L("/nfe", { body: { ...nota1, pagamento: { tipo: "PRAZO", forma: "BOLETO", parcelas: [{ vencimento: dia(30), valorCent: 100 }] } } });
const n3 = r.json.id;
r = await L(`/nfe/${n3}/emitir`, { method: "POST" });
ok(!r.json.ok && r.json.nota.numero === null && /soma das parcelas/.test(r.json.mensagem), `parcelas erradas: recusada pelo PDV sem gastar número (${r.json.mensagem})`);
r = await L("/nfe", { body: { ...nota1, destinatario: { ...dest, ie: "" } } });
r = await L(`/nfe/${r.json.id}/emitir`, { method: "POST" });
ok(!r.json.ok && /Inscrição Estadual/.test(r.json.mensagem), "contribuinte sem IE: recusada com mensagem clara");
ok((await L(`/nfe/${n3}/descartar`, { method: "POST" })).json.ok, "rascunho descartado");
ok(!(await L("/nfe")).json.notas.some((n) => n.id === n3), "descartada some da lista");

// Rejeitada descartada: o último número volta a ficar livre
r = await L("/nfe", { body: { ...nota1, itens: [{ productId: ruim, quantidade: 1, precoCent: 500, descontoCent: 0 }], pagamento: { tipo: "AVISTA", forma: "PIX", parcelas: [] }, freteCent: 0 } });
const n4 = r.json.id;
ok((await L(`/nfe/${n4}/emitir`, { method: "POST" })).json.nota.numero === 3, "rejeitada com o nº 3");
r = await L(`/nfe/${n4}/descartar`, { method: "POST" });
ok(r.json.ok && r.json.lacuna === null, "descartou a rejeitada: o nº 3 volta a ficar livre");
ok((await L("/nfe/config")).json.numeracao.proximo === 3, "próxima NF-e volta a ser a nº 3");

// Numeração vinda de outro sistema
ok((await L("/nfe/config", { method: "PUT", body: { proximo: 100 } })).json.numeracao.proximo === 100, "próximo número ajustado para 100");
r = await L("/nfe", { body: { ...nota1, pagamento: { tipo: "AVISTA", forma: "DINHEIRO", parcelas: [] } } });
r = await L(`/nfe/${r.json.id}/emitir`, { method: "POST" });
ok(r.json.ok && r.json.nota.numero === 100, "emitida com o nº 100");
ok((await L("/nfe/config", { method: "PUT", body: { proximo: 50 } })).status === 409, "não volta para número já usado");
ok((await L("/nfe?q=Atacado")).json.notas.filter((n) => n.status === "AUTORIZADA").length === 2 && (await L("/nfe?q=100")).json.notas.length === 1, "busca por cliente e por número");

// Duplicar
r = await L(`/nfe/${n1}/duplicar`, { method: "POST" });
ok(r.status === 201 && (await L(`/nfe/${r.json.id}`)).json.nota.status === "RASCUNHO", "nota cancelada duplicada em rascunho");

// Venda gerencial do caixa → NF-e (sem baixar estoque de novo)
const saleId = crypto.randomUUID();
await L("/sales/sync", { body: { sales: [{ id: saleId, tipo: "GERENCIAL", criadoEm: new Date().toISOString(), itens: [{ productId: cadeira, qtdMilesimos: 1000, precoCent: 10000 }], pagamentos: [{ forma: "PIX", valorCent: 10000 }] }] } });
ok((await estoque()) === 7000, "venda do caixa baixou 1 cadeira (a NF-e nº 100 já tinha baixado 2)");
r = await L(`/nfe/de-venda/${saleId}`, { method: "POST" });
const nv = r.json.id;
ok(r.status === 201 && nv, "venda gerencial vira rascunho de NF-e");
const rv = (await L(`/nfe/${nv}`)).json.nota;
ok(rv.dados.baixarEstoque === false && rv.total_cent === 10000 && rv.dados.pagamento.forma === "PIX" && rv.sale_id === saleId, "rascunho da venda: mesmos itens/valor, sem baixar estoque de novo");
ok((await L(`/nfe/de-venda/${saleId}`, { method: "POST" })).json.id === nv, "converter de novo abre o mesmo rascunho");
ok((await L(`/nfe/${nv}`, { method: "PUT", body: { ...rv.dados, destinatario: dest } })).status === 200 && (await L(`/nfe/${nv}/emitir`, { method: "POST" })).json.ok, "completou o destinatário e emitiu");
ok((await estoque()) === 7000, "estoque não baixou duas vezes");

// Operador não acessa
// Produção: NF-e soma com a NFC-e na franquia do plano
ok((await L("/tenant", { method: "PUT", body: { ie: "123456789", devnotaCompanyUuid: crypto.randomUUID(), ambiente: "PRODUCAO" } })).status === 200, "loja em produção (plano Básico: 0 notas no mês)");
d1Local([
	`UPDATE tenants SET codigo_ibge = '3550308' WHERE id = '${tid}';`,
	`INSERT INTO nfe_docs (tenant_id, id, ambiente, serie, numero, status, natureza, total_cent, dados_json, autorizado_em) VALUES ('${tid}', 'nfe-p1-${sfx}', 'PRODUCAO', 1, 1, 'AUTORIZADA', 'VENDA', 100, '{}', strftime('%Y-%m-%dT%H:%M:%fZ','now'));`,
	`INSERT INTO nfe_docs (tenant_id, id, ambiente, serie, numero, status, natureza, total_cent, dados_json, autorizado_em) VALUES ('${tid}', 'nfe-p2-${sfx}', 'PRODUCAO', 1, 2, 'CANCELADA', 'VENDA', 100, '{}', strftime('%Y-%m-%dT%H:%M:%fZ','now'));`,
	`INSERT INTO nfe_docs (tenant_id, id, ambiente, serie, numero, status, natureza, total_cent, dados_json) VALUES ('${tid}', 'nfe-p3-${sfx}', 'HOMOLOGACAO', 1, 3, 'AUTORIZADA', 'VENDA', 100, '{}');`,
].join("\n"));
r = await L("/tenant/nfce-creditos");
ok(r.json.cota.usadas === 2, `NF-e de produção (autorizada e cancelada) contam na franquia; homologação não (${JSON.stringify(r.json.cota)})`);
r = await L("/nfe/config");
ok(r.json.cota.usadas === 2 && r.json.cota.disponivel === 0 && r.json.avisos.some((a) => /ACBr/.test(a)), "tela da NF-e mostra a cota única e o aviso do emissor");
r = await L("/nfe", { body: { ...nota1, pagamento: { tipo: "AVISTA", forma: "PIX", parcelas: [] } } });
const np = r.json.id;
r = await L(`/nfe/${np}/emitir`, { method: "POST" });
ok(!r.json.ok && r.json.status === "SEM_NOTAS" && /NFC-e e NF-e somam/.test(r.json.mensagem) && r.json.nota.numero === null, `sem notas no plano: NF-e bloqueada antes de gastar número (${r.json.status})`);
d1Local(`INSERT INTO nfce_creditos (id, tenant_id, origem, quantidade, usados, valor_cent, validade_dias, status, criado_em, ativado_em, expira_em) VALUES ('cr-${sfx}', '${tid}', 'CORTESIA', 1, 0, 0, 90, 'ATIVO', strftime('%Y-%m-%dT%H:%M:%fZ','now'), strftime('%Y-%m-%dT%H:%M:%fZ','now'), strftime('%Y-%m-%dT%H:%M:%fZ','now','+90 days'));`);
r = await L(`/nfe/${np}/emitir`, { method: "POST" });
ok(!r.json.ok && r.json.status !== "SEM_NOTAS" && /ACBr|emissor/.test(r.json.mensagem), `com nota avulsa passa da cota e esbarra no emissor DevNota (${r.json.mensagem})`);

process.exit(process.exitCode ?? 0);
