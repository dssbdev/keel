// Yahoo Finance quotes and price history for the portfolio (SPEC §3.14, §9.2): the Terminal's
// server/sources/yahoo.js ported to TypeScript and trimmed to what Keel needs.
//
// Endpoints (verified in the Terminal 2026-09-07):
//   cookie + crumb  v7 quote (≤200 symbols): the primary batch quote
//   keyless         v7 spark (≤20 symbols): the fallback; v8 chart: price history
//
// The cookie + crumb session comes from fc.yahoo.com → getcrumb, is kept in memory for 30
// days and refreshed once on HTTP 401/403. Quotes are cached 60 s. `currency` is kept as Yahoo
// gives it: London listings often quote in pence ("GBp", sometimes "GBX", normalised to
// "GBp"), so a close of 7,412 there means £74.12. `isPence` tells the caller.

import { BROWSER_UA, HttpError, cached, fetchJson, fetchText } from "./http.ts";

const Q1 = "https://query1.finance.yahoo.com";
const Q2 = "https://query2.finance.yahoo.com";
const SESSION_TTL = 30 * 24 * 3600_000;
const QUOTE_TTL = 60_000;
const V7_CHUNK = 200;
const SPARK_CHUNK = 20;

export type QuoteType = "stock" | "etf" | "index" | "future" | "currency" | "crypto" | "fund" | "other";

export type Quote = {
  symbol: string;
  name: string;
  type: QuoteType;
  /** As Yahoo gives it ("EUR", "USD", "GBp" = pence). */
  currency: string | null;
  exchange: string | null;
  price: number | null;
  change: number | null;
  changePct: number | null;
  prevClose: number | null;
  marketState: string | null;
  /** The regular market time, ms. */
  time: number | null;
};

export type Bar = { t: number; o: number | null; h: number | null; l: number | null; c: number; v: number | null };
export type ChartRange = "1d" | "5d" | "1mo" | "3mo" | "6mo" | "1y" | "5y" | "max";
export type Chart = { symbol: string; range: ChartRange; interval: string; currency: string | null; name: string; price: number | null; prevClose: number | null; changePct: number | null; bars: Bar[] };

/** UI range → Yahoo params + cache TTL (ms). */
const CHART_RANGES: Record<ChartRange, { range?: string; period1?: number; interval: string; ttl: number }> = {
  "1d": { range: "1d", interval: "5m", ttl: 60_000 },
  "5d": { range: "5d", interval: "1d", ttl: 60_000 },
  "1mo": { range: "1mo", interval: "1d", ttl: 900_000 },
  "3mo": { range: "3mo", interval: "1d", ttl: 900_000 },
  "6mo": { range: "6mo", interval: "1d", ttl: 900_000 },
  "1y": { range: "1y", interval: "1d", ttl: 900_000 },
  "5y": { range: "5y", interval: "1wk", ttl: 3600_000 },
  // range=max&interval=1d silently returns monthly bars; explicit period1/period2 is reliable.
  max: { period1: 0, interval: "1mo", ttl: 3600_000 },
};

// ── small pure helpers ──────────────────────────────────────────────────────
type Raw = Record<string, unknown>;

/** Unwraps Yahoo's {raw, fmt} objects; a finite number or null. */
function num(x: unknown): number | null {
  if (x && typeof x === "object") x = (x as Raw).raw;
  if (x === null || x === undefined || x === "") return null;
  const n = Number(x);
  return Number.isFinite(n) ? n : null;
}

/** A non-empty trimmed string or null (unwraps {fmt} too). */
function str(x: unknown): string | null {
  if (x && typeof x === "object" && "fmt" in x) x = (x as Raw).fmt;
  return typeof x === "string" && x.trim() ? x.trim() : null;
}

/** Unix seconds (sometimes wrapped) → ms. */
function toMs(x: unknown): number | null {
  const n = num(x);
  if (n === null || n <= 0) return null;
  return n < 1e11 ? Math.round(n * 1000) : Math.round(n);
}

function chunk<T>(arr: T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < arr.length; i += size) out.push(arr.slice(i, i + size));
  return out;
}

/** Trimmed, upper-cased, deduped, empties dropped (Yahoo symbols are upper case). */
export function normalizeSymbols(symbols: string | string[]): string[] {
  const list = Array.isArray(symbols) ? symbols : [symbols];
  return [...new Set(list.map((s) => String(s ?? "").trim().toUpperCase()).filter(Boolean))];
}

/** "GBX" → "GBp": one spelling for pence. */
export function normCurrency(c: string | null): string | null {
  if (!c) return null;
  return c === "GBX" ? "GBp" : c;
}

/** True for a quote in pence (London listings): divide by 100 for pounds. */
export const isPence = (c: string | null | undefined) => c === "GBp" || c === "GBX";

