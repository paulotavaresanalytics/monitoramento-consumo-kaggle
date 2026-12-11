# Monitoramento de consumo - Kaggle (CPU, RAM e GPU)

Extensão do Google Chrome que mostra, na barra do navegador, **quanto você já gastou e quanto ainda resta** da cota de GPU/TPU do Kaggle, e o **uso ao vivo de CPU, RAM e GPU** das suas sessões, mesmo com todas as abas do Kaggle fechadas.

![Manifest V3](https://img.shields.io/badge/Chrome-Manifest%20V3-1a73e8)
![TypeScript](https://img.shields.io/badge/TypeScript-strict-3178c6)
![Licença MIT](https://img.shields.io/badge/licen%C3%A7a-MIT-green)
![CI](https://github.com/paulotavaresanalytics/monitoramento-consumo-kaggle/actions/workflows/ci.yml/badge.svg)

> **Status: v0.1 (em validação).** Cada chamada que a extensão usa foi testada na página do Kaggle, e a extensão carregada no Chrome já leu cota, sessões e uso ao vivo só com o service worker (os cookies do Kaggle são enviados normalmente). Veja [Status e limitações](#status-e-limitações).

## O que ela mostra

| Dado                                                 | Origem                | Observação                                                                |
| ---------------------------------------------------- | --------------------- | ------------------------------------------------------------------------- |
| Horas de GPU e TPU **restantes na semana**           | API interna do Kaggle | Atualiza a cada 30 s; o contador sobe em tempo real durante uma sessão    |
| Quando a cota **reinicia**                           | API interna do Kaggle | Mostrado com contagem regressiva                                          |
| **CPU, RAM e GPU ao vivo** de cada sessão interativa | Firestore do Kaggle   | Funciona sem nenhuma aba aberta. CPU em % somada dos núcleos (teto 400%)  |
| **Sessões ativas** (interativas e commits)           | API interna do Kaggle | Título, acelerador, tempo de execução e tempo até cair por ociosidade     |
| **Limites simultâneos** (ex.: GPU interativa 1 de 1) | API interna do Kaggle | CPU 5+5, GPU 1+2, TPU 1+1                                                 |
| **CPU na semana** (estimativa)                       | Calculado             | Kaggle não tem cota de CPU; soma commits + sessões interativas observadas |

O ícone da extensão exibe as horas de GPU que restam (verde, âmbar ou vermelho conforme a proporção).

### Consumo acumulado, interativas x commits (coletor)

Com o **coletor** ligado (um Cloudflare Worker gratuito na sua conta, veja [`docs/COLETOR.md`](docs/COLETOR.md)), o consumo é acompanhado **mesmo com o Chrome fechado** e o popup mostra, em janelas de **24 h** e da **semana da cota**, dois grupos separados:

- **Sessões interativas**: CPU e RAM medidos, mais tempo com GPU/TPU.
- **Commits**: tempo real do worker (inclusive de dias anteriores, pelo histórico de versões) e tempo com GPU/TPU. CPU/RAM de commit só existem com o [repórter](docs/COLETOR.md#repórter-de-cpu-e-ram-nos-commits) dentro do notebook; sem ele aparecem como "n/d", porque o Kaggle não publica esse dado.

Sem coletor, tudo continua funcionando só enquanto o Chrome está aberto (modo local abaixo).

### Layout do popup

O popup é um painel em cartões brancos sobre fundo claro, com a paleta azul-marinho e âmbar, um abaixo do outro. Mantém 380 px de largura e 600 px de altura (o máximo do Chrome); o que passa disso rola numa barra de rolagem lateral.

1. **Resultado · cota semanal**: gráfico de barras com horas usadas (âmbar) e restantes (azul) de GPU e TPU, e o botão **Atualizar agora**.
2. **Anel de GPU restante**: percentual no centro, mais GPU restante e usada, TPU restante, quando a cota reinicia e o botão **Abrir o Kaggle**.
3. **CPU e RAM ao vivo**: gráfico de área com os últimos ~20 minutos da sessão interativa (CPU em verde-azulado, RAM em roxo, para não se confundir com o azul e o âmbar de GPU/TPU) e, abaixo, cada sessão ativa com barras de CPU, RAM e GPU.
4. **Acumulado da semana**: dois gráficos separados, CPU acumulada e RAM acumulada ao longo dos dias da semana da cota, e a lista por notebook (veja abaixo).
5. **Semana da cota**: calendário do mês com a janela da cota em azul e o dia de hoje em âmbar, mais a estimativa de CPU da semana.
6. **Limites simultâneos** e **Opções** (inclui a meta semanal).

#### Acumulado por notebook

A granularidade é o **notebook**. A cada leitura (~30 s) de uma sessão interativa, a extensão soma o tempo desde a leitura anterior (no máximo 90 s) em segundos de núcleo (CPU) e byte-segundos (RAM), guardados por notebook, por execução e por dia em `chrome.storage.local`. Assim, o total soma o que já foi usado em dias e sessões anteriores da semana, e cada notebook mostra, por exemplo, "2 execuções · CPU 19h 26min de núcleo (4,9% da meta) · RAM 31,0 GB·h (1,0%)".

- **Meta semanal**: definida em Opções, em horas de sessão com a máquina cheia (padrão 100 h). A meta de CPU é horas x 4 núcleos; a de RAM é horas x o limite de RAM do notebook (30 GB no Kaggle). O Kaggle não tem cota de CPU, então a meta é sua.
- Só **sessões interativas** são medidas (commits não expõem uso ao vivo), e só enquanto o Chrome está aberto. Os dados mais antigos que 14 dias são descartados.
- CPU e RAM usam cores próprias (verde-azulado e roxo), diferentes do azul-marinho e âmbar de GPU e TPU.

Detalhes de comportamento:

- **Tempos só em horas e minutos**, sem segundos (ex.: `29h 53min`; menos de um minuto aparece como `0min`). O horário de atualização também não mostra segundos.
- Cada sessão mostra **há quanto tempo foi a última leitura** de uso. Com mais de 5 minutos, aparece destacada como "leitura antiga", porque a sessão pode estar parada e o valor deixou de ser atual.
- O histórico do gráfico fica em `chrome.storage.local` (no máximo 40 leituras por sessão) e some quando a sessão termina.
- O service worker registra no console (`chrome://extensions` → "service worker") uma linha por atualização e os erros, com o prefixo `[kaggle-monitor]`.

## Modo local, avisos e despertador

Sem coletor, a extensão lê o Kaggle em segundo plano (padrão: a cada 15 min, ajustável em **Segundo plano e avisos**) e monta o consumo acumulado sozinha. Isso só funciona com o Chrome aberto; o alarme do Chrome não tem limite máximo de intervalo, e o mínimo é 30 s. O mesmo painel avisa quando uma sessão interativa está parada, lembra do reinício da cota (alarme em horário exato) e mostra o uso por notebook ao longo da semana.

## Instalação (desenvolvimento)

Pré-requisitos: Node.js 20+ e Google Chrome 116+.

```bash
git clone https://github.com/paulotavaresanalytics/monitoramento-consumo-kaggle.git
cd monitoramento-consumo-kaggle
npm ci
npm run build
```

1. Abra `chrome://extensions` e ative o **Modo do desenvolvedor**.
2. Clique em **Carregar sem compactação** e escolha a pasta `dist/`.
3. Esteja **logado no Kaggle** neste mesmo Chrome. Clique no ícone da extensão.

Para desenvolver com recarga automática: `npm run dev` e carregue `dist/` do mesmo jeito.

## Desenvolvimento no GitHub Codespaces

O repositório tem um `devcontainer` pronto (Node 22, extensões de ESLint/Prettier, dependências instaladas). Abra em **Code → Codespaces → Create codespace** e rode:

```bash
npm run typecheck && npm run lint && npm test && npm run build
```

O Chrome não roda dentro do Codespace. Para testar a extensão de verdade, rode `npm run package`, baixe o `.zip` gerado e carregue-o no seu Chrome local.

## Scripts

| Comando                           | O que faz                                                    |
| --------------------------------- | ------------------------------------------------------------ |
| `npm run dev`                     | Servidor de desenvolvimento com recarga                      |
| `npm run build`                   | Checagem de tipos + build de produção em `dist/`             |
| `npm test`                        | Testes unitários (Vitest)                                    |
| `npm run lint` / `npm run format` | ESLint / Prettier                                            |
| `npm run icons`                   | Regera os ícones (Pillow)                                    |
| `npm run package`                 | Gera `monitoramento-consumo-kaggle.zip` pronto para carregar |
| `npm run worker:dev`              | Coletor local (`wrangler dev`) para testar                   |
| `npm run worker:deploy`           | Publica o coletor na sua conta da Cloudflare                 |

## Como funciona

```text
┌───────────────┐  30 s   ┌──────────────────┐   POST /api/i/…    ┌──────────────┐
│ chrome.alarms │ ──────▶ │  service worker  │ ─────────────────▶ │  kaggle.com  │
└───────────────┘         │  (refresh.ts)    │ ◀───────────────── │  (cota,      │
                          │                  │                    │   sessões)   │
                          │                  │   token → Firebase │              │
                          │                  │ ─────────────────▶ │  Firestore   │
                          └───────┬──────────┘ ◀───────────────── │ ResourceUsage│
                                  │                               └──────────────┘
                     chrome.storage.local (snapshot)
                                  │
                    ┌─────────────┴─────────────┐
                    ▼                           ▼
              badge do ícone                 popup
```

- **Sem servidor próprio e sem telemetria.** A extensão só conversa com `kaggle.com` e com o Firebase/Google que o próprio Kaggle usa.
- **Detalhes técnicos:** [`docs/ARQUITETURA.md`](docs/ARQUITETURA.md), [`docs/API-KAGGLE.md`](docs/API-KAGGLE.md) e [`docs/LIMITES.md`](docs/LIMITES.md).

### Estrutura

```text
src/
  background/   service worker, atualização periódica e badge
  kaggle/       cliente da API, Firestore, parsing e cálculo semanal (puro, testado)
  popup/        interface (HTML, CSS e TypeScript sem framework)
  shared/       formatação e armazenamento
  collector/    cliente do coletor (leitura do resumo)
worker/         coletor (Cloudflare Worker + D1): coleta, backfill de commits, API
tests/          testes unitários
docs/           arquitetura, API do Kaggle, limites
scripts/        gerador de ícones
.devcontainer/  ambiente do Codespaces
```

## Stack

TypeScript (strict) · Vite + [CRXJS](https://crxjs.dev) · Manifest V3 · Vitest · ESLint + Prettier · GitHub Actions. Sem framework de interface: o popup usa DOM puro, sem `innerHTML`.

## Privacidade e segurança

- **Permissões mínimas:** `alarms`, `storage`, `cookies` e acesso a `kaggle.com`, `identitytoolkit.googleapis.com` e `firestore.googleapis.com`. Nada de `<all_urls>`, abas ou histórico.
- **Tokens só na memória:** o login do Firebase usado para ler o CPU/RAM fica em `chrome.storage.session` (memória do navegador, apagada ao fechar o Chrome), expira em 50 min e é descartado quando a sessão termina. **Nunca é gravado em disco nem enviado a terceiros.**
- **Cookies:** a extensão lê apenas o cookie `XSRF-TOKEN` do Kaggle (exigência da API interna) e usa o seu login já existente. Ela não vê nem guarda senha.
- Dá para desligar a leitura ao vivo e a estimativa semanal no próprio popup.
- Veja [`SECURITY.md`](SECURITY.md) para reportar problemas.

## Status e limitações

- **Rotas não documentadas.** Tudo vem de endpoints internos do Kaggle (`/api/i/…`) e de um documento do Firestore usado pelo editor. Eles **podem mudar sem aviso**, e a extensão pode parar de funcionar até ser atualizada. O projeto **não é afiliado ao Kaggle nem ao Google**, e o uso é por sua conta. Confira os termos de uso do Kaggle.
- **Commits não têm CPU/RAM ao vivo.** O Kaggle só publica esse uso para sessões interativas; para commits, use o repórter (veja acima).
- **Não há limite diário.** O Kaggle tem cota **semanal** de GPU (30 h) e TPU (20 h); CPU não tem cota.
- **CPU semanal é estimativa.** Sessões interativas só entram depois que a extensão as viu.
- **Ainda não validado como extensão instalada:** o envio do cookie de sessão (`SameSite=Strict`) pelo service worker. Se falhar, a alternativa é injetar um script na página do Kaggle (veja [`docs/ARQUITETURA.md`](docs/ARQUITETURA.md)).
- O valor ao vivo da cota é aproximado e é corrigido quando a sessão termina.

## Contribuindo

Veja [`CONTRIBUTING.md`](CONTRIBUTING.md). Issues e PRs são bem-vindos, em especial relatos de que alguma rota mudou.

## Licença

[MIT](LICENSE)
