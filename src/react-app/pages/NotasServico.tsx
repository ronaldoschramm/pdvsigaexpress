import { useEffect, useState } from "react";
import { api, brl, parseCent } from "../lib/api";

/** NFS-e (nota de serviço) pelo padrão nacional: serviços da loja, emissão, PDF/XML e cancelamento. */

interface Servico { id: string; descricao: string; ctrib_nac: string; ctrib_mun: string | null; cnae: string | null; cnbs: string | null; aliquota_iss: number | null; valor_cent: number | null; ativo: number }
interface Tomador {
	customerId?: string | null; documento: string; nome: string; email?: string | null; telefone?: string | null; im?: string | null;
	cep: string; logradouro: string; numero: string; complemento?: string | null; bairro: string; municipio: string; codigoIbge: string; uf: string;
}
interface Dados {
	tomador: Tomador; servicoId?: string | null; descricao: string; valorCent: number; descontoCent: number; issRetido: boolean;
	pedido?: string | null; informacoes?: string | null; vencimento?: string | null; lancarFinanceiro: boolean;
}
interface Nota {
	id: string; ambiente: string; status: string; toma_nome: string | null; toma_doc: string | null; descricao: string; total_cent: number; numero: string | null;
	codigo_verificacao: string | null; link_url: string | null; motivo_rejeicao: string | null; autorizado_em: string | null; cancel_motivo: string | null;
	cancelado_em: string | null; criado_em: string; dados?: Dados;
}
interface Config {
	ambiente: string; im: string | null; municipio: string | null; cidade: { atendida: boolean; municipio: string; provedor: string; credenciais: string[] } | null;
	prefeitura: { login: string | null; salvo: boolean; em: string | null };
	cota: { franquia: number; usadas: number; saldo: number; disponivel: number }; avisos: string[]; motivos: Record<string, string>;
}
interface Cliente {
	id: string; nome: string; documento: string | null; telefone: string | null; email: string | null; cep: string | null; logradouro: string | null;
	numero: string | null; complemento: string | null; bairro: string | null; municipio: string | null; codigo_ibge: string | null; uf: string | null;
}

const inp = "w-full rounded-lg border border-slate-300 px-3 py-2 text-sm";
const btn = "rounded-xl px-4 py-2 text-sm font-semibold disabled:opacity-50";
const so = (s: string | null | undefined) => (s ?? "").replace(/\D/g, "");
const centStr = (c: number) => (c / 100).toFixed(2).replace(".", ",");
const dataHoraBr = (d: string | null) => (d ? new Date(d).toLocaleString("pt-BR", { timeZone: "America/Sao_Paulo" }) : "");
const docFmt = (d: string | null) => {
	const x = so(d);
	if (x.length === 11) return x.replace(/(\d{3})(\d{3})(\d{3})(\d{2})/, "$1.$2.$3-$4");
	if (x.length === 14) return x.replace(/(\d{2})(\d{3})(\d{3})(\d{4})(\d{2})/, "$1.$2.$3/$4-$5");
	return d ?? "";
};
const STATUS: Record<string, { txt: string; cor: string }> = {
	RASCUNHO: { txt: "Rascunho", cor: "bg-slate-100 text-slate-700" },
	PROCESSANDO: { txt: "Processando", cor: "bg-amber-100 text-amber-800" },
	AUTORIZADA: { txt: "Autorizada", cor: "bg-emerald-100 text-emerald-800" },
	REJEITADA: { txt: "Rejeitada", cor: "bg-red-100 text-red-800" },
	CANCELANDO: { txt: "Cancelando", cor: "bg-amber-100 text-amber-800" },
	CANCELADA: { txt: "Cancelada", cor: "bg-slate-200 text-slate-600 line-through" },
};
const novo = (): Dados => ({
	tomador: { documento: "", nome: "", email: "", telefone: "", cep: "", logradouro: "", numero: "", complemento: "", bairro: "", municipio: "", codigoIbge: "", uf: "" },
	servicoId: null, descricao: "", valorCent: 0, descontoCent: 0, issRetido: false, pedido: "", informacoes: "", vencimento: null, lancarFinanceiro: true,
});

function CampoValor({ valor, onChange }: { valor: number; onChange: (c: number) => void }) {
	const [txt, setTxt] = useState<string | null>(null);
	return (
		<input value={txt ?? centStr(valor)} inputMode="decimal" className={inp} onFocus={() => setTxt(centStr(valor))} onChange={(e) => setTxt(e.target.value)}
			onBlur={() => { const c = parseCent(txt ?? ""); if (Number.isFinite(c) && c >= 0) onChange(c); setTxt(null); }} />
	);
}

