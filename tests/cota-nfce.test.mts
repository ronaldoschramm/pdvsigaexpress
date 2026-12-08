// Cota de NFC-e (franquia + notas avulsas) contra um SQLite em memória com as tabelas reais.
import { DatabaseSync } from "node:sqlite";
import { readFileSync } from "node:fs";
import { registerHooks } from "node:module";

// os módulos do worker importam sem extensão (padrão do bundler): completa ".ts" para o Node
registerHooks({
	resolve(spec, ctx, next) {
		try {
			return next(spec, ctx);
		} catch (e) {
			if (spec.startsWith(".")) return next(`${spec}.ts`, ctx);
			throw e;
		}
	},
});
const { ativarLote, consumirNota, cotaNfce, lerRefPacote, refPacote } = await import("../src/worker/lib/cota-nfce.ts");

let falhas = 0;
const ok = (c: unknown, m: string) => {
	if (!c) { falhas++; console.error("FALHOU:", m); } else console.log("ok -", m);
};

const sq = new DatabaseSync(":memory:");
sq.exec(`CREATE TABLE fiscal_docs (id TEXT PRIMARY KEY, tenant_id TEXT, sale_id TEXT, status TEXT, ambiente TEXT, autorizado_em TEXT,
	criado_em TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')))`);
// NF-e (adicional de notas): soma na mesma franquia pela visão notas_fiscais (migrations/0025)
sq.exec(`CREATE TABLE nfe_docs (id TEXT PRIMARY KEY, tenant_id TEXT, status TEXT, ambiente TEXT, autorizado_em TEXT, credito_id TEXT,
	criado_em TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')))`);
sq.exec(`CREATE TABLE tenants (id TEXT PRIMARY KEY, plano TEXT, nfce_mes_custom INTEGER); INSERT INTO tenants VALUES ('loja1', 'ESSENCIAL', NULL)`);
const mig = readFileSync(new URL("../migrations/0019_nfce_creditos.sql", import.meta.url), "utf8");
sq.exec(mig);
{
	sq.exec(`CREATE TABLE nfse_docs (id TEXT PRIMARY KEY, tenant_id TEXT, status TEXT, ambiente TEXT, autorizado_em TEXT, credito_id TEXT, criado_em TEXT)`);
	const m27 = readFileSync(new URL("../migrations/0027_nfse.sql", import.meta.url), "utf8");
	sq.exec(m27.slice(m27.indexOf("CREATE VIEW")));
}

// D1 mínimo sobre node:sqlite
const stmt = (sql: string, args: unknown[] = []) => ({
	bind: (...a: unknown[]) => stmt(sql, a),
	first: async () => (sq.prepare(sql).get(...(args as never[])) ?? null),
	all: async () => ({ results: sq.prepare(sql).all(...(args as never[])) }),
	run: async () => ({ meta: { changes: Number(sq.prepare(sql).run(...(args as never[])).changes) } }),
});
const db = { prepare: (sql: string) => stmt(sql) } as unknown as D1Database;

const T = "loja1";
const agora = new Date().toISOString();
const doc = (id: string, extra = "") =>
	sq.exec(`INSERT INTO fiscal_docs (id, tenant_id, sale_id, status, ambiente, autorizado_em${extra ? ", credito_id" : ""}) VALUES ('${id}', '${T}', 's', 'AUTORIZADA', 'PRODUCAO', '${agora}'${extra ? `, '${extra}'` : ""})`);
const lote = (id: string, qtd: number, status: string, expira: string | null, dias = 90) =>
	sq.exec(`INSERT INTO nfce_creditos (id, tenant_id, origem, quantidade, status, validade_dias, expira_em) VALUES ('${id}', '${T}', 'COMPRA', ${qtd}, '${status}', ${dias}, ${expira ? `'${expira}'` : "NULL"})`);

