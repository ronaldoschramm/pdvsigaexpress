-- Plano em cortesia (cliente estratégico): cobranca = 'ISENTA' + o motivo, para a administração lembrar por quê.
ALTER TABLE tenants ADD COLUMN cortesia_motivo TEXT;
