import { and, eq } from "drizzle-orm";
import type { Dbx } from "../index.ts";
import { bill, posting, txn } from "../schema.ts";
import { matchExpected, normPayee } from "../ledger.ts";

// Matching an imported line to what was planned (SPEC §3.6, §4.4): an expected entry on the
// same wallet within ±3 days and ±10% of the amount (the ledger's rule, used by stageImport),
// or a bill whose payee pattern is inside the line's payee.

export { matchExpected };

/** The bill whose payee pattern is in the payee (stageImport's rule). */
export async function matchBill(db: Dbx, payee: string): Promise<{ id: number; name: string } | null> {
  const np = normPayee(payee);
  if (!np) return null;
  const b = (await db.select({ id: bill.id, name: bill.name, payeePattern: bill.payeePattern }).from(bill)).find((x) => x.payeePattern && np.includes(normPayee(x.payeePattern)));
  return b ? { id: b.id, name: b.name } : null;
}

export type ExpectedMatch = { txnId: number; date: string; payee: string | null; cents: number; billId: number | null; streamId: number | null };

/** An expected entry as the review queue shows it, or null once it isn't expected any more
 *  (confirmed or skipped since the line was staged). */
export async function expectedEntry(db: Dbx, txnId: number): Promise<ExpectedMatch | null> {
  const rows = await db
    .select({ txnId: txn.id, date: txn.date, payee: txn.payee, cents: posting.amountCents, billId: txn.billId, streamId: txn.streamId })
    .from(txn)
    .innerJoin(posting, eq(posting.txnId, txn.id))
    .where(and(eq(txn.id, txnId), eq(txn.status, "expected")));
  if (!rows.length) return null;
  return { ...rows[0]!, cents: rows.reduce((s, r) => s + r.cents, 0) };
}

/** What a line would match if it were staged now. */
export async function suggestMatch(db: Dbx, walletId: number, date: string, amountCents: number, payee: string): Promise<{ txnId: number | null; bill: { id: number; name: string } | null }> {
  return { txnId: await matchExpected(db, walletId, date, amountCents), bill: await matchBill(db, payee) };
}
