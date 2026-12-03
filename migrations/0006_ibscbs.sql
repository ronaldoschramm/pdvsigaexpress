-- Reforma tributária (LC 214/2025, NT 2025.002-RTC): IBS e CBS por item na NFC-e.
-- Perfil fiscal: CST e cClassTrib do IBS/CBS (+ redução de alíquota, quando o cClassTrib prevê).
ALTER TABLE fiscal_profiles ADD COLUMN ibscbs_cst TEXT;
ALTER TABLE fiscal_profiles ADD COLUMN ibscbs_cclasstrib TEXT;
ALTER TABLE fiscal_profiles ADD COLUMN ibscbs_reducao_pct REAL;

-- Ponto de partida: tributação integral (CST 000 / cClassTrib 000001). O contador revisa por perfil.
UPDATE fiscal_profiles SET ibscbs_cst = '000', ibscbs_cclasstrib = '000001' WHERE ibscbs_cst IS NULL;

-- Loja: alíquotas em %. NULL = usar o padrão do emissor para o ano (quando existe).
-- Simples Nacional (CRT 1): alíquotas efetivas do IBS e da CBS dentro do DAS (grupo gTribSN).
ALTER TABLE tenants ADD COLUMN ibs_simples_pct REAL;
ALTER TABLE tenants ADD COLUMN cbs_simples_pct REAL;
-- Regime normal: alíquotas do ano (a partir de 2027 a CBS não tem padrão e precisa ser informada).
ALTER TABLE tenants ADD COLUMN cbs_pct REAL;
ALTER TABLE tenants ADD COLUMN ibs_uf_pct REAL;
ALTER TABLE tenants ADD COLUMN ibs_mun_pct REAL;
