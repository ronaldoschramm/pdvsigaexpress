# PDV Express — Escopo do Produto

Versão de 2026-12-03. Documento vivo: https://claude.ai/artifact/7ExKC7pq2txZ5iSvgKf8Pz

## 1. Visão geral

O PDV Express é um caixa web instalável (PWA) que emite NFC-e via DevNota ou registra venda gerencial em uma única tela, rodando inteiro no plano gratuito da Cloudflare. O lojista abre o navegador, bipa, recebe e imprime — sem instalar servidor, banco ou driver.

**Público:** pequenos varejos e balcões (conveniência, loja de bairro, papelaria, padaria pequena, pet shop, açaí) com 1 a 3 caixas e até poucos milhares de produtos.

**Proposta de valor em uma frase:** do produto bipado ao cupom impresso em menos de 3 segundos, com a nota fiscal certa ou o recibo gerencial, à escolha do operador.

**Princípios de produto**

- **Uma tela, um teclado.** Toda venda se faz sem mouse; cada ação tem atalho visível na tela.
- **Configurar em 10 minutos.** Assistente de primeiro acesso em 5 passos (empresa, DevNota, perfil fiscal, produtos, impressora) e modo Treino (homologação) antes de produção.
- **O caixa não para.** A venda nunca se perde: fica no aparelho (IndexedDB) até o servidor confirmar, mesmo com a internet caindo.
- **Fiscal sem jargão.** O lojista escolhe "Revenda Simples Nacional", não "CSOSN 102 / CFOP 5102". Rejeições da SEFAZ viram frases com a correção sugerida.
- **Custo zero de infraestrutura** até dezenas de lojas, para o produto poder ter um plano gratuito ou muito barato.

## 2. Escopo funcional do MVP

O MVP mantém os cinco blocos da ideia original (caixa, NFC-e, gerencial, cadastros, fechamento) e acrescenta ideias de baixo custo que poupam tempo do lojista. Itens marcados **[novo]** são acréscimos a esta versão.

### A. Frente de caixa

- Campo de busca sempre em foco: código de barras (leitor USB/Bluetooth como teclado), código interno ou parte da descrição, com resultado em menos de 100 ms (catálogo carregado no aparelho).
- **[novo] Quantidade rápida:** digitar `3*` antes do código (ou `3*789...`) lança 3 unidades.
- **[novo] Etiqueta de balança:** EAN-13 iniciado por `2` é lido como produto + peso ou preço (padrão das balanças Toledo/Filizola), sem integração com a balança.
- **[novo] Teclas de favoritos:** grade de até 24 botões para itens sem código (pão, café, sacola), configurável pelo lojista.
- **[novo] Item avulso:** "Diversos" com preço digitado, usando um perfil fiscal padrão, para não travar a fila quando falta cadastro.
- Atalhos de teclado:

| Tecla | Ação |
| --- | --- |
| F2 | Buscar produto / catálogo |
| F3 | CPF/CNPJ do consumidor |
| F4 | Desconto no item ou no total (R$ ou %) |
| F6 | **[novo]** Alterar quantidade do último item |
| F7 | **[novo]** Venda em espera (estacionar e retomar, até 5) |
| F8 | Finalizar como venda gerencial |
| F9 | Finalizar e emitir NFC-e |
| F10 | **[novo]** Últimas vendas (reimprimir, cancelar, converter) |
| Del | Remover item selecionado |
| Esc | Voltar / limpar venda (com confirmação) |

- **Pagamento:** dinheiro (troco automático e cédulas sugeridas), Pix, crédito, débito e **[novo]** pagamento dividido em várias formas.
- **[novo] Pix com QR na tela:** gera o BR Code estático da chave Pix da loja com o valor da venda, mostrado no monitor ou no cupom. Sem PSP e sem custo; a confirmação do recebimento continua manual (operador confere no app do banco).
- **[novo] Limite de desconto por operador** e senha do gerente para exceder.

