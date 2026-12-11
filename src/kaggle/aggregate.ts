import type { QuotaSnapshot, ResourceUsage, SessionInfo, SessionLimits } from './types';

/**
 * Agregação do consumo em dois grupos separados: sessões **interativas** (CPU/RAM medidos pelo
 * Firestore) e **commits** (execuções salvas: o Kaggle só informa tempo e acelerador). Código puro,
 * usado pelo coletor (Cloudflare Worker) e pela extensão.
 */

export type Kind = 'interactive' | 'batch';
export type AcceleratorKind = 'cpu' | 'gpu' | 'tpu';

/** Intervalo máximo creditado entre duas leituras do coletor (cron de 1 min + folga). */
export const MAX_SAMPLE_GAP_SECONDS = 150;
/** Dias de execuções mantidos no coletor. */
export const KEEP_RUN_DAYS = 14;
const DAY_MS = 86_400_000;

export function acceleratorKind(accelerator?: string): AcceleratorKind {
  if (!accelerator) return 'cpu';
  return accelerator.toUpperCase().includes('TPU') ? 'tpu' : 'gpu';
}

export const kindOf = (type: SessionInfo['type']): Kind =>
  type === 'BATCH' ? 'batch' : 'interactive';

/** Uma execução (sessão interativa ou commit), com início e, se já acabou, fim. */
export interface RunRecord {
  runId: string;
  kernelId: number;
  title: string;
  kind: Kind;
  accelerator?: string;
  /** Milissegundos desde a época. */
  startedAt: number;
  /** `null` enquanto a execução ainda roda. */
  endedAt: number | null;
}

/** Soma de CPU e RAM efetivamente medidos (interativas, ou commits com o repórter no notebook). */
export interface MeasuredUsage {
  kind: Kind;
  title: string;
  cpuCoreSeconds: number;
  ramByteSeconds: number;
  /** Segundos de relógio cobertos pelas leituras. */
  measuredSeconds: number;
}

export interface GroupTotals {
  runs: number;
  /** Tempo de relógio das execuções dentro da janela. */
  wallSeconds: number;
  cpuCoreSeconds: number;
  ramByteSeconds: number;
  /** Segundos em que CPU/RAM foram realmente medidos; 0 = "não medido". */
  measuredSeconds: number;
  gpuSeconds: number;
  tpuSeconds: number;
}

export interface NotebookTotals extends GroupTotals {
  title: string;
  kind: Kind;
}

export interface BucketPoint {
  /** Início do intervalo (ms). */
  t: number;
  interactiveSeconds: number;
  batchSeconds: number;
  gpuSeconds: number;
  tpuSeconds: number;
}

export interface WindowSummary {
  start: number;
  end: number;
  interactive: GroupTotals;
  batch: GroupTotals;
  notebooks: NotebookTotals[];
  buckets: BucketPoint[];
}

const emptyGroup = (): GroupTotals => ({
  runs: 0,
  wallSeconds: 0,
  cpuCoreSeconds: 0,
  ramByteSeconds: 0,
  measuredSeconds: 0,
  gpuSeconds: 0,
  tpuSeconds: 0,
});

/** Segundos de [aStart, aEnd) dentro de [bStart, bEnd), todos em ms. */
export function overlapMs(aStart: number, aEnd: number, bStart: number, bEnd: number): number {
  return Math.max(0, Math.min(aEnd, bEnd) - Math.max(aStart, bStart));
}

const runEnd = (run: RunRecord, now: number): number => run.endedAt ?? now;

function addRun(target: GroupTotals, run: RunRecord, seconds: number): void {
  target.wallSeconds += seconds;
  const kind = acceleratorKind(run.accelerator);
  if (kind === 'gpu') target.gpuSeconds += seconds;
  if (kind === 'tpu') target.tpuSeconds += seconds;
}

