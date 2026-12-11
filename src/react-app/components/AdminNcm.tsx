import { useEffect, useRef, useState } from "react";
import { api } from "../lib/api";

/** Administração › Planos: tabela NCM oficial usada na busca e na validação do cadastro de produtos. */

interface Meta { vigencia: string | null; ato: string | null; total: number; origem: string | null; atualizado_em: string; atualizado_por: string | null }
interface Resultado { total: number; vigencia: string | null; ato: string | null; anterior: number | null }

export default function AdminNcm() {
	const [meta, setMeta] = useState<Meta | null | undefined>(undefined);
	const [fonte, setFonte] = useState("");
	const [ocupado, setOcupado] = useState(false);
	const [msg, setMsg] = useState<{ ok: boolean; texto: string } | null>(null);
	const arquivo = useRef<HTMLInputElement>(null);
	const aviso = useRef<HTMLDivElement>(null);

	// a mensagem fica logo acima dos botões e sempre à vista (antes ficava abaixo da área visível)
	useEffect(() => {
		if (msg || ocupado) aviso.current?.scrollIntoView({ block: "nearest", behavior: "smooth" });
	}, [msg, ocupado]);

	const carregar = () =>
		api<{ meta: Meta | null; fonte: string }>("/admin/ncm").then((r) => {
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
			setMsg({
				ok: true,
				texto: `Tabela NCM atualizada: ${r.total.toLocaleString("pt-BR")} códigos${r.anterior !== null ? ` (antes: ${r.anterior.toLocaleString("pt-BR")})` : ""}. ${r.vigencia ?? ""}${r.ato ? ` · ${r.ato}` : ""}`,
			});
			await carregar();
		} catch (e) {
			setMsg({ ok: false, texto: (e as Error).message });
		} finally {
			setOcupado(false);
		}
	}

	const doSiscomex = () => rodar(() => api<Resultado>("/admin/ncm/atualizar", { method: "POST" }));
	async function doArquivo(f: File | undefined) {
		if (!f) return;
		await rodar(() => api<Resultado>("/admin/ncm/arquivo", { method: "POST", body: new Blob([f], { type: "application/json" }) }));
		if (arquivo.current) arquivo.current.value = "";
	}

	return (
		<section className="mx-auto max-w-5xl space-y-3 rounded-2xl bg-white p-4 ring-1 ring-slate-200">
			<div>
				<h2 className="text-lg font-semibold">Tabela NCM</h2>
				<p className="text-sm text-slate-500">
					Tabela oficial do Siscomex usada na busca do campo NCM e na validação do cadastro de produtos de todas as lojas.
					Atualize quando a Receita publicar mudanças (as resoluções Gecex costumam valer a partir de 1º de abril ou 1º de janeiro).
				</p>
			</div>
			<div className="rounded-lg bg-slate-50 p-3 text-sm">
				{meta === undefined ? (
					"Carregando…"
				) : meta === null ? (
					<span className="text-amber-800">Ainda não carregada: o campo NCM aceita qualquer código de 8 dígitos e não tem busca.</span>
				) : (
					<>
						<b>{meta.total.toLocaleString("pt-BR")} códigos</b> · {meta.vigencia ?? "vigência não informada"}
						{meta.ato ? ` · ${meta.ato}` : ""}
						<span className="block text-xs text-slate-500">
							Atualizada em {new Date(meta.atualizado_em).toLocaleString("pt-BR")}
							{meta.atualizado_por ? ` por ${meta.atualizado_por}` : ""} ({meta.origem === "ARQUIVO" ? "arquivo enviado" : "baixada do Siscomex"})
						</span>
					</>
				)}
			</div>
			<div ref={aviso}>
				{ocupado && <p className="rounded-lg bg-sky-50 p-3 text-sm text-sky-900">Atualizando a tabela NCM… pode levar até 1 minuto. Não feche esta tela.</p>}
				{msg && <p className={`whitespace-pre-line rounded-lg p-3 text-sm font-medium ${msg.ok ? "bg-emerald-50 text-emerald-800" : "bg-red-50 text-red-800"}`}>{msg.ok ? "✓ " : "✗ "}{msg.texto}</p>}
			</div>
			<div className="flex flex-wrap items-center gap-2">
				<button type="button" disabled={ocupado} onClick={doSiscomex} className="rounded-lg bg-emerald-600 px-4 py-2 font-semibold text-white hover:bg-emerald-500 disabled:opacity-50">
					{ocupado ? "Atualizando… (pode levar até 1 minuto)" : "Atualizar tabela NCM agora"}
				</button>
				<label className={`cursor-pointer rounded-lg px-4 py-2 text-sm font-medium ring-1 ring-slate-300 hover:bg-slate-50 ${ocupado ? "pointer-events-none opacity-50" : ""}`}>
					Enviar arquivo .json
					<input ref={arquivo} type="file" accept=".json,application/json" className="sr-only" onChange={(e) => void doArquivo(e.target.files?.[0])} />
				</label>
				{fonte && (
					<a href={fonte} target="_blank" rel="noreferrer" className="text-sm text-slate-500 underline hover:text-slate-800" title="O arquivo é baixado direto para a pasta Downloads">
						baixar arquivo oficial (vai para a pasta Downloads)
					</a>
				)}
			</div>
			<p className="text-xs text-slate-500">
				Se o botão não conseguir falar com o Siscomex: clique em "baixar arquivo oficial" (o arquivo .json vai para a pasta Downloads, sem abrir nada na tela) e depois use "Enviar arquivo .json" escolhendo esse arquivo. Os produtos já cadastrados não mudam; um NCM que saiu da tabela passa a ser recusado quando o produto for salvo de novo.
			</p>
		</section>
	);
}