/** The ISO currency to convert from ("GBp" → "GBP"). */
export const fxCurrency = (c: string) => (isPence(c) ? "GBP" : c.toUpperCase());

export function quoteTypeToType(quoteType: unknown): QuoteType {
  switch (String(quoteType ?? "").toUpperCase()) {
    case "EQUITY":
      return "stock";
    case "ETF":
      return "etf";
    case "INDEX":
      return "index";
    case "FUTURE":
      return "future";
    case "CURRENCY":
      return "currency";
    case "CRYPTOCURRENCY":
      return "crypto";
    case "MUTUALFUND":
      return "fund";
    default:
      return "other";
  }
}

// ── session (cookie + crumb) ────────────────────────────────────────────────
type Session = { cookie: string; crumb: string };

async function fetchSession(): Promise<Session> {
  // fc.yahoo.com answers 404 by design but sets the A3 cookie: plain fetch, no redirect.
  const res = await fetch("https://fc.yahoo.com", { headers: { "User-Agent": BROWSER_UA, Accept: "*/*" }, redirect: "manual", signal: AbortSignal.timeout(20_000) });
  await res.arrayBuffer().catch(() => {});
  const all = res.headers
    .getSetCookie()
    .map((c) => c.split(";")[0]!.trim())
    .filter(Boolean);
  const a3 = all.filter((c) => c.startsWith("A3="));
  const cookie = (a3.length ? a3 : all).join("; ");
  if (!cookie) throw new Error(`fc.yahoo.com set no cookie (HTTP ${res.status})`);
  const crumb = (await fetchText(`${Q2}/v1/test/getcrumb`, { headers: { Cookie: cookie }, retries: 1 })).trim();
  if (!crumb || crumb.length > 64 || crumb.includes("{") || crumb.includes("<")) throw new Error(`getcrumb returned an unexpected body: ${crumb.slice(0, 80)}`);
  return { cookie, crumb };
}

const getSession = (force = false) => cached("yahoo:session", SESSION_TTL, fetchSession, force);

/** GET a JSON endpoint that needs cookie + crumb; refreshes the session once on 401/403. */
async function authedJson<T>(url: string, attempt = 0): Promise<T> {
  const session = await getSession(attempt > 0);
  const sep = url.includes("?") ? "&" : "?";
  try {
    return await fetchJson<T>(`${url}${sep}crumb=${encodeURIComponent(session.crumb)}`, { headers: { Cookie: session.cookie } });
  } catch (err) {
    if (err instanceof HttpError && (err.status === 401 || err.status === 403) && attempt === 0) return authedJson<T>(url, 1);
    throw err;
  }
}

// ── quotes ──────────────────────────────────────────────────────────────────
function normalizeV7Quote(q: Raw): Quote {
  return {
    symbol: String(q.symbol),
    name: str(q.longName) || str(q.shortName) || str(q.displayName) || String(q.symbol),
    type: quoteTypeToType(q.quoteType),
    currency: normCurrency(str(q.currency)),
    exchange: str(q.fullExchangeName) || str(q.exchange),
    price: num(q.regularMarketPrice),
    change: num(q.regularMarketChange),
    changePct: num(q.regularMarketChangePercent),
    prevClose: num(q.regularMarketPreviousClose),
    marketState: str(q.marketState),
    time: toMs(q.regularMarketTime),
  };
}

/** spark/chart meta (range=1d: chartPreviousClose is yesterday's close) → Quote. */
function normalizeSparkMeta(symbol: string, m: Raw): Quote {
  const price = num(m.regularMarketPrice);
  const prevClose = num(m.chartPreviousClose);
  return {
    symbol: str(m.symbol) || symbol,
    name: str(m.longName) || str(m.shortName) || symbol,
    type: quoteTypeToType(m.instrumentType),
    currency: normCurrency(str(m.currency)),
    exchange: str(m.fullExchangeName) || str(m.exchangeName),
    price,
    change: price !== null && prevClose !== null ? price - prevClose : null,
    changePct: num(m.regularMarketChangePercent) ?? (price !== null && prevClose ? ((price - prevClose) / prevClose) * 100 : null),
    prevClose,
    marketState: null,
    time: toMs(m.regularMarketTime),
  };
}

async function fetchV7Quotes(symbols: string[]): Promise<Quote[]> {
  const parts = await Promise.all(
    chunk(symbols, V7_CHUNK).map(async (part) => {
      const j = await authedJson<{ quoteResponse?: { result?: Raw[]; error?: unknown } }>(`${Q1}/v7/finance/quote?symbols=${encodeURIComponent(part.join(","))}&formatted=false`);
      if (j?.quoteResponse?.error) throw new Error(`v7 quote: ${JSON.stringify(j.quoteResponse.error)}`);
      return (j?.quoteResponse?.result ?? []).filter((q) => q && q.symbol).map(normalizeV7Quote);
    }),
  );
  return parts.flat();
}

