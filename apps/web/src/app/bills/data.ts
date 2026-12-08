import { eq, isNotNull } from "drizzle-orm";
import { getDb, schema } from "@bt/db";
import { billDueDates, getSettings, periodSettings } from "@bt/db/ledger";
import { periodSummary } from "@bt/db/read";
import { loadRefs } from "@bt/db/totals";
import { addDays, addMonths, daysBetween, monthKey, periodFor, type Period } from "@bt/db/money/periods";

// The Bills page's reads (SPEC §3.10, §8.5): every bill with its entries, the next due date
// (a pending expected entry, else the bill's own schedule for the months not generated yet),
// its status and any price change. Layout-only sums live here; the money rules stay in the db.

export type BillEntry = { txnId: number; date: string; due: string; cents: number; status: "expected" | "posted" | "void"; voidReason: string | null; actor: string; client: string | null; expectedCents: number | null };
export type BillStatus = "late" | "due" | "paid";

export type BillView = {
  id: number;
  name: string;
  kind: "bill" | "subscription";
  payeePattern: string | null;
  amountCents: number;
  minCents: number | null;
  maxCents: number | null;
  everyMonths: number;
  anchorDay: number;
  anchorMonth: number | null;
  walletId: number | null;
  walletName: string;
  walletKind: string;
  /** No wallet set: expected entries go to the first bank wallet. */
  walletDefault: boolean;
  categoryId: number | null;
  categoryName: string | null;
  autopay: boolean;
  url: string | null;
  note: string | null;
  startedOn: string | null;
  cancelledOn: string | null;
  cancelled: boolean;
  /** Monthly bills in full, the others spread across their months (the split rule's bills_due). */
  monthlyCents: number;
  /** Amount × payments per year. */
  annualCents: number;
  late: BillEntry[];
  pending: BillEntry[];
  /** Posted payments, newest first. */
  posted: BillEntry[];
  /** Every entry, newest first (the drawer's history). */
  entries: BillEntry[];
  next: { date: string; cents: number; txnId: number | null } | null;
  /** Due dates in the coming 13 months that have no entry yet. */
  ahead: string[];
  status: BillStatus | null;
  statusDate: string | null;
  price: { pct: number; up: boolean; cents: number; on: string } | null;
};

export type DueItem = { bill: BillView; date: string; cents: number; txnId: number | null; late: boolean };

/** Due dates of a bill from `from` for `months` calendar months (billDueDates per month). */
function dueAhead(b: Parameters<typeof billDueDates>[0], from: string, months: number): string[] {
  const out: string[] = [];
  for (let i = 0; i < months; i++) {
    const start = i === 0 ? from : `${monthKey(addMonths(from, i))}-01`;
    const end = `${monthKey(addMonths(from, i + 1))}-01`;
    for (const d of billDueDates(b, start, end)) if (!out.includes(d)) out.push(d);
  }
  return out.sort();
}

export type BillsData = Awaited<ReturnType<typeof billsView>>;

