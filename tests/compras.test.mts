// Regras puras do adicional Compras. Rodar: node tests/compras.test.mts
import { cnpjValido, lerBrasilApi, lerCnpjWs, conferir, custoMedio, custosComFrete, emEmbalagens, margemAtualBp, mensagemPedido, precoPelaMargem, precoSugerido, quantidadeSugerida } from "../src/worker/lib/compras.ts";

let falhas = 0;
const ok = (c: boolean, m: string) => { console.log(c ? "ok -" : "FALHOU:", m); if (!c) falhas++; };

// custo médio: 10 un a R$ 5,00 + 30 un a R$ 7,00 = R$ 6,50
ok(custoMedio(10_000, 500, 30_000, 700) === 650, "custo médio ponderado");
ok(custoMedio(0, 500, 5_000, 700) === 700 && custoMedio(-2_000, 500, 5_000, 700) === 700 && custoMedio(10_000, null, 5_000, 700) === 700, "sem estoque positivo ou sem custo: vale o da compra");

// frete de R$ 10,00 rateado em itens de R$ 60 e R$ 40
const c = custosComFrete([{ totalCent: 6000, qtdMilesimos: 12_000 }, { totalCent: 4000, qtdMilesimos: 4_000 }], 1000);
ok(c[0] === 550 && c[1] === 1100, `frete rateado no custo unitário (${c})`);
ok(JSON.stringify(custosComFrete([{ totalCent: 1000, qtdMilesimos: 2_000 }], 0)) === "[500]", "sem frete");

ok(precoPelaMargem(650, 5000) === 980, "preço pela margem de 50%, arredondado para cima em 10 centavos");
ok(precoSugerido(650, 5000, 900) === 980 && precoSugerido(650, 5000, 1000) === null, "só sugere quando o preço atual ficou abaixo da margem");
ok(margemAtualBp(1000, 650) === 5385 && margemAtualBp(1000, null) === null, "margem atual");

// vendeu 60 un em 60 dias (1/dia); cobrir 30 dias + mínimo 5 − estoque 8 − pedido 4 = 23
const s = quantidadeSugerida({ vendidoMilesimos: 60_000, diasBase: 60, cobertura: 30, minimoMilesimos: 5_000, estoqueMilesimos: 8_000, pendenteMilesimos: 4_000, inteiro: true });
ok(s.qtd === 23_000 && s.diasRestantes === 8, `quantidade sugerida (${s.qtd}) e dias de estoque`);
ok(quantidadeSugerida({ vendidoMilesimos: 0, diasBase: 60, cobertura: 30, minimoMilesimos: null, estoqueMilesimos: 3_000, pendenteMilesimos: 0, inteiro: true }).qtd === 0, "sem venda e sem mínimo: não sugere");
ok(quantidadeSugerida({ vendidoMilesimos: 1_500, diasBase: 30, cobertura: 30, minimoMilesimos: null, estoqueMilesimos: 0, pendenteMilesimos: 0, inteiro: false }).qtd === 1_500, "quilo não arredonda para unidade");
ok(emEmbalagens(23_000, 12) === 24_000 && emEmbalagens(23_000, 1) === 23_000, "fecha em caixas do fornecedor");

const d = conferir(
	[{ productId: "a", descricao: "Água", pendente: 12_000, custoCent: 150 }, { productId: "b", descricao: "Suco", pendente: 6_000, custoCent: 400 }, { productId: "c", descricao: "Chá", pendente: 2_000, custoCent: 300 }],
	[{ productId: "a", descricao: "Água", qtdMilesimos: 12_000, custoCent: 150 }, { productId: "b", descricao: "Suco", qtdMilesimos: 4_000, custoCent: 450 }, { productId: "x", descricao: "Bala", qtdMilesimos: 1_000, custoCent: 10 }],
);
ok(d.length === 3 && d.some((v) => v.productId === "b" && v.recebido === 4_000 && v.custoNota === 450) && d.some((v) => v.productId === "c" && v.recebido === 0) && d.some((v) => v.productId === "x" && v.pedido === 0), "conferência: faltou, preço diferente e item fora do pedido");

const m = mensagemPedido({ numero: 3, previsao: "2026-12-20", condicao: "28 dias" }, [{ descricao: "Água 500ml", qtdMilesimos: 24_000, fator: 12, codigoFornecedor: "A1", custoCent: 150 }], { nome: "Loja X" }, true);
ok(/pedido de compra nº 3/.test(m) && /2 cx c\/ 12 × Água 500ml \(cód\. A1\) — R\$\s?18,00\/cx/.test(m) && /20\/12\/2026/.test(m) && /28 dias/.test(m), "mensagem do pedido para o WhatsApp");
ok(!/R\$/.test(mensagemPedido({ numero: 1 }, [{ descricao: "X", qtdMilesimos: 2_000, fator: 1, custoCent: 100 }], { nome: "L" }, false)), "pedido sem preços quando escolhido");

ok(cnpjValido("00.000.000/0001-91") && cnpjValido("11222333000181") && !cnpjValido("11222333000182") && !cnpjValido("11111111111111") && !cnpjValido("123"), "validação do CNPJ");
const b = lerBrasilApi({ razao_social: "DISTRIBUIDORA X LTDA", nome_fantasia: "", descricao_situacao_cadastral: "ATIVA", ddd_telefone_1: "1133334444", email: "Compras@X.com.br", logradouro: "RUA A", numero: "10", bairro: "CENTRO", municipio: "SAO PAULO", uf: "SP" });
ok(b?.razaoSocial === "DISTRIBUIDORA X LTDA" && b.nomeFantasia === null && b.telefone === "1133334444" && b.email === "compras@x.com.br" && b.endereco === "RUA A, 10, CENTRO", "leitura da BrasilAPI");
const w = lerCnpjWs({ razao_social: "Y SA", estabelecimento: { nome_fantasia: "Y", situacao_cadastral: "Baixada", ddd1: "21", telefone1: "22223333", cidade: { nome: "Rio" }, estado: { sigla: "RJ" } } });
ok(w?.nomeFantasia === "Y" && w.situacao === "BAIXADA" && w.telefone === "2122223333" && w.uf === "RJ", "leitura da fonte reserva");
ok(lerBrasilApi({}) === null && lerCnpjWs({ estabelecimento: {} }) === null, "resposta vazia não vira cadastro");

process.exitCode = falhas ? 1 : 0;
