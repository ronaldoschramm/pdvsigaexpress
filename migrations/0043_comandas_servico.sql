-- Mesas e comandas, fase 2: taxa de serviço (item "Taxa de serviço" na venda), dividir a conta e pagamento parcial.
ALTER TABLE tenants ADD COLUMN servico_bp INTEGER;              -- taxa de serviço em centésimos de % (1000 = 10%); NULL = desligada
ALTER TABLE tenants ADD COLUMN servico_product_id TEXT;         -- produto "Taxa de serviço" (sai como item da venda e da NFC-e)
ALTER TABLE products ADD COLUMN servico INTEGER NOT NULL DEFAULT 0; -- 1 = o item da taxa de serviço (fora da busca do caixa)
ALTER TABLE comanda_itens ADD COLUMN pago_milesimos INTEGER NOT NULL DEFAULT 0; -- quanto do item já foi pago em pagamento parcial
ALTER TABLE sales ADD COLUMN comanda_id TEXT;
ALTER TABLE sales ADD COLUMN servico_cent INTEGER NOT NULL DEFAULT 0;
ALTER TABLE sales ADD COLUMN servico_tirado INTEGER NOT NULL DEFAULT 0; -- o cliente não quis pagar a taxa
CREATE INDEX ix_sales_comanda ON sales(tenant_id, comanda_id) WHERE comanda_id IS NOT NULL;

-- Itens da comanda pagos por uma venda parcial (cada um paga o que consumiu; meio a meio = metade da quantidade).
CREATE TABLE comanda_pagos (
  tenant_id     TEXT NOT NULL REFERENCES tenants(id),
  sale_id       TEXT NOT NULL,
  comanda_id    TEXT NOT NULL,
  seq           INTEGER NOT NULL,
  qtd_milesimos INTEGER NOT NULL,
  PRIMARY KEY (tenant_id, sale_id, seq)
);

-- Só soma quando a linha é gravada de fato (o reenvio da fila offline usa INSERT OR IGNORE).
CREATE TRIGGER trg_comanda_pago AFTER INSERT ON comanda_pagos
BEGIN
  UPDATE comanda_itens SET pago_milesimos = pago_milesimos + NEW.qtd_milesimos
   WHERE tenant_id = NEW.tenant_id AND comanda_id = NEW.comanda_id AND seq = NEW.seq;
END;

-- Venda parcial cancelada: os itens voltam a ficar em aberto na comanda.
CREATE TRIGGER trg_comanda_pago_cancelado AFTER UPDATE OF status ON sales
WHEN NEW.status = 'CANCELADA' AND OLD.status <> 'CANCELADA'
BEGIN
  UPDATE comanda_itens SET pago_milesimos = MAX(0, pago_milesimos - COALESCE((SELECT SUM(p.qtd_milesimos) FROM comanda_pagos p
          WHERE p.tenant_id = comanda_itens.tenant_id AND p.sale_id = NEW.id AND p.comanda_id = comanda_itens.comanda_id AND p.seq = comanda_itens.seq), 0))
   WHERE tenant_id = NEW.tenant_id
     AND EXISTS (SELECT 1 FROM comanda_pagos p WHERE p.tenant_id = NEW.tenant_id AND p.sale_id = NEW.id AND p.comanda_id = comanda_itens.comanda_id AND p.seq = comanda_itens.seq);
END;
