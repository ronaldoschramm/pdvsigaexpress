// Relatórios gerenciais: dívida mais antiga em aberto (FIFO), margem e liberação por plano.
import { diasDesde, dividaAberta, margemBp } from "../src/worker/lib/gerenciais.ts";
import { mesclarTabela } from "../src/worker/lib/planos.ts";
let falhas = 0;
const ok = (c: boolean, m: string) => { console.log(c ? "ok -" : "FALHOU:", m); if (!c) falhas++; };

const m = (tipo: string, valor_cent: number, dia: string) => ({ tipo, valor_cent, criado_em: `2026-${dia}T15:00:00.000Z` });
let d = dividaAberta([m("COMPRA", 5000, "10-01"), m("COMPRA", 3000, "10-15"), m("PAGAMENTO", -5000, "10-20"), m("COMPRA", 2000, "11-02")]);
ok(d.desde?.startsWith("2026-10-15") === true, "pagamento quita a compra mais antiga: em aberto desde 15/10");
ok(d.ultimaCompra?.startsWith("2026-11-02") === true && d.ultimoPagamento?.startsWith("2026-10-20") === true, "última compra e último pagamento");
d = dividaAberta([m("COMPRA", 5000, "10-01"), m("PAGAMENTO", -2000, "10-05")]);
ok(d.desde?.startsWith("2026-10-01") === true, "pagamento parcial: a primeira compra continua em aberto");
d = dividaAberta([m("PAGAMENTO", -5000, "10-20"), m("COMPRA", 5000, "10-01"), m("AJUSTE", 1500, "11-01")]);
ok(d.desde?.startsWith("2026-11-01") === true, "fora de ordem e ajuste positivo conta como dívida");
ok(dividaAberta([m("COMPRA", 1000, "10-01"), m("ESTORNO", -1000, "10-02")]).desde === null, "quitado: sem data");
ok(dividaAberta([]).desde === null, "sem movimento");

ok(diasDesde("2026-12-01T12:00:00.000Z", new Date("2026-12-11T13:00:00.000Z")) === 10, "dias desde");
ok(diasDesde("2027-01-01T00:00:00.000Z", new Date("2026-12-11T13:00:00.000Z")) === 0 && diasDesde(null) === null, "futuro = 0, sem data = null");
ok(margemBp(10000, 6500) === 3500 && margemBp(0, 100) === null && margemBp(1000, 1500) === -5000, "margem em pontos-base");

// Plano: padrão pelo preço (R$ 29 ou mais), e a administração liga ou desliga em qualquer plano
let t = mesclarTabela(null);
ok(!t.planos.GRATIS.relatoriosGerenciais && !t.planos.BASICO.relatoriosGerenciais, "padrão: Grátis e plano abaixo de R$ 29 sem relatórios");
ok(!!t.planos.ESSENCIAL.relatoriosGerenciais && !!t.planos.COMPLETO.relatoriosGerenciais && !!t.planos.PRATA.relatoriosGerenciais, "padrão: R$ 29 ou mais com relatórios");
t = mesclarTabela({ planos: { GRATIS: { relatoriosGerenciais: true }, PRATA: { relatoriosGerenciais: false }, BASICO: { precoCent: 3500 } } } as never);
ok(!!t.planos.GRATIS.relatoriosGerenciais, "administração libera no Grátis");
ok(!t.planos.PRATA.relatoriosGerenciais, "administração desliga num plano de R$ 29 ou mais");
ok(!!t.planos.BASICO.relatoriosGerenciais, "sem marcação, segue o preço (BASICO a R$ 35)");

console.log(falhas ? `${falhas} falha(s)` : "tudo certo");
if (falhas) process.exit(1);