### B. NFC-e via DevNota (modelo 65)

- Emissão REST/JSON pelo módulo `FiscalProvider` (adapter), com o certificado A1 guardado na DevNota, não no nosso banco.
- **Autorizada:** status verde, chave + QR Code, XML/PDF guardados no R2, impressão automática e **[novo]** botão "Enviar por WhatsApp" (link `wa.me` com o link público do DANFE, sem API paga).
- **Rejeitada:** mensagem traduzida ("O NCM do item 2 (Coca-Cola 2L) é inválido") com atalho para corrigir o produto e reenviar a mesma venda. **[novo]** A correção já atualiza o cadastro do produto para as próximas vendas.
- **Processando / sem resposta:** a venda fica em fila e é consultada novamente em segundo plano; o operador pode seguir para o próximo cliente.
- **Cancelamento** dentro do prazo, com **[novo]** contador visível de minutos restantes na lista de vendas.
- **[novo] Inutilização de numeração** pulada, feita pelo painel com um clique.
- Reimpressão e download do DANFE e do XML.

### C. Venda gerencial

- Gravação local instantânea (status `GERENCIAL_CONCLUIDA`) e recibo "Sem valor fiscal" com cabeçalho da loja.
- Conversão posterior em NFC-e pela lista de vendas (F10), mantendo itens e pagamentos.
- **[novo]** Marca "cliente pediu nota" e lista de pendentes de conversão no fechamento do dia.

### D. Cadastros mínimos

- **Empresa/emitente:** CNPJ (**[novo]** com busca automática de razão social e endereço por API pública), IE, regime (**[novo]** MEI, Simples Nacional ou Normal; MEI sai com CRT 4 e recebe orientação sobre dispensa de nota para pessoa física), ambiente, token DevNota, série e numeração, chave Pix, logo do cupom.
- **Produtos:** código/EAN, descrição, preço, unidade e perfil fiscal. **[novo]** Importação por planilha CSV/Excel e autocompletar de NCM pela descrição (tabela NCM local).
- **[novo] Perfis fiscais prontos:** "Revenda Simples Nacional", "Revenda com ST", "Produção própria", "Bebida com ST" etc. O lojista escolhe um; o contador ajusta se precisar.
- **Clientes (opcional):** nome, CPF/CNPJ e WhatsApp, criados direto pelo F3.
- **[novo] Operadores:** login por PIN de 4 dígitos no caixa, com dois papéis (operador e gerente).

### E. Caixa e relatórios

- Abertura com fundo de troco, sangria, suprimento e fechamento por forma de pagamento.
- **[novo] Fechamento cego:** o operador informa o que contou antes de ver o esperado; a diferença fica registrada.
- Resumo diário e mensal: fiscal x gerencial, por forma de pagamento, por operador e os 10 produtos mais vendidos.
- **Exportação para o contador:** ZIP com os XMLs do mês + CSV/PDF de resumo. **[novo]** Link de acesso só-leitura para o contador baixar sozinho, sem pedir ao lojista.

## 3. Arquitetura na Cloudflare (plano gratuito)

Tudo roda em um único Worker que serve o PWA e a API; o trabalho pesado fica no navegador, para caber nos 10 ms de CPU do plano Free.

```
Navegador (PWA do caixa)            Cloudflare (plano Free)
React + Tailwind                    ┌──────────────────────────────────────────┐
Catálogo e fila no IndexedDB  ───►  │ Worker (Hono)          ───►  D1 (SQLite)  │
Service Worker (offline)            │ Assets + API REST            cadastros,   │
Impressão 58/80 mm                  │ Auth, Zod, multi-tenant      vendas, caixa│
                                    │ Cron: reconsulta pendentes                │
                                    │        │                                  │
                                    │        ▼                                  │
                                    │ Durable Object da loja ───►  R2           │
                                    │ Numeração NFC-e sem furo     XML e DANFE  │
                                    │ Fila de emissão + retry                   │
                                    └────────┼─────────────────────────────────┘
                                             ▼
                                    API DevNota (assina com A1) ───► SEFAZ da UF
```

