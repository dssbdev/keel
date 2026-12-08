import { and, asc, eq, gte, inArray, isNotNull, isNull, lte } from "drizzle-orm";
import { DEPRECIATION, type ItemCategory, type ItemMethod, type Settings, type SplitLine } from "@bt/schema";
import type { Dbx } from "./index.ts";
import { advance, allocation, bill, dividend, fxRate, instrument, item, period, posting, price, snapshot, splitRule, stream, txn } from "./schema.ts";
import { activeGoals, allocationsIn, availableByBucket, billsDueCents, goalSaved, loadRefs, postingsBetween, spentByBucket, walletBalances, type Refs } from "./totals.ts";
import { billDueDates, dayWords, daysOffSet, eur, getParam, getSettings, investedValue, periodSettings, periodWords, tradesIn } from "./ledger.ts";
import { goalsWithProgress, netWorthNow } from "./read.ts";
import { daysBetween, nextPeriod, paydayOf, periodFor, prevPeriod, today as lisbonToday, type Period, type PeriodSettings } from "./money/periods.ts";
import { fifo, holdingsOf } from "./money/lots.ts";
import { costPerUse, itemValue, monthsElapsed, warrantyEndsSoon } from "./money/items.ts";
import { project, projectYears, runwayMonths, sellEverything, type Scenario } from "./money/projection.ts";
import { mealCardLoad } from "./money/mealcard.ts";
import { evaluateSplit, largestRemainder } from "./money/split.ts";
import { roundHalfAway, toCents } from "./money/parse.ts";

// The read side of what the owner owns (SPEC §3.14-§3.16, §8.7, §8.8): the portfolio from FIFO
// lots, net worth with items and the snapshot history, the 12-period forecast and potential
// capital with its projection and runway. Shared by /portfolio, /worth and the MCP tools
// get_portfolio, get_net_worth and get_forecast. Nothing here names an asset to buy or
// recommends anything: every figure is a sum of rows, and the projection is a what-if.

export type { Scenario };

const PENCE = (c: string | null | undefined) => c === "GBp" || c === "GBX";
const fxCur = (c: string) => (PENCE(c) ? "GBP" : c.toUpperCase());
const pct = (part: number, whole: number) => (whole ? (part / whole) * 100 : 0);
const yearStart = (today: string) => `${today.slice(0, 4)}-01-01`;
const yearEnd = (today: string) => `${today.slice(0, 4)}-12-31`;

type PriceRow = typeof price.$inferSelect;
type FxRow = typeof fxRate.$inferSelect;

/** The latest price on or before `asOf`; a manual price wins its date (investedValue's order). */
function lastPrice(prices: PriceRow[], instrumentId: number, asOf: string): PriceRow | null {
  const ps = prices.filter((p) => p.instrumentId === instrumentId && p.date <= asOf).sort((x, y) => (x.date === y.date ? (x.source === "manual" ? -1 : 1) : x.date < y.date ? 1 : -1));
  return ps[0] ?? null;
}

/** EUR per unit from the newest stored ECB fix on or before `asOf` (rows sorted newest first). */
function fxFor(fx: FxRow[], currency: string): { rate: number; date: string } | null {
  const cur = fxCur(currency);
  if (cur === "EUR") return { rate: 1, date: "" };
  const r = fx.find((x) => x.currency === cur);
  return r ? { rate: r.rateToEur, date: r.date } : null;
}

// ── portfolio (SPEC §3.14, §8.7) ────────────────────────────────────────────
/** Holding-period tiers of the Portuguese long-holding rules. Informative only: no tax is
 *  computed from them here. */
export type HoldingTier = "lt1" | "1to2" | "2to5" | "5to8" | "8plus";
export const HOLDING_TIERS: Record<HoldingTier, string> = { lt1: "under 1 year", "1to2": "1 to 2 years", "2to5": "2 to 5 years", "5to8": "5 to 8 years", "8plus": "8 years or more" };

export function holdingTier(since: string, today: string): HoldingTier {
  const m = monthsElapsed(since, today);
  return m < 12 ? "lt1" : m < 24 ? "1to2" : m < 60 ? "2to5" : m < 96 ? "5to8" : "8plus";
}

/** The price a holding is valued at. `asOf` is its date when older than 3 days, else null. */
export type PriceInfo = { close: number; currency: string; date: string; source: "yahoo" | "manual"; asOf: string | null; fxToEur: number | null; fxDate: string | null };

export type HoldingView = {
  instrumentId: number;
  isin: string;
  name: string;
  ticker: string | null;
  currency: string;
  assetClass: string | null;
  walletId: number;
  walletName: string;
  units: number;
  /** EUR cents per unit, fees included. */
  avgCostCents: number;
  costCents: number;
  /** Units × last close × FX; at cost when there is no price yet. */
  valueCents: number;
  gainCents: number;
  gainPct: number | null;
  weightPct: number;
  price: PriceInfo | null;
  /** A non-EUR price with no stored ECB rate is valued at FX 1 (as net worth does): say so. */
  fxMissing: boolean;
  since: string;
  tier: HoldingTier;
  tierLabel: string;
  lots: { date: string; units: number; costCents: number; tier: HoldingTier }[];
};

export type ContributionSource = "salary" | "bonus" | "extras" | "other";

