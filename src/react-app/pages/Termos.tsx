import type { ReactNode } from "react";
import { LogoSiga, NomeProduto } from "../components/Marca";

/**
 * Termos de Uso e Política de Privacidade (páginas públicas /termos e /privacidade).
 * Recomendado: revisão de um advogado.
 * Ao mudar o texto, mude também TERMOS_VERSAO em src/worker/routes/auth.ts (novos cadastros guardam a versão aceita).
 */
export const TERMOS_VERSAO = "2026-12-09";

const EMPRESA = {
	nome: "Sigacerto Technology",
	cnpj: "08.190.426/0001-67",
	endereco: "Rua Alberto Guinard, 140 – Mairinque/SP",
	email: "contato@sigacerto.com.br",
	encarregado: "Ronaldo Schramm",
	foro: "Mairinque/SP",
};

const dataVersao = TERMOS_VERSAO.split("-").reverse().join("/");

function Secao({ t, children }: { t: string; children: ReactNode }) {
	return (
		<section className="mt-6">
			<h2 className="text-lg font-semibold">{t}</h2>
			<div className="mt-2 space-y-2">{children}</div>
		</section>
	);
}

function Pagina({ titulo, children }: { titulo: string; children: ReactNode }) {
	return (
		<div className="h-full overflow-auto bg-slate-50">
			<article className="mx-auto max-w-3xl p-5 text-[15px] leading-relaxed text-slate-800 sm:p-8">
				<a href="/" className="flex items-center gap-2 text-xl">
					<LogoSiga className="size-9" />
					<NomeProduto />
				</a>
				<h1 className="mt-6 text-2xl font-bold">{titulo}</h1>
				<p className="text-sm text-slate-500">Versão de {dataVersao}</p>
				{children}
				<p className="mt-10 border-t pt-4 text-sm text-slate-500">
					{EMPRESA.nome} · CNPJ {EMPRESA.cnpj} · {EMPRESA.endereco} · {EMPRESA.email}
				</p>
			</article>
		</div>
	);
}

