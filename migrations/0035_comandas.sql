-- Adicional Mesas e comandas (Fase 1): comanda/mesa aberta recebe itens de vários aparelhos
-- e é fechada no caixa como uma venda comum (NFC-e, Pix, fiado, estoque e fechamento de caixa).

CREATE TABLE comandas (
  tenant_id     TEXT NOT NULL REFERENCES tenants(id),
  id            TEXT NOT NULL,
  numero        INTEGER NOT NULL,                 -- nº do cartão da comanda ou da mesa
  nome          TEXT,                             -- ex.: "Mesa da varanda", "João"
  status        TEXT NOT NULL DEFAULT 'ABERTA',   -- ABERTA | NO_CAIXA | FECHADA | CANCELADA
  aberta_por    TEXT,
  aberta_em     TEXT NOT NULL,
  no_caixa_em   TEXT,                             -- levada ao caixa (não recebe itens até voltar ou fechar)
  sale_id       TEXT,                             -- venda que fechou a comanda
  fechada_em    TEXT,
  cancel_motivo TEXT,
  PRIMARY KEY (tenant_id, id)
);
-- Um número só pode estar em uma comanda aberta por vez
CREATE UNIQUE INDEX comandas_numero_aberta ON comandas(tenant_id, numero) WHERE status IN ('ABERTA', 'NO_CAIXA');
CREATE INDEX comandas_status ON comandas(tenant_id, status);

CREATE TABLE comanda_itens (
  tenant_id     TEXT NOT NULL REFERENCES tenants(id),
  comanda_id    TEXT NOT NULL,
  seq           INTEGER NOT NULL,
  product_id    TEXT NOT NULL,
  descricao     TEXT NOT NULL,
  unidade       TEXT NOT NULL,
  qtd_milesimos INTEGER NOT NULL,
  preco_cent    INTEGER NOT NULL,
  obs           TEXT,                             -- "sem cebola", "bem passado"
  user_id       TEXT,
  user_nome     TEXT,
  criado_em     TEXT NOT NULL,
  cancelado_em  TEXT,
  cancelado_por TEXT,
  PRIMARY KEY (tenant_id, comanda_id, seq)
);
