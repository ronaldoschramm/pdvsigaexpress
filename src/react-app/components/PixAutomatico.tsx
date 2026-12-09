import { useEffect, useState } from "react";
import { api } from "../lib/api";

interface Situacao { liberado: boolean; ligado: boolean; ambiente: "PRODUCAO" | "SANDBOX" | null; webhookOk: boolean | null }
const input = "mt-1 w-full rounded border px-3 py-2";

/**
 * Configurações › Pix com confirmação automática. Só aparece quando a administração da plataforma liberou
 * para a loja. A loja cola a chave de API da conta Asaas dela (a mesma integração do Financeiro).
 */
export default function PixAutomatico({ onSalvo }: { onSalvo: () => void }) {
	const [s, setS] = useState<Situacao | null>(null);
	const [trocando, setTrocando] = useState(false);
	const [chave, setChave] = useState("");
	const [ambiente, setAmbiente] = useState<"PRODUCAO" | "SANDBOX">("PRODUCAO");
	const [ocupado, setOcupado] = useState(false);
	const [msg, setMsg] = useState<{ ok: boolean; texto: string } | null>(null);
	const carregar = () => api<Situacao>("/pix-auto").then(setS).catch(() => setS(null));
	useEffect(() => {
		carregar();
	}, []);
	if (!s?.liberado) return null;

	async function ligar() {
		setOcupado(true);
		setMsg(null);
		try {
			const r = await api<{ webhookOk: boolean; aviso: string | null; webhookUrl?: string; webhookToken?: string }>("/pix-auto/integracao", { method: "PUT", body: { chave, ambiente } });
			setMsg({
				ok: true,
				texto: r.webhookOk
					? "Pronto: o Pix do caixa agora confirma sozinho."
					: `${r.aviso ?? ""} URL: ${r.webhookUrl} · Token: ${r.webhookToken}. Mesmo sem o aviso, o caixa confere o pagamento direto no Asaas a cada poucos segundos.`,
			});
			setChave("");
			setTrocando(false);
			carregar();
			onSalvo();
		} catch (e) {
			setMsg({ ok: false, texto: (e as Error).message });
		} finally {
			setOcupado(false);
		}
	}

	const formulario = (
		<div className="space-y-2">
			<label className="block text-sm">
				Chave de API do Asaas da loja
				<input value={chave} onChange={(e) => setChave(e.target.value)} type="password" autoComplete="off" placeholder="$aact_…" className={`${input} font-mono`} />
				<span className="mt-1 block text-xs text-slate-500">No app ou site do Asaas: Integrações › Chaves de API › Gerar chave. A conta precisa ter uma chave Pix cadastrada.</span>
			</label>
			<label className="block text-sm">
				Ambiente
				<select value={ambiente} onChange={(e) => setAmbiente(e.target.value as "PRODUCAO" | "SANDBOX")} className={input}>
					<option value="PRODUCAO">Produção (dinheiro de verdade)</option>
					<option value="SANDBOX">Sandbox (teste do Asaas)</option>
				</select>
			</label>
			<button type="button" onClick={ligar} disabled={ocupado || chave.trim().length < 20} className="w-full rounded-xl bg-emerald-600 py-2.5 font-semibold text-white hover:bg-emerald-500 disabled:opacity-50">
				{ocupado ? "Conferindo a chave…" : "Ligar o Pix automático"}
			</button>
		</div>
	);

	return (
		<section className="space-y-3 rounded-xl bg-white p-5 shadow">
			<h2 className="text-lg font-semibold">Pix com confirmação automática</h2>
			<p className="text-sm text-slate-600">
				O caixa mostra um QR Code com o valor, gerado na conta Asaas da loja, e a venda fecha sozinha quando o pagamento cai: o operador não precisa conferir o extrato. O dinheiro vai para a conta Asaas da loja (o Asaas cobra a tarifa dele por Pix recebido).
			</p>
			{s.ligado && !trocando ? (
				<div className="space-y-2">
					<p className="rounded-lg bg-emerald-50 px-3 py-2 text-sm text-emerald-800">
						Ligado · Asaas {s.ambiente === "SANDBOX" ? "Sandbox (teste)" : "Produção"}
						{s.webhookOk === false && " · aviso de pagamento não cadastrado (o caixa confere direto no Asaas)"}
					</p>
					<p className="text-xs text-slate-500">É a mesma conta Asaas usada pelo adicional Financeiro, se a loja tiver.</p>
					<button type="button" onClick={() => setTrocando(true)} className="rounded bg-slate-200 px-3 py-1.5 text-sm hover:bg-slate-300">
						Trocar a chave do Asaas
					</button>
				</div>
			) : (
				formulario
			)}
			{msg && <p className={`rounded p-2 text-sm ${msg.ok ? "bg-emerald-50 text-emerald-800" : "bg-red-50 text-red-800"}`}>{msg.texto}</p>}
		</section>
	);
}
