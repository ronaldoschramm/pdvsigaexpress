// Etiquetas: gera as folhas, renderiza no Chrome (headless) e lê os códigos de barras da imagem com o zxing (o leitor da câmera do caixa).
// Uso: npx tsx tests/etiquetas.test.mts   (precisa do Google Chrome instalado; sem ele, só confere o HTML)
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { documentoEtiquetas, type Config } from "../src/react-app/lib/etiquetas.ts";
let falhas = 0;
const ok = (c: boolean, m: string) => { console.log(c ? "ok -" : "FALHOU:", m); if (!c) falhas++; };

const P = (id: string, descricao: string, preco: number, ean: string | null, codigo: string | null, unidade = "UN") => ({ id, descricao, preco_cent: preco, ean, codigo, unidade, ncm: "", cest: null, fiscal_profile_id: null, favorito: 0, ativo: 1, updated_at: "" });
const prods = [P("a", "Café <Tradicional> 500 g", 1000, "7891000100103", "1"), P("b", "Refrigerante 2 L", 600, null, "002"), P("c", "Queijo muçarela", 4990, "96385074", "3", "KG"), P("d", "Água 500 ml", 200, null, null)];
const base = { ativo: true, inicio: null, dias: null, horaIni: null, horaFim: null };
const promos = [
	{ ...base, id: "p1", nome: "Café", tipo: "PRECO", produtos: ["a"], precoCent: 890, fim: "2099-12-31" },
	{ ...base, id: "p2", nome: "Leve", tipo: "LEVE_PAGUE", produtos: ["b"], leve: 3, pague: 2, fim: null },
	{ ...base, id: "p3", nome: "Velha", tipo: "PRECO", produtos: ["c"], precoCent: 100, fim: "2020-01-01" },
] as never;
const linhas = prods.map((p) => ({ p, qtd: 1 })) as never;
const cfg = (x: Partial<Config>): Config => ({ modelo: "gondola", formato: "a4-8", preco: true, codigo: true, promo: true, ajusteX: 0, ajusteY: 0, ...x });

const g = documentoEtiquetas(linhas, cfg({}), promos);
ok(g.total === 4 && (g.html.match(/class="pg"/g) ?? []).length === 1, "gôndola: 4 etiquetas numa folha A4 de 8");
ok(/de <s>R\$\s10,00<\/s> por/.test(g.html) && />8<span class="ct"[^>]*>,90</.test(g.html) && /até 31\/12/.test(g.html), "gôndola: de R$ 10,00 por 8,90 e validade da oferta");
ok(/LEVE 3 PAGUE 2/.test(g.html) && !/R\$<\/span>1<span/.test(g.html), "gôndola: leve 3 pague 2; promoção encerrada não aparece");
ok(/,90\/kg</.test(g.html) && g.html.includes("Café &lt;Tradicional&gt;"), "gôndola: preço por kg e texto escapado");
ok(!/OFERTA/.test(documentoEtiquetas(linhas, cfg({ promo: false }), promos).html), "gôndola sem promoções");
const muitas = documentoEtiquetas([{ p: prods[0], qtd: 30 }] as never, cfg({ modelo: "codigo", formato: "a4256" }), promos, 20);
ok(muitas.total === 30 && (muitas.html.match(/class="pg"/g) ?? []).length === 3, "21 por folha começando na 20ª: 30 etiquetas em 3 folhas");
const rolo = documentoEtiquetas(linhas, cfg({ modelo: "codigo", formato: "r50x30" }), promos);
ok(/@page\{size:50mm 30mm/.test(rolo.html) && (rolo.html.match(/class="pg"/g) ?? []).length === 4, "rolo 50 × 30: uma etiqueta por página");
ok(documentoEtiquetas([{ p: prods[0], qtd: 0 }] as never, cfg({}), promos).total === 0, "quantidade 0 não imprime");

// Renderiza e lê os códigos
const chrome = ["C:/Program Files/Google/Chrome/Application/chrome.exe", "/usr/bin/google-chrome", "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"].find(existsSync);
if (!chrome) console.log("(sem Chrome: pulei a leitura dos códigos na imagem)");
else {
	const require = createRequire(import.meta.url);
	const zx = await import("zxing-wasm/reader");
	const wasm = readFileSync(require.resolve("zxing-wasm/reader/zxing_reader.wasm"));
	zx.prepareZXingModule({ overrides: { wasmBinary: wasm.buffer.slice(wasm.byteOffset, wasm.byteOffset + wasm.byteLength) as ArrayBuffer }, fireImmediately: true });
	const dir = mkdtempSync(join(tmpdir(), "etq-"));
	for (const [nome, doc] of [["codigo-a4256", documentoEtiquetas(linhas, cfg({ modelo: "codigo", formato: "a4256" }), promos)], ["gondola-a4-8", g], ["codigo-a4251", documentoEtiquetas(linhas, cfg({ modelo: "codigo", formato: "a4251" }), promos)]] as const) {
		writeFileSync(join(dir, `${nome}.html`), doc.html);
		execFileSync(chrome, ["--headless=new", "--disable-gpu", "--hide-scrollbars", "--force-device-scale-factor=3", "--window-size=794,1123", `--screenshot=${join(dir, `${nome}.png`)}`, `file:///${join(dir, `${nome}.html`).replace(/\\/g, "/")}`], { stdio: "ignore" });
		const png = new Blob([readFileSync(join(dir, `${nome}.png`))], { type: "image/png" });
		const lidos = (await zx.readBarcodes(png, { formats: ["EAN13", "EAN8", "Code128"], tryHarder: true, maxNumberOfSymbols: 20 })).map((r) => r.text).sort();
		ok(JSON.stringify(lidos) === JSON.stringify(["002", "7891000100103", "96385074"]), `${nome}: os 3 códigos impressos são lidos (${lidos.join(", ")})`);
	}
}

if (falhas) { console.log(`${falhas} falha(s)`); process.exit(1); }
console.log("todos os testes passaram");
