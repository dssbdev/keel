import { and, eq, gte, inArray, isNull, lt, ne, sql } from "drizzle-orm";
import type { BucketKey, Settings } from "@bt/schema";
import type { Dbx } from "./index.ts";
import { allocation, bill, importLine, posting, stream, txn, wallet } from "./schema.ts";
import { bucketOfPosting, isRestricted, loadRefs, postingsBetween, type Refs } from "./totals.ts";
import { getParam, getSettings, isPeriodClosed, periodSettings } from "./ledger.ts";
import { advancesWithState, billsDueWithin, findTransactions, goalsWithProgress, netWorthNow, pendingExpected, periodSummary, safeNow, type AdvanceView, type BillDue, type ExpectedRow, type GoalView, type PeriodSummary, type SafeNow, type TxnView } from "./read.ts";
import { addDays, paydayOf, periodFor, today as lisbonToday, type Period } from "./money/periods.ts";

// Today's reads (SPEC §8.1): everything the hero ladder, the stat strip, the period card, the
// due list, the period calendar and the plans card need, in one call. Money rules stay in
// read.ts and totals.ts; this module only gathers and shapes.

/** One day of the period for the ink calendar. Spend is day-to-day spending: every bucket but
 *  Fixed (bills are their own dots, so rent day doesn't drown the rest). */
export type CalendarDay = { date: string; spentCents: number; count: number; bills: { name: string; cents: number; paid: boolean }[]; payday: boolean; mealLoad: { cents: number; arrived: boolean } | null };

export type ReviewAge = { lines: number; drafts: number; old: number; oldest: { at: string; payee: string; cents: number; kind: "line" | "draft" } | null };

export type ParamsCheck = { year: number; mealDaily: { year: number; value: number } | null; ias: { year: number; value: number } | null };

export type TodayView = {
  today: string;
  settings: Settings;
  safe: SafeNow;
  summary: PeriodSummary;
  bills: BillDue[];
  income: ExpectedRow[];
  review: ReviewAge;
  unsplit: { txnId: number; payee: string | null; cents: number; date: string } | null;
  goals: GoalView[];
  advances: AdvanceView[];
  netWorth: Awaited<ReturnType<typeof netWorthNow>>;
  recent: TxnView[];
  calendar: CalendarDay[];
  setupMissing: string[];
  params: ParamsCheck | null;
  prevOpen: string | null;
  week: { spentCents: number; count: number };
};

export async function todayView(db: Dbx, today = lisbonToday()): Promise<TodayView> {
  const settings = await getSettings(db);
  const refs = await loadRefs(db);
  const [safe, summary, bills, expected, goals, advances, netWorth, recent] = await Promise.all([
    safeNow(db, today, settings),
    periodSummary(db, undefined, settings, today),
    billsDueWithin(db, 14, today),
    pendingExpected(db, addDays(today, 14), today),
    goalsWithProgress(db, { status: "active" }, today, settings),
    advancesWithState(db, { status: "open" }, today, settings),
    netWorthNow(db, today, settings),
    findTransactions(db, { status: ["posted", "review"], limit: 8 }),
  ]);
  const p = summary.period;
  const [calendar, review, unsplit, setupMissing, prevOpen, week] = await Promise.all([periodCalendar(db, p, refs, settings), reviewAge(db), lastUnsplit(db, refs, p), settings.setupDone ? Promise.resolve([]) : setupGaps(db), previousOpen(db, p, settings), spendSince(db, refs, addDays(today, -6), today)]);
  const year = Number(today.slice(0, 4));
  const params = settings.paramsCheckedYear < year ? await paramsInUse(db, year) : null;
  return { today, settings, safe, summary, bills, income: expected.filter((e) => !e.billId && e.kind === "income"), review, unsplit, goals, advances, netWorth, recent, calendar, setupMissing, params, prevOpen, week };
}