export type PortfolioView = {
  today: string;
  year: number;
  instruments: { id: number; isin: string; name: string; ticker: string | null; exchange: string | null; currency: string; assetClass: string | null; targetPct: number | null; note: string | null; held: boolean; price: PriceInfo | null }[];
  brokers: { id: number; name: string; cashCents: number; archived: boolean }[];
  holdings: HoldingView[];
  totals: { valueCents: number; costCents: number; gainCents: number; gainPct: number | null; brokerCashCents: number };
  /** Only when at least one instrument has a target %. */
  allocation: { instrumentId: number; name: string; ticker: string | null; valueCents: number; pct: number; targetPct: number | null; state: "on_target" | "above" | "below" | null }[] | null;
  boughtYtdCents: number;
  realisedYtd: { gainCents: number; proceedsCents: number; costCents: number; sales: number };
  dividendsYtd: { grossCents: number; withheldCents: number; netCents: number; count: number };
  /** Transfers into broker wallets this year, attributed to the income whose split fed the Invest bucket in that period. */
  contributions: { totalCents: number; withdrawnCents: number; bySource: { source: ContributionSource; label: string; cents: number }[] };
  /** The Invest bucket: available now, and set aside over this year's periods. */
  investBucket: { period: string; availableCents: number; setAsideYtdCents: number };
  prices: { oldest: string | null; stale: number; missing: number; fxMissing: string[] };
  sentence: string | null;
};

