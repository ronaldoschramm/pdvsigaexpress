import { useEffect, useRef, useState, type FormEvent } from "react";
import { api } from "../lib/api";

interface Cadastro {
	cnpj: string; razao_social: string; nome_fantasia: string | null; ie: string | null; uf: string; regime: string; regime_normal: string | null;
	email_fiscal: string | null; cnae: string | null; cep: string | null; logradouro: string | null; numero: string | null;
	complemento: string | null; bairro: string | null; municipio: string | null; codigo_ibge: string | null;
	devnota_company_uuid: string | null; csc_configurado: number; certificado_validade: string | null;
}
interface Situacao {
	emissor: string; cadastrado: boolean; configurada: boolean; erro: string | null;
	certificado: { tipo: string; validade: string | null } | null;
	prontidao: { sandbox: boolean; homologacao: string[]; producao: string[] } | null;
}

const input = "w-full rounded border border-slate-300 px-3 py-2 focus:border-slate-900 focus:outline-none";
const Msg = ({ m }: { m: { ok: boolean; texto: string } | null }) =>
	m && <p className={`whitespace-pre-line rounded p-2 text-sm ${m.ok ? "bg-emerald-50 text-emerald-800" : "bg-red-50 text-red-800"}`}>{m.texto}</p>;

export function diasParaVencer(validade: string | null): number | null {
	if (!validade) return null;
	return Math.floor((new Date(`${validade}T23:59:59`).getTime() - Date.now()) / 86_400_000);
}

const PENDENCIAS: Record<string, string> = { certificado: "certificado A1", ie: "Inscrição Estadual", csc: "CSC da NFC-e", cadastro: "cadastro", credencial: "credencial da plataforma" };
/** O api() devolve o 422 sem lançar (o caixa usa isso): aqui a recusa vira erro. */
function falhou(r: unknown): string | null {
	const e = r as { erro?: string; detalhes?: string[] };
	return e?.erro ? (e.detalhes?.length ? `${e.erro}\n${e.detalhes.join("\n")}` : e.erro) : null;
}

const pend = (l: string[]) => (l.length ? `falta ${l.map((x) => PENDENCIAS[x] ?? x).join(", ")}` : "pronta ✓");

