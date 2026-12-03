import { useEffect, useRef, useState } from "react";

/** Formatos de código de barras de produtos (EAN/UPC das embalagens, Code 128/39 de etiquetas). */
const FORMATOS = ["ean_13", "ean_8", "upc_a", "upc_e", "code_128", "code_39", "itf"];

interface Detector { detect(src: CanvasImageSource): Promise<{ rawValue: string }[]> }

/**
 * Leitor nativo do navegador (Chrome no Android) ou, sem ele (Safari no iPhone), o leitor
 * ZXing em WebAssembly. O .wasm é servido pelo próprio PDV (sem CDN), só baixado quando preciso.
 */
async function criarDetector(): Promise<Detector> {
	const nativo = (globalThis as { BarcodeDetector?: { new (o: { formats: string[] }): Detector; getSupportedFormats(): Promise<string[]> } }).BarcodeDetector;
	if (nativo) {
		const suportados = await nativo.getSupportedFormats();
		const formatos = FORMATOS.filter((f) => suportados.includes(f));
		if (formatos.length) return new nativo({ formats: formatos });
	}
	const [{ BarcodeDetector, prepareZXingModule }, { default: wasmUrl }] = await Promise.all([
		import("barcode-detector/ponyfill"),
		import("zxing-wasm/reader/zxing_reader.wasm?url"),
	]);
	prepareZXingModule({ overrides: { locateFile: (path: string, prefix: string) => (path.endsWith(".wasm") ? wasmUrl : prefix + path) } });
	return new BarcodeDetector({ formats: FORMATOS as never }) as unknown as Detector;
}

export const cameraDisponivel = () => typeof navigator !== "undefined" && !!navigator.mediaDevices?.getUserMedia && window.isSecureContext;

/** Tela cheia com a câmera traseira. Chama onLido uma vez por código (com vibração, se houver). */
export default function LeitorCamera({ onLido, onFechar }: { onLido: (codigo: string) => boolean; onFechar: () => void }) {
	const video = useRef<HTMLVideoElement>(null);
	const [erro, setErro] = useState<string | null>(null);
	const [lido, setLido] = useState<{ codigo: string; ok: boolean } | null>(null);
	const callback = useRef(onLido);
	callback.current = onLido;

	useEffect(() => {
		let ativo = true;
		let stream: MediaStream | null = null;
		let timer = 0;
		let ultimo = "";
		let ultimoEm = 0;

		(async () => {
			try {
				stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: { ideal: "environment" }, width: { ideal: 1280 }, height: { ideal: 720 } }, audio: false });
				if (!ativo) return;
				const v = video.current!;
				v.srcObject = stream;
				await v.play();
				const detector = await criarDetector();
				const ler = async () => {
					if (!ativo) return;
					try {
						if (v.readyState >= 2) {
							const [r] = await detector.detect(v);
							const agora = Date.now();
							// mesmo código seguido: só aceita de novo depois de 2 s (evita lançar duas vezes)
							if (r?.rawValue && (r.rawValue !== ultimo || agora - ultimoEm > 2000)) {
								ultimo = r.rawValue;
								ultimoEm = agora;
								const ok = callback.current(r.rawValue);
								navigator.vibrate?.(ok ? 80 : [60, 60, 60]);
								setLido({ codigo: r.rawValue, ok });
							}
						}
					} catch {
						/* quadro ilegível: tenta o próximo */
					}
					timer = window.setTimeout(ler, 150);
				};
				ler();
			} catch (e) {
				const nome = (e as Error).name;
				setErro(
					nome === "NotAllowedError"
						? "O acesso à câmera foi negado. Libere a câmera para este site nas configurações do navegador."
						: nome === "NotFoundError"
							? "Nenhuma câmera encontrada neste aparelho."
							: `Não consegui abrir a câmera: ${(e as Error).message}`,
				);
			}
		})();

		return () => {
			ativo = false;
			clearTimeout(timer);
			stream?.getTracks().forEach((t) => t.stop());
		};
	}, []);

	return (
		<div className="fixed inset-0 z-40 flex flex-col bg-black" onKeyDown={(e) => e.key === "Escape" && onFechar()}>
			<div className="relative min-h-0 flex-1">
				<video ref={video} playsInline muted className="size-full object-cover" />
				{/* moldura de mira */}
				<div className="pointer-events-none absolute inset-0 grid place-items-center">
					<div className="h-32 w-4/5 max-w-md rounded-2xl ring-4 ring-emerald-400/80 [box-shadow:0_0_0_100vmax_rgba(0,0,0,.45)]" />
				</div>
				<p className="absolute inset-x-0 top-4 text-center text-sm font-medium text-white drop-shadow">Aponte para o código de barras</p>
				{lido && (
					<p className={`absolute inset-x-4 bottom-4 rounded-xl px-4 py-2 text-center font-semibold text-white ${lido.ok ? "bg-emerald-600" : "bg-red-600"}`}>
						{lido.ok ? `✓ ${lido.codigo} lançado. Pode ler o próximo.` : `Produto ${lido.codigo} não cadastrado.`}
					</p>
				)}
				{erro && <p className="absolute inset-x-4 top-1/3 rounded-xl bg-red-600 px-4 py-3 text-center text-white">{erro}</p>}
			</div>
			<button autoFocus onClick={onFechar} className="m-3 rounded-2xl bg-white py-4 text-lg font-bold text-slate-900">
				Concluir leitura
			</button>
		</div>
	);
}
