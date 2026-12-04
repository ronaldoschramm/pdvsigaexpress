-- Notas avulsas (pacotes comprados por Pix ou cortesia da administração).
-- Usadas depois que a franquia do mês acaba; valem `validade_dias` a partir da liberação, não zeram no fim do mês.
CREATE TABLE nfce_creditos (
	id TEXT PRIMARY KEY,
	tenant_id TEXT NOT NULL REFERENCES tenants(id),
	origem TEXT NOT NULL,             -- COMPRA | CORTESIA
	quantidade INTEGER NOT NULL,
	usados INTEGER NOT NULL DEFAULT 0,
	valor_cent INTEGER NOT NULL DEFAULT 0,
	status TEXT NOT NULL,             -- AGUARDANDO_PAGAMENTO | ATIVO | CANCELADO
	validade_dias INTEGER NOT NULL,
	expira_em TEXT,                   -- definido na liberação (pagamento confirmado ou cortesia)
	asaas_payment_id TEXT,
	criado_por TEXT,
	observacao TEXT,
	criado_em TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
	ativado_em TEXT
);
CREATE INDEX ix_nfce_creditos_saldo ON nfce_creditos(tenant_id, status, expira_em);
CREATE UNIQUE INDEX ux_nfce_creditos_payment ON nfce_creditos(asaas_payment_id) WHERE asaas_payment_id IS NOT NULL;

-- Nota de produção paga com nota avulsa (NULL = saiu da franquia do mês)
ALTER TABLE fiscal_docs ADD COLUMN credito_id TEXT;
