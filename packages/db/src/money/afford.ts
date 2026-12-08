// check_afford (SPEC §3.17): a pure function fed by the read side. It feeds the MCP tool
// and the "Can I afford it?" card. Facts only: no praise, no advice.

import { installments, smallestAdvance, type AdvanceBlocked, type AdvancePlan, type Guardrails } from "./advances.ts";
import { goalProgress } from "./goals.ts";
import { fmtEur, roundHalfAway } from "./parse.ts";
import { addDays, daysBetween } from "./periods.ts";
import { safeToSpend } from "./safe.ts";

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
/** "22 Oct 2027": dates inside the sentence (never raw ISO). */
const day = (iso: string) => `${Number(iso.slice(8, 10))} ${MONTHS[Number(iso.slice(5, 7)) - 1]} ${iso.slice(0, 4)}`;

export type AffordGoal = { id: number; name: string; targetCents: number; savedCents: number; startOn: string; targetDate: string | null; periodsLeft: number; avgMonthlyCents: number };

export type AffordContext = {
  today: string;
  daysLeft: number;
  nextPayday: string;
  flexAvailable: number;
  fixedAvailable: number;
  billsStillDue: number;
  flexPlanned: number;
  flexSpent: number;
  elapsedShare: number;
  extrasAvailable: number;
  extrasPlanned: number;
  goals: AffordGoal[];
  /** Advance outstanding per source bucket, and how many advances are open. */
  outstandingByBucket: { flex: number; extras: number };
  openAdvances: number;
  guardrails: Guardrails;
  salaryNetCents: number | null;
  workingDaysThisMonth: number;
  hoursPerDay: number;
  wishWait: { thresholdCents: number; shortDays: number; longDays: number };
};

export type AffordInput = { amountCents: number; date?: string; from?: "auto" | "flex" | "extras" | { goalId: number }; oneOff?: boolean };

export type AffordResult = {
  fits: boolean;
  source: "flex" | "extras" | "goal";
  goalId?: number;
  /** Flex per day in cents, floored (the caller formats). */
  perDayBefore: number;
  perDayAfter: number;
  extrasAfter: number;
  goal?: { name: string; fundedByBefore: string | null; fundedByAfter: string | null; delayDays: number | null };
  advance?: AdvancePlan | AdvanceBlocked;
  wishWaitUntil: string;
  workHours: number | null;
  sentence: string;
};

const BUCKET_NAME = { flex: "Flex", extras: "Extras" } as const;
const wholeEur = (cents: number) => fmtEur(Math.floor(cents / 100) * 100);
const months = (n: number) => `${n} month${n === 1 ? "" : "s"}`;

function advanceSentence(a: AdvancePlan | AdvanceBlocked): string {
  if ("blockedBy" in a) return `No advance fits the guardrails: ${a.sentence.charAt(0).toLowerCase()}${a.sentence.slice(1)}`;
  const each = installments(a.amountCents, a.months);
  const rate = a.months === 1 ? "" : each[0] === each[each.length - 1] ? ` (${fmtEur(each[0])} a month)` : ` (about ${fmtEur(each[0])} a month)`;
  return `An advance of ${fmtEur(a.amountCents)} over ${months(a.months)}${rate} fits the guardrails.`;
}

/** Whether `amountCents` fits now, from Flex, Extras or a goal, and what it does to the rest.
 *  The auto source is Extras for a one-off purchase, otherwise Flex. */