O caixa vende contra o catálogo local e sincroniza em segundo plano; só a emissão fiscal depende da rede, e passa pelo Durable Object da loja, que garante numeração sequencial e reenvio.

| Camada | Tecnologia | Por quê |
| --- | --- | --- |
| Frontend | Vite + React + Tailwind, PWA (Workbox), Dexie (IndexedDB) | Rápido, instalável, funciona offline |
| Hospedagem | Workers Static Assets (substitui o Pages para projetos novos) | Um deploy só para front e API |
| API | Hono + Zod em TypeScript; SQL direto no D1 via `TenantDb` (força `tenant_id = ?1` em toda consulta) | Leve, tipado, isolamento multi-tenant garantido no código |
| Banco | D1 (SQLite) multi-tenant | Gratuito, SQL de verdade, backups pelo Time Travel |
| Arquivos | R2 | XML/PDF por 5+ anos (guarda fiscal), sem custo de saída |
| Coordenação | Durable Object por loja (SQLite) | Numeração sem duplicar, fila e alarmes de reconsulta |
| Rotinas | Cron Triggers | Reconsulta de notas pendentes, limpeza, lembrete de fechamento |
| Segurança | Turnstile no login, secrets do Worker, cookie HttpOnly | Gratuito e sem serviço externo |
| Impressão | CSS `@media print` 58/80 mm + Chrome `--kiosk-printing` | Sem driver nem instalador no MVP |
| ZIP do contador | Gerado no navegador (fflate) a partir do R2 | Não consome CPU do Worker |

**Limites gratuitos que importam** (valores aproximados; conferir na página de preços da Cloudflare antes de fechar o plano):

| Serviço | Limite Free | Quanto uma loja usa (300 vendas/dia) |
| --- | --- | --- |
| Workers | ~100 mil requisições/dia, 10 ms de CPU cada | ~1,5 mil requisições/dia |
| D1 | 5 GB; ~5 milhões de linhas lidas e ~100 mil escritas por dia | ~2,5 mil linhas escritas/dia |
| R2 | 10 GB; ~1 milhão de operações de escrita/mês | ~9 mil arquivos/mês, ~150 MB/mês |
| Durable Objects | Disponível no Free (backend SQLite), com cota diária de requisições | ~1 mil requisições/dia |

Por essa conta, o plano gratuito comporta algo entre 30 e 40 lojas desse porte; o gargalo é a escrita no D1. Acima disso, o Workers Paid (US$ 5/mês) multiplica os limites.

## 4. Fluxos operacionais

Toda venda nasce no aparelho com um ID gerado localmente (UUID), o que torna o envio idempotente: reenviar nunca duplica venda nem nota.

### Venda com NFC-e (F9)

1. Operador bipa os itens; subtotal atualiza a cada leitura.
2. Escolhe pagamento(s); o sistema valida que o total pago cobre a venda.
3. Venda gravada no IndexedDB como `FISCAL_PENDENTE` e enviada ao Worker.
4. Worker valida com Zod (NCM com 8 dígitos, CFOP, CPF válido etc.), reserva o número da NFC-e no Durable Object da loja e chama a DevNota.
5. Resposta em até ~5 s: `AUTORIZADA` → imprime DANFE e oferece WhatsApp; `REJEITADA` → mensagem traduzida + botão Corrigir.
6. Sem resposta: status `FISCAL_PROCESSANDO`, o caixa libera para o próximo cliente e uma rotina consulta a DevNota até obter o resultado.

### Venda gerencial (F8)

1. Grava local como `GERENCIAL_CONCLUIDA` e imprime o recibo em menos de 1 s.
2. Sincroniza com o servidor em segundo plano.
3. Pode virar NFC-e depois (F10 → Converter), seguindo o fluxo acima a partir do passo 3.

