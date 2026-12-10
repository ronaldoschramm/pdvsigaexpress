-- Promoções do caixa (todos os planos): preço "de/por", leve X pague Y, preço por quantidade e desconto por forma de pagamento.
CREATE TABLE promocoes (
	tenant_id TEXT NOT NULL,
	id TEXT NOT NULL,
	nome TEXT NOT NULL,
	tipo TEXT NOT NULL CHECK (tipo IN ('PRECO','LEVE_PAGUE','QUANTIDADE','PAGAMENTO')),
	ativo INTEGER NOT NULL DEFAULT 1,
	excluida INTEGER NOT NULL DEFAULT 0,    -- excluída: some das telas, mas continua valendo para conferir vendas feitas sem internet
	inicio TEXT,                            -- AAAA-MM-DD, inclusive
	fim TEXT,
	dias TEXT,                              -- JSON [0..6] (0 = domingo); null = todos
	hora_ini TEXT,                          -- HH:MM (Brasília)
	hora_fim TEXT,
	produtos TEXT NOT NULL DEFAULT '[]',    -- JSON com os ids dos produtos
	params TEXT NOT NULL DEFAULT '{}',      -- JSON: precoCent | leve/pague | faixas | pctBp/formas
	criado_em TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
	atualizado_em TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
	PRIMARY KEY (tenant_id, id)
);

-- desconto_cent continua sendo o desconto total do item/venda (vai assim para a NFC-e); estas colunas dizem quanto dele veio de promoção.
ALTER TABLE sale_items ADD COLUMN desconto_promo_cent INTEGER NOT NULL DEFAULT 0;
ALTER TABLE sale_items ADD COLUMN promocao_id TEXT;
ALTER TABLE sales ADD COLUMN desconto_promo_cent INTEGER NOT NULL DEFAULT 0;
ALTER TABLE sales ADD COLUMN promocao_id TEXT;
CREATE INDEX ix_sale_items_promocao ON sale_items (tenant_id, promocao_id) WHERE promocao_id IS NOT NULL;
CREATE INDEX ix_sales_promocao ON sales (tenant_id, promocao_id) WHERE promocao_id IS NOT NULL;

-- Orçamento feito com promoção: o preço promocional do dia vale até a validade do orçamento.
ALTER TABLE orcamento_itens ADD COLUMN desconto_promo_cent INTEGER NOT NULL DEFAULT 0;
ALTER TABLE orcamento_itens ADD COLUMN promocao_id TEXT;
