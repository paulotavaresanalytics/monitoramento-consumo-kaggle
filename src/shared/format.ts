/** 97380 → "27h 03min". */
export function formatDuration(totalSeconds: number): string {
  const s = Math.max(0, Math.round(totalSeconds));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  if (h === 0 && m === 0) return `${s}s`;
  if (h === 0) return `${m}min`;
  return `${h}h ${String(m).padStart(2, '0')}min`;
}

/** Texto curto para o ícone da extensão: "27h", "45m" ou "0". */
export function formatBadge(remainingSeconds: number): string {
  const s = Math.max(0, remainingSeconds);
  if (s >= 3600 * 10) return `${Math.floor(s / 3600)}h`;
  if (s >= 3600) return `${(s / 3600).toFixed(1)}h`;
  if (s >= 60) return `${Math.floor(s / 60)}m`;
  return '0';
}

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 MB';
  const gib = bytes / 1024 ** 3;
  if (gib >= 1) return `${gib.toFixed(gib >= 10 ? 1 : 2)} GB`;
  return `${Math.round(bytes / 1024 ** 2)} MB`;
}

export function clampPercent(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.min(100, Math.max(0, value));
}

/** Percentual da barra: `used` sobre `total`. */
export function ratioPercent(used: number, total: number): number {
  return total > 0 ? clampPercent((used / total) * 100) : 0;
}

/** Nome amigável do acelerador. */
export function acceleratorLabel(accelerator?: string): string {
  if (!accelerator) return 'CPU';
  if (accelerator.includes('T4')) return 'GPU T4 x2';
  if (accelerator.includes('TPU')) return 'TPU v5e-8';
  return accelerator;
}
