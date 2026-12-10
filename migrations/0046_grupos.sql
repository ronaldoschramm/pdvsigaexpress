-- Filiais (Fase 1): grupo de lojas. Cada filial continua sendo uma loja (tenant) completa,
-- com CNPJ, plano, adicionais, estoque e caixa próprios. O grupo só liga as lojas:
-- o gerente da matriz troca de loja sem novo login e vê o painel somado. O grupo é grátis.
CREATE TABLE grupos (
  id               TEXT PRIMARY KEY,
  nome             TEXT NOT NULL,
  matriz_tenant_id TEXT NOT NULL REFERENCES tenants(id),
  criado_em        TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE UNIQUE INDEX ux_grupos_matriz ON grupos(matriz_tenant_id);

ALTER TABLE tenants ADD COLUMN grupo_id TEXT REFERENCES grupos(id);
CREATE INDEX ix_tenants_grupo ON tenants(grupo_id) WHERE grupo_id IS NOT NULL;

-- Código para uma loja que já existe entrar no grupo (uso único, vale 7 dias).
CREATE TABLE grupo_convites (
  id          TEXT PRIMARY KEY,           -- SHA-256 do código
  grupo_id    TEXT NOT NULL REFERENCES grupos(id),
  criado_por  TEXT NOT NULL,
  expira_em   TEXT NOT NULL,
  usado_em    TEXT,
  usado_por   TEXT,                       -- tenant que entrou
  criado_em   TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX ix_grupo_convites_grupo ON grupo_convites(grupo_id);

-- Acesso do gerente da matriz dentro de uma filial: um usuário "espelho" na filial,
-- sem e-mail, senha nem PIN (só entra pela troca de loja). Não conta no limite de usuários
-- e não aparece em Operadores nem na troca de operador.
ALTER TABLE users ADD COLUMN vinculo_user_id TEXT;
CREATE UNIQUE INDEX ux_users_vinculo ON users(tenant_id, vinculo_user_id) WHERE vinculo_user_id IS NOT NULL;
