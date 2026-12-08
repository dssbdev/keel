import { and, desc, eq, gte, inArray, isNull, like, lt, lte, ne, or, sql } from "drizzle-orm";
import { BUCKET_KEYS, type BucketKey, type Settings, type TxnStatus } from "@bt/schema";
import type { Dbx } from "./index.ts";
import { activityLog, advance, allocation, bucket, category, goal, goalLine, importLine, period, posting, snapshot, stream, txn, wallet, wish, actorIs } from "./schema.ts";
import { activeBills, availableByBucket, bucketOfPosting, goalSaved, loadRefs, postingsBetween, readyToAssign, spentByCategory, walletBalances, type Refs } from "./totals.ts";
import { actorLabel, advanceState, closePlan, currentPeriod, daysOffSet, getDoc, getSettings, goalAvgMonthly, isPeriodClosed, netWorthOn, normPayee, periodSettings, suggestCategoryFor } from "./ledger.ts";
import { addDays, daysBetween, daysLeft, elapsedShare, nextPeriod, periodByKey, periodFor, today as lisbonToday, type Period } from "./money/periods.ts";
import { safeToSpend, paceTone } from "./money/safe.ts";
import { goalProgress } from "./money/goals.ts";
import { workingDaysInMonth } from "./money/holidays.ts";
import { checkAfford, type AffordContext, type AffordInput, type AffordResult } from "./money/afford.ts";

// The read side shared by the app, the MCP server and the snapshot (CLAUDE.md map). Every
// number on screen comes from here or from the totals it builds on; pages add their own
// queries for layout-only needs, never their own money rules.

export { walletBalances };

// ── lists ───────────────────────────────────────────────────────────────────
export async function listWallets(db: Dbx, o: { archived?: boolean } = {}) {
  const rows = await db.select().from(wallet).orderBy(wallet.sort, wallet.id);
  return o.archived ? rows : rows.filter((w) => !w.archivedAt);
}

export async function listBuckets(db: Dbx) {
  return db.select().from(bucket).orderBy(bucket.sort, bucket.id);
}

export async function listCategories(db: Dbx, o: { kind?: "expense" | "income"; archived?: boolean } = {}) {
  const refs = await loadRefs(db);
  const rows = (await db.select().from(category).orderBy(category.sort, category.id)).filter((c) => (!o.kind || c.kind === o.kind) && (o.archived || !c.archivedAt));
  return rows.map((c) => ({ ...c, bucketKey: c.bucketId ? (refs.buckets.get(c.bucketId)?.key ?? null) : null }));
}

export async function listStreams(db: Dbx) {
  return db.select().from(stream).orderBy(stream.sort, stream.id);
}

export async function listGoals(db: Dbx, o: { status?: "active" | "done" | "dropped" } = {}) {
  const rows = await db.select().from(goal).orderBy(goal.priority, goal.id);
  return o.status ? rows.filter((g) => g.status === o.status) : rows;
}

export async function suggestCategory(db: Dbx, payee: string): Promise<{ categoryId: number; hits: number } | null> {
  const r = await suggestCategoryFor(db, payee);
  return r ? { categoryId: r.categoryId, hits: r.hits } : null;
}

// ── the period ──────────────────────────────────────────────────────────────
export type BucketLine = { key: BucketKey; name: string; planned: number; spent: number; available: number; spentShare: number | null; tone: "green" | "amber" | "red" | null };

export type PeriodSummary = {
  period: Period;
  current: boolean;
  closed: boolean;
  sentence: string | null;
  elapsedShare: number;
  daysLeft: number;
  buckets: BucketLine[];
  readyToAssign: number;
  income: { arrived: number; expected: number };
  assigned: number;
  spent: number;
  billsStillDue: number;
  byCategory: { categoryId: number; name: string; bucketKey: BucketKey | null; spent: number }[];
};

/** Plan against actual by bucket and category, income arrived against expected, and the
 *  close state (MCP get_period, the Month board, Today's "This period"). */
