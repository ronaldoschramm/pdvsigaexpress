import { useEffect, useRef, useState } from "react";
import type { CabecalhoLoja } from "../lib/cupomLoja";
import { api } from "../lib/api";
import Cupom, { type CupomDados } from "../components/Cupom";
import { converterLogo, hojeBrasilia, logoParaTela, mensagemVigente } from "../lib/cupomLoja";

interface Config { logoVersao: string | null; mensagem: string; inicio: string | null; fim: string | null }

const campo = "w-full rounded border border-slate-300 px-3 py-2 focus:border-slate-900 focus:outline-none";

/** Período de festas: de 15/12 até 06/01 do ano seguinte (ou o atual, se já estivermos em janeiro). */
function periodoFestas(hoje = hojeBrasilia()) {
	const ano = Number(hoje.slice(0, 4));
	const emJaneiro = hoje.slice(5, 7) === "01";
	const a = emJaneiro ? ano - 1 : ano;
	return { inicio: `${a}-12-15`, fim: `${a + 1}-01-06` };
}

/** Logotipo e mensagem impressos no cupom fiscal e no gerencial. */
export default function PersonalizarCupom({ cab, onSalvo }: { cab: CabecalhoLoja; onSalvo: () => void }) {
	const [cfg, setCfg] = useState<Config | null>(null);
	const [mensagem, setMensagem] = useState("");
	const [inicio, setInicio] = useState("");
	const [fim, setFim] = useState("");
	const [arquivo, setArquivo] = useState<File | null>(null);
	const [limiar, setLimiar] = useState(160);
	const [novoLogo, setNovoLogo] = useState<{ blob: Blob; url: string } | null>(null);
	const [confirmarRemocao, setConfirmarRemocao] = useState(false);
	const [ocupado, setOcupado] = useState(false);
	const [msg, setMsg] = useState<{ ok: boolean; texto: string } | null>(null);
	const inputArquivo = useRef<HTMLInputElement>(null);

	const carregar = () =>
		api<Config>("/tenant/cupom").then((c) => {
			setCfg(c);
			setMensagem(c.mensagem);
			setInicio(c.inicio ?? "");
			setFim(c.fim ?? "");
		});
	useEffect(() => {
		carregar().catch((e) => setMsg({ ok: false, texto: (e as Error).message }));
	}, []);

	// Reconverte a prévia quando muda o arquivo ou o contraste
	useEffect(() => {
		if (!arquivo) return;
		let url = "";
		converterLogo(arquivo, limiar)
			.then((blob) => {
				url = URL.createObjectURL(blob);
				setNovoLogo({ blob, url });
			})
			.catch(() => setMsg({ ok: false, texto: "Não consegui abrir essa imagem. Use PNG ou JPG." }));
		return () => {
			if (url) URL.revokeObjectURL(url);
		};
	}, [arquivo, limiar]);

	if (!cfg) return null;

	async function salvarLogo() {
		if (!novoLogo) return;
		if (novoLogo.blob.size > 200 * 1024) return setMsg({ ok: false, texto: "O logotipo convertido passou de 200 KB. Use uma imagem mais simples." });
		setOcupado(true);
		setMsg(null);
		try {
			// primeiro a versão colorida da tela; o envio do cupom é que troca a versão nos aparelhos
			if (arquivo) await api("/tenant/cupom/logo/tela", { method: "PUT", body: await logoParaTela(arquivo) });
			const r = await api<{ devnota: string }>("/tenant/cupom/logo", { method: "PUT", body: novoLogo.blob });
			setArquivo(null);
			setNovoLogo(null);
			if (inputArquivo.current) inputArquivo.current.value = "";
			setMsg({ ok: true, texto: `Logotipo salvo. ${r.devnota}` });
			await carregar();
			onSalvo();
		} catch (e) {
			setMsg({ ok: false, texto: (e as Error).message });
		} finally {
			setOcupado(false);
		}
	}

	async function removerLogo() {
		setOcupado(true);
		setMsg(null);
		try {
			const r = await api<{ devnota: string }>("/tenant/cupom/logo", { method: "DELETE" });
			setConfirmarRemocao(false);
			setMsg({ ok: true, texto: `Logotipo removido. ${r.devnota}` });
			await carregar();
			onSalvo();
		} catch (e) {
			setMsg({ ok: false, texto: (e as Error).message });
		} finally {
			setOcupado(false);
		}
	}

	async function salvarMensagem() {
		setOcupado(true);
		setMsg(null);
		try {
			await api("/tenant/cupom", { method: "PUT", body: { mensagem, inicio: inicio || null, fim: fim || null } });
			setMsg({ ok: true, texto: mensagem.trim() ? "Mensagem salva" : "Mensagem removida" });
			await carregar();
			onSalvo();
		} catch (e) {
			setMsg({ ok: false, texto: (e as Error).message });
		} finally {
			setOcupado(false);
		}
	}

	const logoAtual = cfg.logoVersao ? `/api/tenant/cupom/logo?v=${cfg.logoVersao}` : null;
	const linhas = mensagem.split("\n").length;
	const vigente = mensagemVigente({ cupom_mensagem: mensagem, cupom_msg_inicio: inicio || null, cupom_msg_fim: fim || null });
	const mudouMensagem = mensagem !== cfg.mensagem || (inicio || null) !== cfg.inicio || (fim || null) !== cfg.fim;
	const exemplo: CupomDados = {
		...cab, data: new Date().toISOString(), cpf: null, descontoCent: 0, totalCent: 1250, fiscal: null,
		itens: [{ descricao: "PRODUTO DE EXEMPLO", qtd: "1", un: "UN", unit: 1250, total: 1250 }],
		pagamentos: [{ forma: "DINHEIRO", valorCent: 1250, trocoCent: 0 }],
		mensagem: mensagem.trim() || null,
	};

	return (
		<section className="space-y-4 rounded-xl bg-white p-5 shadow">
			<div>
				<h2 className="text-lg font-semibold">Cupom: logotipo e mensagem</h2>
				<p className="text-sm text-slate-500">Saem no cupom fiscal (NFC-e) e no gerencial. Na NFC-e, a mensagem vai no campo de informações de interesse do contribuinte, que a lei permite.</p>
			</div>

			<div className="grid gap-5 md:grid-cols-[1fr_auto]">
				<div className="space-y-5">
					<div className="space-y-2">
						<h3 className="font-medium">Logotipo</h3>
						{logoAtual && !novoLogo && (
							<div className="flex items-center gap-3">
								<img src={logoAtual} alt="Logotipo atual" className="max-h-16 rounded border bg-white p-1" />
								{confirmarRemocao ? (
									<span className="flex items-center gap-2 text-sm">
										Remover o logotipo?
										<button type="button" disabled={ocupado} onClick={removerLogo} className="rounded bg-red-600 px-2 py-1 text-white">Sim, remover</button>
										<button type="button" onClick={() => setConfirmarRemocao(false)} className="rounded bg-slate-200 px-2 py-1">Não</button>
									</span>
								) : (
									<button type="button" onClick={() => setConfirmarRemocao(true)} className="text-sm text-red-700 underline">Remover</button>
								)}
							</div>
						)}
						<input
							ref={inputArquivo}
							type="file"
							accept="image/png,image/jpeg"
							onChange={(e) => {
								setMsg(null);
								setArquivo(e.target.files?.[0] ?? null);
								if (!e.target.files?.[0]) setNovoLogo(null);
							}}
							className="block text-sm"
						/>
						<p className="text-xs text-slate-500">PNG ou JPG. O PDV converte para preto e branco, como a impressora térmica imprime. Logotipos simples, com fundo branco, ficam melhores.</p>
						{novoLogo && (
							<div className="space-y-2 rounded-lg bg-slate-50 p-3">
								<img src={novoLogo.url} alt="Prévia do logotipo" className="max-h-24 bg-white" />
								<label className="flex items-center gap-2 text-sm">
									Mais claro
									<input type="range" min={60} max={240} step={10} value={limiar} onChange={(e) => setLimiar(Number(e.target.value))} />
									Mais escuro
								</label>
								<div className="flex gap-2">
									<button type="button" disabled={ocupado} onClick={salvarLogo} className="rounded bg-slate-900 px-3 py-1.5 text-sm font-semibold text-white disabled:opacity-50">
										Usar este logotipo
									</button>
									<button
										type="button"
										onClick={() => {
											setArquivo(null);
											setNovoLogo(null);
											if (inputArquivo.current) inputArquivo.current.value = "";
										}}
										className="rounded bg-slate-200 px-3 py-1.5 text-sm"
									>
										Cancelar
									</button>
								</div>
							</div>
						)}
					</div>

					<div className="space-y-2">
						<div className="flex items-center justify-between">
							<h3 className="font-medium">Mensagem</h3>
							<button
								type="button"
								onClick={() => {
									const p = periodoFestas();
									setMensagem("Boas Festas e um próspero Ano Novo!");
									setInicio(p.inicio);
									setFim(p.fim);
								}}
								className="text-sm text-emerald-700 underline"
							>
								Usar "Boas Festas"
							</button>
						</div>
						<textarea
							value={mensagem}
							onChange={(e) => setMensagem(e.target.value.split("\n").slice(0, 3).join("\n"))}
							maxLength={200}
							rows={3}
							placeholder="Ex.: Obrigado pela preferência! · Aberto de seg. a sáb., 7h às 20h"
							className={campo}
						/>
						<p className="text-xs text-slate-500">{linhas}/3 linhas · {mensagem.length}/200 caracteres</p>
						<div className="grid grid-cols-2 gap-3">
							<label className="text-sm">
								Mostrar a partir de
								<input type="date" value={inicio} onChange={(e) => setInicio(e.target.value)} className={campo} />
							</label>
							<label className="text-sm">
								Até
								<input type="date" value={fim} onChange={(e) => setFim(e.target.value)} className={campo} />
							</label>
						</div>
						<p className="text-xs text-slate-500">
							Sem datas, a mensagem sai sempre. {mensagem.trim() && !vigente ? <b className="text-amber-700">Fora do período: hoje ela não sai no cupom.</b> : null}
						</p>
						<button type="button" disabled={ocupado || !mudouMensagem} onClick={salvarMensagem} className="rounded bg-slate-900 px-3 py-1.5 text-sm font-semibold text-white disabled:opacity-40">
							Salvar mensagem
						</button>
					</div>
				</div>

				<div>
					<p className="mb-1 text-xs font-medium text-slate-500">Prévia do cupom</p>
					<div className="previa-cupom w-[72mm] rounded border bg-white p-[2mm] shadow-inner">
						<Cupom id="previa-cupom" dados={exemplo} logo={novoLogo?.url ?? logoAtual} />
					</div>
				</div>
			</div>

			{msg && <p className={`rounded p-2 text-sm ${msg.ok ? "bg-emerald-50 text-emerald-800" : "bg-red-50 text-red-800"}`}>{msg.texto}</p>}
		</section>
	);
}
