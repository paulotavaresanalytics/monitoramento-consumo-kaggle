import { describe, expect, it } from 'vitest';
import type { Ledger } from '../src/kaggle/ledger';
import type { LocalRun, LocalSample } from '../src/kaggle/local-summary';
import {
  archiveFileName,
  decideGuard,
  splitForArchive,
  type LocalData,
} from '../src/storage/archive';
import {
  DriveAuthError,
  ensureFolder,
  FOLDER_NAME,
  saveToDrive,
  type DriveDeps,
} from '../src/storage/drive';
import { EMPTY_DRIVE, guardStorage, type DriveState, type GuardIo } from '../src/storage/guard';

const DAY = 86_400_000;
const NOW = Date.parse('2026-12-15T12:00:00Z');
const day = (offset: number) => new Date(NOW - offset * DAY).toISOString().slice(0, 10);
const totals = { wallSeconds: 100, cpuCoreSeconds: 50, ramByteSeconds: 1e9 };

const ledger = (): Ledger => ({
  '7': {
    title: 'nb',
    ramLimitBytes: 1,
    runs: {
      old: {
        ...totals,
        startedAt: new Date(NOW - 20 * DAY).toISOString(),
        lastT: new Date(NOW - 20 * DAY).toISOString(),
      },
      fresh: {
        ...totals,
        startedAt: new Date(NOW - DAY).toISOString(),
        lastT: new Date(NOW - DAY).toISOString(),
      },
    },
    days: { [day(20)]: totals, [day(10)]: totals, [day(1)]: totals },
  },
});
const sample = (t: number): LocalSample => ({
  t,
  runId: '1',
  kind: 'interactive',
  title: 'nb',
  dt: 10,
  cpuCoreSeconds: 1,
  ramByteSeconds: 1,
  cpuPct: 1,
  ramPct: 1,
});
const run = (id: string, endedAt: number | null): LocalRun => ({
  runId: id,
  kernelId: 7,
  title: 'nb',
  kind: 'interactive',
  startedAt: NOW - 30 * DAY,
  endedAt,
  lastSeen: NOW,
});
const data = (): LocalData => ({
  ledger: ledger(),
  localRuns: { a: run('a', NOW - 20 * DAY), b: run('b', null) },
  localSamples: [sample(NOW - 10 * 3_600_000), sample(NOW - 60_000)],
  history: {
    '1': [
      { t: new Date(NOW - 10 * 3_600_000).toISOString(), cpuPct: 1, ramPct: 1 },
      { t: new Date(NOW).toISOString(), cpuPct: 2, ramPct: 2 },
    ],
  },
});

describe('splitForArchive', () => {
  it('manda o antigo para o arquivo e deixa a semana da cota no Chrome', () => {
    const { archive, remaining } = splitForArchive(data(), NOW, 1);
    expect(Object.keys(archive!.ledger['7']!.days).sort()).toEqual([day(20), day(10)].sort());
    expect(Object.keys(remaining.ledger['7']!.days)).toEqual([day(1)]);
    expect(Object.keys(archive!.ledger['7']!.runs)).toEqual(['old']);
    expect(archive!.runs.map((r) => r.runId)).toEqual(['a']);
    expect(Object.keys(remaining.localRuns)).toEqual(['b']);
    expect(archive!.samples).toHaveLength(1);
    expect(remaining.localSamples).toHaveLength(1);
    expect(archive!.history['1']).toHaveLength(1);
    expect(archive!.from).toBe(day(20));
    expect(archive!.to).toBe(day(10));
    expect(archiveFileName(archive!)).toMatch(
      /^consumo-\d{4}-\d{2}-\d{2}_a_\d{4}-\d{2}-\d{2}-.*\.json$/,
    );
  });
  it('sem nada antigo não gera arquivo', () => {
    const { archive } = splitForArchive(
      { ledger: {}, localRuns: {}, localSamples: [sample(NOW)], history: {} },
      NOW,
      1,
    );
    expect(archive).toBeNull();
  });
  it('o nível 2 corta mais fundo', () => {
    const l1 = splitForArchive(data(), NOW, 1).remaining.ledger['7']!.days;
    const l2 = splitForArchive(data(), NOW, 2).remaining.ledger['7']!.days;
    expect(Object.keys(l2).length).toBeLessThanOrEqual(Object.keys(l1).length);
  });
});

