-- Inutilização de numeração da NF-e (modelo 55) na mesma tabela da NFC-e (modelo 65)
ALTER TABLE nfce_inutilizacoes ADD COLUMN modelo INTEGER NOT NULL DEFAULT 65;
DROP INDEX IF EXISTS ix_inutilizacoes_serie;
CREATE INDEX ix_inutilizacoes_serie ON nfce_inutilizacoes(tenant_id, modelo, serie, numero_inicial);
