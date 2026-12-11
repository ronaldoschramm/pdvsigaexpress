// Mensagem de cobrança do fiado: campos trocados e parágrafos sem dado removidos.
import { MODELO_COBRANCA_PADRAO, linkWhatsApp, montarMensagemCobranca } from "../src/react-app/lib/cobranca-fiado.ts";
let falhas = 0;
const ok = (c: boolean, m: string) => { console.log(c ? "ok -" : "FALHOU:", m); if (!c) falhas++; };

const base = { nome: "  Maria  da Silva ", loja: "Mercadinho Zé", saldo: "R$ 85,00" };

const p = montarMensagemCobranca(null, { ...base, chavePix: "12345678000190" });
ok(p.startsWith("Olá, Maria! Aqui é da Mercadinho Zé.") && p.includes("R$ 85,00"), "padrão com nome e saldo");
ok(p.includes("a chave é 12345678000190.") && p.endsWith("Obrigado!"), "padrão com a chave Pix");

const s = montarMensagemCobranca("", base);
ok(!s.includes("Pix") && !s.includes("{") && s.includes("\n\nQualquer dúvida"), "sem chave Pix o parágrafo do Pix some");
ok(montarMensagemCobranca("   ", base) === montarMensagemCobranca(MODELO_COBRANCA_PADRAO, base), "modelo em branco usa o padrão");

const m = montarMensagemCobranca("Oi {nome_completo}, deve {saldo} na {loja}.\r\n\r\nPix: {pix}\n\nFone {telefone_loja}", { ...base, pixCopiaECola: "000201ABC", telefoneLoja: "" });
ok(m === "Oi Maria  da Silva, deve R$ 85,00 na Mercadinho Zé.\n\nPix: 000201ABC", "campos personalizados, CRLF e telefone vazio");
ok(montarMensagemCobranca("{nome} {desconhecido}", base) === "Maria {desconhecido}", "campo desconhecido fica como está");

ok(linkWhatsApp("(11) 96602-1768", "a b&c") === "https://wa.me/5511966021768?text=a%20b%26c", "link do WhatsApp");

console.log(falhas ? `${falhas} falha(s)` : "tudo certo");
if (falhas) process.exit(1);
