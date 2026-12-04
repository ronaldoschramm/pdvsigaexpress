-- Limite de usuários ativos personalizado por loja (NULL = o do plano). Ajustado pela administração, sem mudar o preço.
ALTER TABLE tenants ADD COLUMN usuarios_custom INTEGER;
