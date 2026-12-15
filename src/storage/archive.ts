import type { Ledger, NotebookLedger } from '../kaggle/ledger';
import type { LocalRun, LocalSample } from '../kaggle/local-summary';
import type { HistoryPoint } from '../kaggle/types';

/**
 * Separa o que sai do `chrome.storage.local` quando ele enche: o que é mais antigo vai para um
 * arquivo JSON (que o Drive guarda) e o resto continua local. Funções puras, sem Chrome.
 */

const DAY_MS = 86_400_000;
const HOUR_MS = 3_600_000;

export const ARCHIVE_VERSION = 1;

export interface LocalData {
  ledger: Ledger;
  localRuns: Record<string, LocalRun>;
  localSamples: LocalSample[];
  history: Record<string, HistoryPoint[]>;
}

/** Conteúdo de um arquivo `consumo-*.json` na pasta do Drive. */
export interface ArchiveFile {
  version: typeof ARCHIVE_VERSION;
  exportedAt: string;
  /** Intervalo coberto, em dias UTC (`YYYY-MM-DD`), quando há dias de notebook. */
  from?: string;
  to?: string;
  ledger: Ledger;
  runs: LocalRun[];
  samples: LocalSample[];
  history: Record<string, HistoryPoint[]>;
}

/**
 * Nível 1: guarda os últimos 7 dias (a semana da cota) e 6 h de leituras.
 * Nível 2 (se ainda estiver cheio): guarda só 2 dias e 1 h, mais agressivo.
 */
export const LEVELS = {
  1: { keepDays: 7, keepSampleHours: 6 },
  2: { keepDays: 2, keepSampleHours: 1 },
} as const;
export type Level = keyof typeof LEVELS;

const dayKey = (ms: number): string => new Date(ms).toISOString().slice(0, 10);

const isEmpty = (a: ArchiveFile): boolean =>
  Object.keys(a.ledger).length === 0 &&
  a.runs.length === 0 &&
  a.samples.length === 0 &&
  Object.keys(a.history).length === 0;

export function splitForArchive(
  data: LocalData,
  now: number,
  level: Level = 1,
): { archive: ArchiveFile | null; remaining: LocalData } {
  const { keepDays, keepSampleHours } = LEVELS[level];
  const cutoffDay = dayKey(now - keepDays * DAY_MS);
  const cutoffMs = now - keepDays * DAY_MS;
  const sampleCutoff = now - keepSampleHours * HOUR_MS;

  const oldLedger: Ledger = {};
  const keptLedger: Ledger = {};
  let from: string | undefined;
  let to: string | undefined;
  for (const [id, notebook] of Object.entries(data.ledger)) {
    const oldDays: NotebookLedger['days'] = {};
    const keptDays: NotebookLedger['days'] = {};
    for (const [day, totals] of Object.entries(notebook.days)) {
      if (day < cutoffDay) {
        oldDays[day] = totals;
        if (!from || day < from) from = day;
        if (!to || day > to) to = day;
      } else keptDays[day] = totals;
    }
    const oldRuns: NotebookLedger['runs'] = {};
    const keptRuns: NotebookLedger['runs'] = {};
    for (const [runId, run] of Object.entries(notebook.runs)) {
      const last = Date.parse(run.lastT);
      if (Number.isFinite(last) && last < cutoffMs) oldRuns[runId] = run;
      else keptRuns[runId] = run;
    }
    if (Object.keys(oldDays).length > 0 || Object.keys(oldRuns).length > 0) {
      oldLedger[id] = { ...notebook, days: oldDays, runs: oldRuns };
    }
    keptLedger[id] = { ...notebook, days: keptDays, runs: keptRuns };
  }

  const oldRunsList: LocalRun[] = [];
  const keptRunsMap: Record<string, LocalRun> = {};
  for (const [id, run] of Object.entries(data.localRuns)) {
    if (run.endedAt !== null && run.endedAt < cutoffMs) oldRunsList.push(run);
    else keptRunsMap[id] = run;
  }

  const oldSamples = data.localSamples.filter((s) => s.t < sampleCutoff);
  const keptSamples = data.localSamples.filter((s) => s.t >= sampleCutoff);

  // O gráfico de cada sessão só usa as últimas leituras; as mais antigas que a janela vão junto.
  const oldHistory: Record<string, HistoryPoint[]> = {};
  const keptHistory: Record<string, HistoryPoint[]> = {};
  for (const [id, points] of Object.entries(data.history)) {
    const old = points.filter((p) => Date.parse(p.t) < sampleCutoff);
    const kept = points.filter((p) => !(Date.parse(p.t) < sampleCutoff));
    if (old.length > 0) oldHistory[id] = old;
    if (kept.length > 0) keptHistory[id] = kept;
  }

  const archive: ArchiveFile = {
    version: ARCHIVE_VERSION,
    exportedAt: new Date(now).toISOString(),
    ...(from ? { from } : {}),
    ...(to ? { to } : {}),
    ledger: oldLedger,
    runs: oldRunsList,
    samples: oldSamples,
    history: oldHistory,
  };
  return {
    archive: isEmpty(archive) ? null : archive,
    remaining: {
      ledger: keptLedger,
      localRuns: keptRunsMap,
      localSamples: keptSamples,
      history: keptHistory,
    },
  };
}

/** Nome do arquivo no Drive: intervalo dos dias quando existe, senão a data do arquivamento. */
export function archiveFileName(archive: ArchiveFile): string {
  const stamp = archive.exportedAt.replace(/[:.]/g, '-').slice(0, 19);
  const range = archive.from && archive.to ? `${archive.from}_a_${archive.to}` : 'leituras';
  return `consumo-${range}-${stamp}.json`;
}

export type GuardAction = 'none' | 'archive' | 'trim';

/**
 * O que fazer com o espaço usado: abaixo do limite nada; acima, arquivar no Drive se estiver
 * conectado; sem Drive e acima de 95%, apenas aparar o mais antigo para o Chrome não recusar gravações.
 */
export function decideGuard(
  usedBytes: number,
  quotaBytes: number,
  limitPercent: number,
  driveReady: boolean,
): GuardAction {
  const percent = quotaBytes > 0 ? (usedBytes / quotaBytes) * 100 : 0;
  if (percent < limitPercent) return 'none';
  if (driveReady) return 'archive';
  return percent >= 95 ? 'trim' : 'none';
}
