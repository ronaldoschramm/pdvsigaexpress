-- Clientes e fiado (conta do cliente na loja).
-- A tabela customers da 0001 nunca foi usada pelo código (documento obrigatório, sem saldo):
-- é refeita aqui, preservando o que houver nela.
CREATE TABLE customers_novo (
  id           TEXT PRIMARY KEY,
  tenant_id    TEXT NOT NULL REFERENCES tenants(id),
  nome         TEXT NOT NULL,
  documento    TEXT,                    -- CPF/CNPJ só dígitos (opcional)
  telefone     TEXT,                    -- DDD + número (WhatsApp)
  endereco     TEXT,
  limite_cent  INTEGER,                 -- limite de fiado; NULL = sem limite
  saldo_cent   INTEGER NOT NULL DEFAULT 0, -- quanto o cliente deve (positivo = devendo)
  obs          TEXT,
  ativo        INTEGER NOT NULL DEFAULT 1,
  criado_em    TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at   TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
INSERT INTO customers_novo (id, tenant_id, nome, documento, telefone, criado_em)
  SELECT id, tenant_id, COALESCE(NULLIF(TRIM(nome), ''), documento), documento, whatsapp, criado_em FROM customers;
DROP TABLE customers;
ALTER TABLE customers_novo RENAME TO customers;
CREATE INDEX ix_customers_nome ON customers(tenant_id, nome);
CREATE UNIQUE INDEX ux_customers_documento ON customers(tenant_id, documento) WHERE documento IS NOT NULL;

-- Extrato do fiado (positivo = aumenta a dívida, negativo = diminui).
CREATE TABLE customer_moves (
  id          TEXT PRIMARY KEY,
  tenant_id   TEXT NOT NULL REFERENCES tenants(id),
  customer_id TEXT NOT NULL,
  tipo        TEXT NOT NULL,           -- COMPRA | PAGAMENTO | ESTORNO | AJUSTE
  valor_cent  INTEGER NOT NULL,
  forma       TEXT,                    -- forma do pagamento recebido (DINHEIRO, PIX, DEBITO, CREDITO)
  sale_id     TEXT,
  session_id  TEXT,                    -- caixa em que o pagamento entrou
  user_id     TEXT,
  obs         TEXT,
  criado_em   TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX ix_customer_moves_cliente ON customer_moves(tenant_id, customer_id, criado_em);
CREATE INDEX ix_customer_moves_sessao ON customer_moves(tenant_id, session_id);

ALTER TABLE sales ADD COLUMN customer_id TEXT;
CREATE INDEX ix_sales_customer ON sales(tenant_id, customer_id);

-- Venda no fiado: lança na conta só quando o pagamento é gravado de fato
-- (o reenvio da fila offline usa INSERT OR IGNORE, então nunca lança duas vezes).
CREATE TRIGGER trg_fiado_venda AFTER INSERT ON sale_payments
WHEN NEW.forma = 'FIADO'
BEGIN
  INSERT INTO customer_moves (id, tenant_id, customer_id, tipo, valor_cent, sale_id, user_id)
    SELECT lower(hex(randomblob(16))), s.tenant_id, s.customer_id, 'COMPRA', NEW.valor_cent - NEW.troco_cent, s.id, s.user_id
      FROM sales s WHERE s.tenant_id = NEW.tenant_id AND s.id = NEW.sale_id AND s.customer_id IS NOT NULL;
  UPDATE customers SET saldo_cent = saldo_cent + (NEW.valor_cent - NEW.troco_cent), updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')
   WHERE tenant_id = NEW.tenant_id AND id = (SELECT customer_id FROM sales WHERE tenant_id = NEW.tenant_id AND id = NEW.sale_id);
END;

-- Venda cancelada: o valor no fiado sai da conta do cliente (uma vez só).
CREATE TRIGGER trg_fiado_cancelamento AFTER UPDATE OF status ON sales
WHEN NEW.status = 'CANCELADA' AND OLD.status <> 'CANCELADA' AND NEW.customer_id IS NOT NULL
BEGIN
  INSERT INTO customer_moves (id, tenant_id, customer_id, tipo, valor_cent, sale_id, obs)
    SELECT lower(hex(randomblob(16))), NEW.tenant_id, NEW.customer_id, 'ESTORNO', -SUM(p.valor_cent - p.troco_cent), NEW.id, 'Venda cancelada'
      FROM sale_payments p WHERE p.tenant_id = NEW.tenant_id AND p.sale_id = NEW.id AND p.forma = 'FIADO'
    HAVING COUNT(*) > 0;
  UPDATE customers SET saldo_cent = saldo_cent -
         COALESCE((SELECT SUM(p.valor_cent - p.troco_cent) FROM sale_payments p WHERE p.tenant_id = NEW.tenant_id AND p.sale_id = NEW.id AND p.forma = 'FIADO'), 0),
         updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')
   WHERE tenant_id = NEW.tenant_id AND id = NEW.customer_id;
END;
