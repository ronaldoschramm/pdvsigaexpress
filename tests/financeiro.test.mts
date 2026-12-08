// Regras do adicional Financeiro. Rodar: node tests/financeiro.test.mts
import { diasEntre, encargos, etapaDeHoje, lerEtapas, linkWhatsapp, parcelar, situacaoTitulo, somaMeses, textoLembrete } from "../src/worker/lib/financeiro.ts";

let falhas = 0;
const ok = (c: boolean, m: string) => { console.log(c ? "ok -" : "FALHOU:", m); if (!c) falhas++; };

ok(somaMeses("2026-01-31", 1) === "2026-02-28" && somaMeses("2028-01-31", 1) === "2028-02-29", "fim de mês: 31/01 + 1 mês = último dia de fevereiro (e bissexto)");
ok(somaMeses("2026-11-15", 2) === "2027-01-15" && somaMeses("2026-03-10", -3) === "2025-12-10", "virada de ano para frente e para trás");
ok(diasEntre("2026-12-28", "2027-01-02") === 5, "dias entre datas atravessando o ano");

const p = parcelar(10000, 3, "2026-12-10");
ok(p.length === 3 && p.reduce((s, x) => s + x.valorCent, 0) === 10000 && p[0].valorCent === 3334 && p[1].valorCent === 3333, `100,00 em 3: centavo que sobra na 1ª (${p.map((x) => x.valorCent).join(" + ")})`);
ok(p.map((x) => x.vencimento).join(",") === "2026-12-10,2027-01-10,2027-02-10", "parcelas mensais no mesmo dia");
ok(parcelar(5000, 0, "2026-12-10").length === 1, "0 parcelas vira 1");

const e0 = encargos(10000, "2026-12-10", "2026-12-10", 2, 1);
ok(e0.totalCent === 10000 && e0.diasAtraso === 0, "em dia: sem multa nem juros");
const e = encargos(10000, "2026-12-10", "2026-12-25", 2, 1);
ok(e.diasAtraso === 15 && e.multaCent === 200 && e.jurosCent === 50 && e.totalCent === 10250, `15 dias de atraso: multa 2% + juros 1% ao mês pro rata (${JSON.stringify(e)})`);

ok(situacaoTitulo({ status: "ABERTO", vencimento: "2026-12-07" }, "2026-12-08") === "VENCIDO", "vencido");
ok(situacaoTitulo({ status: "ABERTO", vencimento: "2026-12-08" }, "2026-12-08") === "VENCE_HOJE", "vence hoje");
ok(situacaoTitulo({ status: "PAGO", vencimento: "2026-12-01" }, "2026-12-08") === "PAGO", "pago não fica vencido");

const etapas = lerEtapas("[1,-3,0,5,5,99,\"x\"]");
ok(JSON.stringify(etapas) === "[-3,0,1,5]", `régua: ordena, tira repetidos e inválidos (${JSON.stringify(etapas)})`);
ok(lerEtapas("lixo").length === 0 && lerEtapas(null).length === 0, "régua inválida vira vazia");
ok(etapaDeHoje("2026-12-11", "2026-12-08", etapas) === -3, "3 dias antes do vencimento");
ok(etapaDeHoje("2026-12-08", "2026-12-08", etapas) === 0, "no dia");
ok(etapaDeHoje("2026-12-03", "2026-12-08", etapas) === 5, "5 dias depois");
ok(etapaDeHoje("2026-12-10", "2026-12-08", etapas) === null, "2 dias antes: sem lembrete");

const antes = textoLembrete({ loja: "Loja Exemplo", cliente: "Maria", descricao: "Parcela 2/3", valorCent: 18990, vencimento: "2026-12-18", etapa: -3, link: "https://pag.exemplo/abc" });
ok(antes.assunto.includes("lembrete") && antes.texto.includes("R$") && antes.texto.includes("189,90") && antes.texto.includes("18/12/2026") && antes.texto.includes("https://pag.exemplo/abc"), "lembrete antes do vencimento com valor, data e link");
const depois = textoLembrete({ loja: "Loja Exemplo", cliente: "Maria", descricao: "Fiado", valorCent: 5000, vencimento: "2026-12-01", etapa: 1 });
ok(depois.assunto.includes("atraso") && depois.texto.includes("venceu") && !/\n\n\n/.test(depois.texto), "lembrete de atraso, sem linhas vazias repetidas");

ok(linkWhatsapp("(11) 98888-7777", "Olá, Maria! R$ 10,00") === "https://wa.me/5511988887777?text=Ol%C3%A1%2C%20Maria!%20R%24%2010%2C00", "WhatsApp: celular com DDD ganha o 55 e o texto vai codificado");
ok(linkWhatsapp("5511988887777", "x")?.startsWith("https://wa.me/5511988887777") && linkWhatsapp("011 3333-4444", "x")?.startsWith("https://wa.me/551133334444"), "WhatsApp: aceita já com 55 e com zero na frente do DDD");
ok(linkWhatsapp("98888-7777", "x") === null && linkWhatsapp(null, "x") === null, "WhatsApp: sem DDD ou vazio não gera link");

process.exitCode = falhas ? 1 : 0;
