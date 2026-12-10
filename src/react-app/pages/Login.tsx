import { useState, type FormEvent } from "react";
import { LogoSiga, NomeProduto } from "../components/Marca";
import { api } from "../lib/api";

const input = "w-full rounded border border-slate-300 px-3 py-2 focus:border-slate-900 focus:outline-none";

/** Campo de senha com o "olhinho" para mostrar/esconder o que foi digitado. */
function CampoSenha(props: { name: string; placeholder: string; minLength?: number; autoFocus?: boolean; autoComplete?: string }) {
	const [ver, setVer] = useState(false);
	return (
		<div className="relative">
			<input {...props} type={ver ? "text" : "password"} required className={`${input} pr-11`} />
			<button
				type="button"
				onClick={() => setVer((v) => !v)}
				aria-label={ver ? "Esconder senha" : "Mostrar senha"}
				title={ver ? "Esconder senha" : "Mostrar senha"}
				className="absolute inset-y-0 right-0 grid w-11 place-items-center text-slate-400 hover:text-slate-700"
			>
				<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className="size-5" aria-hidden>
					<path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12Z" />
					<circle cx="12" cy="12" r="3" />
					{ver && <path d="M3 3l18 18" />}
				</svg>
			</button>
		</div>
	);
}

export default function Login({ onEntrou }: { onEntrou: () => void }) {
	// Link do site (…/?cadastro) abre direto o cadastro da loja
	const [modo, setModo] = useState<"login" | "criar" | "esqueci">(() => (new URLSearchParams(location.search).has("cadastro") ? "criar" : "login"));
	const [aviso, setAviso] = useState("");
	const [erro, setErro] = useState("");
	const [enviando, setEnviando] = useState(false);
	const [regime, setRegime] = useState("SIMPLES");

	async function submit(e: FormEvent<HTMLFormElement>) {
		e.preventDefault();
		setErro("");
		setAviso("");
		setEnviando(true);
		const f = Object.fromEntries(new FormData(e.currentTarget)) as Record<string, string>;
		try {
			if (modo === "esqueci") {
				const r = await api<{ devLink?: string }>("/auth/esqueci", { body: { email: f.email } });
				if (r.devLink) console.info("Link de nova senha (só no dev):", r.devLink);
				return setAviso(`Se ${f.email} tiver acesso ao PDV, enviamos um e-mail com o link para criar uma nova senha. Ele vale por 1 hora; confira também o spam.`);
			}
			await api(modo === "login" ? "/auth/login" : "/auth/signup", { body: modo === "criar" ? { ...f, aceiteTermos: f.aceiteTermos === "on" } : f });
			onEntrou();
		} catch (err) {
			setErro((err as Error).message);
		} finally {
			setEnviando(false);
		}
	}

	return (
		<div className="grid min-h-full place-items-center p-4">
			<form onSubmit={submit} className="w-full max-w-md space-y-3 rounded-xl bg-white p-6 shadow">
				<h1 className="flex items-center gap-3 pb-2 text-2xl">
					<LogoSiga className="size-11" />
					<NomeProduto />
				</h1>
				<p className="font-semibold">{modo === "criar" ? "Criar minha loja" : modo === "esqueci" ? "Esqueci minha senha" : "Entrar"}</p>

				{modo === "criar" && (
					<>
						<input name="cnpj" placeholder="CNPJ" required className={input} />
						<input name="razaoSocial" placeholder="Razão social" required className={input} />
						<input name="nomeFantasia" placeholder="Nome fantasia" className={input} />
						<div className="flex gap-2">
							<input name="uf" placeholder="UF" maxLength={2} required className={`${input} w-20 uppercase`} />
							<select name="regime" className={input} value={regime} onChange={(e) => setRegime(e.target.value)}>
								<option value="MEI">MEI (Microempreendedor Individual)</option>
								<option value="SIMPLES">Simples Nacional (ME/EPP)</option>
								<option value="NORMAL">Regime Normal (Lucro Presumido/Real)</option>
							</select>
						</div>
						{regime === "MEI" && (
							<div className="space-y-1 rounded bg-amber-50 p-3 text-xs text-amber-900">
								<p>
									<strong>MEI:</strong> as notas saem com o regime específico de MEI (CRT 4).
								</p>
								<p>Para emitir NFC-e você precisa de Inscrição Estadual ativa no seu estado.</p>
								<p>
									Em geral o MEI não é obrigado a emitir nota para consumidor pessoa física: nesses casos use a <strong>venda gerencial (F8)</strong> e emita NFC-e quando o cliente pedir. Confirme as regras do seu estado com o contador.
								</p>
							</div>
						)}
						<hr />
						<input name="nome" placeholder="Seu nome" required className={input} />
					</>
				)}
				{modo === "esqueci" && <p className="text-sm text-slate-600">Informe o e-mail que você usa para entrar. Vamos mandar um link para criar uma nova senha.</p>}
				<input name="email" type="email" placeholder="E-mail" required className={input} />
				{modo !== "esqueci" && (
					<CampoSenha
						key={modo}
						name="senha"
						placeholder={modo === "criar" ? "Senha (mínimo 8 caracteres)" : "Senha"}
						minLength={modo === "criar" ? 8 : 1}
						autoComplete={modo === "criar" ? "new-password" : "current-password"}
					/>
				)}
				{modo === "criar" && <input name="pin" inputMode="numeric" pattern="\d{4}" placeholder="PIN do caixa (4 dígitos)" required className={input} />}
				{modo === "criar" && (
					<label className="flex items-start gap-2 text-sm">
						<input type="checkbox" name="aceiteTermos" required className="mt-1" />
						<span>
							Li e aceito os{" "}
							<a href="/termos" target="_blank" rel="noreferrer" className="underline">Termos de Uso</a> e a{" "}
							<a href="/privacidade" target="_blank" rel="noreferrer" className="underline">Política de Privacidade</a>.
						</span>
					</label>
				)}
				{aviso && <p className="rounded bg-emerald-50 p-2 text-sm text-emerald-800">{aviso}</p>}

				{erro && <p className="whitespace-pre-line rounded bg-red-50 p-2 text-sm text-red-700">{erro}</p>}
				<button disabled={enviando} className="w-full rounded bg-slate-900 py-2 font-semibold text-white disabled:opacity-50">
					{enviando ? "Aguarde…" : modo === "login" ? "Entrar" : modo === "esqueci" ? "Enviar link" : "Criar loja e entrar"}
				</button>
				{modo === "login" && (
					<>
						<button type="button" onClick={() => (setModo("esqueci"), setErro(""))} className="w-full text-center text-sm text-slate-500 underline">
							Esqueci minha senha
						</button>
						<div className="border-t pt-3 text-center text-sm text-slate-500">
							Ainda não usa o PDV?
							<button type="button" onClick={() => (setModo("criar"), setErro(""), setAviso(""))} className="mt-2 w-full rounded border border-slate-900 py-2 font-semibold text-slate-900 hover:bg-slate-50">
								Criar minha loja
							</button>
						</div>
						<a href="/cozinha" className="block text-center text-xs text-slate-400 underline">
							Este aparelho é a tela da cozinha
						</a>
					</>
				)}
				{modo === "esqueci" && (
					<button type="button" onClick={() => (setModo("login"), setErro(""), setAviso(""))} className="w-full text-center text-sm text-slate-500 underline">
						Voltar para o login
					</button>
				)}
				{modo === "criar" && (
					<>
						<p className="text-xs text-slate-500">A loja começa em modo treino (homologação). Nenhuma nota tem valor fiscal até você ativar produção.</p>
						<button type="button" onClick={() => (setModo("login"), setErro(""))} className="w-full text-center text-sm text-slate-500 underline">
							Já tenho loja: entrar
						</button>
					</>
				)}
			</form>
		</div>
	);
}

