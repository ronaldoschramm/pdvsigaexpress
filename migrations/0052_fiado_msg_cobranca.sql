-- Texto da mensagem de cobrança do fiado pelo WhatsApp (tela Clientes). NULL = texto padrão do PDV.
ALTER TABLE tenants ADD COLUMN fiado_msg_cobranca TEXT;
