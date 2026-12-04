-- Configuração da plataforma editável pela administração (ex.: chave 'planos' = preços, franquias e usuários em JSON).
-- Sem linha, valem os valores padrão do código (src/worker/lib/planos.ts).
CREATE TABLE plataforma_config (
	chave TEXT PRIMARY KEY,
	valor TEXT NOT NULL,
	atualizado_em TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
	atualizado_por TEXT
);

-- Valor da mensalidade gravado na assinatura do Asaas (para saber quais assinaturas ainda estão com preço antigo).
ALTER TABLE tenants ADD COLUMN assinatura_valor_cent INTEGER;
