"use server";

import { and, eq, gte } from "drizzle-orm";
import { schema } from "@bt/db";
import { confirmExpected, generateExpected, skipExpected, upsertBill, type BillInput } from "@bt/db/ledger";
import { tryParseMoney } from "@bt/db/money/parse";
import { APP, afterWrite, db } from "@/lib/actions-util";
import { fmtCents } from "@/lib/format";

// Bills (SPEC §3.10, §8.5): add or edit a bill, and Mark paid (= confirm its expected entry
// with the real amount). Every write goes through the ledger as the owner's. A saved bill gets
// its expected entries at once (generateExpected is idempotent); cancelling one skips the
// entries still expected on or after the cancel date.

export type ActionResult<T extends object = object> = ({ ok: true } & T) | { ok: false; error: string; field?: string };

/** The bill form as typed (strings; money read by parseMoney here, never in the browser). */
export type BillFormInput = { name: string; kind: "bill" | "subscription"; payeePattern: string; amount: string; min: string; max: string; everyMonths: string; anchorDay: string; anchorMonth: string; walletId: string; categoryId: string; autopay: boolean; url: string; note: string; startedOn: string; cancelledOn: string };

const isDate = (s: string) => /^\d{4}-\d{2}-\d{2}$/.test(s);
const money = (s: string) => (s.trim() ? tryParseMoney(s.trim()) : null);
const id = (s: string) => (/^\d+$/.test(s) && Number(s) > 0 ? Number(s) : null);

export async function actionSaveBill(billId: number | null, f: BillFormInput): Promise<ActionResult<{ id: number }>> {
  const name = f.name.trim();
  if (!name) return { ok: false, field: "name", error: "Give the bill a name." };
  const amount = money(f.amount);
  if (amount == null || amount <= 0) return { ok: false, field: "amount", error: f.amount.trim() ? `“${f.amount.trim()}” is not an amount: try 12,40 or 12.40.` : "Type the amount." };
  let min = money(f.min);
  let max = money(f.max);
  if (f.min.trim() && (min == null || min <= 0)) return { ok: false, field: "min", error: `“${f.min.trim()}” is not an amount.` };
  if (f.max.trim() && (max == null || max <= 0)) return { ok: false, field: "max", error: `“${f.max.trim()}” is not an amount.` };
  if (min != null && max != null && min > max) return { ok: false, field: "max", error: "The band's top is below its bottom." };
  // A band of one price ("always €12") moves with a new amount instead of refusing it.
  if (min != null && min === max && amount !== min) min = max = amount;
  if ((min != null && amount < min) || (max != null && amount > max)) return { ok: false, field: "amount", error: `${fmtCents(amount)} is outside the band of ${min != null ? fmtCents(min) : "…"} to ${max != null ? fmtCents(max) : "…"}: widen the band or clear it.` };
  const every = Number(f.everyMonths);
  if (!Number.isInteger(every) || every < 1 || every > 12) return { ok: false, field: "everyMonths", error: "Pick how often it's due." };
  const day = Number(f.anchorDay);
  if (!Number.isInteger(day) || day < 1 || day > 31) return { ok: false, field: "anchorDay", error: "The due day is a day of the month, 1 to 31." };
  const month = every > 1 ? Number(f.anchorMonth) : null;
  if (month != null && (!Number.isInteger(month) || month < 1 || month > 12)) return { ok: false, field: "anchorMonth", error: "Pick the month of one due date." };
  for (const [k, v] of [["startedOn", f.startedOn], ["cancelledOn", f.cancelledOn]] as const) if (v.trim() && !isDate(v.trim())) return { ok: false, field: k, error: "Pick a date." };
  if (f.startedOn && f.cancelledOn && f.cancelledOn < f.startedOn) return { ok: false, field: "cancelledOn", error: "It can't end before it started." };
  const input: BillInput = { name, kind: f.kind === "subscription" ? "subscription" : "bill", payeePattern: f.payeePattern.trim() || null, amountCents: amount, minCents: min, maxCents: max, everyMonths: every, anchorDay: day, anchorMonth: month, walletId: id(f.walletId), categoryId: id(f.categoryId), autopay: !!f.autopay, url: f.url.trim() || null, note: f.note.trim() || null, startedOn: f.startedOn.trim() || null, cancelledOn: f.cancelledOn.trim() || null };

  const d = db();
  const r = await upsertBill(d, APP, input, billId ?? undefined);
  if (!r.ok) return { ok: false, error: r.error, field: r.field };
  if (input.cancelledOn) {
    const left = await d
      .select({ id: schema.txn.id })
      .from(schema.txn)
      .where(and(eq(schema.txn.billId, r.id), eq(schema.txn.status, "expected"), gte(schema.txn.date, input.cancelledOn)));
    for (const t of left) await skipExpected(d, APP, t.id, "bill cancelled");
  }
  try {
    await generateExpected(d);
  } catch {}
  await afterWrite();
  return { ok: true, id: r.id };
}

/** Mark paid: confirms the expected entry with the actual amount and date. */
export async function actionMarkPaid(txnId: number, amount: string, date: string): Promise<ActionResult> {
  const cents = money(amount);
  if (cents == null || cents <= 0) return { ok: false, field: "amount", error: amount.trim() ? `“${amount.trim()}” is not an amount: try 12,40 or 12.40.` : "Type the amount paid." };
  if (!isDate(date)) return { ok: false, field: "date", error: "Pick the day it was paid." };
  const r = await confirmExpected(db(), APP, txnId, { amountCents: cents, date });
  if (!r.ok) return { ok: false, error: r.error };
  await afterWrite();
  return { ok: true };
}
