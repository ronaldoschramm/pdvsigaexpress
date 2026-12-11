import { useCallback, useEffect, useState, type FormEvent } from "react";
import { api, type Me } from "../lib/api";

/**
 * Suporte técnico (engrenagem). O que aparece depende do plano (src/worker/lib/suporte.ts):
 * - R$ 29 ou mais: o assistente de IA abre na hora, com chamado por e-mail e pela plataforma acima dele;
 * - abaixo de R$ 29: chamado por e-mail e pela plataforma;
 * - Grátis: chamado pela plataforma.
 * Os chamados da plataforma vão para a equipe da Sigacerto (CRM), que responde por aqui com número de atendimento.
 */

const CATEGORIAS = [
	"Nota fiscal (NFC-e / NF-e)",
	"Certificado digital e cadastro fiscal",
	"Caixa e vendas",
	"Produtos e estoque",
	"Financeiro",
	"Plano, cobrança e adicionais",
	"Impressora e equipamentos",
	"Acesso e usuários",
	"Outro",
];

type Status = "aberto" | "em_atendimento" | "aguardando_cliente" | "resolvido" | "fechado";
const STATUS: Record<Status, { t: string; cls: string }> = {
	aberto: { t: "Aberto", cls: "bg-red-100 text-red-800" },
	em_atendimento: { t: "Em atendimento", cls: "bg-sky-100 text-sky-800" },
	aguardando_cliente: { t: "Aguardando sua resposta", cls: "bg-amber-100 text-amber-900" },
	resolvido: { t: "Resolvido", cls: "bg-emerald-100 text-emerald-800" },
	fechado: { t: "Fechado", cls: "bg-slate-200 text-slate-700" },
};

interface Chamado {
	id: number; category: string; subject: string; status: Status; requester_name: string;
	assigned_name: string | null; unread_client: 0 | 1; created_at: string; updated_at: string;
}
interface Mensagem { id: number; author_type: "cliente" | "suporte"; author_name: string; body: string; created_at: string }

type Canal = "CHATBOT" | "EMAIL" | "PLATAFORMA";
interface Canais {
	nivel: "PLATAFORMA" | "EMAIL" | "COMPLETO";
	canais: Canal[];
	slaHoras: number;
	prazoSeAbrirAgora: string;
	plano: string;
	chatbotPronto: boolean;
	emailUsuario: string | null;
}

/** Formulário aberto: chamado pela plataforma ou por e-mail, às vezes já preenchido pelo assistente. */
interface FormAberto { tipo: "plataforma" | "email"; assunto?: string; mensagem?: string }

const input = "w-full rounded border border-slate-300 px-3 py-2 focus:border-slate-900 focus:outline-none";

/** "AAAA-MM-DD HH:MM:SS" (UTC, do CRM) → data e hora locais. */
function quando(v: string) {
	const d = new Date(v.includes("T") ? v : `${v.replace(" ", "T")}Z`);
	return Number.isNaN(d.getTime()) ? v : d.toLocaleString("pt-BR", { day: "2-digit", month: "2-digit", year: "numeric", hour: "2-digit", minute: "2-digit" });
}

const Selo = ({ s }: { s: Status }) => <span className={`inline-block whitespace-nowrap rounded-full px-2 py-0.5 text-xs font-semibold ${STATUS[s]?.cls ?? ""}`}>{STATUS[s]?.t ?? s}</span>;

