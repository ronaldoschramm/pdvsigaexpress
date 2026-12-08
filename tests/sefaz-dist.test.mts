// Distribuição de NF-e (notas contra o CNPJ) pela ACBr API, com uma API falsa. Rodar: node tests/sefaz-dist.test.mts
import { baixarXml, configurar, distribuir, DistErro, interpretar, manifestar, numeroDaChave, type ApiDist, type DocDist } from "../src/worker/lib/sefaz-dist.ts";

let falhas = 0;
const ok = (c: boolean, m: string) => { console.log(c ? "ok -" : "FALHOU:", m); if (!c) falhas++; };

const CHAVE = "35261212345678000195550010000012341000012345"; // série 001, nº 000001234
const CHAVE2 = "35261298765432000110550020000000771000000771";

ok(JSON.stringify(numeroDaChave(CHAVE)) === JSON.stringify({ serie: "1", numero: "1234" }), "série e número a partir da chave");
ok(numeroDaChave("123").numero === "", "chave inválida não quebra");

// --- interpretar ---
const resumo: DocDist = { id: "d1", nsu: 10, schema: "resNFe_v1.01.xsd", tipo_documento: "nota", chave_acesso: CHAVE, resumo: true, valor_nfe: 1234.56,
	emitente_cpf_cnpj: "12.345.678/0001-95", emitente_nome_razao_social: "Distribuidora Boa", data_recebimento: "2026-12-07T10:00:00-03:00", tipo_nfe: 1 };
const completa: DocDist = { ...resumo, id: "d2", nsu: 12, schema: "procNFe_v4.00.xsd", resumo: false };
const cancel: DocDist = { id: "d3", nsu: 13, schema: "resEvento_v1.01.xsd", tipo_documento: "evento", chave_acesso: CHAVE2, tipo_evento: "110111" };
const ciencia: DocDist = { id: "d4", nsu: 14, schema: "procEventoNFe_v1.00.xsd", tipo_documento: "evento", chave_acesso: CHAVE, tipo_evento: "210210" };
let r = interpretar([resumo, cancel, ciencia]);
ok(r.notas.length === 1 && !r.notas[0].completa && r.notas[0].valorCent === 123456 && r.notas[0].emitenteDoc === "12345678000195" && r.notas[0].numero === "1234", "resumo vira nota sem XML, valor em centavos e CNPJ sem máscara");
ok(r.eventos.some((e) => e.chave === CHAVE2 && e.cancelada) && r.eventos.some((e) => e.chave === CHAVE && e.manifestacao === "CIENCIA"), "eventos: cancelamento e ciência");
r = interpretar([completa, resumo]);
ok(r.notas.length === 1 && r.notas[0].completa && r.notas[0].acbrDocId === "d2", "o XML completo vale mais que o resumo da mesma nota");
ok(interpretar([{ id: "x", schema: "resNFe", chave_acesso: null }]).notas.length === 0, "documento sem chave ignorado");

// --- API falsa ---
type Chamada = { method: string; path: string; body?: unknown };
function falsa(respostas: Record<string, (b: Record<string, unknown> | undefined, n: number) => { status: number; json?: unknown; texto?: string }>) {
	const chamadas: Chamada[] = [];
	const cont = new Map<string, number>();
	const api: ApiDist = {
		creds: { ambiente: "hom" },
		async call(method, path, body) {
			chamadas.push({ method, path, body });
			const k = `${method} ${path}`;
			const n = (cont.get(k) ?? 0) + 1;
			cont.set(k, n);
			const f = respostas[k];
			if (!f) return { status: 404, json: {}, texto: "" };
			const x = f(body as Record<string, unknown> | undefined, n);
			return { status: x.status, json: (x.json ?? {}) as Record<string, unknown>, texto: x.texto ?? JSON.stringify(x.json ?? {}) };
		},
	};
	return { api, chamadas };
}
const semEspera = async () => {};

