// Runway and potential capital (SPEC §3.16). A what-if, not advice: no asset is named here.

import { roundHalfAway } from "./parse.ts";

export type SellEverythingInput = { liquidCents: number; holdingsCents: number; unrealisedGainCents: number; itemsCents: number; capitalRatePct: number };

/** Liquid + holdings − the capital-gains rate on positive unrealised gains + items. */
export function sellEverything(i: SellEverythingInput): number {
  const tax = roundHalfAway((Math.max(0, i.unrealisedGainCents) * i.capitalRatePct) / 100);
  return i.liquidCents + i.holdingsCents - tax + i.itemsCents;
}

export type Scenario = { raise?: { cents: number; fromMonth: number }; extras?: { cents: number }; oneOff?: { cents: number; month: number } };
export type ProjectInput = { startCents: number; monthlyCents: number; annualRatePct: number; months: number; scenario?: Scenario };

/** The balance at the end of each month (month 1 first). Each month the balance grows at the
 *  monthly equivalent of the annual rate, then that month's contribution lands: the monthly
 *  amount, plus the raise from its month, plus extras, minus a one-off spend in its month. */
export function project(i: ProjectInput): number[] {
  const r = Math.pow(1 + i.annualRatePct / 100, 1 / 12) - 1;
  const sc = i.scenario ?? {};
  const out: number[] = [];
  let balance = i.startCents;
  for (let m = 1; m <= i.months; m++) {
    let add = i.monthlyCents + (sc.extras?.cents ?? 0);
    if (sc.raise && m >= sc.raise.fromMonth) add += sc.raise.cents;
    if (sc.oneOff && m === sc.oneOff.month) add -= sc.oneOff.cents;
    balance = balance * (1 + r) + add;
    out.push(roundHalfAway(balance));
  }
  return out;
}

/** The projection read at whole years (SPEC: 1, 3, 5 and 10). Year 0 is the start. */
export function projectYears(i: Omit<ProjectInput, "months">, years: number[]): { years: number; cents: number }[] {
  const longest = Math.max(0, ...years);
  const path = project({ ...i, months: Math.round(longest * 12) });
  return years.map((y) => ({ years: y, cents: y <= 0 ? i.startCents : path[Math.round(y * 12) - 1] }));
}

/** Months of spending the free money covers, to one decimal; null without spending history. */
export function runwayMonths(liquidMinusGoalsCents: number, avgMonthlySpendCents: number): number | null {
  if (!(avgMonthlySpendCents > 0)) return null;
  const tenths = roundHalfAway((liquidMinusGoalsCents * 10) / avgMonthlySpendCents);
  return tenths === 0 ? 0 : tenths / 10;
}
