# Arquitetura

## Visão geral

Extensão Manifest V3 sem backend. Um **service worker** acorda a cada 30 s (`chrome.alarms`, o mínimo permitido), consulta o Kaggle e grava um `Snapshot` em `chrome.storage.local`. O **badge** do ícone e o **popup** só leem esse snapshot, então funcionam mesmo com todas as abas do Kaggle fechadas.

| Módulo                             | Responsabilidade                                                                                 |
| ---------------------------------- | ------------------------------------------------------------------------------------------------ |
| `src/background/service-worker.ts` | Cria o alarme, atende o pedido de atualização do popup                                           |
| `src/background/refresh.ts`        | Orquestra: cota, sessões, uso ao vivo, CPU semanal; trata erro; evita execuções simultâneas      |
| `src/background/badge.ts`          | Texto e cor do ícone (horas de GPU restantes) e dica ao passar o mouse                           |
| `src/kaggle/client.ts`             | `POST /api/i/…` com cookie e `x-xsrf-token`; classifica erros                                    |
| `src/kaggle/api.ts`                | Cota, sessões, notebooks do usuário, versões                                                     |
| `src/kaggle/firebase.ts`           | Fluxo do token do Firebase e leitura do `ResourceUsage`                                          |
| `src/kaggle/parse.ts`              | Converte as respostas (inclusive o formato do Firestore) em tipos nossos; sem efeitos colaterais |
| `src/kaggle/weekly-cpu.ts`         | Janela da semana, sobreposição de intervalos, estimativa de CPU; sem efeitos colaterais          |
| `src/kaggle/ledger.ts`             | Consumo acumulado de CPU/RAM por notebook, execução e dia; resumo semanal e % da meta (puro)     |
| `src/kaggle/history.ts`            | Histórico das últimas leituras de CPU/RAM por sessão (gráfico do popup); sem efeitos colaterais  |
| `src/popup/popup.ts`               | Monta os cartões do painel a partir do snapshot e do histórico                                   |
| `src/popup/charts.ts`              | Gráficos em SVG (barras, anel, área) e calendário, sem biblioteca                                |
| `src/popup/dom.ts`                 | Criação de elementos HTML e SVG (`textContent`, nunca `innerHTML`)                               |

As funções de `parse` e `weekly-cpu` são puras e cobertas por testes; o que toca o Chrome ou a rede fica em `client`, `firebase` e `background`.

## Decisões

**Service worker em vez de content script.** Content scripts só existem dentro de uma aba aberta do Kaggle. O objetivo é funcionar com as abas fechadas, então as chamadas saem do service worker, com `host_permissions` para `kaggle.com`.

**Leitura ao vivo pelo Firestore, sem a aba do editor.** O editor do Kaggle recebe o `ResourceUsage` por um canal do Firestore. A extensão repete o fluxo de autenticação do próprio editor (ver [`API-KAGGLE.md`](API-KAGGLE.md)) e lê o documento a cada ciclo. A alternativa sem token seria observar o canal que a página já recebe, mas isso só funciona com a aba do editor aberta.

**Tokens só em memória.** O `idToken` do Firebase vale 1 h e dá leitura ao Firestore da conta. A extensão:

- guarda em `chrome.storage.session` (memória do navegador, apagada ao fechar o Chrome; nunca em `local` ou `sync`);
- renova com 50 min de uso e descarta quando a sessão termina;
- só o envia a `identitytoolkit.googleapis.com`, `firestore.googleapis.com` e `kaggle.com`;
- permite desligar a leitura ao vivo nas opções do popup.

**Estimativa de CPU semanal.** O Kaggle não tem cota de CPU. Soma-se `workerUptimeSeconds` dos commits da semana (cache de 15 min, no máximo 40 notebooks, 4 chamadas em paralelo) com as sessões interativas que a extensão registrou ao vê-las abrir e fechar.

## Risco conhecido: cookie `SameSite=Strict`

O cookie `XSRF-TOKEN` do Kaggle é `SameSite=Strict`. A extensão depende de o Chrome enviar os cookies do Kaggle em `fetch` feitos pelo service worker com permissão de host. Isso é o esperado, mas **ainda não foi confirmado com a extensão instalada** (os testes foram feitos na página do Kaggle).

Plano B, se não funcionar: um content script em `kaggle.com` que faz as chamadas dentro da aba (mesma origem, cookie enviado) e repassa o resultado ao service worker. O custo é só atualizar com uma aba do Kaggle aberta.

## Erros e estados

`refresh.ts` nunca lança para fora: em caso de falha grava o último snapshot válido com um `error` (`not-logged-in`, `network`, `api`, `unknown`), e o popup mostra a mensagem (com botão para abrir o login do Kaggle). Falhas isoladas de uso ao vivo ou de CPU semanal não derrubam o resto.

## Testes

`npm test` roda o Vitest sobre as partes puras (parsing, formatação, janela da semana, registro de sessões). Testar o service worker de ponta a ponta exige o Chrome com a extensão carregada, o que não roda no Codespaces.