export default function CadastroFiscal({ onSalvo }: { onSalvo: () => void }) {
	const [cad, setCad] = useState<Cadastro | null>(null);
	const [sit, setSit] = useState<Situacao | null>(null);
	const [msg, setMsg] = useState<{ ok: boolean; texto: string } | null>(null);
	const [msgCert, setMsgCert] = useState<{ ok: boolean; texto: string } | null>(null);
	const [ocupado, setOcupado] = useState(false);
	const [arquivoCert, setArquivoCert] = useState<string | null>(null);
	const form = useRef<HTMLFormElement>(null);

	const carregar = () =>
		api<{ cadastro: Cadastro; devnota: Situacao }>("/tenant/fiscal").then((r) => {
			setCad(r.cadastro);
			setSit(r.devnota);
		});
	useEffect(() => {
		carregar().catch((e) => setMsg({ ok: false, texto: (e as Error).message }));
	}, []);

	/** CEP → endereço e código IBGE (ViaCEP). */
	async function buscarCep(cep: string) {
		const d = cep.replace(/\D/g, "");
		if (d.length !== 8 || !form.current) return;
		try {
			const r = await fetch(`https://viacep.com.br/ws/${d}/json/`).then((x) => x.json());
			if (r.erro) return;
			const f = form.current.elements as unknown as Record<string, HTMLInputElement>;
			if (!f.logradouro.value) f.logradouro.value = r.logradouro ?? "";
			if (!f.bairro.value) f.bairro.value = r.bairro ?? "";
			f.municipio.value = r.localidade ?? "";
			f.codigoIbge.value = r.ibge ?? "";
			if (r.uf && cad && r.uf !== cad.uf) setMsg({ ok: false, texto: `Atenção: o CEP é de ${r.uf}, mas a loja está cadastrada em ${cad.uf}.` });
		} catch {
			/* sem internet: preenche à mão */
		}
	}

	async function salvar(e: FormEvent<HTMLFormElement>) {
		e.preventDefault();
		setMsg(null);
		const f = Object.fromEntries(new FormData(e.currentTarget)) as Record<string, string>;
		const csc = f.cscId || f.cscHomologacao || f.cscProducao
			? { id: f.cscId, ...(f.cscHomologacao ? { homologacao: f.cscHomologacao } : {}), ...(f.cscProducao ? { producao: f.cscProducao } : {}) }
			: null;
		setOcupado(true);
		try {
			const r = await api<{ enviadoDevnota: boolean; aviso?: string; prontidao?: Situacao["prontidao"] }>("/tenant/fiscal", {
				method: "PUT",
				body: {
					razaoSocial: f.razaoSocial, nomeFantasia: f.nomeFantasia || null, ie: f.ie, email: f.email || null, cnae: f.cnae || null,
					cep: f.cep, logradouro: f.logradouro, numero: f.numero, complemento: f.complemento || null, bairro: f.bairro,
					municipio: f.municipio, codigoIbge: f.codigoIbge, regimeNormal: f.regimeNormal || null, csc,
				},
			});
			const erro = falhou(r);
			if (erro) {
				setMsg({ ok: false, texto: `${erro}\n\nOs dados ficaram salvos no PDV, mas não foram aceitos pelo ambiente criptografado. Corrija e salve de novo.` });
				return;
			}
			setMsg({ ok: true, texto: r.enviadoDevnota ? "Cadastro salvo e enviado ao ambiente criptografado" : (r.aviso ?? "Cadastro salvo") });
			await carregar();
			onSalvo();
		} catch (err) {
			setMsg({ ok: false, texto: (err as Error).message });
		} finally {
			setOcupado(false);
		}
	}

	async function enviarCertificado(e: FormEvent<HTMLFormElement>) {
		e.preventDefault();
		setMsgCert(null);
		const el = e.currentTarget;
		const arquivo = (el.elements.namedItem("arquivo") as HTMLInputElement).files?.[0];
		const senhaEl = el.elements.namedItem("senha") as HTMLInputElement;
		if (!arquivo) return setMsgCert({ ok: false, texto: "Escolha o arquivo .pfx ou .p12" });
		if (arquivo.size > 150_000) return setMsgCert({ ok: false, texto: "Arquivo grande demais para um certificado A1" });
		const arquivoBase64 = await new Promise<string>((ok, erro) => {
			const fr = new FileReader();
			fr.onload = () => ok(String(fr.result));
			fr.onerror = () => erro(fr.error);
			fr.readAsDataURL(arquivo);
		});
		setOcupado(true);
		try {
			const r = await api<{ validade: string | null }>("/tenant/fiscal/certificado", { method: "POST", body: { arquivoBase64, senha: senhaEl.value } });
			const erro = falhou(r);
			if (erro) return setMsgCert({ ok: false, texto: erro });
			setMsgCert({ ok: true, texto: `Certificado enviado ao ambiente criptografado${r.validade ? ` · válido até ${r.validade.split("-").reverse().join("/")}` : ""}` });
			el.reset();
			setArquivoCert(null);
			await carregar();
			onSalvo();
		} catch (err) {
			setMsgCert({ ok: false, texto: (err as Error).message });
		} finally {
			senhaEl.value = "";
			setOcupado(false);
		}
	}

	if (!cad) return <section className="rounded-xl bg-white p-5 shadow"><Msg m={msg} />{!msg && <p className="text-slate-500">Carregando cadastro fiscal…</p>}</section>;

	const dias = diasParaVencer(cad.certificado_validade);
	const cadastrado = sit?.cadastrado ?? !!cad.devnota_company_uuid;
	return (
		<>
			<form ref={form} key={JSON.stringify(cad)} onSubmit={salvar} className="space-y-3 rounded-xl bg-white p-5 shadow">
				<div>
					<h2 className="text-lg font-semibold">Cadastro fiscal</h2>
					<p className="text-xs text-slate-500">
						Estes dados vão para o ambiente criptografado que emite as NFC-e da loja.
					</p>
				</div>
				{sit?.prontidao && (
					<div className="rounded bg-slate-50 p-2 text-xs">
						<strong>NFC-e:</strong> Homologação: {pend(sit.prontidao.homologacao)} · Produção: {pend(sit.prontidao.producao)}
					</div>
				)}
				{sit?.erro && <p className="rounded bg-amber-50 p-2 text-xs text-amber-900">Não foi possível consultar o ambiente criptografado: {sit.erro}</p>}
				{!sit?.configurada && <p className="rounded bg-amber-50 p-2 text-xs text-amber-900">O ambiente criptografado ainda não está ligado na plataforma: os dados ficam salvos no PDV e são enviados depois.</p>}

				<div className="grid grid-cols-2 gap-2">
					<label className="col-span-2 block text-sm">Razão social<input name="razaoSocial" required defaultValue={cad.razao_social} className={input} /></label>
					<label className="block text-sm">Nome fantasia<input name="nomeFantasia" defaultValue={cad.nome_fantasia ?? ""} className={input} /></label>
					<label className="block text-sm">Inscrição Estadual<input name="ie" required defaultValue={cad.ie ?? ""} className={input} /></label>
					<label className="block text-sm">E-mail da empresa<input name="email" type="email" defaultValue={cad.email_fiscal ?? ""} className={input} /></label>
					<label className="block text-sm">CNAE principal<input name="cnae" defaultValue={cad.cnae ?? ""} placeholder="7 dígitos" className={input} /></label>
					{cad.regime === "NORMAL" && (
						<label className="col-span-2 block text-sm">
							Regime
							<select name="regimeNormal" required defaultValue={cad.regime_normal ?? ""} className={input}>
								<option value="">Selecione…</option>
								<option value="PRESUMIDO">Lucro Presumido</option>
								<option value="REAL">Lucro Real</option>
							</select>
						</label>
					)}
				</div>

				<h3 className="pt-2 text-sm font-semibold">Endereço</h3>
				<div className="grid grid-cols-6 gap-2">
					<label className="col-span-2 block text-sm">CEP<input name="cep" required defaultValue={cad.cep ?? ""} onBlur={(e) => buscarCep(e.target.value)} className={input} /></label>
					<label className="col-span-4 block text-sm">Logradouro<input name="logradouro" required defaultValue={cad.logradouro ?? ""} className={input} /></label>
					<label className="col-span-1 block text-sm">Nº<input name="numero" required defaultValue={cad.numero ?? ""} className={input} /></label>
					<label className="col-span-2 block text-sm">Complemento<input name="complemento" defaultValue={cad.complemento ?? ""} className={input} /></label>
					<label className="col-span-3 block text-sm">Bairro<input name="bairro" required defaultValue={cad.bairro ?? ""} className={input} /></label>
					<label className="col-span-4 block text-sm">Município<input name="municipio" required defaultValue={cad.municipio ?? ""} className={input} /></label>
					<label className="col-span-2 block text-sm">Cód. IBGE<input name="codigoIbge" required pattern="\d{7}" defaultValue={cad.codigo_ibge ?? ""} title="Preenchido pelo CEP" className={input} /></label>
				</div>

				<h3 className="pt-2 text-sm font-semibold">CSC da NFC-e {cad.csc_configurado ? <span className="font-normal text-emerald-700">· já enviado ✓</span> : null}</h3>
				<p className="text-xs text-slate-500">
					Código de Segurança do Contribuinte, gerado no site da SEFAZ do seu estado. Fica guardado só no ambiente criptografado.
					{cad.csc_configurado ? " Deixe em branco para manter o atual." : ""}
				</p>
				<div className="grid grid-cols-6 gap-2">
					<label className="col-span-1 block text-sm">ID<input name="cscId" placeholder="1" className={input} /></label>
					<label className="col-span-5 block text-sm">CSC de homologação<input name="cscHomologacao" autoComplete="off" className={`${input} font-mono`} /></label>
					<label className="col-span-1" />
					<label className="col-span-5 block text-sm">CSC de produção<input name="cscProducao" autoComplete="off" className={`${input} font-mono`} /></label>
				</div>

				<Msg m={msg} />
				<button disabled={ocupado} className="w-full rounded-xl bg-slate-900 py-3 font-semibold text-white disabled:opacity-50">
					{ocupado ? "Enviando…" : cadastrado ? "Salvar e atualizar no ambiente criptografado" : "Salvar e cadastrar no ambiente criptografado"}
				</button>
			</form>

			<form onSubmit={enviarCertificado} className="space-y-2 rounded-xl bg-white p-5 shadow">
				<h2 className="text-lg font-semibold">Certificado digital A1</h2>
				<p className={`rounded p-2 text-sm ${dias === null ? "bg-slate-50 text-slate-600" : dias < 0 ? "bg-red-50 text-red-800" : dias <= 30 ? "bg-amber-50 text-amber-900" : "bg-emerald-50 text-emerald-800"}`}>
					{dias === null
						? "Nenhum certificado enviado."
						: dias < 0
							? `Certificado VENCIDO em ${cad.certificado_validade!.split("-").reverse().join("/")}. Envie o novo.`
							: `Válido até ${cad.certificado_validade!.split("-").reverse().join("/")} (${dias} dias).`}
				</p>
				<p className="text-xs text-slate-500">
					O arquivo e a senha vão direto para o ambiente criptografado, que guarda o certificado protegido. O PDV não grava nenhum dos dois.
				</p>
				{!cadastrado ? (
					<p className="rounded bg-amber-50 p-2 text-sm text-amber-900">
						{sit && !sit.configurada
							? "O envio do certificado abre quando o ambiente criptografado estiver ligado na plataforma. Fale com o suporte."
							: "Preencha o cadastro fiscal acima e clique em \"Salvar e cadastrar no ambiente criptografado\". O envio do certificado abre logo depois (o CSC não é necessário para isso)."}
					</p>
				) : (
					<div className="space-y-2">
						<label
							className={`flex cursor-pointer flex-col items-center justify-center gap-1 rounded-xl border-2 border-dashed p-6 text-center transition ${
								arquivoCert ? "border-emerald-500 bg-emerald-50" : "border-sky-400 bg-sky-50 hover:border-sky-600 hover:bg-sky-100"
							}`}
						>
							<span className="text-3xl" aria-hidden>{arquivoCert ? "✅" : "📄"}</span>
							{arquivoCert ? (
								<>
									<span className="font-semibold text-emerald-800">{arquivoCert}</span>
									<span className="text-xs text-emerald-700">Clique para trocar o arquivo</span>
								</>
							) : (
								<>
									<span className="font-semibold text-sky-900">Clique aqui para escolher o certificado</span>
									<span className="text-xs text-sky-800">Arquivo .pfx ou .p12 (certificado A1)</span>
								</>
							)}
							<input
								name="arquivo" type="file" accept=".pfx,.p12" required className="sr-only"
								onChange={(e) => setArquivoCert(e.target.files?.[0]?.name ?? null)}
							/>
						</label>
						<label className="block text-sm">Senha do certificado<input name="senha" type="password" autoComplete="off" required className={input} /></label>
						<button disabled={ocupado} className="w-full rounded bg-slate-900 py-2 font-semibold text-white disabled:opacity-50">
							{ocupado ? "Enviando…" : "Enviar certificado"}
						</button>
					</div>
				)}
				<Msg m={msgCert} />
			</form>
		</>
	);
}
