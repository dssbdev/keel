"use server";

import { closePeriod, moveMoney, reopenPeriod, setBalance } from "@bt/db/ledger";
import { APP, afterWrite, db } from "@/lib/actions-util";
import { fmtCents } from "@/lib/format";
import { amountOf, fail, isPeriodKey, targetOf, type ActionResult } from "./util";

// Month and Close writes (SPEC §8.2, §8.10, §3.18): move money between buckets, set a
// wallet's real balance, close a period and reopen it. Through the ledger, as the owner's.

export async function actionMoveMoney(x: { period: string; from: string; to: string; amount: string; reason: string }): Promise<ActionResult> {
  if (!isPeriodKey(x.period)) return fail("That period doesn't exist");
  const from = targetOf(x.from);
  const to = targetOf(x.to);
  if (!from) return fail("Pick where the money comes from");
  if (!to || to === "unassigned") return fail("Pick where the money goes");
  if (from !== "unassigned" && from.bucket === to.bucket && (from.goalId ?? null) === (to.goalId ?? null)) return fail("Pick two different places");
  const c = amountOf(x.amount, { positive: true });
  if (typeof c === "string") return fail(c);
  const r = await moveMoney(db(), APP, { period: x.period, from, to, amountCents: c, reason: x.reason.trim() || null });
  if (!r.ok) return fail(r.error);
  await afterWrite();
  return { ok: true, message: `Moved ${fmtCents(c)}.` };
}

/** Reconcile one wallet: its real balance on `date`; the difference becomes an adjustment. */
export async function actionSetBalance(walletId: number, date: string, amount: string): Promise<ActionResult> {
  if (!Number.isInteger(walletId) || walletId <= 0) return fail("That wallet is gone: reload the page");
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return fail("That date isn't a day");
  const c = amountOf(amount, { label: "the real balance" });
  if (typeof c === "string") return fail(c);
  const r = await setBalance(db(), APP, { walletId, date, balanceCents: c });
  if (!r.ok) return fail(r.error);
  await afterWrite();
  if (!r.diffCents) return { ok: true, message: "It matches: nothing to adjust." };
  return { ok: true, message: r.diffCents < 0 ? `Added ${fmtCents(-r.diffCents)} of unlogged spending.` : `Added ${fmtCents(r.diffCents)} of found money.` };
}

export async function actionClosePeriod(key: string, note: string): Promise<ActionResult> {
  if (!isPeriodKey(key)) return fail("That period doesn't exist");
  const r = await closePeriod(db(), APP, key, { note: note.trim() || null });
  if (!r.ok) return fail(r.error);
  await afterWrite();
  return { ok: true, message: r.sentence };
}

/** App-only (the owner): voids that close's sweeps and rollovers and unlocks the period. */
export async function actionReopenPeriod(key: string): Promise<ActionResult> {
  if (!isPeriodKey(key)) return fail("That period doesn't exist");
  const r = await reopenPeriod(db(), APP, key);
  if (!r.ok) return fail(r.error);
  await afterWrite();
  return { ok: true, message: "Reopened." };
}
