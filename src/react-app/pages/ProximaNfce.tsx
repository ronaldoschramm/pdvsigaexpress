import { useEffect, useState } from "react";
import { api } from "../lib/api";

interface Info { serie: number; proximo: number; minimo: number }

/** Próximo número da NFC-e (ex.: continuar a numeração do sistema anterior na mesma série). */
export default function ProximaNfce() {
	const [info, setInfo] = useState<Info | null>(null);
	const [valor, setValor] = useState("");
	const [msg, setMsg] = useState<{ ok: boolean; texto: string } | null>(null);
	const [ocupado, setOcupado] = useState(false);

	const carregar = () =>
		api<Info>("/tenant/numeracao").then((i) => {
			setInfo(i);
			setValor(String(i.proximo));
		});
	useEffect(() => {
		carregar().catch((e) => setMsg({ ok: false, texto: (e as Error).message }));
	}, []);

	if (!info) return null;
	const n = Number(valor);
	const valido = Number.isInteger(n) && n >= info.minimo && n <= 999_999_999;

	async function alterar() {
		if (!valido || n === info!.proximo) return;
		setOcupado(true);
		setMsg(null);
		try {
			await api("/tenant/numeracao", { method: "PUT", body: { proximo: n } });
			setMsg({ ok: true, texto: `A próxima NFC-e da série ${info!.serie} será a nº ${n}.` });
			await carregar();
		} catch (e) {
			setMsg({ ok: false, texto: (e as Error).message });
		} finally {
			setOcupado(false);
		}
	}

	return (
		<div className="space-y-1 rounded-lg border p-3">
			<div className="flex flex-wrap items-end gap-2">
				<label className="text-sm">
					Próxima NFC-e (série {info.serie})
					<input
						value={valor}
						onChange={(e) => setValor(e.target.value.replace(/\D/g, "").slice(0, 9))}
						onKeyDown={(e) => e.key === "Enter" && (e.preventDefault(), alterar())}
						inputMode="numeric"
						className="block w-40 rounded border border-slate-300 px-3 py-2 focus:border-slate-900 focus:outline-none"
					/>
				</label>
				<button type="button" disabled={ocupado || !valido || n === info.proximo} onClick={alterar} className="rounded bg-slate-200 px-3 py-2 text-sm hover:bg-slate-300 disabled:opacity-40">
					Alterar numeração
				</button>
			</div>
			<p className="text-xs text-slate-500">
				Vindo de outro sistema? Informe o número seguinte à última NFC-e emitida nele, nesta mesma série.
				{info.minimo > 1 ? ` Mínimo: ${info.minimo} (a nº ${info.minimo - 1} já foi emitida por este PDV).` : ""} A série vale depois de salva.
			</p>
			{valor && !valido && <p className="text-xs text-red-700">Informe um número a partir de {info.minimo}.</p>}
			{msg && <p className={`rounded p-2 text-sm ${msg.ok ? "bg-emerald-50 text-emerald-800" : "bg-red-50 text-red-800"}`}>{msg.texto}</p>}
		</div>
	);
}
