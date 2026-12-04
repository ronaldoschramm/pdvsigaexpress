-- Inutilização de numeração da NFC-e (faixas de números que não viraram nota autorizada).
CREATE TABLE nfce_inutilizacoes (
  id              TEXT PRIMARY KEY,
  tenant_id       TEXT NOT NULL REFERENCES tenants(id),
  ambiente        TEXT NOT NULL,
  serie           INTEGER NOT NULL,
  numero_inicial  INTEGER NOT NULL,
  numero_final    INTEGER NOT NULL,
  justificativa   TEXT NOT NULL,
  status          TEXT NOT NULL,          -- PROCESSANDO | INUTILIZADA | RECUSADA
  protocolo       TEXT,                   -- protocolo do emissor (consulta do resultado)
  protocolo_sefaz TEXT,
  motivo          TEXT,                   -- motivo da recusa
  user_id         TEXT,
  criado_em       TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  concluido_em    TEXT
);
CREATE INDEX ix_inutilizacoes_serie ON nfce_inutilizacoes(tenant_id, serie, numero_inicial);
