-- Tabela CEST (Convênio ICMS 142/2018), comum a todas as lojas: sugestão pelo NCM e validação do par NCM + CEST.
-- Atualizada pela administração (Planos › Tabela CEST). Cada carga é um "lote"; só o lote de cest_meta vale.
CREATE TABLE cest (
  lote      TEXT NOT NULL,
  cest      TEXT NOT NULL,          -- 7 dígitos, sem pontos
  descricao TEXT NOT NULL,
  segmento  TEXT,                   -- ex.: "PRODUTOS ALIMENTÍCIOS"
  ncms      TEXT NOT NULL,          -- prefixos de NCM separados por espaço
  PRIMARY KEY (lote, cest)
);

-- CEST ↔ prefixo de NCM (2 a 8 dígitos): o CEST vale para todo NCM que começa com o prefixo.
CREATE TABLE cest_ncm (
  lote    TEXT NOT NULL,
  cest    TEXT NOT NULL,
  prefixo TEXT NOT NULL,
  PRIMARY KEY (lote, prefixo, cest)
);

CREATE TABLE cest_meta (
  id             INTEGER PRIMARY KEY CHECK (id = 1),
  lote           TEXT NOT NULL,
  total          INTEGER NOT NULL,
  origem         TEXT,              -- CONFAZ | ARQUIVO
  atualizado_em  TEXT NOT NULL,
  atualizado_por TEXT
);