export async function periodSummary(db: Dbx, key?: string, s?: Settings, today = lisbonToday()): Promise<PeriodSummary> {
  const settings = s ?? (await getSettings(db));
  const ps = periodSettings(settings);
  const p = key ? periodByKey(key, ps) : periodFor(today, ps);
  const refs = await loadRefs(db);
  const { allocated, spent, available } = await availableByBucket(db, p, refs);
  const share = elapsedShare(p, today);
  const rows = await postingsBetween(db, p.start, p.end, ["posted", "expected"]);
  let arrived = 0;
  let expected = 0;
  let billsStillDue = 0;
  for (const r of rows) {
    const cat = r.categoryId ? refs.categories.get(r.categoryId) : undefined;
    const restricted = refs.wallets.get(r.walletId)?.kind === "meal_card";
    if (cat?.kind === "income" && !restricted) {
      if (r.status === "posted") arrived += r.amountCents;
      else expected += r.amountCents;
    }
    if (r.status === "expected" && r.billId) billsStillDue -= r.amountCents;
  }
  const buckets: BucketLine[] = [];
  for (const b of [...refs.buckets.values()].sort((x, y) => x.sort - y.sort)) {
    const planned = allocated[b.key];
    const sp = spent[b.key];
    const left = available[b.key];
    const spentShare = planned > 0 ? sp / planned : null;
    // Pace (spent against time) only means something for day-to-day spending: Flex and the
    // meal card. Fixed is judged by whether the bills still due fit; the saving buckets and
    // Extras only by going below zero.
    const tone = left < 0 ? "red" : b.key === "flex" || b.key === "meal_card" ? (spentShare === null ? null : paceTone(spentShare, share)) : b.key === "fixed" ? (billsStillDue > left ? "amber" : planned > 0 ? "green" : null) : null;
    buckets.push({ key: b.key, name: b.name, planned, spent: sp, available: left, spentShare, tone });
  }
  const mealId = refs.bucketByKey.get("meal_card")?.id ?? -1;
  const assigned = (await db.select({ amountCents: allocation.amountCents, source: allocation.source, bucketId: allocation.bucketId }).from(allocation).where(and(eq(allocation.period, p.key), isNull(allocation.voidedAt)))).filter((a) => (a.source === "split" || a.source === "assign") && a.bucketId !== mealId).reduce((t, a) => t + a.amountCents, 0);
  const byCat = await spentByCategory(db, p, refs);
  const byCategory = [...byCat.entries()].map(([id, cents]) => {
    const c = refs.categories.get(id)!;
    return { categoryId: id, name: c.name, bucketKey: c.bucketId ? (refs.buckets.get(c.bucketId)?.key ?? null) : null, spent: cents };
  });
  byCategory.sort((x, y) => y.spent - x.spent);
  const [prow] = await db.select({ closedAt: period.closedAt, sentence: period.sentence }).from(period).where(eq(period.key, p.key));
  return {
    period: p,
    current: p.start <= today && today < p.end,
    closed: !!prow?.closedAt,
    sentence: prow?.sentence ?? null,
    elapsedShare: share,
    daysLeft: daysLeft(p, today),
    buckets,
    readyToAssign: await readyToAssign(db, p, refs),
    income: { arrived, expected },
    assigned,
    spent: spent.fixed + spent.flex + spent.extras + spent.meal_card,
    billsStillDue,
    byCategory,
  };
}

export type SafeNow = {
  today: string;
  period: Period;
  daysLeft: number;
  nextPayday: string;
  perDayEuros: number;
  perDayCents: number;
  flexLeft: number;
  fixedShortfall: number;
  tone: "green" | "amber" | "red";
  spentShare: number | null;
  elapsedShare: number;
  extrasAvailable: number;
  mealCard: number;
  billsStillDue: number;
};

