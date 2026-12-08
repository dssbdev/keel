// The meal-card load (SPEC §3.6): the year's daily rate × (working days − days off)
// of the counted month, or a fixed monthly amount. The rate comes from the `param` table.

import { isWorkingDay, workingDaysInMonth, ymd, type HolidayOpts } from "./holidays.ts";
import { toCents } from "./parse.ts";

export type MealCardLoadInput = {
  loadYear: number;
  loadMonth: number;
  loadsFor: "current" | "previous";
  mode: "per_worked_day" | "fixed_monthly";
  fixedCents?: number | null;
  /** Euros a day for that year (10.20 in 2025, 10.455 in 2026). */
  dailyEur: (year: number) => number;
  holidays: HolidayOpts;
  daysOff: Set<string>;
};

export function mealCardLoad(i: MealCardLoadInput): { cents: number; forYear: number; forMonth: number; workingDays: number; daysOff: number } {
  const prev = i.loadsFor === "previous";
  const forYear = prev && i.loadMonth === 1 ? i.loadYear - 1 : i.loadYear;
  const forMonth = prev ? (i.loadMonth === 1 ? 12 : i.loadMonth - 1) : i.loadMonth;
  const workingDays = workingDaysInMonth(forYear, forMonth, i.holidays);
  const prefix = ymd(forYear, forMonth, 1).slice(0, 8);
  // only days off that would have been working days count (a day off on a holiday is no loss)
  let daysOff = 0;
  for (const d of i.daysOff) if (d.startsWith(prefix) && isWorkingDay(d, i.holidays)) daysOff++;
  if (i.mode === "fixed_monthly") {
    if (i.fixedCents === null || i.fixedCents === undefined) throw new Error("A fixed_monthly meal card needs its monthly amount (fixedCents).");
    return { cents: i.fixedCents, forYear, forMonth, workingDays, daysOff };
  }
  const cents = toCents(i.dailyEur(forYear) * (workingDays - daysOff));
  return { cents, forYear, forMonth, workingDays, daysOff };
}
