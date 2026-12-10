import { useEffect, useState } from "react";
import { api, type Me } from "../lib/api";
import { criarZip } from "../lib/zip";

/** Engrenagem › Exportar dados: cada planilha (CSV, abre no Excel) e "Baixar todos os meus dados" (.zip). Só gerente. */

interface Planilha { id: string; nome: string; descricao: string; periodo: boolean }

const hojeBr = () => new Date(Date.now() - 3 * 3600e3).toISOString().slice(0, 10);
const inp = "rounded-lg bg-white px-3 py-2 ring-1 ring-slate-200 focus:outline-none focus:ring-2 focus:ring-emerald-500";

function baixar(blob: Blob, nome: string) {
	const url = URL.createObjectURL(blob);
	const a = Object.assign(document.createElement("a"), { href: url, download: nome });
	a.click();
	setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

async function buscarCsv(id: string, de: string, ate: string) {
	const q = de || ate ? `?${new URLSearchParams({ ...(de ? { de } : {}), ...(ate ? { ate } : {}) })}` : "";
	const r = await fetch(`/api/exportar/${id}.csv${q}`, { credentials: "same-origin" });
	if (!r.ok) {
		const j = (await r.json().catch(() => null)) as { erro?: string; message?: string } | null;
		throw new Error(j?.erro ?? j?.message ?? `Erro ${r.status}`);
	}
	return new Uint8Array(await r.arrayBuffer());
}

export default function ExportarDados({ me }: { me: Me }) {
	const [lista, setLista] = useState<Planilha[] | null>(null);
	const [de, setDe] = useState("");
	const [ate, setAte] = useState("");
	const [baixando, setBaixando] = useState<string | null>(null);
	const [msg, setMsg] = useState<{ ok: boolean; texto: string } | null>(null);

	useEffect(() => {
		api<{ planilhas: Planilha[] }>("/exportar").then((r) => setLista(r.planilhas)).catch((e) => setMsg({ ok: false, texto: (e as Error).message }));
	}, []);

	const sufixo = de || ate ? `-${de || "inicio"}-a-${ate || hojeBr()}` : "";

	async function uma(p: Planilha) {
		setBaixando(p.id);
		setMsg(null);
		try {
			const dados = await buscarCsv(p.id, p.periodo ? de : "", p.periodo ? ate : "");
			baixar(new Blob([dados], { type: "text/csv;charset=utf-8" }), `${p.id}${p.periodo ? sufixo : ""}.csv`);
		} catch (e) {
			setMsg({ ok: false, texto: (e as Error).message });
		} finally {
			setBaixando(null);
		}
	}

	async function tudo() {
		if (!lista) return;
		setBaixando("tudo");
		setMsg(null);
		try {
			const arquivos: { nome: string; conteudo: string | Uint8Array }[] = [];
			for (const p of lista) {
				setMsg({ ok: true, texto: `Gerando ${p.nome}… (${arquivos.length + 1} de ${lista.length})` });
				arquivos.push({ nome: `${p.id}.csv`, conteudo: await buscarCsv(p.id, "", "") });
			}
			const loja = me.tenant.nome_fantasia || me.tenant.razao_social;
			const leia = [
				`Dados da loja ${loja} (CNPJ ${me.tenant.cnpj})`,
				`Gerado pelo PDV SigaExpress em ${new Date().toLocaleString("pt-BR")}, com todo o histórico.`,
				"",
				"Cada arquivo .csv abre no Excel, no LibreOffice ou no Google Planilhas (separador ponto e vírgula).",
				"",
				...lista.map((p) => `${p.id}.csv: ${p.descricao}`),
				"",
				"Os XMLs das NFC-e ficam em Relatórios › Pacote do contador (um .zip por mês).",
			].join("\r\n");
			const zip = criarZip([{ nome: "LEIA-ME.txt", conteudo: leia }, ...arquivos]);
			baixar(zip, `dados-${me.tenant.cnpj}-${hojeBr()}.zip`);
			setMsg({ ok: true, texto: `Pronto: ${arquivos.length} planilhas no arquivo .zip. Guarde em lugar seguro: tem dados de clientes.` });
		} catch (e) {
			setMsg({ ok: false, texto: `Não deu para gerar tudo: ${(e as Error).message}` });
		} finally {
			setBaixando(null);
		}
	}

	return (
		<div className="h-full overflow-auto p-3 sm:p-5">
			<div className="mx-auto max-w-4xl space-y-4">
				<div>
					<h1 className="text-2xl font-bold">Exportar dados</h1>
					<p className="text-sm text-slate-500">Planilhas para abrir no Excel: para backup, para o contador, para conferir ou para levar os dados para outro sistema.</p>
				</div>

				<div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl bg-emerald-50 p-4 ring-1 ring-emerald-200">
					<div className="min-w-0">
						<div className="font-semibold text-emerald-900">Baixar todos os meus dados</div>
						<p className="text-sm text-emerald-800">Todas as planilhas abaixo, com todo o histórico, num arquivo .zip.</p>
					</div>
					<button
						onClick={() => void tudo()}
						disabled={!!baixando || !lista}
						className="rounded-xl bg-emerald-600 px-5 py-2.5 font-semibold text-white hover:bg-emerald-500 disabled:opacity-60"
					>
						{baixando === "tudo" ? "Gerando…" : "Baixar tudo (.zip)"}
					</button>
				</div>

				{msg && <p className={`rounded-xl px-3 py-2 text-sm ${msg.ok ? "bg-sky-50 text-sky-900" : "bg-red-50 text-red-700"}`}>{msg.texto}</p>}

				<div className="rounded-2xl bg-white p-4 ring-1 ring-slate-200">
					<div className="flex flex-wrap items-center gap-2 text-sm">
						<span className="font-medium">Período das planilhas de movimento:</span>
						de <input type="date" value={de} onChange={(e) => setDe(e.target.value)} className={inp} />
						até <input type="date" value={ate} onChange={(e) => setAte(e.target.value)} className={inp} />
						{(de || ate) && (
							<button onClick={() => (setDe(""), setAte(""))} className="text-slate-500 hover:underline">
								limpar
							</button>
						)}
						<span className="text-xs text-slate-400">{de || ate ? "" : "em branco = todo o histórico"}</span>
					</div>
					{lista === null ? (
						<p className="py-8 text-center text-slate-400">Carregando…</p>
					) : (
						<ul className="mt-3 divide-y divide-slate-100">
							{lista.map((p) => (
								<li key={p.id} className="flex flex-wrap items-center justify-between gap-3 py-3">
									<div className="min-w-0 flex-1">
										<div className="font-medium">
											{p.nome}
											{p.periodo && <span className="ml-2 rounded-full bg-slate-100 px-2 py-0.5 text-xs font-normal text-slate-500">por período</span>}
										</div>
										<p className="text-sm text-slate-500">{p.descricao}</p>
									</div>
									<button
										onClick={() => void uma(p)}
										disabled={!!baixando}
										className="shrink-0 rounded-lg px-3 py-2 text-sm font-medium text-emerald-700 ring-1 ring-emerald-300 hover:bg-emerald-50 disabled:opacity-60"
									>
										{baixando === p.id ? "Gerando…" : "Baixar planilha"}
									</button>
								</li>
							))}
						</ul>
					)}
				</div>
				<p className="text-xs text-slate-500">
					Os XMLs das NFC-e ficam em Relatórios › Pacote do contador. As planilhas têm dados pessoais de clientes: guarde com cuidado e não compartilhe à toa.
				</p>
			</div>
		</div>
	);
}
