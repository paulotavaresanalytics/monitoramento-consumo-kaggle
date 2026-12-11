import {
  parseQuota,
  parseResourceUsage,
  parseSeconds,
  parseSessions,
} from '../../src/kaggle/parse';
import type {
  QuotaSnapshot,
  ResourceUsage,
  SessionInfo,
  SessionLimits,
} from '../../src/kaggle/types';

/** Cliente do Kaggle para o coletor: mesmas rotas internas da extensão, com o cookie em segredo. */

const ORIGIN = 'https://www.kaggle.com';
const KERNELS = 'kernels.KernelsService';
const IDENTITY_URL = 'https://identitytoolkit.googleapis.com/v1/accounts:signInWithCustomToken';
const FIRESTORE_URL = 'https://firestore.googleapis.com/v1';
export const TOKEN_TTL_MS = 50 * 60 * 1000;

export class KaggleHttpError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
    this.name = 'KaggleHttpError';
  }
}

export interface FirebaseCreds {
  idToken: string;
  sessionId: string;
  projectId: string;
  expiresAt: number;
}

export interface VersionItem {
  kernelId: number;
  startedAt: number;
  uptimeSeconds: number;
}

/** O que o coletor precisa do Kaggle; os testes usam uma versão falsa. */
export interface KaggleApi {
  quota(): Promise<QuotaSnapshot>;
  sessions(): Promise<{ sessions: SessionInfo[]; limits: SessionLimits }>;
  /** Credenciais novas do Firebase para uma sessão interativa (5 chamadas). */
  signIn(kernelRunId: number): Promise<FirebaseCreds>;
  /** `null` se o documento ainda não existe; `'expired'` se o token não vale mais. */
  readUsage(creds: FirebaseCreds): Promise<ResourceUsage | null | 'expired'>;
  myKernels(limit: number): Promise<{ id: number; title: string }[]>;
  versions(kernelId: number): Promise<VersionItem[]>;
}

/** Valor do cookie `XSRF-TOKEN` dentro do cabeçalho `Cookie` colado pelo usuário. */
export function xsrfFromCookie(cookieHeader: string): string {
  const match = /(?:^|;\s*)XSRF-TOKEN=([^;]+)/.exec(cookieHeader);
  if (!match?.[1]) throw new Error('O segredo KAGGLE_COOKIE não tem o cookie XSRF-TOKEN.');
  return decodeURIComponent(match[1]);
}

export class KaggleClient implements KaggleApi {
  private readonly xsrf: string;

  constructor(
    private readonly cookie: string,
    private readonly fetcher: typeof fetch = fetch,
  ) {
    this.xsrf = xsrfFromCookie(cookie);
  }

  private async call<T>(service: string, method: string, body: object = {}): Promise<T> {
    const response = await this.fetcher(`${ORIGIN}/api/i/${service}/${method}`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-xsrf-token': this.xsrf,
        cookie: this.cookie,
        origin: ORIGIN,
        referer: `${ORIGIN}/`,
      },
      body: JSON.stringify(body),
    });
    if (response.status === 401 || response.status === 403) {
      throw new KaggleHttpError(
        response.status,
        'O cookie do Kaggle expirou ou foi recusado. Atualize o segredo KAGGLE_COOKIE.',
      );
    }
    if (!response.ok) {
      throw new KaggleHttpError(
        response.status,
        `O Kaggle respondeu ${response.status} em ${service}/${method}.`,
      );
    }
    const text = await response.text();
    return (text ? JSON.parse(text) : {}) as T;
  }

  quota(): Promise<QuotaSnapshot> {
    return this.call(KERNELS, 'GetAcceleratorQuotaStatistics').then(parseQuota);
  }

  sessions(): Promise<{ sessions: SessionInfo[]; limits: SessionLimits }> {
    return this.call(KERNELS, 'ListKernelSessions').then(parseSessions);
  }

  async signIn(kernelRunId: number): Promise<FirebaseCreds> {
    const [auth, config] = await Promise.all([
      this.call<{ authToken?: string }>(KERNELS, 'GetFirebaseAuthToken', { kernelRunId }),
      this.call<{ apiKey?: string; projectId?: string }>(KERNELS, 'GetFirebaseConfig', {
        kernelRunId,
      }),
    ]);
    if (!auth.authToken || !config.apiKey || !config.projectId) {
      throw new Error('O Kaggle não devolveu as credenciais do Firebase.');
    }
    const login = await this.fetcher(`${IDENTITY_URL}?key=${encodeURIComponent(config.apiKey)}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ token: auth.authToken, returnSecureToken: true }),
    });
    if (!login.ok) throw new Error(`Falha no login do Firebase (${login.status}).`);
    const { idToken } = (await login.json()) as { idToken?: string };
    if (!idToken) throw new Error('Login do Firebase sem token de acesso.');
    const { sessionId } = await this.call<{ sessionId?: string }>(
      KERNELS,
      'UpdateUserKernelFirestoreAuth',
      { firebaseIdToken: idToken, kernelRunId },
    );
    if (!sessionId) throw new Error('O Kaggle não devolveu o id da sessão.');
    return {
      idToken,
      sessionId,
      projectId: config.projectId,
      expiresAt: Date.now() + TOKEN_TTL_MS,
    };
  }

  async readUsage(creds: FirebaseCreds): Promise<ResourceUsage | null | 'expired'> {
    const url = `${FIRESTORE_URL}/projects/${creds.projectId}/databases/(default)/documents/sessions/${creds.sessionId}/data/ResourceUsage`;
    const response = await this.fetcher(url, {
      headers: { authorization: `Bearer ${creds.idToken}` },
    });
    if (response.status === 401 || response.status === 403) return 'expired';
    if (response.status === 404) return null;
    if (!response.ok) throw new Error(`Firestore respondeu ${response.status}.`);
    return parseResourceUsage(await response.json());
  }

  async myKernels(limit: number): Promise<{ id: number; title: string }[]> {
    const me = await this.call<{ id?: number }>('users.UsersService', 'GetCurrentUser');
    if (!me.id) return [];
    const result = await this.call<{ documents?: { id?: number | string; title?: string }[] }>(
      'search.SearchContentService',
      'ListSearchContent',
      {
        pageToken: '',
        pageSize: limit,
        skip: 0,
        canonicalOrderBy: 'LIST_SEARCH_CONTENT_ORDER_BY_DATE_UPDATED',
        filters: {
          query: '',
          documentTypes: ['KERNEL'],
          listType: 'LIST_TYPE_YOUR_WORK',
          privacy: 'ALL',
          ownerType: 'OWNER_TYPE_UNSPECIFIED',
          tagIds: [],
          competitionIds: [],
          sharedViaGroups: [],
          ownerUserId: me.id,
        },
      },
    );
    return (result.documents ?? [])
      .map((d) => ({
        id: Number(d.id),
        title: typeof d.title === 'string' ? d.title : '(sem título)',
      }))
      .filter((d) => Number.isFinite(d.id));
  }

  async versions(kernelId: number): Promise<VersionItem[]> {
    const result = await this.call<{
      items?: { run?: { workerUptimeSeconds?: number | string; dateCreated?: string } }[];
    }>(KERNELS, 'ListKernelVersions', { kernelId });
    const items: VersionItem[] = [];
    for (const item of result.items ?? []) {
      const created = item.run?.dateCreated ? Date.parse(item.run.dateCreated) : NaN;
      if (!Number.isFinite(created)) continue;
      items.push({
        kernelId,
        startedAt: created,
        uptimeSeconds: parseSeconds(item.run?.workerUptimeSeconds),
      });
    }
    return items;
  }
}
