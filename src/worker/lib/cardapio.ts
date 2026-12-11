import { z } from "zod";
import { descreverPromocao, momentoBrasilia, vigente, type Promocao } from "./promocoes";

/**
 * Cardápio digital (adicional CARDAPIO), Fase 1: página pública só para consultar, em /c/<slug>.
 * HTML gerado no servidor, leve, sem o app do PDV (abre rápido no celular pelo QR Code).
 */

const hora = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, "Hora no formato HH:MM");
export const cardapioCfgSchema = z.object({
	/** Ordem das categorias no cardápio; as que não estão aqui vêm depois, em ordem alfabética. */
	categorias: z.array(z.string().trim().min(1).max(40)).max(60).default([]),
	/** Domingo (0) a sábado (6). null = fechado no dia. Fecha antes de abrir = passa da meia-noite. */
	horarios: z.array(z.object({ abre: hora, fecha: hora }).nullable()).length(7).nullish(),
	whatsapp: z.string().max(20).nullish(),
	/** Botão "Pedir pelo WhatsApp" em cada item. */
	pedirWhats: z.boolean().default(true),
	instagram: z.string().trim().max(40).nullish(),
	/** Produto com estoque zerado: aparece como esgotado ou some. */
	esgotado: z.enum(["MOSTRAR", "ESCONDER"]).default("MOSTRAR"),
	/** Recado no topo ("Entregamos no bairro", "Fechado no feriado"). */
	aviso: z.string().trim().max(300).nullish(),
	/** Cor de destaque (#rrggbb). */
	cor: z.string().regex(/^#[0-9a-fA-F]{6}$/).default("#059669"),
});
export type CardapioCfg = z.infer<typeof cardapioCfgSchema>;

export const lerCfg = (json: string | null | undefined): CardapioCfg => {
	try {
		return cardapioCfgSchema.parse(json ? JSON.parse(json) : {});
	} catch {
		return cardapioCfgSchema.parse({});
	}
};

/** Endereços que não podem ser de loja. */
const RESERVADOS = new Set(["admin", "api", "app", "pdv", "cardapio", "sigacerto", "sigaexpress", "login", "suporte", "teste", "www"]);
export const SLUG_RE = /^[a-z0-9](?:[a-z0-9-]{1,38}[a-z0-9])$/;
export const slugValido = (s: string) => SLUG_RE.test(s) && !s.includes("--") && !RESERVADOS.has(s);

/** Sugestão de endereço a partir do nome da loja ("Lanchonete do Zé" → "lanchonete-do-ze"). */
export function sugerirSlug(nome: string) {
	const s = nome
		.normalize("NFD")
		.replace(/[̀-ͯ]/g, "")
		.toLowerCase()
		.replace(/[^a-z0-9]+/g, "-")
		.replace(/^-+|-+$/g, "")
		.slice(0, 40)
		.replace(/-+$/g, "");
	return s.length >= 3 ? s : `loja-${s}`.slice(0, 40);
}

/** Aberto agora pelo horário de Brasília? null quando a loja não informou os horários. */
export function abertoAgora(h: CardapioCfg["horarios"], agora = new Date()): boolean | null {
	if (!h) return null;
	const { semana: diaSemana, hora: hm } = momentoBrasilia(agora);
	const hoje = h[diaSemana];
	const ontem = h[(diaSemana + 6) % 7];
	// horário de ontem que passa da meia-noite (ex.: 18:00 às 02:00)
	if (ontem && ontem.fecha < ontem.abre && hm < ontem.fecha) return true;
	if (!hoje) return false;
	return hoje.fecha > hoje.abre ? hm >= hoje.abre && hm < hoje.fecha : hm >= hoje.abre;
}

export interface ItemCardapio {
	id: string; descricao: string; preco_cent: number; categoria: string | null; descricao_cardapio: string | null; foto_versao: string | null;
	unidade: string; estoque_milesimos: number | null;
}

const esc = (s: string | null | undefined) =>
	(s ?? "").replace(/[&<>"']/g, (ch) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[ch]!);
const brl = (c: number) => (c / 100).toLocaleString("pt-BR", { style: "currency", currency: "BRL" });
const DIAS = ["Domingo", "Segunda", "Terça", "Quarta", "Quinta", "Sexta", "Sábado"];
const soDig = (s: string | null | undefined) => (s ?? "").replace(/\D/g, "");

export interface DadosPagina {
	slug: string; nome: string; logo: boolean; telefone: string | null; endereco: string | null; cfg: CardapioCfg;
	itens: ItemCardapio[]; promocoes: Promocao[]; agora?: Date;
}

/** Preço promocional (tipo PRECO) e/ou texto da promoção do item agora. */
function promoDoItem(i: ItemCardapio, promos: Promocao[], agora: Date) {
	const vale = promos.filter((p) => p.tipo !== "PAGAMENTO" && p.ativo && vigente(p, agora) && p.produtos.includes(i.id));
	const preco = vale.find((p) => p.tipo === "PRECO" && (p.precoCent ?? 0) > 0 && p.precoCent! < i.preco_cent);
	const outras = vale.filter((p) => p.tipo !== "PRECO").map((p) => descreverPromocao(p, brl));
	return { precoPromo: preco?.precoCent ?? null, textos: outras };
}

/** Página completa do cardápio. */
export function paginaCardapio(d: DadosPagina): string {
	const agora = d.agora ?? new Date();
	const { cfg } = d;
	const esgotou = (i: ItemCardapio) => i.estoque_milesimos !== null && i.estoque_milesimos <= 0;
	const itens = d.itens.filter((i) => !(cfg.esgotado === "ESCONDER" && esgotou(i)));
	const porCat = new Map<string, ItemCardapio[]>();
	for (const i of itens) {
		const k = i.categoria?.trim() || "Outros";
		porCat.set(k, [...(porCat.get(k) ?? []), i]);
	}
	const ordem = [...porCat.keys()].sort((a, b) => {
		const ia = cfg.categorias.indexOf(a), ib = cfg.categorias.indexOf(b);
		if (ia >= 0 || ib >= 0) return (ia < 0 ? 999 : ia) - (ib < 0 ? 999 : ib);
		if (a === "Outros" || b === "Outros") return a === "Outros" ? 1 : -1;
		return a.localeCompare(b, "pt-BR");
	});
	const pag = d.promocoes.filter((p) => p.tipo === "PAGAMENTO" && p.ativo && vigente(p, agora)).map((p) => descreverPromocao(p, brl));
	const aberto = abertoAgora(cfg.horarios, agora);
	const whats = soDig(cfg.whatsapp);
	const whatsUrl = (txt: string) => `https://wa.me/${whats.length <= 11 ? `55${whats}` : whats}?text=${encodeURIComponent(txt)}`;
	const ancora = (c: string) => `cat-${ordem.indexOf(c)}`;

	const cartao = (i: ItemCardapio) => {
		const p = promoDoItem(i, d.promocoes, agora);
		const fim = esgotou(i);
		const preco = p.precoPromo
			? `<s>${brl(i.preco_cent)}</s> <b class="promo">${brl(p.precoPromo)}</b>`
			: `<b>${brl(i.preco_cent)}</b>${i.unidade === "KG" ? "<small>/kg</small>" : ""}`;
		return `<article class="item${fim ? " fim" : ""}">
${i.foto_versao ? `<img loading="lazy" src="/api/publico/cardapio/${esc(d.slug)}/foto/${esc(i.id)}?v=${esc(i.foto_versao)}" alt="${esc(i.descricao)}">` : ""}
<div class="txt"><h3>${esc(i.descricao)}</h3>${i.descricao_cardapio ? `<p>${esc(i.descricao_cardapio)}</p>` : ""}
${p.textos.map((t) => `<span class="tag">${esc(t)}</span>`).join("")}
<div class="pr">${fim ? '<span class="esg">Esgotado</span>' : preco}${whats && cfg.pedirWhats && !fim ? `<a class="pedir" href="${esc(whatsUrl(`Olá! Vi no cardápio e quero pedir: ${i.descricao}`))}" target="_blank" rel="noopener">Pedir</a>` : ""}</div></div>
</article>`;
	};

	const horarios = cfg.horarios
		? `<details class="hor"><summary>Horários</summary><ul>${cfg.horarios
				.map((h, k) => `<li${k === momentoBrasilia(agora).semana ? ' class="hj"' : ""}><span>${DIAS[k]}</span><span>${h ? `${h.abre} às ${h.fecha}` : "Fechado"}</span></li>`)
				.join("")}</ul></details>`
		: "";

	return `<!DOCTYPE html>
<html lang="pt-BR"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(d.nome)} · Cardápio</title>
<meta name="description" content="Cardápio de ${esc(d.nome)}: preços, fotos e promoções.">
<meta property="og:title" content="${esc(d.nome)} · Cardápio">
${d.logo ? `<meta property="og:image" content="/api/publico/cardapio/${esc(d.slug)}/logo"><link rel="icon" href="/api/publico/cardapio/${esc(d.slug)}/logo">` : ""}
<meta name="theme-color" content="${cfg.cor}">
<style>
:root{--c:${cfg.cor}}*{box-sizing:border-box}body{margin:0;font:15px/1.4 system-ui,-apple-system,"Segoe UI",Roboto,sans-serif;background:#f6f7f9;color:#1e293b}
header{background:#fff;padding:18px 16px 12px;text-align:center;border-bottom:1px solid #e2e8f0}
header img{width:84px;height:84px;object-fit:contain;border-radius:18px;background:#fff}
h1{margin:6px 0 2px;font-size:22px}.sub{color:#64748b;font-size:13px}
.st{display:inline-block;margin-top:8px;padding:3px 10px;border-radius:99px;font-size:12px;font-weight:600}.ab{background:#dcfce7;color:#166534}.fe{background:#fee2e2;color:#991b1b}
.aviso{margin:10px auto 0;max-width:640px;background:#fef9c3;border-radius:10px;padding:8px 12px;font-size:13px}
.hor{max-width:640px;margin:8px auto 0;font-size:13px;text-align:left}.hor summary{cursor:pointer;color:#475569;text-align:center}.hor ul{list-style:none;padding:0;margin:6px 0}.hor li{display:flex;justify-content:space-between;padding:2px 8px}.hor li.hj{font-weight:700;color:var(--c)}
.contato{margin-top:8px;display:flex;gap:8px;justify-content:center;flex-wrap:wrap}.contato a{color:var(--c);font-weight:600;font-size:13px;text-decoration:none}
nav{position:sticky;top:0;z-index:5;background:#fff;border-bottom:1px solid #e2e8f0;overflow-x:auto;white-space:nowrap;padding:8px 10px;text-align:center}
nav a{display:inline-block;padding:6px 12px;margin-right:4px;border-radius:99px;background:#f1f5f9;color:#334155;text-decoration:none;font-size:13px;font-weight:600}
main{max-width:640px;margin:0 auto;padding:8px 12px 40px}h2{font-size:17px;margin:18px 4px 8px;scroll-margin-top:56px}
.promos{background:#ecfdf5;color:#065f46;border-radius:10px;padding:8px 12px;margin-top:10px;font-size:13px}
.item{display:flex;gap:12px;background:#fff;border-radius:14px;padding:10px;margin-bottom:8px;box-shadow:0 1px 2px rgba(0,0,0,.05)}
.item img{width:92px;height:92px;object-fit:cover;border-radius:10px;flex:none;background:#f1f5f9}
.txt{flex:1;min-width:0;display:flex;flex-direction:column}.txt h3{margin:0;font-size:15px}.txt p{margin:3px 0 0;color:#64748b;font-size:13px}
.tag{align-self:flex-start;margin-top:4px;background:#fef3c7;color:#92400e;border-radius:6px;padding:1px 6px;font-size:12px;font-weight:600}
.pr{margin-top:auto;padding-top:6px;display:flex;align-items:center;gap:8px}.pr b{font-size:16px}.pr s{color:#94a3b8;font-size:13px}.promo{color:#dc2626}.pr small{color:#64748b}
.pedir{margin-left:auto;background:var(--c);color:#fff;text-decoration:none;border-radius:99px;padding:5px 14px;font-size:13px;font-weight:600}
.fim{opacity:.55}.esg{background:#e2e8f0;border-radius:6px;padding:2px 8px;font-size:12px;font-weight:700;color:#475569}
.vazio{text-align:center;color:#94a3b8;padding:40px 0}
footer{text-align:center;font-size:12px;color:#94a3b8;padding:16px}footer a{color:#64748b}
</style></head><body>
<header>
${d.logo ? `<img src="/api/publico/cardapio/${esc(d.slug)}/logo" alt="">` : ""}
<h1>${esc(d.nome)}</h1>
${d.endereco ? `<div class="sub">${esc(d.endereco)}</div>` : ""}
${aberto === null ? "" : `<span class="st ${aberto ? "ab" : "fe"}">${aberto ? "Aberto agora" : "Fechado agora"}</span>`}
${horarios}
<div class="contato">${whats ? `<a href="${esc(whatsUrl("Olá! Vi o cardápio."))}" target="_blank" rel="noopener">WhatsApp</a>` : ""}${d.telefone && !whats ? `<a href="tel:${esc(soDig(d.telefone))}">Ligar</a>` : ""}${cfg.instagram ? `<a href="https://instagram.com/${esc(cfg.instagram.replace(/^@/, ""))}" target="_blank" rel="noopener">Instagram</a>` : ""}</div>
${cfg.aviso ? `<div class="aviso">${esc(cfg.aviso)}</div>` : ""}
</header>
${ordem.length > 1 ? `<nav>${ordem.map((c) => `<a href="#${ancora(c)}">${esc(c)}</a>`).join("")}</nav>` : ""}
<main>
${pag.length ? `<div class="promos">Promoção: ${pag.map(esc).join(" · ")}</div>` : ""}
${ordem.length ? ordem.map((c) => `<h2 id="${ancora(c)}">${esc(c)}</h2>${porCat.get(c)!.map(cartao).join("")}`).join("") : '<p class="vazio">O cardápio ainda está sendo montado.</p>'}
</main>
<footer>Preços sujeitos a alteração. · Feito com <a href="https://sigacerto.com.br/pdv" target="_blank" rel="noopener">PDV SigaExpress</a></footer>
</body></html>`;
}

/** Página simples quando o endereço não existe ou o cardápio está desligado. */
export const paginaIndisponivel = () =>
	`<!DOCTYPE html><html lang="pt-BR"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><title>Cardápio indisponível</title>
<style>body{font:16px system-ui,sans-serif;display:grid;place-items:center;min-height:90vh;color:#475569;text-align:center;padding:16px}</style></head>
<body><div><h1 style="font-size:20px">Cardápio indisponível</h1><p>Confira o endereço com a loja.</p></div></body></html>`;