export async function portfolioView(db: Dbx, today = lisbonToday()): Promise<PortfolioView> {
  const settings = await getSettings(db);
  const ps = periodSettings(settings);
  const refs = await loadRefs(db);
  const year = Number(today.slice(0, 4));
  const [ins, prices, fxRows, trades] = await Promise.all([db.select().from(instrument).orderBy(asc(instrument.name)), db.select().from(price), db.select().from(fxRate).where(lte(fxRate.date, today)), tradesIn(db)]);
  const fx = fxRows.sort((x, y) => (x.date < y.date ? 1 : -1));
  const byIsin = new Map(ins.map((i) => [i.isin, i]));

  const priceInfo = (instrumentId: number): PriceInfo | null => {
    const p = lastPrice(prices, instrumentId, today);
    if (!p) return null;
    const f = fxFor(fx, p.currency);
    return { close: p.close, currency: p.currency, date: p.date, source: p.source, asOf: daysBetween(p.date, today) > 3 ? p.date : null, fxToEur: f?.rate ?? null, fxDate: f?.date || null };
  };

  const live = trades.filter((t) => t.date <= today);
  const { lots, realised } = live.length ? fifo(live) : { lots: [], realised: [] };
  const holdingsRaw = holdingsOf(lots);
  const rows: HoldingView[] = [];
  for (const h of holdingsRaw) {
    const i = byIsin.get(h.isin);
    if (!i) continue;
    const pi = priceInfo(i.id);
    const fxMissing = !!pi && fxCur(pi.currency) !== "EUR" && pi.fxToEur === null;
    const valueCents = pi ? toCents(h.quantity * pi.close * (PENCE(pi.currency) ? 0.01 : 1) * (pi.fxToEur ?? 1)) : h.costCents;
    const myLots = lots.filter((l) => l.walletId === h.walletId && l.isin === h.isin).sort((a, b) => (a.date < b.date ? -1 : 1));
    const since = myLots[0]?.date ?? today;
    const tier = holdingTier(since, today);
    rows.push({ instrumentId: i.id, isin: i.isin, name: i.name, ticker: i.yahooSymbol, currency: i.currency, assetClass: i.assetClass, walletId: h.walletId, walletName: refs.wallets.get(h.walletId)?.name ?? "", units: h.quantity, avgCostCents: roundHalfAway(h.avgCost), costCents: h.costCents, valueCents, gainCents: valueCents - h.costCents, gainPct: h.costCents > 0 ? pct(valueCents - h.costCents, h.costCents) : null, weightPct: 0, price: pi, fxMissing, since, tier, tierLabel: HOLDING_TIERS[tier], lots: myLots.map((l) => ({ date: l.date, units: l.quantity, costCents: l.costCents, tier: holdingTier(l.date, today) })) });
  }
  const valueCents = rows.reduce((s, r) => s + r.valueCents, 0);
  const costCents = rows.reduce((s, r) => s + r.costCents, 0);
  for (const r of rows) r.weightPct = pct(r.valueCents, valueCents);
  rows.sort((a, b) => b.valueCents - a.valueCents || a.name.localeCompare(b.name));

  // broker wallets and their cash
  const bal = await walletBalances(db, today);
  const brokers = [...refs.wallets.values()].filter((w) => w.kind === "broker").map((w) => ({ id: w.id, name: w.name, cashCents: bal.get(w.id) ?? 0, archived: !!w.archivedAt }));
  const brokerCashCents = brokers.reduce((s, b) => s + b.cashCents, 0);

  // allocation against target: only when a target is set
  const withTarget = ins.filter((i) => i.targetPct != null);
  let allocationRows: PortfolioView["allocation"] = null;
  if (withTarget.length) {
    const perIns = new Map<number, number>();
    for (const r of rows) perIns.set(r.instrumentId, (perIns.get(r.instrumentId) ?? 0) + r.valueCents);
    allocationRows = ins
      .filter((i) => i.targetPct != null || perIns.has(i.id))
      .map((i) => {
        const v = perIns.get(i.id) ?? 0;
        const p = pct(v, valueCents);
        const state = i.targetPct == null ? null : Math.abs(p - i.targetPct) <= 2 ? "on_target" : p > i.targetPct ? "above" : "below";
        return { instrumentId: i.id, name: i.name, ticker: i.yahooSymbol, valueCents: v, pct: p, targetPct: i.targetPct, state } as const;
      })
      .sort((a, b) => b.valueCents - a.valueCents || (b.targetPct ?? 0) - (a.targetPct ?? 0));
  }

  // this year: buys, sales, dividends
  const ys = yearStart(today);
  const boughtYtdCents = live.filter((t) => t.side === "buy" && t.date >= ys).reduce((s, t) => s + toCents(t.quantity * t.price * t.fxToEur) + t.feesCents, 0);
  const salesYtd = realised.filter((r) => r.date >= ys);
  const realisedYtd = { gainCents: salesYtd.reduce((s, r) => s + r.gainCents, 0), proceedsCents: salesYtd.reduce((s, r) => s + r.proceedsCents, 0), costCents: salesYtd.reduce((s, r) => s + r.costCents, 0), sales: salesYtd.length };
  const divRows = await db
    .select({ gross: dividend.grossCents, withheld: dividend.withheldCents, status: txn.status })
    .from(dividend)
    .leftJoin(txn, eq(dividend.cashTxnId, txn.id))
    .where(and(gte(dividend.date, ys), lte(dividend.date, today)));
  const divs = divRows.filter((d) => d.status !== "void");
  const dividendsYtd = { grossCents: divs.reduce((s, d) => s + d.gross, 0), withheldCents: divs.reduce((s, d) => s + d.withheld, 0), netCents: divs.reduce((s, d) => s + d.gross - d.withheld, 0), count: divs.length };

  const contributions = await contributionsThisYear(db, refs, ps, today);

  // the Invest bucket
  const cur = periodFor(today, ps);
  const avail = await availableByBucket(db, cur, refs);
  const investId = refs.bucketByKey.get("invest")?.id ?? -1;
  const yearAllocs = await db
    .select({ period: allocation.period, cents: allocation.amountCents, source: allocation.source })
    .from(allocation)
    .where(and(eq(allocation.bucketId, investId), isNull(allocation.voidedAt), gte(allocation.period, `${year}-01`), lte(allocation.period, `${year}-12`)));
  const setAsideYtdCents = yearAllocs.filter((a) => a.source === "split" || a.source === "assign" || a.source === "move" || a.source === "sweep" || a.source === "manual").reduce((s, a) => s + a.cents, 0);

  const priced = rows.filter((r) => r.price);
  const oldest = priced.length ? priced.map((r) => r.price!.date).sort()[0]! : null;
  const fxMissing = [...new Set(rows.filter((r) => r.fxMissing).map((r) => fxCur(r.price!.currency)))];
  const stale = rows.filter((r) => r.price?.asOf).length;
  const missing = rows.filter((r) => !r.price).length;
  const gainCents = valueCents - costCents;
  const gainPct = costCents > 0 ? pct(gainCents, costCents) : null;
  const sentence = rows.length ? `${rows.length} ${rows.length === 1 ? "holding" : "holdings"} worth ${eur(valueCents, true)}: ${eur(costCents, true)} paid, ${gainCents >= 0 ? "+" : ""}${eur(gainCents, true)}${gainPct !== null ? ` (${gainPct >= 0 ? "+" : "−"}${Math.abs(gainPct).toFixed(1)}%)` : ""}${oldest ? `; prices as of ${dayWords(oldest)}` : ""}${missing ? `; ${missing} at cost without a price` : ""}.` : null;

  return {
    today,
    year,
    instruments: ins.map((i) => ({ id: i.id, isin: i.isin, name: i.name, ticker: i.yahooSymbol, exchange: i.exchange, currency: i.currency, assetClass: i.assetClass, targetPct: i.targetPct, note: i.note, held: rows.some((r) => r.instrumentId === i.id), price: priceInfo(i.id) })),
    brokers,
    holdings: rows,
    totals: { valueCents, costCents, gainCents, gainPct, brokerCashCents },
    allocation: allocationRows,
    boughtYtdCents,
    realisedYtd,
    dividendsYtd,
    contributions,
    investBucket: { period: cur.key, availableCents: avail.available.invest, setAsideYtdCents },
    prices: { oldest, stale, missing, fxMissing },
    sentence,
  };
}

/** Which income a split came from: the stream's kind, else a salary/bonus stream with the same
 *  category, else extras (income without a stream follows the shared extras rule). */
function incomeSource(streamId: number | null, categoryId: number | null, streams: (typeof stream.$inferSelect)[]): ContributionSource {
  const st = streamId ? streams.find((s) => s.id === streamId) : streams.find((s) => s.active && (s.kind === "salary" || s.kind === "bonus") && s.categoryId === categoryId);
  return st?.kind === "salary" ? "salary" : st?.kind === "bonus" ? "bonus" : "extras";
}