/** Day-by-day: spend, bills (paid or still expected), payday and the meal-card load. */
export async function periodCalendar(db: Dbx, p: Period, refs?: Refs, s?: Settings): Promise<CalendarDay[]> {
  const r = refs ?? (await loadRefs(db));
  const settings = s ?? (await getSettings(db));
  const ps = periodSettings(settings);
  const days = new Map<string, CalendarDay>();
  for (let d = p.start; d < p.end; d = addDays(d, 1)) days.set(d, { date: d, spentCents: 0, count: 0, bills: [], payday: false, mealLoad: null });
  const seen = new Set<number>();
  for (const row of await postingsBetween(db, p.start, p.end, ["posted"])) {
    const key = bucketOfPosting(row, r);
    const day = days.get(row.date);
    if (!day || !key || key === "fixed") continue;
    day.spentCents -= row.amountCents;
    if (!seen.has(row.txnId)) {
      seen.add(row.txnId);
      day.count++;
    }
  }
  const billTxns = await db
    .select({ date: txn.date, payee: txn.payee, status: txn.status, billId: txn.billId, expectedCents: txn.expectedCents, id: txn.id })
    .from(txn)
    .where(and(sql`${txn.billId} is not null`, inArray(txn.status, ["expected", "posted"]), gte(txn.date, p.start), lt(txn.date, p.end)));
  const billNames = new Map((await db.select({ id: bill.id, name: bill.name }).from(bill)).map((b) => [b.id, b.name]));
  const billCents = await centsOf(db, billTxns.map((t) => t.id));
  for (const t of billTxns) days.get(t.date)?.bills.push({ name: (t.billId && billNames.get(t.billId)) || t.payee || "Bill", cents: billCents.get(t.id) ?? t.expectedCents ?? 0, paid: t.status === "posted" });
  const payday = settings.periodMode === "payday" ? p.start : paydayOf(Number(p.key.slice(0, 4)), Number(p.key.slice(5, 7)), ps);
  const pd = days.get(payday);
  if (pd) pd.payday = true;
  const mealStreams = (await db.select({ id: stream.id }).from(stream).where(eq(stream.kind, "meal_card"))).map((x) => x.id);
  const loads = await db
    .select({ id: txn.id, date: txn.date, status: txn.status, streamId: txn.streamId })
    .from(txn)
    .where(and(eq(txn.kind, "income"), inArray(txn.status, ["expected", "posted"]), gte(txn.date, p.start), lt(txn.date, p.end)));
  const loadCents = await centsOf(db, loads.map((l) => l.id));
  const mealWallets = new Set([...r.wallets.values()].filter((w) => isRestricted(w)).map((w) => w.id));
  const loadWallet = await walletOf(db, loads.map((l) => l.id));
  for (const l of loads) {
    if (!(l.streamId && mealStreams.includes(l.streamId)) && !mealWallets.has(loadWallet.get(l.id) ?? -1)) continue;
    const day = days.get(l.date);
    if (day) day.mealLoad = { cents: (day.mealLoad?.cents ?? 0) + (loadCents.get(l.id) ?? 0), arrived: l.status === "posted" || !!day.mealLoad?.arrived };
  }
  return [...days.values()];
}

async function centsOf(db: Dbx, ids: number[]): Promise<Map<number, number>> {
  const out = new Map<number, number>();
  if (!ids.length) return out;
  for (const r of await db.select({ txnId: posting.txnId, cents: posting.amountCents }).from(posting).where(inArray(posting.txnId, ids))) out.set(r.txnId, (out.get(r.txnId) ?? 0) + Math.abs(r.cents));
  return out;
}

async function walletOf(db: Dbx, ids: number[]): Promise<Map<number, number>> {
  const out = new Map<number, number>();
  if (!ids.length) return out;
  for (const r of await db.select({ txnId: posting.txnId, walletId: posting.walletId }).from(posting).where(inArray(posting.txnId, ids))) out.set(r.txnId, r.walletId);
  return out;
}

/** The review queue's size and age: statement lines not decided yet plus drafts (status
 *  review); `old` counts the ones that have waited more than 7 days. */
