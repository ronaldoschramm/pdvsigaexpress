import { useEffect, useState } from "react";
import type { Me } from "./api";
import { kvGet, kvSet } from "./idb";

/** Dia de hoje no horário de Brasília (AAAA-MM-DD). */
export const hojeBrasilia = (agora = new Date()) => new Date(agora.getTime() - 3 * 3600e3).toISOString().slice(0, 10);

/** Mensagem da loja que vale hoje (sem data = sem limite). Mesma regra do servidor (src/worker/lib/cupom.ts). */
export function mensagemVigente(t: Pick<Me["tenant"], "cupom_mensagem" | "cupom_msg_inicio" | "cupom_msg_fim">, dia = hojeBrasilia()) {
	const m = t.cupom_mensagem?.trim();
	if (!m) return null;
	if (t.cupom_msg_inicio && dia < t.cupom_msg_inicio) return null;
	if (t.cupom_msg_fim && dia > t.cupom_msg_fim) return null;
	return m;
}

export { cabecalhoLoja, telefoneFmt, type CabecalhoLoja } from "./cabecalho";

/** Largura útil da impressora térmica de 80 mm a 203 dpi é ~576 pontos; o logotipo ocupa até 2/3 dela. */
const LARGURA_MAX = 384;
const ALTURA_MAX = 192;

/**
 * Converte a imagem escolhida para o formato da impressora térmica: preto e branco puro,
 * fundo branco (transparência vira branco), no máximo 384×192 pontos, PNG.
 * `limiar` (0–255): acima fica branco. Valores maiores escurecem o logotipo.
 */
export async function converterLogo(arquivo: Blob, limiar = 160): Promise<Blob> {
	const bmp = await createImageBitmap(arquivo);
	const escala = Math.min(1, LARGURA_MAX / bmp.width, ALTURA_MAX / bmp.height);
	const w = Math.max(1, Math.round(bmp.width * escala));
	const h = Math.max(1, Math.round(bmp.height * escala));
	const cv = document.createElement("canvas");
	cv.width = w;
	cv.height = h;
	const ctx = cv.getContext("2d")!;
	ctx.fillStyle = "#fff";
	ctx.fillRect(0, 0, w, h);
	ctx.drawImage(bmp, 0, 0, w, h);
	bmp.close();
	const px = ctx.getImageData(0, 0, w, h);
	const d = px.data;
	for (let i = 0; i < d.length; i += 4) {
		const lum = 0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2];
		const v = lum > limiar ? 255 : 0;
		d[i] = d[i + 1] = d[i + 2] = v;
		d[i + 3] = 255;
	}
	ctx.putImageData(px, 0, 0);
	return new Promise((ok, falha) => cv.toBlob((b) => (b ? ok(b) : falha(new Error("Não consegui converter a imagem"))), "image/png"));
}

/**
 * Versão colorida para a tela do caixa livre: mantém cores e transparência, no máximo
 * 640×320 px. PNG; se ficar grande demais (foto), JPEG com fundo branco.
 */
export async function logoParaTela(arquivo: Blob): Promise<Blob> {
	const bmp = await createImageBitmap(arquivo);
	const escala = Math.min(1, 640 / bmp.width, 320 / bmp.height);
	const cv = document.createElement("canvas");
	cv.width = Math.max(1, Math.round(bmp.width * escala));
	cv.height = Math.max(1, Math.round(bmp.height * escala));
	const ctx = cv.getContext("2d")!;
	ctx.drawImage(bmp, 0, 0, cv.width, cv.height);
	bmp.close();
	const gerar = (tipo: string) => new Promise<Blob>((ok, falha) => cv.toBlob((b) => (b ? ok(b) : falha(new Error("Não consegui converter a imagem"))), tipo, 0.85));
	const png = await gerar("image/png");
	if (png.size <= 380 * 1024) return png;
	ctx.globalCompositeOperation = "destination-over";
	ctx.fillStyle = "#fff";
	ctx.fillRect(0, 0, cv.width, cv.height);
	return gerar("image/jpeg");
}

const paraDataUrl = (b: Blob) =>
	new Promise<string>((ok, falha) => {
		const r = new FileReader();
		r.onload = () => ok(r.result as string);
		r.onerror = () => falha(r.error);
		r.readAsDataURL(b);
	});

/**
 * Logotipo da loja como data URL, guardado no aparelho (imprime sem internet).
 * Só baixa de novo quando a versão muda (o gerente trocou o logotipo).
 */
export function useLogoLoja(tenantId: string, versao: string | null | undefined, onde: "cupom" | "tela" = "cupom") {
	const [logo, setLogo] = useState<string | null>(null);
	useEffect(() => {
		let vivo = true;
		const chave = onde === "tela" ? `logo-tela:${tenantId}` : `logo:${tenantId}`;
		(async () => {
			if (!versao) {
				setLogo(null);
				await kvSet(chave, null);
				return;
			}
			const guardado = await kvGet<{ versao: string; dataUrl: string } | null>(chave);
			if (guardado?.versao === versao) {
				if (vivo) setLogo(guardado.dataUrl);
				return;
			}
			try {
				const res = await fetch(`/api/tenant/cupom/logo${onde === "tela" ? "/tela" : ""}?v=${encodeURIComponent(versao)}`, { credentials: "include" });
				if (!res.ok) throw new Error(String(res.status));
				const dataUrl = await paraDataUrl(await res.blob());
				await kvSet(chave, { versao, dataUrl });
				if (vivo) setLogo(dataUrl);
			} catch {
				// sem internet: usa o logotipo anterior, se houver
				if (vivo && guardado) setLogo(guardado.dataUrl);
			}
		})();
		return () => {
			vivo = false;
		};
	}, [tenantId, versao, onde]);
	return logo;
}
