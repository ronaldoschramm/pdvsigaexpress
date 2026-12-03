# PDV Express

PDV web multi-tenant para pequenos lojistas: NFC-e (via DevNota) ou venda gerencial numa tela só, rodando no plano gratuito da Cloudflare. Escopo completo em [ESCOPO.md](ESCOPO.md).

## Stack

- **Frontend:** React 19 + Vite + Tailwind 4 (`src/react-app`)
- **API:** Hono no Cloudflare Worker (`src/worker`), validação com Zod
- **Dados:** D1 (SQLite) multi-tenant, R2 para XML/DANFE, Durable Object por loja (numeração NFC-e e fila fiscal), Cron a cada 5 min

## Multi-tenant: como o isolamento funciona

1. Cada loja é um `tenant`. Toda tabela de negócio tem `tenant_id`, e todos os índices começam por ele.
2. O `tenant_id` vem **só da sessão** (cookie HttpOnly → tabela `sessions`), nunca do corpo da requisição.
3. As rotas usam `c.get("tdb")` (`TenantDb`), que passa o tenant como `?1` e **recusa SQL sem `tenant_id = ?1`**.
4. Os dados fiscais do item (NCM/CFOP/CSOSN) são copiados do cadastro **da loja** no servidor; um produto de outra loja é recusado.
5. Cada loja tem o próprio Durable Object (`idFromName(tenantId)`): numeração NFC-e independente e sem duplicar.
6. Arquivos no R2 ficam sob o prefixo `{tenantId}/`.

`tests/e2e.mjs` cobre isso com duas lojas (22 verificações).

## Rodar localmente

```bash
npm install
# crie .dev.vars com: SECRETS_KEY=<base64 de 32 bytes>
#   node -e "console.log('SECRETS_KEY='+require('crypto').randomBytes(32).toString('base64'))" > .dev.vars
npm run db:migrate:local
npm run dev            # http://localhost:5173
npm run test:e2e       # com o dev server rodando
```

Em desenvolvimento, `FISCAL_PROVIDER=mock` autoriza toda nota e rejeita o NCM `00000000` (para testar a mensagem de rejeição).

## Deploy (primeira vez)

```bash
npx wrangler login
npx wrangler d1 create pdvsigaexpress-db          # copie o database_id para wrangler.jsonc
npx wrangler r2 bucket create pdvsigaexpress-files
npx wrangler secret put SECRETS_KEY
npm run db:migrate:remote
npm run deploy
```

## Atalhos do caixa

F2 buscar · F3 CPF/CNPJ · F4 desconto · F6 quantidade · F8 gerencial · F9 NFC-e · Del remove item · Esc cancela · `3*código` lança 3 unidades · etiqueta de balança (EAN `2…`) reconhecida.
No pagamento: D dinheiro · P Pix · B débito · C crédito · Enter confirma.

## Próximos passos (Sprint 1)

- [ ] Implementar `DevNotaProvider` (`src/worker/fiscal/provider.ts`) com a documentação da DevNota e emitir 1 NFC-e em homologação
- [ ] Tela de configuração da loja (token DevNota, IE, endereço, chave Pix) — a API `PUT /api/tenant` já existe
- [ ] Tela de troca de operador por PIN — a API `POST /api/auth/pin` já existe
- [ ] Fila offline em IndexedDB (hoje em localStorage) + Service Worker (PWA)
- [ ] DANFE NFC-e com QR Code renderizado e Pix QR (BR Code)
