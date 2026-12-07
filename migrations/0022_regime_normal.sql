-- Regime normal (Lucro Presumido/Real) no emissor ACBr: a nota leva ICMS, PIS/COFINS e IBS/CBS calculados.
-- Perfil fiscal: alíquota do ICMS próprio (%), usada no CST 00.
ALTER TABLE fiscal_profiles ADD COLUMN icms_pct REAL;

-- Loja: alíquotas do PIS e da COFINS (%). Presumido (cumulativo): 0,65 e 3; Real (não cumulativo): 1,65 e 7,6.
ALTER TABLE tenants ADD COLUMN pis_pct REAL;
ALTER TABLE tenants ADD COLUMN cofins_pct REAL;

UPDATE tenants SET pis_pct = 0.65, cofins_pct = 3 WHERE regime = 'NORMAL' AND regime_normal = 'PRESUMIDO' AND pis_pct IS NULL;
UPDATE tenants SET pis_pct = 1.65, cofins_pct = 7.6 WHERE regime = 'NORMAL' AND regime_normal = 'REAL' AND pis_pct IS NULL;
