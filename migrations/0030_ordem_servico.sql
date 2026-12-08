-- Adicional Ordem de Serviço (OS): entrada do aparelho/veículo → orçamento → aprovação → execução → entrega e faturamento.
-- Técnico = operador do PDV (users). Peças = produtos (reservadas na aprovação, baixadas na entrega pela venda do caixa).
-- Mão de obra = serviços (tabela servicos, a mesma da NFS-e).

ALTER TABLE tenants ADD COLUMN os_termos TEXT;                      -- texto do comprovante de entrada (prazos, garantia, abandono)
ALTER TABLE tenants ADD COLUMN os_garantia_dias INTEGER NOT NULL DEFAULT 90;

CREATE TABLE os_ordens (
  tenant_id          TEXT NOT NULL REFERENCES tenants(id),
  id                 TEXT NOT NULL,
  numero             INTEGER NOT NULL,                -- sequencial por loja
  status             TEXT NOT NULL DEFAULT 'ABERTA',
    -- ABERTA | DIAGNOSTICO | ORCAMENTO | APROVADA | RECUSADA | EXECUCAO | AGUARDANDO_PECA | PRONTA | ENTREGUE | CANCELADA
  customer_id        TEXT NOT NULL,
  cliente_nome       TEXT NOT NULL,
  cliente_fone       TEXT,
  cliente_doc        TEXT,
  objeto_tipo        TEXT NOT NULL,                   -- celular, notebook, carro, moto, ar-condicionado…
  marca              TEXT,
  modelo             TEXT,
  identificacao      TEXT,                            -- nº de série / IMEI / placa
  km                 INTEGER,                         -- oficina
  acessorios         TEXT,
  estado_entrada     TEXT,                            -- riscos, trincas, avarias na entrada
  senha_enc          TEXT,                            -- senha/padrão de desbloqueio (criptografada)
  defeito            TEXT NOT NULL,                   -- relatado pelo cliente
  laudo              TEXT,                            -- o que foi feito (vai para a NFS-e)
  obs_interna        TEXT,
  prioridade         TEXT NOT NULL DEFAULT 'NORMAL',  -- NORMAL | URGENTE
  prazo              TEXT,                            -- AAAA-MM-DD
  tecnico_id         TEXT,
  tecnico_nome       TEXT,
  garantia_dias      INTEGER NOT NULL DEFAULT 90,
  desconto_cent      INTEGER NOT NULL DEFAULT 0,      -- desconto no total da OS
  servicos_cent      INTEGER NOT NULL DEFAULT 0,      -- soma dos serviços (com desconto por item)
  pecas_cent         INTEGER NOT NULL DEFAULT 0,      -- soma das peças (com desconto por item)
  total_cent         INTEGER NOT NULL DEFAULT 0,      -- serviços + peças - desconto
  orcamento_validade TEXT,
  aprovado_em        TEXT,
  aprovado_por       TEXT,                            -- quem aprovou (nome do cliente)
  aprovacao_forma    TEXT,                            -- BALCAO | TELEFONE | WHATSAPP
  recusa_motivo      TEXT,
  pronto_em          TEXT,
  entregue_em        TEXT,
  sale_id            TEXT,                            -- venda do caixa (mão de obra, ou tudo quando sem nota)
  sale_pecas_id      TEXT,                            -- venda das peças quando sai com NFC-e/NF-e
  nfe_id             TEXT,
  nfse_id            TEXT,
  cancel_motivo      TEXT,
  cancelado_em       TEXT,
  user_id            TEXT,
  criado_em          TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  atualizado_em      TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  PRIMARY KEY (tenant_id, id)
);
CREATE UNIQUE INDEX ux_os_numero ON os_ordens(tenant_id, numero);
CREATE INDEX ix_os_status ON os_ordens(tenant_id, status, prazo);
CREATE INDEX ix_os_cliente ON os_ordens(tenant_id, customer_id);

CREATE TABLE os_itens (
  tenant_id      TEXT NOT NULL REFERENCES tenants(id),
  os_id          TEXT NOT NULL,
  seq            INTEGER NOT NULL,
  tipo           TEXT NOT NULL,                       -- SERVICO | PECA
  servico_id     TEXT,
  product_id     TEXT,
  descricao      TEXT NOT NULL,
  qtd_milesimos  INTEGER NOT NULL,
  preco_cent     INTEGER NOT NULL,
  desconto_cent  INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (tenant_id, os_id, seq)
);
CREATE INDEX ix_os_itens_produto ON os_itens(tenant_id, product_id);

-- Histórico: cada mudança de situação (e eventos como "orçamento enviado"), com quem e quando
CREATE TABLE os_eventos (
  tenant_id    TEXT NOT NULL REFERENCES tenants(id),
  id           TEXT NOT NULL,
  os_id        TEXT NOT NULL,
  status_de    TEXT,
  status_para  TEXT,
  texto        TEXT,
  user_id      TEXT,
  user_nome    TEXT,
  criado_em    TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  PRIMARY KEY (tenant_id, id)
);
CREATE INDEX ix_os_eventos ON os_eventos(tenant_id, os_id, criado_em);
