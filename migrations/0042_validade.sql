-- Controle de validade por remessa (todos os planos). Cada entrada com data de validade vira uma remessa.
-- Quanto resta de cada remessa não é gravado: sai do estoque atual, supondo que vende primeiro o que vence antes
-- (o estoque atual fica com as remessas que vencem por último). Assim venda offline, cancelamento, troca e
-- inventário continuam do jeito que são, sem nada a mais no caixa.
CREATE TABLE validades (
  tenant_id     TEXT NOT NULL REFERENCES tenants(id),
  id            TEXT PRIMARY KEY,
  product_id    TEXT NOT NULL,
  validade      TEXT NOT NULL,          -- AAAA-MM-DD
  qtd_milesimos INTEGER NOT NULL,       -- quanto entrou com esta validade
  origem        TEXT NOT NULL,          -- ENTRADA | NFE | COMPRA | INFORMADA
  ref           TEXT,                   -- chave da NF-e ou id do recebimento
  lote          TEXT,
  baixada_em    TEXT,                   -- saiu da lista: perda por vencimento ou retirada
  baixa_milesimos INTEGER,              -- quanto foi baixado do estoque como perda (0 = só tirou da lista)
  user_id       TEXT,
  criado_em     TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX ix_validades_ativas ON validades(tenant_id, product_id, validade) WHERE baixada_em IS NULL;
