import { describe, expect, it } from 'vitest';
import { MAX_GAP_SECONDS, summarizeWeek, updateLedger, type Ledger } from '../src/kaggle/ledger';
import type { ResourceUsage } from '../src/kaggle/types';

const GB = 1024 ** 3;
const session = (kernelRunId: number, kernelId = 7) => ({
  kernelId,
  kernelRunId,
  title: 'Notebook Y',
  type: 'INTERACTIVE' as const,
});
const sample = (sampleTime: string, cpuPct: number, ramGb: number): ResourceUsage => ({
  cpuPct,
  ramBytes: ramGb * GB,
  ramLimitBytes: 30 * GB,
  diskBytes: 0,
  gpuPct: 0,
  gpuMemoryBytes: 0,
  gpuMemoryLimitBytes: 0,
  gpus: [],
  sampleTime,
  executionStartTime: sampleTime,
  maxExecutionSeconds: 0,
  idleTimeoutTime: '',
});
const now = new Date('2026-12-09T12:00:00Z');
const feed = (ledger: Ledger, runId: number, s: ResourceUsage) =>
  updateLedger(ledger, [session(runId)], { [String(runId)]: s }, now);

describe('updateLedger', () => {
  it('a primeira leitura só marca o início', () => {
    const ledger = feed({}, 1, sample('2026-12-09T10:00:00Z', 200, 10));
    expect(ledger['7']?.runs['1']?.cpuCoreSeconds).toBe(0);
  });

  it('soma núcleos e RAM pelo intervalo entre leituras', () => {
    let ledger = feed({}, 1, sample('2026-12-09T10:00:00Z', 200, 10));
    ledger = feed(ledger, 1, sample('2026-12-09T10:00:30Z', 200, 10));
    const run = ledger['7']?.runs['1'];
    expect(run?.cpuCoreSeconds).toBe(60);
    expect(run?.ramByteSeconds).toBe(10 * GB * 30);
    expect(ledger['7']?.days['2026-12-09']?.wallSeconds).toBe(30);
  });

  it('ignora leitura repetida e limita lacunas longas', () => {
    let ledger = feed({}, 1, sample('2026-12-09T10:00:00Z', 100, 1));
    ledger = feed(ledger, 1, sample('2026-12-09T10:00:00Z', 100, 1));
    expect(ledger['7']?.runs['1']?.wallSeconds).toBe(0);
    ledger = feed(ledger, 1, sample('2026-12-09T11:00:00Z', 100, 1));
    expect(ledger['7']?.runs['1']?.wallSeconds).toBe(MAX_GAP_SECONDS);
  });

  it('não conta sessões em lote nem leituras ausentes', () => {
    const batch = { ...session(2), type: 'BATCH' as const };
    expect(updateLedger({}, [batch], { '2': sample('2026-12-09T10:00:00Z', 100, 1) }, now)).toEqual(
      {},
    );
    expect(updateLedger({}, [session(3)], { '3': null }, now)).toEqual({});
  });
});

describe('summarizeWeek', () => {
  it('conta execuções do mesmo notebook e a % da meta', () => {
    let ledger: Ledger = {};
    for (const runId of [1, 2]) {
      ledger = feed(ledger, runId, sample(`2026-12-0${runId + 6}T10:00:00Z`, 400, 30));
      ledger = feed(ledger, runId, sample(`2026-12-0${runId + 6}T10:01:00Z`, 400, 30));
    }
    const start = new Date('2026-12-05T00:00:00Z');
    const end = new Date('2026-12-12T00:00:00Z');
    const summary = summarizeWeek(ledger, start, end, 1);
    expect(summary.notebooks).toHaveLength(1);
    expect(summary.notebooks[0]?.runs).toBe(2);
    // 2 execuções x 60 s x 4 núcleos = 480 núcleo-s de 4 x 3600
    expect(summary.cpuCoreSeconds).toBe(480);
    expect(summary.cpuPercent).toBeCloseTo((480 / 14400) * 100);
    expect(summary.daily).toHaveLength(7);
    expect(summary.daily[6]?.cpuPercent).toBeCloseTo(summary.cpuPercent);
    expect(summary.daily[0]?.cpuPercent).toBe(0);
  });

  it('ignora o que está fora da janela', () => {
    let ledger = feed({}, 1, sample('2026-11-20T10:00:00Z', 400, 30));
    ledger = feed(ledger, 1, sample('2026-11-20T10:00:30Z', 400, 30));
    const summary = summarizeWeek(
      ledger,
      new Date('2026-12-05T00:00:00Z'),
      new Date('2026-12-12T00:00:00Z'),
      100,
    );
    expect(summary.notebooks).toHaveLength(0);
    expect(summary.cpuCoreSeconds).toBe(0);
  });
});