export default function NotasServico({ temFinanceiro }: { temFinanceiro: boolean }) {
	const [cfg, setCfg] = useState<Config | null>(null);
	const [notas, setNotas] = useState<Nota[]>([]);
	const [servicos, setServicos] = useState<Servico[]>([]);
	const [aberta, setAberta] = useState<string | "nova" | null>(null);
	const [aba, setAba] = useState<"notas" | "servicos">("notas");
	const [ajuda, setAjuda] = useState(false);
	const semNfse = cfg?.cidade?.atendida === false;
	const [erro, setErro] = useState("");
	const [versao, setVersao] = useState(0);
	const recarregar = () => setVersao((v) => v + 1);

	useEffect(() => {
		let vivo = true;
		Promise.all([api<Config>("/nfse/config"), api<{ notas: Nota[] }>("/nfse"), api<{ servicos: Servico[] }>("/nfse/servicos")])
			.then(([c, l, s]) => { if (vivo) { setCfg(c); setNotas(l.notas); setServicos(s.servicos); } })
			.catch((e) => vivo && setErro((e as Error).message));
		return () => { vivo = false; };
	}, [versao]);

	if (aberta) return <Editor id={aberta === "nova" ? null : aberta} cfg={cfg} servicos={servicos.filter((s) => s.ativo)} temFinanceiro={temFinanceiro} onFechar={() => { setAberta(null); recarregar(); }} onAbrir={setAberta} />;

	return (
		<div className="space-y-4">
			<div className="flex flex-wrap items-center gap-2">
				<button onClick={() => setAba("notas")} className={`${btn} ${aba === "notas" ? "bg-slate-900 text-white" : "bg-white ring-1 ring-slate-200"}`}>Notas de serviço</button>
				<button onClick={() => setAba("servicos")} className={`${btn} ${aba === "servicos" ? "bg-slate-900 text-white" : "bg-white ring-1 ring-slate-200"}`}>Serviços e configuração</button>
				<button onClick={() => setAjuda((v) => !v)} className={`${btn} ${ajuda ? "bg-sky-100 text-sky-900" : "bg-white text-sky-800 ring-1 ring-sky-200"}`}>? Ajuda</button>
				{aba === "notas" && !semNfse && (
					<button onClick={() => (servicos.some((s) => s.ativo) ? setAberta("nova") : setAba("servicos"))} className={`${btn} ml-auto bg-emerald-600 text-white`}>+ Nova NFS-e</button>
				)}
			</div>
			{ajuda && <Guia onFechar={() => setAjuda(false)} />}
			{erro && <p className="rounded-xl bg-red-50 p-3 text-sm text-red-800">{erro}</p>}
			{cfg?.avisos.map((a) => <p key={a} className="rounded-xl bg-amber-50 p-3 text-sm text-amber-900">{a}</p>)}
			{aba === "servicos" ? (
				<Servicos servicos={servicos} cfg={cfg} onMudou={recarregar} onAjuda={() => setAjuda(true)} />
			) : (
				<>
					{!semNfse && !servicos.some((s) => s.ativo) && <p className="rounded-xl bg-sky-50 p-3 text-sm text-sky-900">Cadastre primeiro os serviços que a loja presta (aba “Serviços e configuração”).</p>}
					<div className="overflow-x-auto rounded-2xl bg-white shadow-sm ring-1 ring-slate-200">
						<table className="w-full text-sm">
							<thead className="bg-slate-50 text-left text-xs text-slate-500">
								<tr><th className="p-3">Número</th><th className="p-3">Tomador</th><th className="p-3">Serviço</th><th className="p-3">Data</th><th className="p-3 text-right">Valor</th><th className="p-3">Situação</th></tr>
							</thead>
							<tbody>
								{notas.map((n) => (
									<tr key={n.id} onClick={() => setAberta(n.id)} className="cursor-pointer border-t border-slate-100 hover:bg-slate-50">
										<td className="p-3 font-mono">{n.numero ?? "—"}</td>
										<td className="p-3">{n.toma_nome || <span className="text-slate-400">consumidor</span>}<div className="text-xs text-slate-500">{docFmt(n.toma_doc)}</div></td>
										<td className="p-3">{n.descricao}</td>
										<td className="p-3">{dataHoraBr(n.autorizado_em ?? n.criado_em)}</td>
										<td className="p-3 text-right font-semibold">{brl(n.total_cent)}</td>
										<td className="p-3"><span className={`rounded-full px-2 py-0.5 text-xs font-semibold ${STATUS[n.status]?.cor ?? ""}`}>{STATUS[n.status]?.txt ?? n.status}</span>{n.ambiente !== "PRODUCAO" && <span className="ml-1 text-xs text-slate-400">{n.ambiente === "SANDBOX" ? "treino" : "homolog."}</span>}</td>
									</tr>
								))}
								{!notas.length && <tr><td colSpan={6} className="p-6 text-center text-slate-500">Nenhuma NFS-e ainda.</td></tr>}
							</tbody>
						</table>
					</div>
				</>
			)}
		</div>
	);
}

