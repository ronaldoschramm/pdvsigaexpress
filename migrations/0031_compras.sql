-- Adicional Compras: fornecedores, pedido de compra, sugestão de compra, recebimento com conferência,
-- custo médio e sugestão de preço de venda. A importação do XML da NF-e de compra (Estoque) continua
-- no plano básico; com o adicional ela também liga a nota ao pedido e ao fornecedor.

ALTER TABLE tenants ADD COLUMN compras_margem_bp INTEGER NOT NULL DEFAULT 5000;      -- margem padrão sobre o custo (5000 = 50%)
ALTER TABLE tenants ADD COLUMN compras_dias_cobertura INTEGER NOT NULL DEFAULT 30;   -- a sugestão cobre N dias de venda
ALTER TABLE tenants ADD COLUMN compras_operador_custo INTEGER NOT NULL DEFAULT 0;    -- 1 = operador vê custos

ALTER TABLE products ADD COLUMN margem_bp INTEGER;              -- margem do produto (NULL = padrão da loja)
ALTER TABLE products ADD COLUMN preco_sugerido_cent INTEGER;    -- preço novo sugerido depois de uma compra (aguarda o gerente)
ALTER TABLE products ADD COLUMN preco_sugerido_em TEXT;

CREATE TABLE compras_fornecedores (
  tenant_id     TEXT NOT NULL REFERENCES tenants(id),
  id            TEXT NOT NULL,
  documento     TEXT,                                 -- CNPJ/CPF só dígitos
  nome          TEXT NOT NULL,
  contato       TEXT,
  telefone      TEXT,                                 -- WhatsApp com DDD
  email         TEXT,
  prazo_dias    INTEGER,                              -- prazo de entrega
  condicao      TEXT,                                 -- condição de pagamento padrão (texto livre: "28 dias", "30/60/90")
  obs           TEXT,
  ativo         INTEGER NOT NULL DEFAULT 1,
  criado_em     TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  PRIMARY KEY (tenant_id, id)
);
CREATE UNIQUE INDEX ux_compras_fornecedor_doc ON compras_fornecedores(tenant_id, documento) WHERE documento IS NOT NULL;

-- O que cada fornecedor vende: código dele, embalagem e último custo (aprendido nas compras)
CREATE TABLE compras_produto_fornecedor (
  tenant_id          TEXT NOT NULL REFERENCES tenants(id),
  fornecedor_id      TEXT NOT NULL,
  product_id         TEXT NOT NULL,
  codigo_fornecedor  TEXT,
  fator              INTEGER NOT NULL DEFAULT 1,      -- unidades do PDV por embalagem do fornecedor
  ultimo_custo_cent  INTEGER,                         -- por unidade do PDV
  ultima_compra_em   TEXT,
  PRIMARY KEY (tenant_id, fornecedor_id, product_id)
);
CREATE INDEX ix_compras_pf_codigo ON compras_produto_fornecedor(tenant_id, fornecedor_id, codigo_fornecedor);
CREATE INDEX ix_compras_pf_produto ON compras_produto_fornecedor(tenant_id, product_id);

CREATE TABLE compras_pedidos (
  tenant_id      TEXT NOT NULL REFERENCES tenants(id),
  id             TEXT NOT NULL,
  numero         INTEGER NOT NULL,
  fornecedor_id  TEXT NOT NULL,
  status         TEXT NOT NULL DEFAULT 'RASCUNHO',   -- RASCUNHO | ENVIADO | PARCIAL | RECEBIDO | CANCELADO
  previsao       TEXT,                               -- AAAA-MM-DD
  condicao       TEXT,
  frete_cent     INTEGER NOT NULL DEFAULT 0,
  obs            TEXT,
  total_cent     INTEGER NOT NULL DEFAULT 0,         -- itens + frete
  enviado_em     TEXT,
  recebido_em    TEXT,
  cancelado_em   TEXT,
  cancel_motivo  TEXT,
  user_id        TEXT,
  criado_em      TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  atualizado_em  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  PRIMARY KEY (tenant_id, id)
);
CREATE UNIQUE INDEX ux_compras_pedido_numero ON compras_pedidos(tenant_id, numero);
CREATE INDEX ix_compras_pedido_status ON compras_pedidos(tenant_id, status);

-- Quantidades e custos na unidade do PDV; `fator` só para mostrar a embalagem (2 CX = 24 UN)
CREATE TABLE compras_pedido_itens (
  tenant_id            TEXT NOT NULL REFERENCES tenants(id),
  pedido_id            TEXT NOT NULL,
  seq                  INTEGER NOT NULL,
  product_id           TEXT NOT NULL,
  descricao            TEXT NOT NULL,
  fator                INTEGER NOT NULL DEFAULT 1,
  qtd_milesimos        INTEGER NOT NULL,
  custo_cent           INTEGER NOT NULL,              -- por unidade do PDV
  recebido_milesimos   INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (tenant_id, pedido_id, seq)
);
CREATE INDEX ix_compras_pi_produto ON compras_pedido_itens(tenant_id, product_id);

-- Cada entrada de mercadoria (XML ou manual), com a conferência
CREATE TABLE compras_recebimentos (
  tenant_id      TEXT NOT NULL REFERENCES tenants(id),
  id             TEXT NOT NULL,
  pedido_id      TEXT,
  fornecedor_id  TEXT,
  origem         TEXT NOT NULL,                      -- XML | MANUAL
  nfe_chave      TEXT,
  numero_nota    TEXT,
  itens_cent     INTEGER NOT NULL DEFAULT 0,
  frete_cent     INTEGER NOT NULL DEFAULT 0,
  total_cent     INTEGER NOT NULL DEFAULT 0,
  divergencias   TEXT,                               -- JSON: [{descricao, pedido, recebido, custoPedido, custoNota}]
  obs            TEXT,
  user_id        TEXT,
  user_nome      TEXT,
  criado_em      TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  PRIMARY KEY (tenant_id, id)
);
CREATE INDEX ix_compras_receb_data ON compras_recebimentos(tenant_id, criado_em);

CREATE TABLE compras_recebimento_itens (
  tenant_id         TEXT NOT NULL REFERENCES tenants(id),
  recebimento_id    TEXT NOT NULL,
  seq               INTEGER NOT NULL,
  product_id        TEXT NOT NULL,
  descricao         TEXT NOT NULL,
  qtd_milesimos     INTEGER NOT NULL,
  custo_cent        INTEGER NOT NULL,                -- custo desta compra (com o frete rateado), por unidade do PDV
  custo_anterior    INTEGER,
  custo_medio       INTEGER,                         -- custo médio depois da entrada
  PRIMARY KEY (tenant_id, recebimento_id, seq)
);
CREATE INDEX ix_compras_ri_produto ON compras_recebimento_itens(tenant_id, product_id);
