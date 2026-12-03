import { useEffect, useState } from "react";
import type { CabecalhoLoja } from "../lib/cupomLoja";
import { api } from "../lib/api";
import Cupom, { type CupomDados } from "../components/Cupom";
import { definirPapel, imprimirCupom, PAPEIS, papelAtual, type Papel } from "../lib/impressao";

/** Papel da impressora DESTE computador (fica guardado no navegador do caixa). */
export default function ImpressoraConfig({ cab }: { cab: CabecalhoLoja }) {
	const [papel, setPapel] = useState<Papel>(papelAtual());
	const [teste, setTeste] = useState<{ logo: string | null; mensagem: string | null } | null>(null);

	useEffect(() => {
		if (!teste) return;
		imprimirCupom().finally(() => setTeste(null));
	}, [teste]);

	async function imprimirTeste() {
		const c = await api<{ logoVersao: string | null; mensagem: string }>("/tenant/cupom").catch(() => null);
		setTeste({ logo: c?.logoVersao ? `/api/tenant/cupom/logo?v=${c.logoVersao}` : null, mensagem: c?.mensagem || null });
	}

	const exemplo: CupomDados = {
		...cab, data: new Date().toISOString(), cpf: null, descontoCent: 0, totalCent: 1250, fiscal: null,
		itens: [{ descricao: "TESTE DE IMPRESSAO", qtd: "1", un: "UN", unit: 1250, total: 1250 }],
		pagamentos: [{ forma: "DINHEIRO", valorCent: 1250, trocoCent: 0 }],
		mensagem: teste?.mensagem ?? null,
	};

	return (
		<section className="space-y-3 rounded-xl bg-white p-5 shadow">
			<div>
				<h2 className="text-lg font-semibold">Impressora deste computador</h2>
				<p className="text-sm text-slate-500">Vale só para este computador: cada caixa pode ter uma impressora diferente.</p>
			</div>
			<div className="grid gap-2">
				{(["80", "58", "A4"] as Papel[]).map((p) => (
					<label key={p} className="flex cursor-pointer gap-3 rounded-lg border p-3 has-[:checked]:border-slate-900 has-[:checked]:bg-slate-50">
						<input
							type="radio"
							name="papelImpressora"
							checked={papel === p}
							onChange={() => {
								definirPapel(p);
								setPapel(p);
							}}
						/>
						<span>
							<strong>{PAPEIS[p].nome}</strong>
							<span className="block text-xs text-slate-500">{PAPEIS[p].detalhe}</span>
						</span>
					</label>
				))}
			</div>
			<button type="button" onClick={imprimirTeste} disabled={!!teste} className="rounded bg-slate-200 px-3 py-1.5 text-sm hover:bg-slate-300 disabled:opacity-50">
				Imprimir cupom de teste
			</button>
			<details className="rounded-lg bg-slate-50 p-3 text-sm text-slate-600">
				<summary className="cursor-pointer font-medium text-slate-800">Na janela de impressão do Chrome (só na primeira vez)</summary>
				<ol className="mt-2 list-decimal space-y-1 pl-5">
					<li><b>Destino:</b> escolha a impressora {papel === "A4" ? "comum" : "térmica"}. O Chrome lembra a última usada.</li>
					<li>Clique em <b>Mais definições</b>.</li>
					{papel !== "A4" && <li><b>Tamanho do papel:</b> {papel} mm (pode aparecer como "{papel} x 297 mm", "Roll Paper {papel}" ou "{papel}mm x Receipt").</li>}
					<li><b>Margens:</b> {papel === "A4" ? "Padrão" : "Nenhuma"}. <b>Escala:</b> Padrão.</li>
					<li>Desmarque <b>Cabeçalhos e rodapés</b> (senão sai a data e o endereço do site no papel).</li>
				</ol>
				<p className="mt-2">
					Se a impressora térmica não aparecer com o tamanho {papel === "A4" ? "certo" : `de ${papel} mm`}, instale o driver do fabricante e, no Windows, em <b>Impressoras › Preferências de impressão</b>, escolha o papel da bobina.
				</p>
				<p className="mt-2">
					Para imprimir <b>sem abrir a janela</b> a cada venda: crie um atalho do Chrome para o PDV com <code className="rounded bg-white px-1">--kiosk-printing</code> no final do campo Destino, e deixe a impressora do cupom como padrão do Windows.
				</p>
			</details>
			{teste && <Cupom dados={exemplo} logo={teste.logo} />}
		</section>
	);
}
