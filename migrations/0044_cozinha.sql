-- Mesas e comandas: tela da cozinha (e do bar). O pedido lançado na comanda aparece na tela; a cozinha marca pronto.
ALTER TABLE products ADD COLUMN preparo TEXT;                 -- NULL = não vai para a tela | 'COZINHA' | 'BAR'
ALTER TABLE comanda_itens ADD COLUMN preparo TEXT;            -- cópia do produto no lançamento
ALTER TABLE comanda_itens ADD COLUMN pronto_em TEXT;          -- a cozinha marcou pronto (ou deu ciência do cancelamento)
ALTER TABLE comanda_itens ADD COLUMN entregue_em TEXT;        -- o garçom levou à mesa (opcional)
ALTER TABLE tenants ADD COLUMN cozinha_amarelo_min INTEGER NOT NULL DEFAULT 10;
ALTER TABLE tenants ADD COLUMN cozinha_vermelho_min INTEGER NOT NULL DEFAULT 20;
CREATE INDEX ix_comanda_itens_preparo ON comanda_itens(tenant_id, criado_em) WHERE preparo IS NOT NULL;

-- Aparelho da cozinha: não é usuário (não conta no limite do plano); só vê pedidos e marca pronto.
CREATE TABLE cozinha_aparelhos (
  tenant_id   TEXT NOT NULL REFERENCES tenants(id),
  id          TEXT NOT NULL,
  nome        TEXT NOT NULL,
  setor       TEXT NOT NULL DEFAULT 'TUDO',   -- TUDO | COZINHA | BAR
  token_hash  TEXT NOT NULL,
  criado_em   TEXT NOT NULL,
  visto_em    TEXT,
  ativo       INTEGER NOT NULL DEFAULT 1,
  PRIMARY KEY (tenant_id, id)
);
CREATE UNIQUE INDEX ux_cozinha_token ON cozinha_aparelhos(token_hash);

-- Código de 6 dígitos para ligar o aparelho (vale 10 minutos, uma vez).
CREATE TABLE cozinha_codigos (
  codigo     TEXT PRIMARY KEY,
  tenant_id  TEXT NOT NULL,
  nome       TEXT NOT NULL,
  setor      TEXT NOT NULL,
  expira_em  TEXT NOT NULL
);

-- Tentativas erradas de código por IP (trava depois de 10 em 10 minutos).
CREATE TABLE cozinha_falhas (
  ip      TEXT NOT NULL,
  janela  TEXT NOT NULL,
  n       INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (ip, janela)
);
