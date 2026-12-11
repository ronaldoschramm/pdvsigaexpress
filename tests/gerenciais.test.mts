// Relatórios gerenciais: dívida mais antiga em aberto (FIFO), margem e liberação por plano.
import { classificarAbc, diasDesde, dividaAberta, idadeDaDivida, margemBp, parcelasEmAberto } from "../src/worker/lib/gerenciais.ts";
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

// Parcelas em aberto e idade da dívida
const ex = [m("COMPRA", 5000, "09-01"), m("COMPRA", 2000, "11-20"), m("PAGAMENTO", -4000, "12-01")];
ok(JSON.stringify(parcelasEmAberto(ex).map((p) => p.valor_cent)) === "[1000,2000]", "parcelas: resta 10 da primeira e 20 da segunda");
const hj = new Date("2026-12-11T15:00:00.000Z");
let f = idadeDaDivida(ex, 3000, hj);
ok(f.ate30 === 2000 && f.mais90 === 1000 && f.de31a60 === 0 && f.de61a90 === 0, "idade: 20 até 30 dias e 10 há mais de 90");
f = idadeDaDivida(ex, 3500, hj);
ok(f.ate30 === 2500 && f.mais90 === 1000, "saldo maior que o extrato: diferença na faixa recente");
f = idadeDaDivida(ex, 2500, hj);
ok(f.ate30 === 1500 && f.mais90 === 1000, "saldo menor que o extrato: tira da faixa recente");
f = idadeDaDivida([m("COMPRA", 900, "10-01")], 900, hj);
ok(f.de61a90 === 900, "compra de 71 dias: faixa 61 a 90");

// Curva ABC
const abc = classificarAbc([{ id: "x", receita: 100 }, { id: "a", receita: 7000 }, { id: "b", receita: 1500 }, { id: "c", receita: 1000 }, { id: "d", receita: 400 }]);
ok(abc.map((l) => l.id + l.classe).join() === "aA,bA,cB,dC,xC", `ABC: quem cruza 80% ainda é A (${abc.map((l) => l.id + l.classe).join()})`);
ok(abc[0].participacaoBp === 7000 && abc[1].acumuladoBp === 8500 && abc.at(-1)!.acumuladoBp === 10000, "participação e acumulado");
ok(classificarAbc([]).length === 0 && classificarAbc([{ receita: 0 }])[0].classe === "C", "sem faturamento");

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
