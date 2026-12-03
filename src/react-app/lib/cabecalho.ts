/** Topo do cupom: dados da loja emitente. Sem dependências (usado também nos testes). */

export const telefoneFmt = (t: string) => t.replace(/^(\d{2})(\d{4,5})(\d{4})$/, "($1) $2-$3");

type DadosEmitente = {
	razao_social: string; nome_fantasia: string | null; cnpj: string; uf: string; ie?: string | null; telefone?: string | null;
	logradouro?: string | null; numero?: string | null; complemento?: string | null; bairro?: string | null; municipio?: string | null; cep?: string | null;
};

/** Topo do cupom (fiscal e gerencial): nome, razão social, CNPJ/IE, endereço e telefone da loja. */
export function cabecalhoLoja(t: DadosEmitente) {
	const rua = [t.logradouro && [t.logradouro, t.numero || "S/N"].join(", "), t.complemento, t.bairro].filter(Boolean).join(" - ");
	const cep = t.cep?.replace(/\D/g, "").replace(/^(\d{5})(\d{3})$/, "$1-$2");
	const cidade = [t.municipio && `${t.municipio}/${t.uf}`, cep && `CEP ${cep}`].filter(Boolean).join(" - ");
	return {
		loja: t.nome_fantasia || t.razao_social,
		razao: t.razao_social,
		cnpj: t.cnpj,
		ie: t.ie || null,
		endereco: [rua, cidade].filter(Boolean),
		telefone: t.telefone ? telefoneFmt(t.telefone) : null,
	};
}

export type CabecalhoLoja = ReturnType<typeof cabecalhoLoja>;
