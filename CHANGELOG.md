# Changelog

Formato baseado em [Keep a Changelog](https://keepachangelog.com/pt-BR/1.1.0/).

## [Não lançado]

### Adicionado (modo local, avisos e despertador)

- **Modo local**: o painel "Consumo acumulado" (24 h e semana, interativas e commits separados) funciona sem coletor, montado dentro da extensão com o Chrome aberto. Commits vêm do histórico de versões do Kaggle.
- **Leitura em segundo plano a cada 15 min** por padrão (opção de 1 a 60 min). Com intervalos grandes CPU/RAM são estimativas, e o painel avisa.
- **Alerta de sessão parada**: notificação quando uma sessão interativa fica abaixo de X % de CPU (e GPU, se houver acelerador) por Y minutos.
- **Despertador da cota**: alarmes em horário exato avisam N horas antes de a cota reiniciar (com o que sobra de GPU/TPU) e no reinício.
- **Histórico por notebook**: horas por dia na semana da cota.
- **Aviso de rota mudada**: se a cota ou os limites vierem vazios, o painel mostra um alerta com atalho para abrir uma issue.
- Nova permissão `notifications`.

### Adicionado (coletor e consumo acumulado)

- **Coletor** em Cloudflare Worker + D1 (`worker/`): acompanha cota, sessões e uso ao vivo a cada minuto sem o Chrome aberto, reconstrói o histórico de commits (retroativo) e guarda 24 h de leituras detalhadas (configurável).
- Popup com **Consumo acumulado** em 24 h e na semana da cota, com **sessões interativas e commits separados** (CPU, RAM, GPU e TPU), gráfico de horas empilhadas e lista por notebook.
- Opção **Coletor (Cloudflare)** no popup; se o login do Kaggle faltar neste Chrome, cota e sessões vêm do coletor.
- **Repórter** (`scripts/kaggle_reporter.py`) para medir CPU e RAM de commits de dentro do notebook.
- Documentação em `docs/COLETOR.md`.

### Alterado

- Popup redesenhado como painel de cartões empilhados (barras, anel, área e calendário), com a mesma largura de 380 px, altura fixa de 600 px e barra de rolagem.
- Tempos e horários mostram só horas e minutos, sem segundos.

### Adicionado

- Cartão **Acumulado da semana**: gráficos separados de CPU e RAM acumuladas por dia e lista por notebook com o número de execuções e o % da meta semanal.
- Opção de **meta semanal** (horas de sessão com a máquina cheia, padrão 100 h).
- Cores próprias para CPU (verde-azulado) e RAM (roxo), diferentes das de GPU/TPU.
- Gráfico de CPU e RAM ao vivo com os últimos ~20 minutos (histórico em `chrome.storage.local`).
- Idade da última leitura de cada sessão, com aviso de "leitura antiga" acima de 5 minutos.
- Logs de status e de erro do service worker no console (`[kaggle-monitor]`).

- Cota semanal de GPU e TPU (restante, usado e contagem regressiva até o reinício) no popup e no ícone.
- Uso ao vivo de CPU, RAM e GPU das sessões interativas, sem precisar da aba do editor.
- Lista de sessões ativas (interativas e commits) e contagem contra os limites simultâneos.
- Estimativa do CPU da semana (commits + sessões interativas observadas).
- Documentação da API interna, limites medidos e arquitetura.
