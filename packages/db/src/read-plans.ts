import { and, eq, gte, inArray, isNull } from "drizzle-orm";
import type { BucketKey, Settings, WishStatus } from "@bt/schema";
import type { Dbx } from "./index.ts";
import { allocation, stream, txn, wish } from "./schema.ts";
import { allocationsIn, isRestricted, loadRefs, postingsBetween } from "./totals.ts";
import { fold, getSettings, periodSettings } from "./ledger.ts";
import { advancesWithState, affordContext, findTransactions, goalsWithProgress, type AdvanceView, type GoalView } from "./read.ts";
import { checkAfford, type AffordContext } from "./money/afford.ts";
import type { AdvanceBlocked, AdvancePlan } from "./money/advances.ts";
import { goalProgress } from "./money/goals.ts";
import { fmtEur } from "./money/parse.ts";
import { daysBetween, periodFor, prevPeriod, today as lisbonToday } from "./money/periods.ts";

// The Plans reads (SPEC §3.11–§3.13, §8.6): goals with their pace, wishes with their fit,
// advances, the money freed up in Extras, what waiting saved and where the extra money went.
// Built on read.ts and totals.ts; the app's Plans page uses them and the MCP server may.

// ── goals ───────────────────────────────────────────────────────────────────
export type GoalPace = "on_pace" | "behind" | "no_date" | "done";
export type GoalPlan = GoalView & { pace: GoalPace; expectedByNowCents: number | null };

/** Goals with the pace key (GOAL_PACE) and the straight-line amount expected by today. */
export async function goalsPlanned(db: Dbx, o: { status?: "active" | "done" | "dropped" } = { status: "active" }, today = lisbonToday(), s?: Settings): Promise<GoalPlan[]> {
  const goals = await goalsWithProgress(db, o, today, s);
  return goals.map((g) => {
    const p = goalProgress({ targetCents: g.targetCents, savedCents: g.savedCents, startOn: g.createdOn, targetDate: g.targetDate, today, periodsLeft: 1, avgMonthlyCents: g.avgMonthlyCents });
    const pace: GoalPace = g.status === "done" || g.savedCents >= g.targetCents ? "done" : g.onPace === null ? "no_date" : g.onPace ? "on_pace" : "behind";
    return { ...g, pace, expectedByNowCents: p.expectedByNowCents };
  });
}

export type GoalSpend = { txnId: number; date: string; payee: string | null; note: string | null; categoryName: string | null; cents: number; actor: string; actorLabel: string };
export type GoalLineActual = { label: string; plannedCents: number; actualCents: number };
export type GoalDetail = { goal: GoalPlan; spent: GoalSpend[]; spentCents: number; lines: GoalLineActual[]; otherCents: number; contributions: { period: string; cents: number }[]; afterDate: boolean };

/** One goal for its drawer: spending tagged to it, its lines as plan against actual (a
 *  posting counts against the first line whose label appears in its payee, note, memo or
 *  category, or whose label holds the category's name; the rest is "other"), and the money
 *  put in per period. */
