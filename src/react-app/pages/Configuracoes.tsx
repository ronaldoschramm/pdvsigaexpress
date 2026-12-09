import { useEffect, useState, type FormEvent } from "react";
import { api } from "../lib/api";
import CadastroFiscal from "./CadastroFiscal";
import ReformaTributaria from "./ReformaTributaria";
import PersonalizarCupom from "./PersonalizarCupom";
import ProximaNfce from "./ProximaNfce";
import Inutilizacao from "./Inutilizacao";
import ImpressoraConfig from "./ImpressoraConfig";
import PlanoLoja from "./PlanoLoja";
import Adicionais from "../components/Adicionais";
import PixAutomatico from "../components/PixAutomatico";
import { normalizarChavePix } from "../lib/pix";
import { cabecalhoLoja, telefoneFmt } from "../lib/cupomLoja";

interface Tenant {
	cnpj: string; razao_social: string; nome_fantasia: string | null; ie: string | null; uf: string; regime: string;
	ambiente: "SANDBOX" | "HOMOLOGACAO" | "PRODUCAO"; cobranca?: string; serie_nfce: number; chave_pix: string | null;
	devnota_company_uuid: string | null; devnota_token_proprio: number;
	telefone: string | null; logradouro: string | null; numero: string | null; complemento: string | null; bairro: string | null; municipio: string | null; cep: string | null;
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
		const pix = f.chavePix.trim() ? normalizarChavePix(f.chavePix) : null;
		if (f.chavePix.trim() && !pix) return setMsg({ ok: false, texto: "Chave Pix inválida. Use CPF, CNPJ, e-mail, celular com DDD ou a chave aleatória." });
		f.chavePix = pix?.chave ?? "";
		if (f.ambiente === "PRODUCAO" && t?.ambiente !== "PRODUCAO" && !confirm("Ativar PRODUÇÃO? A partir daqui as NFC-e terão valor fiscal.")) return;
		try {
			await api("/tenant", {
				method: "PUT",
				body: {
					nomeFantasia: f.nomeFantasia,
					ambiente: f.ambiente,
					serieNfce: Number(f.serieNfce),
					chavePix: f.chavePix,
						telefone: f.telefone,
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
		<div className="h-full overflow-auto p-2 sm:p-3">
			<div className="mx-auto mb-4 max-w-2xl">
				<PlanoLoja onMudou={onSalvo} />
				<div className="mt-4"><Adicionais onMudou={onSalvo} /></div>
			</div>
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
					<label className="block text-sm">
						Telefone / WhatsApp da loja (aparece no cupom)
						<input name="telefone" type="tel" inputMode="tel" defaultValue={t.telefone ? telefoneFmt(t.telefone) : ""} placeholder="(11) 98765-4321" className={input} />
					</label>
					<p className="text-xs text-slate-500">
						O endereço que sai no cupom vem do <strong>Cadastro fiscal</strong> (mais abaixo):{" "}
						{cabecalhoLoja(t).endereco.join(" · ") || "ainda não preenchido"}.
					</p>
					<label className="block text-sm">
						Chave Pix da loja
						<input name="chavePix" defaultValue={t.chave_pix ?? ""} placeholder="CNPJ, e-mail, telefone ou aleatória" className={input} />
						<span className="mt-1 block text-xs text-slate-500">Mostra o QR Code do Pix com o valor na hora de receber. O dinheiro cai direto na conta da loja.</span>
					</label>
				</section>

				<section className="space-y-3 rounded-xl bg-white p-5 shadow">
					<h2 className="text-lg font-semibold">NFC-e</h2>
					<div className="grid gap-2">
						{AMBIENTES.map((a) => {
							// teste grátis: produção só depois de assinar um plano
							const bloqueado = a.v === "PRODUCAO" && t.cobranca === "TESTE" && t.ambiente !== "PRODUCAO";
							return (
								<label key={a.v} className={`flex gap-3 rounded-lg border p-3 has-[:checked]:border-slate-900 has-[:checked]:bg-slate-50 ${bloqueado ? "cursor-not-allowed opacity-60" : "cursor-pointer"}`}>
									<input type="radio" name="ambiente" value={a.v} defaultChecked={t.ambiente === a.v} disabled={bloqueado} />
									<span>
										<strong>{a.t}</strong>
										<span className="block text-xs text-slate-500">{bloqueado ? "Disponível depois de assinar um plano (Configurações › Plano). No teste grátis, use Treino ou Homologação." : a.d}</span>
									</span>
								</label>
							);
						})}
					</div>
					<label className="block w-32 text-sm">
						Série da NFC-e
						<input name="serieNfce" type="number" min={1} max={999} defaultValue={t.serie_nfce} className={input} />
					</label>
					<ProximaNfce key={t.serie_nfce} />
					<Inutilizacao key={`inut-${t.serie_nfce}-${t.ambiente}`} />
				</section>

				<section className="space-y-2 rounded-xl bg-white p-5 shadow">
					<h2 className="text-lg font-semibold">Ambiente criptografado</h2>
					<div className="text-sm">
						Empresa no ambiente criptografado
						<p className="mt-1 rounded bg-slate-50 px-3 py-2 font-mono text-xs text-slate-700">
							{t.devnota_company_uuid ?? <span className="font-sans text-slate-500">ainda não cadastrada: salve o Cadastro fiscal abaixo</span>}
						</p>
					</div>
					<label className="block text-sm">
						Token de API próprio da loja (opcional)
						<input name="devnotaToken" type="password" autoComplete="off" placeholder={t.devnota_token_proprio ? "•••••• (configurado — deixe vazio para manter)" : tokenPlataforma ? "vazio = usa o token da plataforma" : "cole o token"} className={`${input} font-mono`} />
					</label>
					<p className="text-xs text-slate-500">
						Token da plataforma: {tokenPlataforma ? "configurado" : "não configurado"} · Token próprio: {t.devnota_token_proprio ? "configurado" : "não"}
					</p>
					<button type="button" onClick={testar} disabled={testando} className="rounded bg-slate-200 px-3 py-1.5 text-sm hover:bg-slate-300 disabled:opacity-50">
						{testando ? "Testando…" : "Testar conexão com o ambiente criptografado"}
					</button>
					{diag && <p className={`rounded p-2 text-sm ${diag.ok ? "bg-emerald-50 text-emerald-800" : "bg-red-50 text-red-800"}`}>{diag.mensagem}</p>}
				</section>

				{msg && <p className={`rounded p-2 text-sm ${msg.ok ? "bg-emerald-50 text-emerald-800" : "bg-red-50 text-red-800"}`}>{msg.texto}</p>}
				<button className="w-full rounded-xl bg-slate-900 py-3 font-semibold text-white">Salvar configurações</button>
			</form>
			<div className="mx-auto mt-4 max-w-2xl space-y-4">
				<CadastroFiscal
					onSalvo={() => {
						carregar();
						onSalvo();
					}}
				/>
				<PixAutomatico onSalvo={onSalvo} />
				<ImpressoraConfig cab={cabecalhoLoja(t)} />
				<PersonalizarCupom cab={cabecalhoLoja(t)} onSalvo={onSalvo} />
				<ReformaTributaria />
			</div>
		</div>
	);
}
