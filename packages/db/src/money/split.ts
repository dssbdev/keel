// Dividing amounts (SPEC §3.1, §3.8). Everything uses the largest remainder, so the integer
// parts always add up to the whole.

import type { BucketKey, SplitLine, SplitLineKind } from "@bt/schema";
import { cleanFloat } from "./parse.ts";

/** Hands the missing units to the largest remainders (ties: the earlier part), or takes
 *  extra ones back from the smallest, so the floors add up to the target. */
function settle(floors: number[], rems: number[], deficit: number): void {
  const order = rems.map((r, i) => i).sort((a, b) => rems[b] - rems[a] || a - b);
  for (let j = 0; deficit > 0; j = (j + 1) % order.length, deficit--) floors[order[j]]++;
  for (let j = order.length - 1; deficit < 0; j = (j - 1 + order.length) % order.length) {
    if (floors[order[j]] > 0) {
      floors[order[j]]--;
      deficit++;
    }
  }
}

/** Integer parts proportional to `weights` that sum exactly to `total` (which may be negative
 *  or 0). All-zero weights split evenly. */
export function largestRemainder(total: number, weights: number[]): number[] {
  if (!Number.isInteger(total)) throw new Error(`largestRemainder needs integer cents, got ${total}.`);
  if (weights.length === 0) {
    if (total === 0) return [];
    throw new Error("largestRemainder needs at least one weight.");
  }
  if (weights.some((w) => !Number.isFinite(w) || w < 0)) throw new Error("largestRemainder needs finite, non-negative weights.");
  const sum = weights.reduce((a, b) => a + b, 0);
  const ws = sum > 0 ? weights : weights.map(() => 1);
  const wsum = sum > 0 ? sum : ws.length;
  const abs = Math.abs(total);
  const sign = total < 0 ? -1 : 1;
  let floors: number[];
  let rems: number[];
  if (ws.every(Number.isInteger) && Number.isSafeInteger(abs * Math.max(...ws))) {
    floors = ws.map((w) => Math.floor((abs * w) / wsum));
    rems = ws.map((w, i) => abs * w - floors[i] * wsum);
  } else {
    const exact = ws.map((w) => (abs * w) / wsum);
    floors = exact.map((x) => Math.floor(cleanFloat(x)));
    rems = exact.map((x, i) => x - floors[i]);
  }
  settle(floors, rems, abs - floors.reduce((a, b) => a + b, 0));
  return floors.map((f) => (f === 0 ? 0 : sign * f));
}

export function splitEvenly(total: number, n: number): number[] {
  if (!Number.isInteger(n) || n < 1) throw new Error(`splitEvenly needs at least one part, got ${n}.`);
  return largestRemainder(total, new Array<number>(n).fill(1));
}

export type SplitTarget = BucketKey | `goal:${number}`;
export type SplitPart = { target: SplitTarget; kind: SplitLineKind; cents: number };
export type SplitContext = { billsDueCents: number; goalNeeds: { goalId: number; cents: number }[] };

// Exact parts are kept in millionths of a cent so percent lines stay integers until the
// final largest-remainder pass.
const SCALE = 1_000_000;

/**
 * Evaluates a split rule on one income. Lines run in order, each capped by what is left;
 * `remainder` takes the rest and ends the rule. With a remainder line the parts sum to
 * exactly `amountCents`; without one they sum to at most that and the rest stays unassigned.
 * Zero parts are omitted.
 */
export function evaluateSplit(amountCents: number, lines: SplitLine[], ctx: SplitContext): SplitPart[] {
  if (!Number.isInteger(amountCents)) throw new Error(`evaluateSplit needs integer cents, got ${amountCents}.`);
  if (amountCents <= 0) return [];
  if (amountCents > 9_000_000_000) throw new Error("The amount is too large to split.");
  const exact: { target: SplitTarget; kind: SplitLineKind; micro: number }[] = [];
  let left = amountCents * SCALE;
  let hasRemainder = false;
  const take = (target: SplitTarget, kind: SplitLineKind, wantMicro: number) => {
    const micro = Math.min(Math.max(0, wantMicro), left);
    left -= micro;
    exact.push({ target, kind, micro });
  };
  const cents = (c: number) => Math.min(Math.max(0, Math.round(c)), amountCents) * SCALE;
  for (const line of lines) {
    const value = line.value ?? 0;
    if (line.kind === "fixed_amount") take(line.target, line.kind, cents(value));
    else if (line.kind === "percent") take(line.target, line.kind, Math.round(amountCents * Math.min(Math.max(0, value), 100) * (SCALE / 100)));
    else if (line.kind === "bills_due") take(line.target, line.kind, cents(ctx.billsDueCents));
    else if (line.kind === "goal_needs") for (const g of ctx.goalNeeds) take(`goal:${g.goalId}`, line.kind, cents(g.cents));
    else {
      take(line.target, line.kind, left);
      hasRemainder = true;
      break;
    }
  }
  const total = exact.reduce((a, e) => a + e.micro, 0);
  const totalRem = total % SCALE;
  const target = hasRemainder ? amountCents : (total - totalRem) / SCALE + (totalRem * 2 >= SCALE ? 1 : 0);
  const floors = exact.map((e) => (e.micro - (e.micro % SCALE)) / SCALE);
  const rems = exact.map((e) => e.micro % SCALE);
  settle(floors, rems, target - floors.reduce((a, b) => a + b, 0));
  return exact.map((e, i) => ({ target: e.target, kind: e.kind, cents: floors[i] })).filter((p) => p.cents !== 0);
}
