import { useEffect, useMemo, useState } from "react";
import qrcode from "qrcode-generator";
import { api, brl } from "../lib/api";
import { QrCode } from "../components/PixWhats";

/** Adicional Cardápio digital (Fase 1): página pública só para consultar, em /c/<endereço>. */

interface Horario { abre: string; fecha: string }
interface Cfg {
	categorias: string[]; horarios?: (Horario | null)[] | null; whatsapp?: string | null; pedirWhats: boolean; instagram?: string | null;
	esgotado: "MOSTRAR" | "ESCONDER"; aviso?: string | null; cor: string;
}
interface Produto {
	id: string; descricao: string; preco_cent: number; categoria: string | null; descricao_cardapio: string | null; foto_versao: string | null;
	unidade: string; estoque_milesimos: number | null; cardapio: boolean; codigo: string | null; ean: string | null;
}
interface Dados { slug: string | null; sugestao: string; ativo: boolean; cfg: Cfg; temLogo: boolean; produtos: Produto[] }

const DIAS = ["Domingo", "Segunda", "Terça", "Quarta", "Quinta", "Sexta", "Sábado"];
const campo = "w-full rounded-lg bg-white px-3 py-2 ring-1 ring-slate-200 focus:outline-none focus:ring-2 focus:ring-emerald-500";
const HORARIO_PADRAO: (Horario | null)[] = [null, ...Array.from({ length: 6 }, () => ({ abre: "08:00", fecha: "18:00" }))];

/** Foto reduzida no aparelho: no máximo 800 px, JPEG (celular manda fotos de vários MB). */
async function reduzirFoto(arquivo: Blob): Promise<Blob> {
	const bmp = await createImageBitmap(arquivo);
	const escala = Math.min(1, 800 / Math.max(bmp.width, bmp.height));
	const cv = document.createElement("canvas");
	cv.width = Math.max(1, Math.round(bmp.width * escala));
	cv.height = Math.max(1, Math.round(bmp.height * escala));
	const ctx = cv.getContext("2d")!;
	ctx.fillStyle = "#fff";
	ctx.fillRect(0, 0, cv.width, cv.height);
	ctx.drawImage(bmp, 0, 0, cv.width, cv.height);
	bmp.close();
	for (const q of [0.82, 0.7, 0.55]) {
		const b = await new Promise<Blob | null>((ok) => cv.toBlob(ok, "image/jpeg", q));
		if (b && b.size <= 390 * 1024) return b;
	}
	throw new Error("Foto grande demais mesmo reduzida");
}