async function contributionsThisYear(db: Dbx, refs: Refs, ps: PeriodSettings, today: string): Promise<PortfolioView["contributions"]> {
  const isBroker = (id: number) => refs.wallets.get(id)?.kind === "broker";
  const streams = await db.select().from(stream);
  const label: Record<ContributionSource, string> = { salary: streams.find((s) => s.kind === "salary")?.name ?? "Salary", bonus: streams.find((s) => s.kind === "bonus")?.name ?? "Bonus", extras: "Extras", other: "Other" };
  const legs = await db
    .select({ txnId: posting.txnId, walletId: posting.walletId, cents: posting.amountCents, date: txn.date })
    .from(posting)
    .innerJoin(txn, eq(posting.txnId, txn.id))
    .where(and(eq(txn.kind, "transfer"), eq(txn.status, "posted"), gte(txn.date, yearStart(today)), lte(txn.date, today)));
  const byTxn = new Map<number, typeof legs>();
  for (const l of legs) byTxn.set(l.txnId, [...(byTxn.get(l.txnId) ?? []), l]);
  const inflowByPeriod = new Map<string, number>();
  let withdrawnCents = 0;
  for (const ls of byTxn.values()) {
    const to = ls.find((l) => l.cents > 0);
    const from = ls.find((l) => l.cents < 0);
    if (!to || !from) continue;
    if (isBroker(to.walletId) && !isBroker(from.walletId)) {
      const key = periodFor(to.date, ps).key;
      inflowByPeriod.set(key, (inflowByPeriod.get(key) ?? 0) + to.cents);
    } else if (isBroker(from.walletId) && !isBroker(to.walletId)) withdrawnCents += to.cents;
  }
  const totals: Record<ContributionSource, number> = { salary: 0, bonus: 0, extras: 0, other: 0 };
  const investId = refs.bucketByKey.get("invest")?.id ?? -1;
  for (const [key, inflow] of inflowByPeriod) {
    const allocs = (await allocationsIn(db, key)).filter((a) => a.bucketId === investId && a.amountCents > 0 && (a.source === "split" || a.source === "assign"));
    const weights: Record<ContributionSource, number> = { salary: 0, bonus: 0, extras: 0, other: 0 };
    const txnIds = [...new Set(allocs.map((a) => a.txnId).filter((x): x is number => x != null))];
    const txns = txnIds.length ? await db.select({ id: txn.id, streamId: txn.streamId }).from(txn).where(inArray(txn.id, txnIds)) : [];
    const cats = txnIds.length ? await db.select({ txnId: posting.txnId, categoryId: posting.categoryId }).from(posting).where(inArray(posting.txnId, txnIds)) : [];
    for (const a of allocs) {
      if (a.source === "assign" || !a.txnId) {
        weights.other += a.amountCents;
        continue;
      }
      const t = txns.find((x) => x.id === a.txnId);
      weights[incomeSource(t?.streamId ?? null, cats.find((c) => c.txnId === a.txnId)?.categoryId ?? null, streams)] += a.amountCents;
    }
    const keys = Object.keys(weights) as ContributionSource[];
    const w = keys.reduce((s, k) => s + weights[k], 0);
    const attributable = Math.min(inflow, w);
    const parts = attributable > 0 ? largestRemainder(attributable, keys.map((k) => weights[k])) : keys.map(() => 0);
    keys.forEach((k, i) => (totals[k] += parts[i]!));
    totals.other += inflow - attributable;
  }
  const totalCents = [...inflowByPeriod.values()].reduce((s, v) => s + v, 0);
  const bySource = (["salary", "bonus", "extras", "other"] as const).filter((k) => totals[k] > 0).map((k) => ({ source: k, label: label[k], cents: totals[k] }));
  return { totalCents, withdrawnCents, bySource };
}

// ── net worth (SPEC §3.15, §8.8) ────────────────────────────────────────────
export type ItemView = {
  id: number;
  name: string;
  category: ItemCategory;
  boughtOn: string;
  priceCents: number;
  method: ItemMethod;
  lifeMonths: number | null;
  residualCents: number | null;
  /** The category's defaults (DEPRECIATION), for the form and the meta line. */
  defaults: { lifeMonths: number; residualPct: number } | null;
  manualCents: number | null;
  manualOn: string | null;
  valueCents: number;
  /** Value as a share of the price paid (0-100+). */
  valuePct: number;
  uses: number | null;
  costPerUseCents: number | null;
  warrantyUntil: string | null;
  warrantyEndsSoon: boolean;
  soldOn: string | null;
  soldCents: number | null;
  note: string | null;
  txnId: number | null;
};

export type SnapshotPoint = { period: string; takenAt: string; netWorthCents: number; liquidCents: number; mealCardCents: number; investedCents: number; itemsCents: number; advancesCents: number };
export type Milestone = { thresholdCents: number; period: string; netWorthCents: number };

export type NetWorthView = {
  today: string;
  now: Awaited<ReturnType<typeof netWorthNow>>;
  /** "Where it sits": liquid, restricted (the meal card), invested, items. */
  sits: { key: "liquid" | "restricted" | "invested" | "items"; label: string; cents: number; pct: number }[];
  goalMoneyCents: number;
  items: ItemView[];
  itemsTotals: { count: number; paidCents: number; valueCents: number; warrantySoon: number };
  /** Snapshots oldest first (never re-derived); empty unless `history: true`. */
  history: SnapshotPoint[];
  snapshots: number;
  /** Each round €5,000 crossed between two snapshots, at the first snapshot above it. */
  milestones: Milestone[];
  sentence: string;
};

const MILESTONE_STEP = 500_000;