/** Safe to spend (SPEC §3.9), with Extras beside it and the meal card on its own. */
export async function safeNow(db: Dbx, today = lisbonToday(), s?: Settings): Promise<SafeNow> {
  const settings = s ?? (await getSettings(db));
  const sum = await periodSummary(db, undefined, settings, today);
  const flex = sum.buckets.find((b) => b.key === "flex")!;
  const fixed = sum.buckets.find((b) => b.key === "fixed")!;
  const extras = sum.buckets.find((b) => b.key === "extras")!;
  const safe = safeToSpend({ flexAvailable: flex.available, fixedAvailable: fixed.available, billsStillDue: sum.billsStillDue, daysLeft: sum.daysLeft, flexPlanned: flex.planned, flexSpent: flex.spent, elapsedShare: sum.elapsedShare });
  const bal = await walletBalances(db);
  const ws = await db.select().from(wallet);
  const mealCard = ws.filter((w) => w.kind === "meal_card" && !w.archivedAt).reduce((t, w) => t + (bal.get(w.id) ?? 0), 0);
  const nextPayday = settings.periodMode === "payday" ? sum.period.end : nextPeriod(sum.period.key, periodSettings(settings)).start;
  return { today, period: sum.period, daysLeft: sum.daysLeft, nextPayday, perDayEuros: safe.perDayEuros, perDayCents: safe.perDayCents, flexLeft: safe.flexLeft, fixedShortfall: safe.fixedShortfall, tone: safe.tone, spentShare: safe.spentShare, elapsedShare: sum.elapsedShare, extrasAvailable: extras.available, mealCard, billsStillDue: sum.billsStillDue };
}

// ── nav, expected entries, bills due ────────────────────────────────────────
export type NavCounts = { review: number; expected: number; due: number; wishes: number };

export async function navCounts(db: Dbx, today = lisbonToday()): Promise<NavCounts> {
  const [lines] = await db.select({ n: sql<number>`count(*)` }).from(importLine).where(eq(importLine.status, "new"));
  const [drafts] = await db.select({ n: sql<number>`count(*)` }).from(txn).where(eq(txn.status, "review"));
  const exp = await db
    .select({ date: txn.date, billId: txn.billId })
    .from(txn)
    .where(and(eq(txn.status, "expected"), lte(txn.date, addDays(today, 7))));
  const [ready] = await db.select({ n: sql<number>`count(*)` }).from(wish).where(and(eq(wish.status, "waiting"), lte(wish.waitUntil, today)));
  return { review: (lines?.n ?? 0) + (drafts?.n ?? 0), expected: exp.filter((e) => !e.billId && e.date <= today).length, due: exp.filter((e) => e.billId).length, wishes: ready?.n ?? 0 };
}

export type ExpectedRow = { id: number; date: string; kind: string; payee: string | null; cents: number; walletId: number; walletName: string; categoryId: number | null; streamId: number | null; billId: number | null; overdue: boolean; daysAway: number };

/** Pending expected entries up to `until` (overdue ones included), soonest first. */
export async function pendingExpected(db: Dbx, until: string, today = lisbonToday()): Promise<ExpectedRow[]> {
  const refs = await loadRefs(db);
  const rows = await postingsBetween(db, null, addDays(until, 1), ["expected"]);
  return rows
    .map((r) => ({ id: r.txnId, date: r.date, kind: r.kind, payee: r.payee, cents: Math.abs(r.amountCents), walletId: r.walletId, walletName: refs.wallets.get(r.walletId)?.name ?? "", categoryId: r.categoryId, streamId: r.streamId, billId: r.billId, overdue: r.date < today, daysAway: daysBetween(today, r.date) }))
    .sort((x, y) => (x.date < y.date ? -1 : x.date > y.date ? 1 : x.id - y.id));
}

export type BillDue = { billId: number; name: string; kind: string; cents: number; date: string; daysAway: number; autopay: boolean; txnId: number; priceChanged: boolean };

export async function billsDueWithin(db: Dbx, days: number, today = lisbonToday()): Promise<BillDue[]> {
  const bills = new Map((await activeBills(db)).map((b) => [b.id, b]));
  return (await pendingExpected(db, addDays(today, days), today))
    .filter((e) => e.billId && bills.has(e.billId))
    .map((e) => {
      const b = bills.get(e.billId!)!;
      return { billId: b.id, name: b.name, kind: b.kind, cents: e.cents, date: e.date, daysAway: e.daysAway, autopay: b.autopay, txnId: e.id, priceChanged: !!b.priceChangedAt };
    });
}

// ── goals and advances ──────────────────────────────────────────────────────
export type GoalView = { id: number; name: string; kind: string; status: string; priority: number; targetCents: number; targetDate: string | null; savedCents: number; remainingCents: number; pct: number; monthlyNeedCents: number; onPace: boolean | null; fundedBy: string | null; avgMonthlyCents: number; lines: { label: string; plannedCents: number }[]; vaultNote: string | null; createdOn: string };

