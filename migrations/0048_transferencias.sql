-- Filiais, Fase 3: transferência de estoque entre lojas do mesmo grupo.
-- A loja que envia (tenant_id) baixa o estoque na hora; a loja que recebe (destino) confere e dá entrada.
-- Valor pelo custo da loja que envia. NF-e de transferência (CFOP 5152/6152) opcional, como rascunho no adicional Notas.
CREATE TABLE transferencias (
  tenant_id          TEXT NOT NULL REFERENCES tenants(id),   -- loja que envia
  id                 TEXT NOT NULL,
  grupo_id           TEXT NOT NULL,
  destino_tenant_id  TEXT NOT NULL REFERENCES tenants(id),
  status             TEXT NOT NULL,                          -- ENVIADA | RECEBIDA | RECEBIDA_DIFERENCA | CANCELADA
  observacao         TEXT,
  total_cent         INTEGER NOT NULL DEFAULT 0,             -- soma de custo × quantidade enviada
  nfe_id             TEXT,                                   -- rascunho/nota no adicional Notas da loja que envia
  criado_por         TEXT,
  criado_em          TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  recebido_por       TEXT,
  recebido_em        TEXT,
  cancelado_em       TEXT,
  PRIMARY KEY (tenant_id, id)
);
CREATE INDEX ix_transf_destino ON transferencias(destino_tenant_id, status, criado_em);
CREATE INDEX ix_transf_origem ON transferencias(tenant_id, criado_em);

CREATE TABLE transferencia_itens (
  tenant_id           TEXT NOT NULL,                        -- loja que envia
  transferencia_id    TEXT NOT NULL,
  seq                 INTEGER NOT NULL,
  product_id          TEXT NOT NULL,                        -- produto da loja que envia
  descricao           TEXT NOT NULL,
  codigo              TEXT,
  ean                 TEXT,
  unidade             TEXT NOT NULL,
  qtd_milesimos       INTEGER NOT NULL,
  custo_cent          INTEGER NOT NULL DEFAULT 0,
  recebido_milesimos  INTEGER,                              -- conferido na loja que recebe
  destino_product_id  TEXT,                                 -- produto em que entrou na loja que recebe
  PRIMARY KEY (tenant_id, transferencia_id, seq)
);
