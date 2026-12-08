-- Adicionais pagos por loja (opcionais). Sem linha ativa aqui, a loja não vê nada do módulo.
-- status: TESTE (até teste_ate) | ATIVO (assinatura no Asaas) | CORTESIA (liberado pela administração) | CANCELADO
CREATE TABLE tenant_modulos (
  tenant_id              TEXT NOT NULL REFERENCES tenants(id),
  modulo                 TEXT NOT NULL,          -- FINANCEIRO | NOTAS
  status                 TEXT NOT NULL,
  teste_ate              TEXT,                   -- AAAA-MM-DD (último dia do teste, horário de Brasília)
  asaas_subscription_id  TEXT,
  valor_cent             INTEGER,
  criado_em              TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  atualizado_em          TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  PRIMARY KEY (tenant_id, modulo)
);

-- ---------------------------------------------------------------------------
-- Financeiro
-- ---------------------------------------------------------------------------

-- Onde o dinheiro fica: caixa da loja, contas bancárias, carteiras digitais (Asaas, Mercado Pago)
CREATE TABLE fin_contas (
  tenant_id           TEXT NOT NULL REFERENCES tenants(id),
  id                  TEXT NOT NULL,
  nome                TEXT NOT NULL,
  tipo                TEXT NOT NULL,             -- CAIXA | BANCO | CARTEIRA
  saldo_inicial_cent  INTEGER NOT NULL DEFAULT 0,
  saldo_inicial_em    TEXT,                      -- AAAA-MM-DD
  ativo               INTEGER NOT NULL DEFAULT 1,
  criado_em           TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  PRIMARY KEY (tenant_id, id)
);

-- Plano de contas simples
CREATE TABLE fin_categorias (
  tenant_id  TEXT NOT NULL REFERENCES tenants(id),
  id         TEXT NOT NULL,
  nome       TEXT NOT NULL,
  tipo       TEXT NOT NULL,                      -- RECEITA | DESPESA
  ativo      INTEGER NOT NULL DEFAULT 1,
  PRIMARY KEY (tenant_id, id)
);

-- Contas a pagar e a receber (uma linha por parcela)
CREATE TABLE fin_titulos (
  tenant_id        TEXT NOT NULL REFERENCES tenants(id),
  id               TEXT NOT NULL,
  tipo             TEXT NOT NULL,                -- RECEBER | PAGAR
  descricao        TEXT NOT NULL,
  pessoa_nome      TEXT,
  pessoa_doc       TEXT,                         -- CPF/CNPJ só números
  pessoa_email     TEXT,
  pessoa_telefone  TEXT,
  customer_id      TEXT,                         -- cliente do PDV (fiado)
  categoria_id     TEXT,
  conta_id         TEXT,                         -- conta prevista para pagar/receber
  valor_cent       INTEGER NOT NULL,
  vencimento       TEXT NOT NULL,                -- AAAA-MM-DD
  parcela          INTEGER NOT NULL DEFAULT 1,
  parcelas         INTEGER NOT NULL DEFAULT 1,
  grupo_id         TEXT,                         -- parcelas do mesmo lançamento
  origem           TEXT NOT NULL DEFAULT 'MANUAL', -- MANUAL | FIADO | NFE_COMPRA
  origem_ref       TEXT,                         -- chave da NF-e, id do cliente…
  status           TEXT NOT NULL DEFAULT 'ABERTO', -- ABERTO | PAGO | CANCELADO
  pago_cent        INTEGER,
  pago_em          TEXT,                         -- AAAA-MM-DD
  multa_pct        REAL,
  juros_mes_pct    REAL,
  obs              TEXT,
  user_id          TEXT,
  criado_em        TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  atualizado_em    TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  PRIMARY KEY (tenant_id, id)
);
CREATE INDEX ix_fin_titulos_venc ON fin_titulos(tenant_id, tipo, status, vencimento);
CREATE INDEX ix_fin_titulos_grupo ON fin_titulos(tenant_id, grupo_id);
-- duplicata de uma NF-e de compra entra uma vez só
CREATE UNIQUE INDEX ux_fin_titulos_nfe ON fin_titulos(tenant_id, origem_ref, parcela) WHERE origem = 'NFE_COMPRA';

