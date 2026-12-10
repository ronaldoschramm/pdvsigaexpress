import { aplicarPromocoes, descontoPagamento, promocaoPagamento, validarPromocao, vigente, type Promocao } from "../src/worker/lib/promocoes.ts";
let falhas = 0;
const ok = (c: boolean, m: string) => { console.log(c ? "ok -" : "FALHOU:", m); if (!c) falhas++; };

const base = { ativo: true, inicio: null, fim: null, dias: null, horaIni: null, horaFim: null, produtos: [] as string[] };
const preco: Promocao = { ...base, id: "p1", nome: "Café", tipo: "PRECO", produtos: ["cafe"], precoCent: 890 };
const leve: Promocao = { ...base, id: "p2", nome: "Leve 3", tipo: "LEVE_PAGUE", produtos: ["refri"], leve: 3, pague: 2 };
const atacado: Promocao = { ...base, id: "p3", nome: "Atacado", tipo: "QUANTIDADE", produtos: ["agua"], faixas: [{ qtd: 6, precoCent: 180 }, { qtd: 12, precoCent: 150 }] };
const pix: Promocao = { ...base, id: "p4", nome: "5% Pix", tipo: "PAGAMENTO", pctBp: 500, formas: ["PIX", "DINHEIRO"] };
const quarta = new Date("2026-12-09T15:00:00Z"); // quarta, 12:00 em Brasília

const r1 = aplicarPromocoes([{ productId: "cafe", qtdMilesimos: 2000, precoCent: 1000 }], [preco], quarta);
ok(r1[0].descontoCent === 220 && r1[0].promocaoId === "p1", "preço promocional: 2 x (10,00 - 8,90) = 2,20");

const r2 = aplicarPromocoes([{ productId: "refri", qtdMilesimos: 7000, precoCent: 600 }], [leve], quarta);
ok(r2[0].descontoCent === 1200, "leve 3 pague 2 com 7 un.: 2 grátis = 12,00");
const r2b = aplicarPromocoes([{ productId: "refri", qtdMilesimos: 2000, precoCent: 600 }, { productId: "refri", qtdMilesimos: 1000, precoCent: 600 }], [leve], quarta);
ok(r2b[0].descontoCent + r2b[1].descontoCent === 600 && r2b[0].descontoCent === 400, "leve 3 pague 2 somando linhas separadas do mesmo produto, repartido");

const r3 = aplicarPromocoes([{ productId: "agua", qtdMilesimos: 5000, precoCent: 200 }], [atacado], quarta);
ok(r3[0].descontoCent === 0, "atacado: 5 un. não chega na faixa");
const r3b = aplicarPromocoes([{ productId: "agua", qtdMilesimos: 12000, precoCent: 200 }], [atacado], quarta);
ok(r3b[0].descontoCent === 600, "atacado: 12 un. pega a melhor faixa (1,50) = 6,00");

const preco2: Promocao = { ...preco, id: "p5", precoCent: 950 };
const r4 = aplicarPromocoes([{ productId: "cafe", qtdMilesimos: 1000, precoCent: 1000 }], [preco2, preco], quarta);
ok(r4[0].promocaoId === "p1" && r4[0].descontoCent === 110, "promoções não se somam: vale a de menor preço");

ok(aplicarPromocoes([{ productId: "cafe", qtdMilesimos: 1000, precoCent: 1000, fixo: true }], [preco], quarta)[0].descontoCent === 0, "item com preço fixo (orçamento) não recebe promoção");
ok(aplicarPromocoes([{ productId: "cafe", qtdMilesimos: 1000, precoCent: 1000, descontoCent: 950 }], [preco], quarta)[0].descontoCent === 49, "nunca zera o item (desconto manual + promoção)");

// Vigência
ok(!vigente({ ...preco, fim: "2026-12-08" }, quarta) && vigente({ ...preco, fim: "2026-12-09" }, quarta), "fim inclusive");
ok(!vigente({ ...preco, inicio: "2026-12-10" }, quarta), "antes do início");
ok(vigente({ ...preco, dias: [3] }, quarta) && !vigente({ ...preco, dias: [5, 6] }, quarta), "dia da semana (quarta = 3)");
ok(vigente({ ...preco, horaIni: "11:00", horaFim: "13:00" }, quarta) && !vigente({ ...preco, horaIni: "17:00", horaFim: "19:00" }, quarta), "horário (happy hour)");
ok(vigente({ ...preco, horaIni: "22:00", horaFim: "02:00" }, new Date("2026-12-10T04:30:00Z")), "horário que passa da meia-noite (01:30)");
ok(!vigente({ ...preco, ativo: false }, quarta), "desligada");
ok(vigente({ ...preco, fim: "2026-12-08" }, new Date("2026-12-09T02:30:00Z")) && !vigente({ ...preco, fim: "2026-12-08" }, new Date("2026-12-09T03:30:00Z")), "data pelo horário de Brasília (23:30 de 08/12 ainda vale; 00:30 de 09/12 não)");

// Pagamento
ok(promocaoPagamento([pix], ["PIX"], quarta)?.id === "p4" && promocaoPagamento([pix], ["PIX", "DINHEIRO"], quarta)?.id === "p4", "pagamento todo em Pix/dinheiro: vale");
ok(promocaoPagamento([pix], ["PIX", "CREDITO"], quarta) === null, "parte no crédito: não vale");
ok(descontoPagamento(pix, 10000) === 500 && descontoPagamento(pix, 1) === 0, "5% de 100,00 = 5,00");

// Validação
ok(validarPromocao({ ...leve, leve: 2, pague: 2 }) !== null && validarPromocao(leve) === null, "leve X > pague Y");
ok(validarPromocao({ ...preco, produtos: [] }) !== null, "precisa de produto");
ok(validarPromocao({ ...pix, formas: [] }) !== null && validarPromocao({ ...pix, pctBp: 6000 }) !== null, "pagamento precisa de forma e até 50%");
ok(validarPromocao({ ...preco, horaIni: "10:00", horaFim: null }) !== null, "horário pela metade");

if (falhas) { console.log(`${falhas} falha(s)`); process.exit(1); }
console.log("todos os testes passaram");
