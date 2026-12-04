-- Franquia mensal de NFC-e personalizada por loja (NULL = a do plano). Ajustada pela administração.
ALTER TABLE tenants ADD COLUMN nfce_mes_custom INTEGER;
