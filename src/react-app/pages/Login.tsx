import { useState, type FormEvent } from "react";
import { LogoSiga, NomeProduto } from "../components/Marca";
import { api } from "../lib/api";

const input = "w-full rounded border border-slate-300 px-3 py-2 focus:border-slate-900 focus:outline-none";

export default function Login({ onEntrou }: { onEntrou: () => void }) {
	const [modo, setModo] = useState<"login" | "criar">("login");
	const [erro, setErro] = useState("");
	const [enviando, setEnviando] = useState(false);
	const [regime, setRegime] = useState("SIMPLES");

	async function submit(e: FormEvent<HTMLFormElement>) {
		e.preventDefault();
		setErro("");
		setEnviando(true);
		const f = Object.fromEntries(new FormData(e.currentTarget)) as Record<string, string>;
		try {
			await api(modo === "login" ? "/auth/login" : "/auth/signup", { body: f });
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
				<div className="flex gap-2 text-sm">
					<button type="button" onClick={() => setModo("login")} className={modo === "login" ? "font-semibold underline" : "text-slate-500"}>
						Entrar
					</button>
					<button type="button" onClick={() => setModo("criar")} className={modo === "criar" ? "font-semibold underline" : "text-slate-500"}>
						Criar minha loja
					</button>
				</div>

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
				<input name="email" type="email" placeholder="E-mail" required className={input} />
				<input name="senha" type="password" placeholder="Senha" required minLength={modo === "criar" ? 8 : 1} className={input} />
				{modo === "criar" && <input name="pin" inputMode="numeric" pattern="\d{4}" placeholder="PIN do caixa (4 dígitos)" required className={input} />}

				{erro && <p className="whitespace-pre-line rounded bg-red-50 p-2 text-sm text-red-700">{erro}</p>}
				<button disabled={enviando} className="w-full rounded bg-slate-900 py-2 font-semibold text-white disabled:opacity-50">
					{enviando ? "Aguarde…" : modo === "login" ? "Entrar" : "Criar loja e entrar"}
				</button>
				{modo === "criar" && <p className="text-xs text-slate-500">A loja começa em modo treino (homologação). Nenhuma nota tem valor fiscal até você ativar produção.</p>}
			</form>
		</div>
	);
}
