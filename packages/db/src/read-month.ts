import { and, desc, eq, gte, inArray, isNull, lt, sql } from "drizzle-orm";
import type { BucketKey, Settings } from "@bt/schema";
import type { Dbx } from "./index.ts";
import { advance, allocation, bill, goal, importLine, period as periodTable, posting, snapshot, txn, wish } from "./schema.ts";
import { allocationsIn, bucketOfPosting, goalSaved, isRestricted, loadRefs, postingsBetween, walletBalances, type Refs } from "./totals.ts";
import { closePlan, getSettings, periodSettings, type ClosePlan } from "./ledger.ts";
import { advancesWithState, goalsWithProgress, pendingExpected, periodSummary, type ExpectedRow, type PeriodSummary } from "./read.ts";
import { addDays, nextPeriod, periodByKey, periodFor, prevPeriod, today as lisbonToday, type Period } from "./money/periods.ts";

// The Month board (SPEC §8.2) and the Close flow (§8.10, §3.18). The board shows the
// period's planned moves and their state, one column per bucket, plus "Coming in" (the
// period's income: what to confirm, what arrived, whether it was split) and, near the end,
// "Left to sweep" from closePlan. Cards carry data only; the page words them.

export type CardState = "due" | "late" | "done" | "info";
type Who = { actor: string; client: string | null };
type Base = { key: string; state: CardState; claude: Who | null };

export type BoardCard = Base &
  (
    | { kind: "income"; txnId: number; name: string; cents: number; date: string; expected: boolean; walletName: string; split: "split" | "unsplit" | "restricted" | null }
    | { kind: "bill"; txnId: number; billId: number | null; name: string; cents: number; date: string; expected: boolean; autopay: boolean; subscription: boolean; walletName: string }
    | { kind: "load"; txnId: number; name: string; cents: number; date: string; expected: boolean; walletName: string }
    | { kind: "spend"; bucket: BucketKey; categoryId: number | null; name: string; cents: number; count: number; claudeCount: number; share: number | null }
    | { kind: "aside"; bucket: BucketKey; how: "plan" | "carried" | "opening" | "closed"; cents: number }
    | { kind: "transfer"; txnId: number; walletName: string; cents: number; date: string }
    | { kind: "goal"; goalId: number; name: string; contributed: number; need: number; saved: number; target: number; targetDate: string | null; onPace: boolean | null; pct: number }
    | { kind: "installment"; advanceId: number; bucket: BucketKey; reason: string; cents: number; n: number; of: number; started: boolean }
    | { kind: "advance"; advanceId: number; bucket: BucketKey; reason: string; cents: number }
    | { kind: "wish"; wishId: number; name: string; cents: number; readySince: string; fits: boolean }
    | { kind: "sweep"; bucket: BucketKey; goalName: string | null; cents: number; to: BucketKey; source: "sweep" | "rollover" }
  );

export type BoardColumn = { key: BucketKey | "income" | "sweep"; name: string; planned: number; spent: number; available: number; spentShare: number | null; cards: BoardCard[] };

export type MoveTarget = { value: string; label: string; availableCents: number };

export type MonthView = {
  today: string;
  settings: Settings;
  summary: PeriodSummary;
  current: Period;
  prev: Period;
  next: Period;
  closed: { at: string; by: string | null; sentence: string | null; note: string | null } | null;
  columns: BoardColumn[];
  sweep: ClosePlan | null;
  targets: MoveTarget[];
};

const PLAN_SOURCES = new Set(["split", "assign", "move", "manual"]);