async function fetchSparkQuotes(symbols: string[]): Promise<Quote[]> {
  const parts = await Promise.all(
    chunk(symbols, SPARK_CHUNK).map(async (part) => {
      const j = await fetchJson<{ spark?: { result?: { symbol?: string; response?: { meta?: Raw }[] }[] } }>(`${Q1}/v7/finance/spark?symbols=${encodeURIComponent(part.join(","))}&range=1d&interval=1d`);
      return (j?.spark?.result ?? []).filter((e) => e?.symbol && e.response?.[0]?.meta).map((e) => normalizeSparkMeta(e.symbol!, e.response![0]!.meta!));
    }),
  );
  return parts.flat();
}

/** Batch quotes: v7 quote (cookie + crumb) first, keyless spark as the fallback. Symbols
 *  Yahoo does not know are left out; results follow the input order. Throws only when both
 *  endpoints fail. */
export async function getQuotes(symbols: string[]): Promise<Quote[]> {
  const list = normalizeSymbols(symbols);
  if (!list.length) return [];
  return cached(`yahoo:quotes:${[...list].sort().join(",")}`, QUOTE_TTL, async () => {
    let quotes: Quote[];
    try {
      quotes = await fetchV7Quotes(list);
    } catch {
      quotes = await fetchSparkQuotes(list);
    }
    const seen = new Set<string>();
    const unique = quotes.filter((q) => !seen.has(q.symbol) && seen.add(q.symbol));
    const rank = new Map(list.map((s, i) => [s, i]));
    return unique.sort((a, b) => (rank.get(a.symbol) ?? 1e9) - (rank.get(b.symbol) ?? 1e9));
  });
}

// ── chart / history ─────────────────────────────────────────────────────────
function derivePreviousClose(meta: Raw, range: ChartRange): number | null {
  const explicit = num(meta.prevClose);
  if (explicit !== null) return explicit;
  // chartPreviousClose is the close before the range start: only "yesterday" for range=1d.
  if (range === "1d") return num(meta.chartPreviousClose);
  const price = num(meta.regularMarketPrice);
  const pct = num(meta.regularMarketChangePercent);
  if (price === null || pct === null || pct <= -100) return null;
  return price / (1 + pct / 100);
}

/** OHLCV history for one symbol (keyless v8 chart). */
export async function getChart(symbol: string, range: ChartRange = "1y"): Promise<Chart> {
  const sym = normalizeSymbols([symbol])[0];
  if (!sym) throw new Error("getChart: a symbol is required");
  const spec = CHART_RANGES[range];
  if (!spec) throw new Error(`Unknown range ${range} (expected ${Object.keys(CHART_RANGES).join("|")})`);
  return cached(`yahoo:chart:${sym}:${range}`, spec.ttl, async () => {
    const params = new URLSearchParams({ interval: spec.interval, includePrePost: "false" });
    if (spec.period1 !== undefined) {
      params.set("period1", String(spec.period1));
      params.set("period2", String(Math.floor(Date.now() / 1000)));
    } else params.set("range", spec.range!);
    let j: { chart?: { result?: Raw[]; error?: { description?: string } } };
    try {
      j = await fetchJson(`${Q1}/v8/finance/chart/${encodeURIComponent(sym)}?${params}`);
    } catch (err) {
      if (err instanceof HttpError && err.status === 404) throw new Error(`Yahoo does not know ${sym}`);
      throw err;
    }
    const res = j?.chart?.result?.[0];
    if (!res) throw new Error(`Yahoo chart ${sym}: ${j?.chart?.error?.description ?? "empty result"}`);
    const meta = (res.meta ?? {}) as Raw;
    const q = ((res.indicators as { quote?: Raw[] } | undefined)?.quote?.[0] ?? {}) as Record<string, unknown[] | undefined>;
    const bars = ((res.timestamp as number[] | undefined) ?? [])
      .map((t, i) => ({ t: t * 1000, o: num(q.open?.[i]), h: num(q.high?.[i]), l: num(q.low?.[i]), c: num(q.close?.[i]), v: num(q.volume?.[i]) }))
      .filter((b): b is Bar => b.c !== null);
    return { symbol: str(meta.symbol) || sym, range, interval: str(meta.dataGranularity) || spec.interval, currency: normCurrency(str(meta.currency)), name: str(meta.longName) || str(meta.shortName) || sym, price: num(meta.regularMarketPrice), prevClose: derivePreviousClose(meta, range), changePct: num(meta.regularMarketChangePercent), bars };
  });
}