export async function goalsWithProgress(db: Dbx, o: { status?: "active" | "done" | "dropped" } = { status: "active" }, today = lisbonToday(), s?: Settings): Promise<GoalView[]> {
  const settings = s ?? (await getSettings(db));
  const ps = periodSettings(settings);
  const saved = await goalSaved(db);
  const lines = await db.select().from(goalLine).orderBy(goalLine.sort);
  const cur = periodFor(today, ps).key;
  const out: GoalView[] = [];
  for (const g of await listGoals(db, o)) {
    const avg = await goalAvgMonthly(db, g.id);
    const endKey = g.targetDate ? periodFor(g.targetDate, ps).key : cur;
    const left = Math.max(1, (Number(endKey.slice(0, 4)) - Number(cur.slice(0, 4))) * 12 + Number(endKey.slice(5, 7)) - Number(cur.slice(5, 7)) + 1);
    const prog = goalProgress({ targetCents: g.targetCents, savedCents: saved.get(g.id) ?? 0, startOn: g.createdOn, targetDate: g.targetDate, today, periodsLeft: left, avgMonthlyCents: avg });
    out.push({ id: g.id, name: g.name, kind: g.kind, status: g.status, priority: g.priority, targetCents: g.targetCents, targetDate: g.targetDate, savedCents: saved.get(g.id) ?? 0, remainingCents: prog.remainingCents, pct: prog.pct, monthlyNeedCents: prog.monthlyNeedCents, onPace: prog.onPace, fundedBy: prog.fundedBy, avgMonthlyCents: avg, lines: lines.filter((l) => l.goalId === g.id).map((l) => ({ label: l.label, plannedCents: l.plannedCents })), vaultNote: g.vaultNote, createdOn: g.createdOn });
  }
  return out;
}

export type AdvanceView = { id: number; createdOn: string; period: string; amountCents: number; bucket: BucketKey; reason: string; months: number; status: string; paidCents: number; outstandingCents: number; installmentsPaid: number; installmentsTotal: number; next: { period: string; cents: number } | null; batchId: string | null; actor: string; client: string | null };

export async function advancesWithState(db: Dbx, o: { status?: "open" | "repaid" | "void" } = { status: "open" }, today = lisbonToday(), s?: Settings): Promise<AdvanceView[]> {
  const settings = s ?? (await getSettings(db));
  const refs = await loadRefs(db);
  const rows = (await db.select().from(advance).orderBy(desc(advance.id))).filter((v) => !o.status || v.status === o.status);
  const out: AdvanceView[] = [];
  for (const v of rows) {
    const st = await advanceState(db, v, settings, today);
    out.push({ id: v.id, createdOn: v.createdOn, period: v.period, amountCents: v.amountCents, bucket: refs.buckets.get(v.bucketId)!.key, reason: v.reason, months: v.months, status: v.status, paidCents: st.paidCents, outstandingCents: st.outstandingCents, installmentsPaid: st.installments.filter((i) => i.started).length, installmentsTotal: st.installments.length, next: st.next ? { period: st.next.period, cents: st.next.cents } : null, batchId: v.batchId, actor: v.actor, client: v.client });
  }
  return out;
}

