import { Hono } from "hono";
import { HTTPException } from "hono/http-exception";
import { z } from "zod";
import { cardapioCfgSchema, lerCfg, paginaCardapio, paginaIndisponivel, slugValido, sugerirSlug, type ItemCardapio } from "../lib/cardapio";
import { chaveLogoTela, chaveLogo } from "../lib/cupom";
import { uuid } from "../lib/crypto";
import { modulosDaLoja, requireModulo } from "../lib/modulos";
import { TenantDb } from "../lib/tenant-db";
import { requireGerente } from "../middleware/auth";
import type { AppEnv } from "../types";
import { carregarPromocoes } from "./promocoes";

/** Cardápio digital (adicional CARDAPIO), Fase 1: só para consultar. */

const FOTO_MAX_BYTES = 400 * 1024;
const chaveFoto = (tenantId: string, productId: string) => `${tenantId}/cardapio/${productId}`;

function tipoFoto(b: Uint8Array): string | null {
	if (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return "image/jpeg";
	if (b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47) return "image/png";
	if (b[0] === 0x52 && b[1] === 0x49 && b[2] === 0x46 && b[3] === 0x46 && b[8] === 0x57 && b[9] === 0x45 && b[10] === 0x42 && b[11] === 0x50) return "image/webp";
	return null;
}

const COLS_ITEM = "id, descricao, preco_cent, categoria, descricao_cardapio, foto_versao, unidade, estoque_milesimos";

export const cardapioRoutes = new Hono<AppEnv>()
	.use("*", requireGerente)
	.use("*", requireModulo("CARDAPIO"))

	/** Configuração e produtos (para marcar o que aparece, categoria, descrição e foto). */
	.get("/", async (c) => {
		const tdb = c.get("tdb");
		const t = (await tdb.tenant<{ cardapio_slug: string | null; cardapio_ativo: number; cardapio_cfg: string | null; nome_fantasia: string | null; razao_social: string; logo_versao: string | null }>(
			"cardapio_slug, cardapio_ativo, cardapio_cfg, nome_fantasia, razao_social, logo_versao",
		))!;
		const produtos = await tdb.all<ItemCardapio & { cardapio: number; codigo: string | null; ean: string | null }>(
			`SELECT ${COLS_ITEM}, cardapio, codigo, ean FROM products WHERE tenant_id = ?1 AND ativo = 1 AND servico = 0 ORDER BY descricao`,
		);
		let sugestao = sugerirSlug(t.nome_fantasia || t.razao_social);
		if (!t.cardapio_slug) {
			const usado = await c.env.DB.prepare("SELECT 1 FROM tenants WHERE cardapio_slug = ?1").bind(sugestao).first();
			if (usado || !slugValido(sugestao)) sugestao = `${sugestao.slice(0, 33)}-${tdb.tenantId.slice(0, 4)}`;
		}
		return c.json({
			slug: t.cardapio_slug, sugestao, ativo: !!t.cardapio_ativo, cfg: lerCfg(t.cardapio_cfg), temLogo: !!t.logo_versao,
			produtos: produtos.map((p) => ({ ...p, cardapio: !!p.cardapio })),
		});
	})

	/** Liga/desliga, endereço e configuração. */
	.put("/", async (c) => {
		const b = z.object({ ativo: z.boolean(), slug: z.string().trim().toLowerCase(), cfg: cardapioCfgSchema }).parse(await c.req.json());
		if (!slugValido(b.slug)) throw new HTTPException(409, { message: "Endereço: de 3 a 40 letras minúsculas, números e hífen (ex.: lanchonete-do-ze)" });
		const tdb = c.get("tdb");
		const outra = await c.env.DB.prepare("SELECT id FROM tenants WHERE cardapio_slug = ?1 AND id <> ?2").bind(b.slug, tdb.tenantId).first();
		if (outra) throw new HTTPException(409, { message: "Este endereço já é de outra loja. Escolha outro." });
		await c.env.DB.prepare("UPDATE tenants SET cardapio_slug = ?2, cardapio_ativo = ?3, cardapio_cfg = ?4 WHERE id = ?1")
			.bind(tdb.tenantId, b.slug, b.ativo ? 1 : 0, JSON.stringify(b.cfg))
			.run();
		return c.json({ ok: true });
	})

	/** Produtos no cardápio: aparece, categoria e descrição curta (vários de uma vez). */
	.put("/produtos", async (c) => {
		const b = z
			.object({
				itens: z
					.array(z.object({ id: z.string().min(1).max(64), cardapio: z.boolean(), categoria: z.string().trim().max(40).nullish(), descricaoCardapio: z.string().trim().max(300).nullish() }))
					.min(1)
					.max(500),
			})
			.parse(await c.req.json());
		const tdb = c.get("tdb");
		await tdb.batch(
			b.itens.map((i) =>
				tdb.prepare("UPDATE products SET cardapio = ?3, categoria = ?4, descricao_cardapio = ?5 WHERE tenant_id = ?1 AND id = ?2", i.id, i.cardapio ? 1 : 0, i.categoria || null, i.descricaoCardapio || null),
			),
		);
		return c.json({ ok: true });
	})

	/** Foto do produto (JPEG, PNG ou WebP, já reduzida no aparelho). */
	.put("/produtos/:id/foto", async (c) => {
		const tdb = c.get("tdb");
		const id = c.req.param("id");
		const img = await c.req.arrayBuffer();
		if (!img.byteLength) throw new HTTPException(400, { message: "Envie a foto" });
		if (img.byteLength > FOTO_MAX_BYTES) throw new HTTPException(413, { message: "Foto maior que 400 KB" });
		const tipo = tipoFoto(new Uint8Array(img, 0, Math.min(12, img.byteLength)));
		if (!tipo) throw new HTTPException(415, { message: "A foto deve ser JPEG, PNG ou WebP" });
		if (!(await tdb.first("SELECT 1 FROM products WHERE tenant_id = ?1 AND id = ?2", id))) throw new HTTPException(404, { message: "Produto não encontrado" });
		await c.env.FILES.put(chaveFoto(tdb.tenantId, id), img, { httpMetadata: { contentType: tipo } });
		const versao = uuid().slice(0, 8);
		await tdb.run("UPDATE products SET foto_versao = ?3 WHERE tenant_id = ?1 AND id = ?2", id, versao);
		return c.json({ ok: true, versao });
	})

	.delete("/produtos/:id/foto", async (c) => {
		const tdb = c.get("tdb");
		const id = c.req.param("id");
		await c.env.FILES.delete(chaveFoto(tdb.tenantId, id));
		await tdb.run("UPDATE products SET foto_versao = NULL WHERE tenant_id = ?1 AND id = ?2", id);
		return c.json({ ok: true });
	})

	/** Foto para a própria tela de configuração (com sessão). */
	.get("/produtos/:id/foto", async (c) => {
		const o = await c.env.FILES.get(chaveFoto(c.get("tdb").tenantId, c.req.param("id")));
		if (!o) throw new HTTPException(404, { message: "Sem foto" });
		return new Response(o.body, { headers: { "Content-Type": o.httpMetadata?.contentType ?? "image/jpeg", "Cache-Control": "private, max-age=31536000, immutable" } });
	});

/** Loja do endereço, se o cardápio estiver ligado e o adicional liberado. */
async function lojaDoSlug(db: D1Database, slug: string) {
	if (!slugValido(slug)) return null;
	const t = await db
		.prepare(
			`SELECT id, nome_fantasia, razao_social, telefone, logradouro, numero, bairro, municipio, uf, logo_versao, cardapio_cfg
			   FROM tenants WHERE cardapio_slug = ?1 AND cardapio_ativo = 1 AND ativo = 1`,
		)
		.bind(slug)
		.first<{ id: string; nome_fantasia: string | null; razao_social: string; telefone: string | null; logradouro: string | null; numero: string | null; bairro: string | null; municipio: string | null; uf: string | null; logo_versao: string | null; cardapio_cfg: string | null }>();
	if (!t || !(await modulosDaLoja(db, t.id)).includes("CARDAPIO")) return null;
	return t;
}

/** Rotas públicas (sem login), montadas em /api/publico/cardapio. */
export const cardapioPublicoRoutes = new Hono<AppEnv>()
	.get("/:slug/foto/:id", async (c) => {
		const t = await lojaDoSlug(c.env.DB, c.req.param("slug"));
		if (!t) return c.notFound();
		const o = await c.env.FILES.get(chaveFoto(t.id, c.req.param("id")));
		if (!o) return c.notFound();
		return new Response(o.body, { headers: { "Content-Type": o.httpMetadata?.contentType ?? "image/jpeg", "Cache-Control": "public, max-age=31536000, immutable" } });
	})
	.get("/:slug/logo", async (c) => {
		const t = await lojaDoSlug(c.env.DB, c.req.param("slug"));
		if (!t) return c.notFound();
		const o = (await c.env.FILES.get(chaveLogoTela(t.id))) ?? (await c.env.FILES.get(chaveLogo(t.id)));
		if (!o) return c.notFound();
		return new Response(o.body, { headers: { "Content-Type": o.httpMetadata?.contentType ?? "image/png", "Cache-Control": "public, max-age=3600" } });
	});

/** Página do cardápio: GET /c/<slug> (fora do /api, atendida antes dos arquivos do app). */
export async function servirCardapio(req: Request, env: Env): Promise<Response> {
	const slug = decodeURIComponent(new URL(req.url).pathname.replace(/^\/c\//, "").replace(/\/+$/, "")).toLowerCase();
	const t = await lojaDoSlug(env.DB, slug);
	const html = (corpo: string, status: number, cache: string) =>
		new Response(corpo, { status, headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": cache, "X-Content-Type-Options": "nosniff" } });
	if (!t) return html(paginaIndisponivel(), 404, "no-store");
	const tdb = new TenantDb(env.DB, t.id);
	const [itens, promocoes] = await Promise.all([
		tdb.all<ItemCardapio>(`SELECT ${COLS_ITEM} FROM products WHERE tenant_id = ?1 AND ativo = 1 AND servico = 0 AND cardapio = 1 ORDER BY descricao`),
		carregarPromocoes(tdb),
	]);
	const endereco = [t.logradouro && `${t.logradouro}${t.numero ? `, ${t.numero}` : ""}`, t.bairro, t.municipio && `${t.municipio}${t.uf ? `/${t.uf}` : ""}`].filter(Boolean).join(" · ");
	const corpo = paginaCardapio({
		slug, nome: t.nome_fantasia || t.razao_social, logo: !!t.logo_versao, telefone: t.telefone, endereco: endereco || null, cfg: lerCfg(t.cardapio_cfg), itens, promocoes,
	});
	// cache curto: preço e esgotado mudam ao longo do dia
	return html(corpo, 200, "public, max-age=60");
}