export default function Suporte({ me }: { me: Me }) {
	const [canais, setCanais] = useState<Canais | null>(null);
	const [chamados, setChamados] = useState<Chamado[] | null>(null);
	const [aberto, setAberto] = useState<number | null>(null);
	const [form, setForm] = useState<FormAberto | null>(null);
	const [enviadoEmail, setEnviadoEmail] = useState<{ protocolo: string; prazo: string; emailResposta: string } | null>(null);
	const [erro, setErro] = useState<string | null>(null);

	const carregar = useCallback(async () => {
		try {
			const r = await api<{ tickets: Chamado[] }>("/suporte");
			setChamados(r.tickets);
			setErro(null);
		} catch (e) {
			setErro((e as Error).message);
			setChamados([]);
		}
	}, []);
	useEffect(() => {
		carregar();
		api<Canais>("/suporte/canais")
			.then(setCanais)
			// sem a resposta, vale o mínimo: chamado pela plataforma
			.catch(() => setCanais({ nivel: "PLATAFORMA", canais: ["PLATAFORMA"], slaHoras: 12, prazoSeAbrirAgora: "", plano: "", chatbotPronto: false, emailUsuario: null }));
	}, [carregar]);

	const temChatbot = !!canais?.canais.includes("CHATBOT");
	const temEmail = !!canais?.canais.includes("EMAIL");
	const gerente = me.user.papel === "GERENTE";

	if (aberto !== null) return <Detalhe id={aberto} onVoltar={() => { setAberto(null); carregar(); }} />;

	return (
		<div className="mx-auto max-w-4xl space-y-4 p-4">
			<div>
				<h1 className="text-xl font-semibold">Suporte técnico</h1>
				{canais && (
					<p className="text-sm text-slate-500">
						{temChatbot && canais.chatbotPronto ? "Tire sua dúvida agora com o assistente abaixo. " : ""}
						A equipe da Sigacerto responde os chamados {temEmail ? "por e-mail e pela plataforma" : "pela plataforma"} em até{" "}
						<b>{canais.slaHoras} horas úteis</b> (seg. a sex., das 8h às 18h)
						{canais.prazoSeAbrirAgora ? <>: aberto agora, resposta até <b>{canais.prazoSeAbrirAgora}</b></> : null}.
					</p>
				)}
			</div>

			{canais && (
				<div className="flex flex-wrap gap-2">
					<button onClick={() => { setForm({ tipo: "plataforma" }); setEnviadoEmail(null); }} className="rounded-lg bg-slate-900 px-4 py-2 font-semibold text-white">
						+ Abrir chamado na plataforma
					</button>
					{temEmail && (
						<button onClick={() => { setForm({ tipo: "email" }); setEnviadoEmail(null); }} className="rounded-lg bg-white px-4 py-2 font-semibold text-slate-900 ring-1 ring-slate-300 hover:bg-slate-50">
							Enviar por e-mail
						</button>
					)}
				</div>
			)}

			{form && (
				<FormChamado
					key={`${form.tipo}-${form.assunto ?? ""}`}
					me={me}
					tipo={form.tipo}
					inicial={form}
					emailPadrao={canais?.emailUsuario ?? null}
					onCancelar={() => setForm(null)}
					onCriado={(id) => { setForm(null); setAberto(id); }}
					onEmailEnviado={(r) => { setForm(null); setEnviadoEmail(r); }}
				/>
			)}

			{enviadoEmail && (
				<p className="rounded-xl bg-emerald-50 p-4 text-sm text-emerald-900">
					E-mail enviado à equipe da Sigacerto. Protocolo <b>{enviadoEmail.protocolo}</b>. A resposta chega em <b>{enviadoEmail.emailResposta}</b> até <b>{enviadoEmail.prazo}</b>.
				</p>
			)}

			{temChatbot && (canais!.chatbotPronto ? (
				<Assistente onChamado={(assunto, mensagem, tipo) => { setEnviadoEmail(null); setForm({ tipo, assunto, mensagem }); }} />
			) : (
				<p className="rounded-xl bg-amber-50 p-3 text-sm text-amber-900">O assistente de IA está temporariamente indisponível. Abra um chamado pela plataforma ou por e-mail.</p>
			))}

			{canais && !temChatbot && gerente && (
				<p className="rounded-xl bg-sky-50 p-3 text-sm text-sky-900">
					{temEmail ? "" : "Com um plano pago, o suporte também atende por e-mail, em até 8 horas úteis. "}
					A partir do plano de R$ 29, você tem um assistente com IA que responde na hora e resposta da equipe em até 6 horas úteis. Veja em engrenagem › Plano e adicionais.
				</p>
			)}

			{erro && <p className="rounded bg-red-50 p-3 text-sm text-red-800">{erro}</p>}

			<section className="rounded-xl bg-white shadow">
				<h2 className="border-b border-slate-100 px-4 py-3 font-semibold">Meus chamados</h2>
				{chamados === null ? (
					<p className="p-4 text-slate-500">Carregando…</p>
				) : chamados.length === 0 ? (
					<p className="p-4 text-slate-500">Nenhum chamado aberto até agora.</p>
				) : (
					<ul className="divide-y divide-slate-100">
						{chamados.map((c) => (
							<li key={c.id}>
								<button onClick={() => setAberto(c.id)} className="flex w-full flex-wrap items-center gap-x-3 gap-y-1 px-4 py-3 text-left hover:bg-slate-50">
									<span className="font-mono text-sm font-semibold text-slate-700">#{c.id}</span>
									<span className={`min-w-0 flex-1 truncate ${c.unread_client ? "font-semibold" : ""}`}>
										{c.unread_client ? <span className="mr-1.5 inline-block size-2 rounded-full bg-red-500" title="Resposta nova" /> : null}
										{c.subject}
									</span>
									<Selo s={c.status} />
									<span className="w-full text-xs text-slate-500 sm:w-auto">
										{c.category} · atualizado em {quando(c.updated_at)}
									</span>
								</button>
							</li>
						))}
					</ul>
				)}
			</section>
		</div>
	);
}