export async function netWorthView(db: Dbx, o: { history?: boolean } = {}, today = lisbonToday()): Promise<NetWorthView> {
  const settings = await getSettings(db);
  const now = await netWorthNow(db, today, settings);
  const parts = [
    { key: "liquid", label: "Liquid", cents: now.liquidCents },
    { key: "restricted", label: "Meal card (food only)", cents: now.mealCardCents },
    { key: "invested", label: "Invested", cents: now.investedCents },
    { key: "items", label: "Items", cents: now.itemsCents },
  ] as const;
  const positive = parts.reduce((s, p) => s + Math.max(0, p.cents), 0);
  const sits = parts.map((p) => ({ ...p, pct: pct(Math.max(0, p.cents), positive) }));

  const saved = await goalSaved(db);
  const goalMoneyCents = (await activeGoals(db)).reduce((s, g) => s + Math.max(0, saved.get(g.id) ?? 0), 0);

  const rows = await db.select().from(item).orderBy(asc(item.boughtOn), asc(item.id));
  const items: ItemView[] = rows.map((i) => {
    const dep = DEPRECIATION[i.category] ?? null;
    const sold = i.soldOn !== null && i.soldOn <= today;
    const value = i.boughtOn > today ? 0 : itemValue({ priceCents: i.priceCents, boughtOn: i.boughtOn, category: i.category, method: i.method, lifeMonths: i.lifeMonths, residualCents: i.residualCents, manualCents: i.manualCents, soldOn: sold ? i.soldOn : null }, today);
    return { id: i.id, name: i.name, category: i.category, boughtOn: i.boughtOn, priceCents: i.priceCents, method: i.method, lifeMonths: i.lifeMonths, residualCents: i.residualCents, defaults: dep, manualCents: i.manualCents, manualOn: i.manualOn, valueCents: value, valuePct: pct(value, i.priceCents), uses: i.uses, costPerUseCents: costPerUse(i.priceCents, i.uses), warrantyUntil: i.warrantyUntil, warrantyEndsSoon: !sold && warrantyEndsSoon(i.warrantyUntil, today), soldOn: i.soldOn, soldCents: i.soldCents, note: i.note, txnId: i.txnId };
  });
  const owned = items.filter((i) => !(i.soldOn && i.soldOn <= today));
  const itemsTotals = { count: owned.length, paidCents: owned.reduce((s, i) => s + i.priceCents, 0), valueCents: owned.reduce((s, i) => s + i.valueCents, 0), warrantySoon: owned.filter((i) => i.warrantyEndsSoon).length };

  const snaps = await db.select().from(snapshot).orderBy(asc(snapshot.period));
  const points: SnapshotPoint[] = snaps.map((s) => ({ period: s.period, takenAt: s.takenAt, netWorthCents: s.netWorthCents, liquidCents: s.liquidCents, mealCardCents: s.mealCardCents, investedCents: s.investedCents, itemsCents: s.itemsCents, advancesCents: s.advancesCents }));
  // A milestone is a crossing seen between two snapshots: the first one only sets the level.
  const milestones: Milestone[] = [];
  let reached = points.length ? Math.max(0, Math.floor(points[0]!.netWorthCents / MILESTONE_STEP)) : 0;
  for (const p of points.slice(1)) {
    const level = Math.floor(p.netWorthCents / MILESTONE_STEP);
    for (let l = reached + 1; l <= level; l++) milestones.push({ thresholdCents: l * MILESTONE_STEP, period: p.period, netWorthCents: p.netWorthCents });
    reached = Math.max(reached, level);
  }

  const change = now.changeCents;
  const sentence = `Net worth ${eur(now.netWorthCents, true)}: ${eur(now.liquidCents, true)} liquid, ${eur(now.mealCardCents, true)} on the meal card, ${eur(now.investedCents, true)} invested, ${eur(now.itemsCents, true)} in items${change !== null && now.lastSnapshot ? `; ${change >= 0 ? "+" : ""}${eur(change, true)} since the ${periodWords(now.lastSnapshot.period)} snapshot` : ""}${now.advancesCents ? `; ${eur(now.advancesCents, true)} owed to future me` : ""}.`;
  return { today, now, sits, goalMoneyCents, items, itemsTotals, history: o.history ? points : [], snapshots: points.length, milestones, sentence };
}

// ── shared by the forecast and potential capital ───────────────────────────
/** Average Fixed + Flex (or other buckets) spending over the last 3 closed periods. */
async function avgSpend(db: Dbx, keys: ("fixed" | "flex" | "extras")[]): Promise<{ cents: number; periods: string[] }> {
  const closed = await db.select({ key: period.key, start: period.start, end: period.end }).from(period).where(isNotNull(period.closedAt));
  const last = closed.sort((a, b) => (a.key < b.key ? 1 : -1)).slice(0, 3);
  if (!last.length) return { cents: 0, periods: [] };
  const refs = await loadRefs(db);
  let sum = 0;
  for (const p of last) {
    const sp = await spentByBucket(db, p, refs);
    sum += keys.reduce((s, k) => s + sp[k], 0);
  }
  return { cents: Math.round(sum / last.length), periods: last.map((p) => p.key).reverse() };
}

const SET_ASIDE = new Set(["invest", "buffer", "goals"]);

/** What a split rule sets aside (Invest, Buffer, Goals) from one income. Goal needs shrink as
 *  earlier incomes in the same period feed them, like splitIncome does. */
