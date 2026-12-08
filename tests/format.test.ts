import { describe, expect, it } from 'vitest';
import { badgeColor } from '../src/background/badge';
import {
  acceleratorLabel,
  clampPercent,
  formatAge,
  formatBadge,
  formatBytes,
  formatDuration,
  ratioPercent,
} from '../src/shared/format';

describe('formatDuration', () => {
  it('formata horas e minutos', () => {
    expect(formatDuration(97380)).toBe('27h 03min');
    expect(formatDuration(3600)).toBe('1h 00min');
  });
  it('formata só minutos, sem segundos', () => {
    expect(formatDuration(600)).toBe('10min');
    expect(formatDuration(659)).toBe('10min');
    expect(formatDuration(42)).toBe('0min');
  });
  it('não aceita negativo', () => {
    expect(formatDuration(-5)).toBe('0min');
  });
});

describe('formatAge', () => {
  it('diz "agora" abaixo de 1 minuto', () => {
    expect(formatAge(30)).toBe('agora');
    expect(formatAge(600)).toBe('há 10min');
  });
});

describe('formatBadge', () => {
  it('cabe em poucos caracteres', () => {
    expect(formatBadge(107000)).toBe('29h');
    expect(formatBadge(5400)).toBe('1.5h');
    expect(formatBadge(1800)).toBe('30m');
    expect(formatBadge(10)).toBe('0');
  });
});

describe('formatBytes', () => {
  it('usa MB abaixo de 1 GB e GB acima', () => {
    expect(formatBytes(647335936)).toBe('617 MB');
    expect(formatBytes(32212254720)).toBe('30.0 GB');
    expect(formatBytes(0)).toBe('0 MB');
  });
});

describe('percentuais', () => {
  it('limita entre 0 e 100', () => {
    expect(clampPercent(150)).toBe(100);
    expect(clampPercent(-3)).toBe(0);
    expect(clampPercent(Number.NaN)).toBe(0);
  });
  it('divide sem estourar', () => {
    expect(ratioPercent(1, 4)).toBe(25);
    expect(ratioPercent(5, 0)).toBe(0);
  });
});

describe('acceleratorLabel', () => {
  it('traduz os aceleradores', () => {
    expect(acceleratorLabel()).toBe('CPU');
    expect(acceleratorLabel('NVIDIA_TESLA_T4')).toBe('GPU T4 x2');
    expect(acceleratorLabel('TPU_V5E_8')).toBe('TPU v5e-8');
  });
});

describe('badgeColor', () => {
  it('muda de cor conforme o que resta', () => {
    expect(badgeColor(90, 100)).toBe('#2e7d32');
    expect(badgeColor(20, 100)).toBe('#b26a00');
    expect(badgeColor(5, 100)).toBe('#c62828');
    expect(badgeColor(0, 0)).toBe('#616161');
  });
});
