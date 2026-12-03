-- Um caixa aberto por operador; vendas ligadas à sessão de caixa.
CREATE UNIQUE INDEX ux_cash_sessions_aberto ON cash_sessions(tenant_id, user_id) WHERE fechado_em IS NULL;
CREATE INDEX ix_sales_session ON sales(tenant_id, session_id);
ALTER TABLE cash_sessions ADD COLUMN observacao TEXT;