/**
 * Assistente de IA (projeto sigacerto-chatbot-livre) num iframe. O PDV pede um token assinado
 * (vale 2 horas) e o chatbot responde só a esta loja. Quando a pessoa quer falar com a equipe,
 * o chatbot avisa por postMessage com o resumo da conversa, que preenche o formulário de chamado.
 */
function Assistente({ onChamado }: { onChamado: (assunto: string, mensagem: string, tipo: "plataforma" | "email") => void }) {
	const [sessao, setSessao] = useState<{ url: string; origem: string } | null>(null);
	const [erro, setErro] = useState<string | null>(null);
	const [versao, setVersao] = useState(0);

	useEffect(() => {
		let vivo = true;
		api<{ url?: string; origem?: string; erro?: string }>("/suporte/chatbot", { method: "POST" })
			.then((r) => {
				if (!vivo) return;
				if (!r.url || !r.origem) throw new Error(r.erro || "Não consegui abrir o assistente");
				setSessao({ url: r.url, origem: r.origem });
			})
			.catch((e) => vivo && setErro((e as Error).message));
		return () => { vivo = false; };
	}, [versao]);

	useEffect(() => {
		if (!sessao) return;
		const ouvir = (e: MessageEvent) => {
			if (e.origin !== sessao.origem) return;
			const d = e.data as { tipo?: string; assunto?: unknown; mensagem?: unknown; canal?: unknown };
			if (d?.tipo !== "sigacerto-suporte:chamado") return;
			const assunto = typeof d.assunto === "string" ? d.assunto.slice(0, 150) : "";
			const mensagem = typeof d.mensagem === "string" ? d.mensagem.slice(0, 8000) : "";
			onChamado(assunto, mensagem, d.canal === "email" ? "email" : "plataforma");
			window.scrollTo({ top: 0, behavior: "smooth" });
		};
		window.addEventListener("message", ouvir);
		return () => window.removeEventListener("message", ouvir);
	}, [sessao, onChamado]);

	return (
		<section className="overflow-hidden rounded-xl bg-white shadow">
			<div className="flex items-center justify-between border-b border-slate-100 px-4 py-2 text-sm">
				<span className="font-semibold">Assistente de suporte com IA</span>
				<button onClick={() => { setSessao(null); setErro(null); setVersao((v) => v + 1); }} className="text-slate-500 hover:text-slate-900 hover:underline">
					Nova conversa
				</button>
			</div>
			{erro ? (
				<p className="m-4 rounded bg-red-50 p-3 text-sm text-red-800">{erro}</p>
			) : !sessao ? (
				<p className="p-4 text-slate-500">Abrindo o assistente…</p>
			) : (
				<iframe key={sessao.url} src={sessao.url} title="Assistente de suporte com IA" allow="microphone" className="block h-[65vh] min-h-[420px] w-full border-0" />
			)}
		</section>
	);
}

