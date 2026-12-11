# Coletor (Cloudflare Worker)

O coletor acompanha o Kaggle **24 h por dia, sem o Chrome aberto**, e guarda o consumo para a extensão mostrar. Ele roda no plano gratuito da Cloudflare (Workers + D1) e fica na **sua** conta: cada pessoa publica o próprio, com o próprio cookie. Não existe servidor central.

## O que ele faz

| Quando       | O quê                                                                                                                                          |
| ------------ | ---------------------------------------------------------------------------------------------------------------------------------------------- |
| A cada 1 min | Lê cota, sessões ativas e, nas sessões **interativas**, CPU/RAM ao vivo (Firestore). Soma o consumo e grava o estado.                          |
| A cada 5 min | Reconstrói o histórico de **commits** com `ListKernelVersions` (tempo real do worker). É retroativo: recupera dias em que nada estava rodando. |
| Sempre       | Apaga leituras detalhadas com mais de 24 h (`RETENTION_HOURS`). Execuções e totais por dia ficam 14 dias.                                      |

A extensão (e qualquer cliente) lê `GET /api/summary` e mostra **interativas** e **commits** separados, com CPU, RAM, GPU e TPU, nas janelas de 24 h e da semana da cota.

### O que cada número significa

| Métrica | Interativa                     | Commit                                                  |
| ------- | ------------------------------ | ------------------------------------------------------- |
| Tempo   | medido                         | tempo real do worker (versões) ou tempo corrido         |
| CPU/RAM | **medidos** (Firestore)        | só com o [repórter](#repórter-de-cpu-e-ram-nos-commits) |
| GPU/TPU | tempo da sessão com acelerador | tempo da execução com acelerador (se visto rodando)     |

Sem repórter, CPU/RAM de commit aparecem como **n/d**: o Kaggle simplesmente não publica esse dado. O acelerador de um commit antigo (anterior ao coletor) é desconhecido, então GPU/TPU de commit só contam o que o coletor viu rodando.

## Publicar (uma vez)

Pré-requisitos: conta gratuita na Cloudflare e Node.js 20+. Dá para fazer tudo no Codespaces do repositório.

```bash
npm ci

# 1. Autenticação. No Codespaces, prefira um token de API (o login por navegador usa localhost):
#    Cloudflare > My Profile > API Tokens > modelo "Edit Cloudflare Workers" + permissão D1 Edit.
export CLOUDFLARE_API_TOKEN=...   # só nesta sessão do terminal; não vai para o Git

# 2. Banco D1. Copie o database_id exibido para worker/wrangler.toml.
npm run worker:db:create
npm run worker:db

# 3. Segredos (o terminal pergunta o valor; nada fica em arquivo)
npx wrangler secret put READ_TOKEN     --config worker/wrangler.toml   # ex.: openssl rand -hex 24
npx wrangler secret put INGEST_TOKEN   --config worker/wrangler.toml   # opcional, para o repórter
npx wrangler secret put KAGGLE_COOKIE  --config worker/wrangler.toml   # veja abaixo

# 4. Publicar
npm run worker:deploy
```

### Como obter o `KAGGLE_COOKIE`

1. Entre no kaggle.com no Chrome.
2. Abra as Ferramentas do desenvolvedor (F12) > **Network**, recarregue a página e clique em qualquer requisição para `kaggle.com/api/i/…`.
3. Em **Request Headers**, copie o valor inteiro de `cookie`. Ele precisa conter `XSRF-TOKEN` e `ka_sessionid`.

> **Cuidado:** esse cookie dá acesso à sua conta do Kaggle. Guarde-o só como segredo do Worker (nunca no Git, em issue ou print). Se vazar, saia da conta no Kaggle para invalidá-lo. Quando ele expirar, a extensão mostra "Última coleta falhou"; repita o `secret put`.

### Conferir

```bash
curl -s -H "authorization: Bearer $READ_TOKEN" https://<seu-worker>.workers.dev/api/summary | head -c 400
```

As primeiras leituras de CPU/RAM aparecem depois de 2 minutos (a primeira leitura só marca o início). O histórico de commits chega nos primeiros ciclos de 5 min.

### Ligar na extensão

No popup, em **Coletor (Cloudflare)**, informe o endereço do Worker e o `READ_TOKEN` e clique em **Salvar e testar**. A senha fica só no `chrome.storage.local` deste navegador e vai apenas ao seu coletor.

## Repórter de CPU e RAM nos commits

1. No Worker, defina `INGEST_TOKEN` (acima).
2. No notebook: **Settings > Internet on** e, em **Add-ons > Secrets**, crie `KM_COLLECTOR_URL` (endereço do Worker) e `KM_INGEST_TOKEN`.
3. Cole `scripts/kaggle_reporter.py` numa célula inicial e chame `start_reporter("título exato do notebook")`. O título precisa ser igual ao do Kaggle para somar no mesmo notebook.

O repórter envia CPU (% somada dos núcleos) e RAM do contêiner a cada 30 s. Em sessão interativa ele se desliga sozinho, porque o coletor já mede. Falhas de rede não afetam o notebook.

## Limites do plano gratuito (verifique o painel da Cloudflare)

Segundo a documentação da Cloudflare, o Workers Free tem 100.000 requisições por dia, 10 ms de CPU por requisição ou cron, 50 subrequisições por execução e 5 crons por conta; o D1 gratuito tem 500 MB por banco e limites diários de leitura/escrita de linhas.

- O coletor usa 2 dos 5 crons e ~1.440 execuções/dia, longe das 100.000 requisições.
- Cada coleta faz poucas subrequisições (cota, sessões, Firestore em cache). No máximo 3 logins novos do Firebase por minuto, para ficar abaixo de 50.
- O backfill olha `BACKFILL_BATCH` notebooks (8) por execução e continua de onde parou.
- **Risco real: os 10 ms de CPU.** Esperar a rede não conta, mas o processamento do JSON conta. Se o painel mostrar erros de "exceeded CPU", reduza `BACKFILL_BATCH` ou assine o Workers Paid (US$ 5/mês, limites bem maiores). Em último caso, o mesmo código roda num PC ou VM sempre ligado.
- O Kaggle pode bloquear chamadas vindas de IP de datacenter ou mudar as rotas internas (são não documentadas). Nesse caso a extensão volta a funcionar sozinha, só com o Chrome aberto.

## Segurança

- `GET /api/summary` e `POST /ingest` exigem `Authorization: Bearer <token>` (comparação em tempo constante). Sem token configurado, a rota recusa tudo.
- O CORS é aberto (`*`) porque a proteção é o token; use um valor longo e aleatório.
- Os logins do Firebase ficam na tabela `creds` do **seu** D1, vencem em ~50 min e são apagados quando a sessão acaba. Diferente da extensão, que os mantém só em memória.
- O resumo traz títulos dos seus notebooks e horários de uso: trate a URL e o token como privados.
