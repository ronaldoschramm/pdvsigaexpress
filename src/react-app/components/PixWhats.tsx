import { useEffect, useMemo, useRef, useState } from "react";
import qrcode from "qrcode-generator";
import { brl } from "../lib/api";
import { brCodePix, novoTxid } from "../lib/pix";
import type { CupomDados } from "./Cupom";

/** QR Code em SVG (nítido em qualquer tela e na impressão). */
export function QrCode({ texto, tamanho = 240 }: { texto: string; tamanho?: number }) {
	const { n, d } = useMemo(() => {
		const qr = qrcode(0, "M");
		qr.addData(texto);
		qr.make();
		const n = qr.getModuleCount();
		let d = "";
		for (let r = 0; r < n; r++) for (let c = 0; c < n; c++) if (qr.isDark(r, c)) d += `M${c + 4} ${r + 4}h1v1h-1z`;
		return { n: n + 8, d };
	}, [texto]);
	return (
		<svg viewBox={`0 0 ${n} ${n}`} width={tamanho} height={tamanho} shapeRendering="crispEdges" role="img" aria-label="QR Code Pix">
			<rect width={n} height={n} fill="#fff" />
			<path d={d} fill="#000" />
		</svg>
	);
}

/** Etapa do pagamento em Pix: mostra o QR com o valor; o operador confirma quando o dinheiro cair. */
export function CobrancaPix({
	chave, nome, cidade, valorCent, onRecebido, onVoltar,
}: { chave: string; nome: string; cidade: string; valorCent: number; onRecebido: () => void; onVoltar: () => void }) {
	const txid = useMemo(novoTxid, []);
	const codigo = useMemo(() => brCodePix({ chave, nome, cidade, valorCent, txid }), [chave, nome, cidade, valorCent, txid]);
	const [copiado, setCopiado] = useState(false);
	const btn = useRef<HTMLButtonElement>(null);
	useEffect(() => btn.current?.focus(), []);

	return (
		<div className="text-center">
			<div className="text-sm font-medium text-slate-500">Peça para o cliente ler com o app do banco</div>
			<div className="mt-1 text-3xl font-bold tabular-nums">{brl(valorCent)}</div>
			<div className="mx-auto mt-3 w-fit rounded-2xl bg-white p-2 ring-1 ring-slate-200">
				<QrCode texto={codigo} />
			</div>
			<div className="mt-2 text-xs text-slate-500">
				Recebedor: <b>{nome}</b> · chave {chave} · id {txid}
			</div>
			<button
				type="button"
				onClick={() => navigator.clipboard?.writeText(codigo).then(() => setCopiado(true))}
				className="mt-2 text-sm font-medium text-emerald-700 hover:underline"
			>
				{copiado ? "Código copiado ✓" : "Copiar Pix copia e cola"}
			</button>
			<p className="mt-3 rounded-xl bg-amber-50 px-3 py-2 text-left text-xs text-amber-900">
				Confira no app ou extrato do banco da loja se o Pix de {brl(valorCent)} entrou antes de confirmar.
			</p>
			<div className="mt-4 grid grid-cols-2 gap-2">
				<button type="button" onClick={onVoltar} className="rounded-xl py-3 font-medium text-slate-600 ring-1 ring-slate-200 hover:bg-slate-50">
					Voltar <span className="text-xs text-slate-400">Esc</span>
				</button>
				<button
					ref={btn}
					type="button"
					onClick={onRecebido}
					onKeyDown={(e) => {
						if (e.key === "Enter") {
							// Confirma só com um Enter novo (nunca com a tecla ainda segurada de quando o QR apareceu)
							e.preventDefault();
							if (!e.repeat) onRecebido();
							return;
						}
						if (e.key === "Escape") {
							e.preventDefault();
							e.stopPropagation();
							onVoltar();
						}
					}}
					className="rounded-xl bg-emerald-600 py-3 font-semibold text-white hover:bg-emerald-500"
				>
					Pix recebido <span className="text-xs text-emerald-100">Enter</span>
				</button>
			</div>
		</div>
	);
}

/* ---------------- WhatsApp ---------------- */

const fmtData = (iso: string) => new Date(iso).toLocaleString("pt-BR", { day: "2-digit", month: "2-digit", year: "numeric", hour: "2-digit", minute: "2-digit" });
const ROTULO: Record<string, string> = { DINHEIRO: "Dinheiro", PIX: "Pix", DEBITO: "Débito", CREDITO: "Crédito" };

