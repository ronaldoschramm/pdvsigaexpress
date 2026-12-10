import { hojeBrasilia } from "./cobranca";
import { enviarEmail } from "./email";
import { etapaDeHoje, lerEtapas, textoLembrete } from "./financeiro";
import { lojasComModulo } from "./modulos";
import { TenantDb } from "./tenant-db";

const esc = (s: string) => s.replace(/[&<>"']/g, (ch) => `&#${ch.charCodeAt(0)};`);

/**
 * Régua de cobrança (adicional Financeiro): uma vez por dia, manda o lembrete das contas a receber
 * em aberto cujo vencimento cai numa das etapas da loja (ex.: 3 dias antes, no dia, 1 e 5 dias depois).
 * Cada lembrete é gravado antes de enviar (índice único), então rodar de novo no mesmo dia não repete.
 */
export async function enviarLembretes(env: Env, agora = new Date()) {
	const hoje = hojeBrasilia(agora);
	let enviados = 0;
	for (const tenantId of await lojasComModulo(env.DB, "FINANCEIRO", hoje)) {
		const tdb = new TenantDb(env.DB, tenantId);
		const cfg = await tdb.first<{ lembretes_ativos: number; etapas: string }>("SELECT lembretes_ativos, etapas FROM fin_config WHERE tenant_id = ?1");
		if (!cfg?.lembretes_ativos) continue;
		const etapas = lerEtapas(cfg.etapas);
		if (!etapas.length) continue;
		const loja = await tdb.tenant<{ razao_social: string; nome_fantasia: string | null }>("razao_social, nome_fantasia");
		const nomeLoja = loja?.nome_fantasia || loja?.razao_social || "Loja";
		const gerente = await tdb.first<{ email: string | null }>("SELECT COALESCE(u.email, o.email) AS email FROM users u LEFT JOIN users o ON o.id = u.vinculo_user_id WHERE u.tenant_id = ?1 AND u.papel = 'GERENTE' AND u.ativo = 1 AND COALESCE(u.email, o.email) IS NOT NULL ORDER BY u.criado_em LIMIT 1");
		const titulos = await tdb.all<{ id: string; descricao: string; pessoa_nome: string | null; pessoa_email: string; valor_cent: number; vencimento: string; parcela: number; parcelas: number }>(
			`SELECT id, descricao, pessoa_nome, pessoa_email, valor_cent, vencimento, parcela, parcelas FROM fin_titulos
			  WHERE tenant_id = ?1 AND tipo = 'RECEBER' AND status = 'ABERTO' AND pessoa_email IS NOT NULL AND pessoa_email <> ''
			    AND vencimento BETWEEN date(?2, ?3) AND date(?2, ?4)`,
			hoje, `${-etapas[etapas.length - 1]} days`, `${-etapas[0]} days`,
		);
		for (const t of titulos) {
			const etapa = etapaDeHoje(t.vencimento, hoje, etapas);
			if (etapa === null) continue;
			const id = crypto.randomUUID();
			const reserva = await tdb.run(
				"INSERT OR IGNORE INTO fin_lembretes (tenant_id, id, titulo_id, etapa, canal, destino, status) VALUES (?1, ?2, ?3, ?4, 'EMAIL', ?5, 'ENVIANDO')",
				id, t.id, etapa, t.pessoa_email,
			);
			if (!reserva.meta.changes) continue; // já enviado nesta etapa
			const cob = await tdb.first<{ link: string | null; pix_copia_cola: string | null; linha_digitavel: string | null }>(
				"SELECT link, pix_copia_cola, linha_digitavel FROM fin_cobrancas WHERE tenant_id = ?1 AND titulo_id = ?2 AND status = 'PENDENTE' ORDER BY criado_em DESC LIMIT 1",
				t.id,
			);
			const msg = textoLembrete({
				loja: nomeLoja, cliente: t.pessoa_nome || "cliente", descricao: `${t.descricao}${t.parcelas > 1 ? ` (${t.parcela}/${t.parcelas})` : ""}`,
				valorCent: t.valor_cent, vencimento: t.vencimento, etapa, link: cob?.link, pix: cob?.pix_copia_cola, linha: cob?.linha_digitavel,
			});
			const html = `<div style="font-family:Arial,sans-serif;font-size:15px;color:#0f172a;max-width:520px">${msg.texto
				.split("\n")
				.map((l) => (l ? `<p style="margin:0 0 10px">${esc(l).replace(/(https?:\/\/\S+)/g, '<a href="$1">$1</a>')}</p>` : ""))
				.join("")}</div>`;
			const ok = await enviarEmail(env, t.pessoa_email, msg.assunto, msg.texto, html, nomeLoja, gerente?.email);
			await tdb.run("UPDATE fin_lembretes SET status = ?3, erro = ?4 WHERE tenant_id = ?1 AND id = ?2", id, ok ? "ENVIADO" : "FALHOU", ok ? null : "Falha no envio do e-mail");
			if (ok) enviados++;
		}
	}
	return enviados;
}
