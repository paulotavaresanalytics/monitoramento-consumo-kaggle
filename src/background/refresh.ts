import { fetchCollectorSummary } from '../collector/client';
import type { CollectorSummary } from '../kaggle/aggregate';
import { fetchCommitRuns, fetchMyKernelIds, fetchQuota, fetchSessions } from '../kaggle/api';
import { toSnapshotError } from '../kaggle/client';
import { fetchResourceUsage, forgetCredentialsExcept } from '../kaggle/firebase';
import { updateHistory } from '../kaggle/history';
import { updateLedger } from '../kaggle/ledger';
import type { CommitRun, ResourceUsage, Snapshot } from '../kaggle/types';
import { estimateWeeklyCpu, updateInteractiveLog, weekWindow } from '../kaggle/weekly-cpu';
import { getSettings, getStored, setStored } from '../shared/storage';
import { updateBadge } from './badge';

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
  const ids = (await fetchMyKernelIds()).slice(0, MAX_NOTEBOOKS);
  const lists = await mapLimit(ids, CONCURRENCY, (id) => fetchCommitRuns(id).catch(() => []));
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
    if (settings.weeklyCpu) {
      const commits = await loadCommitRuns(now).catch(() => null);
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