export default function Cardapio() {
	const [d, setD] = useState<Dados | null>(null);
	const [cfg, setCfg] = useState<Cfg | null>(null);
	const [slug, setSlug] = useState("");
	const [ativo, setAtivo] = useState(false);
	const [prods, setProds] = useState<Produto[]>([]);
	const [mudou, setMudou] = useState<Set<string>>(new Set());
	const [busca, setBusca] = useState("");
	const [filtro, setFiltro] = useState<"todos" | "no" | "fora">("todos");
	const [msg, setMsg] = useState<{ ok: boolean; texto: string } | null>(null);
	const [salvando, setSalvando] = useState(false);

	const carregar = () =>
		api<Dados>("/cardapio")
			.then((r) => {
				setD(r);
				setCfg(r.cfg);
				setSlug(r.slug ?? r.sugestao);
				setAtivo(r.ativo);
				setProds(r.produtos);
				setMudou(new Set());
			})
			.catch((e) => setMsg({ ok: false, texto: (e as Error).message }));
	useEffect(() => {
		carregar();
	}, []);

	const categorias = useMemo(() => {
		const usadas = [...new Set(prods.filter((p) => p.cardapio && p.categoria?.trim()).map((p) => p.categoria!.trim()))];
		const ordem = (cfg?.categorias ?? []).filter((c) => usadas.includes(c));
		return [...ordem, ...usadas.filter((c) => !ordem.includes(c)).sort((a, b) => a.localeCompare(b, "pt-BR"))];
	}, [prods, cfg?.categorias]);

	if (!d || !cfg) return <p className="p-6 text-slate-500">{msg?.texto ?? "Carregando…"}</p>;

	const url = `${window.location.origin}/c/${slug}`;
	const salvo = d.slug === slug && d.ativo;
	const up = (x: Partial<Cfg>) => setCfg((v) => ({ ...v!, ...x }));
	const upProd = (id: string, x: Partial<Produto>) => {
		setProds((v) => v.map((p) => (p.id === id ? { ...p, ...x } : p)));
		setMudou((s) => new Set(s).add(id));
	};
	const moverCat = (k: number, dir: -1 | 1) => {
		const n = [...categorias];
		[n[k], n[k + dir]] = [n[k + dir], n[k]];
		up({ categorias: n });
	};

	async function salvar() {
		setSalvando(true);
		setMsg(null);
		try {
			await api("/cardapio", { method: "PUT", body: { ativo, slug, cfg: { ...cfg, categorias } } });
			const alterados = prods.filter((p) => mudou.has(p.id));
			for (let k = 0; k < alterados.length; k += 400) {
				await api("/cardapio/produtos", {
					method: "PUT",
					body: { itens: alterados.slice(k, k + 400).map((p) => ({ id: p.id, cardapio: p.cardapio, categoria: p.categoria, descricaoCardapio: p.descricao_cardapio })) },
				});
			}
			setMsg({ ok: true, texto: ativo ? "Cardápio salvo. Já está no ar no endereço abaixo." : "Salvo. O cardápio está desligado: ninguém vê a página até você ligar." });
			await carregar();
		} catch (e) {
			setMsg({ ok: false, texto: (e as Error).message });
		} finally {
			setSalvando(false);
		}
	}

	async function enviarFoto(p: Produto, arq: File) {
		setMsg(null);
		try {
			const r = await api<{ versao: string }>(`/cardapio/produtos/${p.id}/foto`, { method: "PUT", body: await reduzirFoto(arq) });
			setProds((v) => v.map((x) => (x.id === p.id ? { ...x, foto_versao: r.versao } : x)));
		} catch (e) {
			setMsg({ ok: false, texto: `${p.descricao}: ${(e as Error).message}` });
		}
	}
	async function tirarFoto(p: Produto) {
		await api(`/cardapio/produtos/${p.id}/foto`, { method: "DELETE" });
		setProds((v) => v.map((x) => (x.id === p.id ? { ...x, foto_versao: null } : x)));
	}

	function imprimirQr() {
		const qr = qrcode(0, "M");
		qr.addData(url);
		qr.make();
		const w = window.open("", "_blank", "width=480,height=640");
		if (!w) return;
		const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);
		w.document.write(`<!DOCTYPE html><html><head><meta charset="utf-8"><title>QR Code do cardápio</title>
<style>body{font-family:system-ui,sans-serif;text-align:center;padding:24px}h1{font-size:26px;margin:0 0 4px}p{color:#475569;margin:4px 0}svg{width:300px;height:300px}</style></head>
<body><h1>Cardápio</h1><p>Aponte a câmera do celular</p>${qr.createSvgTag({ cellSize: 8, margin: 4, scalable: true })}<p style="font-size:13px">${esc(url)}</p>
<script>window.onload=()=>{window.print()}</script></body></html>`);
		w.document.close();
	}

	const b = busca.trim().toLowerCase();
	const lista = prods.filter(
		(p) => (filtro === "todos" || (filtro === "no" ? p.cardapio : !p.cardapio)) && (!b || `${p.descricao} ${p.codigo ?? ""} ${p.ean ?? ""} ${p.categoria ?? ""}`.toLowerCase().includes(b)),
	);
	const noCardapio = prods.filter((p) => p.cardapio).length;
	const horarios = cfg.horarios ?? null;

	return (
		<div className="h-full overflow-auto p-2 sm:p-4">
			<div className="mx-auto max-w-5xl space-y-4 pb-24">
				<div className="flex flex-wrap items-end justify-between gap-3">
					<div>
						<h1 className="text-2xl font-bold">Cardápio digital</h1>
						<p className="text-sm text-slate-500">O cliente abre no celular pelo QR Code ou pelo link. Preço, promoção e esgotado vêm do PDV.</p>
					</div>
					<label className="flex items-center gap-2 rounded-xl bg-white px-4 py-2.5 font-semibold shadow-sm ring-1 ring-slate-200">
						<input type="checkbox" className="size-5 accent-emerald-600" checked={ativo} onChange={(e) => setAtivo(e.target.checked)} />
						{ativo ? "Cardápio ligado" : "Cardápio desligado"}
					</label>
				</div>
				{msg && <p className={`rounded-lg px-3 py-2 text-sm ${msg.ok ? "bg-emerald-50 text-emerald-800" : "bg-red-50 text-red-700"}`}>{msg.texto}</p>}

				<div className="grid gap-4 md:grid-cols-[1fr_auto]">
					<div className="space-y-3 rounded-2xl bg-white p-4 ring-1 ring-slate-200">
						<label className="block text-sm font-medium">Endereço do cardápio
							<div className="mt-1 flex items-center rounded-lg ring-1 ring-slate-200 focus-within:ring-2 focus-within:ring-emerald-500">
								<span className="pl-3 text-sm text-slate-400">{window.location.host}/c/</span>
								<input value={slug} maxLength={40} onChange={(e) => setSlug(e.target.value.toLowerCase().replace(/[^a-z0-9-]/g, ""))} className="w-full rounded-lg px-1 py-2 focus:outline-none" />
							</div>
						</label>
						<div className="grid gap-3 sm:grid-cols-2">
							<label className="block text-sm font-medium">WhatsApp da loja
								<input value={cfg.whatsapp ?? ""} inputMode="tel" placeholder="(11) 99999-9999" onChange={(e) => up({ whatsapp: e.target.value })} className={campo} />
							</label>
							<label className="block text-sm font-medium">Instagram
								<input value={cfg.instagram ?? ""} placeholder="@sualoja" onChange={(e) => up({ instagram: e.target.value })} className={campo} />
							</label>
						</div>
						<label className="block text-sm font-medium">Recado no topo (opcional)
							<input value={cfg.aviso ?? ""} maxLength={300} placeholder="Ex.: Entregamos no bairro · Fechado no feriado" onChange={(e) => up({ aviso: e.target.value })} className={campo} />
						</label>
						<div className="flex flex-wrap gap-x-6 gap-y-2 text-sm">
							<label className="flex items-center gap-2"><input type="checkbox" checked={cfg.pedirWhats} onChange={(e) => up({ pedirWhats: e.target.checked })} />Botão "Pedir" pelo WhatsApp em cada item</label>
							<label className="flex items-center gap-2"><input type="checkbox" checked={cfg.esgotado === "ESCONDER"} onChange={(e) => up({ esgotado: e.target.checked ? "ESCONDER" : "MOSTRAR" })} />Esconder o que acabou no estoque (senão aparece "Esgotado")</label>
							<label className="flex items-center gap-2">Cor<input type="color" value={cfg.cor} onChange={(e) => up({ cor: e.target.value })} className="h-7 w-10 rounded" /></label>
						</div>
						{!d.temLogo && <p className="text-xs text-slate-500">Dica: o logotipo da loja (engrenagem › Configurações › Cupom) aparece no topo do cardápio.</p>}
					</div>

					<div className="flex flex-col items-center gap-2 rounded-2xl bg-white p-4 ring-1 ring-slate-200">
						<QrCode texto={url} tamanho={150} />
						{salvo ? (
							<>
								<a href={url} target="_blank" rel="noopener" className="text-sm font-semibold text-emerald-700 hover:underline">Abrir o cardápio</a>
								<div className="flex gap-2">
									<button onClick={() => navigator.clipboard.writeText(url).then(() => setMsg({ ok: true, texto: "Link copiado. Cole no Instagram, no WhatsApp ou no Google." }))} className="rounded-lg px-2 py-1 text-xs font-semibold ring-1 ring-slate-200 hover:bg-slate-50">Copiar link</button>
									<button onClick={imprimirQr} className="rounded-lg px-2 py-1 text-xs font-semibold ring-1 ring-slate-200 hover:bg-slate-50">Imprimir QR</button>
								</div>
							</>
						) : (
							<p className="max-w-40 text-center text-xs text-slate-500">Ligue o cardápio e salve para o link funcionar.</p>
						)}
					</div>
				</div>

				<div className="rounded-2xl bg-white p-4 ring-1 ring-slate-200">
					<label className="flex items-center gap-2 text-sm font-semibold">
						<input type="checkbox" checked={!!horarios} onChange={(e) => up({ horarios: e.target.checked ? HORARIO_PADRAO : null })} />
						Mostrar horário de funcionamento ("Aberto agora")
					</label>
					{horarios && (
						<div className="mt-3 grid gap-x-6 gap-y-1 sm:grid-flow-col sm:grid-rows-4">
							{DIAS.map((dia, k) => {
								const h = horarios[k];
								const mudaDia = (v: Horario | null) => up({ horarios: horarios.map((x, j) => (j === k ? v : x)) });
								return (
									<div key={dia} className="flex items-center gap-2 text-sm">
										<label className="flex w-28 items-center gap-2"><input type="checkbox" checked={!!h} onChange={(e) => mudaDia(e.target.checked ? { abre: "08:00", fecha: "18:00" } : null)} />{dia}</label>
										{h ? (
											<>
												<input type="time" value={h.abre} onChange={(e) => mudaDia({ ...h, abre: e.target.value })} className="rounded px-1 ring-1 ring-slate-200" />
												<span className="text-slate-400">às</span>
												<input type="time" value={h.fecha} onChange={(e) => mudaDia({ ...h, fecha: e.target.value })} className="rounded px-1 ring-1 ring-slate-200" />
											</>
										) : (
											<span className="text-slate-400">fechado</span>
										)}
									</div>
								);
							})}
							<p className="text-xs text-slate-500 sm:row-start-4 sm:col-start-2 sm:self-end">Fecha depois da meia-noite? Coloque o fechamento menor que a abertura (ex.: 18:00 às 02:00).</p>
						</div>
					)}
				</div>

				{categorias.length > 1 && (
					<div className="rounded-2xl bg-white p-4 ring-1 ring-slate-200">
						<p className="text-sm font-semibold">Ordem das categorias no cardápio</p>
						<ol className="mt-2 flex flex-wrap gap-2">
							{categorias.map((c, k) => (
								<li key={c} className="flex items-center gap-1 rounded-full bg-slate-100 py-1 pl-3 pr-1 text-sm">
									{k + 1}. {c}
									<button disabled={k === 0} onClick={() => moverCat(k, -1)} className="rounded-full px-1.5 text-slate-500 hover:bg-white disabled:opacity-30" aria-label={`Subir ${c}`}>←</button>
									<button disabled={k === categorias.length - 1} onClick={() => moverCat(k, 1)} className="rounded-full px-1.5 text-slate-500 hover:bg-white disabled:opacity-30" aria-label={`Descer ${c}`}>→</button>
								</li>
							))}
						</ol>
					</div>
				)}

				<div className="rounded-2xl bg-white ring-1 ring-slate-200">
					<div className="flex flex-wrap items-center gap-2 border-b border-slate-100 p-4">
						<h2 className="mr-auto font-semibold">Produtos no cardápio: {noCardapio}</h2>
						<input value={busca} onChange={(e) => setBusca(e.target.value)} placeholder="Buscar produto ou categoria" className={`${campo} max-w-64 py-1.5`} />
						<select value={filtro} onChange={(e) => setFiltro(e.target.value as typeof filtro)} className="rounded-lg bg-white px-3 py-1.5 ring-1 ring-slate-200 focus:outline-none focus:ring-2 focus:ring-emerald-500">
							<option value="todos">Todos</option><option value="no">No cardápio</option><option value="fora">Fora do cardápio</option>
						</select>
					</div>
					<datalist id="cats">{[...new Set(prods.map((p) => p.categoria).filter(Boolean))].map((c) => <option key={c} value={c!} />)}</datalist>
					{!lista.length ? (
						<p className="p-4 text-sm text-slate-400">Nenhum produto.</p>
					) : (
						<ul className="divide-y divide-slate-100">
							{lista.slice(0, 300).map((p) => (
								<li key={p.id} className={`flex flex-wrap items-start gap-3 p-3 ${p.cardapio ? "" : "opacity-60"}`}>
									<input type="checkbox" className="mt-2 size-5 accent-emerald-600" checked={p.cardapio} onChange={(e) => upProd(p.id, { cardapio: e.target.checked })} aria-label={`${p.descricao} no cardápio`} />
									<label className="relative grid size-16 flex-none cursor-pointer place-items-center overflow-hidden rounded-lg bg-slate-100 text-xs text-slate-400 ring-1 ring-slate-200" title="Escolher foto">
										{p.foto_versao ? <img src={`/api/cardapio/produtos/${p.id}/foto?v=${p.foto_versao}`} alt="" className="size-full object-cover" /> : "+ foto"}
										<input type="file" accept="image/*" className="hidden" onChange={(e) => { const f = e.target.files?.[0]; if (f) enviarFoto(p, f); e.target.value = ""; }} />
									</label>
									<div className="min-w-48 flex-1 space-y-1.5">
										<div className="flex flex-wrap items-baseline gap-2">
											<span className="font-medium">{p.descricao}</span>
											<span className="text-sm text-slate-500">{brl(p.preco_cent)}{p.unidade === "KG" ? "/kg" : ""}</span>
											{p.estoque_milesimos !== null && p.estoque_milesimos <= 0 && <span className="rounded bg-slate-200 px-1.5 text-xs font-semibold text-slate-600">sem estoque</span>}
											{p.foto_versao && <button onClick={() => tirarFoto(p)} className="text-xs text-slate-400 hover:text-red-600">tirar foto</button>}
										</div>
										<div className="grid gap-2 sm:grid-cols-[12rem_1fr]">
											<input list="cats" value={p.categoria ?? ""} maxLength={40} placeholder="Categoria (ex.: Lanches)" onChange={(e) => upProd(p.id, { categoria: e.target.value })} className={`${campo} py-1.5 text-sm`} />
											<input value={p.descricao_cardapio ?? ""} maxLength={300} placeholder="Descrição para o cliente (ex.: pão, carne 180 g, queijo)" onChange={(e) => upProd(p.id, { descricao_cardapio: e.target.value })} className={`${campo} py-1.5 text-sm`} />
										</div>
									</div>
								</li>
							))}
						</ul>
					)}
					{lista.length > 300 && <p className="p-3 text-xs text-slate-500">Mostrando 300 de {lista.length}. Use a busca para achar os outros.</p>}
				</div>

				<div className="fixed inset-x-0 bottom-0 z-20 border-t border-slate-200 bg-white/95 p-3 backdrop-blur">
					<div className="mx-auto flex max-w-5xl items-center justify-end gap-3">
						{mudou.size > 0 && <span className="text-sm text-amber-700">{mudou.size} produto(s) alterado(s) sem salvar</span>}
						<button onClick={salvar} disabled={salvando} className="rounded-xl bg-emerald-600 px-6 py-2.5 font-semibold text-white shadow-sm hover:bg-emerald-500 disabled:opacity-50">
							{salvando ? "Salvando…" : "Salvar cardápio"}
						</button>
					</div>
				</div>
			</div>
		</div>
	);
}
