import { useEffect, useState, type FormEvent } from "react";
import { api } from "../lib/api";

interface Tenant {
	cnpj: string; razao_social: string; nome_fantasia: string | null; ie: string | null; uf: string; regime: string;
	ambiente: "SANDBOX" | "HOMOLOGACAO" | "PRODUCAO"; serie_nfce: number; chave_pix: string | null;
	devnota_company_uuid: string | null; devnota_token_proprio: number;
}

const input = "w-full rounded border border-slate-300 px-3 py-2 focus:border-slate-900 focus:outline-none";
const AMBIENTES = [
	{ v: "SANDBOX", t: "Treino (sandbox)", d: "Notas fictícias, sem certificado e sem SEFAZ. Para aprender a usar." },
	{ v: "HOMOLOGACAO", t: "Homologação", d: "Vai à SEFAZ de teste, com seu certificado. Sem valor fiscal." },
	{ v: "PRODUCAO", t: "Produção", d: "Notas fiscais reais, com valor fiscal." },
] as const;

export default function Configuracoes({ onSalvo }: { onSalvo: () => void }) {
	const [t, setT] = useState<Tenant | null>(null);
	const [tokenPlataforma, setTokenPlataforma] = useState(false);
	const [msg, setMsg] = useState<{ ok: boolean; texto: string } | null>(null);
	const [diag, setDiag] = useState<{ ok: boolean; mensagem: string } | null>(null);
	const [testando, setTestando] = useState(false);

	const carregar = () =>
		api<{ tenant: Tenant; devnotaTokenPlataforma: boolean }>("/tenant").then((r) => {
			setT(r.tenant);
			setTokenPlataforma(r.devnotaTokenPlataforma);
		});
	useEffect(() => {
		carregar();
	}, []);

	async function salvar(e: FormEvent<HTMLFormElement>) {
		e.preventDefault();
		setMsg(null);
		const f = Object.fromEntries(new FormData(e.currentTarget)) as Record<string, string>;
		if (f.ambiente === "PRODUCAO" && t?.ambiente !== "PRODUCAO" && !confirm("Ativar PRODUÇÃO? A partir daqui as NFC-e terão valor fiscal.")) return;
		try {
			await api("/tenant", {
				method: "PUT",
				body: {
					nomeFantasia: f.nomeFantasia,
					ie: f.ie.replace(/\D/g, ""),
					ambiente: f.ambiente,
					serieNfce: Number(f.serieNfce),
					chavePix: f.chavePix,
					devnotaCompanyUuid: f.devnotaCompanyUuid.trim(),
					...(f.devnotaToken ? { devnotaToken: f.devnotaToken.trim() } : {}),
				},
			});
			setMsg({ ok: true, texto: "Configurações salvas" });
			setDiag(null);
			await carregar();
			onSalvo();
		} catch (err) {
			setMsg({ ok: false, texto: (err as Error).message });
		}
	}

	async function testar() {
		setTestando(true);
		setDiag(null);
		try {
			setDiag(await api<{ ok: boolean; mensagem: string }>("/tenant/devnota"));
		} catch (err) {
			setDiag({ ok: false, mensagem: (err as Error).message });
		} finally {
			setTestando(false);
		}
	}

	if (!t) return <p className="p-6 text-slate-500">Carregando…</p>;

	return (
		<div className="h-full overflow-auto p-3">
			<form key={JSON.stringify(t)} onSubmit={salvar} className="mx-auto max-w-2xl space-y-4">
				<section className="space-y-2 rounded-xl bg-white p-5 shadow">
					<h2 className="text-lg font-semibold">Loja</h2>
					<p className="text-sm text-slate-500">
						{t.razao_social} · CNPJ {t.cnpj} · {t.uf} · {t.regime === "MEI" ? "MEI" : t.regime === "SIMPLES" ? "Simples Nacional" : "Regime Normal"}
					</p>
					<label className="block text-sm">
						Nome fantasia (aparece no cupom)
						<input name="nomeFantasia" defaultValue={t.nome_fantasia ?? ""} className={input} />
					</label>
					<div className="grid grid-cols-2 gap-2">
						<label className="block text-sm">
							Inscrição Estadual
							<input name="ie" defaultValue={t.ie ?? ""} className={input} />
						</label>
						<label className="block text-sm">
							Chave Pix da loja
							<input name="chavePix" defaultValue={t.chave_pix ?? ""} placeholder="CNPJ, e-mail, telefone ou aleatória" className={input} />
						</label>
					</div>
				</section>

				<section className="space-y-3 rounded-xl bg-white p-5 shadow">
					<h2 className="text-lg font-semibold">NFC-e</h2>
					<div className="grid gap-2">
						{AMBIENTES.map((a) => (
							<label key={a.v} className="flex cursor-pointer gap-3 rounded-lg border p-3 has-[:checked]:border-slate-900 has-[:checked]:bg-slate-50">
								<input type="radio" name="ambiente" value={a.v} defaultChecked={t.ambiente === a.v} />
								<span>
									<strong>{a.t}</strong>
									<span className="block text-xs text-slate-500">{a.d}</span>
								</span>
							</label>
						))}
					</div>
					<label className="block w-32 text-sm">
						Série da NFC-e
						<input name="serieNfce" type="number" min={1} max={999} defaultValue={t.serie_nfce} className={input} />
					</label>
				</section>

				<section className="space-y-2 rounded-xl bg-white p-5 shadow">
					<h2 className="text-lg font-semibold">Integração DevNota</h2>
					<p className="text-xs text-slate-500">
						Cadastre a empresa em app.devnota.com.br (CNPJ, IE, certificado A1 e CSC da NFC-e) e copie o UUID dela aqui.
						No modo Treino o UUID é opcional.
					</p>
					<label className="block text-sm">
						UUID da empresa na DevNota
						<input name="devnotaCompanyUuid" defaultValue={t.devnota_company_uuid ?? ""} placeholder="ex.: 550e8400-e29b-41d4-a716-446655440000" className={`${input} font-mono`} />
					</label>
					<label className="block text-sm">
						Token de API próprio da loja (opcional)
						<input name="devnotaToken" type="password" autoComplete="off" placeholder={t.devnota_token_proprio ? "•••••• (configurado — deixe vazio para manter)" : tokenPlataforma ? "vazio = usa o token da plataforma" : "cole o token da DevNota"} className={`${input} font-mono`} />
					</label>
					<p className="text-xs text-slate-500">
						Token da plataforma: {tokenPlataforma ? "configurado" : "não configurado"} · Token próprio: {t.devnota_token_proprio ? "configurado" : "não"}
					</p>
					<button type="button" onClick={testar} disabled={testando} className="rounded bg-slate-200 px-3 py-1.5 text-sm hover:bg-slate-300 disabled:opacity-50">
						{testando ? "Testando…" : "Testar conexão com a DevNota"}
					</button>
					{diag && <p className={`rounded p-2 text-sm ${diag.ok ? "bg-emerald-50 text-emerald-800" : "bg-red-50 text-red-800"}`}>{diag.mensagem}</p>}
				</section>

				{msg && <p className={`rounded p-2 text-sm ${msg.ok ? "bg-emerald-50 text-emerald-800" : "bg-red-50 text-red-800"}`}>{msg.texto}</p>}
				<button className="w-full rounded-xl bg-slate-900 py-3 font-semibold text-white">Salvar configurações</button>
			</form>
		</div>
	);
}
