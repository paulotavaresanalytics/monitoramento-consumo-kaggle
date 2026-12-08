import type { SnapshotError } from './types';

export const KAGGLE_ORIGIN = 'https://www.kaggle.com';

export class KaggleError extends Error {
  constructor(
    readonly kind: SnapshotError['kind'],
    message: string,
  ) {
    super(message);
    this.name = 'KaggleError';
  }
}

/** Token anti-CSRF que o Kaggle grava em cookie; vai de volta no cabeçalho `x-xsrf-token`. */
export async function getXsrfToken(): Promise<string> {
  const cookie = await chrome.cookies.get({ url: KAGGLE_ORIGIN, name: 'XSRF-TOKEN' });
  if (!cookie?.value) {
    throw new KaggleError('not-logged-in', 'Faça login no Kaggle neste navegador.');
  }
  return decodeURIComponent(cookie.value);
}

/**
 * Chama uma rota interna do Kaggle: `POST /api/i/<Serviço>/<Método>`.
 * São rotas não documentadas e podem mudar sem aviso.
 */
export async function kaggleCall<T = unknown>(
  service: string,
  method: string,
  body: Record<string, unknown> = {},
): Promise<T> {
  const xsrf = await getXsrfToken();
  let response: Response;
  try {
    response = await fetch(`${KAGGLE_ORIGIN}/api/i/${service}/${method}`, {
      method: 'POST',
      credentials: 'include',
      headers: { 'content-type': 'application/json', 'x-xsrf-token': xsrf },
      body: JSON.stringify(body),
    });
  } catch {
    throw new KaggleError('network', 'Sem conexão com o Kaggle.');
  }
  if (response.status === 401 || response.status === 403) {
    throw new KaggleError('not-logged-in', 'Sessão do Kaggle expirada. Faça login de novo.');
  }
  if (!response.ok) {
    throw new KaggleError('api', `O Kaggle respondeu ${response.status} em ${service}/${method}.`);
  }
  const text = await response.text();
  try {
    return (text ? JSON.parse(text) : {}) as T;
  } catch {
    throw new KaggleError('api', `Resposta inesperada em ${service}/${method}.`);
  }
}

export function toSnapshotError(error: unknown): SnapshotError {
  if (error instanceof KaggleError) return { kind: error.kind, message: error.message };
  return { kind: 'unknown', message: error instanceof Error ? error.message : String(error) };
}
