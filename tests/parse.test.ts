import { describe, expect, it } from 'vitest';
import {
  fromFirestoreFields,
  parseQuota,
  parseResourceUsage,
  parseSeconds,
  parseSessions,
} from '../src/kaggle/parse';

describe('parseSeconds', () => {
  it('lê o formato "NNNs" do Kaggle', () => {
    expect(parseSeconds('108000s')).toBe(108000);
    expect(parseSeconds('360.216s')).toBeCloseTo(360.216);
    expect(parseSeconds('0s')).toBe(0);
  });
  it('aceita número e ignora lixo', () => {
    expect(parseSeconds(42)).toBe(42);
    expect(parseSeconds('abc')).toBe(0);
    expect(parseSeconds(undefined)).toBe(0);
  });
});

describe('parseQuota', () => {
  const raw = {
    quotaRefreshTime: '2026-12-12T00:00:00Z',
    gpuQuota: { totalTimeAllowed: '108000s', timeUsed: '360.216s', timeReserved: '0s' },
    tpuQuota: { totalTimeAllowed: '72000s', timeUsed: '0s', timeReserved: '0s' },
  };
  it('calcula o que resta', () => {
    const q = parseQuota(raw);
    expect(q.refreshAt).toBe('2026-12-12T00:00:00Z');
    expect(q.gpu.remainingSeconds).toBeCloseTo(107639.784);
    expect(q.tpu.remainingSeconds).toBe(72000);
  });
  it('nunca devolve restante negativo', () => {
    const q = parseQuota({ gpuQuota: { totalTimeAllowed: '10s', timeUsed: '50s' } });
    expect(q.gpu.remainingSeconds).toBe(0);
  });
  it('tolera resposta vazia', () => {
    expect(parseQuota({}).gpu.totalSeconds).toBe(0);
  });
});

describe('parseSessions', () => {
  it('separa sessões e limites', () => {
    const { sessions, limits } = parseSessions({
      quotaLimits: { gpuInteractive: 1, gpuBatch: 2, cpuInteractive: 5, cpuBatch: 5 },
      sessions: [
        {
          kernelId: 1,
          kernelRunId: 10,
          type: 'INTERACTIVE',
          title: 'a',
          dateCreated: '2026-12-08T10:00:00Z',
        },
        {
          kernelId: 2,
          kernelRunId: 20,
          type: 'BATCH',
          title: 'b',
          dateCreated: '',
          accelerator: 'NVIDIA_TESLA_T4',
        },
      ],
    });
    expect(limits.gpuBatch).toBe(2);
    expect(limits.tpuBatch).toBe(0);
    expect(sessions).toHaveLength(2);
    expect(sessions[0]?.accelerator).toBeUndefined();
    expect(sessions[1]?.accelerator).toBe('NVIDIA_TESLA_T4');
  });
  it('sem sessões devolve lista vazia', () => {
    expect(parseSessions({ quotaLimits: { cpuBatch: 5 } }).sessions).toEqual([]);
  });
});

describe('Firestore', () => {
  it('converte os tipos de valor', () => {
    const out = fromFirestoreFields({
      a: { integerValue: '7' },
      b: { doubleValue: 1.5 },
      c: { stringValue: 'x' },
      d: { booleanValue: true },
      e: { nullValue: null },
      f: { arrayValue: { values: [{ integerValue: '1' }, { integerValue: '2' }] } },
      g: { mapValue: { fields: { h: { stringValue: 'y' } } } },
    });
    expect(out).toEqual({ a: 7, b: 1.5, c: 'x', d: true, e: null, f: [1, 2], g: { h: 'y' } });
  });

  it('lê o documento ResourceUsage', () => {
    const usage = parseResourceUsage({
      fields: {
        cpuPct: { doubleValue: 398 },
        ramBytes: { integerValue: '647335936' },
        ramLimitBytes: { integerValue: '32212254720' },
        gpuPct: { doubleValue: 12 },
        gpus: {
          arrayValue: {
            values: [
              {
                mapValue: {
                  fields: {
                    usagePercent: { doubleValue: 12 },
                    memoryUsageBytes: { integerValue: '1000' },
                    memoryLimitBytes: { integerValue: '16000' },
                  },
                },
              },
            ],
          },
        },
        sampleTime: { timestampValue: '2026-12-08T15:19:09Z' },
        maxExecutionTime: { stringValue: '43200s' },
      },
    });
    expect(usage.cpuPct).toBe(398);
    expect(usage.ramLimitBytes).toBe(32212254720);
    expect(usage.gpus).toHaveLength(1);
    expect(usage.gpus[0]?.memoryLimitBytes).toBe(16000);
    expect(usage.maxExecutionSeconds).toBe(43200);
    expect(usage.sampleTime).toBe('2026-12-08T15:19:09Z');
  });

  it('documento vazio vira zeros', () => {
    const usage = parseResourceUsage({});
    expect(usage.cpuPct).toBe(0);
    expect(usage.gpus).toEqual([]);
  });
});