// Essencial: franquia 20
for (let i = 1; i <= 19; i++) doc(`d${i}`);
sq.exec(`INSERT INTO fiscal_docs (id, tenant_id, sale_id, status, ambiente, autorizado_em) VALUES ('h1', '${T}', 's', 'AUTORIZADA', 'HOMOLOGACAO', '${agora}')`);
let c = await cotaNfce(db, T);
ok(c.franquia === 20 && c.usadas === 19 && c.disponivel === 1, "19 de 20 usadas (homologação não conta)");
ok((await consumirNota(db, T, "d20")) === null, "20ª nota sai da franquia");
// A 20ª é uma NF-e: soma com as NFC-e na mesma franquia
sq.exec(`INSERT INTO nfe_docs (id, tenant_id, status, ambiente, autorizado_em) VALUES ('d20', '${T}', 'AUTORIZADA', 'PRODUCAO', '${agora}')`);
c = await cotaNfce(db, T);
ok(c.usadas === 20 && c.disponivel === 0 && c.saldo === 0, "19 NFC-e + 1 NF-e esgotam a franquia de 20");

const daqui = (dias: number) => new Date(Date.now() + dias * 864e5).toISOString();
lote("velho", 5, "ATIVO", daqui(-1));
lote("espera", 5, "AGUARDANDO_PAGAMENTO", null);
c = await cotaNfce(db, T);
ok(c.disponivel === 0, "lote vencido e lote não pago não contam");

ok(await ativarLote(db, T, "espera"), "pagamento libera o lote");
ok(!(await ativarLote(db, T, "espera")), "liberar de novo não faz nada");
const ativo = sq.prepare("SELECT status, expira_em FROM nfce_creditos WHERE id = 'espera'").get() as { status: string; expira_em: string };
ok(ativo.status === "ATIVO" && ativo.expira_em > daqui(89) && ativo.expira_em < daqui(91), "lote vale 90 dias a partir da liberação");
lote("cedo", 2, "ATIVO", daqui(10));
c = await cotaNfce(db, T);
ok(c.saldo === 7 && c.disponivel === 7 && c.venceEm === (sq.prepare("SELECT expira_em FROM nfce_creditos WHERE id='cedo'").get() as { expira_em: string }).expira_em, "saldo 7, vence primeiro o lote de 10 dias");

ok((await consumirNota(db, T, "a1")) === "cedo", "gasta primeiro o lote que vence antes");
doc("a1", "cedo");
ok((await consumirNota(db, T, "a2")) === "cedo", "2ª avulsa do mesmo lote");
doc("a2", "cedo");
ok((await consumirNota(db, T, "a3")) === "espera", "lote acabou: passa para o próximo");
doc("a3", "espera");
c = await cotaNfce(db, T);
ok(c.usadas === 20 && c.saldo === 4 && c.disponivel === 4, "notas avulsas não comem a franquia (20 usadas, 4 avulsas)");

// mês seguinte: franquia volta, avulsas continuam
sq.exec(`UPDATE fiscal_docs SET autorizado_em = '2000-01-15T12:00:00.000Z'; UPDATE nfe_docs SET autorizado_em = '2000-01-15T12:00:00.000Z'`);
c = await cotaNfce(db, T);
ok(c.usadas === 0 && c.saldo === 4 && c.disponivel === 24, "virou o mês: franquia de 20 volta e as 4 avulsas continuam");
ok((await consumirNota(db, T, "n1")) === null, "com franquia, não gasta avulsa");

sq.exec("UPDATE tenants SET nfce_mes_custom = 2");
c = await cotaNfce(db, T);
ok(c.franquia === 2 && c.usadas === 0 && c.disponivel === 6, "franquia personalizada da loja (2) no lugar da do plano");
sq.exec("UPDATE tenants SET nfce_mes_custom = NULL");

const ref = refPacote("t-1", "l-2");
ok(lerRefPacote(ref)?.tenantId === "t-1" && lerRefPacote(ref)?.loteId === "l-2" && !lerRefPacote("t-1") && !lerRefPacote(null), "referência do pacote no Asaas");

process.exitCode = falhas ? 1 : 0;
