// Advances: credit from future me (SPEC §3.12). Installments are positive cents here; the
// ledger writes them as negative `repayment` allocations.

import { fmtEur } from "./parse.ts";
import { splitEvenly } from "./split.ts";

export type Guardrails = { maxOutstandingPeriods: number; maxMonths: number; oneOpen: boolean };
export type GuardrailKey = "maxMonths" | "maxOutstanding" | "oneOpen";
export type AdvanceCheck = { ok: true } | { ok: false; guardrail: GuardrailKey; sentence: string };
export type AdvancePlan = { amountCents: number; months: number; installmentCents: number };
export type AdvanceBlocked = { blockedBy: string; sentence: string };

const months = (n: number) => `${n} month${n === 1 ? "" : "s"}`;
const periods = (n: number) => (n === 1 ? "one period" : `${n} periods`);

/** The repayment schedule: `months` installments by largest remainder (earlier ones carry the odd cents). */
export function installments(amountCents: number, nMonths: number): number[] {
  return splitEvenly(amountCents, nMonths);
}

/** Early repayment settles the last installments first, so the schedule gets shorter. */
export function repayLastFirst(schedule: number[], repayCents: number): number[] {
  if (!Number.isInteger(repayCents) || repayCents < 0) throw new Error(`A repayment must be a non-negative number of cents, got ${repayCents}.`);
  const still = schedule.reduce((a, b) => a + b, 0);
  if (repayCents > still) throw new Error(`A repayment of ${fmtEur(repayCents)} is more than the ${fmtEur(still)} still scheduled.`);
  const out = [...schedule];
  let left = repayCents;
  for (let i = out.length - 1; i >= 0 && left > 0; i--) {
    const take = Math.min(out[i], left);
    out[i] -= take;
    left -= take;
  }
  return out;
}

export type CheckAdvanceInput = { amountCents: number; months: number; outstandingCents: number; openCount: number; plannedCents: number; guardrails: Guardrails; bucketName: string };

/** Checks one advance against the guardrails; a breach names the guardrail in a sentence.
 *  maxOutstanding = maxOutstandingPeriods × one period's planned allocation of the bucket. */
export function checkAdvance(i: CheckAdvanceInput): AdvanceCheck {
  if (!Number.isInteger(i.amountCents) || i.amountCents <= 0) throw new Error(`An advance needs a positive amount in cents, got ${i.amountCents}.`);
  if (!Number.isInteger(i.months) || i.months < 1) throw new Error(`An advance needs at least one month, got ${i.months}.`);
  const g = i.guardrails;
  if (i.months > g.maxMonths) return { ok: false, guardrail: "maxMonths", sentence: `An advance runs at most ${months(g.maxMonths)}; this one asks for ${months(i.months)}.` };
  if (g.oneOpen && i.openCount > 0) return { ok: false, guardrail: "oneOpen", sentence: `Only one advance can be open at a time, and ${i.openCount === 1 ? "one is" : `${i.openCount} are`} open already.` };
  const limit = Math.max(0, g.maxOutstandingPeriods * i.plannedCents);
  const after = i.outstandingCents + i.amountCents;
  if (after > limit) {
    if (limit === 0) return { ok: false, guardrail: "maxOutstanding", sentence: `${i.bucketName} has no planned allocation, so it can't take an advance.` };
    const owed = i.outstandingCents > 0 ? ` (${fmtEur(i.outstandingCents)} is owed already)` : "";
    return { ok: false, guardrail: "maxOutstanding", sentence: `Advances against ${i.bucketName} are capped at ${fmtEur(limit)} outstanding, ${periods(g.maxOutstandingPeriods)} of planned ${i.bucketName}; this one would make it ${fmtEur(after)}${owed}.` };
  }
  return { ok: true };
}

export type SmallestAdvanceInput = { shortCents: number; outstandingCents: number; openCount: number; plannedCents: number; guardrails: Guardrails; bucketName: string };

/** The shortfall as an advance over the fewest months whose installment is at most half of
 *  one period's plan (capped at maxMonths), or the guardrail that blocks it. */
export function smallestAdvance(i: SmallestAdvanceInput): AdvancePlan | AdvanceBlocked {
  if (i.shortCents <= 0) return { amountCents: 0, months: 0, installmentCents: 0 };
  const maxMonths = Math.max(1, Math.floor(i.guardrails.maxMonths));
  let n = 1;
  while (n < maxMonths && Math.ceil(i.shortCents / n) * 2 > i.plannedCents) n++;
  const check = checkAdvance({ amountCents: i.shortCents, months: n, outstandingCents: i.outstandingCents, openCount: i.openCount, plannedCents: i.plannedCents, guardrails: i.guardrails, bucketName: i.bucketName });
  if (!check.ok) return { blockedBy: check.guardrail, sentence: check.sentence };
  return { amountCents: i.shortCents, months: n, installmentCents: installments(i.shortCents, n)[0] };
}
