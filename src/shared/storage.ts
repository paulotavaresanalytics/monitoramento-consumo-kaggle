import type { CollectorSummary } from '../kaggle/aggregate';
import type { Ledger } from '../kaggle/ledger';
import type { CommitRun, HistoryPoint, InteractiveWindow, Snapshot } from '../kaggle/types';

export interface Settings {
  /** Lê CPU/RAM/GPU ao vivo das sessões interativas (usa o login do Firebase do Kaggle). */
  liveUsage: boolean;
  /** Estima o total semanal de CPU (faz uma chamada por notebook, no máximo a cada 15 min). */
  weeklyCpu: boolean;
  /** Meta semanal em horas de sessão com a máquina cheia (base do % de CPU e RAM). */
  weeklyGoalHours: number;
  /** Endereço do coletor (Cloudflare Worker) que acompanha o Kaggle com o Chrome fechado. */
  collectorUrl: string;
  /** Senha de leitura do coletor (`READ_TOKEN`). */
  collectorToken: string;
}

export const DEFAULT_SETTINGS: Settings = {
  liveUsage: true,
  weeklyCpu: true,
  weeklyGoalHours: 100,
  collectorUrl: '',
  collectorToken: '',
};

interface CommitCache {
  computedAt: string;
  runs: CommitRun[];
}

interface Stored {
  snapshot: Snapshot;
  settings: Settings;
  interactiveLog: Record<string, InteractiveWindow>;
  commitCache: CommitCache;
  /** Últimas leituras de uso por `kernelRunId`, para o gráfico do popup. */
  history: Record<string, HistoryPoint[]>;
  /** Consumo acumulado de CPU e RAM por notebook e por dia. */
  ledger: Ledger;
  /** Último resumo lido do coletor. */
  collector: CollectorSummary;
  collectorStatus: { ok: boolean; at: string; error?: string };
}

export async function getStored<K extends keyof Stored>(key: K): Promise<Stored[K] | undefined> {
  const data = await chrome.storage.local.get(key);
  return data[key] as Stored[K] | undefined;
}

export async function setStored<K extends keyof Stored>(key: K, value: Stored[K]): Promise<void> {
  await chrome.storage.local.set({ [key]: value });
}

export async function getSettings(): Promise<Settings> {
  return { ...DEFAULT_SETTINGS, ...(await getStored('settings')) };
}
