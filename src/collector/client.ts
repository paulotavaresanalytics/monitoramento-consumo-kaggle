import type { CollectorSummary } from '../kaggle/aggregate';

/** Aceita só https (ou http em localhost, para testes) e devolve a origem do coletor. */
export function normalizeCollectorUrl(input: string): string | null {
  const text = input.trim();
  if (!text) return null;
  try {
    const url = new URL(text);
    const local = url.hostname === 'localhost' || url.hostname === '127.0.0.1';
    if (url.protocol !== 'https:' && !(local && url.protocol === 'http:')) return null;
    return url.origin;
  } catch {
    return null;
  }
}

/** Lê o resumo do coletor. O token vai só no cabeçalho `Authorization`. */
export async function fetchCollectorSummary(
  baseUrl: string,
  token: string,
): Promise<CollectorSummary> {
  const origin = normalizeCollectorUrl(baseUrl);
  if (!origin) throw new Error('Endereço do coletor inválido (use https://…).');
  if (!token.trim()) throw new Error('Informe a senha de leitura do coletor.');
  let response: Response;
  try {
    response = await fetch(`${origin}/api/summary`, {
      headers: { authorization: `Bearer ${token.trim()}` },
      cache: 'no-store',
    });
  } catch {
    throw new Error('Não consegui falar com o coletor.');
  }
  if (response.status === 401) throw new Error('O coletor recusou a senha de leitura.');
  if (!response.ok) throw new Error(`O coletor respondeu ${response.status}.`);
  const data = (await response.json()) as Partial<CollectorSummary>;
  if (data.version !== 1 || !data.windows) throw new Error('Resposta inesperada do coletor.');
  return data as CollectorSummary;
}
