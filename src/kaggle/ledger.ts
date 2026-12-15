import { CPU_CORES } from './history';
import type { ResourceUsage, SessionInfo } from './types';

/** Intervalo máximo creditado entre duas leituras (o alarme roda a cada ~30 s). */
export const MAX_GAP_SECONDS = 90;
/** Dias mantidos no registro; a semana do Kaggle tem 7. */
export const KEEP_DAYS = 14;
/** RAM padrão do Kaggle (30 GB) quando a leitura não informa o limite. */
const DEFAULT_RAM_LIMIT_BYTES = 30 * 1024 ** 3;

export interface Totals {
  /** Tempo de relógio da sessão observado, em segundos. */
  wallSeconds: number;
  /** Segundos de núcleo (100% de um núcleo durante 1 s = 1). */
  cpuCoreSeconds: number;
  /** Byte-segundos de RAM. */
  ramByteSeconds: number;
}

/** Uma execução (sessão) do notebook. */
export interface RunUsage extends Totals {
  startedAt: string;
  /** `sampleTime` da última leitura contada. */
  lastT: string;
}

/** Consumo acumulado de um notebook (granularidade: notebook, com suas execuções). */
export interface NotebookLedger {
  title: string;
  ramLimitBytes: number;
  runs: Record<string, RunUsage>;
  /** Totais por dia UTC (`YYYY-MM-DD`). */
  days: Record<string, Totals>;
}

export type Ledger = Record<string, NotebookLedger>;

const empty = (): Totals => ({ wallSeconds: 0, cpuCoreSeconds: 0, ramByteSeconds: 0 });

const add = (target: Totals, other: Totals): void => {
  target.wallSeconds += other.wallSeconds;
  target.cpuCoreSeconds += other.cpuCoreSeconds;
  target.ramByteSeconds += other.ramByteSeconds;
};

export const dayKey = (date: Date): string => date.toISOString().slice(0, 10);

/**
 * Soma ao registro as leituras novas das sessões interativas. Cada leitura vale o tempo desde a
 * anterior da mesma execução (no máximo `MAX_GAP_SECONDS`); a primeira só marca o início.
 * Leituras repetidas (mesmo `sampleTime`) não contam duas vezes.
 */
export function updateLedger(
  previous: Ledger,
  sessions: Pick<SessionInfo, 'kernelId' | 'kernelRunId' | 'title' | 'type'>[],
  usage: Record<string, ResourceUsage | null>,
  now: Date,
  maxGapSeconds: number = MAX_GAP_SECONDS,
): Ledger {
  const next: Ledger = structuredClone(previous);

  for (const session of sessions) {
    if (session.type !== 'INTERACTIVE') continue;
    const sample = usage[String(session.kernelRunId)];
    if (!sample) continue;
    const sampleAt = new Date(sample.sampleTime);
    if (Number.isNaN(sampleAt.getTime())) continue;

    const notebookId = String(session.kernelId);
    const notebook = (next[notebookId] ??= {
      title: session.title,
      ramLimitBytes: sample.ramLimitBytes || DEFAULT_RAM_LIMIT_BYTES,
      runs: {},
      days: {},
    });
    notebook.title = session.title;
    if (sample.ramLimitBytes) notebook.ramLimitBytes = sample.ramLimitBytes;

    const runId = String(session.kernelRunId);
    const run = notebook.runs[runId];
    if (!run) {
      notebook.runs[runId] = { ...empty(), startedAt: sample.sampleTime, lastT: sample.sampleTime };
      continue;
    }
    const seconds = (sampleAt.getTime() - new Date(run.lastT).getTime()) / 1000;
    if (!(seconds > 0)) continue;

    const credited = Math.min(seconds, maxGapSeconds);
    const delta: Totals = {
      wallSeconds: credited,
      cpuCoreSeconds: (sample.cpuPct / 100) * credited,
      ramByteSeconds: sample.ramBytes * credited,
    };
    add(run, delta);
    run.lastT = sample.sampleTime;
    add((notebook.days[dayKey(sampleAt)] ??= empty()), delta);
  }

  // Remove dias e execuções antigos; notebooks sem nada sobrando saem do registro.
  const limit = now.getTime() - KEEP_DAYS * 24 * 3600 * 1000;
  for (const [id, notebook] of Object.entries(next)) {
    for (const day of Object.keys(notebook.days)) {
      if (new Date(`${day}T23:59:59Z`).getTime() < limit) delete notebook.days[day];
    }
    for (const [runId, run] of Object.entries(notebook.runs)) {
      if (new Date(run.lastT).getTime() < limit) delete notebook.runs[runId];
    }
    if (Object.keys(notebook.runs).length === 0 && Object.keys(notebook.days).length === 0) {
      delete next[id];
    }
  }
  return next;
}