function setAsideOf(amountCents: number, lines: SplitLine[], ctx: { billsDueCents: number; goalNeeds: Map<number, number> }): { setAside: number; fixed: number } {
  const goalNeeds = [...ctx.goalNeeds.entries()].filter(([, c]) => c > 0).map(([goalId, cents]) => ({ goalId, cents }));
  let setAside = 0;
  let fixed = 0;
  for (const part of evaluateSplit(amountCents, lines, { billsDueCents: Math.max(0, ctx.billsDueCents), goalNeeds })) {
    const bucketKey = part.target.startsWith("goal:") ? "goals" : part.target;
    if (part.target.startsWith("goal:")) {
      const id = Number(part.target.slice(5));
      ctx.goalNeeds.set(id, (ctx.goalNeeds.get(id) ?? 0) - part.cents);
    }
    if (SET_ASIDE.has(bucketKey)) setAside += part.cents;
    if (bucketKey === "fixed") fixed += part.cents;
  }
  return { setAside, fixed };
}

type StreamRow = typeof stream.$inferSelect;
type RuleRow = typeof splitRule.$inferSelect;

/** The income a period expects from the streams (SPEC §3.6): salary at its last confirmed
 *  net on payday, the bonus in its months, the meal card computed for the period's load day. */
function expectedIncome(p: Period, ps: PeriodSettings, s: Settings, streams: StreamRow[], daily: (y: number) => number, offs: Set<string>): { salary: { stream: StreamRow; cents: number }[]; bonus: { stream: StreamRow; cents: number }[]; mealCardCents: number; payday: string } {
  const payday = ps.periodMode === "payday" ? p.start : paydayOf(Number(p.key.slice(0, 4)), Number(p.key.slice(5, 7)), ps);
  const paydayMonth = Number(payday.slice(5, 7));
  const salary: { stream: StreamRow; cents: number }[] = [];
  const bonus: { stream: StreamRow; cents: number }[] = [];
  let mealCardCents = 0;
  for (const st of streams.filter((x) => x.active)) {
    if (st.kind === "salary" && st.amountCents) salary.push({ stream: st, cents: st.amountCents });
    if (st.kind === "bonus" && (st.months ?? []).includes(paydayMonth)) bonus.push({ stream: st, cents: st.amountCents ?? 0 });
    if (st.kind === "meal_card") {
      const ld = st.loadDay ?? "payday";
      const date = ld === "payday" ? payday : `${payday.slice(0, 8)}${String(Math.min(Number(ld), 28)).padStart(2, "0")}`;
      if (date < p.start || date >= p.end || (st.mode === "fixed_monthly" && !st.amountCents)) continue;
      mealCardCents += mealCardLoad({ loadYear: Number(date.slice(0, 4)), loadMonth: Number(date.slice(5, 7)), loadsFor: st.loadsFor ?? "current", mode: st.mode ?? "per_worked_day", fixedCents: st.amountCents, dailyEur: daily, holidays: s.holidays, daysOff: offs }).cents;
    }
  }
  return { salary, bonus, mealCardCents, payday };
}

async function dailyEur(db: Dbx, years: number[]): Promise<(y: number) => number> {
  const map = new Map<number, number>();
  for (const y of new Set(years)) map.set(y, Number((await getParam<number>(db, y, "meal_card_daily_card_eur"))?.value ?? 0));
  return (y) => map.get(y) ?? 0;
}

/** Monthly needs of active goals with a date (SPEC §3.11), by goal id. */
async function goalNeedsNow(db: Dbx, today: string, s: Settings): Promise<{ id: number; cents: number; targetDate: string }[]> {
  return (await goalsWithProgress(db, { status: "active" }, today, s)).filter((g) => g.targetDate && g.monthlyNeedCents > 0).map((g) => ({ id: g.id, cents: g.monthlyNeedCents, targetDate: g.targetDate! }));
}

// ── forecast (SPEC §3.16) ───────────────────────────────────────────────────
export type ForecastPeriod = {
  period: string;
  start: string;
  end: string;
  payday: string;
  /** Liquid income: salary and the bonus (the meal card is apart). */
  incomeCents: number;
  /** Food-only: shown, never added to liquid. */
  mealCardCents: number;
  billsCents: number;
  /** What the split rules give Invest, Buffer and Goals from that income. */
  setAsideCents: number;
  installmentsCents: number;
  /** The scenario's raise and extras minus its one-off, in this period. */
  scenarioCents: number;
  netCents: number;
  endingLiquidCents: number;
};

export type ForecastView = {
  today: string;
  /** Liquid now − money already set aside (Goals, Invest, Buffer) + what is still expected this period. */
  startCents: number;
  start: { liquidCents: number; setAsideNowCents: number; pendingThisPeriodCents: number; period: string };
  periods: ForecastPeriod[];
  /** Average Flex + Extras spending over the last 3 closed periods: not subtracted, for context. */
  dayToDayCents: number;
  lowest: { period: string; cents: number } | null;
  scenario: Scenario | null;
  formula: string;
  notes: string[];
};

