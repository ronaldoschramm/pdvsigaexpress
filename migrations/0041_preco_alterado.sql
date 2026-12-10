-- Etiquetas: quando o preço de venda mudou (para reimprimir só as etiquetas dos preços novos).
ALTER TABLE products ADD COLUMN preco_alterado_em TEXT;
CREATE TRIGGER trg_preco_alterado AFTER UPDATE OF preco_cent ON products
WHEN NEW.preco_cent <> OLD.preco_cent
BEGIN
	UPDATE products SET preco_alterado_em = strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id = NEW.id;
END;
CREATE TRIGGER trg_preco_novo AFTER INSERT ON products
WHEN NEW.preco_alterado_em IS NULL
BEGIN
	UPDATE products SET preco_alterado_em = strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id = NEW.id;
END;
