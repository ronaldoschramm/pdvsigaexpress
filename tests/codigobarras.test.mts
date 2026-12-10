// Códigos de barras das etiquetas: tabelas conferidas e decodificação real pelo leitor (zxing, o mesmo da câmera do caixa).
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { CODE128, digitoGtin, gtinValido, modulos, simbologiaPara, type Simbologia } from "../src/react-app/lib/codigobarras.ts";
let falhas = 0;
const ok = (c: boolean, m: string) => { console.log(c ? "ok -" : "FALHOU:", m); if (!c) falhas++; };

ok(CODE128.length === 107 && CODE128.slice(0, 106).every((p) => [...p].reduce((a, w) => a + Number(w), 0) === 11) && new Set(CODE128).size === 107, "tabela Code 128: 107 símbolos de 11 módulos, todos diferentes");
ok(digitoGtin("789100010010") === "3" && gtinValido("7891000100103") && !gtinValido("7891000100104"), "dígito verificador EAN-13");
ok(gtinValido("96385074") && simbologiaPara("96385074") === "EAN8", "EAN-8");
ok(simbologiaPara("7891000100103") === "EAN13" && simbologiaPara("001") === "CODE128" && simbologiaPara("7891000100104") === "CODE128", "escolha da simbologia (EAN inválido vira Code 128)");
ok(modulos("7891000100103", "EAN13").length === 95 && modulos("96385074", "EAN8").length === 67, "larguras: EAN-13 95 módulos, EAN-8 67");

// Decodifica de verdade: desenha os módulos num bitmap e passa no zxing
const require = createRequire(import.meta.url);
const zx = await import("zxing-wasm/reader");
const wasm = await readFile(require.resolve("zxing-wasm/reader/zxing_reader.wasm"));
zx.prepareZXingModule({ overrides: { wasmBinary: wasm.buffer.slice(wasm.byteOffset, wasm.byteOffset + wasm.byteLength) as ArrayBuffer }, fireImmediately: true });
async function ler(codigo: string, s: Simbologia) {
	const bits = modulos(codigo, s);
	const esc = 3, q = 12, alt = 80;
	const w = (bits.length + 2 * q) * esc;
	const data = new Uint8ClampedArray(w * alt * 4).fill(255);
	for (let x = 0; x < w; x++) {
		const m = Math.floor(x / esc) - q;
		if (m >= 0 && m < bits.length && bits[m] === "1") for (let y = 10; y < alt - 10; y++) data.set([0, 0, 0, 255], (y * w + x) * 4);
	}
	const r = await zx.readBarcodes({ data, width: w, height: alt, colorSpace: "srgb" } as unknown as ImageData, { formats: ["EAN13", "EAN8", "Code128"], tryHarder: true });
	return r[0] ? { texto: r[0].text, formato: r[0].format } : null;
}
for (const [c, s] of [["7891000100103", "EAN13"], ["0012345678905", "EAN13"], ["96385074", "EAN8"], ["001", "CODE128"], ["ABC-123 x/9", "CODE128"], ["2000105", "CODE128"]] as const) {
	const r = await ler(c, s);
	ok(r?.texto === c, `leitor decodifica ${s} ${c} (leu ${r?.texto ?? "nada"} ${r?.formato ?? ""})`);
}
const upc = await ler("012345678905", "EAN13");
ok(!!upc && upc.texto.endsWith("012345678905"), `UPC-A sai como EAN-13 com 0 na frente (leu ${upc?.texto})`);

if (falhas) { console.log(`${falhas} falha(s)`); process.exit(1); }
console.log("todos os testes passaram");
