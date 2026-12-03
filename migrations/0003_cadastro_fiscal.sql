-- Cadastro fiscal da loja (enviado à DevNota) e situação do certificado A1.
-- O certificado e a senha NÃO são guardados aqui: vão direto para a DevNota.
-- O CSC da NFC-e também fica só na DevNota.
ALTER TABLE tenants ADD COLUMN email_fiscal TEXT;
ALTER TABLE tenants ADD COLUMN cep TEXT;
ALTER TABLE tenants ADD COLUMN logradouro TEXT;
ALTER TABLE tenants ADD COLUMN numero TEXT;
ALTER TABLE tenants ADD COLUMN complemento TEXT;
ALTER TABLE tenants ADD COLUMN bairro TEXT;
ALTER TABLE tenants ADD COLUMN municipio TEXT;
ALTER TABLE tenants ADD COLUMN codigo_ibge TEXT;
ALTER TABLE tenants ADD COLUMN cnae TEXT;
-- REAL | PRESUMIDO (só para regime NORMAL; MEI e SIMPLES dispensam)
ALTER TABLE tenants ADD COLUMN regime_normal TEXT;
ALTER TABLE tenants ADD COLUMN csc_configurado INTEGER NOT NULL DEFAULT 0;
-- Validade do certificado A1 (AAAA-MM-DD) informada pela DevNota; atualizada no envio e 1x/dia pelo cron
ALTER TABLE tenants ADD COLUMN certificado_validade TEXT;

CREATE UNIQUE INDEX ux_tenants_devnota ON tenants(devnota_company_uuid) WHERE devnota_company_uuid IS NOT NULL;