describe('decideGuard', () => {
  it('decide por limite e pela disponibilidade do Drive', () => {
    expect(decideGuard(50, 100, 80, true)).toBe('none');
    expect(decideGuard(85, 100, 80, true)).toBe('archive');
    expect(decideGuard(85, 100, 80, false)).toBe('none');
    expect(decideGuard(96, 100, 80, false)).toBe('trim');
  });
});

/** Drive de mentira: guarda pastas e arquivos em memória. */
function fakeDrive(
  options: { token?: string | null; folders?: { id: string; trashed?: boolean }[] } = {},
) {
  const calls: { url: string; method: string; body?: string }[] = [];
  const files: { name: string; body: string }[] = [];
  const folders = options.folders ? [...options.folders] : [];
  let revoked = 0;
  let first401 = false;
  const deps: DriveDeps = {
    getToken: async () => (options.token === undefined ? 'tok' : options.token),
    removeToken: async () => {
      revoked++;
    },
    fetch: async (input, init) => {
      const url = String(input);
      const method = init?.method ?? 'GET';
      calls.push({ url, method, ...(typeof init?.body === 'string' ? { body: init.body } : {}) });
      if (first401) {
        first401 = false;
        return new Response('', { status: 401 });
      }
      const json = (v: unknown) => new Response(JSON.stringify(v), { status: 200 });
      if (url.includes('/upload/')) {
        files.push({
          name: /"name":"([^"]+)"/.exec(String(init?.body))?.[1] ?? '',
          body: String(init?.body),
        });
        return json({ id: `file${files.length}` });
      }
      if (method === 'POST') {
        folders.push({ id: 'new-folder' });
        return json({ id: 'new-folder' });
      }
      const byId = /files\/([^?]+)\?fields=id,trashed/.exec(url);
      if (byId) {
        const f = folders.find((x) => x.id === decodeURIComponent(byId[1]!));
        return f ? json(f) : new Response('', { status: 404 });
      }
      return json({
        files: folders
          .filter((f) => !f.trashed)
          .slice(0, 1)
          .map((f) => ({ id: f.id })),
      });
    },
  };
  return { deps, calls, files, folders, revoked: () => revoked, force401: () => (first401 = true) };
}

describe('Drive', () => {
  it('cria a pasta com o nome pedido quando não existe', async () => {
    const d = fakeDrive();
    const id = await ensureFolder(d.deps, false);
    expect(id).toBe('new-folder');
    const created = d.calls.find((c) => c.method === 'POST')!;
    expect(JSON.parse(created.body!).name).toBe(FOLDER_NAME);
    expect(FOLDER_NAME).toBe('App de Consumo - Kaggle');
  });
  it('reaproveita a pasta existente e a do cache; recria se foi apagada', async () => {
    const found = fakeDrive({ folders: [{ id: 'abc' }] });
    expect(await ensureFolder(found.deps, false)).toBe('abc');
    expect(found.calls.some((c) => c.method === 'POST')).toBe(false);
    const cached = fakeDrive({ folders: [{ id: 'abc' }] });
    expect(await ensureFolder(cached.deps, false, 'abc')).toBe('abc');
    const gone = fakeDrive();
    expect(await ensureFolder(gone.deps, false, 'sumiu')).toBe('new-folder');
  });
  it('envia o JSON para dentro da pasta', async () => {
    const d = fakeDrive({ folders: [{ id: 'abc' }] });
    const result = await saveToDrive(d.deps, false, 'consumo.json', { a: 1 }, 'abc');
    expect(result).toMatchObject({ folderId: 'abc', fileId: 'file1' });
    expect(d.files[0]!.body).toContain('"parents":["abc"]');
    expect(d.files[0]!.body).toContain('{"a":1}');
  });
  it('sem token lança erro de permissão; 401 limpa o token e tenta de novo', async () => {
    await expect(ensureFolder(fakeDrive({ token: null }).deps, false)).rejects.toBeInstanceOf(
      DriveAuthError,
    );
    const d = fakeDrive({ folders: [{ id: 'abc' }] });
    d.force401();
    expect(await ensureFolder(d.deps, false)).toBe('abc');
    expect(d.revoked()).toBe(1);
  });
});

