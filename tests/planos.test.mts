import { contaDoMes, definirTabela, emiteNfce, mesBrasilia, mesclarTabela, planoDe, PLANOS_PADRAO, resumoPlano } from "../src/worker/lib/planos.ts";
let falhas = 0;
const ok = (c: boolean, m: string) => { console.log(c ? "ok -" : "FALHOU:", m); if (!c) falhas++; };
ok(planoDe("BASICO").precoCent === 900 && planoDe("BASICO").usuarios === 2 && planoDe("BASICO").nfceMes === 0, "Básico: R$ 9, 2 usuários, sem NFC-e");
ok(planoDe("ESSENCIAL").precoCent === 2900 && planoDe("ESSENCIAL").usuarios === 3 && planoDe("ESSENCIAL").nfceMes === 20, "Essencial: R$ 29, 3 usuários, 20 NFC-e");
ok(planoDe("PRATA").precoCent === 7900 && planoDe("PRATA").usuarios === 6 && planoDe("PRATA").nfceMes === 100, "Prata: R$ 79, 6 usuários, 100 NFC-e");
ok(planoDe("FREE").nfceMes === 0 && planoDe(null).precoCent === 900, "plano desconhecido vale como Básico");
ok(JSON.stringify(contaDoMes("ESSENCIAL", 20)) === JSON.stringify({ extras: 0, extrasCent: 0, totalCent: 2900 }), "Essencial com 20 notas: sem extra");
ok(contaDoMes("ESSENCIAL", 30).extras === 10 && contaDoMes("ESSENCIAL", 30).totalCent === 2900 + 690, "Essencial com 30 notas: 10 extras de R$ 0,69");
ok(contaDoMes("PRATA", 150).extrasCent === 50 * 69 && contaDoMes("PRATA", 150).totalCent === 7900 + 3450, "Prata com 150 notas: R$ 79 + R$ 34,50");
ok(!emiteNfce("BASICO", "PRODUCAO") && !emiteNfce("BASICO", "HOMOLOGACAO") && emiteNfce("BASICO", "SANDBOX") && emiteNfce("ESSENCIAL", "PRODUCAO"), "Básico só emite NFC-e fictícia (Treino)");
const m = mesBrasilia(new Date("2026-12-01T02:59:00Z"));
ok(m.mes === "2026-11" && m.de === "2026-11-01T03:00:00.000Z" && m.ate === "2026-12-01T03:00:00.000Z", "mês pelo horário de Brasília (23:59 de 30/11 ainda é novembro)");
ok(mesBrasilia(new Date("2026-12-31T12:00:00Z")).ate === "2027-01-01T03:00:00.000Z", "virada de ano");
// Tabela editada pela administração
const t = mesclarTabela({ planos: { PRATA: { precoCent: 8900, nfceMes: 150 } } as never, notaExtraCent: 59 });
ok(t.planos.PRATA.precoCent === 8900 && t.planos.PRATA.usuarios === 6 && t.planos.ESSENCIAL.precoCent === 2900, "configuração parcial completa com o padrão");
definirTabela(t);
ok(contaDoMes("PRATA", 160).extrasCent === 10 * 59 && planoDe("PRATA").nfceMes === 150, "conta do mês usa a franquia e a nota extra editadas");
definirTabela(mesclarTabela({ planos: { BASICO: { nfceMes: 5 } } as never }));
ok(emiteNfce("BASICO", "PRODUCAO"), "Básico com franquia > 0 passa a emitir NFC-e");
definirTabela(PLANOS_PADRAO);
// Plano Grátis: igual ao MEI, sem mensalidade e sem NFC-e
ok(planoDe("GRATIS").precoCent === 0 && planoDe("GRATIS").nfceMes === 0 && !emiteNfce("GRATIS", "PRODUCAO") && emiteNfce("GRATIS", "SANDBOX"), "Grátis: R$ 0, sem NFC-e (Treino liberado)");
ok(!emiteNfce("GRATIS", "PRODUCAO", 30), "Grátis ignora franquia especial");
const tg = mesclarTabela({ planos: { BASICO: { usuarios: 1 }, GRATIS: { precoCent: 500, nfceMes: 10 } } as never });
ok(tg.planos.GRATIS.usuarios === 1 && tg.planos.GRATIS.precoCent === 0 && tg.planos.GRATIS.nfceMes === 0, "Grátis acompanha os usuários do MEI; preço e NFC-e ficam em 0");
// Descrição: resumo automático; textos antigos com números são descartados
const td = mesclarTabela({ planos: { ESSENCIAL: { nfceMes: 40, descricao: "20 NFC-e por mês e cupom gerencial ilimitado." }, PRATA: { descricao: "Ideal para mercadinhos." } } as never });
ok(td.planos.ESSENCIAL.descricao === "" && td.planos.PRATA.descricao === "Ideal para mercadinhos." && td.planos.BASICO.descricao === "", "descrição antiga com números vira vazia; texto extra fica");
ok(resumoPlano(40) === "40 NFC-e por mês e cupom gerencial ilimitado." && /Não emite/.test(resumoPlano(0)), "resumo do plano com os números atuais");
process.exitCode = falhas ? 1 : 0;
