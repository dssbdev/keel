// What the daily price sync asks the network for, with every failure caught (SPEC §3.14).
// Nothing here throws: each symbol or currency that fails comes back as an error line, so one
// unknown ticker never stops the rest. Writing the rows is @bt/db's job (prices-sync.ts).

import { errText, lisbonDay } from "./http.ts";
import { getChart, getQuotes, normalizeSymbols, type Quote } from "./yahoo.ts";
import { getFxLatest, getFxOn, fxSymbols, type FxRow } from "./frankfurter.ts";

/** The last close of a symbol: `currency` as Yahoo gives it ("GBp" = pence), `date` the
 *  Lisbon day of the market time (a price during the session is that day's close so far). */
export type Close = { symbol: string; close: number; currency: string | null; date: string; name: string | null };
export type SyncError = { symbol: string; error: string };

const fromQuote = (q: Quote): Close | null => (q.price !== null && q.price > 0 ? { symbol: q.symbol, close: q.price, currency: q.currency, date: lisbonDay(q.time), name: q.name } : null);

/** One batch quote for all symbols; a symbol the batch misses gets a 5-day chart of its own. */
export async function fetchCloses(symbols: string[]): Promise<{ closes: Close[]; errors: SyncError[] }> {
  const list = normalizeSymbols(symbols);
  const closes: Close[] = [];
  const errors: SyncError[] = [];
  if (!list.length) return { closes, errors };
  let batch: Quote[] = [];
  let batchError: string | null = null;
  try {
    batch = await getQuotes(list);
  } catch (e) {
    batchError = errText(e);
  }
  const bySymbol = new Map(batch.map((q) => [q.symbol, q]));
  for (const sym of list) {
    const hit = bySymbol.get(sym);
    const c = hit ? fromQuote(hit) : null;
    if (c) {
      closes.push(c);
      continue;
    }
    try {
      const ch = await getChart(sym, "5d");
      const last = ch.bars[ch.bars.length - 1];
      if (!last && !(ch.price && ch.price > 0)) throw new Error(`no price for ${sym}`);
      closes.push(last ? { symbol: sym, close: last.c, currency: ch.currency, date: lisbonDay(last.t), name: ch.name } : { symbol: sym, close: ch.price!, currency: ch.currency, date: lisbonDay(), name: ch.name });
    } catch (e) {
      errors.push({ symbol: sym, error: batchError ? `${batchError}; ${errText(e)}` : errText(e) });
    }
  }
  return { closes, errors };
}

/** ECB fixes for the currencies (latest, or on `date`). EUR needs none. */
export async function fetchFx(currencies: string[], date?: string): Promise<{ rates: FxRow[]; errors: SyncError[] }> {
  const symbols = fxSymbols(currencies);
  if (!symbols.length) return { rates: [], errors: [] };
  try {
    const rates = date ? await getFxOn(date, symbols) : await getFxLatest(symbols);
    const got = new Set(rates.map((r) => r.currency));
    return { rates, errors: symbols.filter((s) => !got.has(s)).map((s) => ({ symbol: s, error: `the ECB publishes no rate for ${s}` })) };
  } catch (e) {
    return { rates: [], errors: symbols.map((s) => ({ symbol: s, error: errText(e) })) };
  }
}
