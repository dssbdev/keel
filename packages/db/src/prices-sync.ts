import path from "node:path";
import { fileURLToPath } from "node:url";
import { and, eq, gte, lte } from "drizzle-orm";
import { fetchCloses, fetchFx, fxCurrency, lisbonDay, type SyncError } from "@bt/prices";
import type { Actor } from "@bt/schema";
import { isDemoDb, type Db, type Dbx } from "./index.ts";
import { dividend, fxRate, instrument, price } from "./schema.ts";
import { SYSTEM, setPrice } from "./ledger.ts";
import { addDays } from "./money/periods.ts";

// `pnpm prices:sync` and the app's "Refresh prices" (SPEC §3.14): the last close of every
// instrument with a Yahoo symbol, written through the ledger's setPrice as `source: yahoo`
// (a manual price still wins for its date), and the ECB rates for the currencies in use.
// fx_rate is not money, but this module is its only writer: insert-or-ignore, so a rate once
// stored for a day never changes. Network failures never throw; they come back per symbol.

export type PriceSyncResult = {
  prices: { instrumentId: number; name: string; symbol: string; close: number; currency: string; date: string }[];
  fx: { currency: string; date: string; rateToEur: number }[];
  errors: SyncError[];
  /** Instruments without a Yahoo symbol: their price is manual. */
  manual: string[];
  /** One plain sentence for a toast or the CLI. */
  sentence: string;
};

/** Stores ECB fixes (EUR per unit), never overwriting a day already stored. Returns the rows new. */
export async function storeFx(db: Dbx, rows: { date: string; currency: string; rateToEur: number }[]): Promise<number> {
  let n = 0;
  for (const r of rows) {
    if (!(r.rateToEur > 0) || !/^[A-Z]{3}$/.test(r.currency) || r.currency === "EUR") continue;
    const added = await db.insert(fxRate).values({ date: r.date, currency: r.currency, rateToEur: r.rateToEur }).onConflictDoNothing().returning({ date: fxRate.date });
    n += added.length;
  }
  return n;
}

/** EUR per 1 unit of `currency` on `date`: the stored ECB fix within the week before, else
 *  the ECB fix fetched and stored. Null when neither is there (offline, unknown currency). */
export async function fxOn(db: Dbx, date: string, currency: string): Promise<{ rateToEur: number; date: string } | null> {
  const cur = fxCurrency(currency);
  if (cur === "EUR") return { rateToEur: 1, date };
  const from = addDays(date, -7);
  const stored = (await db.select().from(fxRate).where(and(eq(fxRate.currency, cur), lte(fxRate.date, date), gte(fxRate.date, from)))).sort((a, b) => (a.date < b.date ? 1 : -1))[0];
  if (stored) return { rateToEur: stored.rateToEur, date: stored.date };
  const { rates } = await fetchFx([cur], date);
  const r = rates.find((x) => x.currency === cur);
  if (!r) return null;
  await storeFx(db, [{ date: r.date, currency: cur, rateToEur: r.toEur }]);
  return { rateToEur: r.toEur, date: r.date };
}

/** Currencies the portfolio needs rates for: instruments, their stored prices, dividends. */
async function currenciesInUse(db: Dbx): Promise<string[]> {
  const [ins, ps, divs] = await Promise.all([db.select({ c: instrument.currency }).from(instrument), db.selectDistinct({ c: price.currency }).from(price), db.selectDistinct({ c: dividend.currency }).from(dividend)]);
  return [...new Set([...ins, ...ps, ...divs].map((r) => fxCurrency(r.c)))].filter((c) => c !== "EUR").sort();
}

export async function syncPrices(db: Dbx, a: Actor = SYSTEM): Promise<PriceSyncResult> {
  const ins = await db.select().from(instrument);
  const withSymbol = ins.filter((i) => i.yahooSymbol?.trim());
  const manual = ins.filter((i) => !i.yahooSymbol?.trim()).map((i) => i.name);
  const errors: SyncError[] = [];
  const prices: PriceSyncResult["prices"] = [];

  const { closes, errors: quoteErrors } = await fetchCloses(withSymbol.map((i) => i.yahooSymbol!));
  errors.push(...quoteErrors);
  for (const i of withSymbol) {
    const sym = i.yahooSymbol!.trim().toUpperCase();
    const c = closes.find((x) => x.symbol === sym);
    if (!c) continue;
    const currency = c.currency ?? i.currency;
    const r = await setPrice(db, a, { instrumentId: i.id, date: c.date, close: c.close, currency, source: "yahoo" });
    if (r.ok) prices.push({ instrumentId: i.id, name: i.name, symbol: sym, close: c.close, currency, date: c.date });
    else errors.push({ symbol: sym, error: r.error });
  }

  const { rates, errors: fxErrors } = await fetchFx(await currenciesInUse(db));
  errors.push(...fxErrors);
  await storeFx(db, rates.map((r) => ({ date: r.date, currency: r.currency, rateToEur: r.toEur })));
  const fx = rates.map((r) => ({ currency: r.currency, date: r.date, rateToEur: r.toEur }));

  const parts = [prices.length ? `${prices.length} ${prices.length === 1 ? "price" : "prices"} updated` : withSymbol.length ? "No price updated" : "No instrument has a Yahoo symbol", fx.length ? `ECB rates for ${fx.map((r) => r.currency).join(", ")}` : null, errors.length ? `${errors.length} failed (${errors.map((e) => e.symbol).join(", ")})` : null].filter(Boolean);
  return { prices, fx, errors, manual, sentence: `${parts.join(" · ")}.` };
}

const g = globalThis as unknown as { __btPricesDay?: string };

/** syncPrices at most once per Lisbon day per process, for the first page load or app start.
 *  The demo database keeps its seeded prices. Null when it did not run. */
export async function syncPricesDaily(db: Db): Promise<PriceSyncResult | null> {
  const d = lisbonDay();
  if (g.__btPricesDay === d || isDemoDb()) return null;
  g.__btPricesDay = d;
  const [any] = await db.select({ id: instrument.id }).from(instrument).limit(1);
  if (!any) return null;
  return syncPrices(db, SYSTEM);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const { migrateDb } = await import("./migrate.ts");
  const db = await migrateDb();
  const r = await syncPrices(db, SYSTEM);
  for (const p of r.prices) console.log(`${p.symbol}: ${p.close} ${p.currency} on ${p.date} (${p.name})`);
  for (const f of r.fx) console.log(`${f.currency}: 1 = €${f.rateToEur.toFixed(6)} (ECB ${f.date})`);
  for (const e of r.errors) console.log(`failed ${e.symbol}: ${e.error}`);
  if (r.manual.length) console.log(`manual prices: ${r.manual.join(", ")}`);
  console.log(r.sentence);
}
