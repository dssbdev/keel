import { and, eq, gte, inArray, isNull, lt, lte, ne } from "drizzle-orm";
import { ASSIGNING_SOURCES, type BucketKey, type TxnStatus } from "@bt/schema";
import type { Dbx } from "./index.ts";
import { allocation, bill, bucket, category, goal, posting, txn, wallet } from "./schema.ts";
import type { Period } from "./money/periods.ts";

// The sums every screen and every rule needs, computed from the ledger rows. Shared by the
// write path (guards like "only €40 is ready to assign") and the read side. Personal
// finance is a few thousand rows: rows are loaded and summed in JS, which keeps the bucket
// precedence (SPEC §3.3) in one readable function instead of SQL.

export type Bucket = typeof bucket.$inferSelect;
export type Category = typeof category.$inferSelect;
export type Wallet = typeof wallet.$inferSelect;

export type Refs = {
  buckets: Map<number, Bucket>;
  bucketByKey: Map<BucketKey, Bucket>;
  categories: Map<number, Category>;
  wallets: Map<number, Wallet>;
};

export async function loadRefs(db: Dbx): Promise<Refs> {
  const [bs, cs, ws] = await Promise.all([db.select().from(bucket), db.select().from(category), db.select().from(wallet)]);
  return { buckets: new Map(bs.map((b) => [b.id, b])), bucketByKey: new Map(bs.map((b) => [b.key, b])), categories: new Map(cs.map((c) => [c.id, c])), wallets: new Map(ws.map((w) => [w.id, w])) };
}

export const isRestricted = (w: Wallet | undefined) => w?.kind === "meal_card";

export type PostingRow = {
  id: number;
  txnId: number;
  walletId: number;
  amountCents: number;
  categoryId: number | null;
  bucketId: number | null;
  memo: string | null;
  date: string;
  kind: string;
  status: TxnStatus;
  goalId: number | null;
  payee: string | null;
  streamId: number | null;
  billId: number | null;
};

/** Postings of transactions in the given statuses, dated in [from, to). Null bounds are open. */
export async function postingsBetween(db: Dbx, from: string | null, to: string | null, statuses: TxnStatus[] = ["posted"]): Promise<PostingRow[]> {
  const conds = [inArray(txn.status, statuses), from ? gte(txn.date, from) : undefined, to ? lt(txn.date, to) : undefined].filter(Boolean);
  return db
    .select({ id: posting.id, txnId: posting.txnId, walletId: posting.walletId, amountCents: posting.amountCents, categoryId: posting.categoryId, bucketId: posting.bucketId, memo: posting.memo, date: txn.date, kind: txn.kind, status: txn.status, goalId: txn.goalId, payee: txn.payee, streamId: txn.streamId, billId: txn.billId })
    .from(posting)
    .innerJoin(txn, eq(posting.txnId, txn.id))
    .where(and(...conds));
}

/** Which bucket a posting counts in (SPEC §3.3): explicit bucket → the goal's bucket →
 *  the meal card bucket for a meal card wallet → the category's bucket. Null for postings
 *  without an expense category (transfers, income, the cash side of trades). */
export function bucketOfPosting(p: Pick<PostingRow, "bucketId" | "goalId" | "walletId" | "categoryId">, refs: Refs): BucketKey | null {
  const cat = p.categoryId ? refs.categories.get(p.categoryId) : undefined;
  if (!cat || cat.kind !== "expense") return null;
  if (p.bucketId) return refs.buckets.get(p.bucketId)?.key ?? null;
  if (p.goalId) return "goals";
  if (isRestricted(refs.wallets.get(p.walletId))) return "meal_card";
  return cat.bucketId ? (refs.buckets.get(cat.bucketId)?.key ?? null) : null;
}

const emptyByBucket = (): Record<BucketKey, number> => ({ fixed: 0, flex: 0, extras: 0, invest: 0, buffer: 0, goals: 0, meal_card: 0 });

