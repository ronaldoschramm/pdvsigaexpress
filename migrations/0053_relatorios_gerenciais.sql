-- Relatórios gerenciais: custo de cada item no momento da venda (para o lucro bruto).
-- Preenchido sozinho pelo gatilho com o custo médio do produto naquela hora, em qualquer caminho
-- que grave itens (caixa, comandas, OS...). Vendas anteriores ficam NULL: o relatório usa o custo atual e avisa.
ALTER TABLE sale_items ADD COLUMN custo_cent INTEGER;

CREATE TRIGGER trg_sale_items_custo AFTER INSERT ON sale_items
WHEN NEW.custo_cent IS NULL AND NEW.product_id IS NOT NULL
BEGIN
  UPDATE sale_items SET custo_cent = (SELECT p.custo_cent FROM products p WHERE p.tenant_id = NEW.tenant_id AND p.id = NEW.product_id)
   WHERE sale_id = NEW.sale_id AND seq = NEW.seq;
END;

-- Relação de devedores e dívida mais antiga: extrato do fiado por cliente em ordem
CREATE INDEX IF NOT EXISTS ix_customers_saldo ON customers(tenant_id, saldo_cent);
