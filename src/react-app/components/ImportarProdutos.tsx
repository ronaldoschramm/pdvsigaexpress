import { useState } from "react";
import { api, brl } from "../lib/api";
import { decodificar, interpretarPlanilha, lerCsv, MODELO_CSV, type ErroLinha, type LinhaProduto } from "../lib/planilha";

/** Linhas por envio (igual a IMPORT_LOTE no servidor). */
const LOTE = 20;

function baixarModelo() {
	const url = URL.createObjectURL(new Blob([MODELO_CSV], { type: "text/csv;charset=utf-8" }));
	const a = Object.assign(document.createElement("a"), { href: url, download: "modelo-produtos.csv" });
	a.click();
	URL.revokeObjectURL(url);
}

export default function ImportarProdutos({ onFechar, onImportado }: { onFechar: () => void; onImportado: () => void }) {
	const [arquivo, setArquivo] = useState("");
	const [lido, setLido] = useState<{ produtos: LinhaProduto[]; erros: ErroLinha[]; faltando: string[] } | null>(null);
	const [progresso, setProgresso] = useState<{ feitos: number; criados: number; atualizados: number; erros: ErroLinha[] } | null>(null);
	const [enviando, setEnviando] = useState(false);

	async function abrir(f: File | undefined) {
		setProgresso(null);
		if (!f) return;
		setArquivo(f.name);
		if (/\.xlsx?$/i.test(f.name)) {
			setLido({ produtos: [], erros: [], faltando: ["__xlsx"] });
			return;
		}
		setLido(interpretarPlanilha(lerCsv(decodificar(await f.arrayBuffer()))));
	}

	async function importar() {
		if (!lido) return;
		setEnviando(true);
		const p = { feitos: 0, criados: 0, atualizados: 0, erros: [] as ErroLinha[] };
		for (let i = 0; i < lido.produtos.length; i += LOTE) {
			const lote = lido.produtos.slice(i, i + LOTE);
			try {
				const r = await api<{ criados: number; atualizados: number; erros: { indice: number; erro: string }[] }>("/products/importar", {
					body: { itens: lote.map((p) => ({ ...p, linha: undefined })) },
				});
				p.criados += r.criados;
				p.atualizados += r.atualizados;
				for (const e of r.erros) p.erros.push({ linha: lote[e.indice].linha, erro: `não importada: ${e.erro}` });
			} catch (e) {
				p.erros.push({ linha: lote[0].linha, erro: `linhas ${lote[0].linha} a ${lote[lote.length - 1].linha} não entraram: ${(e as Error).message}` });
			}
			p.feitos += lote.length;
			setProgresso({ ...p });
		}
		setEnviando(false);
		onImportado();
	}

	const terminou = progresso && !enviando;

	return (
		<div className="fixed inset-0 z-40 grid place-items-center bg-black/40 p-3" onClick={() => !enviando && onFechar()}>
			<div className="flex max-h-[90vh] w-full max-w-2xl flex-col rounded-xl bg-white shadow-xl" onClick={(e) => e.stopPropagation()}>
				<div className="flex items-center justify-between border-b p-4">
					<h2 className="text-lg font-semibold">Importar produtos da planilha</h2>
					<button onClick={onFechar} disabled={enviando} className="rounded px-2 text-slate-400 hover:bg-slate-100" aria-label="Fechar">
						✕
					</button>
				</div>
				<div className="min-h-0 space-y-3 overflow-auto p-4 text-sm">
					<ol className="list-decimal space-y-1 pl-5 text-slate-600">
						<li>
							Baixe o <button type="button" onClick={baixarModelo} className="font-medium text-slate-900 underline">modelo de planilha</button> ou use a sua, com as colunas
							<b> Descrição, Preço e NCM</b> (obrigatórias) e, se tiver, Código, Código de barras, Unidade, CEST, Estoque e Custo.
						</li>
						<li>
							No Excel, use <b>Arquivo › Salvar como › CSV (separado por vírgulas ou ponto e vírgula)</b>. Formate a coluna do código de barras como <b>Texto</b> antes, para o Excel não estragar os números.
						</li>
						<li>Produto que já existe (mesmo código de barras ou código interno) tem descrição, preço e dados fiscais atualizados; o estoque dele não muda.</li>
					</ol>
					<input type="file" accept=".csv,.txt,text/csv" onChange={(e) => abrir(e.target.files?.[0])} disabled={enviando} className="block w-full text-sm" />

					{lido?.faltando[0] === "__xlsx" && (
						<p className="rounded bg-amber-50 p-3 text-amber-900">
							{arquivo} é uma planilha do Excel. Abra no Excel e salve como <b>CSV</b> (passo 2) para importar.
						</p>
					)}
					{lido && lido.faltando.length > 0 && lido.faltando[0] !== "__xlsx" && (
						<p className="rounded bg-red-50 p-3 text-red-800">
							Não encontrei a(s) coluna(s) <b>{lido.faltando.join(", ")}</b> na primeira linha de {arquivo}. Confira os nomes no cabeçalho.
						</p>
					)}

					{lido && !lido.faltando.length && (
						<>
							<p>
								<b>{lido.produtos.length}</b> produto(s) prontos para importar
								{lido.erros.length > 0 && (
									<>
										{" "}· <b className="text-red-700">{lido.erros.length}</b> linha(s) com problema (não serão importadas)
									</>
								)}
								.
							</p>
							{lido.produtos.length > 0 && !progresso && (
								<div className="max-h-48 overflow-auto rounded border">
									<table className="w-full text-xs">
										<thead className="sticky top-0 bg-slate-50 text-left text-slate-500">
											<tr>
												<th className="px-2 py-1">Linha</th>
												<th>Descrição</th>
												<th>Cód. barras</th>
												<th>NCM</th>
												<th className="px-2 text-right">Preço</th>
											</tr>
										</thead>
										<tbody>
											{lido.produtos.slice(0, 100).map((p) => (
												<tr key={p.linha} className="border-t">
													<td className="px-2 py-1 text-slate-400">{p.linha}</td>
													<td>{p.descricao}</td>
													<td className="font-mono">{p.ean ?? p.codigo ?? ""}</td>
													<td className="font-mono">{p.ncm}</td>
													<td className="px-2 text-right font-mono">
														{brl(p.precoCent)}/{p.unidade}
													</td>
												</tr>
											))}
										</tbody>
									</table>
									{lido.produtos.length > 100 && <p className="p-2 text-center text-slate-400">… e mais {lido.produtos.length - 100}</p>}
								</div>
							)}
						</>
					)}

					{[...(lido?.erros ?? []), ...(progresso?.erros ?? [])].length > 0 && (
						<ul className="max-h-40 overflow-auto rounded bg-red-50 p-2 text-xs text-red-800">
							{[...(lido?.erros ?? []), ...(progresso?.erros ?? [])].map((e, i) => (
								<li key={i}>
									Linha {e.linha}: {e.erro}
								</li>
							))}
						</ul>
					)}

					{progresso && (
						<p className={`rounded p-3 ${terminou ? "bg-emerald-50 text-emerald-800" : "bg-slate-50"}`}>
							{terminou ? "Pronto: " : `Importando… ${progresso.feitos} de ${lido?.produtos.length}. `}
							{progresso.criados} novo(s), {progresso.atualizados} atualizado(s).
						</p>
					)}
				</div>
				<div className="flex gap-2 border-t p-4">
					{terminou ? (
						<button onClick={onFechar} className="flex-1 rounded bg-slate-900 py-2 font-semibold text-white">
							Fechar
						</button>
					) : (
						<button
							onClick={importar}
							disabled={enviando || !lido?.produtos.length}
							className="flex-1 rounded bg-slate-900 py-2 font-semibold text-white disabled:opacity-40"
						>
							{enviando ? "Importando…" : `Importar ${lido?.produtos.length ?? 0} produto(s)`}
						</button>
					)}
				</div>
			</div>
		</div>
	);
}
