-- Configuração da OS: lista de tipos ("o que entrou") e próximo número definidos pelo gerente.
ALTER TABLE tenants ADD COLUMN os_tipos TEXT;               -- JSON ["Celular", ...]; NULL = lista padrão
ALTER TABLE tenants ADD COLUMN os_proximo_numero INTEGER;   -- piso do próximo número (continuar do caderno/outro sistema); NULL = segue a sequência