// distribuição em dois lotes: o 1º devolve 2 docs e ainda há mais (ultimo < max); o 2º termina
{
	const { api, chamadas } = falsa({
		"POST /distribuicao/nfe": (b, n) => n === 1
			? { status: 200, json: { id: "p1", status: "concluido", codigo_status: 138, ultimo_nsu: 12, max_nsu: 14, documentos: [resumo, completa] } }
			: { status: 200, json: { id: "p2", status: "processando" } },
		"GET /distribuicao/nfe/p2": () => ({ status: 200, json: { id: "p2", status: "concluido", codigo_status: 138, ultimo_nsu: 14, max_nsu: 14, documentos: [cancel, ciencia] } }),
	});
	const d = await distribuir(api, "11222333000181", 0, 5, semEspera);
	const posts = chamadas.filter((c) => c.method === "POST");
	ok(d.documentos.length === 4 && d.ultimoNsu === 14 && !d.vazio, `dois lotes até alcançar o maior NSU (${d.ultimoNsu})`);
	ok((posts[0].body as { dist_nsu: number; tipo_consulta: string; ambiente: string }).dist_nsu === 0 && (posts[1].body as { dist_nsu: number }).dist_nsu === 12
		&& (posts[0].body as { tipo_consulta: string }).tipo_consulta === "dist-nsu" && (posts[0].body as { ambiente: string }).ambiente === "homologacao",
		"continua do último NSU, em homologação");
	ok(chamadas.some((c) => c.path === "/distribuicao/nfe/p2"), "pedido em processamento é consultado até concluir");
}
// nada novo (137): para na 1ª e mantém o NSU
{
	const { api, chamadas } = falsa({ "POST /distribuicao/nfe": () => ({ status: 200, json: { id: "p", status: "concluido", codigo_status: 137, ultimo_nsu: 50, max_nsu: 50, documentos: [] } }) });
	const d = await distribuir(api, "11222333000181", 50, 5, semEspera);
	ok(d.vazio && d.ultimoNsu === 50 && chamadas.length === 1, "sem documentos novos: uma busca só");
}
// consumo indevido (656) e erro HTTP viram DistErro
{
	const { api } = falsa({ "POST /distribuicao/nfe": () => ({ status: 200, json: { id: "p", status: "concluido", codigo_status: 656, motivo_status: "Consumo Indevido", ultimo_nsu: 5, max_nsu: 5 } }) });
	const e = await distribuir(api, "1", 5, 5, semEspera).catch((x) => x);
	ok(e instanceof DistErro && e.status === 429 && /1 hora/.test(e.message), "656 = aguardar 1 hora");
	const { api: a2 } = falsa({ "POST /distribuicao/nfe": () => ({ status: 403, json: { error: { message: "Forbidden" } } }) });
	const e2 = await distribuir(a2, "1", 0, 5, semEspera).catch((x) => x);
	ok(e2 instanceof DistErro && /distribuicao-nfe/.test(e2.message), "403: avisa que falta a permissão distribuicao-nfe na credencial");
}
// XML e configuração
{
	const { api, chamadas } = falsa({
		"GET /distribuicao/nfe/documentos/d2/xml": () => ({ status: 200, texto: "<nfeProc>…</nfeProc>" }),
		"PUT /empresas/11222333000181/distnfe": () => ({ status: 200, json: {} }),
	});
	ok((await baixarXml(api, "d2"))?.startsWith("<nfeProc") === true && (await baixarXml(api, "nao-existe")) === null, "baixa o XML completo; sem XML = null");
	await configurar(api, "11222333000181", true);
	const cfg = chamadas.find((c) => c.method === "PUT")!.body as Record<string, unknown>;
	ok(cfg.ciencia_automatica === true && cfg.distribuicao_automatica === false && cfg.ambiente === "homologacao", "liga só a ciência automática (a busca é do PDV)");
}
// manifestação: pendente → registrado; rejeição; duplicidade (573) conta como registrado
{
	const { api, chamadas } = falsa({
		"POST /distribuicao/nfe/manifestacoes": () => ({ status: 200, json: { id: "m1", status: "pendente" } }),
		"GET /distribuicao/nfe/manifestacoes/m1": (_b, n) => ({ status: 200, json: n < 2 ? { id: "m1", status: "pendente" } : { id: "m1", status: "registrado", codigo_status: 135, motivo_status: "Evento registrado" } }),
	});
	const m = await manifestar(api, "11222333000181", CHAVE, "CONFIRMACAO", null, semEspera);
	const corpo = chamadas[0].body as Record<string, unknown>;
	ok(m.status === "REGISTRADO" && m.id === "m1" && corpo.tipo_evento === "210200" && corpo.chave_acesso === CHAVE && !("justificativa" in corpo), "confirmação (210200) registrada depois de pendente");
	const { api: a2 } = falsa({ "POST /distribuicao/nfe/manifestacoes": () => ({ status: 200, json: { id: "m2", status: "rejeitado", codigo_status: 596, motivo_status: "Rejeição: evento apresentado após o prazo" } }) });
	const m2 = await manifestar(a2, "1", CHAVE, "NAO_REALIZADA", "Mercadoria recusada na entrega", semEspera);
	ok(m2.status === "REJEITADO" && /596/.test(m2.motivo ?? ""), "rejeição da SEFAZ volta com o motivo");
	const { api: a3 } = falsa({ "POST /distribuicao/nfe/manifestacoes": () => ({ status: 200, json: { id: "m3", status: "rejeitado", codigo_status: 573, motivo_status: "Duplicidade de evento" } }) });
	ok((await manifestar(a3, "1", CHAVE, "CONFIRMACAO", null, semEspera)).status === "REGISTRADO", "duplicidade (573): já estava registrado");
}

if (falhas) {
	console.error(`${falhas} falha(s)`);
	process.exit(1);
}