export function mensagemCupom(d: CupomDados, link: string | null) {
	const l: string[] = [`*${d.loja}*`, `Compra de ${fmtData(d.data)}`, ""];
	const itens = d.itens.slice(0, 25);
	for (const i of itens) l.push(`${i.qtd} ${i.un} ${i.descricao} — ${brl(i.total)}`);
	if (d.itens.length > itens.length) l.push(`… e mais ${d.itens.length - itens.length} item(ns)`);
	l.push("");
	if (d.descontoCent) l.push(`Desconto: −${brl(d.descontoCent)}`);
	l.push(`*Total: ${brl(d.totalCent)}*`);
	l.push(`Pagamento: ${d.pagamentos.map((p) => `${ROTULO[p.forma] ?? p.forma} ${brl(p.valorCent)}`).join(" + ")}`);
	const troco = d.pagamentos.reduce((a, p) => a + (p.trocoCent ?? 0), 0);
	if (troco) l.push(`Troco: ${brl(troco)}`);
	if (d.fiscal) {
		l.push("", `NFC-e nº ${d.fiscal.numero} série ${d.fiscal.serie}`);
		if (link) l.push(`Consulte sua nota: ${link}`);
	} else l.push("", "Comprovante não fiscal.");
	l.push("", d.mensagem || "Obrigado pela preferência!");
	return l.join("\n");
}

const mascaraFone = (d: string) =>
	d.length <= 2 ? d : d.length <= 6 ? `(${d.slice(0, 2)}) ${d.slice(2)}` : d.length <= 10 ? `(${d.slice(0, 2)}) ${d.slice(2, 6)}-${d.slice(6)}` : `(${d.slice(0, 2)}) ${d.slice(2, 7)}-${d.slice(7, 11)}`;

/** Pede o celular do cliente e abre o WhatsApp (Web ou app) com o cupom já escrito. Nada passa pelo servidor. */
export function EnviarWhatsApp({ dados, link, onFechar }: { dados: CupomDados; link: string | null; onFechar: () => void }) {
	const [fone, setFone] = useState("");
	const digitos = fone.replace(/\D/g, "").slice(0, 11);
	const valido = /^[1-9]{2}9?\d{8}$/.test(digitos);
	const texto = useMemo(() => mensagemCupom(dados, link), [dados, link]);

	function enviar() {
		if (!valido) return;
		window.open(`https://wa.me/55${digitos}?text=${encodeURIComponent(texto)}`, "_blank", "noopener");
		onFechar();
	}

	return (
		<div className="fixed inset-0 z-30 grid place-items-center bg-slate-900/50 p-2 sm:p-4 backdrop-blur-sm" onKeyDown={(e) => e.key === "Escape" && (e.stopPropagation(), onFechar())}>
			<div className="max-h-[calc(100dvh-1rem)] w-full max-w-md overflow-y-auto rounded-3xl bg-white p-5 shadow-2xl sm:p-6">
				<div className="mb-4 flex items-center justify-between">
					<h2 className="text-xl font-semibold">Enviar cupom pelo WhatsApp</h2>
					<button onClick={onFechar} className="rounded-lg px-2 py-1 text-slate-400 hover:bg-slate-100" title="Fechar (Esc)">✕</button>
				</div>
				<label className="block text-sm font-medium text-slate-600">
					Celular do cliente (com DDD)
					<input
						autoFocus
						inputMode="tel"
						value={mascaraFone(digitos)}
						onChange={(e) => setFone(e.target.value)}
						onKeyDown={(e) => e.key === "Enter" && enviar()}
						placeholder="(41) 99999-8888"
						className="mt-1 w-full rounded-xl border-0 bg-slate-50 px-3 py-3 text-2xl tabular-nums ring-1 ring-slate-200 focus:bg-white focus:outline-none focus:ring-2 focus:ring-emerald-500"
					/>
				</label>
				<pre className="mt-3 max-h-48 overflow-auto whitespace-pre-wrap rounded-xl bg-[#e7fbe9] p-3 font-sans text-xs text-slate-700">{texto}</pre>
				<p className="mt-2 text-xs text-slate-500">Abre o WhatsApp deste computador com a mensagem pronta; é só apertar enviar. O número não fica salvo.</p>
				<div className="mt-4 flex justify-end gap-2">
					<button onClick={onFechar} className="rounded-xl px-4 py-2.5 font-medium text-slate-600 hover:bg-slate-100">Cancelar</button>
					<button disabled={!valido} onClick={enviar} className="rounded-xl bg-[#25D366] px-5 py-2.5 font-semibold text-white disabled:opacity-40">
						Abrir WhatsApp
					</button>
				</div>
			</div>
		</div>
	);
}