function memoryIo(initial: LocalData, usedPercents: number[]) {
  let current = initial;
  let state: DriveState = { ...EMPTY_DRIVE };
  let reads = 0;
  const io: GuardIo = {
    usage: async () => {
      const percent = usedPercents[Math.min(reads++, usedPercents.length - 1)]!;
      return { usedBytes: percent, quotaBytes: 100, percent };
    },
    read: async () => current,
    write: async (d) => {
      current = d;
    },
    loadState: async () => state,
    saveState: async (s) => {
      state = s;
    },
  };
  return {
    io,
    get data() {
      return current;
    },
    get state() {
      return state;
    },
  };
}
const OPTS = { limitPercent: 80, driveBackup: true, interactive: false, now: NOW };

describe('guardStorage', () => {
  it('abaixo do limite não faz nada', async () => {
    const m = memoryIo(data(), [10]);
    expect((await guardStorage(m.io, fakeDrive().deps, OPTS)).kind).toBe('ok');
    expect(m.data.ledger['7']!.days[day(20)]).toBeDefined();
  });
  it('acima do limite sem permissão marca needsAuth e não apaga nada', async () => {
    const m = memoryIo(data(), [85]);
    const out = await guardStorage(m.io, fakeDrive({ token: null }).deps, OPTS);
    expect(out.kind).toBe('needs-auth');
    expect(m.state.needsAuth).toBe(true);
    expect(m.data.ledger['7']!.days[day(20)]).toBeDefined();
  });
  it('acima do limite com permissão envia ao Drive e só então tira do Chrome', async () => {
    const m = memoryIo(data(), [85, 40]);
    const d = fakeDrive();
    const out = await guardStorage(m.io, d.deps, OPTS);
    expect(out.kind).toBe('archived');
    expect(d.files).toHaveLength(1);
    expect(m.data.ledger['7']!.days[day(20)]).toBeUndefined();
    expect(m.state).toMatchObject({ files: 1, needsAuth: false, folderId: 'new-folder' });
  });
  it('se o envio falha, nada sai do Chrome', async () => {
    const m = memoryIo(data(), [85, 40]);
    const d = fakeDrive();
    const original = d.deps.fetch;
    d.deps.fetch = async (input, init) =>
      String(input).includes('/upload/')
        ? new Response('boom', { status: 500 })
        : original(input, init);
    const out = await guardStorage(m.io, d.deps, OPTS);
    expect(out.kind).toBe('failed');
    expect(m.data.ledger['7']!.days[day(20)]).toBeDefined();
  });
  it('sem Drive e quase lotado apara o mais antigo', async () => {
    const m = memoryIo(data(), [97, 50]);
    const out = await guardStorage(m.io, fakeDrive({ token: null }).deps, OPTS);
    expect(out.kind).toBe('trimmed');
  });
  it('clique do usuário arquiva mesmo abaixo do limite', async () => {
    const m = memoryIo(data(), [10, 5]);
    const out = await guardStorage(m.io, fakeDrive().deps, { ...OPTS, interactive: true });
    expect(out.kind).toBe('archived');
  });
});
