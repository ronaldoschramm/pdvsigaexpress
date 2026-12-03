-- Integração DevNota
-- Cada loja = uma "empresa" na DevNota (header Company-uuid).
ALTER TABLE tenants ADD COLUMN devnota_company_uuid TEXT;

-- Nota na DevNota (uuid) e link público do DANFCE (PDF com QR Code)
ALTER TABLE fiscal_docs ADD COLUMN provider_nota_id TEXT;
ALTER TABLE fiscal_docs ADD COLUMN danfe_url TEXT;

-- Lojas novas começam no sandbox da DevNota (notas fictícias, sem certificado)
-- Valores de tenants.ambiente: SANDBOX | HOMOLOGACAO | PRODUCAO
