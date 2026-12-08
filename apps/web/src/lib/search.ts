"use server";

import { desc, eq, inArray, ne, sql } from "drizzle-orm";
import { getDb, schema } from "@bt/db";
import { tryParseMoney } from "@bt/db/money/parse";
import { fold } from "@/lib/style";

// The ⌘K palette's data search (reads only; drizzle for reads is fine, writes go through the
// ledger). Text compares accent-blind and case-blind (fold), the ledger's rule, so rows are
// filtered here rather than with SQLite's LIKE/lower(). A query that reads as an amount
// ("12,40", "€45") also finds the transactions of exactly that amount.

const LIMIT = 6;

export type SearchTxn = { id: number; date: string; payee: string | null; note: string | null; kind: string; status: string; cents: number; category: string | null; wallet: string | null };
export type SearchResults = {
  txns: SearchTxn[];
  goals: { id: number; name: string; status: string; targetCents: number }[];
  bills: { id: number; name: string; amountCents: number; everyMonths: number; cancelled: boolean }[];
  wishes: { id: number; name: string; priceCents: number; status: string }[];
};

export async function searchAll(raw: string): Promise<SearchResults> {
  const q = fold(raw);
  if (q.length < 2) return { txns: [], goals: [], bills: [], wishes: [] };
  const db = getDb();
  const amount = tryParseMoney(raw.trim());
  const hit = (...xs: (string | null | undefined)[]) => xs.some((x) => !!x && fold(x).includes(q));

  const [txns, goals, bills, wishes] = await Promise.all([
    db
      .select({ id: schema.txn.id, date: schema.txn.date, payee: schema.txn.payee, note: schema.txn.note, kind: schema.txn.kind, status: schema.txn.status, expectedCents: schema.txn.expectedCents, cents: sql<number>`coalesce(sum(${schema.posting.amountCents}), 0)` })
      .from(schema.txn)
      .leftJoin(schema.posting, eq(schema.posting.txnId, schema.txn.id))
      .where(ne(schema.txn.status, "void"))
      .groupBy(schema.txn.id)
      .orderBy(desc(schema.txn.date), desc(schema.txn.id)),
    db.select({ id: schema.goal.id, name: schema.goal.name, status: schema.goal.status, targetCents: schema.goal.targetCents }).from(schema.goal),
    db.select({ id: schema.bill.id, name: schema.bill.name, payeePattern: schema.bill.payeePattern, amountCents: schema.bill.amountCents, everyMonths: schema.bill.everyMonths, cancelledOn: schema.bill.cancelledOn }).from(schema.bill),
    db.select({ id: schema.wish.id, name: schema.wish.name, note: schema.wish.note, priceCents: schema.wish.priceCents, status: schema.wish.status }).from(schema.wish),
  ]);

  // An expected entry may have no postings yet: its amount is expectedCents, signed by its kind.
  const signed = txns.map((t) => ({ ...t, cents: t.cents || (t.expectedCents ? (t.kind === "income" ? t.expectedCents : -t.expectedCents) : 0) }));
  const top = signed.filter((t) => hit(t.payee, t.note) || (amount != null && amount > 0 && Math.abs(t.cents) === amount)).slice(0, LIMIT);

  const lines = top.length
    ? await db
        .select({ txnId: schema.posting.txnId, category: schema.category.name, wallet: schema.wallet.name })
        .from(schema.posting)
        .leftJoin(schema.category, eq(schema.category.id, schema.posting.categoryId))
        .leftJoin(schema.wallet, eq(schema.wallet.id, schema.posting.walletId))
        .where(inArray(schema.posting.txnId, top.map((t) => t.id)))
    : [];
  const first = (id: number, k: "category" | "wallet") => lines.find((l) => l.txnId === id && l[k])?.[k] ?? null;

  const statusRank: Record<string, number> = { active: 0, waiting: 0, ready: 0, done: 1, bought: 1, dropped: 2 };
  return {
    txns: top.map((t) => ({ id: t.id, date: t.date, payee: t.payee, note: t.note, kind: t.kind, status: t.status, cents: t.cents, category: first(t.id, "category"), wallet: first(t.id, "wallet") })),
    goals: goals.filter((g) => hit(g.name)).sort((a, b) => (statusRank[a.status] ?? 3) - (statusRank[b.status] ?? 3)).slice(0, LIMIT),
    bills: bills
      .filter((b) => hit(b.name, b.payeePattern) || (amount != null && amount > 0 && b.amountCents === amount))
      .sort((a, b) => Number(!!a.cancelledOn) - Number(!!b.cancelledOn))
      .slice(0, LIMIT)
      .map((b) => ({ id: b.id, name: b.name, amountCents: b.amountCents, everyMonths: b.everyMonths, cancelled: !!b.cancelledOn })),
    wishes: wishes
      .filter((w) => hit(w.name, w.note) || (amount != null && amount > 0 && w.priceCents === amount))
      .sort((a, b) => (statusRank[a.status] ?? 3) - (statusRank[b.status] ?? 3))
      .slice(0, LIMIT)
      .map((w) => ({ id: w.id, name: w.name, priceCents: w.priceCents, status: w.status })),
  };
}
