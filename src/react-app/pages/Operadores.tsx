import { useEffect, useState, type FormEvent } from "react";
import { api, type Me } from "../lib/api";

interface Usuario {
	id: string; nome: string; email: string | null; papel: "GERENTE" | "OPERADOR";
	limite_desconto_pct: number; ativo: number; tem_pin: number; criado_em: string;
}

const campo = "w-full rounded-xl border-0 bg-slate-50 px-3 py-2.5 ring-1 ring-slate-200 focus:bg-white focus:outline-none focus:ring-2 focus:ring-emerald-500";
const iniciais = (n: string) => n.split(/\s+/).map((p) => p[0]).slice(0, 2).join("").toUpperCase();

export default function Operadores({ me }: { me: Me }) {
	const [lista, setLista] = useState<Usuario[] | null>(null);
	const [editando, setEditando] = useState<Usuario | "novo" | null>(null);
	const [aviso, setAviso] = useState<{ ok: boolean; texto: string } | null>(null);

	const carregar = () => api<{ users: Usuario[] }>("/users").then((r) => setLista(r.users));
	useEffect(() => {
		carregar().catch((e) => setAviso({ ok: false, texto: (e as Error).message }));
	}, []);

	async function alternarAtivo(u: Usuario) {
		setAviso(null);
		try {
			await api(`/users/${u.id}`, { method: "PUT", body: { ativo: !u.ativo } });
			setAviso({ ok: true, texto: u.ativo ? `${u.nome} desativado: não consegue mais entrar` : `${u.nome} reativado` });
			await carregar();
		} catch (e) {
			setAviso({ ok: false, texto: (e as Error).message });
		}
	}

	return (
		<div className="h-full overflow-auto p-2 sm:p-4">
			<div className="mx-auto max-w-4xl space-y-4">
				<div className="flex items-end justify-between">
					<div>
						<h1 className="text-2xl font-semibold">Operadores</h1>
						<p className="text-sm text-slate-500">Quem opera o caixa. Cada pessoa entra com o próprio PIN em ⚙ › "Trocar operador" (ou tecla F12).</p>
					</div>
					<button onClick={() => { setEditando("novo"); setAviso(null); }} className="rounded-xl bg-emerald-600 px-4 py-2.5 font-semibold text-white shadow-sm hover:bg-emerald-500">
						+ Novo operador
					</button>
				</div>

				{aviso && <p className={`rounded-xl px-4 py-2.5 text-sm ${aviso.ok ? "bg-emerald-50 text-emerald-900" : "bg-red-50 text-red-900"}`}>{aviso.texto}</p>}

				{editando && (
					<Formulario
						usuario={editando === "novo" ? null : editando}
						souEu={editando !== "novo" && editando.id === me.user.id}
						onCancelar={() => setEditando(null)}
						onSalvo={async (texto) => {
							setEditando(null);
							setAviso({ ok: true, texto });
							await carregar();
						}}
					/>
				)}

				<div className="overflow-x-auto rounded-2xl bg-white shadow-sm ring-1 ring-slate-200">
					{lista === null ? (
						<p className="p-8 text-center text-slate-400">Carregando…</p>
					) : (
						<table className="w-full text-sm">
							<thead className="text-left text-xs uppercase tracking-wider text-slate-400">
								<tr>
									<th className="px-3 py-3 font-medium sm:px-5">Pessoa</th>
									<th className="hidden font-medium sm:table-cell">Papel</th>
									<th className="hidden pr-6 text-right font-medium md:table-cell">Limite de desconto</th>
									<th className="hidden font-medium sm:table-cell">Acesso</th>
									<th className="px-5 text-right font-medium" />
								</tr>
							</thead>
							<tbody>
								{lista.map((u) => (
									<tr key={u.id} className={`border-t border-slate-100 ${u.ativo ? "" : "text-slate-400"}`}>
										<td className="px-3 py-3 sm:px-5">
											<div className="flex items-center gap-3">
												<span className={`grid size-9 place-items-center rounded-full text-xs font-bold ${!u.ativo ? "bg-slate-100" : u.papel === "GERENTE" ? "bg-slate-900 text-white" : "bg-emerald-50 text-emerald-700"}`}>
													{iniciais(u.nome)}
												</span>
												<div>
													<div className="font-medium">
														{u.nome} {u.id === me.user.id && <span className="text-xs font-normal text-slate-400">(você)</span>}
													</div>
													<div className="text-xs text-slate-400">{u.email ?? "entra só com PIN"}</div>
												</div>
											</div>
										</td>
										<td className="hidden sm:table-cell">{u.papel === "GERENTE" ? "Gerente" : "Operador"}</td>
										<td className="hidden pr-6 text-right tabular-nums md:table-cell">{u.limite_desconto_pct}%</td>
										<td className="hidden sm:table-cell">
											<span className={`rounded-full px-2.5 py-0.5 text-xs font-medium ${u.ativo ? "bg-emerald-100 text-emerald-800" : "bg-slate-100 text-slate-500"}`}>
												{u.ativo ? "Ativo" : "Desativado"}
											</span>
										</td>
										<td className="px-2 text-right sm:px-5">
											<div className="flex flex-wrap justify-end gap-1">
												<button onClick={() => { setEditando(u); setAviso(null); }} className="rounded-lg px-3 py-1.5 font-medium text-slate-700 hover:bg-slate-100">
													Editar
												</button>
												{u.id !== me.user.id && (
													<button onClick={() => alternarAtivo(u)} className={`rounded-lg px-3 py-1.5 font-medium ${u.ativo ? "text-red-700 hover:bg-red-50" : "text-emerald-700 hover:bg-emerald-50"}`}>
														{u.ativo ? "Desativar" : "Reativar"}
													</button>
												)}
											</div>
										</td>
									</tr>
								))}
							</tbody>
						</table>
					)}
				</div>
				<p className="text-xs text-slate-500">
					Desativar não apaga o histórico de vendas da pessoa. O PIN fica bloqueado por 15 minutos após 5 tentativas erradas; para liberar antes, troque o PIN aqui.
				</p>
			</div>
		</div>
	);
}

