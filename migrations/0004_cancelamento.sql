-- Cancelamento de NFC-e (assíncrono na DevNota) e estorno de venda gerencial.
-- sales.status ganha CANCELANDO (aguardando SEFAZ) além de CANCELADA.
ALTER TABLE fiscal_docs ADD COLUMN cancel_protocolo TEXT;
ALTER TABLE fiscal_docs ADD COLUMN cancel_justificativa TEXT;
ALTER TABLE fiscal_docs ADD COLUMN cancelado_em TEXT;
ALTER TABLE sales ADD COLUMN cancelado_em TEXT;
ALTER TABLE sales ADD COLUMN cancelado_por TEXT;
