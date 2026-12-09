import { useCallback, useEffect, useState } from "react";
import { api, brl } from "../lib/api";

interface Cota { franquia: number; usadas: number; saldo: number; venceEm: string | null; disponivel: number }
interface Lote { id: string; origem: string; quantidade: number; usados: number; valor_cent: number; status: string; expira_em: string | null; criado_em: string; vencido: boolean; observacao: string | null }
interface Resposta {
	cota: Cota; producao: boolean; pacotes: { quantidade: number; valorCent: number }[]; precoNotaCent: number; validadeDias: number; pixDisponivel: boolean; lotes: Lote[];
}
interface Compra { id: string; quantidade: number; valorCent: number; status: string; pix: { imagem: string; copiaECola: string } | null }

const data = (iso: string | null) => (iso ? new Date(iso).toLocaleDateString("pt-BR", { timeZone: "America/Sao_Paulo" }) : "");

/** engrenagem › Plano e adicionais: notas avulsas (franquia acabou → compra pacote por Pix, liberado na hora). */
export default function NotasAvulsas() {
	const [d, setD] = useState<Resposta | null>(null);
	const [compra, setCompra] = useState<Compra | null>(null);
	const [msg, setMsg] = useState<{ ok: boolean; texto: string } | null>(null);
	const [ocupado, setOcupado] = useState(false);
	const [copiado, setCopiado] = useState(false);
	const carregar = useCallback(() => api<Resposta>("/tenant/nfce-creditos").then(setD).catch((e) => setMsg({ ok: false, texto: (e as Error).message })), []);
	useEffect(() => {
		carregar();
	}, [carregar]);

	// Aguardando o Pix: confere a cada 5 s (libera assim que o Asaas confirmar)
	const aguardando = compra?.status === "AGUARDANDO_PAGAMENTO" ? compra.id : null;
	useEffect(() => {
		if (!aguardando) return;
		const t = setInterval(async () => {
			try {
				const r = await api<Compra & { cota: Cota }>(`/tenant/nfce-creditos/${aguardando}`);
				if (r.status === "ATIVO") {
					setCompra(null);
					setMsg({ ok: true, texto: `Pagamento confirmado: ${r.quantidade} notas liberadas. Pode emitir NFC-e.` });
					carregar();
				} else if (r.status === "CANCELADO") {
					setCompra(null);
					setMsg({ ok: false, texto: "A cobrança Pix foi cancelada. Faça uma nova compra." });
				}
			} catch {
				/* sem internet: tenta de novo */
			}
		}, 5000);
		return () => clearInterval(t);
	}, [aguardando, carregar]);

	async function comprar(quantidade: number) {
		setMsg(null);
		setOcupado(true);
		try {
			setCompra(await api<Compra>("/tenant/nfce-creditos/comprar", { method: "POST", body: { quantidade } }));
			setCopiado(false);
		} catch (e) {
			setMsg({ ok: false, texto: (e as Error).message });
		} finally {
			setOcupado(false);
		}
	}

	if (!d) return msg ? <p className="rounded-lg bg-red-50 px-3 py-2 text-sm text-red-800">{msg.texto}</p> : null;
	const { cota } = d;
	const ativos = d.lotes.filter((l) => l.status === "ATIVO");

	return (
		<div className="space-y-3 rounded-xl p-4 ring-1 ring-slate-200">
			<div className="flex flex-wrap items-baseline justify-between gap-2">
				<h3 className="font-semibold">Notas avulsas</h3>
				<span className="text-sm text-slate-600">
					Disponíveis agora: <strong className="tabular-nums">{cota.disponivel}</strong> NFC-e
				</span>
			</div>
			<p className="text-sm text-slate-600">
				Quando as {cota.franquia} NFC-e do plano no mês acabam, a próxima nota só sai com notas avulsas. Elas não vencem no fim do mês: valem{" "}
				{d.validadeDias} dias depois da liberação. {brl(d.precoNotaCent)} por nota, pagamento por Pix e liberação na hora.
			</p>
			<div className="grid grid-cols-3 gap-2 text-center text-sm">
				<div className="rounded-lg bg-slate-50 p-2">
					<div className="text-xs text-slate-500">Plano no mês</div>
					<div className="font-semibold tabular-nums">{Math.max(cota.franquia - cota.usadas, 0)} de {cota.franquia}</div>
				</div>
				<div className="rounded-lg bg-slate-50 p-2">
					<div className="text-xs text-slate-500">Avulsas</div>
					<div className="font-semibold tabular-nums">{cota.saldo}</div>
				</div>
				<div className="rounded-lg bg-slate-50 p-2">
					<div className="text-xs text-slate-500">Próximo vencimento</div>
					<div className="font-semibold">{cota.venceEm ? data(cota.venceEm) : "—"}</div>
				</div>
			</div>
			{cota.disponivel === 0 && d.producao && (
				<p className="rounded-lg bg-red-50 px-3 py-2 text-sm font-medium text-red-800">
					Sem NFC-e disponível: as notas fiscais estão bloqueadas até comprar um pacote. Vendas gerenciais continuam normalmente.
				</p>
			)}
			{msg && <p className={`rounded-lg px-3 py-2 text-sm ${msg.ok ? "bg-emerald-50 text-emerald-800" : "bg-red-50 text-red-800"}`}>{msg.texto}</p>}

			{compra?.pix ? (
				<div className="flex flex-wrap items-center gap-4 rounded-xl bg-emerald-50 p-4 ring-1 ring-emerald-300">
					<img src={`data:image/png;base64,${compra.pix.imagem}`} alt="QR Code Pix" className="h-44 w-44 rounded-lg bg-white p-1" />
					<div className="min-w-0 flex-1 space-y-2 text-sm">
						<p className="font-semibold text-emerald-950">
							Pix de {brl(compra.valorCent)} · pacote de {compra.quantidade} NFC-e
						</p>
						<p className="text-emerald-900">Leia o QR Code no app do banco ou use o Pix copia e cola. As notas são liberadas assim que o pagamento cair.</p>
						<div className="flex gap-2">
							<input readOnly value={compra.pix.copiaECola} className="min-w-0 flex-1 rounded-lg bg-white px-2 py-1.5 font-mono text-xs ring-1 ring-emerald-200" onFocus={(e) => e.currentTarget.select()} />
							<button
								onClick={() => navigator.clipboard?.writeText(compra.pix!.copiaECola).then(() => setCopiado(true))}
								className="rounded-lg bg-emerald-600 px-3 py-1.5 font-semibold text-white hover:bg-emerald-500"
							>
								{copiado ? "Copiado" : "Copiar"}
							</button>
						</div>
						<p className="flex items-center gap-2 text-xs text-emerald-800">
							<span className="inline-block h-2 w-2 animate-pulse rounded-full bg-emerald-500" /> Aguardando pagamento…
							<button onClick={() => setCompra(null)} className="ml-auto underline">
								Fechar
							</button>
						</p>
					</div>
				</div>
			) : d.pixDisponivel ? (
				<div className="flex flex-wrap gap-2">
					{d.pacotes.map((p) => (
						<button
							key={p.quantidade}
							disabled={ocupado}
							onClick={() => comprar(p.quantidade)}
							className="rounded-xl bg-slate-900 px-4 py-2 text-left text-white hover:bg-slate-800 disabled:opacity-50"
						>
							<div className="font-semibold">+{p.quantidade} notas</div>
							<div className="text-xs text-slate-300 tabular-nums">{brl(p.valorCent)} no Pix</div>
						</button>
					))}
				</div>
			) : (
				<p className="text-sm text-slate-500">A compra por Pix ainda não está disponível: fale com o suporte do PDV SigaExpress.</p>
			)}

			{ativos.length > 0 && (
				<ul className="divide-y divide-slate-100 rounded-lg text-sm ring-1 ring-slate-200">
					{ativos.map((l) => (
						<li key={l.id} className="flex flex-wrap justify-between gap-2 px-3 py-1.5">
							<span>
								{l.origem === "CORTESIA" ? "Cortesia" : l.origem === "AJUSTE" ? "Ajuste" : "Pacote"} de {l.quantidade} · usadas {l.usados}
							</span>
							<span className={l.vencido ? "text-red-700" : "text-slate-500"}>
								{l.vencido ? "venceu" : "vale até"} {data(l.expira_em)}
							</span>
						</li>
					))}
				</ul>
			)}
		</div>
	);
}