export interface NotebookSummary {
  kernelId: string;
  title: string;
  /** Execuções com leitura dentro da semana. */
  runs: number;
  cpuCoreSeconds: number;
  ramByteSeconds: number;
  /** Percentual da meta semanal (pode passar de 100). */
  cpuPercent: number;
  ramPercent: number;
}

export interface DailyPoint {
  day: string;
  /** Percentual acumulado da meta até o fim do dia. */
  cpuPercent: number;
  ramPercent: number;
}

export interface WeeklySummary {
  notebooks: NotebookSummary[];
  cpuCoreSeconds: number;
  ramByteSeconds: number;
  cpuPercent: number;
  ramPercent: number;
  daily: DailyPoint[];
}

/**
 * Totais da semana por notebook e acumulado por dia. A meta é `goalHours` horas de sessão com a
 * máquina cheia: 4 núcleos a 100% para a CPU e o limite de RAM do notebook para a RAM.
 */
export function summarizeWeek(
  ledger: Ledger,
  windowStart: Date,
  windowEnd: Date,
  goalHours: number,
): WeeklySummary {
  const goalSeconds = Math.max(1, goalHours) * 3600;
  const cpuCapacity = goalSeconds * CPU_CORES;
  const ramLimit = Math.max(
    DEFAULT_RAM_LIMIT_BYTES,
    ...Object.values(ledger).map((n) => n.ramLimitBytes),
  );
  const ramCapacity = goalSeconds * ramLimit;

  const startDay = dayKey(windowStart);
  const endDay = dayKey(new Date(windowEnd.getTime() - 1));
  const perDay = new Map<string, Totals>();
  const total = empty();
  const notebooks: NotebookSummary[] = [];

  for (const [kernelId, notebook] of Object.entries(ledger)) {
    const sums = empty();
    for (const [day, totals] of Object.entries(notebook.days)) {
      if (day < startDay || day > endDay) continue;
      add(sums, totals);
      add(perDay.get(day) ?? perDay.set(day, empty()).get(day)!, totals);
    }
    const runs = Object.values(notebook.runs).filter((r) => {
      const last = new Date(r.lastT);
      return last >= windowStart && last < windowEnd;
    }).length;
    if (runs === 0 && sums.cpuCoreSeconds === 0) continue;
    add(total, sums);
    notebooks.push({
      kernelId,
      title: notebook.title,
      runs,
      cpuCoreSeconds: sums.cpuCoreSeconds,
      ramByteSeconds: sums.ramByteSeconds,
      cpuPercent: (sums.cpuCoreSeconds / cpuCapacity) * 100,
      ramPercent: (sums.ramByteSeconds / ramCapacity) * 100,
    });
  }
  notebooks.sort((a, b) => b.cpuCoreSeconds - a.cpuCoreSeconds);

  const daily: DailyPoint[] = [];
  const running = empty();
  for (
    let t = new Date(`${startDay}T00:00:00Z`);
    dayKey(t) <= endDay;
    t = new Date(t.getTime() + 86_400_000)
  ) {
    const day = dayKey(t);
    const totals = perDay.get(day);
    if (totals) add(running, totals);
    daily.push({
      day,
      cpuPercent: (running.cpuCoreSeconds / cpuCapacity) * 100,
      ramPercent: (running.ramByteSeconds / ramCapacity) * 100,
    });
  }

  return {
    notebooks,
    cpuCoreSeconds: total.cpuCoreSeconds,
    ramByteSeconds: total.ramByteSeconds,
    cpuPercent: (total.cpuCoreSeconds / cpuCapacity) * 100,
    ramPercent: (total.ramByteSeconds / ramCapacity) * 100,
    daily,
  };
}