-- Dinheiro que entrou ou saiu de fato (base do fluxo de caixa realizado). As vendas do caixa do PDV
-- não são copiadas para cá: o fluxo lê direto de sale_payments.
CREATE TABLE fin_movimentos (
  tenant_id     TEXT NOT NULL REFERENCES tenants(id),
  id            TEXT NOT NULL,
  conta_id      TEXT NOT NULL,
  titulo_id     TEXT,
  tipo          TEXT NOT NULL,                   -- ENTRADA | SAIDA
  valor_cent    INTEGER NOT NULL,                -- sempre positivo
  data          TEXT NOT NULL,                   -- AAAA-MM-DD
  descricao     TEXT NOT NULL,
  categoria_id  TEXT,
  forma         TEXT,                            -- DINHEIRO | PIX | BOLETO | CARTAO | TRANSFERENCIA
  transferencia_id TEXT,                         -- par de movimentos de uma transferência entre contas
  user_id       TEXT,
  criado_em     TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  PRIMARY KEY (tenant_id, id)
);
CREATE INDEX ix_fin_movimentos_data ON fin_movimentos(tenant_id, data);
CREATE INDEX ix_fin_movimentos_titulo ON fin_movimentos(tenant_id, titulo_id);

-- Boleto/Pix emitido para um título a receber
CREATE TABLE fin_cobrancas (
  tenant_id      TEXT NOT NULL REFERENCES tenants(id),
  id             TEXT NOT NULL,
  titulo_id      TEXT NOT NULL,
  provedor       TEXT NOT NULL,                  -- ASAAS | MERCADOPAGO
  externo_id     TEXT NOT NULL,
  status         TEXT NOT NULL DEFAULT 'PENDENTE', -- PENDENTE | PAGA | CANCELADA
  valor_cent     INTEGER NOT NULL,
  vencimento     TEXT NOT NULL,
  link           TEXT,                           -- página de pagamento (boleto + Pix)
  boleto_url     TEXT,
  linha_digitavel TEXT,
  pix_copia_cola TEXT,
  criado_em      TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  atualizado_em  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  PRIMARY KEY (tenant_id, id)
);
CREATE INDEX ix_fin_cobrancas_titulo ON fin_cobrancas(tenant_id, titulo_id);
CREATE UNIQUE INDEX ux_fin_cobrancas_externo ON fin_cobrancas(provedor, externo_id);

-- Conta da PRÓPRIA loja no Asaas/Mercado Pago (o dinheiro cai para o lojista, não para a plataforma)
CREATE TABLE fin_integracoes (
  tenant_id       TEXT NOT NULL REFERENCES tenants(id),
  provedor        TEXT NOT NULL,                 -- ASAAS | MERCADOPAGO
  ambiente        TEXT NOT NULL DEFAULT 'PRODUCAO', -- SANDBOX | PRODUCAO
  credencial_enc  TEXT NOT NULL,                 -- chave de API criptografada (SECRETS_KEY)
  webhook_token   TEXT NOT NULL,                 -- token que o provedor manda de volta no aviso de pagamento
  webhook_ok      INTEGER NOT NULL DEFAULT 0,    -- 1 = aviso cadastrado sozinho no provedor
  conta_id        TEXT,                          -- conta do financeiro onde os recebimentos caem
  ativo           INTEGER NOT NULL DEFAULT 1,
  atualizado_em   TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  PRIMARY KEY (tenant_id, provedor)
);

-- Configuração da cobrança da loja: encargos e lembretes
CREATE TABLE fin_config (
  tenant_id        TEXT PRIMARY KEY REFERENCES tenants(id),
  multa_pct        REAL NOT NULL DEFAULT 2,
  juros_mes_pct    REAL NOT NULL DEFAULT 1,
  lembretes_ativos INTEGER NOT NULL DEFAULT 1,
  etapas           TEXT NOT NULL DEFAULT '[-3,0,1,5]', -- dias em relação ao vencimento
  atualizado_em    TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

-- Cada lembrete enviado (um por título, etapa e canal)
CREATE TABLE fin_lembretes (
  tenant_id   TEXT NOT NULL REFERENCES tenants(id),
  id          TEXT NOT NULL,
  titulo_id   TEXT NOT NULL,
  etapa       INTEGER NOT NULL,                  -- dias em relação ao vencimento (-3, 0, 1…)
  canal       TEXT NOT NULL,                     -- EMAIL | WHATSAPP
  destino     TEXT NOT NULL,
  status      TEXT NOT NULL,                     -- ENVIADO | FALHOU
  erro        TEXT,
  criado_em   TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  PRIMARY KEY (tenant_id, id)
);
CREATE UNIQUE INDEX ux_fin_lembretes ON fin_lembretes(tenant_id, titulo_id, etapa, canal);
