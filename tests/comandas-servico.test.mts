// Taxa de serviço, dividir a conta e repasse aos garçons (contas puras).
import { emAberto, partes, repartir, servicoDe } from "../src/worker/lib/comandas.ts";
let falhas = 0;
const ok = (c: boolean, m: string) => { console.log(c ? "ok -" : "FALHOU:", m); if (!c) falhas++; };
ok(servicoDe(10000, 1000) === 1000 && servicoDe(3355, 1000) === 336 && servicoDe(5000, null) === 0 && servicoDe(0, 1000) === 0, "10% de serviço (arredonda o centavo)");
ok(JSON.stringify(partes(10000, 3)) === "[3334,3333,3333]" && partes(10000, 3).reduce((a, v) => a + v, 0) === 10000, "R$ 100 por 3: 33,34 + 33,33 + 33,33");
ok(JSON.stringify(partes(5000, 1)) === "[5000]" && JSON.stringify(partes(5000, 0)) === "[5000]", "uma pessoa: o total");
const r = repartir(1001, new Map([["ana", 6000], ["bia", 4000]]));
ok(r.get("ana") === 601 && r.get("bia") === 400, "repasse proporcional: 60/40 de R$ 10,01 (o centavo vai para quem vendeu mais)");
ok(repartir(0, new Map([["ana", 1]])).size === 0 && repartir(100, new Map()).size === 0, "sem taxa ou sem itens: nada a repartir");
ok(emAberto({ qtd_milesimos: 2000, pago_milesimos: 500 }) === 1500 && emAberto({ qtd_milesimos: 1000, pago_milesimos: 1500 }) === 0 && emAberto({ qtd_milesimos: 1000 }) === 1000, "quanto falta pagar do item");
if (falhas) { console.log(`${falhas} falha(s)`); process.exit(1); }
console.log("todos os testes passaram");
