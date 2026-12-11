import { fetchCollectorSummary } from '../collector/client';
import type { CollectorSummary } from '../kaggle/aggregate';
import { fetchCommitRuns, fetchMyKernels, fetchQuota, fetchSessions } from '../kaggle/api';
import { DEFAULT_IDLE, evaluateIdle, idleMessage } from '../kaggle/alerts';
import { creditSample, type CommitVersion } from '../kaggle/aggregate';
import { checkHealth } from '../kaggle/health';
import {
  appendSamples,
  applyCommitVersions,
  buildLocalSummary,
  updateLocalRuns,
  type LocalSample,
} from '../kaggle/local-summary';
import { toSnapshotError } from '../kaggle/client';
import { fetchResourceUsage, forgetCredentialsExcept } from '../kaggle/firebase';
import { updateHistory } from '../kaggle/history';
import { updateLedger } from '../kaggle/ledger';
import type { CommitRun, ResourceUsage, Snapshot } from '../kaggle/types';
import { estimateWeeklyCpu, updateInteractiveLog, weekWindow } from '../kaggle/weekly-cpu';
import { getSettings, getStored, setStored } from '../shared/storage';
import { updateBadge } from './badge';
import { notify, syncReminderAlarms } from './notify';

const COMMIT_CACHE_MS = 15 * 60 * 1000;
const MAX_NOTEBOOKS = 40;
const CONCURRENCY = 4;

let inFlight: Promise<Snapshot> | null = null;

/** Atualiza tudo e grava o resultado. Chamadas simultâneas compartilham a mesma execução. */
export function refresh(): Promise<Snapshot> {
  inFlight ??= run().finally(() => {
    inFlight = null;
  });
  return inFlight;
}

async function mapLimit<T, R>(
  items: T[],
  limit: number,
  fn: (item: T) => Promise<R>,
): Promise<R[]> {
  const results: R[] = new Array(items.length);
  let next = 0;
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length) {
      const index = next++;
      results[index] = await fn(items[index] as T);
    }
  });
  await Promise.all(workers);
  return results;
}

async function loadCommitRuns(now: Date): Promise<CommitRun[]> {
  const cache = await getStored('commitCache');
  if (cache && now.getTime() - new Date(cache.computedAt).getTime() < COMMIT_CACHE_MS) {
    return cache.runs;
  }
  const kernels = (await fetchMyKernels()).slice(0, MAX_NOTEBOOKS);
  const lists = await mapLimit(kernels, CONCURRENCY, (k) =>
    fetchCommitRuns(k.id, k.title).catch(() => []),
  );
  const runs = lists.flat();
  await setStored('commitCache', { computedAt: now.toISOString(), runs });
  return runs;
}

/** Lê o coletor (se configurado) e guarda o resultado; nunca lança. */
async function loadCollector(
  settings: Awaited<ReturnType<typeof getSettings>>,
  now: Date,
): Promise<CollectorSummary | null> {
  if (!settings.collectorUrl) return null;
  try {
    const summary = await fetchCollectorSummary(settings.collectorUrl, settings.collectorToken);
    await setStored('collector', summary);
    await setStored('collectorStatus', { ok: true, at: now.toISOString() });
    return summary;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    console.error('[kaggle-monitor] coletor:', message);
    await setStored('collectorStatus', { ok: false, at: now.toISOString(), error: message });
    return (await getStored('collector')) ?? null;
  }
}

const RETENTION_MS = 24 * 3_600_000;

/** Modo local: monta o resumo dentro da extensão e dispara os alertas de sessão parada. */
async function updateLocal(
  settings: Awaited<ReturnType<typeof getSettings>>,
  now: Date,
  data: {
    quota: Snapshot['quota'];
    limits: Snapshot['limits'];
    sessions: NonNullable<Snapshot['sessions']>;
    usage: Record<string, ResourceUsage | null>;
    commits: CommitRun[] | null;
  },
): Promise<void> {
  const nowMs = now.getTime();
  const maxGap = Math.max(150, settings.pollMinutes * 60 * 1.5);

  let runs = updateLocalRuns((await getStored('localRuns')) ?? {}, data.sessions, nowMs);
  if (data.commits) {
    const versions: CommitVersion[] = data.commits.map((c) => ({
      kernelId: c.kernelId,
      title: c.title ?? `notebook ${c.kernelId}`,
      startedAt: Date.parse(c.startedAt),
      uptimeSeconds: c.workerUptimeSeconds,
    }));
    runs = applyCommitVersions(
      runs,
      versions.filter((v) => Number.isFinite(v.startedAt)),
      nowMs,
    );
  }

  // Cada leitura vira consumo (núcleo-segundo e byte-segundo) pelo tempo desde a leitura anterior.
  const added: LocalSample[] = [];
  for (const session of data.sessions) {
    if (session.type !== 'INTERACTIVE') continue;
    const id = String(session.kernelRunId);
    const usage = data.usage[id];
    const run = runs[id];
    if (!usage || !run) continue;
    const sampleAt = Date.parse(usage.sampleTime);
    const at = Number.isFinite(sampleAt) ? sampleAt : nowMs;
    const prev = run.lastSampleAt ?? null;
    const credit = creditSample(prev, at, usage.cpuPct, usage.ramBytes, maxGap);
    run.lastSampleAt = at;
    if (!credit || credit.seconds <= 0) continue;
    added.push({
      t: at,
      runId: id,
      kind: 'interactive',
      title: session.title,
      dt: credit.seconds,
      cpuCoreSeconds: credit.cpuCoreSeconds,
      ramByteSeconds: credit.ramByteSeconds,
      cpuPct: Math.min(100, usage.cpuPct / 4),
      ramPct: usage.ramLimitBytes > 0 ? (usage.ramBytes / usage.ramLimitBytes) * 100 : 0,
    });
  }
  const samples = appendSamples(
    (await getStored('localSamples')) ?? [],
    added,
    nowMs,
    RETENTION_MS,
  );
  await setStored('localRuns', runs);
  await setStored('localSamples', samples);
  await setStored(
    'localSummary',
    buildLocalSummary({
      runs,
      samples,
      ledger: (await getStored('ledger')) ?? {},
      ...(data.quota ? { quota: data.quota } : {}),
      ...(data.limits ? { limits: data.limits } : {}),
      sessions: data.sessions,
      usage: data.usage,
      now: nowMs,
      retentionHours: 24,
      pollSeconds: Math.round(settings.pollMinutes * 60),
    }),
  );

  await setStored('health', checkHealth(data.quota, data.limits));

  if (settings.idleAlert) {
    const { state, alerts } = evaluateIdle(
      (await getStored('idleState')) ?? {},
      data.sessions,
      data.usage,
      nowMs,
      {
        ...DEFAULT_IDLE,
        idleMinutes: settings.idleMinutes,
        cpuPercentBelow: settings.idleCpuPercent,
      },
    );
    await setStored('idleState', state);
    for (const alert of alerts) {
      await notify(`kaggle-idle-${alert.runId}`, 'Sessão do Kaggle parada', idleMessage(alert));
    }
  }
  if (data.quota?.refreshAt) await syncReminderAlarms(data.quota.refreshAt, settings);
}

