import { backfill, collect, ingest, recordError, type Config, type IngestBody } from './collect';
import { KaggleClient } from './kaggle';
import { buildSummary } from './summary';

export interface Env {
  DB: D1Database;
  /** Cabeçalho `Cookie` completo do kaggle.com logado. */
  KAGGLE_COOKIE: string;
  /** Senha que a extensão usa para ler `/api/summary`. */
  READ_TOKEN: string;
  /** Senha do repórter dentro do notebook (opcional). */
  INGEST_TOKEN?: string;
  RETENTION_HOURS?: string;
  BACKFILL_BATCH?: string;
}

const MINUTE_CRON = '* * * * *';

const configFrom = (env: Env, now: number): Config => ({
  now,
  retentionMs: Math.max(1, Number(env.RETENTION_HOURS) || 24) * 3_600_000,
  backfillBatch: Math.max(1, Math.min(10, Number(env.BACKFILL_BATCH) || 8)),
});

const CORS: Record<string, string> = {
  'access-control-allow-origin': '*',
  'access-control-allow-headers': 'authorization, content-type',
  'access-control-allow-methods': 'GET, POST, OPTIONS',
  'access-control-max-age': '86400',
};

const json = (data: unknown, status = 200): Response =>
  new Response(JSON.stringify(data), {
    status,
    headers: {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'no-store',
      ...CORS,
    },
  });

/** Compara senhas sem vazar o tamanho nem o ponto da diferença. */
async function sameToken(given: string, expected: string | undefined): Promise<boolean> {
  if (!expected) return false;
  const encoder = new TextEncoder();
  const [a, b] = await Promise.all([
    crypto.subtle.digest('SHA-256', encoder.encode(given)),
    crypto.subtle.digest('SHA-256', encoder.encode(expected)),
  ]);
  const x = new Uint8Array(a);
  const y = new Uint8Array(b);
  let diff = 0;
  for (let i = 0; i < x.length; i++) diff |= (x[i] ?? 0) ^ (y[i] ?? 0);
  return diff === 0;
}

const bearer = (request: Request): string =>
  /^Bearer\s+(.+)$/i.exec(request.headers.get('authorization') ?? '')?.[1] ?? '';

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);
    if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: CORS });
    const now = Date.now();

    if (url.pathname === '/api/summary' && request.method === 'GET') {
      if (!(await sameToken(bearer(request), env.READ_TOKEN))) {
        return json({ error: 'não autorizado' }, 401);
      }
      return json(await buildSummary(env.DB, now, configFrom(env, now).retentionMs / 3_600_000));
    }

    if (url.pathname === '/ingest' && request.method === 'POST') {
      if (!(await sameToken(bearer(request), env.INGEST_TOKEN))) {
        return json({ error: 'não autorizado' }, 401);
      }
      let body: IngestBody;
      try {
        body = (await request.json()) as IngestBody;
      } catch {
        return json({ error: 'JSON inválido' }, 400);
      }
      const result = await ingest(env.DB, body, configFrom(env, now));
      return json(result, result.ok ? 200 : 400);
    }

    if (url.pathname === '/') return json({ name: 'kaggle-monitor-collector', ok: true });
    return json({ error: 'não encontrado' }, 404);
  },

  async scheduled(controller: ScheduledController, env: Env): Promise<void> {
    const now = Date.now();
    const cfg = configFrom(env, now);
    try {
      const api = new KaggleClient(env.KAGGLE_COOKIE);
      if (controller.cron === MINUTE_CRON) await collect(env.DB, api, cfg);
      else await backfill(env.DB, api, cfg);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      console.error('[coletor] falha:', message);
      await recordError(env.DB, message, now).catch(() => undefined);
    }
  },
} satisfies ExportedHandler<Env>;