export function checkAfford(ctx: AffordContext, input: AffordInput): AffordResult {
  const amount = input.amountCents;
  if (!Number.isInteger(amount) || amount <= 0) throw new Error(`checkAfford needs a positive amount in cents, got ${amount}.`);
  const date = input.date ?? ctx.today;
  const from = input.from ?? "auto";
  const safeIn = { flexAvailable: ctx.flexAvailable, fixedAvailable: ctx.fixedAvailable, billsStillDue: ctx.billsStillDue, daysLeft: ctx.daysLeft, flexPlanned: ctx.flexPlanned, flexSpent: ctx.flexSpent, elapsedShare: ctx.elapsedShare };
  const before = safeToSpend(safeIn);
  const wishWaitUntil = addDays(date, amount < ctx.wishWait.thresholdCents ? ctx.wishWait.shortDays : ctx.wishWait.longDays);
  const hours = ctx.workingDaysThisMonth * ctx.hoursPerDay;
  const workHours = ctx.salaryNetCents !== null && ctx.salaryNetCents > 0 && hours > 0 ? roundHalfAway((amount * hours * 10) / ctx.salaryNetCents) / 10 : null;
  const amt = fmtEur(amount);

  if (typeof from === "object") {
    const g = ctx.goals.find((x) => x.id === from.goalId);
    if (!g) throw new Error(`Goal ${from.goalId} is not in the afford context.`);
    const progress = (saved: number) => goalProgress({ targetCents: g.targetCents, savedCents: saved, startOn: g.startOn, targetDate: g.targetDate, today: ctx.today, periodsLeft: g.periodsLeft, avgMonthlyCents: g.avgMonthlyCents });
    const fundedByBefore = progress(g.savedCents).fundedBy;
    const fundedByAfter = progress(g.savedCents - amount).fundedBy;
    const delayDays = fundedByBefore !== null && fundedByAfter !== null ? daysBetween(fundedByBefore, fundedByAfter) : null;
    const fits = g.savedCents >= amount;
    let sentence: string;
    if (!fits) sentence = `${amt} doesn't fit in the goal "${g.name}": it holds ${fmtEur(g.savedCents)}.`;
    else {
      const moved = delayDays === null || fundedByBefore === null || fundedByAfter === null ? "" : delayDays === 0 ? `; it stays funded by ${day(fundedByAfter)}` : `; funded-by moves from ${day(fundedByBefore)} to ${day(fundedByAfter)} (${delayDays} day${delayDays === 1 ? "" : "s"} later)`;
      sentence = `${amt} fits in the goal "${g.name}", leaving ${fmtEur(g.savedCents - amount)} saved${moved}.`;
    }
    return { fits, source: "goal", goalId: g.id, perDayBefore: before.perDayCents, perDayAfter: before.perDayCents, extrasAfter: ctx.extrasAvailable, goal: { name: g.name, fundedByBefore, fundedByAfter, delayDays }, wishWaitUntil, workHours, sentence };
  }

  const source = from === "auto" ? (input.oneOff ? "extras" : "flex") : from;
  const name = BUCKET_NAME[source];
  const leftBefore = source === "flex" ? before.flexLeft : ctx.extrasAvailable;
  const leftAfter = leftBefore - amount;
  const fits = leftAfter >= 0;
  const after = source === "flex" ? safeToSpend({ ...safeIn, flexAvailable: ctx.flexAvailable - amount, flexSpent: ctx.flexSpent + amount }) : before;
  const extrasAfter = source === "extras" ? ctx.extrasAvailable - amount : ctx.extrasAvailable;
  let advance: AdvancePlan | AdvanceBlocked | undefined;
  let sentence: string;
  if (fits) {
    const pace = source === "flex" ? `: ${wholeEur(after.perDayCents)} a day instead of ${wholeEur(before.perDayCents)}` : "";
    sentence = `${amt} fits in ${name}, leaving ${fmtEur(leftAfter)}${pace}.`;
  } else {
    advance = smallestAdvance({ shortCents: -leftAfter, outstandingCents: ctx.outstandingByBucket[source], openCount: ctx.openAdvances, plannedCents: source === "flex" ? ctx.flexPlanned : ctx.extrasPlanned, guardrails: ctx.guardrails, bucketName: name });
    sentence = `${amt} doesn't fit in ${name}: it would leave ${fmtEur(leftAfter)}. ${advanceSentence(advance)}`;
  }
  return { fits, source, perDayBefore: before.perDayCents, perDayAfter: after.perDayCents, extrasAfter, ...(advance ? { advance } : {}), wishWaitUntil, workHours, sentence };
}
