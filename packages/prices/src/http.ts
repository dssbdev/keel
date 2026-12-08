// A thin fetch wrapper and an in-memory TTL cache, ported from the Terminal's lib/http.js and
// lib/cache.js: timeouts, retries with backoff on 429/5xx, per-host pacing, browser-like
// headers, stale-on-error and in-flight dedup. Native fetch only, no dependency.

export const BROWSER_UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/128.0.0.0 Safari/537.36";

/** Minimum milliseconds between two requests to the same host. */
const HOST_MIN_INTERVAL: Record<string, number> = { "query1.finance.yahoo.com": 80, "query2.finance.yahoo.com": 80, "api.frankfurter.dev": 50 };

export class HttpError extends Error {
  constructor(
    readonly status: number,
    readonly url: string,
    readonly body: string,
  ) {
    super(`HTTP ${status} for ${url}`);
  }
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const hosts = new Map<string, { chain: Promise<void>; last: number }>();

function pace(host: string): Promise<void> {
  const min = HOST_MIN_INTERVAL[host] ?? 0;
  const st = hosts.get(host) ?? { chain: Promise.resolve(), last: 0 };
  const turn = st.chain.then(async () => {
    const wait = st.last + min - Date.now();
    if (wait > 0) await sleep(wait);
    st.last = Date.now();
  });
  st.chain = turn.catch(() => {});
  hosts.set(host, st);
  return turn;
}

export type RequestOpts = { headers?: Record<string, string>; timeoutMs?: number; retries?: number };

export async function request(url: string, o: RequestOpts = {}): Promise<Response> {
  const { timeoutMs = 20_000, retries = 2 } = o;
  const host = new URL(url).host;
  const headers = { "User-Agent": BROWSER_UA, Accept: "application/json, text/plain, */*", "Accept-Language": "en-US,en;q=0.9", ...o.headers };
  let lastErr: unknown;
  for (let attempt = 0; attempt <= retries; attempt++) {
    await pace(host);
    try {
      const res = await fetch(url, { redirect: "follow", headers, signal: AbortSignal.timeout(timeoutMs) });
      if (res.ok) return res;
      const body = await res.text().catch(() => "");
      lastErr = new HttpError(res.status, url, body.slice(0, 500));
      const retryable = res.status === 429 || res.status >= 500;
      if (!retryable || attempt === retries) throw lastErr;
      const after = Number(res.headers.get("retry-after"));
      await sleep(after > 0 ? after * 1000 : 800 * 2 ** attempt);
    } catch (err) {
      if (err instanceof HttpError) throw err;
      lastErr = err;
      if (attempt === retries) throw err;
      await sleep(800 * 2 ** attempt);
    }
  }
  throw lastErr;
}

export async function fetchJson<T = unknown>(url: string, o?: RequestOpts): Promise<T> {
  return (await request(url, o)).json() as Promise<T>;
}

export async function fetchText(url: string, o?: RequestOpts): Promise<string> {
  return (await request(url, { ...o, headers: { Accept: "text/html, application/xml, text/plain, */*", ...o?.headers } })).text();
}

// ── cache ───────────────────────────────────────────────────────────────────
type Entry = { data: unknown; expires: number };
// On globalThis so a Next.js dev reload keeps the Yahoo session and the 60 s quotes.
const g = globalThis as unknown as { __btPriceCache?: Map<string, Entry>; __btPriceInflight?: Map<string, Promise<unknown>> };
const store = (g.__btPriceCache ??= new Map());
const inflight = (g.__btPriceInflight ??= new Map());

/** A fresh entry is returned as is; an expired one is refetched, and kept (stale) when the
 *  fetch fails; with no entry a failure throws. `force` ignores a fresh entry. */
export async function cached<T>(key: string, ttlMs: number, fetcher: () => Promise<T>, force = false): Promise<T> {
  const hit = store.get(key);
  if (hit && !force && hit.expires > Date.now()) return hit.data as T;
  const running = inflight.get(key);
  if (running) return running as Promise<T>;
  const p = (async () => {
    try {
      const data = await fetcher();
      store.set(key, { data, expires: Date.now() + ttlMs });
      return data;
    } catch (err) {
      if (hit && !force) return hit.data as T;
      throw err;
    } finally {
      inflight.delete(key);
    }
  })();
  inflight.set(key, p);
  return p;
}

const LISBON = new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Lisbon", year: "numeric", month: "2-digit", day: "2-digit" });

/** The Lisbon calendar day (YYYY-MM-DD) of an instant in ms; today when null. */
export function lisbonDay(ms: number | null = null): string {
  const parts = LISBON.formatToParts(ms === null ? new Date() : new Date(ms));
  const get = (type: string) => parts.find((p) => p.type === type)?.value ?? "";
  return `${get("year")}-${get("month")}-${get("day")}`;
}

export const errText = (e: unknown) => (e instanceof Error ? e.message : String(e));
