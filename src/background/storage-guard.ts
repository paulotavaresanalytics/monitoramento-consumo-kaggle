import type { LocalData } from '../storage/archive';
import { chromeDriveDeps } from '../storage/chrome-drive';
import { EMPTY_DRIVE, guardStorage, type GuardIo, type GuardOutcome } from '../storage/guard';
import { getSettings, getStored, setStored } from '../shared/storage';
import { notify } from './notify';

const FALLBACK_QUOTA = 10 * 1024 * 1024;

const io: GuardIo = {
  async usage() {
    const usedBytes = await chrome.storage.local.getBytesInUse(null);
    const quotaBytes = chrome.storage.local.QUOTA_BYTES || FALLBACK_QUOTA;
    return { usedBytes, quotaBytes, percent: (usedBytes / quotaBytes) * 100 };
  },
  async read(): Promise<LocalData> {
    return {
      ledger: (await getStored('ledger')) ?? {},
      localRuns: (await getStored('localRuns')) ?? {},
      localSamples: (await getStored('localSamples')) ?? [],
      history: (await getStored('history')) ?? {},
    };
  },
  async write(data) {
    await chrome.storage.local.set({
      ledger: data.ledger,
      localRuns: data.localRuns,
      localSamples: data.localSamples,
      history: data.history,
    });
  },
  async loadState() {
    return (await getStored('drive')) ?? EMPTY_DRIVE;
  },
  async saveState(state) {
    await setStored('drive', state);
  },
};

let running: Promise<GuardOutcome> | null = null;

/**
 * Confere o espaço e, se passou do limite, arquiva no Drive. `interactive` só é verdadeiro quando
 * o usuário clicou em "Conectar ao Google Drive": só então a tela de permissão do Google abre.
 */
export function runStorageGuard(interactive: boolean): Promise<GuardOutcome> {
  running ??= (async () => {
    const settings = await getSettings();
    const before = (await getStored('drive')) ?? EMPTY_DRIVE;
    const outcome = await guardStorage(io, chromeDriveDeps, {
      limitPercent: settings.storageLimitPercent,
      driveBackup: settings.driveBackup,
      interactive,
      now: Date.now(),
    });
    if (outcome.kind === 'needs-auth' && !before.needsAuth) {
      await notify(
        'kaggle-drive-needed',
        'Armazenamento da extensão quase cheio',
        'Abra a extensão e conecte o Google Drive para guardar o histórico antigo na pasta "App de Consumo - Kaggle".',
      );
    }
    return outcome;
  })().finally(() => {
    running = null;
  });
  return running;
}