/** Totais de uma janela [start, end): tempo, GPU/TPU por execução e CPU/RAM medidos. */
export function aggregate(
  runs: RunRecord[],
  measured: MeasuredUsage[],
  start: number,
  end: number,
  now: number,
  bucketMs: number,
): WindowSummary {
  const groups: Record<Kind, GroupTotals> = { interactive: emptyGroup(), batch: emptyGroup() };
  const notebooks = new Map<string, NotebookTotals>();
  const notebook = (kind: Kind, title: string): NotebookTotals => {
    const key = `${kind}\u0000${title}`;
    let item = notebooks.get(key);
    if (!item) {
      item = { ...emptyGroup(), title, kind };
      notebooks.set(key, item);
    }
    return item;
  };

  const count = Math.max(1, Math.ceil((end - start) / bucketMs));
  const buckets: BucketPoint[] = Array.from({ length: count }, (_, i) => ({
    t: start + i * bucketMs,
    interactiveSeconds: 0,
    batchSeconds: 0,
    gpuSeconds: 0,
    tpuSeconds: 0,
  }));

  for (const run of runs) {
    const runEndMs = runEnd(run, now);
    const seconds = overlapMs(run.startedAt, runEndMs, start, end) / 1000;
    if (seconds <= 0) continue;
    const group = groups[run.kind];
    group.runs += 1;
    addRun(group, run, seconds);
    const nb = notebook(run.kind, run.title);
    nb.runs += 1;
    addRun(nb, run, seconds);

    const accel = acceleratorKind(run.accelerator);
    for (const bucket of buckets) {
      const part = overlapMs(run.startedAt, runEndMs, bucket.t, bucket.t + bucketMs) / 1000;
      if (part <= 0) continue;
      if (run.kind === 'interactive') bucket.interactiveSeconds += part;
      else bucket.batchSeconds += part;
      if (accel === 'gpu') bucket.gpuSeconds += part;
      if (accel === 'tpu') bucket.tpuSeconds += part;
    }
  }

  for (const item of measured) {
    if (item.cpuCoreSeconds <= 0 && item.ramByteSeconds <= 0 && item.measuredSeconds <= 0) continue;
    for (const target of [groups[item.kind], notebook(item.kind, item.title)]) {
      target.cpuCoreSeconds += item.cpuCoreSeconds;
      target.ramByteSeconds += item.ramByteSeconds;
      target.measuredSeconds += item.measuredSeconds;
    }
  }

  return {
    start,
    end,
    interactive: groups.interactive,
    batch: groups.batch,
    notebooks: [...notebooks.values()].sort(
      (a, b) => b.wallSeconds - a.wallSeconds || b.cpuCoreSeconds - a.cpuCoreSeconds,
    ),
    buckets,
  };
}

export interface SampleCredit {
  /** Segundos creditados desde a leitura anterior. */
  seconds: number;
  cpuCoreSeconds: number;
  ramByteSeconds: number;
}

/**
 * Quanto uma leitura nova vale: o tempo desde a anterior (no máximo `maxGap`), vezes CPU e RAM.
 * `null` para a primeira leitura (só marca o início) ou leitura repetida/antiga.
 */
export function creditSample(
  previousSampleMs: number | null,
  sampleMs: number,
  cpuPct: number,
  ramBytes: number,
  maxGap = MAX_SAMPLE_GAP_SECONDS,
): SampleCredit | null {
  if (previousSampleMs === null || !(sampleMs > previousSampleMs)) return null;
  const seconds = Math.min((sampleMs - previousSampleMs) / 1000, maxGap);
  return { seconds, cpuCoreSeconds: (cpuPct / 100) * seconds, ramByteSeconds: ramBytes * seconds };
}

export interface CommitVersion {
  kernelId: number;
  title: string;
  /** ms */
  startedAt: number;
  uptimeSeconds: number;
}

/** Tolerância para casar o commit visto ao vivo com o da lista de versões. */
export const MATCH_TOLERANCE_MS = 120_000;

/**
 * Junta os commits da lista de versões (tempo real do worker, retroativo) com os que o coletor
 * viu rodando. O registro ao vivo do mesmo commit sai, para o tempo não contar duas vezes.
 * Commits sem tempo ainda (em andamento) ficam só no registro ao vivo.
 */
