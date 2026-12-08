"use server";

import { cookies } from "next/headers";
import { GOAL_KINDS, GOAL_STATUSES, type GoalKind, type GoalStatus } from "@bt/schema";
import { buyWish, dropWish, moveMoney, openAdvance, repayAdvance, upsertGoal, upsertWish, type AllocTarget } from "@bt/db/ledger";
import { checkAffordNow, isBucketKey } from "@bt/db/read";
import type { AffordResult } from "@bt/db/money/afford";
import { tryParseMoney } from "@bt/db/money/parse";
import { APP, afterWrite, db } from "@/lib/actions-util";

// Plans (SPEC §3.11–§3.13, §3.17, §8.6): goals, moving money into one, the wishlist (add,
// buy, drop), advances (open, repay early) and the "Can I afford it?" check. Writes go through
// the ledger as the owner's; the ledger's refusals (a guardrail, "only €40 is ready to assign")
// come back word for word.

export type ActionResult<T extends object = object> = ({ ok: true } & T) | { ok: false; error: string; field?: string };

const isDate = (s: string) => /^\d{4}-\d{2}-\d{2}$/.test(s);
const money = (s: string) => (s.trim() ? tryParseMoney(s.trim()) : null);
const notAmount = (s: string, what: string) => (s.trim() ? `“${s.trim()}” is not an amount: try 12,40 or 12.40.` : `Type ${what}.`);

/** A money source as the forms send it: "unassigned", "bucket:extras", "goal:3". */
function sourceOf(s: string): AllocTarget | "unassigned" | null {
  if (s === "unassigned") return "unassigned";
  const [k, v] = s.split(":");
  if (k === "bucket" && v && isBucketKey(v) && v !== "meal_card" && v !== "goals") return { bucket: v };
  if (k === "goal" && v && /^\d+$/.test(v)) return { bucket: "goals", goalId: Number(v) };
  return null;
}

// ── goals ───────────────────────────────────────────────────────────────────
export type GoalFormInput = { name: string; kind: string; target: string; date: string; priority: string; status: string; vaultNote: string; lines: { label: string; planned: string }[] };

export async function actionSaveGoal(goalId: number | null, f: GoalFormInput): Promise<ActionResult<{ id: number }>> {
  const name = f.name.trim();
  if (!name) return { ok: false, field: "name", error: "Give the goal a name." };
  const target = money(f.target);
  if (target == null || target <= 0) return { ok: false, field: "target", error: notAmount(f.target, "the target") };
  if (f.date.trim() && !isDate(f.date.trim())) return { ok: false, field: "date", error: "Pick a date." };
  const priority = f.priority.trim() ? Number(f.priority) : 1;
  if (!Number.isInteger(priority) || priority < 1) return { ok: false, field: "priority", error: "Priority is a whole number from 1 (first)." };
  const kind = (GOAL_KINDS as readonly string[]).includes(f.kind) ? (f.kind as GoalKind) : "other";
  const status = (GOAL_STATUSES as readonly string[]).includes(f.status) ? (f.status as GoalStatus) : "active";
  const lines: { label: string; plannedCents: number }[] = [];
  for (const [i, l] of f.lines.entries()) {
    if (!l.label.trim() && !l.planned.trim()) continue;
    if (!l.label.trim()) return { ok: false, field: `line${i}`, error: "Each line needs a label." };
    const c = money(l.planned);
    if (c == null || c < 0) return { ok: false, field: `line${i}`, error: notAmount(l.planned, `the planned amount for ${l.label.trim()}`) };
    lines.push({ label: l.label.trim(), plannedCents: c });
  }
  const r = await upsertGoal(db(), APP, { name, kind, targetCents: target, targetDate: f.date.trim() || null, priority, status, vaultNote: f.vaultNote.trim() || null, lines }, goalId ?? undefined);
  if (!r.ok) return { ok: false, error: r.error, field: r.field };
  await afterWrite();
  return { ok: true, id: r.id };
}

/** Gives a goal money from ready to assign, a bucket or another goal (this period). */
export async function actionMoveToGoal(goalId: number, amount: string, from: string): Promise<ActionResult> {
  const cents = money(amount);
  if (cents == null || cents <= 0) return { ok: false, field: "amount", error: notAmount(amount, "the amount") };
  const src = sourceOf(from);
  if (!src) return { ok: false, field: "from", error: "Pick where the money comes from." };
  if (src !== "unassigned" && src.goalId === goalId) return { ok: false, field: "from", error: "That is this goal." };
  const r = await moveMoney(db(), APP, { from: src, to: { bucket: "goals", goalId }, amountCents: cents });
  if (!r.ok) return { ok: false, error: r.error };
  await afterWrite();
  return { ok: true };
}

// ── the wishlist ────────────────────────────────────────────────────────────
export type WishFormInput = { name: string; price: string; url: string; goalId: string; note: string };

