import { Hono } from "hono";
import { HTTPException } from "hono/http-exception";
import { ZodError } from "zod";
import { requireAuth } from "./middleware/auth";
import { authRoutes } from "./routes/auth";
import { fiscalProfileRoutes, productRoutes, tenantRoutes, userRoutes } from "./routes/cadastros";
import { salesRoutes } from "./routes/sales";
import type { AppEnv } from "./types";

export { TenantDO } from "./durable/tenant-do";

const app = new Hono<AppEnv>().basePath("/api");

app.onError((err, c) => {
	if (err instanceof ZodError) {
		return c.json({ erro: "Dados inválidos", detalhes: err.issues.map((i) => `${i.path.join(".")}: ${i.message}`) }, 400);
	}
	if (err instanceof HTTPException) return c.json({ erro: err.message }, err.status);
	console.error(err);
	return c.json({ erro: "Erro interno" }, 500);
});

app.get("/health", (c) => c.json({ ok: true }));
app.route("/auth", authRoutes);

// Tudo abaixo exige sessão e roda preso ao tenant da sessão.
app.use("/*", requireAuth);
app.route("/tenant", tenantRoutes);
app.route("/products", productRoutes);
app.route("/fiscal-profiles", fiscalProfileRoutes);
app.route("/users", userRoutes);
app.route("/sales", salesRoutes);

export default {
	fetch: app.fetch,

	/** Cron: reenvia vendas fiscais pendentes/processando de cada loja ao seu Durable Object. */
	async scheduled(_ctrl, env, ctx) {
		const { results } = await env.DB.prepare(
			`SELECT tenant_id, id FROM sales
			  WHERE status IN ('FISCAL_PENDENTE','FISCAL_PROCESSANDO')
			    AND criado_em > strftime('%Y-%m-%dT%H:%M:%fZ','now','-1 day')
			  LIMIT 50`,
		).all<{ tenant_id: string; id: string }>();
		for (const s of results) {
			const stub = env.TENANT.get(env.TENANT.idFromName(s.tenant_id));
			ctx.waitUntil(stub.emitir(s.tenant_id, s.id).catch((e) => console.error("cron emitir", s.id, e)));
		}
	},
} satisfies ExportedHandler<Env>;
