import { useMemo, useState } from "react";
import { api, brl, type Me } from "../lib/api";
import type { Cliente } from "../lib/clientes";
import { brCodePix, normalizarChavePix, novoTxid } from "../lib/pix";
import { CAMPOS_COBRANCA, FIADO_MSG_MAX, MODELO_COBRANCA_PADRAO, linkWhatsApp, montarMensagemCobranca } from "../lib/cobranca-fiado";

const nomeLoja = (me: Me) => me.tenant.nome_fantasia || me.tenant.razao_social;

/** Dados de um cliente para a mensagem, com o Pix copia e cola no valor exato da dívida. */
function dadosDe(me: Me, c: Pick<Cliente, "nome" | "saldo_cent">) {
	const chave = normalizarChavePix(me.tenant.chave_pix ?? "");
	const pix = chave
		? brCodePix({ chave: chave.chave, nome: nomeLoja(me), cidade: me.tenant.municipio || "BRASIL", valorCent: c.saldo_cent, txid: novoTxid() })
		: null;
	return { nome: c.nome, loja: nomeLoja(me), saldo: brl(c.saldo_cent), chavePix: chave?.chave ?? null, pixCopiaECola: pix, telefoneLoja: me.tenant.telefone ?? null };
}

function Janela({ titulo, onFechar, children }: { titulo: string; onFechar: () => void; children: React.ReactNode }) {
	return (
		<div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-3" onMouseDown={(e) => e.target === e.currentTarget && onFechar()}>
			<div role="dialog" aria-modal="true" aria-label={titulo} className="max-h-[92vh] w-full max-w-lg overflow-auto rounded-xl bg-white p-4 shadow-xl" onKeyDown={(e) => e.key === "Escape" && onFechar()}>
				<div className="flex items-start justify-between gap-2">
					<h2 className="text-lg font-semibold">{titulo}</h2>
					<button onClick={onFechar} className="rounded px-2 text-slate-400 hover:bg-slate-100" aria-label="Fechar">
						✕
					</button>
				</div>
				{children}
			</div>
		</div>
	);
}

/** Gerente: texto padrão da cobrança, com prévia usando um cliente de verdade. */
export function EditorMensagemCobranca({
	me, modelo, exemplo, onSalvo, onFechar,
}: { me: Me; modelo: string | null; exemplo: Cliente | null; onSalvo: (m: string | null) => void; onFechar: () => void }) {
	const [texto, setTexto] = useState(modelo?.trim() ? modelo : MODELO_COBRANCA_PADRAO);
	const [erro, setErro] = useState("");
	const [salvando, setSalvando] = useState(false);
	const dados = useMemo(() => dadosDe(me, exemplo ?? { nome: "Maria da Silva", saldo_cent: 8500 }), [me, exemplo]);
	const previa = montarMensagemCobranca(texto, dados);

	async function salvar() {
		setErro("");
		setSalvando(true);
		try {
			const igualPadrao = texto.trim() === MODELO_COBRANCA_PADRAO;
			const r = await api<{ mensagem: string | null }>("/tenant/cobranca-fiado", { method: "PUT", body: { mensagem: igualPadrao ? "" : texto } });
			onSalvo(r.mensagem);
		} catch (e) {
			setErro((e as Error).message);
			setSalvando(false);
		}
	}

	return (
		<Janela titulo="Mensagem de cobrança do fiado" onFechar={onFechar}>
			<p className="mt-1 text-sm text-slate-500">É o texto que vai pelo WhatsApp quando você clica em Cobrar no WhatsApp. Vale para todos os clientes.</p>
			<textarea
				value={texto}
				onChange={(e) => setTexto(e.target.value)}
				maxLength={FIADO_MSG_MAX}
				rows={7}
				className="mt-3 w-full rounded border border-slate-300 px-3 py-2 text-sm focus:border-slate-900 focus:outline-none"
			/>
			<div className="text-right text-xs text-slate-400">
				{texto.length}/{FIADO_MSG_MAX}
			</div>
			<div className="mt-1 text-xs text-slate-600">
				<b>Campos automáticos</b> (clique para inserir):
				<div className="mt-1 flex flex-wrap gap-1">
					{CAMPOS_COBRANCA.map((c) => (
						<button
							key={c.campo}
							type="button"
							title={c.descricao}
							onClick={() => setTexto((t) => (t.length + c.campo.length <= FIADO_MSG_MAX ? `${t}${/\s$/.test(t) || !t ? "" : " "}${c.campo}` : t))}
							className="rounded bg-slate-100 px-2 py-1 font-mono hover:bg-slate-200"
						>
							{c.campo}
						</button>
					))}
				</div>
				<ul className="mt-2 space-y-0.5 text-slate-500">
					{CAMPOS_COBRANCA.map((c) => (
						<li key={c.campo}>
							<span className="font-mono">{c.campo}</span>: {c.descricao}
						</li>
					))}
				</ul>
				{!dados.chavePix && (
					<p className="mt-2 rounded bg-amber-50 p-2 text-amber-900">
						A loja não tem chave Pix cadastrada (engrenagem › Configurações), então os parágrafos com {"{chave_pix}"} ou {"{pix}"} não vão na mensagem.
					</p>
				)}
			</div>
			<div className="mt-3 text-xs font-medium text-slate-500">Prévia{exemplo ? ` com ${exemplo.nome}` : ""}</div>
			<div className="mt-1 whitespace-pre-wrap break-words rounded-lg bg-emerald-50 p-3 text-sm text-slate-800">{previa}</div>
			{erro && <p className="mt-2 rounded bg-red-50 p-2 text-sm text-red-700">{erro}</p>}
			<div className="mt-4 flex flex-wrap justify-between gap-2">
				<button type="button" onClick={() => setTexto(MODELO_COBRANCA_PADRAO)} className="rounded px-3 py-2 text-sm text-slate-600 hover:bg-slate-100">
					Restaurar padrão
				</button>
				<div className="flex gap-2">
					<button type="button" onClick={onFechar} className="rounded px-3 py-2 text-sm ring-1 ring-slate-200 hover:bg-slate-50">
						Cancelar
					</button>
					<button type="button" disabled={salvando || !texto.trim()} onClick={salvar} className="rounded bg-slate-900 px-4 py-2 text-sm font-semibold text-white disabled:opacity-50">
						{salvando ? "Salvando…" : "Salvar"}
					</button>
				</div>
			</div>
		</Janela>
	);
}

