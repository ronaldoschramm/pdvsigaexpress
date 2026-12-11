// Suporte por plano: canais, SLA em horas úteis (seg-sex 8h-18h, Brasília) e token do assistente de IA.
import { assinarTokenChatbot, nivelSuporte, prazoSla, prazoTexto } from "../src/worker/lib/suporte.ts";
let falhas = 0;
const ok = (c: boolean, m: string) => { console.log(c ? "ok -" : "FALHOU:", m); if (!c) falhas++; };

// Canais pela mensalidade
const g = nivelSuporte(0), mei = nivelSuporte(1200), loja = nivelSuporte(2900), pro = nivelSuporte(6900);
ok(g.canais.join() === "PLATAFORMA" && g.slaHoras === 12, "Grátis: só plataforma, SLA 12 h");
ok(mei.canais.join() === "EMAIL,PLATAFORMA" && mei.slaHoras === 8, "R$ 12: e-mail e plataforma, SLA 8 h");
ok(nivelSuporte(2899).nivel === "EMAIL", "R$ 28,99 ainda sem assistente");
ok(loja.canais.includes("CHATBOT") && loja.canais.includes("EMAIL") && loja.canais.includes("PLATAFORMA") && loja.slaHoras === 6, "R$ 29: assistente, e-mail e plataforma, SLA 6 h");
ok(pro.nivel === "COMPLETO" && pro.slaHoras === 6, "acima de R$ 29: tudo, SLA 6 h");

// Prazo em horas úteis. Datas em Brasília = UTC−3: "10:00 BRT" = 13:00Z.
const br = (iso: string) => new Date(`${iso}-03:00`);
const iso = (d: Date) => new Date(d.getTime() - 3 * 3600e3).toISOString().slice(0, 16);
// 11/12/2026 é sexta-feira
ok(iso(prazoSla(br("2026-12-10T09:00"), 6)) === "2026-12-10T15:00", "quinta 9h + 6 h = quinta 15h");
ok(iso(prazoSla(br("2026-12-10T15:00"), 6)) === "2026-12-11T11:00", "quinta 15h + 6 h = sexta 11h (3 h na quinta, 3 h na sexta)");
ok(iso(prazoSla(br("2026-12-11T17:00"), 6)) === "2026-12-14T13:00", "sexta 17h + 6 h = segunda 13h");
ok(iso(prazoSla(br("2026-12-12T10:00"), 8)) === "2026-12-14T16:00", "sábado: conta a partir de segunda 8h");
ok(iso(prazoSla(br("2026-12-10T06:30"), 12)) === "2026-12-11T10:00", "antes das 8h: começa às 8h; 12 h = 10 h hoje + 2 h amanhã");
ok(iso(prazoSla(br("2026-12-10T20:00"), 6)) === "2026-12-11T14:00", "depois das 18h: começa no dia seguinte");
ok(iso(prazoSla(br("2026-12-10T12:00"), 6)) === "2026-12-10T18:00", "terminar exatamente às 18h");
ok(prazoTexto(br("2026-12-14T13:00")) === "seg. 14/12 às 13:00", "texto do prazo");

// Token: corpo + assinatura HMAC-SHA256 (o chatbot confere com o mesmo segredo)
const agora = Date.UTC(2026, 11, 11, 12);
const tok = await assinarTokenChatbot("segredo", { t: "loja1", l: "Mercadinho Zé", u: "Ana", p: "OPERADOR", n: "Loja", o: "https://pdv.exemplo.com" }, agora);
const [corpo, sig] = tok.split(".");
const dados = JSON.parse(Buffer.from(corpo, "base64url").toString("utf8"));
ok(dados.t === "loja1" && dados.l === "Mercadinho Zé" && dados.exp === agora / 1000 + 7200, "token leva a loja e vale 2 horas");
const chave = await crypto.subtle.importKey("raw", new TextEncoder().encode("segredo"), { name: "HMAC", hash: "SHA-256" }, false, ["verify"]);
ok(await crypto.subtle.verify("HMAC", chave, Buffer.from(sig, "base64url"), new TextEncoder().encode(corpo)), "assinatura confere com o segredo");
ok(!(await crypto.subtle.verify("HMAC", chave, Buffer.from(sig, "base64url"), new TextEncoder().encode(corpo + "x"))), "corpo alterado não confere");

if (falhas) { console.error(`${falhas} falha(s)`); process.exit(1); }
console.log("tudo certo");