/** Spent per bucket in a period: posted expense postings with the sign flipped (refunds lower
 *  it). Investing is a transfer, never an expense, but money moved into a broker wallet is
 *  what the Invest bucket was for: it draws Invest down (and a move back out returns it). */
export async function spentByBucket(db: Dbx, p: Pick<Period, "start" | "end">, refs?: Refs): Promise<Record<BucketKey, number>> {
  const r = refs ?? (await loadRefs(db));
  const out = emptyByBucket();
  const transfers = new Map<number, PostingRow[]>();
  for (const row of await postingsBetween(db, p.start, p.end)) {
    if (row.kind === "transfer") transfers.set(row.txnId, [...(transfers.get(row.txnId) ?? []), row]);
    const key = bucketOfPosting(row, r);
    if (key) out[key] -= row.amountCents;
  }
  for (const legs of transfers.values()) {
    const broker = legs.filter((l) => r.wallets.get(l.walletId)?.kind === "broker");
    if (broker.length === 1 && legs.length === 2) out.invest += broker[0]!.amountCents;
  }
  return out;
}

/** Spent per category in a period (expense categories only, sign flipped). */
export async function spentByCategory(db: Dbx, p: Pick<Period, "start" | "end">, refs?: Refs): Promise<Map<number, number>> {
  const r = refs ?? (await loadRefs(db));
  const out = new Map<number, number>();
  for (const row of await postingsBetween(db, p.start, p.end)) {
    const cat = row.categoryId ? r.categories.get(row.categoryId) : undefined;
    if (cat?.kind === "expense") out.set(cat.id, (out.get(cat.id) ?? 0) - row.amountCents);
  }
  return out;
}

export type AllocationRow = typeof allocation.$inferSelect;

export async function allocationsIn(db: Dbx, periodKey: string): Promise<AllocationRow[]> {
  return db
    .select()
    .from(allocation)
    .where(and(eq(allocation.period, periodKey), isNull(allocation.voidedAt)));
}

/** Allocations per bucket in a period (everything given a job there, rollovers included). */
export async function allocatedByBucket(db: Dbx, periodKey: string, refs?: Refs): Promise<Record<BucketKey, number>> {
  const r = refs ?? (await loadRefs(db));
  const out = emptyByBucket();
  for (const a of await allocationsIn(db, periodKey)) {
    const key = r.buckets.get(a.bucketId)?.key;
    if (key) out[key] += a.amountCents;
  }
  return out;
}

/** Available = allocations − spent, per bucket, for one period. */
export async function availableByBucket(db: Dbx, p: Period, refs?: Refs): Promise<{ allocated: Record<BucketKey, number>; spent: Record<BucketKey, number>; available: Record<BucketKey, number> }> {
  const r = refs ?? (await loadRefs(db));
  const [allocated, spent] = await Promise.all([allocatedByBucket(db, p.key, r), spentByBucket(db, p, r)]);
  const available = emptyByBucket();
  for (const k of Object.keys(available) as BucketKey[]) available[k] = allocated[k] - spent[k];
  return { allocated, spent, available };
}

/** Ready to assign, cumulative through the period: posted income in non-restricted wallets
 *  − split/assign allocations (outside the meal card bucket). Unsplit money never vanishes
 *  at a period change. */
export async function readyToAssign(db: Dbx, p: Period, refs?: Refs): Promise<number> {
  const r = refs ?? (await loadRefs(db));
  let income = 0;
  for (const row of await postingsBetween(db, null, p.end)) {
    const cat = row.categoryId ? r.categories.get(row.categoryId) : undefined;
    if (cat?.kind === "income" && !isRestricted(r.wallets.get(row.walletId))) income += row.amountCents;
  }
  const mealBucket = r.bucketByKey.get("meal_card")?.id;
  const rows = await db
    .select({ amountCents: allocation.amountCents, bucketId: allocation.bucketId })
    .from(allocation)
    .where(and(isNull(allocation.voidedAt), inArray(allocation.source, [...ASSIGNING_SOURCES]), lte(allocation.period, p.key)));
  const assigned = rows.filter((a) => a.bucketId !== mealBucket).reduce((s, a) => s + a.amountCents, 0);
  return income - assigned;
}

