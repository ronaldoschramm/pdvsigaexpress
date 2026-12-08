/**
 * E-mails do sistema pelo Cloudflare Email Service (binding EMAIL).
 * No dev local o envio é simulado: o wrangler mostra a mensagem no console e não manda nada.
 * Atenção: no plano Workers Free só chegam e-mails para endereços verificados na conta;
 * para clientes de verdade é preciso o Workers Paid.
 */
const esc = (s: string) => s.replace(/[&<>"']/g, (ch) => `&#${ch.charCodeAt(0)};`);

/** `nome` = remetente que o cliente vê (ex.: a loja, nos lembretes de cobrança do Financeiro). */
export async function enviarEmail(env: Env, para: string, assunto: string, texto: string, html: string, nome = "PDV SigaExpress", responderPara?: string | null) {
	try {
		await env.EMAIL.send({
			from: { email: env.EMAIL_FROM, name: nome.slice(0, 60) }, to: para, subject: assunto, text: texto, html,
			...(responderPara ? { replyTo: responderPara } : {}),
		});
		return true;
	} catch (e) {
		console.error("email", (e as { code?: string }).code ?? "", (e as Error).message);
		return false;
	}
}

export function emailRedefinirSenha(nome: string, link: string) {
	const texto = `Olá, ${nome}!

Recebemos um pedido para criar uma nova senha no PDV SigaExpress.
Para continuar, abra o link abaixo (vale por 1 hora e só pode ser usado uma vez):

${link}

Se não foi você, ignore este e-mail: a sua senha continua a mesma.`;
	const html = `<div style="font-family:Arial,sans-serif;font-size:15px;color:#0f172a;max-width:480px">
<p>Olá, ${esc(nome)}!</p>
<p>Recebemos um pedido para criar uma nova senha no <b>PDV SigaExpress</b>.</p>
<p><a href="${esc(link)}" style="display:inline-block;background:#0f172a;color:#fff;padding:12px 20px;border-radius:8px;text-decoration:none;font-weight:bold">Criar nova senha</a></p>
<p style="color:#64748b;font-size:13px">O link vale por 1 hora e só pode ser usado uma vez. Se não foi você, ignore este e-mail: a sua senha continua a mesma.</p>
</div>`;
	return { texto, html };
}
