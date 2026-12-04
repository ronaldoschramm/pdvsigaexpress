-- Emissor da NFC-e escolhido por loja (administração da plataforma): DEVNOTA | ACBR
ALTER TABLE tenants ADD COLUMN emissor TEXT NOT NULL DEFAULT 'DEVNOTA';

-- Emissor que emitiu cada nota / inutilização: cancelamento, consulta e XML vão sempre para o mesmo emissor,
-- mesmo que a loja troque de emissor depois. NULL = registros antigos (DevNota ou simulado).
ALTER TABLE fiscal_docs ADD COLUMN emissor TEXT;
ALTER TABLE nfce_inutilizacoes ADD COLUMN emissor TEXT;

-- Valores da plataforma que não pertencem a uma loja (ex.: token OAuth da ACBr API, que vale 30 dias
-- e só pode ser pedido 4 vezes por hora).
CREATE TABLE plataforma_cache (
	chave TEXT PRIMARY KEY,
	valor TEXT NOT NULL,
	expira_em INTEGER NOT NULL -- epoch em milissegundos
);
