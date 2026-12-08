import { ratioPercent } from '../shared/format';
import type { HistoryPoint, ResourceUsage } from './types';

/** Kaggle: 4 núcleos, então 400% é o teto de `cpuPct`. */
export const CPU_CORES = 4;
/** 40 leituras a cada ~30 s cobrem cerca de 20 minutos. */
export const MAX_HISTORY_POINTS = 40;

/**
 * Acrescenta a leitura mais recente de cada sessão ao histórico. Leituras repetidas (mesmo
 * `sampleTime`) não entram; sessões que acabaram saem do histórico.
 */
export function updateHistory(
  previous: Record<string, HistoryPoint[]>,
  usage: Record<string, ResourceUsage | null>,
  maxPoints = MAX_HISTORY_POINTS,
): Record<string, HistoryPoint[]> {
  const next: Record<string, HistoryPoint[]> = {};
  for (const [id, current] of Object.entries(usage)) {
    const points = [...(previous[id] ?? [])];
    if (current && points[points.length - 1]?.t !== current.sampleTime) {
      points.push({
        t: current.sampleTime,
        cpuPct: ratioPercent(current.cpuPct, CPU_CORES * 100),
        ramPct: ratioPercent(current.ramBytes, current.ramLimitBytes),
      });
    }
    next[id] = points.slice(-maxPoints);
  }
  return next;
}