export async function forecastView(db: Dbx, o: { periods?: number; scenario?: Scenario | null } = {}, today = lisbonToday()): Promise<ForecastView> {
  const n = Math.max(1, Math.min(36, Math.floor(o.periods ?? 12)));
  const s = await getSettings(db);
  const ps = periodSettings(s);
  const refs = await loadRefs(db);
  const cur = periodFor(today, ps);
  const scenario = o.scenario ?? null;

  // the start: free liquid money where this period is expected to end
  const nw = await netWorthNow(db, today, s);
  const saved = await goalSaved(db, refs);
  const goalMoney = (await activeGoals(db)).reduce((sum, g) => sum + Math.max(0, saved.get(g.id) ?? 0), 0);
  const avail = (await availableByBucket(db, cur, refs)).available;
  const setAsideNowCents = goalMoney + Math.max(0, avail.invest) + Math.max(0, avail.buffer);
  const pendingThisPeriodCents = (await postingsBetween(db, cur.start, cur.end, ["expected"])).filter((r) => refs.wallets.get(r.walletId)?.kind !== "meal_card").reduce((sum, r) => sum + r.amountCents, 0);
  const startCents = nw.liquidCents - setAsideNowCents + pendingThisPeriodCents;

  const periods: Period[] = [];
  for (let p = nextPeriod(cur.key, ps); periods.length < n; p = nextPeriod(p.key, ps)) periods.push(p);
  const streams = await db.select().from(stream);
  const rules = await db.select().from(splitRule);
  const ruleOf = (st: StreamRow): RuleRow | undefined => rules.find((r) => r.streamId === st.id);
  const bills = (await db.select().from(bill)).filter((b) => !b.walletId || refs.wallets.get(b.walletId)?.kind !== "meal_card");
  const daily = await dailyEur(db, periods.flatMap((p) => [Number(p.start.slice(0, 4)), Number(p.end.slice(0, 4))]));
  const offs = await daysOffSet(db);
  const needs = await goalNeedsNow(db, today, s);
  const openIds = (await db.select({ id: advance.id }).from(advance).where(eq(advance.status, "open"))).map((a) => a.id);
  const repayments = openIds.length ? await db.select({ period: allocation.period, cents: allocation.amountCents }).from(allocation).where(and(eq(allocation.source, "repayment"), isNull(allocation.voidedAt), inArray(allocation.advanceId, openIds))) : [];
  const notes: string[] = [];
  if (!streams.some((x) => x.active && x.kind === "salary" && x.amountCents)) notes.push("The salary has no amount yet: it is learned from the first confirmed payment (or set in Settings).");

  const out: ForecastPeriod[] = [];
  let running = startCents;
  for (const [i, p] of periods.entries()) {
    const inc = expectedIncome(p, ps, s, streams, daily, offs);
    const incomeCents = [...inc.salary, ...inc.bonus].reduce((sum, x) => sum + x.cents, 0);
    const billsCents = bills.reduce((sum, b) => sum + billDueDates(b, p.start, p.end).length * b.amountCents, 0);
    let billsDue = await billsDueCents(db, p);
    const goalNeeds = new Map(needs.filter((g) => periodFor(g.targetDate, ps).key >= p.key).map((g) => [g.id, g.cents]));
    let setAsideCents = 0;
    for (const x of [...inc.salary, ...inc.bonus]) {
      const r = ruleOf(x.stream);
      if (!r?.lines.length) continue;
      const parts = setAsideOf(x.cents, r.lines, { billsDueCents: billsDue, goalNeeds });
      setAsideCents += parts.setAside;
      billsDue -= parts.fixed;
    }
    const installmentsCents = -repayments.filter((r) => r.period === p.key).reduce((sum, r) => sum + r.cents, 0);
    const m = i + 1;
    const scenarioCents = (scenario?.extras?.cents ?? 0) + (scenario?.raise && m >= scenario.raise.fromMonth ? scenario.raise.cents : 0) - (scenario?.oneOff && scenario.oneOff.month === m ? scenario.oneOff.cents : 0);
    const netCents = incomeCents + scenarioCents - billsCents - setAsideCents - installmentsCents;
    running += netCents;
    out.push({ period: p.key, start: p.start, end: p.end, payday: inc.payday, incomeCents, mealCardCents: inc.mealCardCents, billsCents, setAsideCents, installmentsCents, scenarioCents, netCents, endingLiquidCents: running });
  }
  const low = out.reduce<ForecastPeriod | null>((best, x) => (!best || x.endingLiquidCents < best.endingLiquidCents ? x : best), null);
  const dayToDay = await avgSpend(db, ["flex", "extras"]);
  return {
    today,
    startCents,
    start: { liquidCents: nw.liquidCents, setAsideNowCents, pendingThisPeriodCents, period: cur.key },
    periods: out,
    dayToDayCents: dayToDay.cents,
    lowest: low ? { period: low.period, cents: low.endingLiquidCents } : null,
    scenario,
    formula: "ending = previous ending + income (salary, the bonus, ± scenario) − bills − what the split rules set aside for Invest, Buffer and Goals − advance installments. Day-to-day spending comes out of Flex and Extras and is not subtracted; the meal card is food-only and stays out.",
    notes,
  };
}

// ── potential capital (SPEC §3.16) ──────────────────────────────────────────
export const PROJECTION_YEARS = [1, 3, 5, 10] as const;

export type PotentialCapital = {
  today: string;
  sellToday: { cents: number; liquidCents: number; holdingsCents: number; unrealisedGainCents: number; taxCents: number; capitalRatePct: number; capitalRateYear: number | null; itemsCents: number };
  /** Where the projection starts: cash and holdings after the tax on gains (items don't compound). */
  startCents: number;
  monthly: { cents: number; basis: "history" | "split_rule" | "none"; periods: string[] };
  rates: number[];
  /** The middle rate is the highlighted line. */
  projections: { ratePct: number; highlight: boolean; points: number[]; atYears: { years: number; cents: number }[] }[];
  scenario: Scenario | null;
  runway: { months: number | null; freeCents: number; avgMonthlySpendCents: number; periods: string[] };
  label: "What-if, not advice.";
};

/** Average monthly Invest + Buffer + Goals allocations over the last 3 periods (rollovers and
 *  opening money left out), or what the split rules give them before there is history. */