async function run(): Promise<Snapshot> {
  const now = new Date();
  const settings = await getSettings();
  const previous = await getStored('snapshot');
  const collectorPromise = loadCollector(settings, now);

  try {
    const [quota, { sessions, limits }] = await Promise.all([fetchQuota(), fetchSessions()]);
    const interactive = sessions.filter((s) => s.type === 'INTERACTIVE');

    const usage: Record<string, ResourceUsage | null> = {};
    if (settings.liveUsage) {
      await Promise.all(
        interactive.map(async (s) => {
          usage[String(s.kernelRunId)] = await fetchResourceUsage(s.kernelRunId).catch(() => null);
        }),
      );
    }
    await setStored('history', updateHistory((await getStored('history')) ?? {}, usage));
    await setStored(
      'ledger',
      updateLedger((await getStored('ledger')) ?? {}, sessions, usage, now),
    );
    await forgetCredentialsExcept(settings.liveUsage ? interactive.map((s) => s.kernelRunId) : []);

    const window = weekWindow(quota.refreshAt);
    const log = updateInteractiveLog(
      (await getStored('interactiveLog')) ?? {},
      interactive,
      now,
      window?.start ?? new Date(now.getTime() - 7 * 24 * 3600 * 1000),
    );
    await setStored('interactiveLog', log);

    let weeklyCpu = previous?.weeklyCpu;
    const commits =
      settings.weeklyCpu || !settings.collectorUrl
        ? await loadCommitRuns(now).catch(() => null)
        : null;
    if (!settings.collectorUrl) {
      await updateLocal(settings, now, { quota, limits, sessions, usage, commits }).catch((e) =>
        console.error('[kaggle-monitor] modo local:', e),
      );
    }
    if (settings.weeklyCpu) {
      if (commits) {
        weeklyCpu =
          estimateWeeklyCpu(commits, Object.values(log), quota.refreshAt, now) ?? undefined;
      }
    } else {
      weeklyCpu = undefined;
    }

    await collectorPromise;
    const snapshot: Snapshot = {
      updatedAt: now.toISOString(),
      quota,
      limits,
      sessions,
      usage,
      ...(weeklyCpu ? { weeklyCpu } : {}),
    };
    await setStored('snapshot', snapshot);
    await updateBadge(snapshot);
    console.info(
      `[kaggle-monitor] atualizado: ${sessions.length} sessão(ões), GPU restante ${Math.round(quota.gpu.remainingSeconds / 60)}min, TPU restante ${Math.round(quota.tpu.remainingSeconds / 60)}min`,
    );
    return snapshot;
  } catch (error) {
    console.error('[kaggle-monitor] falha ao atualizar:', error);
    // Sem login do Kaggle neste Chrome, o coletor ainda mostra cota e sessões.
    const collector = await collectorPromise;
    if (collector?.quota) {
      const fallback: Snapshot = {
        updatedAt: collector.collectedAt ?? collector.generatedAt,
        quota: collector.quota,
        ...(collector.limits ? { limits: collector.limits } : {}),
        sessions: collector.sessions,
        usage: collector.live,
        ...(previous?.weeklyCpu ? { weeklyCpu: previous.weeklyCpu } : {}),
      };
      await setStored('snapshot', fallback);
      await updateBadge(fallback);
      return fallback;
    }
    const snapshot: Snapshot = {
      sessions: previous?.sessions ?? [],
      usage: previous?.usage ?? {},
      ...(previous?.quota ? { quota: previous.quota } : {}),
      ...(previous?.limits ? { limits: previous.limits } : {}),
      ...(previous?.weeklyCpu ? { weeklyCpu: previous.weeklyCpu } : {}),
      updatedAt: previous?.updatedAt ?? now.toISOString(),
      error: toSnapshotError(error),
    };
    await setStored('snapshot', snapshot);
    await updateBadge(snapshot);
    return snapshot;
  }
}
