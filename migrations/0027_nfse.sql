-- Adicional de notas: NFS-e (nota de serviço, DPS do padrão nacional pela ACBr).

ALTER TABLE tenants ADD COLUMN im TEXT;                 -- inscrição municipal
ALTER TABLE tenants ADD COLUMN acbr_nfse_cfg TEXT;      -- "hom:3,prod:3" = ambiente:opSimpNac já enviados à ACBr

-- Serviços que a loja presta (código da lista da LC 116 / tributação nacional)
CREATE TABLE servicos (
  tenant_id     TEXT NOT NULL REFERENCES tenants(id),
  id            TEXT NOT NULL,
  descricao     TEXT NOT NULL,
  ctrib_nac     TEXT NOT NULL,          -- 6 dígitos: item + subitem LC 116 + desdobro (ex.: 140101)
  ctrib_mun     TEXT,                   -- código da prefeitura (quando ela exige)
  cnae          TEXT,
  cnbs          TEXT,
  aliquota_iss  REAL,                   -- % (município fora do sistema nacional exige)
  valor_cent    INTEGER,                -- preço sugerido
  ativo         INTEGER NOT NULL DEFAULT 1,
  criado_em     TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  PRIMARY KEY (tenant_id, id)
);

CREATE TABLE nfse_docs (
  tenant_id          TEXT NOT NULL REFERENCES tenants(id),
  id                 TEXT NOT NULL,
  ambiente           TEXT NOT NULL,
  status             TEXT NOT NULL,      -- RASCUNHO | PROCESSANDO | AUTORIZADA | REJEITADA | CANCELANDO | CANCELADA | DESCARTADA
  emissor            TEXT,               -- ACBR | SIMULADO
  customer_id        TEXT,
  toma_nome          TEXT,
  toma_doc           TEXT,
  descricao          TEXT NOT NULL,      -- resumo do serviço (lista)
  total_cent         INTEGER NOT NULL,   -- valor do serviço − desconto
  dados_json         TEXT NOT NULL,
  numero             TEXT,               -- número da NFS-e (dado pela prefeitura)
  codigo_verificacao TEXT,
  link_url           TEXT,
  provider_ref       TEXT,               -- id da nota na ACBr
  motivo_rejeicao    TEXT,
  xml_r2_key         TEXT,
  pdf_r2_key         TEXT,
  autorizado_em      TEXT,
  cancel_motivo      TEXT,
  cancelado_em       TEXT,
  credito_id         TEXT,
  user_id            TEXT,
  criado_em          TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  atualizado_em      TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  PRIMARY KEY (tenant_id, id)
);
CREATE INDEX ix_nfse_status ON nfse_docs(tenant_id, status, criado_em);

-- Parcela única da NFS-e a prazo em Contas a receber (uma vez só)
CREATE UNIQUE INDEX ux_fin_titulos_nfse ON fin_titulos(tenant_id, origem_ref, parcela) WHERE origem = 'NFSE';

-- A franquia do plano soma NFC-e + NF-e + NFS-e
DROP VIEW IF EXISTS notas_fiscais;
CREATE VIEW notas_fiscais AS
  SELECT tenant_id, id, ambiente, status, credito_id, autorizado_em, criado_em, 'NFCE' AS modelo FROM fiscal_docs
  UNION ALL
  SELECT tenant_id, id, ambiente, status, credito_id, autorizado_em, criado_em, 'NFE' AS modelo FROM nfe_docs
  UNION ALL
  SELECT tenant_id, id, ambiente, status, credito_id, autorizado_em, criado_em, 'NFSE' AS modelo FROM nfse_docs;
