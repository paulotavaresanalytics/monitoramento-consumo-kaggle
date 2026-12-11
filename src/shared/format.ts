/** Só horas e minutos, sem segundos: 97380 → "27h 03min"; 42 → "0min". */
export function formatDuration(totalSeconds: number): string {
  const totalMinutes = Math.floor(Math.max(0, totalSeconds) / 60);
  const h = Math.floor(totalMinutes / 60);
  const m = totalMinutes % 60;
  if (h === 0) return `${m}min`;
  return `${h}h ${String(m).padStart(2, '0')}min`;
}

/** Idade de uma leitura: menos de 1 min → "agora"; senão "há 12min". */
export function formatAge(seconds: number): string {
  return seconds < 60 ? 'agora' : `há ${formatDuration(seconds)}`;
}

/** Horário sem segundos: "13:43". */
export function formatClock(date: Date): string {
  return date.toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' });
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

/** Percentual com uma casa e vírgula decimal (`4,3%`). */
export function formatPercent(value: number): string {
  return `${value.toFixed(1).replace('.', ',')}%`;
}

/** Byte-segundos de RAM em GB-hora (`12,5 GB·h`). */
export function formatGbHours(byteSeconds: number): string {
  return `${(byteSeconds / 1024 ** 3 / 3600).toFixed(1).replace('.', ',')} GB·h`;
}

/** Segundos de núcleo em núcleo-hora (`12,3 núcleo·h`). */
export function formatCoreHours(coreSeconds: number): string {
  return `${(coreSeconds / 3600).toFixed(1).replace('.', ',')} núcleo·h`;
}
