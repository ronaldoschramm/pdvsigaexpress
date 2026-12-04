-- Esqueci minha senha: link de uso único com validade de 1 hora (guarda só o hash do token).
CREATE TABLE password_resets (
  id         TEXT PRIMARY KEY,          -- sha256 do token enviado por e-mail
  user_id    TEXT NOT NULL,
  expira_em  TEXT NOT NULL,
  usado_em   TEXT,
  criado_em  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX ix_password_resets_user ON password_resets(user_id, criado_em);

-- Tentativas de login erradas por e-mail (bloqueio temporário contra adivinhação de senha).
CREATE TABLE login_falhas (
  email TEXT NOT NULL,
  em    TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX ix_login_falhas ON login_falhas(email, em);

-- Aceite dos Termos de Uso e da Política de Privacidade no cadastro da loja.
ALTER TABLE tenants ADD COLUMN termos_versao TEXT;
ALTER TABLE tenants ADD COLUMN termos_aceito_em TEXT;
