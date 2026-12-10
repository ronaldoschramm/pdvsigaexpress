-- Adicional "Usuário adicional" (R$ 9,90/mês por usuário, qualquer plano): a loja contrata 1 ou mais
-- e a quantidade soma ao limite de usuários do plano. Nos outros adicionais a quantidade é sempre 1.
ALTER TABLE tenant_modulos ADD COLUMN quantidade INTEGER NOT NULL DEFAULT 1;
