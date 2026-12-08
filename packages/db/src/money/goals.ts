// Goal progress, pace and the funded-by date (SPEC §3.11).

import { cleanFloat, roundHalfAway } from "./parse.ts";
import { addMonths, daysBetween } from "./periods.ts";

export type GoalProgressInput = { targetCents: number; savedCents: number; startOn: string; targetDate: string | null; today: string; periodsLeft: number; avgMonthlyCents: number };
export type GoalProgress = { remainingCents: number; pct: number; monthlyNeedCents: number; expectedByNowCents: number | null; onPace: boolean | null; fundedBy: string | null };

/** `pct` is whole percent saved, floored and capped at 100. `expectedByNowCents` is the
 *  straight line from 0 at `startOn` to the target at `targetDate`, read at `today`. */
export function goalProgress(i: GoalProgressInput): GoalProgress {
  const remainingCents = Math.max(0, i.targetCents - i.savedCents);
  const pct = i.targetCents > 0 ? Math.min(100, Math.max(0, Math.floor(cleanFloat((i.savedCents / i.targetCents) * 100)))) : 100;
  const monthlyNeedCents = remainingCents > 0 ? Math.ceil(remainingCents / Math.max(1, i.periodsLeft)) : 0;
  let expectedByNowCents: number | null = null;
  if (i.targetDate !== null) {
    const span = daysBetween(i.startOn, i.targetDate);
    const done = daysBetween(i.startOn, i.today);
    if (span <= 0 || done >= span) expectedByNowCents = i.targetCents;
    else if (done <= 0) expectedByNowCents = 0;
    else expectedByNowCents = roundHalfAway((i.targetCents * done) / span);
  }
  const onPace = expectedByNowCents === null ? null : i.savedCents >= expectedByNowCents;
  let fundedBy: string | null = null;
  if (remainingCents <= 0) fundedBy = i.today;
  else if (i.avgMonthlyCents > 0) fundedBy = addMonths(i.today, Math.ceil(remainingCents / i.avgMonthlyCents));
  return { remainingCents, pct, monthlyNeedCents, expectedByNowCents, onPace, fundedBy };
}
