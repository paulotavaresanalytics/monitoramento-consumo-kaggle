/** Cota semanal de um acelerador (GPU ou TPU), em segundos. */
export interface QuotaBucket {
  totalSeconds: number;
  usedSeconds: number;
  reservedSeconds: number;
  remainingSeconds: number;
}

export interface QuotaSnapshot {
  /** Quando a cota semanal reinicia (ISO 8601, UTC). */
  refreshAt: string;
  gpu: QuotaBucket;
  tpu: QuotaBucket;
}

export type SessionType = 'INTERACTIVE' | 'BATCH';

export interface SessionInfo {
  kernelId: number;
  kernelRunId: number;
  type: SessionType;
  title: string;
  /** ISO 8601, UTC. */
  dateCreated: string;
  /** Ex.: NVIDIA_TESLA_T4, TPU_V5E_8. Ausente em sessão só de CPU. */
  accelerator?: string;
}

export interface SessionLimits {
  gpuInteractive: number;
  gpuBatch: number;
  cpuInteractive: number;
  cpuBatch: number;
  tpuInteractive: number;
  tpuBatch: number;
}

export interface GpuUsage {
  usagePercent: number;
  memoryUsageBytes: number;
  memoryLimitBytes: number;
}

/** Uso ao vivo de uma sessão interativa (documento `ResourceUsage` do Firestore). */
export interface ResourceUsage {
  /** Soma dos núcleos: com 4 núcleos o máximo é 400. */
  cpuPct: number;
  ramBytes: number;
  ramLimitBytes: number;
  diskBytes: number;
  gpuPct: number;
  gpuMemoryBytes: number;
  gpuMemoryLimitBytes: number;
  gpus: GpuUsage[];
  sampleTime: string;
  executionStartTime: string;
  maxExecutionSeconds: number;
  idleTimeoutTime: string;
}

/** Execução salva (commit) de um notebook. */
export interface CommitRun {
  kernelId: number;
  workerUptimeSeconds: number;
  /** ISO 8601, UTC. */
  startedAt: string;
  /** Título do notebook, quando conhecido. */
  title?: string;
}

/** Janela de uma sessão interativa observada pela extensão. */
export interface InteractiveWindow {
  startedAt: string;
  /** Ausente enquanto a sessão ainda está ativa. */
  endedAt?: string;
}

export interface WeeklyCpu {
  /** Estimativa em segundos: commits + sessões interativas observadas. */
  seconds: number;
  commitSeconds: number;
  interactiveSeconds: number;
  windowStart: string;
  windowEnd: string;
  computedAt: string;
}

export type ErrorKind = 'not-logged-in' | 'network' | 'api' | 'unknown';

export interface SnapshotError {
  kind: ErrorKind;
  message: string;
}

/** Um ponto do histórico de uso ao vivo (percentuais de 0 a 100). */
export interface HistoryPoint {
  /** `sampleTime` da leitura (ISO 8601, UTC). */
  t: string;
  cpuPct: number;
  ramPct: number;
}

/** Tudo que o popup mostra. Guardado em `chrome.storage.local`. */
export interface Snapshot {
  updatedAt: string;
  quota?: QuotaSnapshot;
  limits?: SessionLimits;
  sessions: SessionInfo[];
  /** Uso ao vivo por `kernelRunId`; `null` quando o documento ainda não existe. */
  usage: Record<string, ResourceUsage | null>;
  weeklyCpu?: WeeklyCpu;
  error?: SnapshotError;
}
