import { describe, expect, it } from 'vitest';
import {
  DEFAULT_IDLE,
  evaluateIdle,
  idleMessage,
  leadMessage,
  reminderPlan,
  type IdleState,
} from '../src/kaggle/alerts';
import { checkHealth } from '../src/kaggle/health';
import type { QuotaSnapshot, ResourceUsage } from '../src/kaggle/types';

const MIN = 60_000;
const T0 = Date.parse('2026-12-11T12:00:00Z');
const usage = (t: number, cpuPct: number, gpuPct = 0): ResourceUsage => ({
  cpuPct,
  ramBytes: 0,
  ramLimitBytes: 1,
  diskBytes: 0,
  gpuPct,
  gpuMemoryBytes: 0,
  gpuMemoryLimitBytes: 0,
  gpus: [],
  sampleTime: new Date(t).toISOString(),
  executionStartTime: '',
  maxExecutionSeconds: 0,
  idleTimeoutTime: new Date(t + 20 * MIN).toISOString(),
});
const session = (accelerator?: string) => ({
  kernelRunId: 1,
  type: 'INTERACTIVE' as const,
  title: 'nb',
  ...(accelerator ? { accelerator } : {}),
});

describe('evaluateIdle', () => {
  it('avisa depois do tempo parado e não repete antes do prazo', () => {
    let state: IdleState = {};
    let r = evaluateIdle(state, [session()], { '1': usage(T0, 8) }, T0);
    expect(r.alerts).toHaveLength(0);
    state = r.state;
    r = evaluateIdle(state, [session()], { '1': usage(T0 + 15 * MIN, 4) }, T0 + 15 * MIN);
    expect(r.alerts).toHaveLength(0);
    state = r.state;
    r = evaluateIdle(state, [session()], { '1': usage(T0 + 31 * MIN, 4) }, T0 + 31 * MIN);
    expect(r.alerts).toHaveLength(1);
    expect(r.alerts[0]).toMatchObject({ runId: '1', idleMinutes: 31 });
    state = r.state;
    r = evaluateIdle(state, [session()], { '1': usage(T0 + 45 * MIN, 4) }, T0 + 45 * MIN);
    expect(r.alerts).toHaveLength(0);
    r = evaluateIdle(r.state, [session()], { '1': usage(T0 + 95 * MIN, 4) }, T0 + 95 * MIN);
    expect(r.alerts).toHaveLength(1);
  });

  it('uso volta e zera o relógio da ociosidade', () => {
    let r = evaluateIdle({}, [session()], { '1': usage(T0, 4) }, T0);
    r = evaluateIdle(r.state, [session()], { '1': usage(T0 + 20 * MIN, 200) }, T0 + 20 * MIN);
    expect(r.state['1']).toBeUndefined();
  });

  it('com acelerador, GPU em uso não conta como parada', () => {
    const busy = evaluateIdle({}, [session('NVIDIA_TESLA_T4')], { '1': usage(T0, 4, 60) }, T0);
    expect(busy.state['1']).toBeUndefined();
    const idle = evaluateIdle({}, [session('NVIDIA_TESLA_T4')], { '1': usage(T0, 4, 0) }, T0);
    expect(idle.state['1']).toBeDefined();
  });

  it('ignora commits, leitura antiga e esquece sessão que acabou', () => {
    const batch = { ...session(), type: 'BATCH' as const };
    expect(evaluateIdle({}, [batch], { '1': usage(T0, 0) }, T0).state).toEqual({});
    const stale = evaluateIdle({}, [session()], { '1': usage(T0 - 2 * 3600_000, 0) }, T0);
    expect(stale.state).toEqual({});
    const gone = evaluateIdle({ '1': { since: T0 } }, [], {}, T0 + MIN);
    expect(gone.state).toEqual({});
  });

  it('usa os limites configuráveis', () => {
    const cfg = { ...DEFAULT_IDLE, idleMinutes: 5 };
    let r = evaluateIdle({}, [session()], { '1': usage(T0, 0) }, T0, cfg);
    r = evaluateIdle(r.state, [session()], { '1': usage(T0 + 6 * MIN, 0) }, T0 + 6 * MIN, cfg);
    expect(r.alerts).toHaveLength(1);
    expect(idleMessage(r.alerts[0]!)).toContain('parada há 6 min');
  });
});

describe('reminderPlan', () => {
  const reset = '2026-12-12T00:00:00Z';
  it('agenda o aviso antecipado e o reinício', () => {
    const plan = reminderPlan(reset, 3, Date.parse('2026-12-11T12:00:00Z'));
    expect(new Date(plan.leadAt!).toISOString()).toBe('2026-12-11T21:00:00.000Z');
    expect(new Date(plan.resetAt!).toISOString()).toBe('2026-12-12T00:00:00.000Z');
  });
  it('não agenda o que já passou nem com aviso desligado', () => {
    const late = reminderPlan(reset, 3, Date.parse('2026-12-11T22:00:00Z'));
    expect(late.leadAt).toBeNull();
    expect(late.resetAt).not.toBeNull();
    expect(reminderPlan(reset, 0, 0).leadAt).toBeNull();
    expect(reminderPlan('', 3, 0)).toEqual({ leadAt: null, resetAt: null });
  });
  it('o texto diz quanto sobra', () => {
    const quota: QuotaSnapshot = {
      refreshAt: reset,
      gpu: { totalSeconds: 108000, usedSeconds: 0, reservedSeconds: 0, remainingSeconds: 7200 },
      tpu: { totalSeconds: 72000, usedSeconds: 0, reservedSeconds: 0, remainingSeconds: 0 },
    };
    expect(leadMessage(quota, 3)).toContain('2h 00min de GPU');
  });
});

describe('checkHealth', () => {
  it('sinaliza campos que sumiram', () => {
    const empty: QuotaSnapshot = {
      refreshAt: '',
      gpu: { totalSeconds: 0, usedSeconds: 0, reservedSeconds: 0, remainingSeconds: 0 },
      tpu: { totalSeconds: 0, usedSeconds: 0, reservedSeconds: 0, remainingSeconds: 0 },
    };
    expect(checkHealth(empty, undefined)).toHaveLength(1);
    expect(
      checkHealth(undefined, {
        gpuInteractive: 0,
        gpuBatch: 0,
        cpuInteractive: 0,
        cpuBatch: 0,
        tpuInteractive: 0,
        tpuBatch: 0,
      }),
    ).toHaveLength(1);
  });
});
