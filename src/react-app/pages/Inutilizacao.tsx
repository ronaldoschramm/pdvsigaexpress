import { useEffect, useState } from "react";
import { api } from "../lib/api";

interface Sobra { inicial: number; final: number; rejeitada: boolean }
interface Registro {
	id: string; serie: number; numero_inicial: number; numero_final: number; justificativa: string;
	status: "PROCESSANDO" | "INUTILIZADA" | "RECUSADA"; protocolo_sefaz: string | null; motivo: string | null; criado_em: string; usuario: string | null;
}
interface Info { serie: number; ambiente: string; proximo: number; sobras: Sobra[]; historico: Registro[] }

const faixa = (a: number, b: number) => (a === b ? `nº ${a}` : `nº ${a} a ${b}`);
const STATUS: Record<Registro["status"], string> = {
	PROCESSANDO: "bg-amber-100 text-amber-800",
	INUTILIZADA: "bg-emerald-100 text-emerald-800",
	RECUSADA: "bg-red-100 text-red-800",
};
const justificativaPadrao = (doc: string) => `Numeracao nao utilizada por falha ou rejeicao na emissao da ${doc}`;
const campo = "block rounded border border-slate-300 px-3 py-2 focus:border-slate-900 focus:outline-none";

/**
 * Inutilização de numeração da NFC-e: números que ficaram sem nota autorizada
 * (rejeição não reenviada, falha, salto na numeração) precisam ser inutilizados na SEFAZ.
 * Fica dentro do formulário de Configurações: nenhum botão aqui é submit.
 */
