import type { CommitRun, InteractiveWindow, WeeklyCpu } from './types';

const WEEK_MS = 7 * 24 * 3600 * 1000;

/** A semana do Kaggle termina em `quotaRefreshTime` e começa 7 dias antes. */
export function weekWindow(refreshAtIso: string): { start: Date; end: Date } | null {
  const end = new Date(refreshAtIso);
  if (Number.isNaN(end.getTime())) return null;
  return { start: new Date(end.getTime() - WEEK_MS), end };
}

/** Segundos de [aStart, aEnd) que caem dentro de [bStart, bEnd). */
export function overlapSeconds(aStart: Date, aEnd: Date, bStart: Date, bEnd: Date): number {
  const start = Math.max(aStart.getTime(), bStart.getTime());
  const end = Math.min(aEnd.getTime(), bEnd.getTime());
  return Math.max(0, (end - start) / 1000);
}

/**
 * Estimativa do tempo de CPU na semana: execuções salvas (tempo real do worker) mais as
 * sessões interativas que a extensão observou. Não é um número oficial do Kaggle.
 */
export function estimateWeeklyCpu(
  commits: CommitRun[],
  interactive: InteractiveWindow[],
  refreshAtIso: string,
  now: Date = new Date(),
): WeeklyCpu | null {
  const window = weekWindow(refreshAtIso);
  if (!window) return null;

  let commitSeconds = 0;
  for (const run of commits) {
    const startedAt = new Date(run.startedAt);
    if (Number.isNaN(startedAt.getTime())) continue;
    if (startedAt >= window.start && startedAt < window.end) {
      commitSeconds += Math.max(0, run.workerUptimeSeconds);
    }
  }

  let interactiveSeconds = 0;
  for (const item of interactive) {
    const start = new Date(item.startedAt);
    if (Number.isNaN(start.getTime())) continue;
    const end = item.endedAt ? new Date(item.endedAt) : now;
    interactiveSeconds += overlapSeconds(start, end, window.start, window.end);
  }

  return {
    seconds: commitSeconds + interactiveSeconds,
    commitSeconds,
    interactiveSeconds,
    windowStart: window.start.toISOString(),
    windowEnd: window.end.toISOString(),
    computedAt: now.toISOString(),
  };
}

/**
 * Atualiza o registro das sessões interativas: abre janela para sessão nova e fecha a das
 * que sumiram da lista. Mantém só registros que ainda podem pesar na semana atual.
 */
export function updateInteractiveLog(
  log: Record<string, InteractiveWindow>,
  active: { kernelRunId: number; dateCreated: string }[],
  now: Date,
  keepSince: Date,
): Record<string, InteractiveWindow> {
  const next: Record<string, InteractiveWindow> = {};
  const activeIds = new Set(active.map((s) => String(s.kernelRunId)));

  for (const [id, win] of Object.entries(log)) {
    const closed = activeIds.has(id) ? win : { ...win, endedAt: win.endedAt ?? now.toISOString() };
    const end = closed.endedAt ? new Date(closed.endedAt) : now;
    if (end >= keepSince) next[id] = closed;
  }
  for (const s of active) {
    const id = String(s.kernelRunId);
    if (!next[id] && s.dateCreated) next[id] = { startedAt: s.dateCreated };
  }
  return next;
}
