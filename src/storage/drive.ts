/**
 * Google Drive: cria a pasta "App de Consumo - Kaggle" e guarda ali os JSON de consumo.
 * Usa só o escopo `drive.file` (o app enxerga apenas o que ele mesmo criou), por isso a pasta
 * e os arquivos aparecem normalmente no Drive do usuário. Sem Chrome aqui: tudo vem de `deps`.
 */

export const FOLDER_NAME = 'App de Consumo - Kaggle';
export const DRIVE_SCOPE = 'https://www.googleapis.com/auth/drive.file';

const API = 'https://www.googleapis.com/drive/v3/files';
const UPLOAD = 'https://www.googleapis.com/upload/drive/v3/files';
const FOLDER_MIME = 'application/vnd.google-apps.folder';

export interface DriveDeps {
  fetch: typeof fetch;
  /** Token OAuth do usuário; `interactive` abre a tela de permissão do Google. `null` se não há. */
  getToken(interactive: boolean): Promise<string | null>;
  /** Apaga o token do cache do Chrome (quando o Drive o recusa). */
  removeToken(token: string): Promise<void>;
}

export class DriveError extends Error {
  constructor(
    message: string,
    readonly status?: number,
  ) {
    super(message);
    this.name = 'DriveError';
  }
}

export class DriveAuthError extends DriveError {
  constructor(message = 'Sem permissão para o Google Drive.') {
    super(message);
    this.name = 'DriveAuthError';
  }
}

async function request(
  deps: DriveDeps,
  interactive: boolean,
  url: string,
  init: RequestInit = {},
): Promise<Response> {
  for (let attempt = 0; attempt < 2; attempt++) {
    const token = await deps.getToken(interactive);
    if (!token) throw new DriveAuthError();
    const response = await deps.fetch(url, {
      ...init,
      headers: {
        ...(init.headers as Record<string, string> | undefined),
        Authorization: `Bearer ${token}`,
      },
    });
    if (response.status === 401 && attempt === 0) {
      await deps.removeToken(token);
      continue;
    }
    if (response.status === 401 || response.status === 403) {
      const detail = await response.text().catch(() => '');
      throw new DriveAuthError(
        `O Drive recusou o acesso (${response.status}). ${detail.slice(0, 200)}`,
      );
    }
    if (!response.ok) {
      const detail = await response.text().catch(() => '');
      throw new DriveError(
        `Drive respondeu ${response.status}. ${detail.slice(0, 200)}`,
        response.status,
      );
    }
    return response;
  }
  throw new DriveAuthError();
}

/** Devolve o id da pasta, criando-a se não existir (ou se o usuário a apagou). */
export async function ensureFolder(
  deps: DriveDeps,
  interactive: boolean,
  cachedId?: string,
): Promise<string> {
  if (cachedId) {
    try {
      const check = await request(
        deps,
        interactive,
        `${API}/${encodeURIComponent(cachedId)}?fields=id,trashed`,
      );
      const info = (await check.json()) as { id?: string; trashed?: boolean };
      if (info.id && !info.trashed) return info.id;
    } catch (error) {
      if (error instanceof DriveAuthError) throw error;
      // 404: a pasta foi apagada; procura ou cria outra.
    }
  }
  const query = `name = '${FOLDER_NAME}' and mimeType = '${FOLDER_MIME}' and trashed = false`;
  const found = await request(
    deps,
    interactive,
    `${API}?q=${encodeURIComponent(query)}&fields=files(id)&pageSize=1&spaces=drive`,
  );
  const list = (await found.json()) as { files?: { id: string }[] };
  const existing = list.files?.[0]?.id;
  if (existing) return existing;
  const created = await request(deps, interactive, `${API}?fields=id`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name: FOLDER_NAME, mimeType: FOLDER_MIME }),
  });
  const folder = (await created.json()) as { id?: string };
  if (!folder.id) throw new DriveError('O Drive não devolveu o id da pasta criada.');
  return folder.id;
}

/** Envia um JSON para dentro da pasta. */
export async function uploadJson(
  deps: DriveDeps,
  interactive: boolean,
  folderId: string,
  name: string,
  data: unknown,
): Promise<string> {
  const boundary = `kaggle-monitor-${Math.random().toString(36).slice(2)}`;
  const metadata = JSON.stringify({ name, parents: [folderId], mimeType: 'application/json' });
  const body =
    `--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${metadata}\r\n` +
    `--${boundary}\r\nContent-Type: application/json\r\n\r\n${JSON.stringify(data)}\r\n` +
    `--${boundary}--`;
  const response = await request(deps, interactive, `${UPLOAD}?uploadType=multipart&fields=id`, {
    method: 'POST',
    headers: { 'Content-Type': `multipart/related; boundary=${boundary}` },
    body,
  });
  const file = (await response.json()) as { id?: string };
  if (!file.id) throw new DriveError('O Drive não confirmou o arquivo enviado.');
  return file.id;
}

export interface DriveResult {
  folderId: string;
  fileId: string;
  name: string;
}

export async function saveToDrive(
  deps: DriveDeps,
  interactive: boolean,
  name: string,
  data: unknown,
  cachedFolderId?: string,
): Promise<DriveResult> {
  const folderId = await ensureFolder(deps, interactive, cachedFolderId);
  const fileId = await uploadJson(deps, interactive, folderId, name, data);
  return { folderId, fileId, name };
}
