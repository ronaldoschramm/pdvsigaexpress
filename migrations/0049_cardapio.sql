-- Cardápio digital, Fase 1: página pública só para consultar (pdv.sigacerto.com.br/c/<slug>).
ALTER TABLE products ADD COLUMN cardapio INTEGER NOT NULL DEFAULT 0;   -- 1 = aparece no cardápio
ALTER TABLE products ADD COLUMN categoria TEXT;                         -- Lanches, Bebidas... (seção do cardápio)
ALTER TABLE products ADD COLUMN descricao_cardapio TEXT;                -- texto curto para o cliente
ALTER TABLE products ADD COLUMN foto_versao TEXT;                       -- NULL = sem foto; muda a cada envio (cache)

ALTER TABLE tenants ADD COLUMN cardapio_slug TEXT;                      -- endereço: /c/<slug>
ALTER TABLE tenants ADD COLUMN cardapio_ativo INTEGER NOT NULL DEFAULT 0;
ALTER TABLE tenants ADD COLUMN cardapio_cfg TEXT;                       -- JSON: horários, WhatsApp, ordem das categorias...
CREATE UNIQUE INDEX ux_tenants_cardapio_slug ON tenants(cardapio_slug) WHERE cardapio_slug IS NOT NULL;