/** Each goal's saved money: its allocations (all time) − spending tagged to it. */
export async function goalSaved(db: Dbx, refs?: Refs): Promise<Map<number, number>> {
  const r = refs ?? (await loadRefs(db));
  const out = new Map<number, number>();
  const allocs = await db
    .select({ goalId: allocation.goalId, amountCents: allocation.amountCents })
    .from(allocation)
    .where(isNull(allocation.voidedAt));
  for (const a of allocs) if (a.goalId) out.set(a.goalId, (out.get(a.goalId) ?? 0) + a.amountCents);
  for (const row of await postingsBetween(db, null, null)) {
    if (!row.goalId) continue;
    const cat = row.categoryId ? r.categories.get(row.categoryId) : undefined;
    if (cat?.kind === "expense") out.set(row.goalId, (out.get(row.goalId) ?? 0) + row.amountCents);
  }
  return out;
}

/** Posted contributions to a goal per period key (allocations only), for the average pace. */
export async function goalContributions(db: Dbx, goalId: number): Promise<Map<string, number>> {
  const rows = await db
    .select({ period: allocation.period, amountCents: allocation.amountCents, source: allocation.source })
    .from(allocation)
    .where(and(eq(allocation.goalId, goalId), isNull(allocation.voidedAt)));
  const out = new Map<string, number>();
  for (const a of rows) if (a.source !== "rollover") out.set(a.period, (out.get(a.period) ?? 0) + a.amountCents);
  return out;
}

/** Wallet balances: opening + posted postings dated on or before `asOf` (all when null). */
export async function walletBalances(db: Dbx, asOf: string | null = null): Promise<Map<number, number>> {
  const ws = await db.select().from(wallet);
  const out = new Map<number, number>();
  for (const w of ws) out.set(w.id, !asOf || !w.openingDate || w.openingDate <= asOf ? w.openingCents : 0);
  const rows = await db
    .select({ walletId: posting.walletId, amountCents: posting.amountCents })
    .from(posting)
    .innerJoin(txn, eq(posting.txnId, txn.id))
    .where(and(eq(txn.status, "posted"), asOf ? lte(txn.date, asOf) : undefined));
  for (const p of rows) out.set(p.walletId, (out.get(p.walletId) ?? 0) + p.amountCents);
  return out;
}

export type BillRow = typeof bill.$inferSelect;

/** Bills that are live during [start, end), or not cancelled when no period is given. */
export async function activeBills(db: Dbx, p?: Pick<Period, "start" | "end">): Promise<BillRow[]> {
  const rows = await db.select().from(bill);
  if (!p) return rows.filter((b) => !b.cancelledOn);
  return rows.filter((b) => (!b.startedOn || b.startedOn < p.end) && (!b.cancelledOn || b.cancelledOn >= p.start));
}

/** `bills_due` for a split rule: monthly bills in full, quarterly and yearly ones spread
 *  across their months (SPEC §3.8, §3.10). */
export async function billsDueCents(db: Dbx, p: Pick<Period, "start" | "end">): Promise<number> {
  let sum = 0;
  for (const b of await activeBills(db, p)) sum += b.everyMonths <= 1 ? b.amountCents : Math.round(b.amountCents / b.everyMonths);
  return sum;
}

/** Active goals, highest priority first (1 = first). */
export async function activeGoals(db: Dbx) {
  const rows = await db.select().from(goal).where(eq(goal.status, "active"));
  return rows.sort((a, b) => a.priority - b.priority || a.id - b.id);
}

/** Expected (not yet real) entries in [start, end), any wallet. */
export async function expectedBetween(db: Dbx, start: string, end: string) {
  return db
    .select()
    .from(txn)
    .where(and(eq(txn.status, "expected"), gte(txn.date, start), lt(txn.date, end)));
}

export const notVoid = ne(txn.status, "void");