/** `nfe`: numeração da NF-e (adicional de notas) em vez da NFC-e. */
export default function Inutilizacao({ nfe = false }: { nfe?: boolean } = {}) {
	const doc = nfe ? "NF-e" : "NFC-e";
	const base = nfe ? "/nfe" : "/tenant/numeracao";
	const [info, setInfo] = useState<Info | null>(null);
	const [ini, setIni] = useState("");
	const [fim, setFim] = useState("");
	const [just, setJust] = useState(justificativaPadrao(nfe ? "NF-e" : "NFC-e"));
	const [confirmar, setConfirmar] = useState(false);
	const [ocupado, setOcupado] = useState(false);
	const [msg, setMsg] = useState<{ ok: boolean; texto: string } | null>(null);
	const [aberto, setAberto] = useState(false);

	const carregar = () => api<Info>(`${base}/inutilizacoes`).then(setInfo);
	useEffect(() => {
		carregar().catch((e) => setMsg({ ok: false, texto: (e as Error).message }));
	}, []);

	if (!info) return msg ? <p className="text-sm text-red-700">{msg.texto}</p> : null;

	const a = Number(ini);
	const b = Number(fim || ini);
	const valido = Number.isInteger(a) && a >= 1 && Number.isInteger(b) && b >= a && b - a < 1000 && just.trim().length >= 15;
	const pendentes = info.historico.some((h) => h.status === "PROCESSANDO");

	function escolher(s: Sobra) {
		setAberto(true);
		setIni(String(s.inicial));
		setFim(String(s.final));
		setConfirmar(false);
		setMsg(null);
	}

	async function enviar() {
		if (!valido) return;
		if (!confirmar) return setConfirmar(true);
		setOcupado(true);
		setMsg(null);
		try {
			const r = await api<{ mensagem: string }>(`${base}/inutilizar`, {
				body: { serie: info!.serie, numeroInicial: a, numeroFinal: b, justificativa: just.trim() },
			});
			setMsg({ ok: true, texto: r.mensagem });
			setIni("");
			setFim("");
			await carregar();
		} catch (e) {
			setMsg({ ok: false, texto: (e as Error).message });
		} finally {
			setOcupado(false);
			setConfirmar(false);
		}
	}

	return (
		<div className="space-y-2 rounded-lg border p-3">
			<div className="flex flex-wrap items-center justify-between gap-2">
				<div>
					<h3 className="font-semibold">Inutilizar numeração (série {info.serie})</h3>
					<p className="text-xs text-slate-500">
						Número que ficou sem {doc} autorizada precisa ser inutilizado na SEFAZ. Ambiente: {info.ambiente.toLowerCase()}.
					</p>
				</div>
				{!aberto && (
					<button type="button" onClick={() => setAberto(true)} className="rounded bg-slate-200 px-3 py-2 text-sm hover:bg-slate-300">
						Inutilizar outros números
					</button>
				)}
			</div>

			{info.sobras.length > 0 ? (
				<div className="rounded bg-amber-50 p-2 text-sm text-amber-900">
					<p className="font-medium">Números sem nota nesta série:</p>
					<ul className="mt-1 space-y-1">
						{info.sobras.map((s) => (
							<li key={s.inicial} className="flex flex-wrap items-center justify-between gap-2">
								<span>
									{faixa(s.inicial, s.final)}{" "}
									<span className="text-xs text-amber-700">
										{s.rejeitada ? "(venda rejeitada: inutilize só se não for corrigir e reenviar)" : "(pulado)"}
									</span>
								</span>
								<button type="button" onClick={() => escolher(s)} className="rounded bg-amber-600 px-2 py-1 text-xs font-semibold text-white hover:bg-amber-500">
									Inutilizar
								</button>
							</li>
						))}
					</ul>
				</div>
			) : (
				<p className="text-sm text-emerald-700">Nenhum número pendente: a sequência desta série está completa.</p>
			)}

			{aberto && (
				<div className="space-y-2 rounded bg-slate-50 p-2">
					<div className="flex flex-wrap items-end gap-2">
						<label className="text-sm">
							De nº
							<input value={ini} onChange={(e) => (setIni(e.target.value.replace(/\D/g, "").slice(0, 9)), setConfirmar(false))} inputMode="numeric" className={`${campo} w-32`} />
						</label>
						<label className="text-sm">
							Até nº
							<input value={fim} onChange={(e) => (setFim(e.target.value.replace(/\D/g, "").slice(0, 9)), setConfirmar(false))} inputMode="numeric" placeholder={ini} className={`${campo} w-32`} />
						</label>
					</div>
					<label className="block text-sm">
						Justificativa (15 a 255 caracteres)
						<input value={just} onChange={(e) => (setJust(e.target.value.slice(0, 255)), setConfirmar(false))} className={`${campo} w-full`} />
					</label>
					{ini && b - a >= 1000 && <p className="text-xs text-red-700">No máximo 1000 números por vez.</p>}
					<div className="flex flex-wrap gap-2">
						<button
							type="button"
							disabled={!valido || ocupado}
							onClick={enviar}
							className={`rounded px-3 py-2 text-sm font-semibold text-white disabled:opacity-40 ${confirmar ? "bg-red-600 hover:bg-red-500" : "bg-slate-900 hover:bg-slate-700"}`}
						>
							{ocupado ? "Enviando…" : confirmar ? `Confirmar: inutilizar ${valido ? faixa(a, b) : ""} (não pode ser desfeito)` : "Inutilizar"}
						</button>
						<button type="button" onClick={() => (setAberto(false), setConfirmar(false))} className="rounded bg-slate-200 px-3 py-2 text-sm">
							Fechar
						</button>
					</div>
				</div>
			)}

			{msg && <p className={`rounded p-2 text-sm ${msg.ok ? "bg-emerald-50 text-emerald-800" : "bg-red-50 text-red-800"}`}>{msg.texto}</p>}

			{info.historico.length > 0 && (
				<details className="text-sm">
					<summary className="cursor-pointer text-slate-600">
						Inutilizações feitas ({info.historico.length}){pendentes ? " · há pedido aguardando a SEFAZ" : ""}
					</summary>
					{pendentes && (
						<button type="button" onClick={() => carregar()} className="mt-1 rounded bg-slate-200 px-2 py-1 text-xs">
							Consultar resultado
						</button>
					)}
					<ul className="mt-1 divide-y">
						{info.historico.map((h) => (
							<li key={h.id} className="py-1">
								<span className={`mr-2 rounded px-1.5 py-0.5 text-xs ${STATUS[h.status]}`}>{h.status.toLowerCase()}</span>
								Série {h.serie}, {faixa(h.numero_inicial, h.numero_final)} · {new Date(h.criado_em).toLocaleString("pt-BR")}
								{h.usuario ? ` · ${h.usuario}` : ""}
								{h.protocolo_sefaz && <span className="block text-xs text-slate-500">Protocolo SEFAZ: {h.protocolo_sefaz}</span>}
								{h.motivo && <span className="block text-xs text-red-700">{h.motivo}</span>}
							</li>
						))}
					</ul>
				</details>
			)}
		</div>
	);
}
