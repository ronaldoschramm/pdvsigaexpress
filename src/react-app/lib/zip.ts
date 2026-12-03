/** ZIP mínimo (sem compressão, "store") montado no navegador. Suficiente para XMLs e CSVs. */

const TABELA = (() => {
	const t = new Uint32Array(256);
	for (let n = 0; n < 256; n++) {
		let c = n;
		for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
		t[n] = c >>> 0;
	}
	return t;
})();

export function crc32(b: Uint8Array) {
	let c = 0xffffffff;
	for (let i = 0; i < b.length; i++) c = TABELA[(c ^ b[i]) & 0xff] ^ (c >>> 8);
	return (c ^ 0xffffffff) >>> 0;
}

function dosDataHora(d: Date) {
	const hora = (d.getHours() << 11) | (d.getMinutes() << 5) | (d.getSeconds() >> 1);
	const data = ((d.getFullYear() - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate();
	return { hora, data };
}

export function criarZip(arquivos: { nome: string; conteudo: string | Uint8Array }[]): Blob {
	const enc = new TextEncoder();
	const { hora, data } = dosDataHora(new Date());
	const partes: Uint8Array[] = [];
	const central: Uint8Array[] = [];
	let offset = 0;
	for (const a of arquivos) {
		const nome = enc.encode(a.nome);
		const dados = typeof a.conteudo === "string" ? enc.encode(a.conteudo) : a.conteudo;
		const crc = crc32(dados);
		const local = new DataView(new ArrayBuffer(30));
		local.setUint32(0, 0x04034b50, true);
		local.setUint16(4, 20, true);
		local.setUint16(6, 0x0800, true); // nomes em UTF-8
		local.setUint16(8, 0, true); // store
		local.setUint16(10, hora, true);
		local.setUint16(12, data, true);
		local.setUint32(14, crc, true);
		local.setUint32(18, dados.length, true);
		local.setUint32(22, dados.length, true);
		local.setUint16(26, nome.length, true);
		partes.push(new Uint8Array(local.buffer), nome, dados);

		const cd = new DataView(new ArrayBuffer(46));
		cd.setUint32(0, 0x02014b50, true);
		cd.setUint16(4, 20, true);
		cd.setUint16(6, 20, true);
		cd.setUint16(8, 0x0800, true);
		cd.setUint16(10, 0, true);
		cd.setUint16(12, hora, true);
		cd.setUint16(14, data, true);
		cd.setUint32(16, crc, true);
		cd.setUint32(20, dados.length, true);
		cd.setUint32(24, dados.length, true);
		cd.setUint16(28, nome.length, true);
		cd.setUint32(42, offset, true);
		central.push(new Uint8Array(cd.buffer), nome);
		offset += 30 + nome.length + dados.length;
	}
	const tamCentral = central.reduce((s, p) => s + p.length, 0);
	const fim = new DataView(new ArrayBuffer(22));
	fim.setUint32(0, 0x06054b50, true);
	fim.setUint16(8, arquivos.length, true);
	fim.setUint16(10, arquivos.length, true);
	fim.setUint32(12, tamCentral, true);
	fim.setUint32(16, offset, true);
	return new Blob([...partes, ...central, new Uint8Array(fim.buffer)] as BlobPart[], { type: "application/zip" });
}
