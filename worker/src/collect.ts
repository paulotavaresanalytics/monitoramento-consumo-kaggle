import {
  KEEP_RUN_DAYS,
  creditSample,
  dayKeyAt,
  kindOf,
  mergeCommitRuns,
  type RunRecord,
} from '../../src/kaggle/aggregate';
import { CPU_CORES } from '../../src/kaggle/history';
import type { ResourceUsage } from '../../src/kaggle/types';
import type { FirebaseCreds, KaggleApi } from './kaggle';

export interface Config {
  now: number;
  retentionMs: number;
  backfillBatch: number;
}

const DAY_MS = 86_400_000;
/** Logins novos do Firebase por execução: cada um custa 5 subrequisições (limite de 50). */
const MAX_SIGNINS_PER_TICK = 3;
const DEFAULT_RAM_LIMIT = 30 * 1024 ** 3;

const placeholders = (n: number): string => Array.from({ length: n }, () => '?').join(',');

interface RunRow {
  run_id: string;
  last_sample_at: number | null;
}
interface CredRow {
  run_id: string;
  id_token: string;
  session_id: string;
  project_id: string;
  expires_at: number;
}

export function sampleStatements(
  db: D1Database,
  row: {
    t: number;
    runId: string;
    kind: 'interactive' | 'batch';
    title: string;
    seconds: number;
    cpuCoreSeconds: number;
    ramByteSeconds: number;
    cpuPct: number;
    ramPct: number;
  },
): D1PreparedStatement[] {
  return [
    db
      .prepare(
        'INSERT INTO samples (t, run_id, kind, title, dt, cpu_core_s, ram_byte_s, cpu_pct, ram_pct) VALUES (?,?,?,?,?,?,?,?,?)',
      )
      .bind(
        row.t,
        row.runId,
        row.kind,
        row.title,
        row.seconds,
        row.cpuCoreSeconds,
        row.ramByteSeconds,
        row.cpuPct,
        row.ramPct,
      ),
    db
      .prepare(
        `INSERT INTO usage_daily (day, kind, title, cpu_core_s, ram_byte_s, measured_s) VALUES (?,?,?,?,?,?)
         ON CONFLICT(day, kind, title) DO UPDATE SET
           cpu_core_s = cpu_core_s + excluded.cpu_core_s,
           ram_byte_s = ram_byte_s + excluded.ram_byte_s,
           measured_s = measured_s + excluded.measured_s`,
      )
      .bind(
        dayKeyAt(row.t, 0),
        row.kind,
        row.title,
        row.cpuCoreSeconds,
        row.ramByteSeconds,
        row.seconds,
      ),
  ];
}

