import { and, desc, eq, inArray, sql } from "drizzle-orm";
import type { Dbx } from "./index.ts";
import { bill, category, importBatch, importLine, importProfile, rule, wallet } from "./schema.ts";
import { actorLabel } from "./ledger.ts";
import { candidates, likelyIn, type Candidate } from "./import/dedupe.ts";
import { expectedEntry, type ExpectedMatch } from "./import/match.ts";
import { addDays, daysBetween, lisbonDate, today as lisbonToday } from "./money/periods.ts";

// The read side of Imports (SPEC §8.4): the review queue with each line's suggested category,
// its match (an expected entry still waiting, or a bill), and a duplicate flag (a transaction
// already in the ledger that looks like the same money); the rules learned; the saved
// profiles. Spending reads the new-line count for its "needs review" chip.

export type ImportShow = "all" | "review" | "matched" | "duplicates";
export const IMPORT_SHOWS: ImportShow[] = ["all", "review", "matched", "duplicates"];

export type ImportLineView = {
  id: number;
  batchId: number;
  walletId: number;
  walletName: string;
  walletKind: string;
  /** "food" for a meal card: only meal-card categories fit. */
  walletScope: string | null;
  date: string;
  payee: string;
  amountCents: number;
  balanceCents: number | null;
  status: "new" | "accepted" | "rejected" | "duplicate";
  createdAt: string;
  decidedAt: string | null;
  txnId: number | null;
  suggestedCategoryId: number | null;
  suggestedCategoryName: string | null;
  /** The expected entry the line matched when staged, while it is still expected. */
  match: ExpectedMatch | null;
  bill: { id: number; name: string } | null;
  /** A posted or review transaction that looks like the same money (new lines only). */
  duplicate: Candidate | null;
  fileName: string | null;
  batchActor: string;
  batchClient: string | null;
  batchLabel: string;
  raw: Record<string, unknown> | null;
  /** Days since the line was staged (Lisbon days). */
  waitedDays: number;
};

type LineRow = { l: typeof importLine.$inferSelect; fileName: string | null; actor: string; client: string | null };

async function views(db: Dbx, rows: LineRow[], today: string): Promise<ImportLineView[]> {
  if (!rows.length) return [];
  const [ws, cs, bills] = await Promise.all([db.select().from(wallet), db.select({ id: category.id, name: category.name }).from(category), db.select({ id: bill.id, name: bill.name }).from(bill)]);
  const wMap = new Map(ws.map((w) => [w.id, w]));
  const cMap = new Map(cs.map((c) => [c.id, c.name]));
  const bMap = new Map(bills.map((b) => [b.id, b.name]));
  const fresh = rows.filter((r) => r.l.status === "new");
  const matches = new Map<number, ExpectedMatch | null>();
  for (const id of new Set(fresh.map((r) => r.l.matchTxnId).filter((x): x is number => !!x))) matches.set(id, await expectedEntry(db, id));
  const dates = fresh.map((r) => r.l.date).sort();
  const cands = dates.length ? await candidates(db, addDays(dates[0]!, -2), addDays(dates[dates.length - 1]!, 2)) : [];
  return rows.map(({ l, fileName, actor, client }) => {
    const w = wMap.get(l.walletId);
    const isNew = l.status === "new";
    return {
      id: l.id,
      batchId: l.batchId,
      walletId: l.walletId,
      walletName: w?.name ?? "",
      walletKind: w?.kind ?? "",
      walletScope: w?.scope ?? null,
      date: l.date,
      payee: l.payee,
      amountCents: l.amountCents,
      balanceCents: l.balanceCents,
      status: l.status,
      createdAt: l.createdAt,
      decidedAt: l.decidedAt,
      txnId: l.txnId,
      suggestedCategoryId: l.suggestedCategoryId,
      suggestedCategoryName: l.suggestedCategoryId ? (cMap.get(l.suggestedCategoryId) ?? null) : null,
      match: isNew && l.matchTxnId ? (matches.get(l.matchTxnId) ?? null) : null,
      bill: l.matchBillId && bMap.has(l.matchBillId) ? { id: l.matchBillId, name: bMap.get(l.matchBillId)! } : null,
      duplicate: isNew ? (likelyIn(cands, { walletId: l.walletId, date: l.date, amountCents: l.amountCents, payee: l.payee })[0] ?? null) : null,
      fileName,
      batchActor: actor,
      batchClient: client,
      batchLabel: actorLabel({ actor: actor as "owner", client }),
      raw: l.raw ?? null,
      waitedDays: Math.max(0, daysBetween(lisbonDate(new Date(l.createdAt)), today)),
    };
  });
}

const lineRows = (db: Dbx) => db.select({ l: importLine, fileName: importBatch.fileName, actor: importBatch.actor, client: importBatch.client }).from(importLine).innerJoin(importBatch, eq(importBatch.id, importLine.batchId));

const inShow = (v: ImportLineView, show: ImportShow) => (show === "all" ? true : show === "review" ? v.status === "new" : show === "matched" ? v.status === "new" && !!(v.match || v.bill) : v.status === "duplicate" || (v.status === "new" && !!v.duplicate));

