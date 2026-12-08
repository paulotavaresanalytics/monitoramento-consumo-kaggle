# API interna do Kaggle usada pela extensão

Levantado em dezembro de 2026, observando o que a própria página do Kaggle faz (ferramentas de rede do navegador) e repetindo as chamadas. **Tudo aqui é interno e não documentado**: pode mudar sem aviso. Se algo parar de funcionar, comece conferindo esta página.

## Como chamar

`POST https://www.kaggle.com/api/i/<Serviço>/<Método>` com corpo JSON (`{}` quando não há parâmetros), `credentials: include` e dois cabeçalhos:

- `content-type: application/json`
- `x-xsrf-token: <valor decodificado do cookie XSRF-TOKEN>`

| Variação                          | Resultado        |
| --------------------------------- | ---------------- |
| Cookie de sessão + `x-xsrf-token` | 200              |
| Sem o cabeçalho                   | 400, corpo vazio |
| Sem cookies                       | 401              |

O cookie `XSRF-TOKEN` é legível por JavaScript, `Secure` e `SameSite=Strict`.

## Rotas usadas

### `kernels.KernelsService/GetAcceleratorQuotaStatistics`

Cota semanal. Valores em segundos no formato `"NNNs"`.

- `quotaRefreshTime`: próximo reinício (a semana termina aí e começa 7 dias antes).
- `gpuQuota` e `tpuQuota`: `totalTimeAllowed` (108000s = 30 h de GPU; 72000s = 20 h de TPU), `timeUsed`, `timeReserved`, `minimumTimeAllowed`.

Comportamento medido: `timeUsed` **sobe ao vivo** durante a sessão, a 1 s por segundo (uma sessão com 2 GPUs conta uma vez). Ao parar a sessão, o valor é corrigido para baixo (medimos ~90 s ao vivo contra ~73 s assentados). `timeReserved` ficou em 0. Commits com GPU também consomem. Fila não consome. Não existe cota de CPU nem limite diário.

### `kernels.KernelsService/ListKernelSessions`

- `quotaLimits`: `gpuInteractive` 1, `gpuBatch` 2, `cpuInteractive` 5, `cpuBatch` 5, `tpuInteractive` 1, `tpuBatch` 1.
- `sessions[]`: `kernelId`, `kernelRunId`, `type` (`INTERACTIVE` ou `BATCH`), `title`, `dateCreated` e, só quando há acelerador, `accelerator` (`NVIDIA_TESLA_T4`, `TPU_V5E_8`).

### `kernels.KernelsService/ListKernelVersions` — `{ "kernelId": n }`

`items[].run.workerUptimeSeconds` (tempo real do worker, inclui a inicialização), `run.dateCreated`, `run.status`, `version.versionType`. Usado para somar o CPU de commits na semana.

### `search.SearchContentService/ListSearchContent` + `users.UsersService/GetCurrentUser`

Lista os notebooks do usuário (aba "Your Work"): `documents[].id` é o `kernelId`. O corpo usa `listType: LIST_TYPE_YOUR_WORK`, `documentTypes: ["KERNEL"]` e `ownerUserId` vindo de `GetCurrentUser`. Ver `src/kaggle/api.ts`.

## Uso ao vivo (CPU, RAM, GPU)

O medidor do editor do Kaggle lê o documento do Firestore:

```text
projects/kkb-production/databases/(default)/documents/sessions/<sessionId>/data/ResourceUsage
```

Campos principais: `cpuPct`, `ramBytes`, `ramLimitBytes`, `diskBytes`, `gpuPct`, `gpuMemoryBytes`, `gpuMemoryLimitBytes`, `gpus[]` (uma entrada por GPU), `tpuIdlePct`, `tpuMemPct`, `tpuMxuPct`, `sampleTime`, `executionStartTime`, `maxExecutionTime` (43200s = 12 h), `maxIdleTime` (2400s = 40 min) e `idleTimeoutTime`.

- `cpuPct` é a soma dos núcleos: com 4 núcleos o teto é **400**. Medido: ~380–399 com 4 processos em loop.
- A amostra se renova a cada ~3–6 s.
- Só existe para **sessões interativas**. Commits não têm esse documento.
- Logo depois de criar a sessão o documento pode devolver 404.
- Listar a coleção `sessions` é negado pelas regras do Firestore; só se lê o documento da própria sessão.

### Como obter o `sessionId` e ler sem a aba aberta

O `sessionId` tem 59 caracteres: `<hash de 41 caracteres>-<kernelRunId>-webtier`. O hash muda a cada sessão e não dá para calcular. O Kaggle o entrega pelo mesmo fluxo que o editor usa:

1. `kernels.KernelsService/GetFirebaseAuthToken` `{ kernelRunId }` → `{ authToken }` (token personalizado do Firebase, válido 1 h).
2. `kernels.KernelsService/GetFirebaseConfig` `{ kernelRunId }` → `apiKey` (pública), `projectId`.
3. `POST https://identitytoolkit.googleapis.com/v1/accounts:signInWithCustomToken?key=<apiKey>` `{ token, returnSecureToken: true }` → `idToken`.
4. `kernels.KernelsService/UpdateUserKernelFirestoreAuth` `{ firebaseIdToken: idToken, kernelRunId }` → `{ sessionId }`. **Sem o `firebaseIdToken` o `sessionId` vem vazio.**
5. `GET https://firestore.googleapis.com/v1/projects/<projectId>/databases/(default)/documents/sessions/<sessionId>/data/ResourceUsage` com `Authorization: Bearer <idToken>`.

Os valores vêm no formato do Firestore (`doubleValue`, `integerValue`, `stringValue`, `timestampValue`, `mapValue`, `arrayValue`); `src/kaggle/parse.ts` converte.

> Esses tokens dão leitura ao Firestore da conta. Veja em [`ARQUITETURA.md`](ARQUITETURA.md) como a extensão os guarda.
