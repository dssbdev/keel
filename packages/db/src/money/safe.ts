// Safe to spend and the pace tone (SPEC §3.9).

import { cleanFloat } from "./parse.ts";

export type PaceTone = "green" | "amber" | "red";

/** Points over pace = (share of Flex spent − share of the period elapsed) × 100:
 *  at most 5 green, up to 15 amber, beyond that (or a negative Flex) red. */
export function paceTone(spentShare: number, elapsedShare: number, negative = false): PaceTone {
  if (negative) return "red";
  const over = cleanFloat((spentShare - elapsedShare) * 100);
  if (over <= 5) return "green";
  if (over <= 15) return "amber";
  return "red";
}

export type SafeInput = { flexAvailable: number; fixedAvailable: number; billsStillDue: number; daysLeft: number; flexPlanned: number; flexSpent: number; elapsedShare: number };
export type SafeResult = { fixedShortfall: number; flexLeft: number; perDayCents: number; perDayEuros: number; spentShare: number | null; tone: PaceTone };

/** `perDayEuros` is whole euros (the hero figure), `perDayCents` the same floor in cents. */
export function safeToSpend(i: SafeInput): SafeResult {
  const fixedShortfall = Math.max(0, i.billsStillDue - i.fixedAvailable);
  const flexLeft = i.flexAvailable - fixedShortfall;
  const perDayCents = Math.floor(Math.max(0, flexLeft) / Math.max(1, i.daysLeft));
  const perDayEuros = Math.floor(perDayCents / 100);
  const spentShare = i.flexPlanned > 0 ? i.flexSpent / i.flexPlanned : null;
  return { fixedShortfall, flexLeft, perDayCents, perDayEuros, spentShare, tone: paceTone(spentShare ?? 0, i.elapsedShare, flexLeft < 0) };
}
