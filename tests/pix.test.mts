import { brCodePix, crc16, normalizarChavePix } from "../src/react-app/lib/pix.ts";
let falhas = 0;
const ok = (c: boolean, m: string) => { console.log(c ? "ok -" : "FALHOU:", m); if (!c) falhas++; };

// Exemplo oficial do Manual de Padrões para Iniciação do Pix (BCB)
const oficial = "00020126580014br.gov.bcb.pix0136123e4567-e12b-12d1-a456-4266554400005204000053039865802BR5913Fulano de Tal6008BRASILIA62070503***63041D3D";
ok(brCodePix({ chave: "123e4567-e12b-12d1-a456-426655440000", nome: "Fulano de Tal", cidade: "BRASILIA" }) === oficial, "gera exatamente o exemplo do Banco Central");
ok(crc16("123456789") === "29B1", "CRC16-CCITT-FALSE confere com o vetor de teste");
const c = brCodePix({ chave: "loja@exemplo.com", nome: "Padaria São João & Filhos Ltda ME", cidade: "São José dos Pinhais", valorCent: 2890, txid: "PDV123" });
ok(c.includes("540528.90"), "valor com ponto e 2 casas");
ok(c.includes("5925Padaria Sao Joao Filhos L") && c.includes("6015Sao Jose dos Pi"), "nome (25) e cidade (15) sem acento e cortados");
ok(crc16(c.slice(0, -4)) === c.slice(-4), "CRC final confere");
ok(normalizarChavePix("123.456.789-09")?.tipo === "CPF", "CPF com máscara");
ok(normalizarChavePix("(41) 99999-8888")?.chave === "+5541999998888", "celular vira +55");
ok(normalizarChavePix("11.222.333/0001-81")?.chave === "11222333000181", "CNPJ só dígitos");
ok(normalizarChavePix("Loja@Exemplo.COM")?.chave === "loja@exemplo.com", "e-mail minúsculo");
ok(normalizarChavePix("abc") === null, "lixo recusado");
process.exitCode = falhas ? 1 : 0;
