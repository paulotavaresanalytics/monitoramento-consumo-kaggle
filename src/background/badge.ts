import { acceleratorLabel, formatBadge, formatDuration } from '../shared/format';
import type { Snapshot } from '../kaggle/types';

const GREEN = '#2e7d32';
const AMBER = '#b26a00';
const RED = '#c62828';
const GRAY = '#616161';

export function badgeColor(remainingSeconds: number, totalSeconds: number): string {
  if (totalSeconds <= 0) return GRAY;
  const ratio = remainingSeconds / totalSeconds;
  if (ratio > 0.25) return GREEN;
  if (ratio > 0.1) return AMBER;
  return RED;
}

/** O ícone mostra as horas de GPU que restam; "!" quando há erro e nenhum dado. */
export async function updateBadge(snapshot: Snapshot): Promise<void> {
  if (!snapshot.quota) {
    await chrome.action.setBadgeText({ text: snapshot.error ? '!' : '' });
    await chrome.action.setBadgeBackgroundColor({ color: snapshot.error ? RED : GRAY });
    await chrome.action.setTitle({
      title: snapshot.error?.message ?? 'Monitoramento de consumo - Kaggle',
    });
    return;
  }
  const { gpu, tpu } = snapshot.quota;
  await chrome.action.setBadgeText({ text: formatBadge(gpu.remainingSeconds) });
  await chrome.action.setBadgeBackgroundColor({
    color: snapshot.error ? GRAY : badgeColor(gpu.remainingSeconds, gpu.totalSeconds),
  });

  const lines = [
    `GPU: restam ${formatDuration(gpu.remainingSeconds)} de ${formatDuration(gpu.totalSeconds)}`,
    `TPU: restam ${formatDuration(tpu.remainingSeconds)} de ${formatDuration(tpu.totalSeconds)}`,
  ];
  for (const s of snapshot.sessions) {
    lines.push(
      `${s.type === 'BATCH' ? 'Commit' : 'Sessão'}: ${s.title} (${acceleratorLabel(s.accelerator)})`,
    );
  }
  if (snapshot.error) lines.push(`Aviso: ${snapshot.error.message}`);
  await chrome.action.setTitle({ title: lines.join('\n') });
}
