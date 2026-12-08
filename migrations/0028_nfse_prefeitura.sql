-- Login da prefeitura para a NFS-e (cidades cujo sistema exige usuário/senha ou token além do certificado).
-- Guardado criptografado (AES-GCM, SECRETS_KEY) para reenviar à ACBr quando a configuração da NFS-e for refeita.
ALTER TABLE tenants ADD COLUMN nfse_prefeitura TEXT;        -- JSON {login, senha, token} criptografado
ALTER TABLE tenants ADD COLUMN nfse_prefeitura_login TEXT;  -- só o login, para mostrar na tela
ALTER TABLE tenants ADD COLUMN nfse_prefeitura_em TEXT;     -- quando foi salvo
