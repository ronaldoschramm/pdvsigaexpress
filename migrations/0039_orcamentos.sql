-- Orçamento / pré-venda (todos os planos): o vendedor monta, envia ao cliente e o caixa finaliza com O + número.
CREATE TABLE orcamentos (
	tenant_id TEXT NOT NULL,
	id TEXT NOT NULL,
	numero INTEGER NOT NULL,
	status TEXT NOT NULL DEFAULT 'ABERTO' CHECK (status IN ('ABERTO','VENDIDO','CANCELADO')),
	customer_id TEXT,
	cliente_nome TEXT,
	cliente_telefone TEXT,
	cliente_doc TEXT,
	validade TEXT NOT NULL,               -- AAAA-MM-DD, inclusive
	observacao TEXT,
	desconto_cent INTEGER NOT NULL DEFAULT 0,
	total_cent INTEGER NOT NULL,
	user_id TEXT NOT NULL,
	sale_id TEXT,
	vendido_em TEXT,
	cancelado_em TEXT,
	criado_em TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
	atualizado_em TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
	PRIMARY KEY (tenant_id, id)
);
CREATE UNIQUE INDEX ux_orcamentos_numero ON orcamentos (tenant_id, numero);
CREATE INDEX ix_orcamentos_status ON orcamentos (tenant_id, status, criado_em);

CREATE TABLE orcamento_itens (
	tenant_id TEXT NOT NULL,
	orcamento_id TEXT NOT NULL,
	seq INTEGER NOT NULL,
	product_id TEXT NOT NULL,
	descricao TEXT NOT NULL,
	unidade TEXT NOT NULL,
	qtd_milesimos INTEGER NOT NULL,
	preco_cent INTEGER NOT NULL,          -- preço do dia do orçamento: vale até a validade
	PRIMARY KEY (tenant_id, orcamento_id, seq)
);

ALTER TABLE sales ADD COLUMN orcamento_id TEXT;

-- Venda do orçamento cancelada: o orçamento volta a ficar em aberto para vender de novo.
CREATE TRIGGER trg_orcamento_venda_cancelada AFTER UPDATE OF status ON sales
WHEN NEW.status = 'CANCELADA' AND OLD.status <> 'CANCELADA' AND NEW.orcamento_id IS NOT NULL
BEGIN
	UPDATE orcamentos SET status = 'ABERTO', sale_id = NULL, vendido_em = NULL
	 WHERE tenant_id = NEW.tenant_id AND id = NEW.orcamento_id AND sale_id = NEW.id;
END;
