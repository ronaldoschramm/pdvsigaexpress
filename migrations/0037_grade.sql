-- Grade de tamanho e cor (plano básico).
-- Cada combinação (ex.: Camiseta básica M Azul) é um produto comum, com código de barras,
-- estoque e preço próprios: venda, NFC-e, estoque, compras e trocas não mudam.
-- As combinações do mesmo modelo têm o mesmo grade_id.
ALTER TABLE products ADD COLUMN grade_id TEXT;
ALTER TABLE products ADD COLUMN grade_nome TEXT;   -- nome do modelo (sem tamanho/cor)
ALTER TABLE products ADD COLUMN grade_tam TEXT;    -- tamanho (P, M, 38…) ou NULL
ALTER TABLE products ADD COLUMN grade_cor TEXT;    -- cor ou NULL
ALTER TABLE products ADD COLUMN grade_ordem INTEGER; -- ordem de exibição dos tamanhos/cores

CREATE INDEX ix_products_grade ON products(tenant_id, grade_id) WHERE grade_id IS NOT NULL;
CREATE UNIQUE INDEX ux_products_grade_combinacao ON products(tenant_id, grade_id, COALESCE(grade_tam, ''), COALESCE(grade_cor, '')) WHERE grade_id IS NOT NULL;
