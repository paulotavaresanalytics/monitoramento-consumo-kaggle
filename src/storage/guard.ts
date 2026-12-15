import type { Level, LocalData } from './archive';
import { archiveFileName, decideGuard, splitForArchive } from './archive';
import { DriveAuthError, saveToDrive, type DriveDeps } from './drive';

/** Estado do backup, guardado em `chrome.storage.local` (chave `drive`). */
export interface DriveState {
  /** Id da pasta "App de Consumo - Kaggle" no Drive. */
  folderId?: string;
  /** Última cópia enviada. */
  lastArchiveAt?: string;
  lastFileName?: string;
  /** Quantos arquivos já foram enviados. */
  files: number;
  /** O limite chegou e falta o usuário autorizar o Drive. */
  needsAuth: boolean;
  lastError?: string;
}

export const EMPTY_DRIVE: DriveState = { files: 0, needsAuth: false };

export interface UsageInfo {
  usedBytes: number;
  quotaBytes: number;
  percent: number;
}

/** Acesso ao armazenamento, separado para os testes. */
export interface GuardIo {
  usage(): Promise<UsageInfo>;
  read(): Promise<LocalData>;
  write(data: LocalData): Promise<void>;
  loadState(): Promise<DriveState>;
  saveState(state: DriveState): Promise<void>;
}

export interface GuardOptions {
  limitPercent: number;
  driveBackup: boolean;
  /** `true` quando o usuário acabou de clicar em "Conectar": pode abrir a tela do Google. */
  interactive: boolean;
  now: number;
}

export type GuardOutcome =
  | { kind: 'ok' }
  | { kind: 'archived'; fileName: string; level: Level; percentAfter: number }
  | { kind: 'needs-auth' }
  | { kind: 'trimmed'; percentAfter: number }
  | { kind: 'failed'; message: string };

/**
 * Vigia o espaço do `chrome.storage.local`. Passou do limite: arquiva o mais antigo no Drive e
 * tira do Chrome. Sem Drive autorizado, marca `needsAuth` (o popup pede acesso) e, só perto de
 * lotar (95%), apara o mais antigo para o Chrome não recusar gravações.
 */
export async function guardStorage(
  io: GuardIo,
  drive: DriveDeps,
  options: GuardOptions,
): Promise<GuardOutcome> {
  const state = await io.loadState();
  const before = await io.usage();
  const belowLimit = before.percent < options.limitPercent;
  if (belowLimit && !options.interactive) {
    if (state.needsAuth) await io.saveState({ ...state, needsAuth: false });
    return { kind: 'ok' };
  }

  // Sem permissão ainda? Descobre sem abrir tela (a menos que o usuário tenha clicado).
  const hasToken = options.driveBackup
    ? (await drive.getToken(options.interactive)) !== null
    : false;
  const action = options.interactive
    ? hasToken
      ? 'archive'
      : 'none'
    : decideGuard(before.usedBytes, before.quotaBytes, options.limitPercent, hasToken);

  if (action === 'none') {
    if (!hasToken && options.driveBackup && !state.needsAuth && !belowLimit) {
      await io.saveState({ ...state, needsAuth: true });
      return { kind: 'needs-auth' };
    }
    return { kind: belowLimit || !options.driveBackup ? 'ok' : 'needs-auth' };
  }

  let data = await io.read();
  if (action === 'trim') {
    const { remaining } = splitForArchive(data, options.now, 2);
    await io.write(remaining);
    const after = await io.usage();
    return { kind: 'trimmed', percentAfter: after.percent };
  }

  let level: Level = 1;
  let lastName = '';
  let folderId = state.folderId;
  let files = state.files;
  try {
    for (;;) {
      const { archive, remaining } = splitForArchive(data, options.now, level);
      if (archive) {
        lastName = archiveFileName(archive);
        const saved = await saveToDrive(drive, options.interactive, lastName, archive, folderId);
        folderId = saved.folderId;
        files += 1;
        // Só tira do Chrome depois de o Drive confirmar o envio.
        await io.write(remaining);
        data = remaining;
      }
      const after = await io.usage();
      if (after.percent < options.limitPercent || level === 2) {
        await io.saveState({
          ...(folderId ? { folderId } : {}),
          files,
          needsAuth: false,
          ...(lastName
            ? { lastArchiveAt: new Date(options.now).toISOString(), lastFileName: lastName }
            : state.lastArchiveAt
              ? { lastArchiveAt: state.lastArchiveAt, lastFileName: state.lastFileName ?? '' }
              : {}),
        });
        return lastName
          ? { kind: 'archived', fileName: lastName, level, percentAfter: after.percent }
          : { kind: 'ok' };
      }
      level = 2;
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    await io.saveState({
      ...state,
      ...(folderId ? { folderId } : {}),
      files,
      needsAuth: error instanceof DriveAuthError,
      lastError: message,
    });
    return { kind: 'failed', message };
  }
}
