import type {
  GpuUsage,
  QuotaBucket,
  QuotaSnapshot,
  ResourceUsage,
  SessionInfo,
  SessionLimits,
  SessionType,
} from './types';

type Json = Record<string, unknown>;

const asObject = (v: unknown): Json => (v && typeof v === 'object' ? (v as Json) : {});
const asNumber = (v: unknown, fallback = 0): number => {
  const n = typeof v === 'string' ? Number(v) : typeof v === 'number' ? v : NaN;
  return Number.isFinite(n) ? n : fallback;
};

/** "108000s" ou "360.216s" → segundos. Aceita número puro. */
export function parseSeconds(value: unknown): number {
  if (typeof value === 'number') return Number.isFinite(value) ? value : 0;
  if (typeof value !== 'string') return 0;
  const match = /^(-?\d+(?:\.\d+)?)s?$/.exec(value.trim());
  return match ? Number(match[1]) : 0;
}

function parseBucket(raw: unknown): QuotaBucket {
  const o = asObject(raw);
  const total = parseSeconds(o.totalTimeAllowed);
  const used = parseSeconds(o.timeUsed);
  const reserved = parseSeconds(o.timeReserved);
  return {
    totalSeconds: total,
    usedSeconds: used,
    reservedSeconds: reserved,
    remainingSeconds: Math.max(0, total - used - reserved),
  };
}

/** Resposta de `GetAcceleratorQuotaStatistics`. */
export function parseQuota(raw: unknown): QuotaSnapshot {
  const o = asObject(raw);
  return {
    refreshAt: typeof o.quotaRefreshTime === 'string' ? o.quotaRefreshTime : '',
    gpu: parseBucket(o.gpuQuota),
    tpu: parseBucket(o.tpuQuota),
  };
}

const EMPTY_LIMITS: SessionLimits = {
  gpuInteractive: 0,
  gpuBatch: 0,
  cpuInteractive: 0,
  cpuBatch: 0,
  tpuInteractive: 0,
  tpuBatch: 0,
};

/** Resposta de `ListKernelSessions`. */
export function parseSessions(raw: unknown): { sessions: SessionInfo[]; limits: SessionLimits } {
  const o = asObject(raw);
  const limitsRaw = asObject(o.quotaLimits);
  const limits: SessionLimits = { ...EMPTY_LIMITS };
  for (const key of Object.keys(EMPTY_LIMITS) as (keyof SessionLimits)[]) {
    limits[key] = asNumber(limitsRaw[key]);
  }
  const list = Array.isArray(o.sessions) ? o.sessions : [];
  const sessions: SessionInfo[] = list.map((item) => {
    const s = asObject(item);
    const type: SessionType = s.type === 'BATCH' ? 'BATCH' : 'INTERACTIVE';
    const info: SessionInfo = {
      kernelId: asNumber(s.kernelId),
      kernelRunId: asNumber(s.kernelRunId),
      type,
      title: typeof s.title === 'string' ? s.title : '(sem título)',
      dateCreated: typeof s.dateCreated === 'string' ? s.dateCreated : '',
    };
    if (typeof s.accelerator === 'string' && s.accelerator) info.accelerator = s.accelerator;
    return info;
  });
  return { sessions, limits };
}

/** Converte um valor no formato do Firestore REST para um valor simples. */
export function fromFirestoreValue(value: unknown): unknown {
  const v = asObject(value);
  if ('nullValue' in v) return null;
  if ('booleanValue' in v) return Boolean(v.booleanValue);
  if ('integerValue' in v) return asNumber(v.integerValue);
  if ('doubleValue' in v) return asNumber(v.doubleValue);
  if ('stringValue' in v) return String(v.stringValue);
  if ('timestampValue' in v) return String(v.timestampValue);
  if ('arrayValue' in v) {
    const values = asObject(v.arrayValue).values;
    return Array.isArray(values) ? values.map(fromFirestoreValue) : [];
  }
  if ('mapValue' in v) return fromFirestoreFields(asObject(v.mapValue).fields);
  return undefined;
}

export function fromFirestoreFields(fields: unknown): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(asObject(fields))) {
    out[key] = fromFirestoreValue(value);
  }
  return out;
}

/** Documento `sessions/<id>/data/ResourceUsage` (resposta do Firestore REST). */
export function parseResourceUsage(document: unknown): ResourceUsage {
  const f = fromFirestoreFields(asObject(document).fields);
  const gpusRaw = Array.isArray(f.gpus) ? f.gpus : [];
  const gpus: GpuUsage[] = gpusRaw.map((g) => {
    const o = asObject(g);
    return {
      usagePercent: asNumber(o.usagePercent),
      memoryUsageBytes: asNumber(o.memoryUsageBytes),
      memoryLimitBytes: asNumber(o.memoryLimitBytes),
    };
  });
  const str = (k: string): string => (typeof f[k] === 'string' ? (f[k] as string) : '');
  return {
    cpuPct: asNumber(f.cpuPct),
    ramBytes: asNumber(f.ramBytes),
    ramLimitBytes: asNumber(f.ramLimitBytes),
    diskBytes: asNumber(f.diskBytes),
    gpuPct: asNumber(f.gpuPct),
    gpuMemoryBytes: asNumber(f.gpuMemoryBytes),
    gpuMemoryLimitBytes: asNumber(f.gpuMemoryLimitBytes),
    gpus,
    sampleTime: str('sampleTime'),
    executionStartTime: str('executionStartTime'),
    maxExecutionSeconds: parseSeconds(f.maxExecutionTime),
    idleTimeoutTime: str('idleTimeoutTime'),
  };
}