/** Uma coleta (a cada minuto): cota, sessões, uso ao vivo e totais. */
export async function collect(db: D1Database, api: KaggleApi, cfg: Config): Promise<void> {
  const { now } = cfg;
  const [quota, { sessions, limits }] = await Promise.all([api.quota(), api.sessions()]);
  const activeIds = sessions.map((s) => String(s.kernelRunId));
  const interactive = sessions.filter((s) => s.type === 'INTERACTIVE');
  const interactiveIds = interactive.map((s) => String(s.kernelRunId));

  const previous = new Map<string, number | null>();
  const cached = new Map<string, CredRow>();
  if (interactiveIds.length > 0) {
    const marks = placeholders(interactiveIds.length);
    const [rows, creds] = await db.batch<RunRow | CredRow>([
      db
        .prepare(`SELECT run_id, last_sample_at FROM runs WHERE run_id IN (${marks})`)
        .bind(...interactiveIds),
      db.prepare(`SELECT * FROM creds WHERE run_id IN (${marks})`).bind(...interactiveIds),
    ]);
    for (const r of (rows?.results ?? []) as RunRow[]) previous.set(r.run_id, r.last_sample_at);
    for (const c of (creds?.results ?? []) as CredRow[]) cached.set(c.run_id, c);
  }

  // Uso ao vivo de cada sessão interativa (com o login do Firebase em cache).
  const live: Record<string, ResourceUsage | null> = {};
  const newCreds: { runId: string; creds: FirebaseCreds }[] = [];
  let signins = 0;
  await Promise.all(
    interactive.map(async (session) => {
      const id = String(session.kernelRunId);
      try {
        let creds: FirebaseCreds | null = null;
        const row = cached.get(id);
        if (row && row.expires_at > now + 60_000) {
          creds = {
            idToken: row.id_token,
            sessionId: row.session_id,
            projectId: row.project_id,
            expiresAt: row.expires_at,
          };
        }
        const login = async (): Promise<FirebaseCreds> => {
          if (signins >= MAX_SIGNINS_PER_TICK) throw new Error('limite de logins por execução');
          signins += 1;
          const fresh = await api.signIn(session.kernelRunId);
          newCreds.push({ runId: id, creds: fresh });
          return fresh;
        };
        creds ??= await login();
        let usage = await api.readUsage(creds);
        if (usage === 'expired') usage = await api.readUsage(await login());
        live[id] = usage === 'expired' ? null : usage;
      } catch (error) {
        console.warn(`[coletor] sem uso ao vivo de ${id}:`, error);
        live[id] = null;
      }
    }),
  );

  const statements: D1PreparedStatement[] = [];

  // Execuções ativas (abre ou mantém) e fecha as que sumiram da lista.
  for (const session of sessions) {
    const started = Date.parse(session.dateCreated);
    statements.push(
      db
        .prepare(
          `INSERT INTO runs (run_id, kernel_id, title, kind, accelerator, started_at, ended_at, last_seen, source)
           VALUES (?,?,?,?,?,?,NULL,?, 'live')
           ON CONFLICT(run_id) DO UPDATE SET
             title = excluded.title, accelerator = excluded.accelerator,
             ended_at = NULL, last_seen = excluded.last_seen`,
        )
        .bind(
          String(session.kernelRunId),
          session.kernelId,
          session.title,
          kindOf(session.type),
          session.accelerator ?? null,
          Number.isFinite(started) ? started : now,
          now,
        ),
    );
  }
  statements.push(
    activeIds.length > 0
      ? db
          .prepare(
            `UPDATE runs SET ended_at = last_seen
             WHERE ended_at IS NULL AND source = 'live' AND run_id NOT IN (${placeholders(activeIds.length)})`,
          )
          .bind(...activeIds)
      : db.prepare(
          `UPDATE runs SET ended_at = last_seen WHERE ended_at IS NULL AND source = 'live'`,
        ),
  );

  // Leituras novas de CPU/RAM viram tempo creditado.
  for (const session of interactive) {
    const id = String(session.kernelRunId);
    const usage = live[id];
    if (!usage) continue;
    const sampleMs = Date.parse(usage.sampleTime);
    if (!Number.isFinite(sampleMs)) continue;
    const credit = creditSample(previous.get(id) ?? null, sampleMs, usage.cpuPct, usage.ramBytes);
    if (previous.get(id) == null || sampleMs > (previous.get(id) ?? 0)) {
      statements.push(
        db.prepare('UPDATE runs SET last_sample_at = ? WHERE run_id = ?').bind(sampleMs, id),
      );
    }
    if (!credit) continue;
    statements.push(
      ...sampleStatements(db, {
        t: sampleMs,
        runId: id,
        kind: 'interactive',
        title: session.title,
        seconds: credit.seconds,
        cpuCoreSeconds: credit.cpuCoreSeconds,
        ramByteSeconds: credit.ramByteSeconds,
        cpuPct: Math.min(100, usage.cpuPct / CPU_CORES),
        ramPct: Math.min(
          100,
          usage.ramLimitBytes > 0 ? (usage.ramBytes / usage.ramLimitBytes) * 100 : 0,
        ),
      }),
    );
  }

  // Credenciais: guarda as novas, apaga as vencidas e as de sessões que acabaram.
  for (const { runId, creds } of newCreds) {
    statements.push(
      db
        .prepare(
          `INSERT OR REPLACE INTO creds (run_id, id_token, session_id, project_id, expires_at)
           VALUES (?,?,?,?,?)`,
        )
        .bind(runId, creds.idToken, creds.sessionId, creds.projectId, creds.expiresAt),
    );
  }
  statements.push(
    interactiveIds.length > 0
      ? db
          .prepare(
            `DELETE FROM creds WHERE expires_at < ? OR run_id NOT IN (${placeholders(interactiveIds.length)})`,
          )
          .bind(now, ...interactiveIds)
      : db.prepare('DELETE FROM creds'),
  );

  // Retenção.
  statements.push(
    db.prepare('DELETE FROM samples WHERE t < ?').bind(now - cfg.retentionMs),
    db
      .prepare('DELETE FROM usage_daily WHERE day < ?')
      .bind(dayKeyAt(now - KEEP_RUN_DAYS * DAY_MS, 0)),
    db
      .prepare('DELETE FROM runs WHERE COALESCE(ended_at, last_seen) < ?')
      .bind(now - KEEP_RUN_DAYS * DAY_MS),
  );

  // Estado para o resumo.
  statements.push(
    db
      .prepare(
        `INSERT INTO meta (key, value) VALUES ('state', ?)
         ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
      )
      .bind(
        JSON.stringify({ quota, limits, sessions, live, collectedAt: new Date(now).toISOString() }),
      ),
    db.prepare(`DELETE FROM meta WHERE key = 'error'`),
  );
  await db.batch(statements);
}

export async function recordError(db: D1Database, message: string, now: number): Promise<void> {
  await db
    .prepare(
      `INSERT INTO meta (key, value) VALUES ('error', ?)
       ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
    )
    .bind(JSON.stringify({ message, at: new Date(now).toISOString() }))
    .run();
}

/**
 * Reconstrói o histórico de commits a partir de `ListKernelVersions` (tempo real do worker,
 * retroativo). Cada execução olha um grupo de notebooks e continua de onde parou.
 */
export async function backfill(db: D1Database, api: KaggleApi, cfg: Config): Promise<void> {
  const { now } = cfg;
  const kernels = await api.myKernels(100);
  if (kernels.length === 0) return;
  const cursorRow = await db
    .prepare(`SELECT value FROM meta WHERE key = 'backfill_cursor'`)
    .first<{ value: string }>();
  const start = (Number(cursorRow?.value ?? 0) || 0) % kernels.length;
  const size = Math.min(cfg.backfillBatch, kernels.length);
  const picked = Array.from({ length: size }, (_, i) => kernels[(start + i) % kernels.length]!);

  const lists = await Promise.all(
    picked.map((k) =>
      api
        .versions(k.id)
        .then((items) => items.map((v) => ({ ...v, title: k.title })))
        .catch(() => []),
    ),
  );
  const since = now - KEEP_RUN_DAYS * DAY_MS;
  const versions = lists.flat().filter((v) => v.startedAt >= since);

  const ids = [...new Set(versions.map((v) => v.kernelId))];
  let live: RunRecord[] = [];
  if (ids.length > 0) {
    const rows = await db
      .prepare(
        `SELECT run_id, kernel_id, title, kind, accelerator, started_at, ended_at FROM runs
         WHERE kind = 'batch' AND kernel_id IN (${placeholders(ids.length)})`,
      )
      .bind(...ids)
      .all<{
        run_id: string;
        kernel_id: number;
        title: string;
        kind: 'batch';
        accelerator: string | null;
        started_at: number;
        ended_at: number | null;
      }>();
    live = (rows.results ?? []).map((r) => ({
      runId: r.run_id,
      kernelId: r.kernel_id,
      title: r.title,
      kind: r.kind,
      ...(r.accelerator ? { accelerator: r.accelerator } : {}),
      startedAt: r.started_at,
      endedAt: r.ended_at,
    }));
  }

  const { upsert, deleteRunIds } = mergeCommitRuns(live, versions);
  // O acelerador do commit só é conhecido enquanto o coletor o vê rodando: preserva-o.
  const statements: D1PreparedStatement[] = [];
  for (const run of upsert) {
    const nearby = live.find(
      (r) => r.kernelId === run.kernelId && Math.abs(r.startedAt - run.startedAt) <= 120_000,
    );
    statements.push(
      db
        .prepare(
          `INSERT INTO runs (run_id, kernel_id, title, kind, accelerator, started_at, ended_at, last_seen, source)
           VALUES (?,?,?,?,?,?,?,?, 'versions')
           ON CONFLICT(run_id) DO UPDATE SET title = excluded.title, ended_at = excluded.ended_at,
             accelerator = COALESCE(runs.accelerator, excluded.accelerator)`,
        )
        .bind(
          run.runId,
          run.kernelId,
          run.title,
          run.kind,
          nearby?.accelerator ?? null,
          run.startedAt,
          run.endedAt,
          now,
        ),
    );
  }
  for (const id of deleteRunIds) {
    statements.push(db.prepare('DELETE FROM runs WHERE run_id = ?').bind(id));
  }
  statements.push(
    db
      .prepare(
        `INSERT INTO meta (key, value) VALUES ('backfill_cursor', ?)
         ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
      )
      .bind(String((start + size) % kernels.length)),
    db
      .prepare(
        `INSERT INTO meta (key, value) VALUES ('backfill_at', ?)
         ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
      )
      .bind(new Date(now).toISOString()),
  );
  await db.batch(statements);
}

export interface IngestBody {
  notebook?: unknown;
  run?: unknown;
  cpu_pct?: unknown;
  ram_bytes?: unknown;
  ram_limit_bytes?: unknown;
  cores?: unknown;
}

const num = (v: unknown): number | null =>
  typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : null;

/**
 * Leitura enviada pelo repórter dentro de um notebook em commit (única fonte de CPU/RAM de
 * commit). O horário vale o do servidor; o intervalo entre leituras é limitado.
 */
export async function ingest(
  db: D1Database,
  body: IngestBody,
  cfg: Config,
): Promise<{ ok: boolean; error?: string }> {
  const notebook = typeof body.notebook === 'string' ? body.notebook.trim().slice(0, 120) : '';
  const run = typeof body.run === 'string' ? body.run.trim().slice(0, 64) : '';
  const cpuPct = num(body.cpu_pct);
  const ramBytes = num(body.ram_bytes);
  if (!notebook || !run || cpuPct === null || ramBytes === null) {
    return { ok: false, error: 'campos obrigatórios: notebook, run, cpu_pct, ram_bytes' };
  }
  const cores = Math.max(1, Math.min(96, num(body.cores) ?? CPU_CORES));
  const ramLimit = num(body.ram_limit_bytes) || DEFAULT_RAM_LIMIT;
  const runId = `rep:${run}`;
  const previous = await db
    .prepare('SELECT MAX(t) AS t FROM samples WHERE run_id = ?')
    .bind(runId)
    .first<{ t: number | null }>();
  const credit = creditSample(previous?.t ?? null, cfg.now, cpuPct, ramBytes);
  if (!credit) {
    // Primeira leitura: grava um marcador sem consumo, para a próxima ter de onde partir.
    await db.batch(
      sampleStatements(db, {
        t: cfg.now,
        runId,
        kind: 'batch',
        title: notebook,
        seconds: 0,
        cpuCoreSeconds: 0,
        ramByteSeconds: 0,
        cpuPct: Math.min(100, cpuPct / cores),
        ramPct: Math.min(100, (ramBytes / ramLimit) * 100),
      }),
    );
    return { ok: true };
  }
  await db.batch(
    sampleStatements(db, {
      t: cfg.now,
      runId,
      kind: 'batch',
      title: notebook,
      seconds: credit.seconds,
      cpuCoreSeconds: credit.cpuCoreSeconds,
      ramByteSeconds: credit.ramByteSeconds,
      cpuPct: Math.min(100, cpuPct / cores),
      ramPct: Math.min(100, (ramBytes / ramLimit) * 100),
    }),
  );
  return { ok: true };
}
