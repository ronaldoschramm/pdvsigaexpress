-- Cobrança dos planos pelo Asaas, com 14 dias de teste grátis.
-- cobranca: TESTE (em teste, sem assinatura) | ASSINANTE (assinatura no Asaas) | ISENTA (não cobra: lojas antigas, parceiros)
ALTER TABLE tenants ADD COLUMN cobranca TEXT NOT NULL DEFAULT 'TESTE';
ALTER TABLE tenants ADD COLUMN teste_ate TEXT;              -- AAAA-MM-DD (último dia do teste)
ALTER TABLE tenants ADD COLUMN asaas_customer_id TEXT;
ALTER TABLE tenants ADD COLUMN asaas_subscription_id TEXT;

-- Lojas que já existem não são cobradas até o administrador decidir.
UPDATE tenants SET cobranca = 'ISENTA';

CREATE INDEX ix_tenants_asaas_sub ON tenants(asaas_subscription_id);
CREATE INDEX ix_tenants_asaas_cus ON tenants(asaas_customer_id);

-- Cobranças geradas no Asaas (mensalidade e notas extras), atualizadas pelo webhook.
CREATE TABLE billing_payments (
  tenant_id    TEXT NOT NULL REFERENCES tenants(id),
  id           TEXT NOT NULL,          -- id da cobrança no Asaas (pay_...)
  descricao    TEXT,
  valor_cent   INTEGER NOT NULL,
  vencimento   TEXT NOT NULL,          -- AAAA-MM-DD
  status       TEXT NOT NULL,          -- status do Asaas (PENDING, RECEIVED, CONFIRMED, OVERDUE, ...)
  link         TEXT,                   -- invoiceUrl (página de pagamento: Pix, boleto ou cartão)
  pago_em      TEXT,
  atualizado_em TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  PRIMARY KEY (tenant_id, id)
);
CREATE INDEX ix_billing_payments_venc ON billing_payments(tenant_id, vencimento);

-- Notas extras do mês cobradas à parte (uma cobrança por loja por mês).
CREATE TABLE billing_extras (
  tenant_id  TEXT NOT NULL REFERENCES tenants(id),
  mes        TEXT NOT NULL,            -- AAAA-MM
  notas      INTEGER NOT NULL,
  valor_cent INTEGER NOT NULL,
  payment_id TEXT,                     -- NULL = ainda não criada no Asaas (o cron tenta de novo)
  criado_em  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  PRIMARY KEY (tenant_id, mes)
);

-- Eventos do webhook já processados (o Asaas entrega "pelo menos uma vez").
CREATE TABLE billing_events (
  id         TEXT PRIMARY KEY,
  evento     TEXT NOT NULL,
  recebido_em TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
