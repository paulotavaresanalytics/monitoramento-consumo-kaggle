import {
  KEEP_RUN_DAYS,
  aggregate,
  kindOf,
  mergeCommitRuns,
  notebookDaily,
  type CollectorSummary,
  type CommitVersion,
  type Kind,
  type MeasuredUsage,
  type RunRecord,
} from './aggregate';
import type { Ledger } from './ledger';
import type { QuotaSnapshot, ResourceUsage, SessionInfo, SessionLimits } from './types';

/**
 * Resumo montado dentro da extensão (sem coletor): mesma forma da resposta do Worker, a partir
 * das execuções vistas, dos commits da lista de versões e das leituras de CPU/RAM guardadas.
 * Só enxerga o que acontece com o Chrome aberto; commits antigos chegam pelo histórico de versões.
 */

const HOUR_MS = 3_600_000;
const DAY_MS = 86_400_000;
const MINUTE_MS = 60_000;

/** Execução registrada localmente; `lastSeen` fecha a execução quando ela some da lista. */
export interface LocalRun extends RunRecord {
  lastSeen: number;
  lastSampleAt?: number;
}

/** Leitura de CPU/RAM já convertida em consumo, agrupada por minuto. */
export interface LocalSample {
  t: number;
  runId: string;
  kind: Kind;
  title: string;
  /** Segundos de relógio creditados. */
  dt: number;
  cpuCoreSeconds: number;
  ramByteSeconds: number;
  cpuPct: number;
  ramPct: number;
}

/** Abre/atualiza as execuções ativas e fecha as que sumiram da lista de sessões. */
export function updateLocalRuns(
  previous: Record<string, LocalRun>,
  sessions: Pick<
    SessionInfo,
    'kernelId' | 'kernelRunId' | 'title' | 'type' | 'dateCreated' | 'accelerator'
  >[],
  now: number,
): Record<string, LocalRun> {
  const next: Record<string, LocalRun> = structuredClone(previous);
  const active = new Set<string>();
  for (const session of sessions) {
    const id = String(session.kernelRunId);
    active.add(id);
    const started = Date.parse(session.dateCreated);
    const existing = next[id];
    next[id] = {
      ...(existing ?? {
        runId: id,
        kernelId: session.kernelId,
        startedAt: Number.isFinite(started) ? started : now,
      }),
      title: session.title,
      kind: kindOf(session.type),
      ...(session.accelerator ? { accelerator: session.accelerator } : {}),
      endedAt: null,
      lastSeen: now,
    } as LocalRun;
  }
  const limit = now - KEEP_RUN_DAYS * DAY_MS;
  for (const [id, run] of Object.entries(next)) {
    if (!active.has(id) && run.endedAt === null) run.endedAt = run.lastSeen;
    if ((run.endedAt ?? run.lastSeen) < limit) delete next[id];
  }
  return next;
}

/** Troca o registro ao vivo dos commits pelos da lista de versões (tempo real do worker). */
export function applyCommitVersions(
  runs: Record<string, LocalRun>,
  versions: CommitVersion[],
  now: number,
): Record<string, LocalRun> {
  const next = { ...runs };
  const { upsert, deleteRunIds } = mergeCommitRuns(Object.values(runs), versions);
  for (const id of deleteRunIds) delete next[id];
  for (const run of upsert) {
    const nearby = Object.values(runs).find(
      (r) =>
        r.kind === 'batch' &&
        r.kernelId === run.kernelId &&
        Math.abs(r.startedAt - run.startedAt) <= 120_000,
    );
    next[run.runId] = {
      ...run,
      ...(nearby?.accelerator ? { accelerator: nearby.accelerator } : {}),
      lastSeen: now,
    };
  }
  return next;
}

/** Junta leituras novas ao histórico (uma linha por execução e minuto) e apaga as antigas. */
export function appendSamples(
  previous: LocalSample[],
  added: LocalSample[],
  now: number,
  retentionMs: number,
  maxRows = 6000,
): LocalSample[] {
  const rows = previous.filter((s) => s.t >= now - retentionMs);
  for (const sample of added) {
    const minute = Math.floor(sample.t / MINUTE_MS);
    const last = rows[rows.length - 1];
    const same =
      last && last.runId === sample.runId && Math.floor(last.t / MINUTE_MS) === minute
        ? last
        : rows.find((r) => r.runId === sample.runId && Math.floor(r.t / MINUTE_MS) === minute);
    if (same) {
      const total = same.dt + sample.dt;
      same.cpuPct = total > 0 ? (same.cpuPct * same.dt + sample.cpuPct * sample.dt) / total : 0;
      same.ramPct = total > 0 ? (same.ramPct * same.dt + sample.ramPct * sample.dt) / total : 0;
      same.dt = total;
      same.cpuCoreSeconds += sample.cpuCoreSeconds;
      same.ramByteSeconds += sample.ramByteSeconds;
      same.t = Math.max(same.t, sample.t);
    } else {
      rows.push({ ...sample });
    }
  }
  return rows.length > maxRows ? rows.slice(rows.length - maxRows) : rows;
}