function Formulario({ usuario, souEu, onCancelar, onSalvo }: { usuario: Usuario | null; souEu: boolean; onCancelar: () => void; onSalvo: (texto: string) => void }) {
	const [papel, setPapel] = useState<"GERENTE" | "OPERADOR">(usuario?.papel ?? "OPERADOR");
	const [erro, setErro] = useState("");
	const [ocupado, setOcupado] = useState(false);

	async function salvar(e: FormEvent<HTMLFormElement>) {
		e.preventDefault();
		const f = Object.fromEntries(new FormData(e.currentTarget)) as Record<string, string>;
		setErro("");
		if (f.pin && f.pin !== f.pin2) return setErro("Os dois PINs não conferem");
		setOcupado(true);
		try {
			const limite = Number(f.limite);
			if (usuario) {
				await api(`/users/${usuario.id}`, {
					method: "PUT",
					body: { nome: f.nome, papel, limiteDescontoPct: limite, ...(f.pin ? { pin: f.pin } : {}) },
				});
				onSalvo(`${f.nome} atualizado${f.pin ? " (PIN trocado)" : ""}`);
			} else {
				await api("/users", {
					body: {
						nome: f.nome, pin: f.pin, papel, limiteDescontoPct: limite,
						...(papel === "GERENTE" && f.email ? { email: f.email, senha: f.senha } : {}),
					},
				});
				onSalvo(`${f.nome} cadastrado. Já pode entrar em ⚙ › "Trocar operador" (ou F12).`);
			}
		} catch (err) {
			setErro((err as Error).message);
		} finally {
			setOcupado(false);
		}
	}

	return (
		<form onSubmit={salvar} className="space-y-4 rounded-2xl bg-white p-5 shadow-sm ring-1 ring-slate-200">
			<h2 className="text-lg font-semibold">{usuario ? `Editar ${usuario.nome}` : "Novo operador"}</h2>
			<div className="grid gap-3 md:grid-cols-2">
				<label className="block text-sm font-medium text-slate-600">
					Nome
					<input name="nome" required minLength={2} maxLength={60} defaultValue={usuario?.nome} autoFocus className={`${campo} mt-1`} />
				</label>
				<div className="text-sm font-medium text-slate-600">
					Papel
					<div className="mt-1 grid grid-cols-2 gap-1 rounded-xl bg-slate-100 p-1">
						{(["OPERADOR", "GERENTE"] as const).map((p) => (
							<button
								key={p}
								type="button"
								disabled={souEu}
								onClick={() => setPapel(p)}
								className={`rounded-lg py-1.5 ${papel === p ? "bg-white shadow" : "text-slate-500"} disabled:cursor-not-allowed`}
							>
								{p === "GERENTE" ? "Gerente" : "Operador"}
							</button>
						))}
					</div>
				</div>
				<label className="block text-sm font-medium text-slate-600">
					Limite de desconto por venda (%)
					<input name="limite" type="number" min={0} max={100} required defaultValue={usuario?.limite_desconto_pct ?? (papel === "GERENTE" ? 100 : 5)} className={`${campo} mt-1`} />
				</label>
				<div className="grid grid-cols-2 gap-2">
					<label className="block text-sm font-medium text-slate-600">
						{usuario ? "Novo PIN" : "PIN"}
						<input name="pin" type="password" inputMode="numeric" pattern="\d{4,6}" title="4 a 6 números" required={!usuario} autoComplete="new-password" placeholder={usuario ? "manter" : "4 a 6 números"} className={`${campo} mt-1`} />
					</label>
					<label className="block text-sm font-medium text-slate-600">
						Repita o PIN
						<input name="pin2" type="password" inputMode="numeric" pattern="\d{4,6}" required={!usuario} autoComplete="new-password" className={`${campo} mt-1`} />
					</label>
				</div>
				{!usuario && papel === "GERENTE" && (
					<>
						<label className="block text-sm font-medium text-slate-600">
							E-mail para login (opcional)
							<input name="email" type="email" autoComplete="off" className={`${campo} mt-1`} />
						</label>
						<label className="block text-sm font-medium text-slate-600">
							Senha do login (se informar e-mail)
							<input name="senha" type="password" minLength={8} autoComplete="new-password" className={`${campo} mt-1`} />
						</label>
					</>
				)}
			</div>
			<p className="text-xs text-slate-500">
				Operador: vende, aplica desconto até o limite e vê as últimas vendas. Gerente: também cadastra produtos, cancela vendas, vê o esperado do caixa e altera configurações.
			</p>
			{erro && <p className="rounded-xl bg-red-50 px-3 py-2 text-sm text-red-800">{erro}</p>}
			<div className="flex justify-end gap-2">
				<button type="button" onClick={onCancelar} className="rounded-xl px-4 py-2 font-medium text-slate-600 hover:bg-slate-100">Cancelar</button>
				<button disabled={ocupado} className="rounded-xl bg-slate-900 px-5 py-2 font-semibold text-white disabled:opacity-50">{ocupado ? "Salvando…" : "Salvar"}</button>
			</div>
		</form>
	);
}