function Servicos({ servicos, cfg, onMudou, onAjuda }: { servicos: Servico[]; cfg: Config | null; onMudou: () => void; onAjuda: () => void }) {
	const vazio = { id: "", descricao: "", ctrib_nac: "", ctrib_mun: "", cnae: "", cnbs: "", aliquota: "", valor_cent: 0 };
	const [f, setF] = useState(vazio);
	const [im, setIm] = useState(cfg?.im ?? "");
	const [erro, setErro] = useState("");
	const [aviso, setAviso] = useState("");
	async function salvar() {
		setErro("");
		setAviso("");
		try {
			const aliq = f.aliquota.trim() ? Number(f.aliquota.replace(",", ".")) : null;
			const body = { descricao: f.descricao, ctribNac: f.ctrib_nac, ctribMun: f.ctrib_mun || null, cnae: f.cnae || null, cnbs: f.cnbs || null, aliquotaIss: aliq, valorCent: f.valor_cent || null };
			if (f.id) await api(`/nfse/servicos/${f.id}`, { method: "PUT", body });
			else await api("/nfse/servicos", { body });
			setF(vazio);
			setAviso("Serviço salvo.");
			onMudou();
		} catch (e) {
			setErro((e as Error).message);
		}
	}
	return (
		<div className="space-y-4">
			<div className="space-y-2 rounded-2xl bg-white p-4 shadow-sm ring-1 ring-slate-200">
				<h2 className="font-semibold">Prefeitura</h2>
				{cfg?.cidade && <p className="text-sm text-slate-600">Sua cidade: {cfg.cidade.municipio} · sistema da prefeitura: {cfg.cidade.provedor}</p>}
				<div className="flex flex-wrap items-end gap-2">
					<label className="text-sm">Inscrição municipal da loja<input value={im} onChange={(e) => setIm(e.target.value)} className={`${inp} w-48`} /></label>
					<button onClick={() => api("/nfse/config", { method: "PUT", body: { im } }).then(() => { setAviso("Inscrição municipal salva."); onMudou(); }).catch((e) => setErro((e as Error).message))} className={`${btn} bg-slate-900 text-white`}>Salvar</button>
				</div>
				<LoginPrefeitura key={cfg ? "ok" : "carregando"} cfg={cfg} onMudou={onMudou} />
			</div>
			<div className="space-y-3 rounded-2xl bg-white p-4 shadow-sm ring-1 ring-slate-200">
				<h2 className="font-semibold">{f.id ? "Alterar serviço" : "Novo serviço"}</h2>
				<p className="text-sm text-slate-600">O código de tributação nacional tem 6 números: item e subitem da lista da LC 116 + desdobro (ex.: 14.01.01 = lubrificação, limpeza e revisão de máquinas). Peça ao contador o código certo do seu serviço.{" "}
					<button onClick={() => { onAjuda(); window.scrollTo({ top: 0, behavior: "smooth" }); }} className="font-semibold text-sky-800 underline">Onde acho o código?</button></p>
				<div className="grid gap-3 sm:grid-cols-6">
					<label className="text-sm sm:col-span-3">Descrição<input value={f.descricao} onChange={(e) => setF({ ...f, descricao: e.target.value })} className={inp} placeholder="Manutenção de computadores" /></label>
					<label className="text-sm sm:col-span-1">Cód. nacional<input value={f.ctrib_nac} onChange={(e) => setF({ ...f, ctrib_nac: so(e.target.value).slice(0, 6) })} className={inp} placeholder="140101" /></label>
					<label className="text-sm sm:col-span-1">Cód. municipal<input value={f.ctrib_mun ?? ""} onChange={(e) => setF({ ...f, ctrib_mun: e.target.value })} className={inp} placeholder="opcional" /></label>
					<label className="text-sm sm:col-span-1">Preço<CampoValor valor={f.valor_cent} onChange={(c) => setF({ ...f, valor_cent: c })} /></label>
					<label className="text-sm sm:col-span-2">CNAE<input value={f.cnae ?? ""} onChange={(e) => setF({ ...f, cnae: e.target.value })} className={inp} placeholder="opcional" /></label>
					<label className="text-sm sm:col-span-2">NBS<input value={f.cnbs ?? ""} onChange={(e) => setF({ ...f, cnbs: e.target.value })} className={inp} placeholder="opcional" /></label>
					<label className="text-sm sm:col-span-2">Alíquota do ISS (%)<input value={f.aliquota} onChange={(e) => setF({ ...f, aliquota: e.target.value })} className={inp} placeholder="se a prefeitura pedir" /></label>
				</div>
				<div className="flex gap-2">
					<button onClick={salvar} className={`${btn} bg-emerald-600 text-white`}>Salvar serviço</button>
					{f.id && <button onClick={() => setF(vazio)} className={`${btn} bg-slate-100`}>Cancelar</button>}
				</div>
				{erro && <p className="text-sm text-red-700">{erro}</p>}
				{aviso && <p className="text-sm text-emerald-700">{aviso}</p>}
			</div>
			<div className="overflow-x-auto rounded-2xl bg-white shadow-sm ring-1 ring-slate-200">
				<table className="w-full text-sm">
					<thead className="bg-slate-50 text-left text-xs text-slate-500"><tr><th className="p-3">Serviço</th><th className="p-3">Código</th><th className="p-3 text-right">Preço</th><th /></tr></thead>
					<tbody>
						{servicos.map((s) => (
							<tr key={s.id} className={`border-t border-slate-100 ${s.ativo ? "" : "text-slate-400"}`}>
								<td className="p-3">{s.descricao}</td>
								<td className="p-3 font-mono">{s.ctrib_nac}</td>
								<td className="p-3 text-right">{s.valor_cent ? brl(s.valor_cent) : ""}</td>
								<td className="p-3 text-right">
									<button onClick={() => setF({ id: s.id, descricao: s.descricao, ctrib_nac: s.ctrib_nac, ctrib_mun: s.ctrib_mun ?? "", cnae: s.cnae ?? "", cnbs: s.cnbs ?? "", aliquota: s.aliquota_iss != null ? String(s.aliquota_iss).replace(".", ",") : "", valor_cent: s.valor_cent ?? 0 })} className="mr-3 text-xs font-semibold text-emerald-700">Alterar</button>
									<button onClick={() => api(`/nfse/servicos/${s.id}`, { method: "PUT", body: { descricao: s.descricao, ctribNac: s.ctrib_nac, ctribMun: s.ctrib_mun, cnae: s.cnae, cnbs: s.cnbs, aliquotaIss: s.aliquota_iss, valorCent: s.valor_cent, ativo: !s.ativo } }).then(onMudou)} className="text-xs font-semibold text-slate-600">{s.ativo ? "Desativar" : "Reativar"}</button>
								</td>
							</tr>
						))}
						{!servicos.length && <tr><td colSpan={4} className="p-6 text-center text-slate-500">Nenhum serviço cadastrado.</td></tr>}
					</tbody>
				</table>
			</div>
		</div>
	);
}

