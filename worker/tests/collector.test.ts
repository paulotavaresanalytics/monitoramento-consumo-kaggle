import { describe, expect, it } from 'vitest';
import { backfill, collect, ingest, type Config } from '../src/collect';
import worker, { type Env } from '../src/index';
import type { FirebaseCreds, KaggleApi, VersionItem } from '../src/kaggle';
import { buildSummary } from '../src/summary';
import type { ResourceUsage, SessionInfo } from '../../src/kaggle/types';
import { createDb, rawOf } from './d1-shim';

const GB = 1024 ** 3;
const T0 = Date.parse('2026-12-11T14:00:00Z');
const cfg = (now: number): Config => ({ now, retentionMs: 24 * 3_600_000, backfillBatch: 8 });

const usageAt = (ms: number, cpuPct: number, ramGb: number): ResourceUsage => ({
  cpuPct,
  ramBytes: ramGb * GB,
  ramLimitBytes: 30 * GB,
  diskBytes: 0,
  gpuPct: 0,
  gpuMemoryBytes: 0,
  gpuMemoryLimitBytes: 0,
  gpus: [],
  sampleTime: new Date(ms).toISOString(),
  executionStartTime: new Date(T0).toISOString(),
  maxExecutionSeconds: 43200,
  idleTimeoutTime: '',
});

const session = (over: Partial<SessionInfo> & Pick<SessionInfo, 'kernelRunId'>): SessionInfo => ({
  kernelId: 10,
  type: 'INTERACTIVE',
  title: 'nb interativo',
  dateCreated: new Date(T0).toISOString(),
  ...over,
});

interface Fake extends KaggleApi {
  state: {
    sessions: SessionInfo[];
    usage: ResourceUsage | null;
    versions: VersionItem[];
    signins: number;
  };
}

function fakeApi(): Fake {
  const state: Fake['state'] = { sessions: [], usage: null, versions: [], signins: 0 };
  return {
    state,
    quota: async () => ({
      refreshAt: '2026-12-12T00:00:00Z',
      gpu: { totalSeconds: 108000, usedSeconds: 0, reservedSeconds: 0, remainingSeconds: 108000 },
      tpu: { totalSeconds: 72000, usedSeconds: 0, reservedSeconds: 0, remainingSeconds: 72000 },
    }),
    sessions: async () => ({
      sessions: state.sessions,
      limits: {
        gpuInteractive: 1,
        gpuBatch: 2,
        cpuInteractive: 5,
        cpuBatch: 5,
        tpuInteractive: 1,
        tpuBatch: 1,
      },
    }),
    signIn: async (): Promise<FirebaseCreds> => {
      state.signins += 1;
      return { idToken: 't', sessionId: 's', projectId: 'p', expiresAt: Date.now() + 3_000_000 };
    },
    readUsage: async () => state.usage,
    myKernels: async () => [{ id: 20, title: 'elf-r14-s01' }],
    versions: async () => state.versions,
  };
}

describe('coleta', () => {
  it('credita CPU e RAM da sessão interativa e reaproveita o login', async () => {
    const db = createDb();
    const api = fakeApi();
    api.state.sessions = [session({ kernelRunId: 1 })];
    for (const [i, cpu] of [200, 200, 400].entries()) {
      api.state.usage = usageAt(T0 + i * 60_000, cpu, 10);
      await collect(db, api, cfg(T0 + i * 60_000 + 2000));
    }
    const summary = await buildSummary(db, T0 + 3 * 60_000, 24);
    const g = summary.windows.h24.interactive;
    // 1ª leitura só marca o início; 60 s x 2 núcleos + 60 s x 4 núcleos
    expect(g.cpuCoreSeconds).toBe(120 + 240);
    expect(g.ramByteSeconds).toBe(10 * GB * 120);
    expect(g.measuredSeconds).toBe(120);
    expect(api.state.signins).toBe(1);
    expect(summary.windows.week.interactive.cpuCoreSeconds).toBe(360);
    expect(summary.series.length).toBeGreaterThan(0);
  });

  it('commit entra só com tempo e acelerador, separado das interativas', async () => {
    const db = createDb();
    const api = fakeApi();
    api.state.sessions = [
      session({ kernelRunId: 1 }),
      session({
        kernelRunId: 2,
        kernelId: 20,
        type: 'BATCH',
        title: 'elf-r14-s01',
        accelerator: 'NVIDIA_TESLA_T4',
      }),
    ];
    api.state.usage = usageAt(T0, 100, 5);
    await collect(db, api, cfg(T0 + 60_000));
    const summary = await buildSummary(db, T0 + 3_600_000, 24);
    expect(summary.windows.h24.batch.wallSeconds).toBe(3600);
    expect(summary.windows.h24.batch.gpuSeconds).toBe(3600);
    expect(summary.windows.h24.batch.measuredSeconds).toBe(0);
    expect(summary.windows.h24.interactive.gpuSeconds).toBe(0);
  });

  it('fecha a execução que sumiu da lista e apaga o login', async () => {
    const db = createDb();
    const api = fakeApi();
    api.state.sessions = [session({ kernelRunId: 1 })];
    api.state.usage = usageAt(T0, 100, 5);
    await collect(db, api, cfg(T0 + 1000));
    api.state.sessions = [];
    await collect(db, api, cfg(T0 + 61_000));
    const row = rawOf(db).prepare('SELECT ended_at, last_seen FROM runs').get() as {
      ended_at: number;
      last_seen: number;
    };
    expect(row.ended_at).toBe(row.last_seen);
    expect(rawOf(db).prepare('SELECT COUNT(*) AS n FROM creds').get()).toEqual({ n: 0 });
  });

  it('apaga leituras além da retenção e mantém o total do dia', async () => {
    const db = createDb();
    const api = fakeApi();
    api.state.sessions = [session({ kernelRunId: 1 })];
    for (const i of [0, 1]) {
      api.state.usage = usageAt(T0 + i * 60_000, 100, 1);
      await collect(db, api, cfg(T0 + i * 60_000));
    }
    expect(rawOf(db).prepare('SELECT COUNT(*) AS n FROM samples').get()).toEqual({ n: 1 });
    api.state.sessions = [];
    await collect(db, api, cfg(T0 + 25 * 3_600_000));
    expect(rawOf(db).prepare('SELECT COUNT(*) AS n FROM samples').get()).toEqual({ n: 0 });
    expect(rawOf(db).prepare('SELECT COUNT(*) AS n FROM usage_daily').get()).toEqual({ n: 1 });
  });
});

