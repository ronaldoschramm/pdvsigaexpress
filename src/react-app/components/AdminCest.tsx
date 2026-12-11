import { useEffect, useRef, useState } from "react";
import { api } from "../lib/api";

/** Administração › Planos: tabela CEST (Convênio ICMS 142/2018) usada na sugestão e na validação do CEST dos produtos. */

interface Meta { total: number; origem: string | null; atualizado_em: string; atualizado_por: string | null }
interface Resultado { total: number; anterior: number | null }

export default function AdminCest() {
	const [meta, setMeta] = useState<Meta | null | undefined>(undefined);
	const [fonte, setFonte] = useState("");
	const [ocupado, setOcupado] = useState(false);
	const [msg, setMsg] = useState<{ ok: boolean; texto: string } | null>(null);
	const arquivo = useRef<HTMLInputElement>(null);
	const aviso = useRef<HTMLDivElement>(null);

	useEffect(() => {
		if (msg || ocupado) aviso.current?.scrollIntoView({ block: "nearest", behavior: "smooth" });
	}, [msg, ocupado]);

	const carregar = () =>
		api<{ meta: Meta | null; fonte: string }>("/admin/cest").then((r) => {
			setMeta(r.meta);
			setFonte(r.fonte);
		});
	useEffect(() => {
		carregar().catch((e) => setMsg({ ok: false, texto: (e as Error).message }));
	}, []);

	async function rodar(fazer: () => Promise<Resultado>) {
		setOcupado(true);
		setMsg(null);
		try {
			const r = await fazer();
			setMsg({ ok: true, texto: `Tabela CEST atualizada: ${r.total.toLocaleString("pt-BR")} códigos${r.anterior !== null ? ` (antes: ${r.anterior.toLocaleString("pt-BR")})` : ""}.` });
			await carregar();
		} catch (e) {
			setMsg({ ok: false, texto: (e as Error).message });
		} finally {
			setOcupado(false);
		}
	}

	const doConfaz = () => rodar(() => api<Resultado>("/admin/cest/atualizar", { method: "POST" }));
	async function doArquivo(f: File | undefined) {
		if (!f) return;
		await rodar(() => api<Resultado>("/admin/cest/arquivo", { method: "POST", body: new Blob([f], { type: "text/plain" }) }));
		if (arquivo.current) arquivo.current.value = "";
	}

	return (
		<section className="mx-auto max-w-5xl space-y-3 rounded-2xl bg-white p-4 ring-1 ring-slate-200">
			<div>
				<h2 className="text-lg font-semibold">Tabela CEST</h2>
				<p className="text-sm text-slate-500">
					Códigos CEST do Convênio ICMS 142/2018 (CONFAZ), ligados ao NCM: o campo CEST do cadastro de produtos sugere os códigos do NCM escolhido e recusa CEST que não combina com o NCM.
					Atualize quando sair convênio que altere os anexos.
				</p>
			</div>
			<div className="rounded-lg bg-slate-50 p-3 text-sm">
				{meta === undefined ? (
					"Carregando…"
				) : meta === null ? (
					<span className="text-amber-800">Ainda não carregada: o campo CEST aceita qualquer código de 7 dígitos e não sugere nada.</span>
				) : (
					<>
						<b>{meta.total.toLocaleString("pt-BR")} códigos CEST</b>
						<span className="block text-xs text-slate-500">
							Atualizada em {new Date(meta.atualizado_em).toLocaleString("pt-BR")}
							{meta.atualizado_por ? ` por ${meta.atualizado_por}` : ""} ({meta.origem === "ARQUIVO" ? "arquivo enviado" : "lida do CONFAZ"})
						</span>
					</>
				)}
			</div>
			<div ref={aviso}>
				{ocupado && <p className="rounded-lg bg-sky-50 p-3 text-sm text-sky-900">Atualizando a tabela CEST… pode levar até 1 minuto. Não feche esta tela.</p>}
				{msg && <p className={`whitespace-pre-line rounded-lg p-3 text-sm font-medium ${msg.ok ? "bg-emerald-50 text-emerald-800" : "bg-red-50 text-red-800"}`}>{msg.ok ? "✓ " : "✗ "}{msg.texto}</p>}
			</div>
			<div className="flex flex-wrap items-center gap-2">
				<button type="button" disabled={ocupado} onClick={doConfaz} className="rounded-lg bg-emerald-600 px-4 py-2 font-semibold text-white hover:bg-emerald-500 disabled:opacity-50">
					{ocupado ? "Atualizando… (pode levar até 1 minuto)" : "Atualizar tabela CEST agora"}
				</button>
				<label className={`cursor-pointer rounded-lg px-4 py-2 text-sm font-medium ring-1 ring-slate-300 hover:bg-slate-50 ${ocupado ? "pointer-events-none opacity-50" : ""}`}>
					Enviar arquivo (.html ou .csv)
					<input ref={arquivo} type="file" accept=".html,.htm,.csv,.txt,text/html,text/csv" className="sr-only" onChange={(e) => void doArquivo(e.target.files?.[0])} />
				</label>
				{fonte && (
					<a href={fonte} target="_blank" rel="noreferrer" className="text-sm text-slate-500 underline hover:text-slate-800">
						abrir o convênio no CONFAZ
					</a>
				)}
			</div>
			<p className="text-xs text-slate-500">
				Se o botão não conseguir ler o CONFAZ: clique em "abrir o convênio no CONFAZ", salve a página com Ctrl+S (tipo "Página da Web, somente HTML") e envie o arquivo .html.
				Também aceita planilha .csv com as colunas CEST; NCM; descrição (vários NCM separados por espaço). Os produtos já cadastrados não mudam.
			</p>
		</section>
	);
}
