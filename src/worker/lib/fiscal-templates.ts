/**
 * Perfis fiscais prontos, copiados para cada loja nova.
 * Ponto de partida comum; o contador da loja deve revisar (ver ESCOPO.md, risco R4).
 */
export const PERFIS_SIMPLES = [
	{ nome: "Revenda — Simples Nacional", cfop: "5102", csosn_cst: "102", pis_cofins_cst: "49", padrao: 1 },
	{ nome: "Revenda com ST — Simples Nacional", cfop: "5405", csosn_cst: "500", pis_cofins_cst: "49", padrao: 0 },
	{ nome: "Produção própria — Simples Nacional", cfop: "5101", csosn_cst: "102", pis_cofins_cst: "49", padrao: 0 },
	{ nome: "Bebidas com ST — Simples Nacional", cfop: "5405", csosn_cst: "500", pis_cofins_cst: "04", padrao: 0 },
];

export const PERFIS_NORMAL = [
	{ nome: "Revenda tributada — Regime Normal", cfop: "5102", csosn_cst: "00", pis_cofins_cst: "01", padrao: 1 },
	{ nome: "Revenda com ST — Regime Normal", cfop: "5405", csosn_cst: "60", pis_cofins_cst: "01", padrao: 0 },
];