/** Cobrança de um cliente: mensagem pronta, ajustável só desta vez, e o Pix copia e cola em mensagem separada. */
export function CobrarWhatsApp({
	me, cliente, modelo, onEditarModelo, onFechar,
}: { me: Me; cliente: Cliente; modelo: string | null; onEditarModelo?: () => void; onFechar: () => void }) {
	const dados = useMemo(() => dadosDe(me, cliente), [me, cliente]);
	const [texto, setTexto] = useState(() => montarMensagemCobranca(modelo, dados));
	const tel = cliente.telefone ?? "";

	return (
		<Janela titulo={`Cobrar ${cliente.nome.split(" ")[0]} no WhatsApp`} onFechar={onFechar}>
			<p className="mt-1 text-sm text-slate-500">
				Deve <b className="text-amber-700">{brl(cliente.saldo_cent)}</b>. Se quiser, ajuste o texto só para esta cobrança.
			</p>
			<textarea
				value={texto}
				onChange={(e) => setTexto(e.target.value)}
				rows={8}
				className="mt-3 w-full rounded border border-slate-300 px-3 py-2 text-sm focus:border-slate-900 focus:outline-none"
			/>
			<a
				href={linkWhatsApp(tel, texto)}
				target="_blank"
				rel="noreferrer"
				className={`mt-2 block rounded bg-emerald-600 px-3 py-2.5 text-center font-semibold text-white hover:bg-emerald-500 ${texto.trim() ? "" : "pointer-events-none opacity-50"}`}
			>
				Abrir no WhatsApp
			</a>
			{dados.pixCopiaECola && (
				<div className="mt-3 rounded-lg bg-slate-50 p-3 text-sm">
					<b>Pix copia e cola de {brl(cliente.saldo_cent)}</b>
					<p className="mt-0.5 text-xs text-slate-500">
						Vai numa mensagem separada, só com o código, para o cliente copiar inteiro e colar no app do banco. O dinheiro cai na chave Pix da loja; confira no extrato e
						lance o pagamento em Receber.
					</p>
					<a
						href={linkWhatsApp(tel, dados.pixCopiaECola)}
						target="_blank"
						rel="noreferrer"
						className="mt-2 block rounded px-3 py-2 text-center font-medium text-emerald-700 ring-1 ring-emerald-600 hover:bg-emerald-50"
					>
						Enviar o código Pix no WhatsApp
					</a>
				</div>
			)}
			<div className="mt-3 flex justify-between text-sm">
				{onEditarModelo ? (
					<button type="button" onClick={onEditarModelo} className="text-slate-600 hover:underline">
						Editar mensagem padrão
					</button>
				) : (
					<span />
				)}
				<button type="button" onClick={onFechar} className="rounded px-3 py-1.5 ring-1 ring-slate-200 hover:bg-slate-50">
					Fechar
				</button>
			</div>
		</Janela>
	);
}