export async function billsView(today: string) {
  const db = getDb();
  const s = await getSettings(db);
  const period: Period = periodFor(today, periodSettings(s));
  const [bills, refs, rows, summary] = await Promise.all([
    db.select().from(schema.bill).orderBy(schema.bill.name),
    loadRefs(db),
    db
      .select({ txnId: schema.txn.id, date: schema.txn.date, status: schema.txn.status, billId: schema.txn.billId, expectedFor: schema.txn.expectedFor, expectedCents: schema.txn.expectedCents, voidReason: schema.txn.voidReason, actor: schema.txn.actor, client: schema.txn.client, amountCents: schema.posting.amountCents })
      .from(schema.posting)
      .innerJoin(schema.txn, eq(schema.posting.txnId, schema.txn.id))
      .where(isNotNull(schema.txn.billId)),
    periodSummary(db, undefined, s, today),
  ]);

  const byTxn = new Map<number, BillEntry & { billId: number }>();
  for (const r of rows) {
    if (r.status === "review") continue;
    const e = byTxn.get(r.txnId) ?? { txnId: r.txnId, billId: r.billId!, date: r.date, due: r.expectedFor ?? r.date, cents: 0, status: r.status, voidReason: r.voidReason, actor: r.actor, client: r.client, expectedCents: r.expectedCents };
    e.cents += Math.abs(r.amountCents);
    byTxn.set(r.txnId, e);
  }
  const byBill = new Map<number, BillEntry[]>();
  for (const e of byTxn.values()) byBill.set(e.billId, [...(byBill.get(e.billId) ?? []), e]);

  const bank = [...refs.wallets.values()].find((w) => w.kind === "bank");
  const inPeriod = (d: string) => d >= period.start && d < period.end;
  const asc = (a: BillEntry, b: BillEntry) => a.date.localeCompare(b.date) || a.txnId - b.txnId;

  const views: BillView[] = bills.map((b) => {
    const mine = byBill.get(b.id) ?? [];
    const taken = new Set(mine.flatMap((e) => [e.due, e.date]));
    const late = mine.filter((e) => e.status === "expected" && e.date < today).sort(asc);
    const pending = mine.filter((e) => e.status === "expected" && e.date >= today).sort(asc);
    const posted = mine.filter((e) => e.status === "posted").sort((a, b2) => -asc(a, b2));
    const ahead = dueAhead(b, today, 13).filter((d) => !taken.has(d));
    const p0 = pending[0];
    const next = p0 && (!ahead[0] || p0.date <= ahead[0]) ? { date: p0.date, cents: p0.cents, txnId: p0.txnId } : ahead[0] ? { date: ahead[0], cents: b.amountCents, txnId: null } : null;
    const cancelled = !!b.cancelledOn && b.cancelledOn <= today;
    const duePending = pending.find((e) => inPeriod(e.date));
    const paidNow = posted.find((e) => inPeriod(e.date));
    let status: BillStatus | null = null;
    let statusDate: string | null = null;
    if (late[0]) [status, statusDate] = ["late", late[0].date];
    else if (duePending) [status, statusDate] = ["due", duePending.date];
    else if (paidNow) [status, statusDate] = ["paid", paidNow.date];
    else if (next && daysBetween(today, next.date) <= 14) [status, statusDate] = ["due", next.date];
    else if (posted[0]) [status, statusDate] = ["paid", posted[0].date];
    const changed = b.priceChangedAt ? posted.find((e) => e.date >= b.priceChangedAt!) : undefined;
    const pct = changed ? ((changed.cents - b.amountCents) / b.amountCents) * 100 : 0;
    const w = b.walletId ? refs.wallets.get(b.walletId) : bank;
    const every = Math.max(1, b.everyMonths);
    return {
      id: b.id,
      name: b.name,
      kind: b.kind,
      payeePattern: b.payeePattern,
      amountCents: b.amountCents,
      minCents: b.minCents,
      maxCents: b.maxCents,
      everyMonths: every,
      anchorDay: b.anchorDay,
      anchorMonth: b.anchorMonth,
      walletId: b.walletId,
      walletName: w?.name ?? "",
      walletKind: w?.kind ?? "bank",
      walletDefault: !b.walletId,
      categoryId: b.categoryId,
      categoryName: b.categoryId ? (refs.categories.get(b.categoryId)?.name ?? null) : null,
      autopay: b.autopay,
      url: b.url,
      note: b.note,
      startedOn: b.startedOn,
      cancelledOn: b.cancelledOn,
      cancelled,
      monthlyCents: every <= 1 ? b.amountCents : Math.round(b.amountCents / every),
      annualCents: Math.round((b.amountCents * 12) / every),
      late,
      pending,
      posted,
      entries: [...mine].sort((a, b2) => -asc(a, b2)),
      next: cancelled ? null : next,
      ahead: cancelled ? [] : ahead,
      status: cancelled ? null : status,
      statusDate: cancelled ? null : statusDate,
      price: changed && Math.abs(pct) >= 1 ? { pct, up: pct > 0, cents: changed.cents, on: changed.date } : null,
    };
  });

  const active = views.filter((b) => !b.cancelled);
  const in30 = addDays(today, 30);
  // Next 30 days: late entries, pending entries and scheduled dates not generated yet.
  const due: DueItem[] = [];
  for (const b of active) {
    for (const e of [...b.late, ...b.pending]) if (e.date <= in30) due.push({ bill: b, date: e.date, cents: e.cents, txnId: e.txnId, late: e.date < today });
    for (const d of b.ahead) if (d <= in30 && !b.pending.some((e) => e.date === d)) due.push({ bill: b, date: d, cents: b.amountCents, txnId: null, late: false });
  }
  due.sort((a, b) => a.date.localeCompare(b.date) || a.bill.name.localeCompare(b.bill.name));
  const fixed = summary.buckets.find((x) => x.key === "fixed");

  return {
    today,
    period,
    periodMode: s.periodMode,
    bills: views,
    active,
    cancelled: views.filter((b) => b.cancelled),
    due,
    fixedPlannedCents: fixed?.planned ?? 0,
    wallets: [...refs.wallets.values()].filter((w) => !w.archivedAt && w.kind !== "meal_card").sort((a, b) => a.sort - b.sort || a.id - b.id).map((w) => ({ id: w.id, name: w.name, kind: w.kind })),
    categories: [...refs.categories.values()].filter((c) => c.kind === "expense" && !c.archivedAt).sort((a, b) => a.sort - b.sort || a.id - b.id).map((c) => ({ id: c.id, name: c.name, bucketKey: c.bucketId ? (refs.buckets.get(c.bucketId)?.key ?? null) : null })),
    defaultWallet: bank?.name ?? null,
  };
}
