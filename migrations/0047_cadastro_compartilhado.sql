-- Filiais, Fase 2: cadastro de produtos compartilhado (opcional, loja por loja).
-- PROPRIO (padrão): a loja cuida do próprio cadastro, nada muda.
-- RECEBE: a matriz cadastra e a filial recebe; a filial não cria nem altera produtos.
-- MISTO: recebe da matriz, mas pode mudar o preço e ter produtos só dela.
-- Estoque, custo e validade continuam sempre de cada loja.
ALTER TABLE tenants ADD COLUMN cadastro_modo TEXT NOT NULL DEFAULT 'PROPRIO';
ALTER TABLE tenants ADD COLUMN cadastro_sync_em TEXT;    -- updated_at do último produto da matriz já aplicado

ALTER TABLE products ADD COLUMN origem_id TEXT;          -- produto da matriz que este espelha
ALTER TABLE products ADD COLUMN preco_local INTEGER NOT NULL DEFAULT 0; -- MISTO: a filial mudou o preço (a matriz não sobrescreve)
CREATE UNIQUE INDEX ux_products_origem ON products(tenant_id, origem_id) WHERE origem_id IS NOT NULL;
