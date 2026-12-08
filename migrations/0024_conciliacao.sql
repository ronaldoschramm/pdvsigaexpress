-- Financeiro fase 2: conciliação bancária (extrato OFX importado, linha a linha).
CREATE TABLE fin_extrato (
  tenant_id        TEXT NOT NULL REFERENCES tenants(id),
  id               TEXT NOT NULL,
  conta_id         TEXT NOT NULL,
  chave            TEXT NOT NULL,                 -- FITID|data|valor|histórico#n (não importa a mesma linha duas vezes)
  data             TEXT NOT NULL,                 -- AAAA-MM-DD
  valor_cent       INTEGER NOT NULL,              -- positivo = entrada, negativo = saída
  descricao        TEXT NOT NULL,
  tipo_banco       TEXT,                          -- TRNTYPE do OFX
  status           TEXT NOT NULL DEFAULT 'PENDENTE', -- PENDENTE | CONCILIADO | IGNORADO
  movimento_id     TEXT,                          -- lançamento do Financeiro que corresponde a esta linha
  criou_movimento  INTEGER NOT NULL DEFAULT 0,    -- 1 = o lançamento foi criado a partir desta linha (sai junto ao desfazer)
  importado_em     TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  PRIMARY KEY (tenant_id, id)
);
CREATE UNIQUE INDEX ux_fin_extrato_chave ON fin_extrato(tenant_id, conta_id, chave);
CREATE UNIQUE INDEX ux_fin_extrato_mov ON fin_extrato(tenant_id, movimento_id) WHERE movimento_id IS NOT NULL;
CREATE INDEX ix_fin_extrato_conta ON fin_extrato(tenant_id, conta_id, status, data);

-- último saldo informado pelo banco no OFX, para comparar com o saldo do sistema
ALTER TABLE fin_contas ADD COLUMN extrato_saldo_cent INTEGER;
ALTER TABLE fin_contas ADD COLUMN extrato_saldo_em TEXT;
