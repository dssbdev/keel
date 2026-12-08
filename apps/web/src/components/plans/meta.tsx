import type { GoalKind } from "@bt/schema";
import type { WishFit } from "@bt/db/read-plans";
import type { Tone } from "@/components/ui";
import { IconBag, IconGoal, IconPlane, IconSavings } from "@/components/icons";

// Small shared pieces for Bills and Plans (server-safe): labels, words and the maps the
// locked style.ts does not carry yet.

/** Field label and field error, the quick-add sheet's recipe. */
export const LABEL = "mb-1.5 block text-[12.5px] text-muted-foreground";
export const ERR = "mt-1 text-[12.5px] text-tone-red";

/** Cents as a form value parseMoney reads back ("12.40"). */
export const centsInput = (cents: number) => (cents / 100).toFixed(2);

const WORDS = ["no", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten"];
/** 2 → "two" (up to ten), for sentences. */
export const numberWord = (n: number) => (n >= 0 && n <= 10 ? WORDS[n]! : String(n));

/** 1 → "monthly", 3 → "every 3 months", 12 → "yearly". */
export const cadence = (months: number) => (months <= 1 ? "monthly" : months === 12 ? "yearly" : `every ${months} months`);

export const MONTH_NAMES = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];

/** A goal's tile glyph by kind. */
export const GOAL_ICON: Record<GoalKind, typeof IconGoal> = { trip: IconPlane, purchase: IconBag, buffer: IconSavings, other: IconGoal };

/** The wishlist's fit pill (SPEC §3.13): green fits now, blue needs a goal (saving), amber
 *  needs an advance (credit within the guardrails), red too big (refused by a guardrail). */
export const FIT: Record<WishFit, { label: string; tone: Tone }> = {
  fits: { label: "fits now", tone: "green" },
  goal: { label: "needs a goal", tone: "blue" },
  advance: { label: "needs an advance", tone: "amber" },
  too_big: { label: "too big", tone: "red" },
};

/** "2026-11-28" anywhere in a sentence → "28 Nov" (the afford sentences carry ISO dates). */
export const humanDates = (s: string, fmt: (iso: string) => string) => s.replace(/\b\d{4}-\d{2}-\d{2}\b/g, (d) => fmt(d));