export async function goalDetail(db: Dbx, goalId: number, today = lisbonToday()): Promise<GoalDetail | null> {
  const [goal] = (await goalsPlanned(db, {}, today)).filter((g) => g.id === goalId);
  if (!goal) return null;
  const txns = await findTransactions(db, { goal: goalId, status: "posted", kind: "expense", limit: 1000 });
  const spent: GoalSpend[] = txns.map((t) => ({ txnId: t.id, date: t.date, payee: t.payee, note: t.note, categoryName: t.postings[0]?.categoryName ?? null, cents: -t.amountCents, actor: t.actor, actorLabel: t.actorLabel }));
  const lines: GoalLineActual[] = goal.lines.map((l) => ({ label: l.label, plannedCents: l.plannedCents, actualCents: 0 }));
  let otherCents = 0;
  for (const t of txns) {
    for (const p of t.postings) {
      const hay = fold([t.payee, t.note, p.memo, p.categoryName].filter(Boolean).join(" "));
      const cat = fold(p.categoryName);
      const line = lines.find((l) => {
        const lab = fold(l.label);
        return lab && (hay.includes(lab) || (cat && lab.includes(cat)));
      });
      if (line) line.actualCents -= p.amountCents;
      else otherCents -= p.amountCents;
    }
  }
  const allocs = await db
    .select({ period: allocation.period, amountCents: allocation.amountCents, source: allocation.source })
    .from(allocation)
    .where(and(eq(allocation.goalId, goalId), isNull(allocation.voidedAt)));
  const per = new Map<string, number>();
  for (const a of allocs) if (a.source !== "rollover") per.set(a.period, (per.get(a.period) ?? 0) + a.amountCents);
  const contributions = [...per.entries()].map(([period, cents]) => ({ period, cents })).sort((a, b) => b.period.localeCompare(a.period));
  return { goal, spent, spentCents: spent.reduce((s, x) => s + x.cents, 0), lines, otherCents, contributions, afterDate: !!goal.targetDate && goal.targetDate < today };
}

// ── wishes ──────────────────────────────────────────────────────────────────
/** fits = the money is there now (Extras, or the wish's goal); advance = an advance within the
 *  guardrails covers the shortfall; goal = no advance fits, but at most a year of Extras'
 *  inflow covers it (or its own goal is still filling); too_big = neither. */
export type WishFit = "fits" | "goal" | "advance" | "too_big";

export type WishView = {
  id: number;
  name: string;
  priceCents: number;
  url: string | null;
  note: string | null;
  addedOn: string;
  waitUntil: string;
  status: WishStatus;
  /** Open (waiting or ready) and its waiting period is over. */
  ready: boolean;
  /** Days until waitUntil (0 once ready). */
  daysLeft: number;
  goalId: number | null;
  goalName: string | null;
  paidFrom: "extras" | "goal";
  fit: WishFit | null;
  /** Why the pill says what it says (a computed sentence). */
  fitSentence: string | null;
  advance: AdvancePlan | null;
  /** Periods of Extras' inflow that cover the shortfall (fit = goal from Extras). */
  periodsOfExtras: number | null;
  droppedOn: string | null;
  txnId: number | null;
};

const isOpen = (s: string) => s === "waiting" || s === "ready";
const nPeriods = (n: number) => `${n} ${n === 1 ? "period" : "periods"}`;

/** What reaches Extras per period through split rules and assigns (this period, else the last). */
export async function extrasInflow(db: Dbx, today = lisbonToday(), s?: Settings): Promise<number> {
  const settings = s ?? (await getSettings(db));
  const ps = periodSettings(settings);
  const refs = await loadRefs(db);
  const id = refs.bucketByKey.get("extras")?.id;
  const sum = (rows: Awaited<ReturnType<typeof allocationsIn>>) => rows.filter((r) => r.bucketId === id && (r.source === "split" || r.source === "assign")).reduce((t, r) => t + r.amountCents, 0);
  const cur = periodFor(today, ps);
  const now = sum(await allocationsIn(db, cur.key));
  return now > 0 ? now : sum(await allocationsIn(db, prevPeriod(cur.key, ps).key));
}

