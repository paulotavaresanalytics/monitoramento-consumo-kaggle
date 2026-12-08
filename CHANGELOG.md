# Changelog

Formato baseado em [Keep a Changelog](https://keepachangelog.com/pt-BR/1.1.0/).

## [Não lançado]

### Alterado

- Popup redesenhado como painel de cartões empilhados (barras, anel, área e calendário), com a mesma largura de 380 px, altura fixa de 600 px e barra de rolagem.
- Tempos e horários mostram só horas e minutos, sem segundos.

### Adicionado

- Gráfico de CPU e RAM ao vivo com os últimos ~20 minutos (histórico em `chrome.storage.local`).
- Idade da última leitura de cada sessão, com aviso de "leitura antiga" acima de 5 minutos.
- Logs de status e de erro do service worker no console (`[kaggle-monitor]`).

- Cota semanal de GPU e TPU (restante, usado e contagem regressiva até o reinício) no popup e no ícone.
- Uso ao vivo de CPU, RAM e GPU das sessões interativas, sem precisar da aba do editor.
- Lista de sessões ativas (interativas e commits) e contagem contra os limites simultâneos.
- Estimativa do CPU da semana (commits + sessões interativas observadas).
- Documentação da API interna, limites medidos e arquitetura.
