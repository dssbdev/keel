import type { BucketKey } from "@bt/schema";
import type { Dbx } from "./index.ts";
import { advance, allocation, txn } from "./schema.ts";
import { allocatedByBucket, bucketOfPosting, isRestricted, loadRefs, postingsBetween } from "./totals.ts";
import { eur, getSettings, periodSettings } from "./ledger.ts";
import { goalsWithProgress } from "./read.ts";
import { addDays, daysBetween, lisbonDate, periodDays, periodFor, today as lisbonToday, weekday } from "./money/periods.ts";

// The weekly money line for a weekly review (get_week_line), e.g.
// "Money W41: €164 spent at a €196 Flex pace · meal card €48 · Winter trip 62% (+€50) · no new
// advances". Every figure is computed from the ledger. The app never writes to a notes vault:
// Claude reads this and writes it there under that vault's rules.

/** Monday = 0 … Sunday = 6. */
const isoDow = (date: string) => (weekday(date) + 6) % 7;

/** The ISO week holding a date, as "YYYY-Www" (the year is the ISO year, from its Thursday). */
export function isoWeekOf(date: string): string {
  const thu = addDays(date, 3 - isoDow(date));
  const y = thu.slice(0, 4);
  const w = Math.floor(daysBetween(`${y}-01-01`, thu) / 7) + 1;
  return `${y}-W${String(w).padStart(2, "0")}`;
}

/** "2026-W43", "2026W43" or a bare "W43"/"43" (this ISO year) as "YYYY-Www" plus its Monday;
 *  null when it isn't a week that exists. */
export function parseIsoWeek(input: string, today = lisbonToday()): { week: string; monday: string } | null {
  const s = input.trim().toUpperCase();
  const m = /^(?:(\d{4})-?)?W?(\d{1,2})$/.exec(s);
  if (!m) return null;
  const year = m[1] ?? isoWeekOf(today).slice(0, 4);
  const week = `${year}-W${m[2]!.padStart(2, "0")}`;
  const jan4 = `${year}-01-04`;
  const monday = addDays(addDays(jan4, -isoDow(jan4)), (Number(m[2]) - 1) * 7);
  return isoWeekOf(monday) === week ? { week, monday } : null;
}

export type WeekLine = {
  week: string;
  line: string;
  parts: {
    week: string;
    from: string;
    /** Sunday, inclusive. */
    to: string;
    /** The budget period holding most of the week (the one holding its Thursday). */
    period: string;
    spentCents: number;
    flexPlannedCents: number;
    /** Flex planned × 7 / the period's days; null when nothing is planned for Flex. */
    flexPaceCents: number | null;
    /** Spending on the meal card that week; null when there is no meal card wallet. */
    mealCardCents: number | null;
    goal: { id: number; name: string; pct: number; weekCents: number } | null;
    advances: { id: number; reason: string; amountCents: number; bucket: BucketKey | null }[];
  };
};

const SPENT: (BucketKey | null)[] = ["fixed", "flex", "extras"];
/** Whole euros as on a stat tile (cents only under €10), but a plain €0 for nothing. */
const whole = (cents: number) => (cents === 0 ? "€0" : eur(cents, true));

/** The line for one ISO week (default: the current one in Lisbon). Spent = posted Fixed, Flex
 *  and Extras spending Monday to Sunday; the meal card is its own figure; the goal is the top
 *  active one by priority, with its allocations dated in the week (income splits by their
 *  transaction's date, moves by when they were made); advances are the ones opened that week. */
export async function weekLine(db: Dbx, week?: string, today = lisbonToday()): Promise<WeekLine> {
  const w = week?.trim() ? parseIsoWeek(week, today) : parseIsoWeek(isoWeekOf(today), today);
  if (!w) throw new Error(`"${week}" is not an ISO week: use YYYY-Www, e.g. ${isoWeekOf(today)}`);
  const from = w.monday;
  const end = addDays(from, 7);
  const s = await getSettings(db);
  const refs = await loadRefs(db);

  let spent = 0;
  let meal = 0;
  for (const p of await postingsBetween(db, from, end)) {
    const cat = p.categoryId ? refs.categories.get(p.categoryId) : undefined;
    if (cat?.kind !== "expense") continue;
    if (isRestricted(refs.wallets.get(p.walletId))) meal -= p.amountCents;
    else if (SPENT.includes(bucketOfPosting(p, refs))) spent -= p.amountCents;
  }
  const hasMealCard = [...refs.wallets.values()].some((x) => isRestricted(x) && !x.archivedAt);

  const period = periodFor(addDays(from, 3), periodSettings(s));
  const flexPlanned = (await allocatedByBucket(db, period.key, refs)).flex;
  const pace = flexPlanned > 0 ? Math.round((flexPlanned * 7) / periodDays(period)) : null;

  const top = (await goalsWithProgress(db, { status: "active" }, today, s))[0];
  let goal: WeekLine["parts"]["goal"] = null;
  if (top) {
    const allocs = (await db.select().from(allocation)).filter((a) => a.goalId === top.id && !a.voidedAt && a.source !== "rollover" && a.source !== "sweep");
    const ids = new Set(allocs.map((a) => a.txnId).filter((id): id is number => id !== null));
    const dates = new Map((ids.size ? await db.select({ id: txn.id, date: txn.date }).from(txn) : []).filter((t) => ids.has(t.id)).map((t) => [t.id, t.date]));
    const weekCents = allocs.reduce((sum, a) => {
      const d = (a.txnId ? dates.get(a.txnId) : undefined) ?? lisbonDate(new Date(a.createdAt));
      return d >= from && d < end ? sum + a.amountCents : sum;
    }, 0);
    goal = { id: top.id, name: top.name, pct: top.pct, weekCents };
  }

  const advances = (await db.select().from(advance)).filter((v) => v.status !== "void" && v.createdOn >= from && v.createdOn < end).map((v) => ({ id: v.id, reason: v.reason, amountCents: v.amountCents, bucket: refs.buckets.get(v.bucketId)?.key ?? null }));

  const bits = [pace === null ? `${whole(spent)} spent` : `${whole(spent)} spent at a ${whole(pace)} Flex pace`];
  if (hasMealCard) bits.push(`meal card ${whole(meal)}`);
  if (goal) bits.push(`${goal.name} ${goal.pct}%${goal.weekCents ? ` (${goal.weekCents > 0 ? "+" : ""}${whole(goal.weekCents)})` : ""}`);
  const owed = advances.reduce((sum, v) => sum + v.amountCents, 0);
  bits.push(!advances.length ? "no new advances" : advances.length === 1 ? `new advance ${whole(owed)} (${advances[0]!.reason})` : `${advances.length} new advances (${whole(owed)})`);

  return {
    week: w.week,
    line: `Money W${Number(w.week.slice(6))}: ${bits.join(" · ")}`,
    parts: { week: w.week, from, to: addDays(from, 6), period: period.key, spentCents: spent, flexPlannedCents: flexPlanned, flexPaceCents: pace, mealCardCents: hasMealCard ? meal : null, goal, advances },
  };
}