### Rejeição

1. Tela mostra o item e o campo com problema, com a sugestão de correção.
2. Operador (ou gerente) corrige o produto; a correção vale para a venda e para o cadastro.
3. Reenvio com a mesma venda; a numeração rejeitada é reaproveitada ou inutilizada conforme o retorno da SEFAZ.

### Internet ou SEFAZ fora do ar

- **SEFAZ fora, internet ok:** a DevNota responde com contingência (EPEC/offline conforme a UF); o PDV só exibe o status "Emitida em contingência — será transmitida automaticamente".
- **Internet da loja fora:** o PDV continua vendendo gerencial e enfileira as vendas marcadas para NFC-e. Ao voltar a conexão, transmite a fila em ordem. Ver risco R1 na seção 6: a contingência offline legal exige assinar o XML no próprio aparelho.

### Estados da venda

| Estado | Significado | Próximas ações |
| --- | --- | --- |
| `GERENCIAL_CONCLUIDA` | Recibo não fiscal emitido | Converter em NFC-e |
| `FISCAL_PENDENTE` | Na fila do aparelho, não enviada | Transmitir (automático) |
| `FISCAL_PROCESSANDO` | Enviada, aguardando retorno | Consultar (automático) |
| `AUTORIZADA` | NFC-e válida | Reimprimir, enviar, cancelar no prazo |
| `REJEITADA` | SEFAZ recusou | Corrigir e reenviar, ou converter em gerencial |
| `CONTINGENCIA` | Emitida em contingência | Transmissão automática |
| `CANCELADA` | Cancelada na SEFAZ ou venda gerencial estornada | — |

### Fechamento do dia

1. Gerente abre o fechamento; o sistema lista pendências (notas processando, rejeitadas, gerenciais marcadas "pediu nota").
2. Operador digita a contagem (fechamento cego).
3. Relatório de diferenças impresso e guardado; caixa fica fechado até nova abertura.

## 5. Modelo de dados (D1)

Um único banco D1 multi-tenant, com `tenant_id` em todas as tabelas e filtro obrigatório no middleware do Hono. Valores monetários em centavos (inteiro), datas em ISO-8601 UTC. XML e PDF ficam no R2; o D1 guarda só a chave do arquivo.

| Tabela | Campos principais | Observação |
| --- | --- | --- |
| `tenants` | id, cnpj, razao_social, ie, regime (MEI / SIMPLES / NORMAL → CRT 4 / 1 / 3), uf, ambiente, serie_nfce, chave_pix, plano | Uma loja = um tenant |
| `users` | id, tenant_id, nome, email, papel, pin_hash | Gerente entra por e-mail; operador por PIN |
| `fiscal_profiles` | id, tenant_id, nome, cfop, csosn_cst, origem, pis_cofins, cest_padrao | Templates prontos copiados no cadastro da loja |
| `products` | id, tenant_id, codigo, ean, descricao, preco_cent, unidade, ncm, cest, fiscal_profile_id, favorito, ativo, updated_at | `updated_at` serve ao sync incremental do catálogo |
| `customers` | id, tenant_id, nome, documento, whatsapp | Opcional |
| `cash_sessions` | id, tenant_id, user_id, aberto_em, fechado_em, fundo_cent, contado_json, esperado_json | Uma sessão por caixa aberto |
| `cash_movements` | id, session_id, tipo (sangria/suprimento), valor_cent, motivo | |
| `sales` | id (UUID do aparelho), tenant_id, session_id, tipo, status, total_cent, desconto_cent, customer_doc, criado_em | Chave idempotente |
| `sale_items` | sale_id, seq, product_id, descricao, qtd, preco_cent, desconto_cent, ncm, cfop, csosn_cst | Cópia fiscal do item no momento da venda |
| `sale_payments` | sale_id, forma, valor_cent, troco_cent | Permite pagamento dividido |
| `fiscal_docs` | sale_id, numero, serie, chave, protocolo, status, motivo_rejeicao, xml_r2_key, pdf_r2_key, autorizado_em | Uma linha por tentativa de emissão |
| `audit_log` | id, tenant_id, user_id, acao, alvo, dados_json, em | Cancelamentos, descontos acima do limite, sangrias |

