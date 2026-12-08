import { describe, expect, it } from 'vitest';
import {
  estimateWeeklyCpu,
  overlapSeconds,
  updateInteractiveLog,
  weekWindow,
} from '../src/kaggle/weekly-cpu';

const REFRESH = '2026-12-12T00:00:00Z';
const NOW = new Date('2026-12-08T15:00:00Z');

describe('weekWindow', () => {
  it('é a semana que termina no reinício da cota', () => {
    const w = weekWindow(REFRESH);
    expect(w?.start.toISOString()).toBe('2026-12-05T00:00:00.000Z');
    expect(w?.end.toISOString()).toBe('2026-12-12T00:00:00.000Z');
  });
  it('data inválida não gera janela', () => {
    expect(weekWindow('')).toBeNull();
  });
});

describe('overlapSeconds', () => {
  it('conta só a parte dentro da janela', () => {
    const s = overlapSeconds(
      new Date('2026-12-04T23:00:00Z'),
      new Date('2026-12-05T01:00:00Z'),
      new Date('2026-12-05T00:00:00Z'),
      new Date('2026-12-12T00:00:00Z'),
    );
    expect(s).toBe(3600);
  });
  it('sem sobreposição dá zero', () => {
    const t = new Date('2026-12-01T00:00:00Z');
    expect(
      overlapSeconds(t, t, new Date('2026-12-05T00:00:00Z'), new Date('2026-12-12T00:00:00Z')),
    ).toBe(0);
  });
});

describe('estimateWeeklyCpu', () => {
  it('soma commits da semana e sessões interativas', () => {
    const result = estimateWeeklyCpu(
      [
        { kernelId: 1, workerUptimeSeconds: 309, startedAt: '2026-12-08T10:00:00Z' },
        { kernelId: 1, workerUptimeSeconds: 999, startedAt: '2026-11-20T10:00:00Z' }, // fora da semana
      ],
      [
        { startedAt: '2026-12-08T13:00:00Z', endedAt: '2026-12-08T14:00:00Z' }, // 1 h
        { startedAt: '2026-12-08T14:30:00Z' }, // ainda ativa: 30 min até NOW
      ],
      REFRESH,
      NOW,
    );
    expect(result?.commitSeconds).toBe(309);
    expect(result?.interactiveSeconds).toBe(3600 + 1800);
    expect(result?.seconds).toBe(309 + 5400);
  });

  it('corta sessão que começou antes da semana', () => {
    const result = estimateWeeklyCpu(
      [],
      [{ startedAt: '2026-12-04T22:00:00Z', endedAt: '2026-12-05T02:00:00Z' }],
      REFRESH,
      NOW,
    );
    expect(result?.interactiveSeconds).toBe(2 * 3600);
  });

  it('sem janela válida devolve null', () => {
    expect(estimateWeeklyCpu([], [], '', NOW)).toBeNull();
  });
});

describe('updateInteractiveLog', () => {
  const keepSince = new Date('2026-12-05T00:00:00Z');

  it('abre janela para sessão nova', () => {
    const log = updateInteractiveLog(
      {},
      [{ kernelRunId: 7, dateCreated: '2026-12-08T14:00:00Z' }],
      NOW,
      keepSince,
    );
    expect(log['7']).toEqual({ startedAt: '2026-12-08T14:00:00Z' });
  });

  it('fecha a janela da sessão que sumiu', () => {
    const log = updateInteractiveLog(
      { '7': { startedAt: '2026-12-08T14:00:00Z' } },
      [],
      NOW,
      keepSince,
    );
    expect(log['7']?.endedAt).toBe(NOW.toISOString());
  });

  it('mantém aberta a sessão que continua ativa', () => {
    const log = updateInteractiveLog(
      { '7': { startedAt: '2026-12-08T14:00:00Z' } },
      [{ kernelRunId: 7, dateCreated: '2026-12-08T14:00:00Z' }],
      NOW,
      keepSince,
    );
    expect(log['7']?.endedAt).toBeUndefined();
  });

  it('descarta o que terminou antes da semana', () => {
    const log = updateInteractiveLog(
      { '1': { startedAt: '2026-11-01T00:00:00Z', endedAt: '2026-11-01T01:00:00Z' } },
      [],
      NOW,
      keepSince,
    );
    expect(log['1']).toBeUndefined();
  });
});