export function TermosDeUso() {
	return (
		<Pagina titulo="Termos de Uso">
			<p className="mt-4">
				Estes Termos regem o uso do PDV SigaExpress (o "Sistema"), oferecido por {EMPRESA.nome}, CNPJ {EMPRESA.cnpj} ("nós"), à empresa que cria a loja (o "Lojista"). Ao marcar a caixa de aceite e criar a loja, o Lojista concorda com estes Termos e com a{" "}
				<a href="/privacidade" className="underline">Política de Privacidade</a>.
			</p>
			<Secao t="1. O que é o Sistema">
				<p>Um ponto de venda pela internet para registrar vendas, emitir NFC-e (cupom fiscal eletrônico) por meio de um emissor parceiro, controlar caixa, estoque, clientes e fiado, e gerar relatórios.</p>
			</Secao>
			<Secao t="2. Conta e acesso">
				<p>O Lojista é responsável pelos dados informados no cadastro, por manter em sigilo as senhas e PINs de seus usuários e por tudo o que for feito com eles. Avise-nos imediatamente em caso de uso não autorizado.</p>
			</Secao>
			<Secao t="3. Plano Grátis, planos pagos e pagamento">
				<p>A loja começa no Plano Grátis, sem mensalidade, com venda gerencial (cupom não fiscal) e sem emissão de NFC-e. Para emitir notas fiscais é preciso assinar um plano pago, cobrado mensalmente por Pix, boleto ou cartão através do nosso intermediador de pagamentos. Quando a franquia mensal de NFC-e do plano acaba, novas notas dependem de notas avulsas, compradas em pacotes por Pix pelo valor informado na tela do plano; elas valem pelo prazo informado nessa tela, contado da liberação, não são reembolsáveis e a mensalidade não muda.</p>
				<p>No plano pago, sem pagamento após 5 dias de carência, o acesso fica bloqueado (as vendas já feitas sem internet continuam sendo enviadas) até a regularização. Preços podem ser reajustados com aviso prévio de 30 dias.</p>
			</Secao>
			<Secao t="4. Responsabilidade fiscal do Lojista">
				<p>
					O Sistema é uma ferramenta. As informações fiscais dos produtos e da loja (NCM, CEST, CFOP, CSOSN/CST, perfis fiscais, IBS/CBS, regime tributário, Inscrição Estadual) e o certificado digital são de responsabilidade do Lojista, que deve conferi-las com o seu contador. Os perfis fiscais prontos são sugestões iniciais.
				</p>
				<p>
					A <b>venda gerencial</b> e o <b>recibo de fiado</b> não têm valor fiscal. Cabe ao Lojista emitir o documento fiscal sempre que a lei exigir.
				</p>
			</Secao>
			<Secao t="5. Emissão de NFC-e e funcionamento sem internet">
				<p>
					A NFC-e depende do emissor parceiro, da SEFAZ do estado e da conexão de internet da loja. Sem internet o Sistema continua registrando vendas no aparelho, mas a NFC-e só é transmitida quando a conexão volta; o Sistema não emite NFC-e em contingência offline. Não respondemos por indisponibilidade da SEFAZ, do emissor parceiro ou da internet do Lojista.
				</p>
			</Secao>
			<Secao t="6. Disponibilidade e suporte">
				<p>Trabalhamos para manter o Sistema disponível, mas podem ocorrer interrupções para manutenção ou por falhas de terceiros (hospedagem, emissor, meios de pagamento). O suporte é prestado pelos canais informados no site, em horário comercial.</p>
			</Secao>
			<Secao t="7. Dados e guarda de documentos">
				<p>
					Os XML das NFC-e ficam guardados no Sistema enquanto a assinatura estiver ativa. A guarda legal dos documentos fiscais (5 anos) é obrigação do Lojista: use o <b>pacote do contador</b> (Relatórios) para baixar os XML todo mês.
				</p>
				<p>Se a assinatura for cancelada, os dados ficam disponíveis para exportação por 30 dias e depois podem ser apagados, salvo o que a lei obrigar a manter.</p>
			</Secao>
			<Secao t="8. Uso proibido">
				<p>É proibido usar o Sistema para fraude fiscal, para atividades ilegais, para tentar acessar dados de outras lojas ou para sobrecarregar ou atacar o serviço. Nesses casos a conta pode ser suspensa.</p>
			</Secao>
			<Secao t="9. Limitação de responsabilidade">
				<p>Na máxima extensão permitida pela lei, nossa responsabilidade por danos ligados ao Sistema fica limitada ao valor pago pelo Lojista nos 12 meses anteriores ao fato. Não respondemos por lucros cessantes, multas fiscais decorrentes de dados informados pelo Lojista ou por decisões tomadas com base nos relatórios.</p>
			</Secao>
			<Secao t="10. Cancelamento">
				<p>O Lojista pode cancelar a assinatura a qualquer momento, sem multa; o acesso vale até o fim do período já pago. Podemos encerrar a conta em caso de violação destes Termos.</p>
			</Secao>
			<Secao t="11. Alterações e foro">
				<p>Estes Termos podem ser atualizados; mudanças relevantes serão avisadas no Sistema ou por e-mail. Fica eleito o foro da comarca de {EMPRESA.foro}, salvo regra legal diferente.</p>
			</Secao>
		</Pagina>
	);
}

