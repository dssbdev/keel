"use server";

import { confirmExpected, inTx, moveMoney, newBatchId, skipExpected } from "@bt/db/ledger";
import { APP, afterWrite, db } from "@/lib/actions-util";
import { fmtCents } from "@/lib/format";
import { amountOf, fail, targetOf, type ActionResult } from "@/app/month/util";

// Today's writes (SPEC §8.1): confirm or skip an expected entry (salary, the meal card, the
// bonus, a bill's "Mark paid"), and split money that is ready to assign into buckets. Every
// write goes through the ledger as the owner's; a refusal comes back as one sentence.

/** Confirms an expected entry. `amount` is the actual amount when it differs (income); a
 *  bill's Mark paid sends none and posts the expected amount. */
export async function actionConfirmExpected(txnId: number, amount?: string): Promise<ActionResult> {
  if (!Number.isInteger(txnId) || txnId <= 0) return fail("That entry is gone: reload the page");
  let amountCents: number | undefined;
  if (amount !== undefined) {
    const c = amountOf(amount, { positive: true, label: "the amount that arrived" });
    if (typeof c === "string") return fail(c);
    amountCents = c;
  }
  const r = await confirmExpected(db(), APP, txnId, amountCents ? { amountCents } : {});
  if (!r.ok) return fail(r.error);
  await afterWrite();
  return { ok: true, message: amountCents ? `Confirmed ${fmtCents(amountCents)}.` : "Marked paid." };
}

export async function actionSkipExpected(txnId: number): Promise<ActionResult> {
  if (!Number.isInteger(txnId) || txnId <= 0) return fail("That entry is gone: reload the page");
  const r = await skipExpected(db(), APP, txnId, null);
  if (!r.ok) return fail(r.error);
  await afterWrite();
  return { ok: true, message: "Skipped." };
}

/** Splits ready-to-assign money into buckets and goals, all or nothing (one transaction). */
export async function actionSplit(lines: { target: string; amount: string }[], period?: string): Promise<ActionResult> {
  const moves: { to: Exclude<ReturnType<typeof targetOf>, "unassigned" | null>; cents: number }[] = [];
  for (const l of lines) {
    if (!l.amount.trim()) continue;
    const to = targetOf(l.target);
    if (!to || to === "unassigned") return fail(`“${l.target}” is not a bucket or a goal`);
    const c = amountOf(l.amount, { positive: true });
    if (typeof c === "string") return fail(c);
    moves.push({ to, cents: c });
  }
  if (!moves.length) return fail("Type an amount for at least one bucket");
  const batchId = newBatchId();
  const r = await inTx<object>(db(), async (tx) => {
    for (const m of moves) {
      const one = await moveMoney(tx, APP, { period, from: "unassigned", to: m.to, amountCents: m.cents, reason: "Split" }, { batchId });
      if (!one.ok) return one;
    }
    return { ok: true };
  });
  if (!r.ok) return fail(r.error);
  await afterWrite();
  const total = moves.reduce((s, m) => s + m.cents, 0);
  return { ok: true, message: `Split ${fmtCents(total)} into ${moves.length === 1 ? "one bucket" : `${moves.length} buckets`}.` };
}
