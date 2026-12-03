-- Planos: Básico (só gerencial), Essencial (20 NFC-e/mês), Prata (100 NFC-e/mês).
-- Lojas que já existiam ficam no Prata (nada que funcionava deixa de funcionar); lojas novas começam no Básico.
UPDATE tenants SET plano = 'PRATA' WHERE plano NOT IN ('BASICO', 'ESSENCIAL', 'PRATA');

-- Ambiente em que cada nota foi emitida: só nota de PRODUÇÃO conta na franquia do plano.
ALTER TABLE fiscal_docs ADD COLUMN ambiente TEXT;
UPDATE fiscal_docs SET ambiente = (SELECT t.ambiente FROM tenants t WHERE t.id = fiscal_docs.tenant_id);
CREATE INDEX ix_fiscal_docs_tenant_autorizado ON fiscal_docs(tenant_id, autorizado_em);