export function Privacidade() {
	return (
		<Pagina titulo="Política de Privacidade">
			<p className="mt-4">
				Esta Política explica como {EMPRESA.nome} trata dados pessoais no PDV SigaExpress, de acordo com a Lei Geral de Proteção de Dados (Lei 13.709/2018 — LGPD).
			</p>
			<Secao t="1. Papéis de cada um">
				<p>
					<b>Dados do Lojista e dos seus usuários</b> (nome, e-mail, PIN, dados da empresa): nós somos o <b>controlador</b>.
				</p>
				<p>
					<b>Dados dos clientes da loja</b> (CPF/CNPJ na nota, nome, telefone e endereço no cadastro de clientes, compras no fiado): o Lojista é o <b>controlador</b> e nós somos o <b>operador</b>, tratando esses dados só para prestar o serviço e conforme as instruções do Lojista. Cabe ao Lojista informar seus clientes e ter base legal para cadastrá-los.
				</p>
			</Secao>
			<Secao t="2. Dados que tratamos">
				<ul className="list-disc space-y-1 pl-5">
					<li>Cadastro da loja: CNPJ, razão social, endereço, Inscrição Estadual, telefone, chave Pix.</li>
					<li>Usuários: nome, e-mail, senha e PIN (guardados apenas como código cifrado irreversível), registro de acessos e ações importantes.</li>
					<li>Vendas: itens, valores, formas de pagamento, CPF/CNPJ do consumidor quando informado, documentos fiscais (XML).</li>
					<li>Clientes da loja: nome, CPF/CNPJ, telefone, endereço, compras e pagamentos do fiado.</li>
					<li>Cobrança da assinatura: dados do responsável enviados ao intermediador de pagamentos.</li>
				</ul>
			</Secao>
			<Secao t="3. Para que usamos">
				<p>Para prestar o serviço contratado (execução de contrato), emitir os documentos fiscais e guardar registros exigidos por lei (obrigação legal), cobrar a assinatura, dar suporte e manter a segurança do Sistema, inclusive prevenindo fraudes (legítimo interesse). Não vendemos dados pessoais nem os usamos para publicidade de terceiros.</p>
			</Secao>
			<Secao t="4. Com quem compartilhamos">
				<ul className="list-disc space-y-1 pl-5">
					<li>Cloudflare: hospedagem do Sistema e dos arquivos e envio de e-mails do sistema.</li>
					<li>Emissores fiscais parceiros (ambiente criptografado): guardam o certificado digital da loja e transmitem as NFC-e à SEFAZ.</li>
					<li>SEFAZ do estado: recebe as NFC-e, como a lei exige.</li>
					<li>Asaas: cobrança da assinatura.</li>
					<li>Autoridades, quando houver obrigação legal ou ordem judicial.</li>
				</ul>
				<p>Alguns desses fornecedores podem processar dados fora do Brasil, com as garantias previstas na LGPD.</p>
			</Secao>
			<Secao t="5. Segurança">
				<p>Usamos conexão criptografada (HTTPS), senhas e PINs cifrados, tokens de integração criptografados, separação dos dados de cada loja e registro de ações sensíveis. Nenhum sistema é 100% seguro; em caso de incidente relevante, avisaremos o Lojista e a ANPD conforme a lei.</p>
			</Secao>
			<Secao t="6. Por quanto tempo guardamos">
				<p>Enquanto a assinatura estiver ativa. Após o cancelamento, por 30 dias para exportação, e depois apagamos ou anonimizamos, exceto o que a lei mandar guardar (por exemplo, documentos fiscais e registros de acesso).</p>
			</Secao>
			<Secao t="7. Cookies">
				<p>Usamos apenas o cookie necessário para manter o login. O aplicativo guarda no próprio aparelho o catálogo e as vendas ainda não enviadas, para funcionar sem internet.</p>
			</Secao>
			<Secao t="8. Seus direitos">
				<p>
					O titular pode pedir confirmação do tratamento, acesso, correção, anonimização ou eliminação, portabilidade e informações sobre compartilhamento, pelo e-mail {EMPRESA.email}. Pedidos sobre dados de clientes de uma loja são encaminhados ao Lojista, que é o controlador desses dados.
				</p>
			</Secao>
			<Secao t="9. Encarregado e contato">
				<p>
					Encarregado pelo tratamento de dados: {EMPRESA.encarregado}, {EMPRESA.email}.
				</p>
			</Secao>
		</Pagina>
	);
}