/** The fit of one open wish against the afford context (pure). */
export function wishFit(ctx: AffordContext, w: { priceCents: number; goalId: number | null }, inflowCents: number): Pick<WishView, "paidFrom" | "fit" | "fitSentence" | "advance" | "periodsOfExtras"> {
  const g = w.goalId ? ctx.goals.find((x) => x.id === w.goalId) : undefined;
  if (g) {
    const r = checkAfford(ctx, { amountCents: w.priceCents, from: { goalId: g.id } });
    return { paidFrom: "goal", fit: r.fits ? "fits" : "goal", fitSentence: r.fits ? `${g.name} holds ${fmtEur(g.savedCents)}, enough for it.` : `${g.name} holds ${fmtEur(g.savedCents)} of the ${fmtEur(w.priceCents)}.`, advance: null, periodsOfExtras: null };
  }
  const r = checkAfford(ctx, { amountCents: w.priceCents, from: "extras" });
  if (r.fits) return { paidFrom: "extras", fit: "fits", fitSentence: `Extras holds ${fmtEur(ctx.extrasAvailable)}: ${fmtEur(r.extrasAfter)} left after it.`, advance: null, periodsOfExtras: null };
  const plan = r.advance && !("blockedBy" in r.advance) ? r.advance : null;
  if (plan) return { paidFrom: "extras", fit: "advance", fitSentence: r.sentence, advance: plan, periodsOfExtras: null };
  const short = w.priceCents - Math.max(0, ctx.extrasAvailable);
  const n = inflowCents > 0 ? Math.ceil(short / inflowCents) : null;
  if (n !== null && n <= 12) return { paidFrom: "extras", fit: "goal", fitSentence: `${fmtEur(short)} short in Extras: ${nPeriods(n)} of Extras at ${fmtEur(inflowCents)} each.`, advance: null, periodsOfExtras: n };
  const blocked = r.advance && "blockedBy" in r.advance ? (r.advance as AdvanceBlocked).sentence : null;
  return { paidFrom: "extras", fit: "too_big", fitSentence: blocked ?? r.sentence, advance: null, periodsOfExtras: n };
}

/** Wishes with their fit. `open` = waiting or ready (the wishlist); `all` adds bought and dropped. */
export async function wishesWithFit(db: Dbx, o: { status?: "open" | "all" } = { status: "open" }, today = lisbonToday(), ctx?: AffordContext, inflow?: number): Promise<WishView[]> {
  const c = ctx ?? (await affordContext(db, today));
  const inflowCents = inflow ?? (await extrasInflow(db, today));
  const rows = await db.select().from(wish).orderBy(wish.waitUntil, wish.id);
  const goals = new Map(c.goals.map((g) => [g.id, g.name]));
  const out: WishView[] = [];
  for (const w of rows) {
    if (o.status !== "all" && !isOpen(w.status)) continue;
    const open = isOpen(w.status);
    const none = { paidFrom: (w.goalId && goals.has(w.goalId) ? "goal" : "extras") as WishView["paidFrom"], fit: null, fitSentence: null, advance: null, periodsOfExtras: null };
    let fit: Pick<WishView, "paidFrom" | "fit" | "fitSentence" | "advance" | "periodsOfExtras"> = none;
    // A wish the afford check can't read (a zero price written by hand) keeps no pill.
    if (open)
      try {
        fit = wishFit(c, w, inflowCents);
      } catch {}
    out.push({ id: w.id, name: w.name, priceCents: w.priceCents, url: w.url, note: w.note, addedOn: w.addedOn, waitUntil: w.waitUntil, status: w.status, ready: open && w.waitUntil <= today, daysLeft: Math.max(0, daysBetween(today, w.waitUntil)), goalId: w.goalId, goalName: w.goalId ? (goals.get(w.goalId) ?? null) : null, droppedOn: w.droppedOn, txnId: w.txnId, ...fit });
  }
  return out;
}

export type FreedUp = { extrasCents: number; fitting: WishView[]; fittingCents: number; leftAfterCents: number };

/** Ready wishes paid from Extras that fit in it together, oldest-ready first (one that doesn't
 *  fit is skipped, and the next may still fit). */
export function freedUp(wishes: WishView[], extrasCents: number): FreedUp {
  const ready = wishes.filter((w) => w.ready && w.paidFrom === "extras").sort((a, b) => a.waitUntil.localeCompare(b.waitUntil) || a.id - b.id);
  let left = extrasCents;
  const fitting: WishView[] = [];
  for (const w of ready) {
    if (w.priceCents > left) continue;
    fitting.push(w);
    left -= w.priceCents;
  }
  return { extrasCents, fitting, fittingCents: extrasCents - left, leftAfterCents: left };
}

