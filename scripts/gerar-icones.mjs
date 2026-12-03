// Gera os ícones PNG do app (favicon, PWA, iPhone) a partir de public/icons/logo.svg.
// Uso: node scripts/gerar-icones.mjs
import sharp from "sharp";
import { readFile } from "node:fs/promises";

const svg = await readFile("public/icons/logo.svg");
const png = (tam) => sharp(svg, { density: 72 * (tam / 64) }).resize(tam, tam).png();

await png(48).toFile("public/icons/favicon-48.png");
await png(192).toFile("public/icons/icon-192.png");
await png(512).toFile("public/icons/icon-512.png");
// iPhone e "maskable" (Android recorta em círculo/gota): logotipo menor sobre fundo verde, sem cantos
const cheio = async (tam, miolo, saida) => {
	const dentro = await png(miolo).toBuffer();
	await sharp({ create: { width: tam, height: tam, channels: 4, background: "#059669" } })
		.composite([{ input: dentro, gravity: "center" }])
		.png()
		.toFile(saida);
};
await cheio(180, 150, "public/icons/apple-touch-icon.png");
await cheio(512, 360, "public/icons/icon-maskable-512.png");
console.log("ícones gerados");