async function monthlySetAside(db: Dbx, s: Settings, today: string): Promise<PotentialCapital["monthly"]> {
  const ps = periodSettings(s);
  const refs = await loadRefs(db);
  const keep = new Set([...SET_ASIDE].map((k) => refs.bucketByKey.get(k as "invest")?.id ?? -1));
  let p = periodFor(today, ps);
  const used: { key: string; cents: number }[] = [];
  for (let i = 0; i < 3; i++) {
    p = prevPeriod(p.key, ps);
    const allocs = await allocationsIn(db, p.key);
    if (!allocs.some((a) => a.source === "split" || a.source === "assign")) continue;
    used.push({ key: p.key, cents: allocs.filter((a) => keep.has(a.bucketId) && a.source !== "rollover" && a.source !== "opening").reduce((sum, a) => sum + a.amountCents, 0) });
  }
  if (used.length) return { cents: Math.round(used.reduce((sum, u) => sum + u.cents, 0) / used.length), basis: "history", periods: used.map((u) => u.key).reverse() };

  const streams = (await db.select().from(stream)).filter((x) => x.active);
  const rules = await db.select().from(splitRule);
  const cur = periodFor(today, ps);
  const billsDue = await billsDueCents(db, cur);
  const goalNeeds = new Map((await goalNeedsNow(db, today, s)).map((g) => [g.id, g.cents]));
  let cents = 0;
  let any = false;
  for (const st of streams.filter((x) => x.kind === "salary" || x.kind === "bonus")) {
    const r = rules.find((x) => x.streamId === st.id);
    const amount = st.kind === "salary" ? (st.amountCents ?? 0) : roundHalfAway(((st.amountCents ?? 0) * (st.months?.length ?? 0)) / 12);
    if (!r?.lines.length || amount <= 0) continue;
    any = true;
    cents += setAsideOf(amount, r.lines, { billsDueCents: billsDue, goalNeeds }).setAside;
  }
  return { cents, basis: any ? "split_rule" : "none", periods: [] };
}

export async function potentialCapital(db: Dbx, scenario: Scenario | null = null, today = lisbonToday()): Promise<PotentialCapital> {
  const s = await getSettings(db);
  const ps = periodSettings(s);
  const nw = await netWorthNow(db, today, s);
  const inv = await investedValue(db, today);
  const year = Number(today.slice(0, 4));
  const rateParam = await getParam<number>(db, year, "capital_rate");
  const capitalRatePct = Number(rateParam?.value ?? 0);
  const unrealisedGainCents = inv.cents - inv.costCents;
  const cents = sellEverything({ liquidCents: nw.liquidCents, holdingsCents: inv.cents, unrealisedGainCents, itemsCents: nw.itemsCents, capitalRatePct });
  const taxCents = nw.liquidCents + inv.cents + nw.itemsCents - cents;
  const startCents = cents - nw.itemsCents;

  const monthly = await monthlySetAside(db, s, today);
  const raw = Array.isArray(s.projectionRates) && s.projectionRates.length ? s.projectionRates.map(Number).filter(Number.isFinite) : [0, 3, 6];
  const rates = [...raw].sort((a, b) => a - b).slice(0, 3);
  const mid = Math.floor((rates.length - 1) / 2);
  const months = Math.max(...PROJECTION_YEARS) * 12;
  const projections = rates.map((r, i) => {
    const input = { startCents, monthlyCents: monthly.cents, annualRatePct: r, scenario: scenario ?? undefined };
    return { ratePct: r, highlight: i === mid, points: [startCents, ...project({ ...input, months })], atYears: projectYears(input, [...PROJECTION_YEARS]) };
  });

  const saved = await goalSaved(db);
  const goalMoney = (await activeGoals(db)).reduce((sum, g) => sum + Math.max(0, saved.get(g.id) ?? 0), 0);
  const spend = await avgSpend(db, ["fixed", "flex"]);
  const freeCents = nw.liquidCents - goalMoney;
  return {
    today,
    sellToday: { cents, liquidCents: nw.liquidCents, holdingsCents: inv.cents, unrealisedGainCents, taxCents, capitalRatePct, capitalRateYear: rateParam?.year ?? null, itemsCents: nw.itemsCents },
    startCents,
    monthly,
    rates,
    projections,
    scenario,
    runway: { months: runwayMonths(freeCents, spend.cents), freeCents, avgMonthlySpendCents: spend.cents, periods: spend.periods },
    label: "What-if, not advice.",
  };
}

/** A scenario from loose inputs (URL params, MCP args): euros as cents, months 1-120. Parts
 *  with a missing or zero amount are dropped; null when nothing is left. */
export function scenarioOf(x: { raiseCents?: number | null; raiseFrom?: number | null; extrasCents?: number | null; spendCents?: number | null; spendMonth?: number | null }): Scenario | null {
  const month = (m: number | null | undefined, fallback: number) => Math.max(1, Math.min(120, Math.floor(m && Number.isFinite(m) ? m : fallback)));
  const sc: Scenario = {};
  if (x.raiseCents && x.raiseCents > 0) sc.raise = { cents: x.raiseCents, fromMonth: month(x.raiseFrom, 1) };
  if (x.extrasCents && x.extrasCents > 0) sc.extras = { cents: x.extrasCents };
  if (x.spendCents && x.spendCents > 0) sc.oneOff = { cents: x.spendCents, month: month(x.spendMonth, 1) };
  return Object.keys(sc).length ? sc : null;
}

