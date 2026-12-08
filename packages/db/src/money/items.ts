// Items: value by method, cost per use, warranty (SPEC §3.15).

import { DEPRECIATION, type ItemCategory, type ItemMethod } from "@bt/schema";
import { roundHalfAway } from "./parse.ts";
import { addMonths, daysBetween } from "./periods.ts";
import { parseDate } from "./holidays.ts";

export type ItemValueInput = { priceCents: number; boughtOn: string; category: ItemCategory; method: ItemMethod; lifeMonths: number | null; residualCents: number | null; manualCents: number | null; soldOn: string | null };

/** Whole calendar months from `from` to `to` (31 Jan → 28 Feb is one month). */
export function monthsElapsed(from: string, to: string): number {
  const a = parseDate(from), b = parseDate(to);
  let k = (b.y - a.y) * 12 + (b.m - a.m);
  if (k > 0 && addMonths(from, k) > to) k--;
  return Math.max(0, k);
}

/** The item's value today: 0 once sold; `none` keeps the price; `manual` is the last manual
 *  value; `straight_line` = max(residual, price − (price − residual) × months / life), with
 *  the category's defaults when life or residual are not set (`other` keeps its price). */
export function itemValue(i: ItemValueInput, today: string): number {
  if (i.soldOn !== null && i.soldOn <= today) return 0;
  if (i.method === "none") return i.priceCents;
  if (i.method === "manual") return i.manualCents ?? i.priceCents;
  const dep = DEPRECIATION[i.category];
  const life = i.lifeMonths ?? dep?.lifeMonths ?? null;
  if (life === null) return i.priceCents;
  const residual = i.residualCents ?? (dep ? roundHalfAway((i.priceCents * dep.residualPct) / 100) : 0);
  if (life <= 0) return residual;
  const months = monthsElapsed(i.boughtOn, today);
  return Math.max(residual, roundHalfAway(i.priceCents - ((i.priceCents - residual) * months) / life));
}

export function costPerUse(priceCents: number, uses: number | null): number | null {
  if (uses === null || !(uses > 0)) return null;
  return roundHalfAway(priceCents / uses);
}

/** True when the warranty ends between today and `days` from now (30 by default). */
export function warrantyEndsSoon(warrantyUntil: string | null, today: string, days = 30): boolean {
  if (warrantyUntil === null) return false;
  const d = daysBetween(today, warrantyUntil);
  return d >= 0 && d <= days;
}
