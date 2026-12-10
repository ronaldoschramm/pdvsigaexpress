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

### Emissor fiscal (DevNota)

- `FISCAL_PROVIDER=auto` (padrão): usa a **DevNota** quando há token; sem token usa o emissor **simulado** (autoriza tudo, rejeita NCM `00000000`) — **nunca em produção**, onde a emissão é recusada.
- Token da plataforma: `npx wrangler secret put DEVNOTA_TOKEN` (permissões `emitir`, `cancelar`, `consultar`). Cada loja também pode usar um token próprio em Configurações.
- Cada loja informa em **Configurações** o UUID da sua empresa na DevNota (cadastrada lá com IE, certificado A1 e CSC). No modo **Treino** (sandbox) o UUID é opcional.
- **Cadastro fiscal pelo PDV** (Configurações): o PDV cria/atualiza a empresa na DevNota (o UUID volta sozinho), envia o CSC e repassa o **certificado A1** — arquivo e senha não são gravados no PDV. Exige o token da plataforma com a permissão `administrar`.
- Vencimento do certificado: a validade vem da DevNota no envio e é atualizada 1x/dia pelo cron; a partir de 30 dias antes o gerente vê um aviso no topo.
- Testes do cadastro: `node tests/devnota-cadastro.mjs` (com a DevNota falsa).
- Teste do adapter sem token real: `node tests/fake-devnota.mjs` + `.dev.vars` com `DEVNOTA_TOKEN=qualquer` e `DEVNOTA_BASE_URL=http://127.0.0.1:5199`, depois `node tests/devnota-adapter.mjs`.

## Adicional Financeiro (módulo pago)

Só aparece para a loja com o adicional liberado (`tenant_modulos`: TESTE de 7 dias, ATIVO pago ou CORTESIA da administração);
sem ele, `/api/financeiro/*` responde 404. Preço e dias de teste ficam em `planos.modulos` (`src/worker/lib/planos.ts`).

- Contas a pagar/receber (parcelado, todo mês, baixa parcial, estorno), contas (caixa/bancos), extrato, transferências e fluxo de caixa.
- Vendas do caixa e fiado recebido no caixa entram sozinhos (um lançamento por dia e forma).
- Duplicatas da NF-e de compra importada viram contas a pagar; o fiado vira conta a receber com "Cobrar fiado".
- Boleto/Pix pela conta Asaas **da loja** (chave criptografada; o webhook `/api/webhooks/financeiro/asaas/:tenantId` é cadastrado sozinho e baixa a conta).
- Lembretes por e-mail em nome da loja, às 9h (cron), nas etapas da régua (padrão −3, 0, 1, 5 dias).
- Botão "Enviar no WhatsApp" (link wa.me com a mensagem pronta; sem API da Meta).
- Fase 2: conciliação bancária por OFX (`src/worker/lib/ofx.ts`, `routes/conciliacao.ts`; casa sozinho o que só tem um par possível),
  Resultado do mês (DRE pelo caixa + margem das vendas pelo custo dos produtos), carnê (boleto/Pix de todas as parcelas e impressão)
  e exportação em CSV (Excel) de contas, fluxo, extrato e resultado.

Teste local: `FIN_ASAAS_URL=http://127.0.0.1:5198/v3` no `.dev.vars` e `node tests/e2e-financeiro.mjs` com o dev server rodando.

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

