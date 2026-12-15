import { describe, expect, it } from 'vitest';
import {
  acceleratorKind,
  aggregate,
  creditSample,
  dayKeyAt,
  mergeCommitRuns,
  startOfLocalDay,
  type MeasuredUsage,
  type RunRecord,
} from '../src/kaggle/aggregate';

const H = 3_600_000;
const T0 = Date.parse('2026-12-11T00:00:00Z');
const run = (over: Partial<RunRecord> & Pick<RunRecord, 'runId'>): RunRecord => ({
  kernelId: 1,
  title: 'nb',
  kind: 'batch',
  startedAt: T0,
  endedAt: T0 + H,
  ...over,
});

describe('acceleratorKind', () => {
  it('separa CPU, GPU e TPU', () => {
    expect(acceleratorKind(undefined)).toBe('cpu');
    expect(acceleratorKind('NVIDIA_TESLA_T4')).toBe('gpu');
    expect(acceleratorKind('TPU_V5E_8')).toBe('tpu');
  });
});

describe('aggregate', () => {
  const now = T0 + 10 * H;

  it('separa interativas e commits e soma GPU/TPU pelo acelerador', () => {
    const runs = [
      run({ runId: 'a', kind: 'interactive', accelerator: 'NVIDIA_TESLA_T4', endedAt: T0 + 2 * H }),
      run({ runId: 'b', kind: 'batch', accelerator: 'TPU_V5E_8', endedAt: T0 + H }),
      run({ runId: 'c', kind: 'batch', endedAt: T0 + 3 * H }),
    ];
    const w = aggregate(runs, [], T0, T0 + 24 * H, now, H);
    expect(w.interactive.wallSeconds).toBe(2 * 3600);
    expect(w.interactive.gpuSeconds).toBe(2 * 3600);
    expect(w.batch.wallSeconds).toBe(4 * 3600);
    expect(w.batch.tpuSeconds).toBe(3600);
    expect(w.batch.gpuSeconds).toBe(0);
    expect(w.batch.runs).toBe(2);
  });

  it('execução em andamento conta até agora e é cortada pela janela', () => {
    const w = aggregate(
      [run({ runId: 'r', kind: 'batch', startedAt: T0 - 5 * H, endedAt: null })],
      [],
      T0,
      T0 + 24 * H,
      now,
      H,
    );
    expect(w.batch.wallSeconds).toBe(10 * 3600);
  });

  it('CPU/RAM só aparecem onde foram medidos', () => {
    const measured: MeasuredUsage[] = [
      {
        kind: 'interactive',
        title: 'nb',
        cpuCoreSeconds: 7200,
        ramByteSeconds: 1e12,
        measuredSeconds: 1800,
      },
    ];
    const w = aggregate(
      [run({ runId: 'i', kind: 'interactive' }), run({ runId: 'b', kind: 'batch' })],
      measured,
      T0,
      T0 + 24 * H,
      now,
      H,
    );
    expect(w.interactive.cpuCoreSeconds).toBe(7200);
    expect(w.interactive.measuredSeconds).toBe(1800);
    expect(w.batch.measuredSeconds).toBe(0);
    expect(w.batch.cpuCoreSeconds).toBe(0);
  });

  it('distribui o tempo pelos intervalos do gráfico', () => {
    const w = aggregate(
      [run({ runId: 'x', startedAt: T0 + 30 * 60_000, endedAt: T0 + 90 * 60_000 })],
      [],
      T0,
      T0 + 3 * H,
      now,
      H,
    );
    expect(w.buckets).toHaveLength(3);
    expect(w.buckets[0]?.batchSeconds).toBe(1800);
    expect(w.buckets[1]?.batchSeconds).toBe(1800);
    expect(w.buckets[2]?.batchSeconds).toBe(0);
  });

  it('lista notebooks por tempo, separando interativa e commit do mesmo título', () => {
    const w = aggregate(
      [
        run({ runId: '1', title: 'A', kind: 'batch', endedAt: T0 + H }),
        run({ runId: '2', title: 'A', kind: 'interactive', endedAt: T0 + 3 * H }),
        run({ runId: '3', title: 'B', kind: 'batch', endedAt: T0 + 2 * H }),
      ],
      [],
      T0,
      T0 + 24 * H,
      now,
      H,
    );
    expect(w.notebooks.map((n) => `${n.kind}:${n.title}`)).toEqual([
      'interactive:A',
      'batch:B',
      'batch:A',
    ]);
  });
});

describe('creditSample', () => {
  it('a primeira leitura só marca o início e repetidas não contam', () => {
    expect(creditSample(null, 1000, 100, 10)).toBeNull();
    expect(creditSample(1000, 1000, 100, 10)).toBeNull();
    expect(creditSample(2000, 1000, 100, 10)).toBeNull();
  });
  it('credita o intervalo e limita lacunas longas', () => {
    const c = creditSample(0, 60_000, 200, 5);
    expect(c).toEqual({ seconds: 60, cpuCoreSeconds: 120, ramByteSeconds: 300 });
    expect(creditSample(0, 3_600_000, 100, 1)?.seconds).toBe(150);
  });
});

describe('mergeCommitRuns', () => {
  it('troca o registro ao vivo pelo da lista de versões e ignora commit sem tempo', () => {
    const live = [
      run({ runId: '381', kernelId: 7, startedAt: T0 + 1000, endedAt: null }),
      run({ runId: '999', kernelId: 8, startedAt: T0, endedAt: null }),
      run({ runId: 'i1', kernelId: 7, kind: 'interactive', startedAt: T0 }),
    ];
    const { upsert, deleteRunIds } = mergeCommitRuns(live, [
      { kernelId: 7, title: 'nb7', startedAt: T0, uptimeSeconds: 600 },
      { kernelId: 8, title: 'nb8', startedAt: T0, uptimeSeconds: 0 },
    ]);
    expect(deleteRunIds).toEqual(['381']);
    expect(upsert).toHaveLength(1);
    expect(upsert[0]).toMatchObject({
      runId: `v:7:${T0}`,
      kind: 'batch',
      endedAt: T0 + 600_000,
    });
  });

  it('é idempotente: repetir não duplica', () => {
    const v = [{ kernelId: 7, title: 'nb', startedAt: T0, uptimeSeconds: 60 }];
    expect(mergeCommitRuns([], v).upsert[0]?.runId).toBe(mergeCommitRuns([], v).upsert[0]?.runId);
  });
});

describe('dias no fuso local', () => {
  it('usa o deslocamento em minutos', () => {
    const t = Date.parse('2026-12-11T02:00:00Z'); // 23:00 de 10/12 em Brasília
    expect(dayKeyAt(t, -180)).toBe('2026-12-10');
    expect(dayKeyAt(t, 0)).toBe('2026-12-11');
    expect(new Date(startOfLocalDay(t, -180)).toISOString()).toBe('2026-12-10T03:00:00.000Z');
  });
});