## 6. Roadmap, fora de escopo e riscos

### Roadmap (5 sprints de 2 semanas)

A ordem antecipa a integração DevNota em homologação para a Sprint 1, porque é o maior risco técnico do projeto.

1. **Sprint 0/1 — Fundação:** monorepo (Vite + React + Hono), deploy na Cloudflare, D1 com migrações, login (gerente por e-mail + PIN do operador), cadastro de empresa e assistente de primeiro acesso. **Prova de conceito:** emitir 1 NFC-e em homologação pela DevNota.
2. **Sprint 2 — Cadastros:** produtos, perfis fiscais prontos, importação CSV, autocompletar NCM, clientes, operadores, sync do catálogo para o IndexedDB.
3. **Sprint 3 — Frente de caixa + gerencial:** tela única com atalhos, balança, favoritos, venda em espera, pagamento dividido, Pix QR, recibo 58/80 mm, abertura/sangria/fechamento cego, fila offline.
4. **Sprint 4 — NFC-e completa:** emissão, estados, rejeições traduzidas, consulta em segundo plano, cancelamento com contador, inutilização, XML/PDF no R2, DANFE + QR, WhatsApp, conversão gerencial → NFC-e.
5. **Sprint 5 — Relatórios e piloto:** dashboard fiscal x gerencial, exportação do contador (ZIP no navegador + link só-leitura), auditoria, testes com 2–3 lojas piloto em produção.

### Fase 2 (depois do piloto)

- Estoque simples (saldo e alerta de mínimo), entrada por XML de NF-e de compra.
- Pix com confirmação automática via PSP (Mercado Pago, Inter, Efi) e integração com maquininhas TEF/POS.
- Impressão silenciosa via QZ Tray ou app desktop.
- Comanda/mesa simples, fiado (conta do cliente), app de consulta para o dono no celular.
- Cobrança do SaaS (planos) e painel de administração multi-loja.

### Fora de escopo do MVP

- NF-e modelo 55, SAT, MFE, NFS-e.
- Estoque com múltiplos depósitos, produção, compras, financeiro/contas a pagar, contabilidade.
- TEF integrado e conciliação bancária.

### Riscos e questões em aberto

| # | Risco | Mitigação |
| --- | --- | --- |
| R1 | Contingência offline real (internet da loja fora) exige assinar o XML no aparelho com o certificado A1; navegador + DevNota não fazem isso sozinhos | Verificar se a DevNota oferece SDK/contingência offline; senão, MVP vende gerencial e transmite depois, com orientação do contador sobre o procedimento |
| R2 | Limite de 10 ms de CPU por requisição no Workers Free | Trabalho pesado no navegador (ZIP, PDF de relatórios); Worker só valida e repassa |
| R3 | Limites diários do D1/Workers ao crescer | Catálogo em cache no aparelho, sync incremental; acompanhar uso e migrar para Workers Paid (US$ 5/mês) quando necessário |
| R4 | Regras fiscais por UF (ST, CEST, prazo de cancelamento, IBS/CBS da reforma tributária a partir de 2026) | Perfis fiscais revisados por um contador parceiro; campos de IBS/CBS previstos no `fiscal_profiles` |
| R5 | Custo por nota na DevNota define o preço do produto | Confirmar tabela da DevNota antes de definir planos |
| R6 | Impressão pelo navegador mostra a caixa de diálogo | Chrome em modo quiosque (`--kiosk-printing`) documentado no onboarding |
| R7 | Segurança do token DevNota | Guardar criptografado (AES-GCM com chave em secret do Worker); nunca enviar ao navegador |
