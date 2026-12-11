import { CPU_CORES } from './history';
import type { QuotaSnapshot, ResourceUsage, SessionInfo } from './types';

/** Estado por execução interativa: desde quando ela está parada e quando avisamos. */
export type IdleState = Record<string, { since: number; notifiedAt?: number }>;

export interface IdleConfig {
  /** Minutos parada antes de avisar. */
  idleMinutes: number;
  /** Abaixo disso (% do total de núcleos) a CPU conta como parada. */
  cpuPercentBelow: number;
  /** Abaixo disso a GPU conta como parada (só vale com acelerador). */
  gpuPercentBelow: number;
  /** Minutos até repetir o aviso da mesma execução. */
  renotifyMinutes: number;
}

export const DEFAULT_IDLE: IdleConfig = {
  idleMinutes: 30,
  cpuPercentBelow: 5,
  gpuPercentBelow: 5,
  renotifyMinutes: 60,
};

export interface IdleAlert {
  runId: string;
  title: string;
  idleMinutes: number;
  cpuPercent: number;
  accelerator?: string;
  /** Quando o Kaggle derruba a sessão por ociosidade, se a leitura informar. */
  idleTimeoutAt?: string;
}

/** Leituras mais velhas que isso não dizem nada sobre o momento atual. */
const STALE_MS = 30 * 60_000;

export const cpuPercentOf = (usage: ResourceUsage): number =>
  Math.min(100, usage.cpuPct / CPU_CORES);

/**
 * Sessão interativa que está ocupando a máquina sem fazer nada: CPU (e GPU, se houver acelerador)
 * abaixo do limite por mais de `idleMinutes`. Devolve o novo estado e os avisos a emitir agora.
 */
export function evaluateIdle(
  previous: IdleState,
  sessions: Pick<SessionInfo, 'kernelRunId' | 'type' | 'title' | 'accelerator'>[],
  usage: Record<string, ResourceUsage | null>,
  now: number,
  config: IdleConfig = DEFAULT_IDLE,
): { state: IdleState; alerts: IdleAlert[] } {
  const state: IdleState = {};
  const alerts: IdleAlert[] = [];
  for (const session of sessions) {
    if (session.type !== 'INTERACTIVE') continue;
    const id = String(session.kernelRunId);
    const sample = usage[id];
    const before = previous[id];
    if (!sample) {
      if (before) state[id] = before;
      continue;
    }
    const sampleAt = Date.parse(sample.sampleTime);
    if (!Number.isFinite(sampleAt) || now - sampleAt > STALE_MS) {
      if (before) state[id] = before;
      continue;
    }
    const cpu = cpuPercentOf(sample);
    const idle =
      cpu < config.cpuPercentBelow &&
      (!session.accelerator || sample.gpuPct < config.gpuPercentBelow);
    if (!idle) continue;

    const entry = { ...(before ?? { since: sampleAt }) };
    if (
      now - entry.since >= config.idleMinutes * 60_000 &&
      (entry.notifiedAt === undefined || now - entry.notifiedAt >= config.renotifyMinutes * 60_000)
    ) {
      entry.notifiedAt = now;
      alerts.push({
        runId: id,
        title: session.title,
        idleMinutes: Math.round((now - entry.since) / 60_000),
        cpuPercent: cpu,
        ...(session.accelerator ? { accelerator: session.accelerator } : {}),
        ...(sample.idleTimeoutTime ? { idleTimeoutAt: sample.idleTimeoutTime } : {}),
      });
    }
    state[id] = entry;
  }
  return { state, alerts };
}

export interface ReminderPlan {
  /** Instante do aviso antecipado (ms), ou `null` se já passou. */
  leadAt: number | null;
  /** Instante do reinício da cota (ms), ou `null` se já passou. */
  resetAt: number | null;
}

/** Quando disparar o despertador: `leadHours` antes do reinício da cota e no próprio reinício. */
export function reminderPlan(refreshAtIso: string, leadHours: number, now: number): ReminderPlan {
  const reset = Date.parse(refreshAtIso);
  if (!Number.isFinite(reset)) return { leadAt: null, resetAt: null };
  const lead = reset - Math.max(0, leadHours) * 3_600_000;
  return {
    leadAt: leadHours > 0 && lead > now ? lead : null,
    resetAt: reset > now ? reset : null,
  };
}

const hoursText = (seconds: number): string => {
  const minutes = Math.max(0, Math.floor(seconds / 60));
  return `${Math.floor(minutes / 60)}h ${String(minutes % 60).padStart(2, '0')}min`;
};

/** Texto do aviso antecipado: o que sobra de GPU/TPU para gastar antes de renovar. */
export function leadMessage(quota: QuotaSnapshot | undefined, leadHours: number): string {
  const head = `A cota do Kaggle reinicia em ${leadHours} h.`;
  if (!quota) return head;
  return `${head} Ainda restam ${hoursText(quota.gpu.remainingSeconds)} de GPU e ${hoursText(quota.tpu.remainingSeconds)} de TPU: use agora ou perde.`;
}

export const resetMessage = (quota: QuotaSnapshot | undefined): string =>
  quota
    ? `A cota semanal reiniciou: ${hoursText(quota.gpu.totalSeconds)} de GPU e ${hoursText(quota.tpu.totalSeconds)} de TPU liberadas.`
    : 'A cota semanal do Kaggle reiniciou.';

export function idleMessage(alert: IdleAlert): string {
  const where = alert.accelerator ? ' com acelerador reservado' : '';
  const timeout = alert.idleTimeoutAt
    ? ` Cai por ociosidade às ${new Date(alert.idleTimeoutAt).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' })}.`
    : '';
  return `"${alert.title}" está parada há ${alert.idleMinutes} min${where} (CPU ${Math.round(alert.cpuPercent)}%).${timeout}`;
}
