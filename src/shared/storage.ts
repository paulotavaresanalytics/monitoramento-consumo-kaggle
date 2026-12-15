import type { ConsumptionSummary } from '../kaggle/aggregate';
import type { IdleState } from '../kaggle/alerts';
import type { DriveState } from '../storage/guard';
import type { HealthWarning } from '../kaggle/health';
import type { Ledger } from '../kaggle/ledger';
import type { LocalRun, LocalSample } from '../kaggle/local-summary';
import type { CommitRun, HistoryPoint, InteractiveWindow, Snapshot } from '../kaggle/types';

export interface Settings {
  /** Lê CPU/RAM/GPU ao vivo das sessões interativas (usa o login do Firebase do Kaggle). */
  liveUsage: boolean;
  /** Estima o total semanal de CPU (faz uma chamada por notebook, no máximo a cada 15 min). */
  weeklyCpu: boolean;
  /** Meta semanal em horas de sessão com a máquina cheia (base do % de CPU e RAM). */
  weeklyGoalHours: number;
  /** Minutos entre leituras em segundo plano (o popup aberto lê a cada 10 s). */
  pollMinutes: number;
  /** Avisa quando uma sessão interativa está parada ocupando a máquina. */
  idleAlert: boolean;
  /** Minutos parada antes de avisar. */
  idleMinutes: number;
  /** CPU abaixo disso (% do total) conta como parada. */
  idleCpuPercent: number;
  /** Despertador: avisa antes de a cota reiniciar e quando ela reinicia. */
  resetReminder: boolean;
  /** Horas antes do reinício para o aviso antecipado (0 desliga). */
  reminderLeadHours: number;
  /** Quando o armazenamento do Chrome passa deste percentual, pede o Drive e arquiva o antigo. */
  storageLimitPercent: number;
  /** Permite guardar cópias no Google Drive (a permissão só é pedida quando o limite chega). */
  driveBackup: boolean;
}

export const DEFAULT_SETTINGS: Settings = {
  liveUsage: true,
  weeklyCpu: true,
  weeklyGoalHours: 100,
  pollMinutes: 15,
  idleAlert: true,
  idleMinutes: 30,
  idleCpuPercent: 5,
  resetReminder: true,
  reminderLeadHours: 3,
  storageLimitPercent: 80,
  driveBackup: true,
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
  /** Execuções vistas pela extensão (modo local). */
  localRuns: Record<string, LocalRun>;
  /** Leituras de CPU/RAM das últimas 24 h (modo local). */
  localSamples: LocalSample[];
  localSummary: ConsumptionSummary;
  idleState: IdleState;
  health: HealthWarning[];
  drive: DriveState;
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
