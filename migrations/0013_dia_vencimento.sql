-- Dia fixo de vencimento da mensalidade (1 a 28), escolhido pelo administrador da plataforma.
-- NULL = vence no dia seguinte ao fim do teste grátis e depois todo mês nesse mesmo dia.
ALTER TABLE tenants ADD COLUMN dia_vencimento INTEGER;
