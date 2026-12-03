import { useMemo } from "react";
import { encode } from "uqr";

/** QR Code em SVG (nítido em qualquer impressora). Margem de 2 módulos, como pede o manual do DANFCE. */
export default function QrCode({ texto, tamanho = "32mm" }: { texto: string; tamanho?: string }) {
	const { d, n } = useMemo(() => {
		const q = encode(texto, { ecc: "M", border: 2 });
		let caminho = "";
		q.data.forEach((linha, y) => linha.forEach((preto, x) => preto && (caminho += `M${x} ${y}h1v1h-1z`)));
		return { d: caminho, n: q.size };
	}, [texto]);
	return (
		<svg viewBox={`0 0 ${n} ${n}`} width={tamanho} height={tamanho} shapeRendering="crispEdges" style={{ display: "block", margin: "0 auto" }} role="img" aria-label="QR Code da NFC-e">
			<rect width={n} height={n} fill="#fff" />
			<path d={d} fill="#000" />
		</svg>
	);
}