export async function monthView(db: Dbx, key?: string, today = lisbonToday()): Promise<MonthView> {
  const settings = await getSettings(db);
  const ps = periodSettings(settings);
  const refs = await loadRefs(db);
  const current = periodFor(today, ps);
  const summary = await periodSummary(db, key ?? current.key, settings, today);
  const p = summary.period;
  const [prow] = await db.select().from(periodTable).where(eq(periodTable.key, p.key));
  const closed = prow?.closedAt ? { at: prow.closedAt, by: prow.closedBy, sentence: prow.sentence, note: prow.note } : null;
  const isNow = p.start <= today && today < p.end;

  // Who wrote each transaction of the period (Claude's chip), and the period's postings.
  const txns = await db
    .select()
    .from(txn)
    .where(and(gte(txn.date, p.start), lt(txn.date, p.end), inArray(txn.status, ["expected", "posted"])));
  const byId = new Map(txns.map((t) => [t.id, t]));
  const rows = txns.length ? await db.select().from(posting).where(inArray(posting.txnId, txns.map((t) => t.id))) : [];
  const postingsOf = new Map<number, typeof rows>();
  for (const x of rows) postingsOf.set(x.txnId, [...(postingsOf.get(x.txnId) ?? []), x]);
  const who = (t: { actor: string; client: string | null }): Who | null => (t.actor === "claude" ? { actor: t.actor, client: t.client } : null);
  const late = (date: string) => (date < today ? "late" : "due");

  const cards = new Map<BoardColumn["key"], BoardCard[]>();
  const push = (k: BoardColumn["key"], c: BoardCard) => cards.set(k, [...(cards.get(k) ?? []), c]);

  // Coming in: income outside the meal card, expected or arrived, and whether it got a job.
  const incomeIds = txns.filter((t) => t.kind === "income").map((t) => t.id);
  const linked = new Set(incomeIds.length ? (await db.select({ txnId: allocation.txnId }).from(allocation).where(and(inArray(allocation.txnId, incomeIds), isNull(allocation.voidedAt)))).map((a) => a.txnId) : []);
  const bills = new Map((await db.select().from(bill)).map((b) => [b.id, b]));
  for (const t of txns.sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : a.id - b.id))) {
    const lines = postingsOf.get(t.id) ?? [];
    const w = refs.wallets.get(lines[0]?.walletId ?? -1);
    const cents = Math.abs(lines.reduce((s, x) => s + x.amountCents, 0));
    const expected = t.status === "expected";
    const state: CardState = expected ? late(t.date) : "done";
    if (t.kind === "income") {
      const restricted = isRestricted(w);
      const card = { key: `t${t.id}`, state, claude: who(t), txnId: t.id, name: t.payee ?? "Income", cents, date: t.date, expected, walletName: w?.name ?? "" };
      if (restricted) push("meal_card", { ...card, kind: "load" });
      else push("income", { ...card, kind: "income", split: expected ? null : linked.has(t.id) ? "split" : "unsplit" });
    } else if (t.billId) {
      const b = bills.get(t.billId);
      push("fixed", { kind: "bill", key: `t${t.id}`, state, claude: who(t), txnId: t.id, billId: t.billId, name: b?.name ?? t.payee ?? "Bill", cents, date: t.date, expected, autopay: !!b?.autopay, subscription: b?.kind === "subscription", walletName: w?.name ?? "" });
    } else if (t.kind === "transfer" && !expected) {
      const into = lines.find((x) => x.amountCents > 0 && refs.wallets.get(x.walletId)?.kind === "broker");
      if (into) push("invest", { kind: "transfer", key: `t${t.id}`, state: "done", claude: who(t), txnId: t.id, walletName: refs.wallets.get(into.walletId)?.name ?? "", cents: into.amountCents, date: t.date });
    }
  }

  // Spending by bucket and category (bills are their own cards in Fixed).
  const groups = new Map<string, { bucket: BucketKey; categoryId: number | null; cents: number; txns: Set<number>; claude: Set<number> }>();
  for (const row of await postingsBetween(db, p.start, p.end, ["posted"])) {
    const b = bucketOfPosting(row, refs);
    if (!b || (b === "fixed" && row.billId)) continue;
    const g = groups.get(`${b}:${row.categoryId}`) ?? { bucket: b, categoryId: row.categoryId, cents: 0, txns: new Set<number>(), claude: new Set<number>() };
    g.cents -= row.amountCents;
    g.txns.add(row.txnId);
    if (byId.get(row.txnId)?.actor === "claude") g.claude.add(row.txnId);
    groups.set(`${b}:${row.categoryId}`, g);
  }
  const plannedOf = new Map(summary.buckets.map((b) => [b.key, b.planned]));
  for (const g of [...groups.values()].sort((a, b) => b.cents - a.cents)) {
    if (!g.cents) continue;
    const planned = plannedOf.get(g.bucket) ?? 0;
    push(g.bucket, { kind: "spend", key: `s${g.bucket}${g.categoryId}`, state: "info", claude: g.claude.size ? { actor: "claude", client: null } : null, bucket: g.bucket, categoryId: g.categoryId, name: refs.categories.get(g.categoryId ?? -1)?.name ?? "No category", cents: g.cents, count: g.txns.size, claudeCount: g.claude.size, share: planned > 0 ? g.cents / planned : null });
  }

  // Allocations: money set aside in Invest and Buffer, goal contributions, advances.
  const allocs = await allocationsIn(db, p.key);
  for (const k of ["invest", "buffer"] as const) {
    const id = refs.bucketByKey.get(k)?.id;
    const mine = allocs.filter((a) => a.bucketId === id);
    const sum = (f: (a: (typeof allocs)[number]) => boolean) => mine.filter(f).reduce((s, a) => s + a.amountCents, 0);
    const claudeOf = (f: (a: (typeof allocs)[number]) => boolean) => mine.find((a) => f(a) && a.actor === "claude") ?? null;
    const parts = [
      { how: "plan" as const, f: (a: (typeof allocs)[number]) => PLAN_SOURCES.has(a.source) },
      { how: "carried" as const, f: (a: (typeof allocs)[number]) => (a.source === "rollover" || a.source === "sweep") && a.amountCents > 0 },
      { how: "opening" as const, f: (a: (typeof allocs)[number]) => a.source === "opening" },
      { how: "closed" as const, f: (a: (typeof allocs)[number]) => (a.source === "rollover" || a.source === "sweep") && a.amountCents < 0 },
    ];
    for (const part of parts) {
      const cents = sum(part.f);
      const c = claudeOf(part.f);
      if (cents) push(k, { kind: "aside", key: `a${k}${part.how}`, state: part.how === "closed" ? "info" : "done", claude: c ? { actor: c.actor, client: c.client } : null, bucket: k, how: part.how, cents: part.how === "closed" ? -cents : cents });
    }
  }

  const goalsId = refs.bucketByKey.get("goals")?.id;
  const contributed = new Map<number, number>();
  const goalClaude = new Map<number, Who>();
  for (const a of allocs) {
    if (a.bucketId !== goalsId || !a.goalId || a.source === "rollover" || a.source === "sweep") continue;
    contributed.set(a.goalId, (contributed.get(a.goalId) ?? 0) + a.amountCents);
    if (a.actor === "claude") goalClaude.set(a.goalId, { actor: a.actor, client: a.client });
  }
  const goals = await goalsWithProgress(db, { status: "active" }, today, settings);
  for (const g of goals) {
    const put = contributed.get(g.id) ?? 0;
    const endKey = g.targetDate ? periodFor(g.targetDate, ps).key : null;
    const left = endKey ? Math.max(1, monthsBetween(p.key, endKey) + 1) : 0;
    const need = endKey && endKey >= p.key ? Math.ceil(Math.max(0, g.targetCents - g.savedCents + put) / left) : 0;
    const state: CardState = need > 0 ? (put >= need ? "done" : isNow || p.end <= today ? "due" : "info") : put > 0 ? "done" : "info";
    push("goals", { kind: "goal", key: `g${g.id}`, state, claude: goalClaude.get(g.id) ?? null, goalId: g.id, name: g.name, contributed: put, need, saved: g.savedCents, target: g.targetCents, targetDate: g.targetDate, onPace: g.onPace, pct: g.pct });
  }

  const advIds = [...new Set(allocs.filter((a) => a.advanceId).map((a) => a.advanceId!))];
  if (advIds.length) {
    const advs = new Map((await db.select().from(advance).where(inArray(advance.id, advIds))).map((v) => [v.id, v]));
    const reps = await db
      .select({ advanceId: allocation.advanceId, period: allocation.period, id: allocation.id })
      .from(allocation)
      .where(and(inArray(allocation.advanceId, advIds), eq(allocation.source, "repayment"), isNull(allocation.voidedAt)));
    for (const id of advIds) {
      const v = advs.get(id);
      if (!v || v.status === "void") continue;
      const bucket = refs.buckets.get(v.bucketId)!.key;
      const mine = allocs.filter((a) => a.advanceId === id);
      const advanced = mine.filter((a) => a.source === "advance").reduce((s, a) => s + a.amountCents, 0);
      const repaid = -mine.filter((a) => a.source === "repayment").reduce((s, a) => s + a.amountCents, 0);
      const c = v.actor === "claude" ? { actor: v.actor, client: v.client } : null;
      if (advanced) push(bucket, { kind: "advance", key: `v${id}`, state: "done", claude: c, advanceId: id, bucket, reason: v.reason, cents: advanced });
      if (repaid) {
        const periods = [...new Set(reps.filter((r) => r.advanceId === id).map((r) => r.period))].sort();
        const started = p.start <= today;
        push(bucket, { kind: "installment", key: `r${id}`, state: started ? "done" : "due", claude: c, advanceId: id, bucket, reason: v.reason, cents: repaid, n: periods.indexOf(p.key) + 1, of: periods.length, started });
      }
    }
  }

  // Ready wishes belong to now: they show on the current period only.
  if (isNow) {
    const extras = summary.buckets.find((b) => b.key === "extras")?.available ?? 0;
    const ready = await db.select().from(wish).where(and(inArray(wish.status, ["waiting", "ready"]), sql`${wish.waitUntil} <= ${today}`));
    for (const w of ready.sort((a, b) => (a.waitUntil < b.waitUntil ? -1 : 1))) push("extras", { kind: "wish", key: `w${w.id}`, state: "due", claude: null, wishId: w.id, name: w.name, cents: w.priceCents, readySince: w.waitUntil, fits: extras >= w.priceCents });
  }

  // Left to sweep: the last five days of the period, or any time after it while it is open.
  const showSweep = !closed && p.start <= today && (summary.daysLeft <= 5 || today >= p.end);
  const sweep = showSweep ? await closePlan(db, p.key, settings) : null;
  if (sweep) {
    const names = new Map((await db.select({ id: goal.id, name: goal.name }).from(goal)).map((g) => [g.id, g.name]));
    for (const m of sweep.moves) push("sweep", { kind: "sweep", key: `x${m.bucket}${m.goalId ?? ""}`, state: "info", claude: null, bucket: m.bucket, goalName: m.goalId ? (names.get(m.goalId) ?? null) : null, cents: m.cents, to: m.to, source: m.source });
  }

  const columns: BoardColumn[] = [{ key: "income", name: "Coming in", planned: summary.income.arrived + summary.income.expected, spent: 0, available: summary.income.arrived, spentShare: null, cards: cards.get("income") ?? [] }];
  for (const b of summary.buckets) columns.push({ key: b.key, name: b.name, planned: b.planned, spent: b.spent, available: b.available, spentShare: b.spentShare, cards: cards.get(b.key) ?? [] });
  if (sweep) columns.push({ key: "sweep", name: "Left to sweep", planned: 0, spent: 0, available: sweep.moves.filter((m) => m.source === "sweep").reduce((s, m) => s + m.cents, 0), spentShare: null, cards: cards.get("sweep") ?? [] });

  return { today, settings, summary, current, prev: prevPeriod(p.key, ps), next: nextPeriod(p.key, ps), closed, columns, sweep, targets: await moveTargets(db, summary, refs) };
}

