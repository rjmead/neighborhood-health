export interface FetchOptions {
  userAgent: string;
  timeoutMs: number;
  retries?: number;
}

/** GET with a timeout, a User-Agent, and simple retry on network errors / 5xx / 429. */
export async function fetchWithRetry(url: string, opts: FetchOptions): Promise<Response> {
  const retries = opts.retries ?? 2;
  let lastError: unknown;
  for (let attempt = 0; attempt <= retries; attempt++) {
    try {
      const res = await fetch(url, {
        headers: { 'User-Agent': opts.userAgent, Accept: 'application/json' },
        signal: AbortSignal.timeout(opts.timeoutMs),
      });
      if (res.ok) return res;
      if (res.status !== 429 && res.status < 500) {
        throw new Error(`HTTP ${res.status} for ${url}: ${(await res.text()).slice(0, 300)}`);
      }
      lastError = new Error(`HTTP ${res.status} for ${url}`);
    } catch (err) {
      lastError = err;
      if (err instanceof Error && err.message.startsWith('HTTP 4')) throw err;
    }
    if (attempt < retries) await new Promise((r) => setTimeout(r, 1000 * 2 ** attempt));
  }
  throw lastError instanceof Error ? lastError : new Error(String(lastError));
}

export async function fetchJson<T>(url: string, opts: FetchOptions): Promise<T> {
  return (await fetchWithRetry(url, opts)).json() as Promise<T>;
}

export async function fetchText(url: string, opts: FetchOptions): Promise<string> {
  return (await fetchWithRetry(url, opts)).text();
}
