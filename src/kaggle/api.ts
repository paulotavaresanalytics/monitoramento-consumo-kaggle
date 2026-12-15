import { kaggleCall } from './client';
import { parseQuota, parseSeconds, parseSessions } from './parse';
import type { CommitRun, QuotaSnapshot, SessionInfo, SessionLimits } from './types';

const KERNELS = 'kernels.KernelsService';

export function fetchQuota(): Promise<QuotaSnapshot> {
  return kaggleCall(KERNELS, 'GetAcceleratorQuotaStatistics').then(parseQuota);
}

export function fetchSessions(): Promise<{ sessions: SessionInfo[]; limits: SessionLimits }> {
  return kaggleCall(KERNELS, 'ListKernelSessions').then(parseSessions);
}

interface UserResponse {
  id?: number;
}

interface SearchResponse {
  documents?: { id?: number | string; title?: string }[];
}

interface VersionsResponse {
  items?: {
    run?: { workerUptimeSeconds?: number | string; dateCreated?: string };
    version?: { versionType?: string };
  }[];
}

/** Notebooks do usuário (aba "Your Work"), do mais recente para o mais antigo. */
export async function fetchMyKernels(limit = 100): Promise<{ id: number; title: string }[]> {
  const me = await kaggleCall<UserResponse>('users.UsersService', 'GetCurrentUser');
  if (!me.id) return [];
  const result = await kaggleCall<SearchResponse>(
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
      title: typeof d.title === 'string' && d.title ? d.title : `notebook ${d.id}`,
    }))
    .filter((d) => Number.isFinite(d.id));
}

/** Ids dos notebooks do usuário, do mais recente para o mais antigo. */
export async function fetchMyKernelIds(limit = 100): Promise<number[]> {
  return (await fetchMyKernels(limit)).map((k) => k.id);
}

/** Execuções salvas (commits) de um notebook, com o tempo real do worker. */
export async function fetchCommitRuns(kernelId: number, title?: string): Promise<CommitRun[]> {
  const result = await kaggleCall<VersionsResponse>(KERNELS, 'ListKernelVersions', { kernelId });
  const runs: CommitRun[] = [];
  for (const item of result.items ?? []) {
    const startedAt = item.run?.dateCreated;
    if (!startedAt) continue;
    runs.push({
      kernelId,
      workerUptimeSeconds: parseSeconds(item.run?.workerUptimeSeconds),
      startedAt,
      ...(title ? { title } : {}),
    });
  }
  return runs;
}