const monthsBetween = (a: string, b: string) => (Number(b.slice(0, 4)) - Number(a.slice(0, 4))) * 12 + Number(b.slice(5, 7)) - Number(a.slice(5, 7));

/** Where money can move from and to in this period (the Meal card bucket mirrors the card: never). */
async function moveTargets(db: Dbx, summary: PeriodSummary, refs: Refs): Promise<MoveTarget[]> {
  const out: MoveTarget[] = [{ value: "unassigned", label: "Ready to assign", availableCents: summary.readyToAssign }];
  for (const b of summary.buckets) if (b.key !== "meal_card" && b.key !== "goals") out.push({ value: b.key, label: refs.bucketByKey.get(b.key)?.name ?? b.key, availableCents: b.available });
  const saved = await goalSaved(db, refs);
  for (const g of await db.select().from(goal).where(eq(goal.status, "active")).orderBy(goal.priority, goal.id)) out.push({ value: `goal:${g.id}`, label: g.name, availableCents: saved.get(g.id) ?? 0 });
  return out;
}

export const isPeriodKey = (k: string) => /^\d{4}-(0[1-9]|1[0-2])$/.test(k);

// ── the close flow ──────────────────────────────────────────────────────────
export type CloseView = {
  today: string;
  period: Period;
  next: Period;
  started: boolean;
  ended: boolean;
  closed: { at: string; by: string | null; sentence: string | null; note: string | null } | null;
  balanceDate: string;
  wallets: { id: number; name: string; kind: string; recordedCents: number }[];
  expected: ExpectedRow[];
  review: { lines: number; drafts: number };
  plan: ClosePlan | null;
  goalNames: Record<number, string>;
  installments: { advanceId: number; reason: string; bucket: BucketKey; cents: number; n: number; of: number; outstandingCents: number }[];
  snapshot: { period: string; liquidCents: number; mealCardCents: number; investedCents: number; itemsCents: number; advancesCents: number; netWorthCents: number } | null;
  prevSnapshot: { period: string; netWorthCents: number } | null;
};

