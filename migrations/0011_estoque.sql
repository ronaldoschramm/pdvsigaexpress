-- Estoque. NULL em estoque_milesimos = produto sem controle de estoque.
ALTER TABLE products ADD COLUMN estoque_milesimos INTEGER;
ALTER TABLE products ADD COLUMN estoque_minimo_milesimos INTEGER;
ALTER TABLE products ADD COLUMN custo_cent INTEGER;

-- Histórico de movimentos (positivo = entrou, negativo = saiu).
CREATE TABLE stock_moves (
  id            TEXT PRIMARY KEY,
  tenant_id     TEXT NOT NULL REFERENCES tenants(id),
  product_id    TEXT NOT NULL,
  tipo          TEXT NOT NULL,          -- VENDA | CANCELAMENTO | ENTRADA | COMPRA | AJUSTE
  qtd_milesimos INTEGER NOT NULL,
  ref           TEXT,                   -- id da venda ou chave da NF-e de compra
  motivo        TEXT,
  user_id       TEXT,
  criado_em     TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX ix_stock_moves_produto ON stock_moves(tenant_id, product_id, criado_em);

-- NF-e de compra já importadas (a mesma nota não entra duas vezes).
CREATE TABLE purchase_imports (
  tenant_id       TEXT NOT NULL REFERENCES tenants(id),
  chave           TEXT NOT NULL,
  fornecedor_cnpj TEXT,
  fornecedor_nome TEXT,
  numero          TEXT,
  total_cent      INTEGER,
  itens           INTEGER,
  user_id         TEXT,
  importado_em    TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  PRIMARY KEY (tenant_id, chave)
);

-- Baixa na venda: dispara só quando o item é gravado de fato (o reenvio da fila
-- offline usa INSERT OR IGNORE, então a mesma venda nunca baixa duas vezes).
CREATE TRIGGER trg_estoque_venda AFTER INSERT ON sale_items
WHEN NEW.product_id IS NOT NULL
BEGIN
  INSERT INTO stock_moves (id, tenant_id, product_id, tipo, qtd_milesimos, ref)
    SELECT lower(hex(randomblob(16))), NEW.tenant_id, NEW.product_id, 'VENDA', -NEW.qtd_milesimos, NEW.sale_id
      FROM products WHERE tenant_id = NEW.tenant_id AND id = NEW.product_id AND estoque_milesimos IS NOT NULL;
  UPDATE products SET estoque_milesimos = estoque_milesimos - NEW.qtd_milesimos
   WHERE tenant_id = NEW.tenant_id AND id = NEW.product_id AND estoque_milesimos IS NOT NULL;
END;

-- Venda cancelada: os itens voltam para o estoque (uma vez só).
CREATE TRIGGER trg_estoque_cancelamento AFTER UPDATE OF status ON sales
WHEN NEW.status = 'CANCELADA' AND OLD.status <> 'CANCELADA'
BEGIN
  INSERT INTO stock_moves (id, tenant_id, product_id, tipo, qtd_milesimos, ref)
    SELECT lower(hex(randomblob(16))), i.tenant_id, i.product_id, 'CANCELAMENTO', i.qtd_milesimos, i.sale_id
      FROM sale_items i JOIN products p ON p.tenant_id = i.tenant_id AND p.id = i.product_id
     WHERE i.tenant_id = NEW.tenant_id AND i.sale_id = NEW.id AND p.estoque_milesimos IS NOT NULL;
  UPDATE products SET estoque_milesimos = estoque_milesimos +
         (SELECT SUM(i.qtd_milesimos) FROM sale_items i WHERE i.tenant_id = NEW.tenant_id AND i.sale_id = NEW.id AND i.product_id = products.id)
   WHERE tenant_id = NEW.tenant_id AND estoque_milesimos IS NOT NULL
     AND id IN (SELECT product_id FROM sale_items WHERE tenant_id = NEW.tenant_id AND sale_id = NEW.id);
END;
