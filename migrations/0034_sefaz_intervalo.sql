-- Compras › Configuração: de quantas em quantas horas buscar as notas na SEFAZ (1, 2, 4, 6, 12 ou 24).
-- 0 (padrão) = busca automática desligada: só pelo botão "Buscar agora".
ALTER TABLE tenants ADD COLUMN sefaz_dist_intervalo INTEGER NOT NULL DEFAULT 0;