export async function closeView(db: Dbx, key: string, today = lisbonToday()): Promise<CloseView> {
  const settings = await getSettings(db);
  const ps = periodSettings(settings);
  const refs = await loadRefs(db);
  const p = periodByKey(key, ps);
  const [prow] = await db.select().from(periodTable).where(eq(periodTable.key, p.key));
  const closed = prow?.closedAt ? { at: prow.closedAt, by: prow.closedBy, sentence: prow.sentence, note: prow.note } : null;
  const started = p.start <= today;
  const ended = today >= p.end;
  // Balances are checked as of the period's last day (or today while it runs).
  const balanceDate = ended ? addDays(p.end, -1) : today;
  const bal = await walletBalances(db, balanceDate);
  const wallets = [...refs.wallets.values()].filter((w) => !w.archivedAt).sort((a, b) => a.sort - b.sort || a.id - b.id).map((w) => ({ id: w.id, name: w.name, kind: w.kind, recordedCents: bal.get(w.id) ?? 0 }));
  const expected = (await pendingExpected(db, addDays(p.end, -1), today)).filter((e) => e.date >= p.start && e.date < p.end);
  const [lines] = await db
    .select({ n: sql<number>`count(*)` })
    .from(importLine)
    .where(and(eq(importLine.status, "new"), gte(importLine.date, p.start), lt(importLine.date, p.end)));
  const [drafts] = await db
    .select({ n: sql<number>`count(*)` })
    .from(txn)
    .where(and(eq(txn.status, "review"), gte(txn.date, p.start), lt(txn.date, p.end)));
  const plan = closed || !started ? null : await closePlan(db, p.key, settings);
  const goalNames = Object.fromEntries((await db.select({ id: goal.id, name: goal.name }).from(goal)).map((g) => [g.id, g.name]));
  const advs = await advancesWithState(db, {}, today, settings);
  const allocs = (await allocationsIn(db, p.key)).filter((a) => a.source === "repayment" && a.advanceId);
  const installments: CloseView["installments"] = [];
  for (const v of advs) {
    const mine = allocs.filter((a) => a.advanceId === v.id);
    if (!mine.length || v.status === "void") continue;
    const reps = await db
      .select({ period: allocation.period })
      .from(allocation)
      .where(and(eq(allocation.advanceId, v.id), eq(allocation.source, "repayment"), isNull(allocation.voidedAt)));
    const periods = [...new Set(reps.map((r) => r.period))].sort();
    installments.push({ advanceId: v.id, reason: v.reason, bucket: v.bucket, cents: -mine.reduce((s, a) => s + a.amountCents, 0), n: periods.indexOf(p.key) + 1, of: periods.length, outstandingCents: v.outstandingCents });
  }
  const [snap] = await db.select().from(snapshot).where(eq(snapshot.period, p.key));
  const [prev] = await db
    .select({ period: snapshot.period, netWorthCents: snapshot.netWorthCents })
    .from(snapshot)
    .where(sql`${snapshot.period} < ${p.key}`)
    .orderBy(desc(snapshot.period))
    .limit(1);
  return {
    today,
    period: p,
    next: nextPeriod(p.key, ps),
    started,
    ended,
    closed,
    balanceDate,
    wallets,
    expected,
    review: { lines: lines?.n ?? 0, drafts: drafts?.n ?? 0 },
    plan,
    goalNames,
    installments,
    snapshot: snap ? { period: snap.period, liquidCents: snap.liquidCents, mealCardCents: snap.mealCardCents, investedCents: snap.investedCents, itemsCents: snap.itemsCents, advancesCents: snap.advancesCents, netWorthCents: snap.netWorthCents } : null,
    prevSnapshot: prev ?? null,
  };
}
