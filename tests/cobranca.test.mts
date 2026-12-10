import { situacao, primeiroVencimento, proximoDia, somaDias, hojeBrasilia, tokenConfere } from "../src/worker/lib/cobranca.ts";
let falhas = 0;
const ok = (c: boolean, m: string) => { console.log(c ? "ok -" : "FALHOU:", m); if (!c) falhas++; };

const H = "2026-12-03";
ok(somaDias("2026-12-31", 1) === "2027-01-01" && somaDias("2026-02-28", 14) === "2026-03-14", "soma de dias vira mês e ano");
ok(hojeBrasilia(new Date("2026-12-04T02:30:00Z")) === "2026-12-03", "23h30 em Brasília ainda é o dia anterior ao UTC");

let s = situacao("ISENTA", null, "2026-01-01", H);
ok(s.estado === "ISENTA" && !s.bloqueado, "isenta nunca bloqueia, nem com atraso");
s = situacao("GRATIS", "2020-01-01", "2026-01-01", H);
ok(s.estado === "GRATIS" && !s.bloqueado, "Plano Grátis nunca bloqueia por cobrança");
s = situacao("TESTE", "2026-12-16", null, H);
ok(s.estado === "TESTE" && !s.bloqueado && s.diasTeste === 14, "teste: 14 dias contando hoje");
s = situacao("TESTE", "2026-12-03", null, H);
ok(s.estado === "TESTE" && s.diasTeste === 1, "último dia do teste ainda libera");
s = situacao("TESTE", "2026-12-02", null, H);
ok(s.estado === "TESTE_ACABOU" && s.bloqueado, "teste acabou sem assinar: bloqueia");
s = situacao("ASSINANTE", "2026-12-10", null, H);
ok(s.estado === "EM_DIA" && !s.bloqueado && s.diasTeste === 8, "assinou durante o teste: em dia, ainda mostra os dias de teste");
s = situacao("ASSINANTE", null, "2026-11-30", H);
ok(s.estado === "ATRASADA" && !s.bloqueado && s.bloqueiaEm === "2026-12-06", "venceu dia 30: carência de 5 dias, bloqueia no dia 06");
s = situacao("ASSINANTE", null, "2026-11-27", H);
ok(s.estado === "BLOQUEADA" && s.bloqueado, "8 dias de atraso: bloqueada");
ok(primeiroVencimento("2026-12-16", H) === "2026-12-17" && primeiroVencimento("2026-12-01", H) === H && primeiroVencimento(null, H) === H, "1º vencimento: dia seguinte ao teste, ou hoje");
ok(tokenConfere("abc123", "abc123") && !tokenConfere("abc124", "abc123") && !tokenConfere(undefined, "abc") && !tokenConfere("x", undefined), "token do webhook");
ok(proximoDia(10, "2026-12-03") === "2026-12-10" && proximoDia(10, "2026-12-10") === "2026-12-10" && proximoDia(10, "2026-12-17") === "2027-01-10" && proximoDia(5, "2027-12-20") === "2028-01-05", "próximo dia fixo (inclusive, vira mês e ano)");
ok(primeiroVencimento("2026-12-16", H, 10) === "2027-01-10" && primeiroVencimento("2026-12-01", H, 20) === "2026-12-20" && primeiroVencimento(null, H, 3) === "2026-12-03" && primeiroVencimento(null, H, 2) === "2027-01-02", "1º vencimento com dia fixo: primeiro dia fixo depois do teste");
process.exitCode = falhas ? 1 : 0;