export type ImportQueue = {
  lines: ImportLineView[];
  /** How many lines the chip holds before the limit. */
  shown: number;
  counts: Record<ImportShow, number>;
  /** New lines Accept all would take: a match or a learned category, no duplicate flag. */
  ready: number;
  /** Statements (import batches) with lines still new. */
  statements: number;
  /** The line that has waited longest for a decision. */
  oldest: ImportLineView | null;
  byWallet: { walletId: number; name: string; kind: string; n: number }[];
};

/** The queue for one chip, newest statement date first. `all` includes decided lines. */
export async function importQueue(db: Dbx, o: { show?: ImportShow; limit?: number; wallet?: number | null } = {}, today = lisbonToday()): Promise<ImportQueue> {
  const all = await views(db, await lineRows(db).orderBy(desc(importLine.date), desc(importLine.id)), today);
  const scoped = o.wallet ? all.filter((v) => v.walletId === o.wallet) : all;
  const show = o.show ?? "review";
  const picked = scoped.filter((v) => inShow(v, show));
  const counts = Object.fromEntries(IMPORT_SHOWS.map((s) => [s, scoped.filter((v) => inShow(v, s)).length])) as Record<ImportShow, number>;
  const fresh = all.filter((v) => v.status === "new");
  const oldest = [...fresh].sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.date.localeCompare(b.date))[0] ?? null;
  const byWallet = new Map<number, { walletId: number; name: string; kind: string; n: number }>();
  for (const v of fresh) {
    const cur = byWallet.get(v.walletId) ?? { walletId: v.walletId, name: v.walletName, kind: v.walletKind, n: 0 };
    cur.n++;
    byWallet.set(v.walletId, cur);
  }
  const open = scoped.filter((v) => v.status === "new");
  const ready = open.filter((v) => !v.duplicate && (v.match || v.suggestedCategoryId)).length;
  return { lines: picked.slice(0, o.limit ?? 100), shown: picked.length, counts, ready, statements: new Set(open.map((v) => v.batchId)).size, oldest, byWallet: [...byWallet.values()].sort((a, b) => b.n - a.n) };
}

/** One line with its match and duplicate flag (the review panel). */
export async function importLineView(db: Dbx, id: number, today = lisbonToday()): Promise<ImportLineView | null> {
  return (await views(db, await lineRows(db).where(eq(importLine.id, id)), today))[0] ?? null;
}

/** Lines by id (Accept all suggested re-reads what it decides). */
export async function importLinesByIds(db: Dbx, ids: number[], today = lisbonToday()): Promise<ImportLineView[]> {
  return ids.length ? views(db, await lineRows(db).where(inArray(importLine.id, ids)), today) : [];
}

/** Statement lines still waiting for a decision. */
export async function newLineCount(db: Dbx): Promise<number> {
  const [r] = await db.select({ n: sql<number>`count(*)` }).from(importLine).where(eq(importLine.status, "new"));
  return Number(r?.n ?? 0);
}

export type RuleView = { id: number; pattern: string; categoryId: number; categoryName: string; hits: number; lastUsed: string | null; walletId: number | null; createdBy: string | null };

/** The rules learned, most used first. */
export async function rulesLearned(db: Dbx): Promise<RuleView[]> {
  const rows = await db.select({ r: rule, categoryName: category.name }).from(rule).innerJoin(category, eq(category.id, rule.categoryId));
  return rows.map(({ r, categoryName }) => ({ id: r.id, pattern: r.pattern, categoryId: r.categoryId, categoryName, hits: r.hits, lastUsed: r.lastUsed, walletId: r.walletId, createdBy: r.createdBy })).sort((a, b) => b.hits - a.hits || (b.lastUsed ?? "").localeCompare(a.lastUsed ?? "") || a.pattern.localeCompare(b.pattern));
}

export type ProfileView = { id: number; name: string; walletId: number | null; walletName: string | null; format: string; createdAt: string };

/** Saved import profiles, newest first. */
export async function listImportProfiles(db: Dbx): Promise<ProfileView[]> {
  const rows = await db.select({ p: importProfile, walletName: wallet.name }).from(importProfile).leftJoin(wallet, eq(wallet.id, importProfile.walletId)).orderBy(desc(importProfile.id));
  return rows.map(({ p, walletName }) => ({ id: p.id, name: p.name, walletId: p.walletId, walletName: walletName ?? null, format: p.format, createdAt: p.createdAt }));
}

export type BatchView = { id: number; walletName: string; fileName: string | null; rows: number; createdAt: string; actorLabel: string; open: number };

/** Recent statement imports with how many of their lines still wait. */
export async function recentBatches(db: Dbx, limit = 5): Promise<BatchView[]> {
  const bs = await db.select({ b: importBatch, walletName: wallet.name }).from(importBatch).innerJoin(wallet, eq(wallet.id, importBatch.walletId)).orderBy(desc(importBatch.id)).limit(limit);
  if (!bs.length) return [];
  const open = await db
    .select({ batchId: importLine.batchId, n: sql<number>`count(*)` })
    .from(importLine)
    .where(and(inArray(importLine.batchId, bs.map((x) => x.b.id)), eq(importLine.status, "new")))
    .groupBy(importLine.batchId);
  const openBy = new Map(open.map((r) => [r.batchId, Number(r.n)]));
  return bs.map(({ b, walletName }) => ({ id: b.id, walletName, fileName: b.fileName, rows: b.rows, createdAt: b.createdAt, actorLabel: actorLabel({ actor: b.actor, client: b.client }), open: openBy.get(b.id) ?? 0 }));
}
