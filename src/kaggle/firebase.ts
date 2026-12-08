import { KaggleError, kaggleCall } from './client';
import { parseResourceUsage } from './parse';
import type { ResourceUsage } from './types';

/**
 * Leitura do uso ao vivo (CPU, RAM, GPU) de uma sessão interativa, sem precisar da aba do editor.
 *
 * Fluxo (o mesmo que o editor do Kaggle faz):
 *  1. `GetFirebaseAuthToken` → token personalizado do Firebase (vale 1 h);
 *  2. troca por um token de acesso no Identity Toolkit do Google;
 *  3. `UpdateUserKernelFirestoreAuth` com esse token → id da sessão no Firestore;
 *  4. leitura do documento `sessions/<id>/data/ResourceUsage` pela API REST do Firestore.
 *
 * Os tokens ficam só em `chrome.storage.session` (memória do navegador, apagada ao fechar o
 * Chrome). Nunca vão para disco nem para terceiros.
 */

const KERNELS = 'kernels.KernelsService';
const IDENTITY_URL = 'https://identitytoolkit.googleapis.com/v1/accounts:signInWithCustomToken';
const FIRESTORE_URL = 'https://firestore.googleapis.com/v1';
const TOKEN_TTL_MS = 50 * 60 * 1000;

interface Credentials {
  idToken: string;
  sessionId: string;
  projectId: string;
  expiresAt: number;
}

const memory = new Map<number, Credentials>();
const STORAGE_KEY = 'firebaseCredentials';

async function loadStored(): Promise<Record<string, Credentials>> {
  const data = await chrome.storage.session.get(STORAGE_KEY);
  return (data[STORAGE_KEY] as Record<string, Credentials> | undefined) ?? {};
}

async function saveStored(kernelRunId: number, creds: Credentials | null): Promise<void> {
  const all = await loadStored();
  if (creds) all[String(kernelRunId)] = creds;
  else delete all[String(kernelRunId)];
  await chrome.storage.session.set({ [STORAGE_KEY]: all });
}

interface AuthTokenResponse {
  authToken?: string;
}
interface ConfigResponse {
  apiKey?: string;
  projectId?: string;
}
interface SessionIdResponse {
  sessionId?: string;
}

async function signIn(kernelRunId: number): Promise<Credentials> {
  const [{ authToken }, config] = await Promise.all([
    kaggleCall<AuthTokenResponse>(KERNELS, 'GetFirebaseAuthToken', { kernelRunId }),
    kaggleCall<ConfigResponse>(KERNELS, 'GetFirebaseConfig', { kernelRunId }),
  ]);
  if (!authToken || !config.apiKey || !config.projectId) {
    throw new KaggleError('api', 'O Kaggle não devolveu as credenciais do Firebase.');
  }
  const response = await fetch(`${IDENTITY_URL}?key=${encodeURIComponent(config.apiKey)}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ token: authToken, returnSecureToken: true }),
  });
  if (!response.ok)
    throw new KaggleError('api', `Falha no login do Firebase (${response.status}).`);
  const { idToken } = (await response.json()) as { idToken?: string };
  if (!idToken) throw new KaggleError('api', 'Login do Firebase sem token de acesso.');

  const { sessionId } = await kaggleCall<SessionIdResponse>(
    KERNELS,
    'UpdateUserKernelFirestoreAuth',
    {
      firebaseIdToken: idToken,
      kernelRunId,
    },
  );
  if (!sessionId) throw new KaggleError('api', 'O Kaggle não devolveu o id da sessão.');

  return { idToken, sessionId, projectId: config.projectId, expiresAt: Date.now() + TOKEN_TTL_MS };
}

async function credentialsFor(kernelRunId: number, force = false): Promise<Credentials> {
  if (!force) {
    const cached = memory.get(kernelRunId) ?? (await loadStored())[String(kernelRunId)];
    if (cached && cached.expiresAt > Date.now()) {
      memory.set(kernelRunId, cached);
      return cached;
    }
  }
  const fresh = await signIn(kernelRunId);
  memory.set(kernelRunId, fresh);
  await saveStored(kernelRunId, fresh);
  return fresh;
}

async function readDocument(creds: Credentials): Promise<Response> {
  const url = `${FIRESTORE_URL}/projects/${creds.projectId}/databases/(default)/documents/sessions/${creds.sessionId}/data/ResourceUsage`;
  return fetch(url, { headers: { authorization: `Bearer ${creds.idToken}` } });
}

/**
 * Último `ResourceUsage` da sessão, ou `null` se o documento ainda não existe
 * (acontece nos primeiros segundos da sessão).
 */
export async function fetchResourceUsage(kernelRunId: number): Promise<ResourceUsage | null> {
  let creds = await credentialsFor(kernelRunId);
  let response = await readDocument(creds);
  if (response.status === 401 || response.status === 403) {
    creds = await credentialsFor(kernelRunId, true);
    response = await readDocument(creds);
  }
  if (response.status === 404) return null;
  if (!response.ok) throw new KaggleError('api', `Firestore respondeu ${response.status}.`);
  return parseResourceUsage(await response.json());
}

/** Esquece os tokens de sessões que já acabaram. */
export async function forgetCredentialsExcept(activeRunIds: number[]): Promise<void> {
  const keep = new Set(activeRunIds.map(String));
  for (const id of [...memory.keys()]) if (!keep.has(String(id))) memory.delete(id);
  const all = await loadStored();
  let changed = false;
  for (const id of Object.keys(all)) {
    if (!keep.has(id)) {
      delete all[id];
      changed = true;
    }
  }
  if (changed) await chrome.storage.session.set({ [STORAGE_KEY]: all });
}