/** Tela aberta pelo link do e-mail (/?redefinir=TOKEN): cria a nova senha e já entra. */
export function RedefinirSenha({ token, onPronto }: { token: string; onPronto: () => void }) {
	const [erro, setErro] = useState("");
	const [enviando, setEnviando] = useState(false);

	async function submit(e: FormEvent<HTMLFormElement>) {
		e.preventDefault();
		const f = Object.fromEntries(new FormData(e.currentTarget)) as Record<string, string>;
		if (f.senha !== f.confirma) return setErro("As duas senhas não são iguais");
		setErro("");
		setEnviando(true);
		try {
			await api("/auth/redefinir", { body: { token, senha: f.senha } });
			onPronto();
		} catch (err) {
			setErro((err as Error).message);
		} finally {
			setEnviando(false);
		}
	}

	return (
		<div className="grid min-h-full place-items-center p-4">
			<form onSubmit={submit} className="w-full max-w-md space-y-3 rounded-xl bg-white p-6 shadow">
				<h1 className="flex items-center gap-3 pb-2 text-2xl">
					<LogoSiga className="size-11" />
					<NomeProduto />
				</h1>
				<p className="font-semibold">Criar nova senha</p>
				<CampoSenha name="senha" placeholder="Nova senha (mínimo 8 caracteres)" minLength={8} autoFocus autoComplete="new-password" />
				<CampoSenha name="confirma" placeholder="Repita a nova senha" minLength={8} autoComplete="new-password" />
				{erro && <p className="rounded bg-red-50 p-2 text-sm text-red-700">{erro}</p>}
				<button disabled={enviando} className="w-full rounded bg-slate-900 py-2 font-semibold text-white disabled:opacity-50">
					{enviando ? "Aguarde…" : "Salvar e entrar"}
				</button>
				<a href="/" className="block text-center text-sm text-slate-500 underline">Voltar para o login</a>
			</form>
		</div>
	);
}
