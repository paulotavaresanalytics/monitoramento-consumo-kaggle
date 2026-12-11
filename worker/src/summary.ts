import {
  aggregate,
  dayKeyAt,
  type CollectorSummary,
  type Kind,
  type MeasuredUsage,
  type RunRecord,
} from '../../src/kaggle/aggregate';
import type {
  QuotaSnapshot,
  ResourceUsage,
  SessionInfo,
  SessionLimits,
} from '../../src/kaggle/types';

const HOUR_MS = 3_600_000;
const DAY_MS = 86_400_000;

interface State {
  quota?: QuotaSnapshot;
  limits?: SessionLimits;
  sessions?: SessionInfo[];
  live?: Record<string, ResourceUsage | null>;
  collectedAt?: string;
}

interface RunRow {
  run_id: string;
  kernel_id: number;
  title: string;
  kind: Kind;
  accelerator: string | null;
  started_at: number;
  ended_at: number | null;
}

interface MeasuredRow {
  kind: Kind;
  title: string;
  c: number;
  r: number;
  w: number;
}

const toMeasured = (rows: MeasuredRow[]): MeasuredUsage[] =>
  rows.map((r) => ({
    kind: r.kind,
    title: r.title,
    cpuCoreSeconds: r.c ?? 0,
    ramByteSeconds: r.r ?? 0,
    measuredSeconds: r.w ?? 0,
  }));

async function metaValue<T>(db: D1Database, key: string): Promise<T | null> {
  const row = await db
    .prepare('SELECT value FROM meta WHERE key = ?')
    .bind(key)
    .first<{ value: string }>();
  if (!row) return null;
  try {
    return JSON.parse(row.value) as T;
  } catch {
    return null;
  }
}

/** Resumo servido à extensão: janelas de 24 h e da semana da cota, interativas x commits. */
export async function buildSummary(
  db: D1Database,
  now: number,
  retentionHours: number,
): Promise<CollectorSummary> {
  const state = (await metaValue<State>(db, 'state')) ?? {};
  const error = await metaValue<{ message: string; at: string }>(db, 'error');
  const backfillAt = await db
    .prepare(`SELECT value FROM meta WHERE key = 'backfill_at'`)
    .first<{ value: string }>();

  const refreshAt = state.quota?.refreshAt ? Date.parse(state.quota.refreshAt) : NaN;
  const weekEnd = Number.isFinite(refreshAt) ? refreshAt : now;
  const weekStart = weekEnd - 7 * DAY_MS;
  const h24Start = now - 24 * HOUR_MS;
  const earliest = Math.min(weekStart, h24Start);

  const runRows = await db
    .prepare(
      `SELECT run_id, kernel_id, title, kind, accelerator, started_at, ended_at FROM runs
       WHERE COALESCE(ended_at, ?) >= ? AND started_at <= ?`,
    )
    .bind(now, earliest, now)
    .all<RunRow>();
  const runs: RunRecord[] = (runRows.results ?? []).map((r) => ({
    runId: r.run_id,
    kernelId: r.kernel_id,
    title: r.title,
    kind: r.kind,
    ...(r.accelerator ? { accelerator: r.accelerator } : {}),
    startedAt: r.started_at,
    endedAt: r.ended_at,
  }));

  const [h24Measured, weekMeasured, series] = await db.batch([
    db
      .prepare(
        `SELECT kind, title, SUM(cpu_core_s) AS c, SUM(ram_byte_s) AS r, SUM(dt) AS w
         FROM samples WHERE t >= ? GROUP BY kind, title`,
      )
      .bind(h24Start),
    db
      .prepare(
        `SELECT kind, title, SUM(cpu_core_s) AS c, SUM(ram_byte_s) AS r, SUM(measured_s) AS w
         FROM usage_daily WHERE day >= ? AND day <= ? GROUP BY kind, title`,
      )
      .bind(dayKeyAt(weekStart, 0), dayKeyAt(Math.max(weekStart, weekEnd - 1), 0)),
    db
      .prepare(
        `SELECT (t / ${HOUR_MS}) * ${HOUR_MS} AS t, kind, AVG(cpu_pct) AS cpu, AVG(ram_pct) AS ram
         FROM samples WHERE t >= ? AND dt > 0 GROUP BY (t / ${HOUR_MS}), kind ORDER BY t`,
      )
      .bind(h24Start),
  ]);

  return {
    version: 1,
    generatedAt: new Date(now).toISOString(),
    retentionHours,
    ...(state.quota ? { quota: state.quota } : {}),
    ...(state.limits ? { limits: state.limits } : {}),
    sessions: state.sessions ?? [],
    live: state.live ?? {},
    windows: {
      h24: aggregate(
        runs,
        toMeasured((h24Measured?.results ?? []) as MeasuredRow[]),
        h24Start,
        now,
        now,
        HOUR_MS,
      ),
      week: aggregate(
        runs,
        toMeasured((weekMeasured?.results ?? []) as MeasuredRow[]),
        weekStart,
        weekEnd,
        now,
        DAY_MS,
      ),
    },
    series: ((series?.results ?? []) as { t: number; kind: Kind; cpu: number; ram: number }[]).map(
      (p) => ({ t: p.t, kind: p.kind, cpuPct: p.cpu, ramPct: p.ram }),
    ),
    ...(state.collectedAt ? { collectedAt: state.collectedAt } : {}),
    ...(backfillAt ? { backfillAt: backfillAt.value } : {}),
    ...(error ? { error: error.message } : {}),
  };
}