export async function actionAddWish(f: WishFormInput): Promise<ActionResult<{ id: number; waitUntil: string }>> {
  if (!f.name.trim()) return { ok: false, field: "name", error: "Name the thing." };
  const price = money(f.price);
  if (price == null || price <= 0) return { ok: false, field: "price", error: notAmount(f.price, "the price") };
  const goalId = /^\d+$/.test(f.goalId) ? Number(f.goalId) : null;
  const r = await upsertWish(db(), APP, { name: f.name.trim(), priceCents: price, url: f.url.trim() || null, goalId, note: f.note.trim() || null });
  if (!r.ok) return { ok: false, error: r.error, field: r.field };
  await afterWrite();
  return { ok: true, id: r.id, waitUntil: r.waitUntil };
}

export async function actionBuyWish(wishId: number, f: { walletId: string; categoryId: string; amount: string; date: string }): Promise<ActionResult> {
  const cents = money(f.amount);
  if (cents == null || cents <= 0) return { ok: false, field: "amount", error: notAmount(f.amount, "what it cost") };
  if (!isDate(f.date)) return { ok: false, field: "date", error: "Pick the day you bought it." };
  if (!/^\d+$/.test(f.walletId)) return { ok: false, field: "wallet", error: "Pick the wallet it came from." };
  if (!/^\d+$/.test(f.categoryId)) return { ok: false, field: "category", error: "Pick a category." };
  const r = await buyWish(db(), APP, { wishId, date: f.date, walletId: Number(f.walletId), categoryId: Number(f.categoryId), amountCents: cents });
  if (!r.ok) return { ok: false, error: r.error };
  await afterWrite();
  return { ok: true };
}

export async function actionDropWish(wishId: number): Promise<ActionResult> {
  const r = await dropWish(db(), APP, wishId);
  if (!r.ok) return { ok: false, error: r.error };
  await afterWrite();
  return { ok: true };
}

// ── advances ────────────────────────────────────────────────────────────────
export async function actionOpenAdvance(f: { amount: string; from: string; reason: string; months: string }): Promise<ActionResult<{ id: number; installments: number[] }>> {
  const cents = money(f.amount);
  if (cents == null || cents <= 0) return { ok: false, field: "amount", error: notAmount(f.amount, "the amount") };
  if (f.from !== "flex" && f.from !== "extras") return { ok: false, field: "from", error: "Pick Flex or Extras." };
  if (!f.reason.trim()) return { ok: false, field: "reason", error: "Say what it's for." };
  const months = Number(f.months);
  if (!Number.isInteger(months) || months < 1) return { ok: false, field: "months", error: "Pick over how many months." };
  const r = await openAdvance(db(), APP, { amountCents: cents, from: f.from, reason: f.reason.trim(), months });
  if (!r.ok) return { ok: false, error: r.error };
  await afterWrite();
  return { ok: true, id: r.id, installments: r.installments };
}

export async function actionRepayAdvance(advanceId: number, amount: string, from: string): Promise<ActionResult<{ outstandingCents: number }>> {
  const cents = money(amount);
  if (cents == null || cents <= 0) return { ok: false, field: "amount", error: notAmount(amount, "the amount") };
  const src = sourceOf(from);
  if (!src) return { ok: false, field: "from", error: "Pick where the money comes from." };
  const r = await repayAdvance(db(), APP, { advanceId, amountCents: cents, from: src });
  if (!r.ok) return { ok: false, error: r.error };
  await afterWrite();
  return { ok: true, outstandingCents: r.outstandingCents };
}

// ── check_afford (a read) ───────────────────────────────────────────────────
export async function actionCheckAfford(f: { amount: string; date: string; from: string }): Promise<ActionResult<{ result: AffordResult; amountCents: number }>> {
  const cents = money(f.amount);
  if (cents == null || cents <= 0) return { ok: false, field: "amount", error: notAmount(f.amount, "an amount") };
  if (f.date && !isDate(f.date)) return { ok: false, field: "date", error: "Pick a date." };
  const from = f.from === "flex" || f.from === "extras" ? f.from : /^goal:\d+$/.test(f.from) ? { goalId: Number(f.from.slice(5)) } : "extras";
  try {
    const result = await checkAffordNow(db(), { amountCents: cents, ...(f.date ? { date: f.date } : {}), from });
    return { ok: true, result, amountCents: cents };
  } catch (e) {
    return { ok: false, error: (e as Error).message };
  }
}

// ── the freed-up banner ─────────────────────────────────────────────────────
/** "Leave it": hides the banner until the money or the fitting wishes change (a cookie, not a
 *  ledger write: nothing about the money changes). */
export async function actionLeaveFreedUp(key: string): Promise<void> {
  (await cookies()).set("bt-freed-left", key, { path: "/plans", maxAge: 60 * 60 * 24 * 60, sameSite: "lax" });
}