// ── check_afford ────────────────────────────────────────────────────────────
export async function affordContext(db: Dbx, today = lisbonToday(), s?: Settings): Promise<AffordContext> {
  const settings = s ?? (await getSettings(db));
  const safe = await safeNow(db, today, settings);
  const sum = await periodSummary(db, undefined, settings, today);
  const b = (k: BucketKey) => sum.buckets.find((x) => x.key === k)!;
  const goals = await goalsWithProgress(db, { status: "active" }, today, settings);
  const advs = await advancesWithState(db, { status: "open" }, today, settings);
  const streams = await listStreams(db);
  const salary = streams.find((x) => x.kind === "salary" && x.active);
  const y = Number(today.slice(0, 4));
  const m = Number(today.slice(5, 7));
  const cur = periodFor(today, periodSettings(settings)).key;
  return {
    today,
    daysLeft: safe.daysLeft,
    nextPayday: safe.nextPayday,
    flexAvailable: b("flex").available,
    fixedAvailable: b("fixed").available,
    billsStillDue: sum.billsStillDue,
    flexPlanned: b("flex").planned,
    flexSpent: b("flex").spent,
    elapsedShare: sum.elapsedShare,
    extrasAvailable: b("extras").available,
    extrasPlanned: b("extras").planned,
    goals: goals.map((g) => {
      const endKey = g.targetDate ? periodFor(g.targetDate, periodSettings(settings)).key : cur;
      return { id: g.id, name: g.name, targetCents: g.targetCents, savedCents: g.savedCents, startOn: g.createdOn, targetDate: g.targetDate, periodsLeft: Math.max(1, (Number(endKey.slice(0, 4)) - y) * 12 + Number(endKey.slice(5, 7)) - Number(cur.slice(5, 7)) + 1), avgMonthlyCents: g.avgMonthlyCents };
    }),
    outstandingByBucket: { flex: advs.filter((v) => v.bucket === "flex").reduce((t, v) => t + v.outstandingCents, 0), extras: advs.filter((v) => v.bucket === "extras").reduce((t, v) => t + v.outstandingCents, 0) },
    openAdvances: advs.length,
    guardrails: settings.guardrails,
    salaryNetCents: salary?.amountCents ?? null,
    workingDaysThisMonth: workingDaysInMonth(y, m, settings.holidays, await daysOffSet(db)),
    hoursPerDay: settings.hoursPerDay,
    wishWait: settings.wishWait,
  } as AffordContext;
}

/** check_afford (SPEC §3.17) against today's numbers. */
export async function checkAffordNow(db: Dbx, input: AffordInput, today = lisbonToday()): Promise<AffordResult> {
  return checkAfford(await affordContext(db, input.date ?? today), input);
}

// ── transactions ────────────────────────────────────────────────────────────
export type TxnFilters = { text?: string; from?: string; to?: string; wallet?: number; category?: number; bucket?: BucketKey; status?: TxnStatus | TxnStatus[]; kind?: string; min?: number; max?: number; goal?: number; batch?: string; ids?: number[]; limit?: number; offset?: number };

export type TxnView = {
  id: number;
  date: string;
  kind: string;
  status: TxnStatus;
  payee: string | null;
  note: string | null;
  amountCents: number;
  postings: { walletId: number; walletName: string; walletKind: string; categoryId: number | null; categoryName: string | null; bucket: BucketKey | null; amountCents: number; memo: string | null }[];
  goalId: number | null;
  source: string;
  actor: string;
  via: string;
  client: string | null;
  actorLabel: string;
  batchId: string | null;
  vatRate: number | null;
  nifOnInvoice: boolean | null;
  efatura: string | null;
  streamId: number | null;
  billId: number | null;
  refundOf: number | null;
  expectedCents: number | null;
  voidReason: string | null;
  hash: string | null;
  createdAt: string;
};

