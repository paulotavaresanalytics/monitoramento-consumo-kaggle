# Limites do Kaggle (medidos)

Resultados de testes reais numa conta Kaggle, em dezembro de 2026. Os limites podem mudar.

## Sessões simultâneas

| Tipo        | Interativa | Em lote (commit) |
| ----------- | ---------- | ---------------- |
| CPU         | 5          | 5                |
| GPU (T4 x2) | 1          | 2                |
| TPU (v5e-8) | 1          | 1                |

- Os limites de **interativa** e de **lote** são independentes (por exemplo, 5 + 5 de CPU ao mesmo tempo).
- A tentativa seguinte é recusada com mensagens como `Maximum batch GPU session count of 2 reached`.
- Uma sessão de GPU/TPU pode ficar na **fila** (`Queued`). Mesmo na fila ela já conta no limite, mas ainda não consome cota.
- A 2ª sessão interativa de TPU não foi testada; o limite 1 vem do `quotaLimits` da API.

## Cotas e tempo

- **GPU:** 30 h por semana. **TPU:** 20 h por semana. A semana reinicia em `quotaRefreshTime`.
- **CPU:** sem cota e **sem limite diário**.
- **Tempo por sessão:** até 12 h de execução (`maxExecutionTime`); a sessão interativa cai após 40 min de ociosidade (`maxIdleTime`).
- Recursos de CPU: 4 núcleos e 30 GB de RAM; por isso `cpuPct` vai até 400.

## O que a extensão faz com isso

- Mostra `usado / total` por sessão simultânea, para você saber quando o próximo commit seria recusado.
- Estima o CPU da semana somando commits (`workerUptimeSeconds`) e sessões interativas que viu; não há número oficial.