function FormChamado({
	me, tipo, inicial, emailPadrao, onCancelar, onCriado, onEmailEnviado,
}: {
	me: Me;
	tipo: "plataforma" | "email";
	inicial: FormAberto;
	emailPadrao: string | null;
	onCancelar: () => void;
	onCriado: (id: number) => void;
	onEmailEnviado: (r: { protocolo: string; prazo: string; emailResposta: string }) => void;
}) {
	const [msg, setMsg] = useState<string | null>(null);
	const [enviando, setEnviando] = useState(false);
	const email = tipo === "email";

	async function enviar(e: FormEvent<HTMLFormElement>) {
		e.preventDefault();
		const f = Object.fromEntries(new FormData(e.currentTarget)) as Record<string, string>;
		setEnviando(true);
		setMsg(null);
		const corpo = { categoria: f.categoria, assunto: f.assunto, mensagem: f.mensagem, telefone: f.telefone || null };
		try {
			if (email) {
				const r = await api<{ ok?: boolean; protocolo: string; prazo: string; emailResposta: string; erro?: string; detalhes?: string[] }>("/suporte/email", {
					method: "POST",
					body: { ...corpo, emailResposta: f.emailResposta },
				});
				if (!r.ok) throw new Error(r.detalhes?.join("\n") || r.erro || "Não foi possível enviar o e-mail");
				onEmailEnviado(r);
			} else {
				const r = await api<{ ticket?: { id: number }; erro?: string; detalhes?: string[] }>("/suporte", { method: "POST", body: corpo });
				if (!r.ticket) throw new Error(r.detalhes?.join("\n") || r.erro || "Não foi possível abrir o chamado");
				onCriado(r.ticket.id);
			}
		} catch (err) {
			setMsg((err as Error).message);
		} finally {
			setEnviando(false);
		}
	}

	return (
		<form onSubmit={enviar} className="space-y-3 rounded-xl bg-white p-5 shadow">
			<h2 className="text-lg font-semibold">{email ? "Chamado por e-mail" : "Novo chamado na plataforma"}</h2>
			{inicial.mensagem && <p className="rounded bg-sky-50 p-2 text-xs text-sky-900">O assistente já preencheu o resumo da conversa. Confira e complete antes de enviar.</p>}
			<div className="grid gap-2 sm:grid-cols-2">
				<label className="block text-sm">
					Sobre o quê?
					<select name="categoria" required defaultValue="" className={input}>
						<option value="" disabled>
							Escolha…
						</option>
						{CATEGORIAS.map((c) => (
							<option key={c}>{c}</option>
						))}
					</select>
				</label>
				<label className="block text-sm">
					Telefone ou WhatsApp para contato
					<input name="telefone" inputMode="tel" defaultValue={me.tenant.telefone ?? ""} placeholder="(opcional)" className={input} />
				</label>
				{email && (
					<label className="block text-sm sm:col-span-2">
						E-mail para receber a resposta
						<input name="emailResposta" type="email" required maxLength={120} defaultValue={emailPadrao ?? ""} placeholder="seu@email.com" className={input} />
					</label>
				)}
				<label className="block text-sm sm:col-span-2">
					Assunto
					<input name="assunto" required minLength={3} maxLength={150} defaultValue={inicial.assunto ?? ""} placeholder="Ex.: nota rejeitada ao fechar a venda" className={input} />
				</label>
				<label className="block text-sm sm:col-span-2">
					Descreva o problema
					<textarea
						name="mensagem"
						required
						minLength={10}
						rows={6}
						defaultValue={inicial.mensagem ?? ""}
						placeholder="O que você estava fazendo, o que apareceu na tela (copie a mensagem de erro, se houver) e desde quando acontece."
						className={input}
					/>
				</label>
			</div>
			<p className="text-xs text-slate-500">
				Junto {email ? "com o e-mail" : "com o chamado"} vão o nome da loja, o CNPJ, o plano e o emissor fiscal, para agilizar o atendimento. Nunca enviamos senhas.
			</p>
			{msg && <p className="whitespace-pre-line rounded bg-red-50 p-2 text-sm text-red-800">{msg}</p>}
			<div className="flex gap-2">
				<button disabled={enviando} className="flex-1 rounded-lg bg-slate-900 py-2 font-semibold text-white disabled:opacity-50">
					{enviando ? "Enviando…" : email ? "Enviar e-mail" : "Abrir chamado"}
				</button>
				<button type="button" onClick={onCancelar} className="rounded-lg px-4 py-2 text-slate-600 hover:bg-slate-100">
					Cancelar
				</button>
			</div>
		</form>
	);
}

