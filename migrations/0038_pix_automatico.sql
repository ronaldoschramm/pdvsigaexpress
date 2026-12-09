-- Pix com confirmação automática no caixa (Asaas da própria loja).
-- A administração da plataforma libera por loja; a loja liga o Asaas (o mesmo do Financeiro).
ALTER TABLE tenants ADD COLUMN pix_auto_liberado INTEGER NOT NULL DEFAULT 0;

-- Cada cobrança Pix do caixa: um QR Code com o valor, uso único, no Asaas da loja.
CREATE TABLE pix_cobrancas (
	tenant_id TEXT NOT NULL,
	id TEXT NOT NULL,
	externo_id TEXT NOT NULL,              -- id do QR Code no Asaas (pixQrCodeId)
	valor_cent INTEGER NOT NULL,
	payload TEXT NOT NULL,                 -- Pix copia e cola
	status TEXT NOT NULL DEFAULT 'PENDENTE' CHECK (status IN ('PENDENTE','PAGO','CANCELADO')),
	pagamento_externo_id TEXT,             -- id do pagamento criado pelo Asaas ao receber
	pago_cent INTEGER,
	pago_em TEXT,
	verificado_em TEXT,                    -- última consulta direta ao Asaas (quando o aviso demora)
	sale_id TEXT,
	user_id TEXT,
	criado_em TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
	PRIMARY KEY (tenant_id, id)
);
CREATE INDEX ix_pix_cobrancas_externo ON pix_cobrancas (externo_id);

ALTER TABLE sale_payments ADD COLUMN pix_cobranca_id TEXT;
