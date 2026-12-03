-- PDV Express — schema inicial (multi-tenant)
-- Regra: toda tabela de negócio carrega tenant_id e todo índice começa por tenant_id.
-- Valores monetários em centavos (INTEGER); datas em ISO-8601 UTC (TEXT).

CREATE TABLE tenants (
  id            TEXT PRIMARY KEY,
  slug          TEXT NOT NULL UNIQUE,
  cnpj          TEXT NOT NULL,
  razao_social  TEXT NOT NULL,
  nome_fantasia TEXT,
  ie            TEXT,
  regime        TEXT NOT NULL DEFAULT 'SIMPLES',      -- SIMPLES | NORMAL
  uf            TEXT NOT NULL,
  endereco_json TEXT,
  ambiente      TEXT NOT NULL DEFAULT 'HOMOLOGACAO',  -- HOMOLOGACAO | PRODUCAO
  serie_nfce    INTEGER NOT NULL DEFAULT 1,
  chave_pix     TEXT,
  devnota_token_enc TEXT,                             -- AES-GCM, nunca vai ao navegador
  plano         TEXT NOT NULL DEFAULT 'FREE',
  ativo         INTEGER NOT NULL DEFAULT 1,
  criado_em     TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE UNIQUE INDEX ux_tenants_cnpj ON tenants(cnpj);

CREATE TABLE users (
  id          TEXT PRIMARY KEY,
  tenant_id   TEXT NOT NULL REFERENCES tenants(id),
  nome        TEXT NOT NULL,
  email       TEXT,                 -- obrigatório para GERENTE (login por e-mail)
  senha_hash  TEXT,
  pin_hash    TEXT,                 -- operador troca de usuário no caixa por PIN
  papel       TEXT NOT NULL DEFAULT 'OPERADOR',  -- GERENTE | OPERADOR
  limite_desconto_pct INTEGER NOT NULL DEFAULT 5,
  ativo       INTEGER NOT NULL DEFAULT 1,
  criado_em   TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE UNIQUE INDEX ux_users_email ON users(email) WHERE email IS NOT NULL;
CREATE INDEX ix_users_tenant ON users(tenant_id);

CREATE TABLE sessions (
  id          TEXT PRIMARY KEY,     -- hash SHA-256 do token do cookie
  tenant_id   TEXT NOT NULL REFERENCES tenants(id),
  user_id     TEXT NOT NULL REFERENCES users(id),
  expira_em   TEXT NOT NULL,
  criado_em   TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX ix_sessions_tenant ON sessions(tenant_id);

CREATE TABLE fiscal_profiles (
  id          TEXT PRIMARY KEY,
  tenant_id   TEXT NOT NULL REFERENCES tenants(id),
  nome        TEXT NOT NULL,
  cfop        TEXT NOT NULL DEFAULT '5102',
  csosn_cst   TEXT NOT NULL,
  origem      INTEGER NOT NULL DEFAULT 0,
  pis_cofins_cst TEXT NOT NULL DEFAULT '49',
  cest_padrao TEXT,
  padrao      INTEGER NOT NULL DEFAULT 0,
  criado_em   TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX ix_fiscal_profiles_tenant ON fiscal_profiles(tenant_id);

CREATE TABLE products (
  id          TEXT PRIMARY KEY,
  tenant_id   TEXT NOT NULL REFERENCES tenants(id),
  codigo      TEXT,
  ean         TEXT,
  descricao   TEXT NOT NULL,
  preco_cent  INTEGER NOT NULL,
  unidade     TEXT NOT NULL DEFAULT 'UN',
  ncm         TEXT NOT NULL,
  cest        TEXT,
  fiscal_profile_id TEXT REFERENCES fiscal_profiles(id),
  favorito    INTEGER NOT NULL DEFAULT 0,
  ativo       INTEGER NOT NULL DEFAULT 1,
  updated_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX ix_products_tenant_updated ON products(tenant_id, updated_at);
CREATE UNIQUE INDEX ux_products_tenant_ean ON products(tenant_id, ean) WHERE ean IS NOT NULL;
CREATE UNIQUE INDEX ux_products_tenant_codigo ON products(tenant_id, codigo) WHERE codigo IS NOT NULL;

CREATE TABLE customers (
  id          TEXT PRIMARY KEY,
  tenant_id   TEXT NOT NULL REFERENCES tenants(id),
  nome        TEXT,
  documento   TEXT NOT NULL,
  whatsapp    TEXT,
  criado_em   TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE UNIQUE INDEX ux_customers_tenant_doc ON customers(tenant_id, documento);

CREATE TABLE cash_sessions (
  id            TEXT PRIMARY KEY,
  tenant_id     TEXT NOT NULL REFERENCES tenants(id),
  user_id       TEXT NOT NULL REFERENCES users(id),
  caixa         TEXT NOT NULL DEFAULT 'CAIXA-1',
  aberto_em     TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  fechado_em    TEXT,
  fundo_cent    INTEGER NOT NULL DEFAULT 0,
  contado_json  TEXT,
  esperado_json TEXT
);
CREATE INDEX ix_cash_sessions_tenant ON cash_sessions(tenant_id, aberto_em);

CREATE TABLE cash_movements (
  id          TEXT PRIMARY KEY,
  tenant_id   TEXT NOT NULL REFERENCES tenants(id),
  session_id  TEXT NOT NULL REFERENCES cash_sessions(id),
  tipo        TEXT NOT NULL,        -- SANGRIA | SUPRIMENTO
  valor_cent  INTEGER NOT NULL,
  motivo      TEXT,
  user_id     TEXT REFERENCES users(id),
  em          TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX ix_cash_movements_tenant ON cash_movements(tenant_id, session_id);

CREATE TABLE sales (
  id            TEXT PRIMARY KEY,   -- UUID gerado no aparelho (idempotência)
  tenant_id     TEXT NOT NULL REFERENCES tenants(id),
  session_id    TEXT REFERENCES cash_sessions(id),
  user_id       TEXT REFERENCES users(id),
  tipo          TEXT NOT NULL,      -- GERENCIAL | FISCAL
  status        TEXT NOT NULL,      -- GERENCIAL_CONCLUIDA | FISCAL_PENDENTE | FISCAL_PROCESSANDO | AUTORIZADA | REJEITADA | CONTINGENCIA | CANCELADA
  total_cent    INTEGER NOT NULL,
  desconto_cent INTEGER NOT NULL DEFAULT 0,
  customer_doc  TEXT,
  pediu_nota    INTEGER NOT NULL DEFAULT 0,
  criado_em     TEXT NOT NULL,
  sincronizado_em TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX ix_sales_tenant_data ON sales(tenant_id, criado_em);
CREATE INDEX ix_sales_tenant_status ON sales(tenant_id, status);

CREATE TABLE sale_items (
  sale_id       TEXT NOT NULL REFERENCES sales(id),
  tenant_id     TEXT NOT NULL REFERENCES tenants(id),
  seq           INTEGER NOT NULL,
  product_id    TEXT,
  descricao     TEXT NOT NULL,
  qtd_milesimos INTEGER NOT NULL,   -- 1 UN = 1000; 0,350 KG = 350
  preco_cent    INTEGER NOT NULL,
  desconto_cent INTEGER NOT NULL DEFAULT 0,
  unidade       TEXT NOT NULL,
  ncm           TEXT NOT NULL,
  cfop          TEXT NOT NULL,
  csosn_cst     TEXT NOT NULL,
  PRIMARY KEY (sale_id, seq)
);
CREATE INDEX ix_sale_items_tenant ON sale_items(tenant_id);

CREATE TABLE sale_payments (
  sale_id     TEXT NOT NULL REFERENCES sales(id),
  tenant_id   TEXT NOT NULL REFERENCES tenants(id),
  seq         INTEGER NOT NULL,
  forma       TEXT NOT NULL,        -- DINHEIRO | PIX | CREDITO | DEBITO
  valor_cent  INTEGER NOT NULL,
  troco_cent  INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (sale_id, seq)
);
CREATE INDEX ix_sale_payments_tenant ON sale_payments(tenant_id);

CREATE TABLE fiscal_docs (
  id            TEXT PRIMARY KEY,
  tenant_id     TEXT NOT NULL REFERENCES tenants(id),
  sale_id       TEXT NOT NULL REFERENCES sales(id),
  serie         INTEGER NOT NULL,
  numero        INTEGER NOT NULL,
  chave         TEXT,
  protocolo     TEXT,
  status        TEXT NOT NULL,
  motivo_rejeicao TEXT,
  qrcode_url    TEXT,
  xml_r2_key    TEXT,
  pdf_r2_key    TEXT,
  provider_ref  TEXT,
  autorizado_em TEXT,
  criado_em     TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX ix_fiscal_docs_tenant_sale ON fiscal_docs(tenant_id, sale_id);
CREATE UNIQUE INDEX ux_fiscal_docs_numero ON fiscal_docs(tenant_id, serie, numero);

CREATE TABLE audit_log (
  id          TEXT PRIMARY KEY,
  tenant_id   TEXT NOT NULL REFERENCES tenants(id),
  user_id     TEXT,
  acao        TEXT NOT NULL,
  alvo        TEXT,
  dados_json  TEXT,
  em          TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX ix_audit_tenant ON audit_log(tenant_id, em);