describe('backfill de commits', () => {
  it('traz commits antigos (retroativo), troca o registro ao vivo e é idempotente', async () => {
    const db = createDb();
    const api = fakeApi();
    api.state.sessions = [
      session({
        kernelRunId: 7,
        kernelId: 20,
        type: 'BATCH',
        title: 'elf-r14-s01',
        accelerator: 'TPU_V5E_8',
        dateCreated: new Date(T0 + 2000).toISOString(),
      }),
    ];
    await collect(db, api, cfg(T0 + 60_000));
    api.state.sessions = [];
    await collect(db, api, cfg(T0 + 120_000));
    api.state.versions = [
      { kernelId: 20, startedAt: T0, uptimeSeconds: 1800 },
      { kernelId: 20, startedAt: T0 - 3 * 86_400_000, uptimeSeconds: 7200 },
    ];
    await backfill(db, api, cfg(T0 + 3_600_000));
    await backfill(db, api, cfg(T0 + 3_600_000));
    expect(rawOf(db).prepare('SELECT COUNT(*) AS n FROM runs').get()).toEqual({ n: 2 });
    const summary = await buildSummary(db, T0 + 3_600_000, 24);
    expect(summary.windows.h24.batch.wallSeconds).toBe(1800);
    expect(summary.windows.h24.batch.tpuSeconds).toBe(1800);
    expect(summary.windows.week.batch.wallSeconds).toBe(1800 + 7200);
    expect(summary.backfillAt).toBeTruthy();
  });
});

describe('repórter do notebook', () => {
  it('dá CPU/RAM medidos ao commit', async () => {
    const db = createDb();
    const first = await ingest(
      db,
      { notebook: 'elf-r14-s01', run: 'abc', cpu_pct: 400, ram_bytes: 10 * GB },
      cfg(T0),
    );
    expect(first.ok).toBe(true);
    await ingest(
      db,
      { notebook: 'elf-r14-s01', run: 'abc', cpu_pct: 400, ram_bytes: 10 * GB },
      cfg(T0 + 30_000),
    );
    const summary = await buildSummary(db, T0 + 60_000, 24);
    expect(summary.windows.h24.batch.cpuCoreSeconds).toBe(30 * 4);
    expect(summary.windows.h24.batch.measuredSeconds).toBe(30);
  });

  it('recusa corpo incompleto', async () => {
    const result = await ingest(createDb(), { notebook: 'x' }, cfg(T0));
    expect(result.ok).toBe(false);
  });
});

describe('rotas', () => {
  const env = (db: D1Database): Env => ({
    DB: db,
    KAGGLE_COOKIE: 'XSRF-TOKEN=a',
    READ_TOKEN: 'segredo',
    INGEST_TOKEN: 'i',
  });

  it('exige o token para ler o resumo', async () => {
    const db = createDb();
    const denied = await worker.fetch(new Request('https://x.dev/api/summary'), env(db));
    expect(denied.status).toBe(401);
    const ok = await worker.fetch(
      new Request('https://x.dev/api/summary', { headers: { authorization: 'Bearer segredo' } }),
      env(db),
    );
    expect(ok.status).toBe(200);
    expect(((await ok.json()) as { version: number }).version).toBe(1);
  });

  it('responde ao preflight do CORS', async () => {
    const res = await worker.fetch(
      new Request('https://x.dev/api/summary', { method: 'OPTIONS' }),
      env(createDb()),
    );
    expect(res.status).toBe(204);
    expect(res.headers.get('access-control-allow-origin')).toBe('*');
  });
});
