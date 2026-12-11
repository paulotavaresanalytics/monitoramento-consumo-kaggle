import { describe, expect, it } from 'vitest';
import {
  appendSamples,
  applyCommitVersions,
  buildLocalSummary,
  updateLocalRuns,
  type LocalSample,
} from '../src/kaggle/local-summary';

const H = 3_600_000;
const T0 = Date.parse('2026-12-11T12:00:00Z');
const sess = (id: number, type: 'INTERACTIVE' | 'BATCH', over = {}) => ({
  kernelId: 7,
  kernelRunId: id,
  title: 'nb',
  type,
  dateCreated: new Date(T0).toISOString(),
  ...over,
});

describe('updateLocalRuns', () => {
  it('abre, mantém e fecha execuções', () => {
    let runs = updateLocalRuns({}, [sess(1, 'BATCH', { accelerator: 'TPU_V5E_8' })], T0 + 1000);
    expect(runs['1']).toMatchObject({ kind: 'batch', endedAt: null, accelerator: 'TPU_V5E_8' });
    runs = updateLocalRuns(runs, [], T0 + 15 * 60_000);
    expect(runs['1']?.endedAt).toBe(T0 + 1000);
  });
  it('apaga o que passou de 14 dias', () => {
    const runs = updateLocalRuns({}, [sess(1, 'BATCH')], T0);
    const later = updateLocalRuns(runs, [], T0 + 20 * 86_400_000);
    expect(later['1']).toBeUndefined();
  });
});

describe('applyCommitVersions', () => {
  it('troca o registro ao vivo pelo do histórico e mantém o acelerador', () => {
    let runs = updateLocalRuns({}, [sess(1, 'BATCH', { accelerator: 'NVIDIA_TESLA_T4' })], T0);
    runs = updateLocalRuns(runs, [], T0 + 60_000);
    runs = applyCommitVersions(
      runs,
      [{ kernelId: 7, title: 'nb', startedAt: T0 + 500, uptimeSeconds: 1800 }],
      T0 + H,
    );
    expect(Object.keys(runs)).toEqual([`v:7:${T0 + 500}`]);
    expect(runs[`v:7:${T0 + 500}`]).toMatchObject({
      accelerator: 'NVIDIA_TESLA_T4',
      endedAt: T0 + 500 + 1_800_000,
    });
  });
});

describe('appendSamples', () => {
  const sample = (t: number, dt: number, cpu: number): LocalSample => ({
    t,
    runId: '1',
    kind: 'interactive',
    title: 'nb',
    dt,
    cpuCoreSeconds: cpu * dt,
    ramByteSeconds: 0,
    cpuPct: cpu * 25,
    ramPct: 10,
  });
  it('junta leituras do mesmo minuto e descarta além da retenção', () => {
    let rows = appendSamples(
      [],
      [sample(T0, 10, 2), sample(T0 + 20_000, 10, 4)],
      T0 + 60_000,
      24 * H,
    );
    expect(rows).toHaveLength(1);
    expect(rows[0]?.dt).toBe(20);
    expect(rows[0]?.cpuCoreSeconds).toBe(60);
    rows = appendSamples(rows, [], T0 + 25 * H, 24 * H);
    expect(rows).toHaveLength(0);
  });
});

describe('buildLocalSummary', () => {
  it('separa interativas e commits, com CPU/RAM medidos só nas interativas', () => {
    let runs = updateLocalRuns(
      {},
      [sess(1, 'INTERACTIVE'), sess(2, 'BATCH', { kernelId: 8, title: 'cm' })],
      T0,
    );
    runs = updateLocalRuns(
      runs,
      [sess(1, 'INTERACTIVE'), sess(2, 'BATCH', { kernelId: 8, title: 'cm' })],
      T0 + 2 * H,
    );
    const samples: LocalSample[] = [
      {
        t: T0 + H,
        runId: '1',
        kind: 'interactive',
        title: 'nb',
        dt: 600,
        cpuCoreSeconds: 1200,
        ramByteSeconds: 6e12,
        cpuPct: 50,
        ramPct: 20,
      },
    ];
    const summary = buildLocalSummary({
      runs,
      samples,
      ledger: {},
      sessions: [],
      usage: {},
      now: T0 + 2 * H,
      retentionHours: 24,
      pollSeconds: 900,
    });
    expect(summary.mode).toBe('local');
    expect(summary.windows.h24.interactive.cpuCoreSeconds).toBe(1200);
    expect(summary.windows.h24.interactive.wallSeconds).toBe(7200);
    expect(summary.windows.h24.batch.wallSeconds).toBe(7200);
    expect(summary.windows.h24.batch.measuredSeconds).toBe(0);
    expect(summary.series).toHaveLength(1);
    expect(summary.history?.map((h) => h.title).sort()).toEqual(['cm', 'nb']);
  });
});