/** Guia rápido da NFS-e, em linguagem simples: o que preencher e onde achar cada informação. */
function Guia({ onFechar }: { onFechar: () => void }) {
	const sec = "rounded-xl bg-slate-50 p-3 [&_summary]:cursor-pointer [&_summary]:font-semibold [&_p]:mt-2 [&_li]:mt-1";
	return (
		<div className="space-y-2 rounded-2xl bg-white p-4 text-sm text-slate-700 shadow-sm ring-1 ring-sky-200">
			<div className="flex items-center">
				<h2 className="text-base font-semibold text-slate-900">Como emitir NFS-e: guia rápido</h2>
				<button onClick={onFechar} className="ml-auto text-xs font-semibold text-slate-500">Fechar ajuda ✕</button>
			</div>
			<details className={sec} open>
				<summary>1. Antes da primeira nota</summary>
				<ul className="list-disc pl-5">
					<li><b>Certificado digital A1</b>: o mesmo usado na NFC-e e na NF-e.</li>
					<li><b>Endereço da loja com código IBGE</b>, no Cadastro fiscal. É por ele que o sistema sabe qual prefeitura recebe a nota.</li>
					<li><b>Inscrição municipal</b> da loja (aba “Serviços e configuração”). Está no alvará ou no cadastro da prefeitura; o contador também tem.</li>
					<li><b>Acesso da prefeitura</b>, só se a tela pedir (algumas cidades exigem usuário e senha ou token além do certificado).</li>
					<li><b>Cadastre os serviços</b> que a loja presta, uma vez só. Depois é só escolher na nota.</li>
				</ul>
			</details>
			<details className={sec}>
				<summary>2. Código de tributação nacional (os 6 números)</summary>
				<p>É o código do serviço na lista nacional: <b>item + subitem da lista da Lei Complementar 116 + 2 números de desdobro</b>. Exemplos (confira com o contador):</p>
				<ul className="list-disc pl-5 font-mono text-xs">
					<li>01.07.01 → <span className="font-sans">suporte técnico em informática, instalação e manutenção de programas</span></li>
					<li>06.01.01 → <span className="font-sans">barbearia, cabeleireiro, manicure e pedicure</span></li>
					<li>14.01.01 → <span className="font-sans">conserto, revisão e manutenção de máquinas, veículos e aparelhos</span></li>
				</ul>
				<p><b>Onde achar o seu:</b></p>
				<ul className="list-disc pl-5">
					<li>Numa NFS-e que a loja já emitiu pelo site da prefeitura ou pelo Emissor Nacional: o código aparece na nota.</li>
					<li>Com o contador: ele sabe o código certo para cada atividade da empresa.</li>
					<li>Na lista de serviços do portal da NFS-e Nacional (gov.br/nfse), na documentação técnica.</li>
				</ul>
				<p>Pode digitar com ou sem pontos: “14.01.01” e “140101” dão no mesmo.</p>
			</details>
			<details className={sec}>
				<summary>3. Os outros campos do serviço</summary>
				<ul className="list-disc pl-5">
					<li><b>Código municipal</b>: só se a sua prefeitura usa um código próprio. Na dúvida, deixe em branco.</li>
					<li><b>CNAE</b>: a atividade da empresa, que está no cartão CNPJ. Opcional.</li>
					<li><b>NBS</b>: código de serviço usado na reforma tributária. Opcional por enquanto.</li>
					<li><b>Alíquota do ISS</b>: preencha só se o contador orientar. Em muitas cidades a prefeitura já aplica a alíquota cadastrada da empresa. MEI não precisa.</li>
					<li><b>Preço</b>: só uma sugestão; dá para mudar o valor em cada nota.</li>
				</ul>
			</details>
			<details className={sec}>
				<summary>4. Na hora de emitir</summary>
				<ul className="list-disc pl-5">
					<li><b>Tomador</b> é quem contratou o serviço. Pessoa física pode ficar sem CPF. Empresa (CNPJ) precisa do endereço; o CEP preenche o resto.</li>
					<li><b>Descrição</b>: conte o que foi feito (“Formatação de 3 computadores e troca de HD”). Ela aparece na nota.</li>
					<li><b>ISS retido</b>: marque só quando a empresa tomadora vai pagar o ISS no seu lugar (ela desconta do pagamento). Na dúvida, pergunte ao contador.</li>
					<li><b>Desconto</b> já abate do valor da nota.</li>
					<li><b>Vencimento</b>: se a cobrança é a prazo e a loja usa o Financeiro, a nota vira uma conta a receber.</li>
				</ul>
			</details>
			<details className={sec}>
				<summary>5. Depois de emitida</summary>
				<ul className="list-disc pl-5">
					<li>Envie ao cliente o <b>PDF</b> ou o <b>link da prefeitura</b>. Guarde o <b>XML</b> (ele fica salvo aqui também).</li>
					<li><b>Errou?</b> Cancele com o motivo e emita outra (use “Duplicar” para não digitar tudo de novo). Algumas prefeituras têm prazo para cancelar; depois disso, só pedindo na prefeitura.</li>
					<li><b>Rejeitada?</b> A tela mostra o motivo e como corrigir. Ajuste e emita de novo: nota rejeitada não conta no plano.</li>
					<li>Cada NFS-e autorizada <b>conta nas notas do plano</b>, junto com NFC-e e NF-e.</li>
				</ul>
			</details>
			<details className={sec}>
				<summary>6. Acesso da prefeitura: onde conseguir</summary>
				<p>É o mesmo usuário e senha (ou token) que a empresa usa no site de nota fiscal da prefeitura, o “portal do contribuinte”. Se a loja ainda não tem, peça na prefeitura ou ao contador. Fica guardado criptografado; a senha não aparece mais na tela.</p>
			</details>
		</div>
	);
}

