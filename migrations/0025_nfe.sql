-- Adicional de notas: NF-e (modelo 55) emitida pela tela Notas.

-- Série da NF-e (a numeração é separada da NFC-e e de cada ambiente) e o que já foi configurado no emissor
ALTER TABLE tenants ADD COLUMN serie_nfe INTEGER NOT NULL DEFAULT 1;
ALTER TABLE tenants ADD COLUMN acbr_nfe_cfg TEXT;          -- "hom:1,prod:3" = ambiente:CRT já enviados à ACBr

-- Destinatário completo no cadastro do cliente (a NF-e exige endereço com código IBGE)
ALTER TABLE customers ADD COLUMN ie TEXT;                   -- inscrição estadual (só dígitos) ou 'ISENTO'
ALTER TABLE customers ADD COLUMN email TEXT;
ALTER TABLE customers ADD COLUMN cep TEXT;
ALTER TABLE customers ADD COLUMN logradouro TEXT;
ALTER TABLE customers ADD COLUMN numero TEXT;
ALTER TABLE customers ADD COLUMN complemento TEXT;
ALTER TABLE customers ADD COLUMN bairro TEXT;
ALTER TABLE customers ADD COLUMN municipio TEXT;
ALTER TABLE customers ADD COLUMN codigo_ibge TEXT;
ALTER TABLE customers ADD COLUMN uf TEXT;

CREATE TABLE nfe_docs (
  tenant_id        TEXT NOT NULL REFERENCES tenants(id),
  id               TEXT NOT NULL,
  ambiente         TEXT NOT NULL,                 -- SANDBOX | HOMOLOGACAO | PRODUCAO (o da loja na criação)
  serie            INTEGER NOT NULL,
  numero           INTEGER,                       -- só depois da 1ª tentativa de emissão
  status           TEXT NOT NULL,                 -- RASCUNHO | PROCESSANDO | AUTORIZADA | REJEITADA | CANCELANDO | CANCELADA | DESCARTADA
  emissor          TEXT,                          -- ACBR | SIMULADO
  customer_id      TEXT,
  sale_id          TEXT,                          -- venda gerencial convertida em NF-e
  dest_nome        TEXT,
  dest_doc         TEXT,
  natureza         TEXT NOT NULL,
  total_cent       INTEGER NOT NULL,
  dados_json       TEXT NOT NULL,                 -- o que foi digitado (destinatário, itens, frete, pagamento): reenvio após rejeição
  chave            TEXT,
  protocolo        TEXT,
  provider_ref     TEXT,                          -- id da nota no emissor
  motivo_rejeicao  TEXT,
  xml_r2_key       TEXT,
  pdf_r2_key       TEXT,
  autorizado_em    TEXT,
  cancel_justificativa TEXT,
  cancelado_em     TEXT,
  cce_seq          INTEGER NOT NULL DEFAULT 0,    -- cartas de correção registradas
  cce_texto        TEXT,
  credito_id       TEXT,                          -- nota avulsa gasta (passou da franquia do plano)
  estoque_baixado  INTEGER NOT NULL DEFAULT 0,
  user_id          TEXT,
  criado_em        TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  atualizado_em    TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  PRIMARY KEY (tenant_id, id)
);
CREATE UNIQUE INDEX ux_nfe_numero ON nfe_docs(tenant_id, ambiente, serie, numero) WHERE numero IS NOT NULL;
CREATE INDEX ix_nfe_status ON nfe_docs(tenant_id, status, criado_em);
CREATE INDEX ix_nfe_venda ON nfe_docs(tenant_id, sale_id) WHERE sale_id IS NOT NULL;

-- Parcelas da venda a prazo lançadas em Contas a receber (uma vez só)
CREATE UNIQUE INDEX ux_fin_titulos_nfe_venda ON fin_titulos(tenant_id, origem_ref, parcela) WHERE origem = 'NFE_VENDA';

-- Todas as notas da loja (NFC-e + NF-e): a franquia do plano é uma só para as duas
CREATE VIEW notas_fiscais AS
  SELECT tenant_id, id, ambiente, status, credito_id, autorizado_em, criado_em, 'NFCE' AS modelo FROM fiscal_docs
  UNION ALL
  SELECT tenant_id, id, ambiente, status, credito_id, autorizado_em, criado_em, 'NFE' AS modelo FROM nfe_docs;