export function mergeCommitRuns(
  live: RunRecord[],
  versions: CommitVersion[],
): { upsert: RunRecord[]; deleteRunIds: string[] } {
  const upsert: RunRecord[] = [];
  const deleteRunIds = new Set<string>();
  for (const version of versions) {
    if (!(version.uptimeSeconds > 0) || !Number.isFinite(version.startedAt)) continue;
    for (const run of live) {
      if (
        run.kind === 'batch' &&
        run.kernelId === version.kernelId &&
        !run.runId.startsWith('v:') &&
        Math.abs(run.startedAt - version.startedAt) <= MATCH_TOLERANCE_MS
      ) {
        deleteRunIds.add(run.runId);
      }
    }
    upsert.push({
      runId: `v:${version.kernelId}:${version.startedAt}`,
      kernelId: version.kernelId,
      title: version.title,
      kind: 'batch',
      startedAt: version.startedAt,
      endedAt: version.startedAt + version.uptimeSeconds * 1000,
    });
  }
  return { upsert, deleteRunIds: [...deleteRunIds] };
}

/** `YYYY-MM-DD` no fuso `offsetMinutes` (ex.: -180 para Brasília). */
export function dayKeyAt(ms: number, offsetMinutes: number): string {
  return new Date(ms + offsetMinutes * 60_000).toISOString().slice(0, 10);
}

/** Início do dia local (ms UTC) que contém `ms`. */
export function startOfLocalDay(ms: number, offsetMinutes: number): number {
  const shifted = ms + offsetMinutes * 60_000;
  return Math.floor(shifted / DAY_MS) * DAY_MS - offsetMinutes * 60_000;
}

/** Segundos por dia de um notebook (histórico), a partir do início da semana. */
export interface NotebookDay {
  title: string;
  /** Um valor por dia, em segundos de relógio. */
  days: number[];
  totalSeconds: number;
}

/** Histórico diário por notebook (interativas e commits juntos), os mais usados primeiro. */
export function notebookDaily(
  runs: RunRecord[],
  start: number,
  days: number,
  now: number,
  limit = 8,
): NotebookDay[] {
  const byTitle = new Map<string, number[]>();
  for (const run of runs) {
    const end = runEnd(run, now);
    for (let i = 0; i < days; i++) {
      const seconds =
        overlapMs(run.startedAt, end, start + i * DAY_MS, start + (i + 1) * DAY_MS) / 1000;
      if (seconds <= 0) continue;
      const row = byTitle.get(run.title) ?? new Array<number>(days).fill(0);
      row[i] = (row[i] ?? 0) + seconds;
      byTitle.set(run.title, row);
    }
  }
  return [...byTitle.entries()]
    .map(([title, row]) => ({ title, days: row, totalSeconds: row.reduce((a, b) => a + b, 0) }))
    .sort((a, b) => b.totalSeconds - a.totalSeconds)
    .slice(0, limit);
}

/** Resposta do coletor (`GET /api/summary`). */
export interface CollectorSummary {
  version: 1;
  generatedAt: string;
  retentionHours: number;
  quota?: QuotaSnapshot;
  limits?: SessionLimits;
  sessions: SessionInfo[];
  /** Último uso ao vivo por `kernelRunId` (só sessões interativas). */
  live: Record<string, ResourceUsage | null>;
  windows: { h24: WindowSummary; week: WindowSummary };
  /** CPU e RAM médios por hora (últimas 24 h), só onde há leitura. */
  series: { t: number; kind: Kind; cpuPct: number; ramPct: number }[];
  /** Histórico diário por notebook na semana da cota. */
  history?: NotebookDay[];
  /** `local`: montado pela extensão; `collector`: vindo do Worker. */
  mode?: 'local' | 'collector';
  /** Intervalo entre leituras no modo local (para avisar que CPU/RAM são estimativas). */
  pollSeconds?: number;
  /** Última coleta bem-sucedida e último erro, se houver. */
  collectedAt?: string;
  backfillAt?: string;
  error?: string;
}