export async function reviewAge(db: Dbx, now = new Date()): Promise<ReviewAge> {
  const cutoff = new Date(now.getTime() - 7 * 86_400_000).toISOString();
  const lines = await db.select({ at: importLine.createdAt, payee: importLine.payee, cents: importLine.amountCents }).from(importLine).where(eq(importLine.status, "new"));
  const drafts = await db.select({ id: txn.id, at: txn.createdAt, payee: txn.payee }).from(txn).where(eq(txn.status, "review"));
  const draftCents = await centsOf(db, drafts.map((d) => d.id));
  const all = [...lines.map((l) => ({ at: l.at, payee: l.payee, cents: Math.abs(l.cents), kind: "line" as const })), ...drafts.map((d) => ({ at: d.at, payee: d.payee ?? "A draft", cents: draftCents.get(d.id) ?? 0, kind: "draft" as const }))].sort((a, b) => (a.at < b.at ? -1 : 1));
  const old = all.filter((x) => x.at < cutoff);
  return { lines: lines.length, drafts: drafts.length, old: old.length, oldest: old[0] ?? null };
}

/** The newest posted income (outside the meal card) that no allocation gave a job to. */
async function lastUnsplit(db: Dbx, refs: Refs, p: Period) {
  const rows = await db
    .select({ id: txn.id, date: txn.date, payee: txn.payee })
    .from(txn)
    .where(and(eq(txn.kind, "income"), eq(txn.status, "posted"), lt(txn.date, p.end), gte(txn.date, addDays(p.start, -62))));
  if (!rows.length) return null;
  const ids = rows.map((r) => r.id);
  const linked = new Set((await db.select({ txnId: allocation.txnId }).from(allocation).where(and(inArray(allocation.txnId, ids), isNull(allocation.voidedAt)))).map((a) => a.txnId));
  const cents = await centsOf(db, ids);
  const wallets = await walletOf(db, ids);
  const free = rows.filter((r) => !linked.has(r.id) && !isRestricted(refs.wallets.get(wallets.get(r.id) ?? -1))).sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : b.id - a.id));
  const t = free[0];
  return t ? { txnId: t.id, payee: t.payee, cents: cents.get(t.id) ?? 0, date: t.date } : null;
}

/** Setup steps (SPEC §8.13) that have no data yet, in words for the setup hero. */
export async function setupGaps(db: Dbx): Promise<string[]> {
  const out: string[] = [];
  const ws = (await db.select().from(wallet)).filter((w) => !w.archivedAt);
  if (!ws.some((w) => w.openingDate || w.openingCents)) out.push("opening balances");
  const streams = await db.select().from(stream);
  if (!streams.some((x) => x.kind === "salary" && x.active && (x.amountCents ?? 0) > 0)) out.push("the salary's net amount");
  const [b] = await db.select({ n: sql<number>`count(*)` }).from(bill).where(isNull(bill.cancelledOn));
  if (!b?.n) out.push("your bills");
  const [o] = await db
    .select({ n: sql<number>`count(*)` })
    .from(allocation)
    .where(and(eq(allocation.source, "opening"), isNull(allocation.voidedAt)));
  if (!o?.n) out.push("a job for the money you already have");
  return out;
}

/** The yearly values in use while this year's are unchecked (they fall back to the latest earlier year). */
async function paramsInUse(db: Dbx, year: number): Promise<ParamsCheck> {
  const meal = await getParam<number>(db, year, "meal_card_daily_card_eur");
  const ias = await getParam<number>(db, year, "ias_eur");
  return { year, mealDaily: meal ? { year: meal.year, value: Number(meal.value) } : null, ias: ias ? { year: ias.year, value: Number(ias.value) } : null };
}

/** The previous period's key when it is still open and has anything in it. */
async function previousOpen(db: Dbx, p: Period, s: Settings): Promise<string | null> {
  const prev = periodFor(addDays(p.start, -1), periodSettings(s));
  if (await isPeriodClosed(db, prev.key)) return null;
  const [any] = await db
    .select({ id: txn.id })
    .from(txn)
    .where(and(gte(txn.date, prev.start), lt(txn.date, prev.end), ne(txn.status, "void")))
    .limit(1);
  return any ? prev.key : null;
}

/** Day-to-day spending (every bucket but Fixed) from `from` to `to`, both included. */
async function spendSince(db: Dbx, refs: Refs, from: string, to: string) {
  let spentCents = 0;
  const txns = new Set<number>();
  for (const row of await postingsBetween(db, from, addDays(to, 1))) {
    const key: BucketKey | null = bucketOfPosting(row, refs);
    if (!key || key === "fixed") continue;
    spentCents -= row.amountCents;
    txns.add(row.txnId);
  }
  return { spentCents, count: txns.size };
}
