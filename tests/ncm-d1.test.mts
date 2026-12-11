// Carga da tabela NCM no D1 local (getPlatformProxy). Rodar: node tests/ncm-d1.test.mts <caminho do ncm.json>
import { readFileSync } from "node:fs";
import { getPlatformProxy } from "wrangler";
import { gravarTabelaNcm, metaNcm, montarTabela } from "../src/worker/lib/ncm.ts";

const ok = (c: boolean, m: string) => (c ? console.log("ok  ", m) : (process.exitCode = 1, console.error("FALHA", m)));
const { env, dispose } = await getPlatformProxy<{ DB: D1Database }>();
const t = montarTabela(JSON.parse(readFileSync(process.argv[2], "utf8")), "2026-12-11");
let ini = Date.now();
const r1 = await gravarTabelaNcm(env.DB, t, "ARQUIVO", "teste");
ok(r1.total === t.itens.length, `1ª carga: ${r1.total} códigos em ${Date.now() - ini} ms`);
const lote1 = (await metaNcm(env.DB))!.lote;
ini = Date.now();
const r2 = await gravarTabelaNcm(env.DB, t, "SISCOMEX", "teste");
const meta = (await metaNcm(env.DB))!;
ok(r2.anterior === r1.total && meta.lote !== lote1, `2ª carga troca o lote (${Date.now() - ini} ms)`);
const n = await env.DB.prepare("SELECT COUNT(*) AS n, COUNT(DISTINCT lote) AS lotes FROM ncm").first<{ n: number; lotes: number }>();
ok(n!.n === t.itens.length && n!.lotes === 1, `só o lote vigente fica (${n!.n} linhas, ${n!.lotes} lote)`);
await dispose();
