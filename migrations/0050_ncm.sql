-- Tabela NCM oficial (Siscomex), comum a todas as lojas: busca no cadastro de produtos e validação.
-- Atualizada pela administração (Planos › Tabela NCM). Cada carga é um "lote"; só o lote de ncm_meta vale.
CREATE TABLE ncm (
  lote      TEXT NOT NULL,
  codigo    TEXT NOT NULL,          -- 8 dígitos, sem pontos
  descricao TEXT NOT NULL,          -- descrição do código final, sem os traços
  caminho   TEXT,                   -- posição › subposição › item (as descrições finais costumam ser só "Outros")
  busca     TEXT NOT NULL,          -- código + caminho + descrição, minúsculo, sem acento e no singular
  busca_desc TEXT NOT NULL,         -- só a descrição final, no mesmo formato (para ordenar os resultados)
  PRIMARY KEY (lote, codigo)
);

CREATE TABLE ncm_meta (
  id             INTEGER PRIMARY KEY CHECK (id = 1),
  lote           TEXT NOT NULL,
  vigencia       TEXT,              -- "Vigente em 11/12/2026", como vem do Siscomex
  ato            TEXT,              -- ato legal da última alteração
  total          INTEGER NOT NULL,
  origem         TEXT,              -- SISCOMEX | ARQUIVO
  atualizado_em  TEXT NOT NULL,
  atualizado_por TEXT
);
