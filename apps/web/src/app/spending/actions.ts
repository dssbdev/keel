"use server";

import { EFATURA_SECTORS, VAT_RATES, type EfaturaSector } from "@bt/schema";
import { undoBatch, updateTransaction, voidTransaction, type TxnPatch } from "@bt/db/ledger";
import { findTransactions } from "@bt/db/read";
import { tryParseMoney } from "@bt/db/money/parse";
import { APP, afterWrite, db } from "@/lib/actions-util";
import { plural } from "@/lib/format";

// Spending's detail panel (SPEC §8.3): edit a transaction, post a review entry, void one with
// a reason, undo a batch Claude wrote. Every write goes through the ledger as the owner's; the
// ledger refuses what breaks a rule (a closed period, a non-food category on the meal card,
// money edits on a split) and says why.

export type ActionResult<T extends object = object> = ({ ok: true } & T) | { ok: false; error: string; field?: string };

/** The edit form as typed. Money is read by parseMoney here, never in the browser. */
export type TxnEdit = { payee: string; note: string; date: string; amount: string | null; walletId: number | null; categoryId: number | null; goalId: number | null; efatura: string; vatRate: string; nif: "" | "yes" | "no" };

const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

export async function actionUpdateTxn(id: number, e: TxnEdit): Promise<ActionResult<{ changed: boolean }>> {
  const d = db();
  const [t] = await findTransactions(d, { ids: [id], status: ["posted", "review"], limit: 1 });
  if (!t) return { ok: false, error: "That transaction can't be edited here (it is void, expected, or gone)." };
  const patch: TxnPatch = {};
  const payee = e.payee.trim();
  const note = e.note.trim();
  if (payee !== (t.payee ?? "")) patch.payee = payee || null;
  if (note !== (t.note ?? "")) patch.note = note || null;
  if (e.date !== t.date) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(e.date)) return { ok: false, field: "date", error: "Pick a date." };
    patch.date = e.date;
  }
  const single = t.postings.length === 1 && (t.kind === "expense" || t.kind === "income");
  if (single) {
    const p0 = t.postings[0]!;
    if (e.amount != null) {
      const cents = tryParseMoney(e.amount.trim());
      if (cents == null || cents === 0) return { ok: false, field: "amount", error: e.amount.trim() ? `“${e.amount.trim()}” is not an amount: try 12,40 or 12.40.` : "Type the amount." };
      if (Math.abs(cents) !== Math.abs(t.amountCents)) patch.amountCents = Math.abs(cents);
    }
    if (e.walletId && e.walletId !== p0.walletId) patch.walletId = e.walletId;
    if (e.categoryId && e.categoryId !== p0.categoryId) patch.categoryId = e.categoryId;
  }
  if ((e.goalId ?? null) !== (t.goalId ?? null)) patch.goalId = e.goalId ?? null;
  const efatura = e.efatura ? ((EFATURA_SECTORS as readonly string[]).includes(e.efatura) ? (e.efatura as EfaturaSector) : undefined) : null;
  if (efatura === undefined) return { ok: false, field: "efatura", error: "Pick an e-fatura sector." };
  const vat = e.vatRate ? Number(e.vatRate) : null;
  if (vat != null && !(VAT_RATES as readonly number[]).includes(vat)) return { ok: false, field: "vatRate", error: "The VAT rate is 6, 13 or 23%." };
  const nif = e.nif === "yes" ? true : e.nif === "no" ? false : null;
  const receipt: TxnPatch["receipt"] = {};
  if (efatura !== (t.efatura ?? null)) receipt.efatura = efatura;
  if (vat !== (t.vatRate ?? null)) receipt.vatRate = vat;
  if (nif !== (t.nifOnInvoice ?? null)) receipt.nifOnInvoice = nif;
  if (Object.keys(receipt).length) patch.receipt = receipt;
  if (!Object.keys(patch).length) return { ok: true, changed: false };
  const r = await updateTransaction(d, APP, id, patch);
  if (!r.ok) return { ok: false, error: cap(r.error), field: r.field };
  await afterWrite();
  return { ok: true, changed: true };
}

/** Review → posted: it starts counting in balances and buckets. */
export async function actionPostTxn(id: number): Promise<ActionResult> {
  const r = await updateTransaction(db(), APP, id, { status: "posted" });
  if (!r.ok) return { ok: false, error: cap(r.error) };
  await afterWrite();
  return { ok: true };
}

export async function actionVoidTxn(id: number, reason: string): Promise<ActionResult> {
  const why = reason.trim();
  if (!why) return { ok: false, field: "reason", error: "Say why it is void (a duplicate, a mistake…)." };
  const r = await voidTransaction(db(), APP, id, why);
  if (!r.ok) return { ok: false, error: cap(r.error) };
  await afterWrite();
  return { ok: true };
}

/** Voids exactly what one batch created (confirmed expected entries go back to expected). */
export async function actionUndoBatch(batchId: string): Promise<ActionResult<{ sentence: string }>> {
  if (!/^[\w-]{4,64}$/.test(batchId)) return { ok: false, error: "That isn't a batch id." };
  const r = await undoBatch(db(), APP, batchId);
  if (!r.ok) return { ok: false, error: cap(r.error) };
  await afterWrite();
  return { ok: true, sentence: `Undone: ${plural(r.txns, "transaction")} and ${plural(r.allocations, "allocation")} voided.` };
}
