-- Personalização do cupom (fiscal e gerencial): logotipo e mensagem da loja.
ALTER TABLE tenants ADD COLUMN logo_versao TEXT;            -- NULL = sem logotipo; muda a cada envio (cache do aparelho)
ALTER TABLE tenants ADD COLUMN cupom_mensagem TEXT;         -- até 3 linhas
ALTER TABLE tenants ADD COLUMN cupom_msg_inicio TEXT;       -- AAAA-MM-DD, opcional
ALTER TABLE tenants ADD COLUMN cupom_msg_fim TEXT;          -- AAAA-MM-DD, opcional
