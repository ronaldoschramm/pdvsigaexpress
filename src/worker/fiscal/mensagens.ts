/** Tradução de rejeições da SEFAZ para linguagem de balcão. Crescer conforme aparecerem no piloto. */
const MAPA: Record<string, (item?: string) => string> = {
	"778": (i) => `O NCM do item ${i ?? "?"} não existe. Corrija o NCM no cadastro do produto.`,
	"539": () => "Esta numeração já foi usada. O sistema vai pular para o próximo número.",
	"204": () => "Esta nota já foi enviada antes. Consultando o resultado...",
	"225": () => "Dados da nota em formato inválido. Avise o suporte.",
	"999": () => "A SEFAZ está instável. Tente de novo em instantes ou finalize como gerencial.",
};

export function traduzirRejeicao(codigo: string, motivo: string): string {
	const item = /nItem:(\d+)/.exec(motivo)?.[1];
	return MAPA[codigo]?.(item) ?? `SEFAZ recusou (${codigo}): ${motivo}`;
}
