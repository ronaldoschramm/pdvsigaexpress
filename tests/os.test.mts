// Regras puras da Ordem de Serviço. Rodar: node tests/os.test.mts
import { dividirPagamentos, mensagemWhats, osItemSchema, podeFaturar, podeIrPara, ratear, totaisOs, type OsItem } from "../src/worker/lib/os.ts";

let falhas = 0;
const ok = (c: boolean, m: string) => { console.log(c ? "ok -" : "FALHOU:", m); if (!c) falhas++; };

const itens: OsItem[] = [
	{ tipo: "SERVICO", descricao: "Troca de tela", qtdMilesimos: 1000, precoCent: 8000, descontoCent: 0 },
	{ tipo: "PECA", productId: "p1", descricao: "Tela", qtdMilesimos: 2000, precoCent: 12500, descontoCent: 500 },
];
const t = totaisOs(itens, 1000);
ok(t.servicos === 8000 && t.pecas === 24500 && t.bruto === 33000 && t.total === 31500, "totais: serviços, peças (com desconto do item) e desconto geral");
ok(Math.abs(t.descontoPct - (1500 / 33000) * 100) < 1e-9, "percentual de desconto sobre o bruto");

ok(JSON.stringify(ratear(1000, [24500, 8000])) === JSON.stringify([754, 246]) && ratear(1000, [24500, 8000]).reduce((a, v) => a + v, 0) === 1000, "rateio do desconto sem perder centavo");
ok(JSON.stringify(ratear(1, [1, 1, 1])) === "[1,0,0]" && JSON.stringify(ratear(0, [5, 5])) === "[0,0]", "rateio de centavo e de zero");

const p = dividirPagamentos([{ forma: "DINHEIRO", valorCent: 30000, trocoCent: 2000 }, { forma: "PIX", valorCent: 5000, trocoCent: 0 }], [24000, 9000]);
ok(JSON.stringify(p) === JSON.stringify([[{ forma: "DINHEIRO", valorCent: 24000 }], [{ forma: "DINHEIRO", valorCent: 4000 }, { forma: "PIX", valorCent: 5000 }]]), "pagamentos divididos entre peças e mão de obra, sem o troco");
ok(dividirPagamentos([{ forma: "CREDITO", valorCent: 100, trocoCent: 0 }], [100])[0][0].valorCent === 100, "uma venda só recebe tudo");

ok(podeIrPara("ABERTA", "DIAGNOSTICO") && podeIrPara("APROVADA", "PRONTA") && !podeIrPara("ABERTA", "PRONTA") && !podeIrPara("ENTREGUE", "EXECUCAO"), "situações permitidas");
ok(podeFaturar("PRONTA") && podeFaturar("RECUSADA") && !podeFaturar("EXECUCAO") && !podeFaturar("ENTREGUE"), "entrega só pronta ou recusada");

ok(!osItemSchema.safeParse({ tipo: "PECA", descricao: "x", qtdMilesimos: 1000, precoCent: 100 }).success, "peça precisa de produto");
ok(!osItemSchema.safeParse({ tipo: "SERVICO", descricao: "x", qtdMilesimos: 1000, precoCent: 100, descontoCent: 200 }).success, "desconto maior que o item");

const os = { numero: 7, cliente_nome: "Maria Souza", objeto_tipo: "Celular", marca: "Apple", modelo: "iPhone 11", total_cent: 31500, orcamento_validade: "2026-12-20" };
const m = mensagemWhats("ORCAMENTO", os, "Assistência X", [{ descricao: "Troca de tela", valor: 8000 }]);
ok(/Olá, Maria!/.test(m) && /OS 7 \(Celular Apple iPhone 11\)/.test(m) && /Troca de tela: R\$\s?80,00/.test(m) && /315,00/.test(m) && /20\/12\/2026/.test(m), "mensagem do orçamento");
ok(/pronto para retirar/.test(mensagemWhats("PRONTA", os, "Assistência X")), "mensagem de pronto");

process.exitCode = falhas ? 1 : 0;
