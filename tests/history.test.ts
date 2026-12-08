import { describe, expect, it } from 'vitest';
import { updateHistory } from '../src/kaggle/history';
import type { ResourceUsage } from '../src/kaggle/types';

function usage(sampleTime: string, cpuPct: number): ResourceUsage {
  return {
    cpuPct,
    ramBytes: 1024,
    ramLimitBytes: 4096,
    diskBytes: 0,
    gpuPct: 0,
    gpuMemoryBytes: 0,
    gpuMemoryLimitBytes: 0,
    gpus: [],
    sampleTime,
    executionStartTime: sampleTime,
    maxExecutionSeconds: 43200,
    idleTimeoutTime: sampleTime,
  };
}

describe('updateHistory', () => {
  it('converte para percentuais e acrescenta', () => {
    const result = updateHistory({}, { '1': usage('t1', 200) });
    expect(result['1']).toEqual([{ t: 't1', cpuPct: 50, ramPct: 25 }]);
  });
  it('ignora leitura repetida', () => {
    const first = updateHistory({}, { '1': usage('t1', 100) });
    const second = updateHistory(first, { '1': usage('t1', 100) });
    expect(second['1']).toHaveLength(1);
  });
  it('mantém só os últimos pontos', () => {
    let history = {};
    for (let i = 0; i < 5; i++) history = updateHistory(history, { '1': usage(`t${i}`, 0) }, 3);
    expect((history as Record<string, unknown[]>)['1']).toHaveLength(3);
  });
  it('descarta sessões que acabaram e guarda as sem leitura nova', () => {
    const first = updateHistory({}, { '1': usage('t1', 0), '2': usage('t1', 0) });
    const second = updateHistory(first, { '1': null });
    expect(Object.keys(second)).toEqual(['1']);
    expect(second['1']).toHaveLength(1);
  });
});