/** Usuário/senha ou token do sistema da prefeitura, para as cidades que exigem além do certificado. */
function LoginPrefeitura({ cfg, onMudou }: { cfg: Config | null; onMudou: () => void }) {
	const pede = cfg?.cidade?.credenciais ?? [];
	// Sem a informação da cidade (modo treino, cidade não consultada): mostra os dois jeitos
	const pedeSenha = !cfg?.cidade || pede.includes("login_senha");
	const pedeToken = !cfg?.cidade || pede.includes("token");
	const [login, setLogin] = useState(cfg?.prefeitura.login ?? "");
	const [senha, setSenha] = useState("");
	const [token, setToken] = useState("");
	const [msg, setMsg] = useState<{ ok: boolean; txt: string } | null>(null);
	const [ocupado, setOcupado] = useState(false);
	const salvo = !!cfg?.prefeitura.salvo;
	if (cfg?.cidade && !pedeSenha && !pedeToken && !salvo) {
		return <p className="border-t border-slate-100 pt-3 text-sm text-slate-600">A prefeitura da sua cidade não pede login próprio: a NFS-e usa o certificado digital da loja.</p>;
	}
	async function enviar(body: Record<string, unknown>, ok: string) {
		setMsg(null);
		setOcupado(true);
		try {
			const r = await api<{ ok: boolean; enviado?: boolean; erro?: string }>("/nfse/prefeitura", { method: "PUT", body });
			if (r.ok === false) setMsg({ ok: false, txt: r.erro ?? "Não foi possível salvar" });
			else {
				setMsg({ ok: true, txt: r.enviado ? `${ok} e enviado ao ambiente criptografado.` : `${ok}.` });
				setSenha("");
				setToken("");
			}
			onMudou();
		} catch (e) {
			setMsg({ ok: false, txt: (e as Error).message });
		} finally {
			setOcupado(false);
		}
	}
	return (
		<div className="space-y-2 border-t border-slate-100 pt-3">
			<h3 className="text-sm font-semibold">Acesso ao sistema da prefeitura</h3>
			<p className="text-xs text-slate-500">
				{cfg?.cidade ? `A prefeitura de ${cfg.cidade.municipio} pede ${[pedeSenha && "usuário e senha", pedeToken && "token"].filter(Boolean).join(" ou ")} para emitir NFS-e. ` : "Só preencha se a sua prefeitura pedir. "}
				É o mesmo acesso que a loja usa no site da prefeitura. Fica guardado criptografado e a senha não aparece mais na tela.
			</p>
			{salvo && <p className="text-xs text-emerald-700">Acesso salvo{cfg?.prefeitura.login ? ` (usuário ${cfg.prefeitura.login})` : ""}{cfg?.prefeitura.em ? ` em ${new Date(cfg.prefeitura.em).toLocaleDateString("pt-BR")}` : ""}. Deixe a senha em branco para manter a atual.</p>}
			<div className="flex flex-wrap items-end gap-2">
				{pedeSenha && (
					<>
						<label className="text-sm">Usuário<input value={login} autoComplete="off" onChange={(e) => setLogin(e.target.value)} className={`${inp} w-48`} /></label>
						<label className="text-sm">Senha<input type="password" value={senha} autoComplete="new-password" onChange={(e) => setSenha(e.target.value)} placeholder={salvo ? "••••••" : ""} className={`${inp} w-40`} /></label>
					</>
				)}
				{pedeToken && <label className="text-sm">Token<input type="password" value={token} autoComplete="off" onChange={(e) => setToken(e.target.value)} placeholder={salvo ? "••••••" : ""} className={`${inp} w-56`} /></label>}
				<button disabled={ocupado} onClick={() => enviar({ login, senha, token }, "Acesso da prefeitura salvo")} className={`${btn} bg-slate-900 text-white`}>{ocupado ? "Salvando…" : "Salvar acesso"}</button>
				{salvo && <button disabled={ocupado} onClick={() => { if (confirm("Remover o acesso da prefeitura?")) enviar({ remover: true }, "Acesso removido"); }} className={`${btn} text-red-700`}>Remover</button>}
			</div>
			{msg && <p className={`text-sm ${msg.ok ? "text-emerald-700" : "text-red-700"}`}>{msg.txt}</p>}
		</div>
	);
}