/** Transactions with their postings, newest first. Amount filters are on the absolute total. */
export async function findTransactions(db: Dbx, f: TxnFilters = {}): Promise<TxnView[]> {
  const refs = await loadRefs(db);
  const statuses = f.status ? (Array.isArray(f.status) ? f.status : [f.status]) : (["posted", "review", "expected"] as TxnStatus[]);
  const conds = [inArray(txn.status, statuses), f.from ? gte(txn.date, f.from) : undefined, f.to ? lte(txn.date, f.to) : undefined, f.kind ? eq(txn.kind, f.kind as "expense") : undefined, f.goal ? eq(txn.goalId, f.goal) : undefined, f.batch ? eq(txn.batchId, f.batch) : undefined, f.ids?.length ? inArray(txn.id, f.ids) : undefined, f.text ? or(like(txn.payee, `%${f.text}%`), like(txn.note, `%${f.text}%`)) : undefined].filter(Boolean);
  const rows = await db
    .select()
    .from(txn)
    .where(and(...conds))
    .orderBy(desc(txn.date), desc(txn.id));
  const ids = rows.map((r) => r.id);
  const ps = ids.length ? await db.select().from(posting).where(inArray(posting.txnId, ids)) : [];
  const byTxn = new Map<number, typeof ps>();
  for (const p of ps) byTxn.set(p.txnId, [...(byTxn.get(p.txnId) ?? []), p]);
  const out: TxnView[] = [];
  const foldText = f.text ? normPayee(f.text) : "";
  for (const t of rows) {
    const postings = (byTxn.get(t.id) ?? []).map((p) => {
      const w = refs.wallets.get(p.walletId);
      const c = p.categoryId ? refs.categories.get(p.categoryId) : undefined;
      return { walletId: p.walletId, walletName: w?.name ?? "", walletKind: w?.kind ?? "", categoryId: p.categoryId, categoryName: c?.name ?? null, bucket: bucketOfPosting({ bucketId: p.bucketId, goalId: t.goalId, walletId: p.walletId, categoryId: p.categoryId }, refs), amountCents: p.amountCents, memo: p.memo };
    });
    const amountCents = t.kind === "transfer" ? Math.abs(postings[0]?.amountCents ?? 0) : postings.reduce((s, p) => s + p.amountCents, 0);
    if (f.wallet && !postings.some((p) => p.walletId === f.wallet)) continue;
    if (f.category && !postings.some((p) => p.categoryId === f.category)) continue;
    if (f.bucket && !postings.some((p) => p.bucket === f.bucket)) continue;
    if (f.min != null && Math.abs(amountCents) < f.min) continue;
    if (f.max != null && Math.abs(amountCents) > f.max) continue;
    if (foldText && !normPayee(`${t.payee ?? ""} ${t.note ?? ""}`).includes(foldText) && !(t.payee ?? "").toLowerCase().includes(f.text!.toLowerCase())) continue;
    out.push({ id: t.id, date: t.date, kind: t.kind, status: t.status, payee: t.payee, note: t.note, amountCents, postings, goalId: t.goalId, source: t.source, actor: t.actor, via: t.via, client: t.client, actorLabel: actorLabel({ actor: t.actor, client: t.client }), batchId: t.batchId, vatRate: t.vatRate, nifOnInvoice: t.nifOnInvoice, efatura: t.efatura, streamId: t.streamId, billId: t.billId, refundOf: t.refundOf, expectedCents: t.expectedCents, voidReason: t.voidReason, hash: t.hash, createdAt: t.createdAt });
  }
  const start = f.offset ?? 0;
  return out.slice(start, start + (f.limit ?? 50));
}

/** Spending grouped (MCP summarize_spending): posted expense postings, sign flipped. */
export async function summarizeSpending(db: Dbx, x: { from: string; to: string; by: "category" | "payee" | "bucket" | "month" | "wallet" }): Promise<{ key: string; cents: number; count: number }[]> {
  const refs = await loadRefs(db);
  const groups = new Map<string, { cents: number; count: number }>();
  for (const p of await postingsBetween(db, x.from, addDays(x.to, 1))) {
    const cat = p.categoryId ? refs.categories.get(p.categoryId) : undefined;
    if (cat?.kind !== "expense") continue;
    const key = x.by === "category" ? cat.name : x.by === "payee" ? (p.payee ?? "(no payee)") : x.by === "bucket" ? (bucketOfPosting(p, refs) ?? "none") : x.by === "month" ? p.date.slice(0, 7) : (refs.wallets.get(p.walletId)?.name ?? "");
    const g = groups.get(key) ?? { cents: 0, count: 0 };
    g.cents -= p.amountCents;
    g.count++;
    groups.set(key, g);
  }
  return [...groups.entries()].map(([key, g]) => ({ key, ...g })).sort((a, b) => b.cents - a.cents);
}

// ── activity ────────────────────────────────────────────────────────────────
export async function listActivity(db: Dbx, o: { actor?: "owner" | "claude" | "system"; limit?: number; batch?: string } = {}) {
  const rows = await db
    .select()
    .from(activityLog)
    .where(and(o.actor ? actorIs(activityLog.actor, o.actor) : undefined, o.batch ? eq(activityLog.batchId, o.batch) : undefined))
    .orderBy(desc(activityLog.id))
    .limit(o.limit ?? 50);
  return rows.map((r) => ({ ...r, who: actorLabel({ actor: r.actor, client: r.client }) }));
}