export type WaitingSaved = { year: number; dropped: { id: number; name: string; priceCents: number; droppedOn: string }[]; droppedCents: number; bought: number; boughtCents: number };

/** Wishes dropped this calendar year ("not spent this year"), against the ones bought. */
export async function waitingSaved(db: Dbx, today = lisbonToday()): Promise<WaitingSaved> {
  const year = Number(today.slice(0, 4));
  const from = `${year}-01-01`;
  const dropped = (await db.select().from(wish).where(and(eq(wish.status, "dropped"), gte(wish.droppedOn, from)))).map((w) => ({ id: w.id, name: w.name, priceCents: w.priceCents, droppedOn: w.droppedOn! })).sort((a, b) => b.droppedOn.localeCompare(a.droppedOn) || b.id - a.id);
  const bought = await db
    .select({ cents: wish.priceCents })
    .from(wish)
    .innerJoin(txn, eq(wish.txnId, txn.id))
    .where(and(eq(wish.status, "bought"), gte(txn.date, from)));
  return { year, dropped, droppedCents: dropped.reduce((s, w) => s + w.priceCents, 0), bought: bought.length, boughtCents: bought.reduce((s, w) => s + w.cents, 0) };
}

// ── the extra money (the bonus and extras) ───────────────────────────────────
export type ExtraMoney = { year: number; bonusCents: number; bonusCount: number; extrasCents: number; extrasCount: number; totalCents: number; byBucket: { key: BucketKey; cents: number }[]; unsplitCents: number; nextBonus: { date: string; cents: number } | null; bonusName: string | null };

/** Where this calendar year's bonus payments and extras went: their split and assign
 *  allocations by bucket, and what no rule split. A stream is found the way the ledger finds
 *  it (the transaction's stream, else a salary or bonus stream on the same category); income
 *  without one is an extra. */
export async function extraMoney(db: Dbx, today = lisbonToday()): Promise<ExtraMoney> {
  const year = Number(today.slice(0, 4));
  const refs = await loadRefs(db);
  const streams = await db.select().from(stream);
  const kindOf = (streamId: number | null, categoryId: number | null) => (streamId ? streams.find((x) => x.id === streamId) : streams.find((x) => x.active && x.kind !== "extra" && x.kind !== "meal_card" && x.categoryId === categoryId))?.kind ?? "extra";
  const per = new Map<number, { cents: number; kind: string }>();
  for (const p of await postingsBetween(db, `${year}-01-01`, `${year + 1}-01-01`)) {
    if (p.kind !== "income" || isRestricted(refs.wallets.get(p.walletId))) continue;
    if (refs.categories.get(p.categoryId ?? -1)?.kind !== "income") continue;
    const cur = per.get(p.txnId) ?? { cents: 0, kind: kindOf(p.streamId, p.categoryId) };
    cur.cents += p.amountCents;
    per.set(p.txnId, cur);
  }
  const ids = [...per.entries()].filter(([, v]) => v.kind === "bonus" || v.kind === "extra").map(([id]) => id);
  let bonusCents = 0;
  let bonusCount = 0;
  let extrasCents = 0;
  let extrasCount = 0;
  for (const id of ids) {
    const v = per.get(id)!;
    if (v.kind === "bonus") {
      bonusCents += v.cents;
      bonusCount++;
    } else {
      extrasCents += v.cents;
      extrasCount++;
    }
  }
  const allocs = ids.length
    ? await db
        .select({ bucketId: allocation.bucketId, amountCents: allocation.amountCents })
        .from(allocation)
        .where(and(inArray(allocation.txnId, ids), isNull(allocation.voidedAt), inArray(allocation.source, ["split", "assign"])))
    : [];
  const byKey = new Map<BucketKey, number>();
  for (const a of allocs) {
    const key = refs.buckets.get(a.bucketId)?.key;
    if (key) byKey.set(key, (byKey.get(key) ?? 0) + a.amountCents);
  }
  const order = [...refs.buckets.values()].sort((a, b) => a.sort - b.sort).map((b) => b.key);
  const byBucket = order.filter((k) => (byKey.get(k) ?? 0) > 0).map((key) => ({ key, cents: byKey.get(key)! }));
  const allocated = byBucket.reduce((s, b) => s + b.cents, 0);
  const bonusStreams = streams.filter((x) => x.kind === "bonus").map((x) => x.id);
  const [next] = bonusStreams.length
    ? await db
        .select({ id: txn.id, date: txn.date, cents: txn.expectedCents })
        .from(txn)
        .where(and(eq(txn.status, "expected"), inArray(txn.streamId, bonusStreams), gte(txn.date, today)))
        .orderBy(txn.date)
        .limit(1)
    : [];
  return { year, bonusCents, bonusCount, extrasCents, extrasCount, totalCents: bonusCents + extrasCents, byBucket, unsplitCents: Math.max(0, bonusCents + extrasCents - allocated), nextBonus: next ? { date: next.date, cents: next.cents ?? 0 } : null, bonusName: streams.find((x) => x.kind === "bonus" && x.active)?.name ?? null };
}

