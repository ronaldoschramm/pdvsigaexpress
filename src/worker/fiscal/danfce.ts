/**
 * Dados do DANFCE que só existem no XML autorizado (grupo infNFeSupl):
 * qrCode (conteúdo do QR Code) e urlChave (endereço de consulta pela chave de acesso).
 */
export function dadosQrDoXml(xml: string | undefined | null): { qrCode: string | null; urlChave: string | null } {
	if (!xml) return { qrCode: null, urlChave: null };
	const tag = (nome: string) => {
		const ini = xml.indexOf(`<${nome}>`);
		if (ini < 0) return null;
		const fim = xml.indexOf(`</${nome}>`, ini);
		if (fim < 0) return null;
		let v = xml.slice(ini + nome.length + 2, fim).trim();
		if (v.startsWith("<![CDATA[") && v.endsWith("]]>")) v = v.slice(9, -3).trim();
		else v = v.replace(/&amp;/g, "&");
		return v || null;
	};
	return { qrCode: tag("qrCode"), urlChave: tag("urlChave") };
}