export interface LocalSummaryInput {
  runs: Record<string, LocalRun>;
  samples: LocalSample[];
  /** Totais por dia (semana da cota) das sessões interativas. */
  ledger: Ledger;
  quota?: QuotaSnapshot;
  limits?: SessionLimits;
  sessions: SessionInfo[];
  usage: Record<string, ResourceUsage | null>;
  now: number;
  retentionHours: number;
  pollSeconds: number;
}

const toMeasured = (map: Map<string, MeasuredUsage>): MeasuredUsage[] => [...map.values()];

function addMeasured(
  map: Map<string, MeasuredUsage>,
  kind: Kind,
  title: string,
  cpu: number,
  ram: number,
  seconds: number,
): void {
  const key = `${kind}\u0000${title}`;
  const item = map.get(key) ?? {
    kind,
    title,
    cpuCoreSeconds: 0,
    ramByteSeconds: 0,
    measuredSeconds: 0,
  };
  item.cpuCoreSeconds += cpu;
  item.ramByteSeconds += ram;
  item.measuredSeconds += seconds;
  map.set(key, item);
}

export function buildLocalSummary(input: LocalSummaryInput): CollectorSummary {
  const { now } = input;
  const runs = Object.values(input.runs);
  const refreshAt = input.quota?.refreshAt ? Date.parse(input.quota.refreshAt) : NaN;
  const weekEnd = Number.isFinite(refreshAt) ? refreshAt : now;
  const weekStart = weekEnd - 7 * DAY_MS;
  const h24Start = now - 24 * HOUR_MS;

  const h24 = new Map<string, MeasuredUsage>();
  const hourly = new Map<string, { t: number; kind: Kind; cpu: number; ram: number; w: number }>();
  for (const s of input.samples) {
    if (s.t < h24Start) continue;
    addMeasured(h24, s.kind, s.title, s.cpuCoreSeconds, s.ramByteSeconds, s.dt);
    if (s.dt <= 0) continue;
    const hour = Math.floor(s.t / HOUR_MS) * HOUR_MS;
    const key = `${hour}:${s.kind}`;
    const item = hourly.get(key) ?? { t: hour, kind: s.kind, cpu: 0, ram: 0, w: 0 };
    item.cpu += s.cpuPct * s.dt;
    item.ram += s.ramPct * s.dt;
    item.w += s.dt;
    hourly.set(key, item);
  }

  const week = new Map<string, MeasuredUsage>();
  const startDay = new Date(weekStart).toISOString().slice(0, 10);
  const endDay = new Date(Math.max(weekStart, weekEnd - 1)).toISOString().slice(0, 10);
  for (const notebook of Object.values(input.ledger)) {
    for (const [day, totals] of Object.entries(notebook.days)) {
      if (day < startDay || day > endDay) continue;
      addMeasured(
        week,
        'interactive',
        notebook.title,
        totals.cpuCoreSeconds,
        totals.ramByteSeconds,
        totals.wallSeconds,
      );
    }
  }

  return {
    version: 1,
    generatedAt: new Date(now).toISOString(),
    retentionHours: input.retentionHours,
    ...(input.quota ? { quota: input.quota } : {}),
    ...(input.limits ? { limits: input.limits } : {}),
    sessions: input.sessions,
    live: input.usage,
    windows: {
      h24: aggregate(runs, toMeasured(h24), h24Start, now, now, HOUR_MS),
      week: aggregate(runs, toMeasured(week), weekStart, weekEnd, now, DAY_MS),
    },
    series: [...hourly.values()]
      .sort((a, b) => a.t - b.t)
      .map((p) => ({ t: p.t, kind: p.kind, cpuPct: p.cpu / p.w, ramPct: p.ram / p.w })),
    history: notebookDaily(runs, weekStart, 7, now),
    mode: 'local',
    pollSeconds: input.pollSeconds,
    collectedAt: new Date(now).toISOString(),
  };
}