// ── advances ────────────────────────────────────────────────────────────────
export type AdvanceLimits = { maxMonths: number; oneOpen: boolean; byBucket: { flex: { plannedCents: number; limitCents: number; outstandingCents: number }; extras: { plannedCents: number; limitCents: number; outstandingCents: number } } };

/** The guardrails in euros for the open-advance form: maxOutstanding = periods × one period's
 *  planned split/assign allocation of the bucket (this period, else the last), as the ledger
 *  checks it. */
export async function advanceLimits(db: Dbx, today = lisbonToday(), s?: Settings, open?: AdvanceView[]): Promise<AdvanceLimits> {
  const settings = s ?? (await getSettings(db));
  const ps = periodSettings(settings);
  const refs = await loadRefs(db);
  const cur = periodFor(today, ps);
  const [now, prev] = await Promise.all([allocationsIn(db, cur.key), allocationsIn(db, prevPeriod(cur.key, ps).key)]);
  const planned = (key: BucketKey) => {
    const id = refs.bucketByKey.get(key)?.id;
    const sum = (rows: typeof now) => rows.filter((r) => r.bucketId === id && (r.source === "split" || r.source === "assign")).reduce((t, r) => t + r.amountCents, 0);
    return sum(now) > 0 ? sum(now) : sum(prev);
  };
  const advs = open ?? (await advancesWithState(db, { status: "open" }, today, settings));
  const line = (key: "flex" | "extras") => {
    const p = planned(key);
    return { plannedCents: p, limitCents: Math.max(0, settings.guardrails.maxOutstandingPeriods * p), outstandingCents: advs.filter((v) => v.bucket === key).reduce((t, v) => t + v.outstandingCents, 0) };
  };
  return { maxMonths: settings.guardrails.maxMonths, oneOpen: settings.guardrails.oneOpen, byBucket: { flex: line("flex"), extras: line("extras") } };
}

// ── the page in one read ────────────────────────────────────────────────────
export type PlansView = { today: string; extrasAvailable: number; extrasInflowCents: number; goals: GoalPlan[]; wishes: WishView[]; advances: AdvanceView[]; freedUp: FreedUp };

/** Goals (active), open wishes with their ready flag and fit, open advances, and the money
 *  freed up in Extras. */
export async function plansView(db: Dbx, today = lisbonToday()): Promise<PlansView> {
  const s = await getSettings(db);
  const [ctx, inflow, goals, advances] = await Promise.all([affordContext(db, today, s), extrasInflow(db, today, s), goalsPlanned(db, { status: "active" }, today, s), advancesWithState(db, { status: "open" }, today, s)]);
  const wishes = await wishesWithFit(db, { status: "open" }, today, ctx, inflow);
  return { today, extrasAvailable: ctx.extrasAvailable, extrasInflowCents: inflow, goals, wishes, advances, freedUp: freedUp(wishes, ctx.extrasAvailable) };
}
