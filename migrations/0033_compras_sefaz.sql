-- Adicional Compras: NF-e emitidas contra o CNPJ da loja, buscadas na SEFAZ (Distribuição DF-e) pela ACBr API.
-- A ACBr faz a Ciência da Operação sozinha; o XML completo chega numa busca seguinte e vira "Dar entrada".

ALTER TABLE tenants ADD COLUMN sefaz_dist_ativo INTEGER NOT NULL DEFAULT 0;
ALTER TABLE tenants ADD COLUMN sefaz_dist_nsu INTEGER NOT NULL DEFAULT 0;   -- último NSU lido no Ambiente Nacional
ALTER TABLE tenants ADD COLUMN sefaz_dist_ultima TEXT;                       -- última busca feita (a SEFAZ exige 1h entre buscas sem novidade)
ALTER TABLE tenants ADD COLUMN sefaz_dist_proxima TEXT;                      -- próxima busca automática (cron)
ALTER TABLE tenants ADD COLUMN sefaz_dist_erro TEXT;                         -- último erro (mostrado na tela)

CREATE TABLE compras_sefaz_notas (
  tenant_id             TEXT NOT NULL REFERENCES tenants(id),
  chave                 TEXT NOT NULL,
  emitente_doc          TEXT,
  emitente_nome         TEXT,
  emitente_ie           TEXT,
  serie                 TEXT,
  numero                TEXT,
  valor_cent            INTEGER,
  autorizada_em         TEXT,
  protocolo             TEXT,
  tipo_nfe              INTEGER,                    -- 0 entrada · 1 saída (do ponto de vista do emitente)
  completa              INTEGER NOT NULL DEFAULT 0, -- 1 = XML completo (procNFe) disponível
  acbr_doc_id           TEXT,                       -- documento da ACBr com o XML completo
  xml_r2_key            TEXT,
  cancelada             INTEGER NOT NULL DEFAULT 0, -- o fornecedor cancelou a nota
  manifestacao          TEXT,                       -- CIENCIA | CONFIRMACAO | DESCONHECIMENTO | NAO_REALIZADA
  manifestacao_status   TEXT,                       -- PENDENTE | REGISTRADO | REJEITADO
  manifestacao_id       TEXT,
  manifestacao_motivo   TEXT,
  manifestado_em        TEXT,
  criado_em             TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  atualizado_em         TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  PRIMARY KEY (tenant_id, chave)
);
CREATE INDEX ix_compras_sefaz_data ON compras_sefaz_notas(tenant_id, autorizada_em);