- [x] Segundo emissor: **ACBr API** (`src/worker/fiscal/acbr.ts`), escolhido por loja na administração › Lojas (DevNota continua o padrão). Cada nota guarda o emissor que a emitiu: cancelar, consultar e baixar XML vão sempre para ele. Secrets `ACBR_CLIENT_ID`/`ACBR_CLIENT_SECRET` (sandbox = homologação da SEFAZ, exige certificado ICP-Brasil real) e `ACBR_PROD_CLIENT_ID`/`ACBR_PROD_CLIENT_SECRET`. Token OAuth guardado em `plataforma_cache` (vale 30 dias; a ACBr só libera 4 por hora). No modo Treino a loja ACBr usa o simulado. Regime normal (Lucro Presumido/Real): o PDV calcula ICMS (CST 00 com a alíquota do perfil; 40/41/50/60), PIS/COFINS com a alíquota da loja sobre o valor sem ICMS, e o grupo IBS/CBS (CST 000/200) com base = valor − ICMS − PIS − COFINS e as alíquotas de referência do ano quando a loja não informa. O regime da loja é trocado na administração › Lojas (converte os perfis fiscais). Teste: `node tests/acbr-adapter.test.mts`
- [x] Adicional Compras › **Notas na SEFAZ**: NF-e emitidas contra o CNPJ da loja pela Distribuição NF-e da ACBr API (`src/worker/lib/sefaz-dist.ts`, `routes/compras-sefaz.ts`), também para lojas que emitem pela DevNota (ao ligar, a empresa e o certificado A1 vão para a ACBr). No teste grátis do Compras a busca é só pelo botão; com o Compras contratado (pago ou cortesia; R$ 39/mês já com a busca automática) o cron busca sozinho 1x por dia (1 h quando chegou resumo sem XML), e só a administração muda o intervalo da loja (Administração › Lojas: 1, 2, 4, 6, 12 ou 24 h). Também pelo botão (no máximo 1x/hora, regra da SEFAZ), continuando do último NSU; Ciência automática da ACBr libera o XML completo, guardado no R2; "Dar entrada" abre a mesma importação de Estoque › Importar NF-e e confirma a operação na SEFAZ; manifestação manual (confirmar, desconhecer, não realizada). "Baixar todos os XML (.zip)" do mês, com planilha-resumo e LEIA-ME para o contador. A credencial precisa do scope `distribuicao-nfe`: a busca usa `ACBR_DIST_CLIENT_ID`/`ACBR_DIST_CLIENT_SECRET` (sandbox) e `ACBR_PROD_DIST_CLIENT_ID`/`ACBR_PROD_DIST_CLIENT_SECRET` (produção) quando existirem, senão a mesma credencial da emissão. Custo ACBr: 1,2 crédito por nota recebida, 0,1 por busca vazia. Teste: `node tests/sefaz-dist.test.mts`
- [ ] ACBr: 1ª NFC-e real em homologação (precisa do certificado A1 e do CSC de homologação de uma loja de SP) e confirmar com o contador o grupo IBS/CBS do Simples a partir de 01/01/2027
- [x] `DevNotaProvider` (emissão, consulta por protocolo, cancelamento, diagnóstico) e tela de Configurações
- [x] F10 Últimas vendas: reimprimir, converter gerencial em NFC-e, reenviar rejeitada, cancelar NFC-e (30 min, assíncrono na SEFAZ) e venda gerencial
- [x] Caixa (F5): abertura com fundo de troco, sangria, suprimento, fechamento cego por forma de pagamento e relatório impresso
- [x] Operadores: cadastro, papel, limite de desconto, troca de PIN, desativação e troca rápida de operador (PIN bloqueia após 5 erros em 15 min)
- [x] Pix com QR Code (BR Code estático com valor, direto na conta da loja) e envio do cupom pelo WhatsApp (após a venda e no F10, tecla W)
- [x] Relatórios (faturamento por dia/hora, forma de pagamento, operador, produtos; planilha CSV) e pacote do contador (.zip com XMLs das NFC-e do mês, resumo e LEIA-ME)
- [x] App instalável (PWA) e offline: app guardado pelo service worker; produtos, sessão e fila de vendas no IndexedDB; envio automático quando a conexão volta
- [ ] Emitir a 1ª NFC-e real no sandbox e em homologação da DevNota
- [x] Grupo IBS/CBS (reforma tributária): CST/cClassTrib por perfil fiscal (padrão 000/000001), alíquotas do DAS (Simples) ou da CBS/IBS (regime normal) em Configurações › Reforma tributária; enviado em `itens[].impostos.ibsCbs`. Obrigatório no regime normal desde 03/08/2026 e no Simples a partir de 01/01/2027; MEI não informa. **Revisar com o contador da loja.**
- [x] Cupom personalizado: logotipo (convertido para preto e branco da térmica, guardado no aparelho e enviado à DevNota) e mensagem com período de validade (ex.: Boas Festas), no cupom fiscal e no gerencial; na NFC-e a mensagem vai em `informacoesComplementares`
- [x] Próxima NFC-e: continuar a numeração do sistema anterior na mesma série (nunca abaixo da última nota emitida pelo PDV)
- [x] Papel da impressora por computador (bobina 80 mm, 58 mm ou folha A4), cupom de teste e instruções da janela de impressão do Chrome; página do tamanho exato do cupom (o antigo `size: 80mm auto` era ignorado pelo Chrome, que imprimia em A4)
- [x] Celular e tablet: telas em uma coluna abaixo de 1024 px (caixa com total e finalização embaixo, janelas com botões de confirmar/fechar), leitura de código de barras pela câmera (nativa no Android; ZXing em WebAssembly servido pelo próprio PDV no iPhone) no caixa e no cadastro de produtos
- [x] Planos (src/worker/lib/planos.ts): preço, nome, usuários, franquia e nota extra editados em Administração › Planos (em 09/12/2026: MEI R$ 12 com 1 usuário e 5 NFC-e, Loja R$ 29 com 2 e 50, Loja PRO R$ 69 com 5 e 300; nota extra R$ 0,39). Adicionais (preço só no código, `PLANOS_PADRAO.modulos`): Financeiro R$ 19; pacote Notas NF-e/NFS-e + Ordem de serviço R$ 29 (a OS não é vendida separada); Compras R$ 39 com até 120 notas de fornecedor/mês (além disso, cada uma gasta 1 nota avulsa; sem avulsas a busca para até o dia 1º). Mesas e comandas R$ 19 (7 dias grátis): comanda/mesa aberta por número recebe itens de qualquer aparelho e fecha no caixa digitando C + número (ex.: C12) como venda comum; desde 10/12/2026 tem taxa de serviço opcional (gerente liga, 1–20%, sai como item "Taxa de serviço" com flag `products.servico`; o caixa pode tirar; NFC-e com a taxa só com NCM informado; relatório com repasse por quem lançou), conferência de conta com valor por pessoa, dividir igual no pagamento e pagamento parcial por item (`comanda_pagos` + trigger em `comanda_itens.pago_milesimos`; cancelar a venda devolve os itens). Tela da cozinha (10/12/2026): `/cozinha` no navegador do tablet/TV; o aparelho NÃO é usuário: o gerente gera código de 6 dígitos (10 min, uso único; 10 erros por IP travam 10 min) e o aparelho recebe o cookie `pdv_cozinha` (path /api/cozinha-tela, rotas antes do requireAuth, `src/worker/routes/cozinha.ts`); só lista pedidos e marca pronto, sem valores. `products.preparo` (COZINHA/BAR/NULL) é copiado para `comanda_itens.preparo` no lançamento; cartão = itens da mesma comanda com o mesmo `criado_em`; `pronto_em`/`entregue_em` nos itens; relatório de tempo de preparo. Ainda sem impressão de pedido em papel, senha de balcão nem delivery, e as comandas precisam de internet. Os valores do código são só o padrão de quando nada foi salvo (e os dos testes); só NFC-e de produção conta; tela Lojas para o administrador (secret ADMIN_EMAILS)
- [x] Grade de tamanho e cor (plano básico, migration 0037, `POST/PUT /products/grade`): cada combinação é um produto comum (EAN, estoque e preço próprios) com o mesmo `grade_id`, então venda, NFC-e, estoque, compras e trocas não mudam. Produtos › Com tamanho e cor gera as combinações (atalhos P M G GG, 34 ao 44, calçados…); código base 100 vira 100-1, 100-2…; edição do modelo muda nome/NCM/preço de todas, e cada combinação pode ter EAN e preço próprios, ser excluída ou acrescentada. No caixa a busca e os favoritos mostram o modelo uma vez e abrem a escolha de tamanho/cor; bipar o EAN lança direto. Estoque mostra uma linha por modelo (total e quantos para repor) e abre a tabela tamanho × cor, com ajuste clicando na casa; Relatórios › mais vendidos soma o modelo e abre as unidades vendidas por tamanho/cor (`gradeVendas`).
- [x] Pix com confirmação automática (migration 0038, `routes/pix-auto.ts`): a administração libera por loja (Administração › Lojas › "Pix automático", `tenants.pix_auto_liberado`); o gerente cola a chave de API da conta Asaas da loja em Configurações (a mesma integração `fin_integracoes` do Financeiro). No caixa, cada Pix vira um QR Code estático com valor e uso único no Asaas (`pix_cobrancas`, 30 min); a venda fecha sozinha pelo aviso do Asaas (webhook do Financeiro, campo `pixQrCodeId`) ou pela consulta direta (`GET /payments?pixQrCodeId`, no máximo a cada 4 s). Esc apaga o QR. Sem internet ou com o Asaas fora, o caixa oferece o QR da chave Pix com confirmação manual. Teste: `tests/e2e-pix.mjs`.
- [x] Orçamento / pré-venda (adicional Orçamentos, R$ 9/mês com 7 dias grátis; menu em Módulos adicionais; migration 0039, `routes/orcamentos.ts`, tela Orçamentos): vendedor e gerente montam com os preços do dia, cliente do cadastro ou avulso, desconto dentro do limite de quem faz, validade (padrão 7 dias) e observação; imprime (A4 ou bobina, "salvar como PDF") e envia o texto pelo WhatsApp. No caixa, `O12` + Enter (ou o botão O+nº) traz os itens: dentro da validade valem o preço e o desconto do orçamento (o desconto aprovado passa mesmo acima do limite do operador), vencido entra com o preço de hoje e sem desconto. A venda marca o orçamento como vendido; venda cancelada reabre o orçamento (trigger). Não reserva estoque; abrir no caixa precisa de internet. Teste: `tests/e2e-orcamentos.mjs`.
- [x] Controle de validade por remessa (todos os planos, só gerente; aba Estoque › Validade; `lib/validade.ts`, `routes/validade.ts`, migration 0042). A validade entra com a mercadoria (entrada manual, NF-e de compra lendo `rastro/dVal` e `nLote`, recebimento do Compras) ou é informada para o que já está na prateleira. Quanto resta de cada remessa não é gravado: sai do estoque atual supondo que vende primeiro o que vence antes, então o caixa, a venda offline, o cancelamento e a troca não mudaram. "Baixar perda" grava movimento `PERDA`; "Tirar da lista" guarda o que restava (continua ocupando no cálculo). Aviso no Painel (vencidos e 7 dias), atalho "Vencendo em 7 dias" em Etiquetas e planilha Validades no Exportar. Testes: `tests/validade.test.mts`, `tests/e2e-validade.mjs`.
- [x] Etiquetas (todos os planos, só gerente; engrenagem › Etiquetas; `lib/etiquetas.ts`, `lib/codigobarras.ts`, tela `Etiquetas.tsx`, migration 0041): etiqueta de gôndola (preço grande, "de/por", leve X pague Y, atacado, validade da oferta) e de código de barras (EAN-13/EAN-8/UPC e Code 128 do código interno, desenhados em SVG). Papel A4 comum (8 ou 21 por folha, para recortar), folhas adesivas Pimaco A4256/A4262/A4251 (com "começar na etiqueta nº" e ajuste fino) e impressora de etiquetas em rolo (40×25, 50×30, 60×40, 100×50). Produtos por leitor/busca, "em promoção", "preço novo ou alterado desde" (`products.preco_alterado_em`, por trigger) ou todos; quantidade = estoque. Testes: `tests/codigobarras.test.mts` e `tests/etiquetas.test.mts` (renderizam no Chrome headless e leem os códigos com o zxing), `tests/e2e-etiquetas.mjs`.
- [x] Exportar dados (todos os planos, só gerente; engrenagem › Exportar dados; `routes/exportar.ts`, tela `ExportarDados.tsx`): planilhas CSV para o Excel (";" e BOM UTF-8; CPF/CNPJ/EAN/chave com apóstrofo): produtos (colunas da importação, reimportável), estoque com valor a custo e venda, movimentos de estoque, clientes, fiado, vendas, itens vendidos, pagamentos, caixas (abertura, sangria, suprimento), trocas, promoções e, com o adicional, fornecedores, contas do Financeiro e orçamentos. Planilhas de movimento aceitam período. "Baixar tudo (.zip)" monta no navegador um zip com todas e um LEIA-ME (backup / portabilidade LGPD). Teste: `tests/e2e-exportar.mjs`.
- [x] Promoções (todos os planos; migration 0040, `lib/promocoes.ts` com as regras puras usadas no caixa e no servidor, `routes/promocoes.ts`, Produtos › Promoções): preço promocional "de/por", leve X pague Y, preço por quantidade (faixas) e desconto por forma de pagamento (% na venda paga toda nas formas escolhidas), com datas, dias da semana e horário (Brasília). O caixa guarda as promoções no aparelho e aplica sozinho, sem internet; promoções do mesmo produto não se somam (vale a de maior desconto) e a de pagamento entra por cima. `desconto_cent` continua sendo o desconto total (vai assim para a NFC-e); `desconto_promo_cent`/`promocao_id` dizem quanto veio de promoção. O servidor recalcula pela hora da venda (e 15 min antes, inclusive promoções já desligadas) e o que passar conta como desconto manual do operador. Orçamento guarda a promoção do dia até a validade. Cupom: "Você economizou". Relatório por promoção. Testes: `tests/promocoes.test.mts`, `tests/e2e-promocoes.mjs`.
- [x] Troca e devolução (plano básico, `routes/trocas.ts`, migration 0036): no caixa, botão Troca / devolução (ou T + Enter) acha a venda dos últimos 6 meses (nº da NFC-e, CPF, cliente ou produto), devolve itens inteiros ou parte (desconto do total rateado), o estoque volta e o valor vira vale-troca (8 dígitos, qualquer operador; usado como forma de pagamento V, tPag 05), dinheiro da gaveta ou estorno no cartão/Pix (só gerente) ou abatimento do fiado. Venda com troca não cancela inteira. Fase 1 sem NF-e de devolução.
- [x] DANFCE (cupom da NFC-e) na ordem do manual: QR Code desenhado, chave, consulta (urlChave do XML), protocolo e data de autorização, aviso de sem valor fiscal fora de produção; sai direto na térmica
- [x] Estoque: baixa automática na venda (sem baixa dupla no reenvio offline), devolução no cancelamento, mínimo para repor, ajuste/inventário, entrada manual e histórico
- [x] Importação do XML da NF-e de compra: reconhece produtos pelo código de barras, cadastra os novos, fator por embalagem (caixa com 12), atualiza custo; a mesma nota não entra duas vezes
- [x] Estoque inicial e custo direto no cadastro do produto (opcional; vira o "saldo inicial" no histórico)
- [x] Inutilização de numeração da NFC-e (Configurações): lista os números sem nota (buracos e rejeitadas não reenviadas), inutiliza faixas de até 1000 números na DevNota (`POST /v2/nfc/inutilizar`, resultado pelo protocolo, consultado também pelo cron); faixa à frente da numeração avança o próximo número; venda rejeitada cujo número foi inutilizado sai com número novo se for reenviada
- [x] Clientes e fiado: forma de pagamento Fiado no caixa (tecla F; na NFC-e vai como `CreditoLoja`), limite por cliente, cadastro rápido no caixa, lista de clientes guardada no aparelho (funciona offline), cupom com saldo devedor e linha de assinatura, receber fiado no caixa (F7) com recibo impresso (o valor entra na conferência do caixa), lançar no fiado sem produto (F7 › Lançar no fiado: valor + descrição, dentro do limite; o gerente pode passar; comprovante com assinatura), tela Clientes com extrato, itens de cada compra, ajuste de saldo e cobrança pelo WhatsApp; cancelamento estorna a conta
- [x] Painel do dono (celular): vendido hoje x ontem até a mesma hora, mês, por hora, formas de pagamento, mais vendidos, caixas abertos, últimas vendas e alertas (rejeitadas, estoque baixo, fiado a receber); gerente no celular entra direto nele
- [x] Plano Grátis: toda loja nova começa nele (sem mensalidade, sem NFC-e, cupom gerencial ilimitado; usuários iguais ao MEI). Para emitir nota, assina um plano pago; assinante em dia pode voltar ao Grátis (assinatura cancelada)
- [x] Plano Loja Completa (combo, código COMPLETO): Plano Loja com Financeiro, Notas (com OS) e Compras incluídos numa mensalidade só (MODULOS_DO_PLANO). Ao entrar, assinaturas avulsas desses adicionais são canceladas; ao sair, eles ficam desligados (dados guardados). Preço, dias grátis e franquia do Compras dos adicionais são editados em Administração › Planos
- [x] Cobrança pelo Asaas: teste grátis dado pelo admin (14 dias ao liberar um plano pago para loja do Grátis), assinatura mensal (Pix, boleto ou cartão), troca de plano pela própria loja, admin escolhe o plano pela loja (assina no Asaas por ela ou troca o plano do assinante), dia fixo de vencimento definido pelo admin (padrão: dia seguinte ao fim do teste), webhook, carência de 5 dias e bloqueio (só a tela do plano fica aberta), NFC-e extras cobradas no mês seguinte, admin isenta ou estende o teste
- [x] Esqueci minha senha: link de uso único por e-mail (Cloudflare Email Service, binding `EMAIL`, remetente `naoresponda@sigacerto.com.br`), vale 1 hora, no máximo 3 pedidos por hora; trocar a senha derruba as sessões abertas. Login por e-mail bloqueia 15 min depois de 10 senhas erradas. **No Workers Free o e-mail só chega a endereços verificados: para clientes reais, Workers Paid.** No dev o envio é simulado e o link aparece no console do navegador
- [x] Termos de Uso e Política de Privacidade (LGPD) em `/termos` e `/privacidade`, aceite obrigatório no cadastro da loja (versão e data guardadas em `tenants`, IP no `audit_log`). dados da empresa em `src/react-app/pages/Termos.tsx`; recomendada a revisão de um advogado
- [x] Importação de produtos por planilha CSV (Produtos › Importar planilha): CSV do Excel (";" e Windows-1252) ou comum, reconhece os nomes de coluna usuais, prévia com erros por linha, atualiza o produto que já existe (mesmo EAN ou código) e cria o novo com estoque e custo
