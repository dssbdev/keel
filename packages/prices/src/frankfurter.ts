// ECB reference rates from Frankfurter (SPEC §3.14, §9.2), the Terminal's
// server/sources/frankfurter.js ported to TypeScript with base EUR and providers=ECB.
//
//   /v2/rates?base=EUR&quotes=USD,GBP&providers=ECB              [{date, base, quote, rate}]
//   /v2/rates?date=YYYY-MM-DD&base=EUR&quotes=USD&providers=ECB  the fix on or before that day
//   /v1/latest?base=EUR&symbols=USD,GBP  /v1/YYYY-MM-DD?…       the fallback (ECB only anyway)
//
// A rate is "units of the currency per 1 EUR" (USD 1.1234). Keel stores the inverse,
// `toEur` (EUR per 1 unit), so a value in USD × toEur is euros. Weekends and holidays snap to
// the previous business day on Frankfurter's side, so `date` can be earlier than asked.

import { cached, fetchJson } from "./http.ts";

const V2 = "https://api.frankfurter.dev/v2";
const V1 = "https://api.frankfurter.dev/v1";
const LATEST_TTL = 6 * 3600_000;
const DATED_TTL = 24 * 3600_000;

/** One ECB fix: `perEur` units for 1 EUR, `toEur` EUR for 1 unit. */
export type FxRow = { date: string; currency: string; perEur: number; toEur: number };

const ISO = /^[A-Z]{3}$/;

/** Upper-cased ISO codes, EUR and junk dropped, deduped. */
export function fxSymbols(currencies: string[]): string[] {
  return [...new Set(currencies.map((c) => String(c ?? "").trim().toUpperCase()))].filter((c) => ISO.test(c) && c !== "EUR").sort();
}

const row = (date: string, currency: string, perEur: number): FxRow => ({ date, currency, perEur, toEur: 1 / perEur });

async function v2(params: URLSearchParams): Promise<FxRow[]> {
  const rows = await fetchJson<{ date?: string; quote?: string; rate?: number }[]>(`${V2}/rates?${params}`);
  if (!Array.isArray(rows)) throw new Error("Frankfurter v2: unexpected response");
  // Keep the latest fix per currency (a dated query may carry more than one day).
  const best = new Map<string, FxRow>();
  for (const r of rows) {
    const n = Number(r.rate);
    if (typeof r.date !== "string" || typeof r.quote !== "string" || !(n > 0)) continue;
    const cur = best.get(r.quote);
    if (!cur || cur.date < r.date) best.set(r.quote, row(r.date, r.quote, n));
  }
  return [...best.values()];
}

async function v1(path: string, symbols: string[]): Promise<FxRow[]> {
  const j = await fetchJson<{ date?: string; rates?: Record<string, number> }>(`${V1}/${path}?base=EUR&symbols=${symbols.join(",")}`);
  if (typeof j?.date !== "string") throw new Error("Frankfurter v1: unexpected response");
  return Object.entries(j.rates ?? {})
    .filter(([, n]) => Number(n) > 0)
    .map(([c, n]) => row(j.date!, c, Number(n)));
}

/** The latest ECB fix for each currency (EUR is never asked: it is 1). */
export async function getFxLatest(currencies: string[]): Promise<FxRow[]> {
  const symbols = fxSymbols(currencies);
  if (!symbols.length) return [];
  return cached(`frankfurter:latest:${symbols.join(",")}`, LATEST_TTL, async () => {
    try {
      return await v2(new URLSearchParams({ base: "EUR", quotes: symbols.join(","), providers: "ECB" }));
    } catch {
      return v1("latest", symbols);
    }
  });
}

/** The ECB fix on `date` (or the business day before it) for each currency. */
export async function getFxOn(date: string, currencies: string[]): Promise<FxRow[]> {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) throw new Error(`"${date}" is not a date (YYYY-MM-DD)`);
  const symbols = fxSymbols(currencies);
  if (!symbols.length) return [];
  return cached(`frankfurter:on:${date}:${symbols.join(",")}`, DATED_TTL, async () => {
    try {
      return await v2(new URLSearchParams({ date, base: "EUR", quotes: symbols.join(","), providers: "ECB" }));
    } catch {
      return v1(date, symbols);
    }
  });
}
