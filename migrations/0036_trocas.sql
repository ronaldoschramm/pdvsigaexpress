-- Troca e devolução no caixa (plano básico).
-- O cliente devolve itens de uma venda já feita: o estoque volta e o valor vira
-- vale-troca, dinheiro devolvido da gaveta, estorno no cartão/Pix ou abatimento do fiado.
-- Fase 1: não emite NF-e de devolução (fica com o contador / adicional de notas).

CREATE TABLE devolucoes (
  tenant_id   TEXT NOT NULL REFERENCES tenants(id),
  id          TEXT NOT NULL,
  sale_id     TEXT NOT NULL,
  user_id     TEXT,
  session_id  TEXT,                    -- caixa aberto de quem registrou (dinheiro sai dele)
  destino     TEXT NOT NULL,           -- VALE | DINHEIRO | ESTORNO | FIADO
  total_cent  INTEGER NOT NULL,
  vale_id     TEXT,
  customer_id TEXT,                    -- destino FIADO: conta abatida
  motivo      TEXT,
  criado_em   TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  PRIMARY KEY (tenant_id, id)
);
CREATE INDEX ix_devolucoes_venda ON devolucoes(tenant_id, sale_id);
CREATE INDEX ix_devolucoes_data ON devolucoes(tenant_id, criado_em);
CREATE INDEX ix_devolucoes_sessao ON devolucoes(tenant_id, session_id);

CREATE TABLE devolucao_itens (
  tenant_id     TEXT NOT NULL REFERENCES tenants(id),
  devolucao_id  TEXT NOT NULL,
  sale_id       TEXT NOT NULL,
  seq           INTEGER NOT NULL,      -- seq do item na venda
  product_id    TEXT,
  descricao     TEXT NOT NULL,
  unidade       TEXT NOT NULL,
  qtd_milesimos INTEGER NOT NULL,
  valor_cent    INTEGER NOT NULL,      -- valor devolvido (já com o desconto da venda rateado)
  PRIMARY KEY (tenant_id, devolucao_id, seq)
);
CREATE INDEX ix_devolucao_itens_venda ON devolucao_itens(tenant_id, sale_id, seq);

-- Vale-troca: crédito ao portador, usado como forma de pagamento (VALE) no caixa.
CREATE TABLE vales (
  tenant_id    TEXT NOT NULL REFERENCES tenants(id),
  id           TEXT NOT NULL,
  codigo       TEXT NOT NULL,          -- 8 dígitos, impresso no comprovante
  valor_cent   INTEGER NOT NULL,
  saldo_cent   INTEGER NOT NULL,
  customer_id  TEXT,
  devolucao_id TEXT,
  user_id      TEXT,
  cancelado_em TEXT,
  cancelado_por TEXT,
  criado_em    TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  PRIMARY KEY (tenant_id, id)
);
CREATE UNIQUE INDEX ux_vales_codigo ON vales(tenant_id, codigo);

-- Pagamento com vale-troca: qual vale foi usado.
ALTER TABLE sale_payments ADD COLUMN vale_id TEXT;

-- Item devolvido volta ao estoque (uma vez só: a devolução é gravada uma vez).
CREATE TRIGGER trg_estoque_devolucao AFTER INSERT ON devolucao_itens
WHEN NEW.product_id IS NOT NULL
BEGIN
  INSERT INTO stock_moves (id, tenant_id, product_id, tipo, qtd_milesimos, ref, motivo)
    SELECT lower(hex(randomblob(16))), NEW.tenant_id, NEW.product_id, 'DEVOLUCAO', NEW.qtd_milesimos, NEW.sale_id, 'Troca/devolução do cliente'
      FROM products WHERE tenant_id = NEW.tenant_id AND id = NEW.product_id AND estoque_milesimos IS NOT NULL;
  UPDATE products SET estoque_milesimos = estoque_milesimos + NEW.qtd_milesimos
   WHERE tenant_id = NEW.tenant_id AND id = NEW.product_id AND estoque_milesimos IS NOT NULL;
END;

-- Venda paga com vale: baixa o saldo quando o pagamento é gravado de fato
-- (o reenvio da fila offline usa INSERT OR IGNORE, então nunca baixa duas vezes).
CREATE TRIGGER trg_vale_venda AFTER INSERT ON sale_payments
WHEN NEW.forma = 'VALE' AND NEW.vale_id IS NOT NULL
BEGIN
  UPDATE vales SET saldo_cent = saldo_cent - NEW.valor_cent
   WHERE tenant_id = NEW.tenant_id AND id = NEW.vale_id;
END;

-- Venda paga com vale cancelada: o valor volta para o vale (uma vez só).
CREATE TRIGGER trg_vale_cancelamento AFTER UPDATE OF status ON sales
WHEN NEW.status = 'CANCELADA' AND OLD.status <> 'CANCELADA'
BEGIN
  UPDATE vales SET saldo_cent = saldo_cent +
         (SELECT SUM(p.valor_cent) FROM sale_payments p WHERE p.tenant_id = NEW.tenant_id AND p.sale_id = NEW.id AND p.forma = 'VALE' AND p.vale_id = vales.id)
   WHERE tenant_id = NEW.tenant_id
     AND id IN (SELECT vale_id FROM sale_payments WHERE tenant_id = NEW.tenant_id AND sale_id = NEW.id AND forma = 'VALE' AND vale_id IS NOT NULL);
END;