// ── net worth (headline) ────────────────────────────────────────────────────
export async function netWorthNow(db: Dbx, today = lisbonToday(), s?: Settings) {
  const nw = await netWorthOn(db, today, s);
  const [last] = await db.select().from(snapshot).orderBy(desc(snapshot.period)).limit(1);
  return { ...nw, lastSnapshot: last ? { period: last.period, netWorthCents: last.netWorthCents } : null, changeCents: last ? nw.netWorthCents - last.netWorthCents : null };
}

// ── the briefing (MCP get_briefing, data/snapshot.json) ─────────────────────
export async function briefing(db: Dbx, today = lisbonToday()) {
  const s = await getSettings(db);
  const [playbook, safe, period, due, expected, nav, goals, advances, nw, activity] = await Promise.all([
    getDoc(db, "playbook"),
    safeNow(db, today, s),
    periodSummary(db, undefined, s, today),
    billsDueWithin(db, 14, today),
    pendingExpected(db, addDays(today, 14), today),
    navCounts(db, today),
    goalsWithProgress(db, { status: "active" }, today, s),
    advancesWithState(db, { status: "open" }, today, s),
    netWorthNow(db, today, s),
    listActivity(db, { limit: 25 }),
  ]);
  const ready = await db
    .select()
    .from(wish)
    .where(and(eq(wish.status, "waiting"), lte(wish.waitUntil, today)));
  const prevKey = periodFor(addDays(period.period.start, -1), periodSettings(s)).key;
  const prevOpen = period.period.start <= today && !(await isPeriodClosed(db, prevKey)) && (await db.select({ id: txn.id }).from(txn).where(and(lt(txn.date, period.period.start), ne(txn.status, "void"))).limit(1)).length > 0;
  return {
    playbook: playbook?.body ?? "",
    today,
    setupDone: s.setupDone,
    safeToSpend: { perDay: safe.perDayEuros, perDayCents: safe.perDayCents, until: safe.nextPayday, daysLeft: safe.daysLeft, flexLeftCents: safe.flexLeft, fixedShortfallCents: safe.fixedShortfall, tone: safe.tone, extrasCents: safe.extrasAvailable, mealCardCents: safe.mealCard },
    period: { key: period.period.key, start: period.period.start, end: period.period.end, buckets: period.buckets.map((b) => ({ bucket: b.key, plannedCents: b.planned, spentCents: b.spent, leftCents: b.available, tone: b.tone })), readyToAssignCents: period.readyToAssign, incomeArrivedCents: period.income.arrived, incomeExpectedCents: period.income.expected, previousPeriodOpen: prevOpen ? prevKey : null },
    billsDue14: due.map((b) => ({ bill: b.name, cents: b.cents, date: b.date, daysAway: b.daysAway, autopay: b.autopay, entry: b.txnId })),
    expectedEntries: expected.filter((e) => !e.billId).map((e) => ({ entry: e.id, payee: e.payee, cents: e.cents, date: e.date, wallet: e.walletName, overdue: e.overdue })),
    reviewQueue: nav.review,
    goals: goals.map((g) => ({ goal: g.name, id: g.id, savedCents: g.savedCents, targetCents: g.targetCents, targetDate: g.targetDate, onPace: g.onPace, monthlyNeedCents: g.monthlyNeedCents })),
    advances: advances.map((v) => ({ advance: v.id, reason: v.reason, bucket: v.bucket, outstandingCents: v.outstandingCents, next: v.next })),
    readyWishes: ready.map((w) => ({ wish: w.name, id: w.id, priceCents: w.priceCents })),
    netWorth: { cents: nw.netWorthCents, changeSinceSnapshotCents: nw.changeCents, liquidCents: nw.liquidCents, mealCardCents: nw.mealCardCents, investedCents: nw.investedCents, itemsCents: nw.itemsCents, owedToFutureMeCents: nw.advancesCents },
    activity: activity.map((x) => ({ at: x.at, who: x.who, summary: x.summary, batch: x.batchId })),
  };
}

/** For a close preview (the app's Close flow and MCP close_period dry runs). */
export { closePlan };

export const isBucketKey = (k: string): k is BucketKey => (BUCKET_KEYS as readonly string[]).includes(k);
export type { Refs };
export { isNull };
