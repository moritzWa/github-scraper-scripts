// Small concurrency limiter with a minimum gap between task starts.
export function createLimiter(concurrency: number, minGapMs = 0) {
  let active = 0;
  let lastStart = 0;
  const waiting: Array<() => void> = [];

  const acquire = async () => {
    if (active >= concurrency) await new Promise<void>((r) => waiting.push(r));
    active++;
    const wait = lastStart + minGapMs - Date.now();
    lastStart = Math.max(Date.now(), lastStart + minGapMs);
    if (wait > 0) await new Promise((r) => setTimeout(r, wait));
  };
  const release = () => {
    active--;
    waiting.shift()?.();
  };

  return async function run<T>(task: () => Promise<T>): Promise<T> {
    await acquire();
    try {
      return await task();
    } finally {
      release();
    }
  };
}

// fetch with retry on network errors, 429 and 5xx (exponential backoff, honors Retry-After).
export async function fetchWithRetry(url: string, init: RequestInit = {}, retries = 4): Promise<Response> {
  let lastErr: unknown;
  for (let attempt = 0; attempt <= retries; attempt++) {
    try {
      const res = await fetch(url, { ...init, signal: AbortSignal.timeout(30000) });
      if (res.ok || (res.status < 500 && res.status !== 429)) return res;
      const retryAfter = Number(res.headers.get("retry-after")) * 1000;
      await new Promise((r) => setTimeout(r, retryAfter || 1500 * 2 ** attempt));
      lastErr = new Error("HTTP " + res.status);
    } catch (err) {
      lastErr = err;
      await new Promise((r) => setTimeout(r, 1500 * 2 ** attempt));
    }
  }
  throw lastErr;
}