function Editor({ id, cfg, servicos, temFinanceiro, onFechar, onAbrir }: { id: string | null; cfg: Config | null; servicos: Servico[]; temFinanceiro: boolean; onFechar: () => void; onAbrir: (id: string) => void }) {
	const [nota, setNota] = useState<Nota | null>(null);
	const [d, setD] = useState<Dados>(novo);
	const [notaId, setNotaId] = useState<string | null>(id);
	const [erro, setErro] = useState("");
	const [aviso, setAviso] = useState("");
	const [ocupado, setOcupado] = useState(false);
	const [cancelar, setCancelar] = useState(false);
	const [motivo, setMotivo] = useState("");
	const [codigo, setCodigo] = useState("1");
	const [busca, setBusca] = useState("");
	const [clientes, setClientes] = useState<Cliente[]>([]);

	useEffect(() => {
		if (id) api<{ nota: Nota }>(`/nfse/${id}`).then((r) => { setNota(r.nota); if (r.nota.dados) setD({ ...novo(), ...r.nota.dados }); }).catch((e) => setErro((e as Error).message));
	}, [id]);
	useEffect(() => {
		if (busca.trim().length < 2) return;
		const t = setTimeout(() => api<{ clientes: Cliente[] }>(`/nfe/clientes?q=${encodeURIComponent(busca)}`).then((r) => setClientes(r.clientes)).catch(() => {}), 250);
		return () => clearTimeout(t);
	}, [busca]);

	const editavel = !nota || nota.status === "RASCUNHO" || nota.status === "REJEITADA";
	const up = (x: Partial<Dados>) => setD((v) => ({ ...v, ...x }));
	const upT = (x: Partial<Tomador>) => setD((v) => ({ ...v, tomador: { ...v.tomador, ...x } }));
	const total = Math.max(d.valorCent - d.descontoCent, 0);

	async function rodar(fn: () => Promise<void>) {
		setErro("");
		setAviso("");
		setOcupado(true);
		try {
			await fn();
		} catch (e) {
			setErro((e as Error).message);
		} finally {
			setOcupado(false);
		}
	}
	async function salvar() {
		if (notaId) {
			await api(`/nfse/${notaId}`, { method: "PUT", body: d });
			return notaId;
		}
		const r = await api<{ id: string }>("/nfse", { body: d });
		setNotaId(r.id);
		return r.id;
	}
	async function buscarCep(cep: string) {
		const c = so(cep);
		if (c.length !== 8) return;
		try {
			const r = await fetch(`https://viacep.com.br/ws/${c}/json/`).then((x) => x.json());
			if (!r.erro) upT({ logradouro: r.logradouro || d.tomador.logradouro, bairro: r.bairro || d.tomador.bairro, municipio: r.localidade ?? "", uf: r.uf ?? "", codigoIbge: r.ibge ?? "" });
		} catch {
			/* preenche à mão */
		}
	}

	if (nota && !editavel) {
		return (
			<div className="space-y-4">
				<div className="flex flex-wrap items-center gap-3">
					<button onClick={onFechar} className="text-sm font-semibold text-slate-600">← Voltar</button>
					<h2 className="text-xl font-bold">NFS-e {nota.numero ?? ""}</h2>
					<span className={`rounded-full px-2 py-0.5 text-xs font-semibold ${STATUS[nota.status]?.cor}`}>{STATUS[nota.status]?.txt}</span>
					{nota.ambiente !== "PRODUCAO" && <span className="text-xs text-amber-700">{nota.ambiente === "SANDBOX" ? "Modo treino" : "Homologação"} · sem valor fiscal</span>}
				</div>
				<div className="grid gap-3 rounded-2xl bg-white p-4 text-sm shadow-sm ring-1 ring-slate-200 sm:grid-cols-2">
					<p><span className="text-slate-500">Tomador</span><br /><b>{nota.toma_nome || "Consumidor"}</b> {docFmt(nota.toma_doc)}</p>
					<p><span className="text-slate-500">Valor</span><br /><b className="text-lg">{brl(nota.total_cent)}</b></p>
					<p className="sm:col-span-2"><span className="text-slate-500">Serviço</span><br />{nota.dados?.descricao || nota.descricao}</p>
					{nota.codigo_verificacao && <p><span className="text-slate-500">Código de verificação</span><br /><span className="font-mono">{nota.codigo_verificacao}</span></p>}
					{nota.autorizado_em && <p><span className="text-slate-500">Autorizada em</span><br />{dataHoraBr(nota.autorizado_em)}</p>}
					{nota.cancelado_em && <p className="sm:col-span-2"><span className="text-slate-500">Cancelada em</span><br />{dataHoraBr(nota.cancelado_em)}: {nota.cancel_motivo}</p>}
				</div>
				{erro && <p className="whitespace-pre-line rounded-xl bg-red-50 p-3 text-sm text-red-800">{erro}</p>}
				{aviso && <p className="rounded-xl bg-emerald-50 p-3 text-sm text-emerald-800">{aviso}</p>}
				{nota.status === "PROCESSANDO" && (
					<p className="rounded-xl bg-amber-50 p-3 text-sm text-amber-900">A prefeitura ainda está processando.{" "}
						<button onClick={() => rodar(async () => { const r = await api<{ ok: boolean; mensagem?: string; nota: Nota }>(`/nfse/${nota.id}/emitir`, { method: "POST" }); setNota(r.nota); if (!r.ok && r.mensagem) setErro(r.mensagem); })} className="font-semibold underline">Consultar agora</button>
					</p>
				)}
				<div className="flex flex-wrap gap-2">
					{nota.autorizado_em && (
						<button onClick={() => rodar(async () => { const r = await fetch(`/api/nfse/${nota.id}/pdf`, { credentials: "same-origin" }); if (r.ok) window.open(URL.createObjectURL(await r.blob()), "_blank"); else if (nota.link_url) window.open(nota.link_url, "_blank"); else setErro("PDF não disponível (no modo treino não há PDF)."); })} className={`${btn} bg-slate-900 text-white`}>PDF da NFS-e</button>
					)}
					{nota.autorizado_em && <a href={`/api/nfse/${nota.id}/xml`} className={`${btn} bg-slate-100`}>Baixar XML</a>}
					{nota.link_url && <a href={nota.link_url} target="_blank" rel="noreferrer" className={`${btn} bg-slate-100`}>Ver na prefeitura</a>}
					{nota.status === "AUTORIZADA" && <button onClick={() => setCancelar(true)} className={`${btn} bg-red-50 text-red-700`}>Cancelar NFS-e</button>}
					<button onClick={() => rodar(async () => onAbrir((await api<{ id: string }>(`/nfse/${nota.id}/duplicar`, { method: "POST" })).id))} className={`${btn} bg-slate-100`}>Duplicar</button>
				</div>
				{cancelar && (
					<div className="space-y-2 rounded-2xl bg-white p-4 shadow-sm ring-1 ring-slate-200">
						<label className="block text-sm">Motivo<select value={codigo} onChange={(e) => setCodigo(e.target.value)} className={inp}>{Object.entries(cfg?.motivos ?? { "1": "Erro na emissão" }).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select></label>
						<textarea value={motivo} onChange={(e) => setMotivo(e.target.value)} rows={2} maxLength={255} placeholder="Explique (mínimo 15 letras)" className={inp} />
						<div className="flex gap-2">
							<button disabled={ocupado || motivo.trim().length < 15} onClick={() => rodar(async () => { const r = await api<{ ok: boolean; mensagem?: string; nota: Nota }>(`/nfse/${nota.id}/cancelar`, { body: { codigo, motivo } }); setNota(r.nota); if (r.ok) { setAviso("NFS-e cancelada."); setCancelar(false); } else setErro(r.mensagem ?? "Não foi possível cancelar"); })} className={`${btn} bg-red-600 text-white`}>Confirmar cancelamento</button>
							<button onClick={() => setCancelar(false)} className={`${btn} bg-slate-100`}>Voltar</button>
						</div>
					</div>
				)}
			</div>
		);
	}

	const t = d.tomador;
	const cnpj = so(t.documento).length === 14;
	return (
		<div className="space-y-4">
			<div className="flex items-center gap-3">
				<button onClick={onFechar} className="text-sm font-semibold text-slate-600">← Voltar</button>
				<h2 className="text-xl font-bold">{nota ? "NFS-e" : "Nova NFS-e"}</h2>
				{nota && <span className={`rounded-full px-2 py-0.5 text-xs font-semibold ${STATUS[nota.status]?.cor}`}>{STATUS[nota.status]?.txt}</span>}
			</div>
			{nota?.status === "REJEITADA" && nota.motivo_rejeicao && <p className="whitespace-pre-line rounded-xl bg-red-50 p-3 text-sm text-red-800"><b>Rejeitada:</b> {nota.motivo_rejeicao.replace(/^PDV: /, "")}</p>}

			<section className="space-y-3 rounded-2xl bg-white p-4 shadow-sm ring-1 ring-slate-200">
				<div className="flex flex-wrap items-center gap-2">
					<h3 className="font-semibold">Tomador (cliente)</h3>
					<div className="relative ml-auto w-full max-w-xs">
						<input value={busca} onChange={(e) => setBusca(e.target.value)} placeholder="Buscar cliente cadastrado…" className={inp} />
						{busca.trim().length >= 2 && clientes.length > 0 && (
							<ul className="absolute z-10 mt-1 max-h-64 w-full overflow-auto rounded-lg bg-white shadow-lg ring-1 ring-slate-200">
								{clientes.map((c) => (
									<li key={c.id}><button onClick={() => { upT({ customerId: c.id, documento: c.documento ?? "", nome: c.nome, email: c.email ?? "", telefone: c.telefone ?? "", cep: c.cep ?? "", logradouro: c.logradouro ?? "", numero: c.numero ?? "", complemento: c.complemento ?? "", bairro: c.bairro ?? "", municipio: c.municipio ?? "", codigoIbge: c.codigo_ibge ?? "", uf: c.uf ?? "" }); setBusca(""); setClientes([]); }} className="w-full px-3 py-2 text-left text-sm hover:bg-slate-50">{c.nome}<span className="block text-xs text-slate-500">{docFmt(c.documento)}</span></button></li>
								))}
							</ul>
						)}
					</div>
				</div>
				<p className="text-xs text-slate-500">Pessoa física pode ficar sem CPF (consumidor não identificado). Empresa (CNPJ) precisa do endereço.</p>
				<div className="grid gap-3 sm:grid-cols-6">
					<label className="text-sm sm:col-span-2">CPF ou CNPJ<input value={t.documento} onChange={(e) => upT({ documento: e.target.value })} className={inp} /></label>
					<label className="text-sm sm:col-span-4">Nome / razão social<input value={t.nome} onChange={(e) => upT({ nome: e.target.value })} className={inp} /></label>
					<label className="text-sm sm:col-span-2">E-mail<input type="email" value={t.email ?? ""} onChange={(e) => upT({ email: e.target.value })} className={inp} /></label>
					<label className="text-sm sm:col-span-2">Telefone<input value={t.telefone ?? ""} onChange={(e) => upT({ telefone: e.target.value })} className={inp} /></label>
					{cnpj && <label className="text-sm sm:col-span-2">Inscrição municipal<input value={t.im ?? ""} onChange={(e) => upT({ im: e.target.value })} className={inp} placeholder="se tiver" /></label>}
					<label className="text-sm sm:col-span-2">CEP<input value={t.cep} onChange={(e) => upT({ cep: e.target.value })} onBlur={(e) => buscarCep(e.target.value)} className={inp} /></label>
					<label className="text-sm sm:col-span-3">Rua<input value={t.logradouro} onChange={(e) => upT({ logradouro: e.target.value })} className={inp} /></label>
					<label className="text-sm">Número<input value={t.numero} onChange={(e) => upT({ numero: e.target.value })} className={inp} /></label>
					<label className="text-sm sm:col-span-2">Bairro<input value={t.bairro} onChange={(e) => upT({ bairro: e.target.value })} className={inp} /></label>
					<label className="text-sm sm:col-span-2">Complemento<input value={t.complemento ?? ""} onChange={(e) => upT({ complemento: e.target.value })} className={inp} /></label>
					<label className="text-sm sm:col-span-2">Cidade<input value={t.municipio ? `${t.municipio}/${t.uf}` : ""} readOnly placeholder="pelo CEP" className={`${inp} bg-slate-50`} /></label>
				</div>
			</section>

			<section className="space-y-3 rounded-2xl bg-white p-4 shadow-sm ring-1 ring-slate-200">
				<h3 className="font-semibold">Serviço</h3>
				<div className="grid gap-3 sm:grid-cols-4">
					<label className="text-sm sm:col-span-2">Serviço prestado
						<select value={d.servicoId ?? ""} onChange={(e) => { const s = servicos.find((x) => x.id === e.target.value); up({ servicoId: e.target.value || null, descricao: s?.descricao ?? d.descricao, valorCent: d.valorCent || s?.valor_cent || 0 }); }} className={inp}>
							<option value="">Escolha…</option>
							{servicos.map((s) => <option key={s.id} value={s.id}>{s.descricao} ({s.ctrib_nac})</option>)}
						</select>
					</label>
					<label className="text-sm">Valor do serviço<CampoValor valor={d.valorCent} onChange={(c) => up({ valorCent: c })} /></label>
					<label className="text-sm">Desconto<CampoValor valor={d.descontoCent} onChange={(c) => up({ descontoCent: c })} /></label>
					<label className="text-sm sm:col-span-4">Descrição na nota<textarea value={d.descricao} rows={3} maxLength={2000} onChange={(e) => up({ descricao: e.target.value })} className={inp} placeholder="Detalhe o que foi feito (aparece na NFS-e)" /></label>
					{cnpj && <label className="flex items-center gap-2 text-sm sm:col-span-2"><input type="checkbox" checked={d.issRetido} onChange={(e) => up({ issRetido: e.target.checked })} />ISS retido pelo tomador</label>}
					<label className="text-sm">Nº do pedido / OS<input value={d.pedido ?? ""} maxLength={15} onChange={(e) => up({ pedido: e.target.value })} className={inp} /></label>
					<label className="text-sm sm:col-span-4">Informações complementares<input value={d.informacoes ?? ""} maxLength={2000} onChange={(e) => up({ informacoes: e.target.value })} className={inp} /></label>
					{temFinanceiro && (
						<label className="text-sm sm:col-span-2">Recebe a prazo? Vencimento
							<input type="date" value={d.vencimento ?? ""} onChange={(e) => up({ vencimento: e.target.value || null })} className={inp} />
							<span className="text-xs text-slate-500">Com data, lança em Financeiro › A receber quando autorizada.</span>
						</label>
					)}
				</div>
			</section>

			<div className="sticky bottom-0 flex flex-wrap items-center gap-3 rounded-2xl bg-white/95 p-4 shadow ring-1 ring-slate-200">
				<p className="text-lg font-bold">Total {brl(total)}</p>
				{cfg?.ambiente === "PRODUCAO" && cfg.cota.disponivel <= 0 && <p className="text-sm text-amber-800">As notas do plano deste mês acabaram.</p>}
				{erro && <p className="w-full whitespace-pre-line text-sm text-red-700 sm:order-last">{erro}</p>}
				{aviso && <p className="w-full text-sm text-emerald-700 sm:order-last">{aviso}</p>}
				<div className="ml-auto flex gap-2">
					{notaId && <button disabled={ocupado} onClick={() => rodar(async () => { if (confirm("Descartar esta nota?")) { await api(`/nfse/${notaId}/descartar`, { method: "POST" }); onFechar(); } })} className={`${btn} text-red-700`}>Descartar</button>}
					<button disabled={ocupado} onClick={() => rodar(async () => { await salvar(); setAviso("Rascunho salvo."); })} className={`${btn} bg-slate-100`}>Salvar rascunho</button>
					<button disabled={ocupado || !d.servicoId || !d.valorCent} onClick={() => rodar(async () => {
						const nid = await salvar();
						const r = await api<{ ok: boolean; mensagem?: string; nota: Nota }>(`/nfse/${nid}/emitir`, { method: "POST" });
						setNota(r.nota);
						if (r.ok) setAviso("NFS-e autorizada.");
						else setErro(r.mensagem ?? "Não foi possível emitir");
					})} className={`${btn} bg-emerald-600 text-white`}>{ocupado ? "Enviando…" : "Emitir NFS-e"}</button>
				</div>
			</div>
		</div>
	);
}