function Detalhe({ id, onVoltar }: { id: number; onVoltar: () => void }) {
	const [chamado, setChamado] = useState<Chamado | null>(null);
	const [mensagens, setMensagens] = useState<Mensagem[]>([]);
	const [texto, setTexto] = useState("");
	const [erro, setErro] = useState<string | null>(null);
	const [enviando, setEnviando] = useState(false);

	const carregar = useCallback(async () => {
		try {
			const r = await api<{ ticket?: Chamado; messages?: Mensagem[]; erro?: string }>(`/suporte/${id}`);
			if (!r.ticket) throw new Error(r.erro || "Chamado não encontrado");
			setChamado(r.ticket);
			setMensagens(r.messages ?? []);
		} catch (e) {
			setErro((e as Error).message);
		}
	}, [id]);
	useEffect(() => {
		carregar();
		const t = setInterval(carregar, 30_000);
		return () => clearInterval(t);
	}, [carregar]);

	async function responder(e: FormEvent) {
		e.preventDefault();
		if (!texto.trim()) return;
		setEnviando(true);
		setErro(null);
		try {
			const r = await api<{ ticket?: Chamado; messages?: Mensagem[]; erro?: string; detalhes?: string[] }>(`/suporte/${id}/mensagens`, { body: { mensagem: texto } });
			if (!r.ticket) throw new Error(r.detalhes?.join("\n") || r.erro || "Não foi possível enviar");
			setChamado(r.ticket);
			setMensagens(r.messages ?? []);
			setTexto("");
		} catch (err) {
			setErro((err as Error).message);
		} finally {
			setEnviando(false);
		}
	}

	return (
		<div className="mx-auto max-w-3xl space-y-4 p-4">
			<button onClick={onVoltar} className="text-sm text-slate-600 hover:underline">
				← Voltar aos chamados
			</button>
			{!chamado ? (
				erro ? <p className="rounded bg-red-50 p-3 text-sm text-red-800">{erro}</p> : <p className="text-slate-500">Carregando…</p>
			) : (
				<>
					<div className="rounded-xl bg-white p-5 shadow">
						<div className="text-sm text-slate-500">Número do atendimento</div>
						<div className="font-mono text-3xl font-bold text-slate-900">#{chamado.id}</div>
						<h1 className="mt-2 text-lg font-semibold">{chamado.subject}</h1>
						<div className="mt-1 flex flex-wrap items-center gap-2 text-sm text-slate-500">
							<Selo s={chamado.status} />
							<span>{chamado.category}</span>
							<span>· aberto em {quando(chamado.created_at)}</span>
							{chamado.assigned_name && <span>· atendente: {chamado.assigned_name}</span>}
						</div>
					</div>

					<div className="space-y-3">
						{mensagens.map((m) => (
							<div key={m.id} className={`flex ${m.author_type === "cliente" ? "justify-end" : "justify-start"}`}>
								<div className={`max-w-[85%] rounded-xl p-3 shadow-sm ${m.author_type === "cliente" ? "bg-slate-900 text-white" : "bg-white ring-1 ring-sky-200"}`}>
									<div className={`mb-1 text-xs ${m.author_type === "cliente" ? "text-slate-300" : "text-sky-700"}`}>
										<b>{m.author_type === "suporte" ? `${m.author_name} · Suporte Sigacerto` : m.author_name}</b> · {quando(m.created_at)}
									</div>
									<div className="whitespace-pre-wrap break-words text-sm">{m.body}</div>
								</div>
							</div>
						))}
					</div>

					<form onSubmit={responder} className="space-y-2 rounded-xl bg-white p-4 shadow">
						{(chamado.status === "resolvido" || chamado.status === "fechado") && (
							<p className="rounded bg-slate-50 p-2 text-xs text-slate-600">Este chamado foi {chamado.status === "resolvido" ? "resolvido" : "fechado"}. Se o problema voltou, escreva abaixo que ele é reaberto.</p>
						)}
						<textarea value={texto} onChange={(e) => setTexto(e.target.value)} rows={4} placeholder="Escreva sua mensagem para o suporte…" className={input} />
						{erro && <p className="whitespace-pre-line rounded bg-red-50 p-2 text-sm text-red-800">{erro}</p>}
						<button disabled={enviando || !texto.trim()} className="w-full rounded-lg bg-slate-900 py-2 font-semibold text-white disabled:opacity-50">
							{enviando ? "Enviando…" : "Enviar mensagem"}
						</button>
					</form>
				</>
			)}
		</div>
	);
}
