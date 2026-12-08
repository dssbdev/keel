import Link from "next/link";
import type { BucketLine, BillDue, GoalView } from "@bt/db/read";
import type { TodayView } from "@bt/db/read-today";
import { addDays } from "@bt/db/money/periods";
import { Hero } from "@/components/ui";
import { IconAlert, IconBills, IconCoins, IconGoal, IconImports, IconSettings, IconTax, IconToday } from "@/components/icons";
import { andList, clip, daysBetween, fmtCents, fmtDate, fmtDay, plural } from "@/lib/format";
import { ConfirmControl } from "./confirm";
import { SplitButton, type SplitTarget } from "./split";

// Today's hero ladder (SPEC §8.1, DESIGN.md "Anatomy"): the first rung that applies is the
// ONE thing on the page worth doing next. Setup (and the January parameters check) first;
// then a bucket over; a bill due or late; money waiting for a job; an old review queue; a
// goal behind; otherwise what is safe to spend. Every sentence is computed from the view.

export type Rung =
  | { kind: "setup"; missing: string[] }
  | { kind: "params"; p: NonNullable<TodayView["params"]> }
  | { kind: "over"; bucket: BucketLine; others: BucketLine[]; sources: BucketLine[] }
  | { kind: "short" }
  | { kind: "bill"; bills: BillDue[] }
  | { kind: "split" }
  | { kind: "review" }
  | { kind: "goal"; goal: GoalView; behind: number }
  | { kind: "safe" };

/** Buckets whose overspending means something (the Meal card bucket mirrors the card). */
const OVER_KEYS = new Set(["fixed", "flex", "extras", "invest", "buffer", "goals"]);

export function pickRung(v: TodayView): Rung {
  if (!v.settings.setupDone) return { kind: "setup", missing: v.setupMissing };
  if (v.params) return { kind: "params", p: v.params };
  const over = v.summary.buckets.filter((b) => OVER_KEYS.has(b.key) && b.available < 0).sort((a, b) => a.available - b.available);
  if (over.length) {
    const sources = v.summary.buckets.filter((b) => OVER_KEYS.has(b.key) && b.key !== "goals" && b.available > 0).sort((a, b) => b.available - a.available);
    return { kind: "over", bucket: over[0]!, others: over.slice(1), sources: sources.slice(0, 2) };
  }
  if (v.safe.flexLeft < 0) return { kind: "short" };
  const bills = v.bills.filter((b) => b.daysAway <= 0);
  if (bills.length) return { kind: "bill", bills };
  if (v.summary.readyToAssign > 0) return { kind: "split" };
  if (v.review.old > 0) return { kind: "review" };
  const behind = v.goals.filter((g) => g.onPace === false && g.pct < 100);
  if (behind.length) return { kind: "goal", goal: behind[0]!, behind: behind.length };
  return { kind: "safe" };
}

/** Rungs whose action is a confirm or a split own the view's one gold button. */
export const heroHoldsBrand = (r: Rung) => r.kind === "bill" || r.kind === "split";

const ordinal = (n: number) => `${n}${n % 10 === 1 && n !== 11 ? "st" : n % 10 === 2 && n !== 12 ? "nd" : n % 10 === 3 && n !== 13 ? "rd" : "th"}`;
const whole = (c: number) => fmtCents(c, { whole: true });

export function TodayHero({ v, rung, nextName, splitTargets }: { v: TodayView; rung: Rung; nextName: string; splitTargets: SplitTarget[] }) {
  const { safe, summary } = v;
  switch (rung.kind) {
    case "setup":
      return (
        <Hero
          tone="blue"
          icon={<IconSettings />}
          title="Setup isn't finished"
          actions={
            <Link href="/settings#setup" className="ui-btn-primary">
              Finish setup
            </Link>
          }
        >
          {rung.missing.length ? `Still missing: ${andList(rung.missing)}.` : "Every step has data now: mark setup done in Settings."}
        </Hero>
      );

    case "params": {
      const { p } = rung;
      const parts = [p.mealDaily && `the meal card at €${p.mealDaily.value} a day (${p.mealDaily.year})`, p.ias && `IAS at €${p.ias.value.toFixed(2)} (${p.ias.year})`].filter(Boolean) as string[];
      return (
        <Hero
          tone="blue"
          icon={<IconTax />}
          title={`Check the ${p.year} parameters`}
          actions={
            <Link href={`/tax/params?year=${p.year}`} className="ui-btn-primary">
              Check them
            </Link>
          }
        >
          {parts.length ? `Until you do, these stay in use: ${andList(parts)}.` : `No parameters are stored for ${p.year} or before.`}
        </Hero>
      );
    }

    case "over": {
      const b = rung.bucket;
      const over = -b.available;
      const days = Math.max(1, safe.daysLeft);
      const perDay = Math.ceil(over / days / 100) * 100;
      const from = rung.sources.map((s) => `${s.name} has ${whole(s.available)}`);
      return (
        <Hero
          tone="red"
          icon={<IconAlert />}
          title={`${b.name} is ${whole(over)} over: ${whole(perDay)} a day until payday covers it`}
          actions={
            <Link href={`/month?move=${b.key}&amount=${over}`} className="ui-btn-primary">
              Move money
            </Link>
          }
        >
          {from.length ? `${andList(from)} to move from` : "No other bucket has money to move"}; what is still over at close rolls into {nextName}&rsquo;s {b.name}.
          {rung.others.length > 0 && ` ${andList(rung.others.map((o) => `${o.name} (${whole(-o.available)})`))} ${rung.others.length === 1 ? "is" : "are"} over too.`}
        </Hero>
      );
    }

    case "short": {
      const flex = summary.buckets.find((b) => b.key === "flex");
      return (
        <Hero
          tone="red"
          icon={<IconAlert />}
          title={`Safe to spend is ${whole(-safe.flexLeft)} under`}
          actions={
            <Link href={`/month?move=fixed&amount=${safe.fixedShortfall}`} className="ui-btn-primary">
              Move money
            </Link>
          }
        >
          Bills still due this period ({whole(safe.billsStillDue)}) need {whole(safe.fixedShortfall)} more than Fixed holds, and Flex has {whole(Math.max(0, flex?.available ?? 0))} to cover it.
        </Hero>
      );
    }

    case "bill": {
      const first = rung.bills[0]!;
      const late = -first.daysAway;
      const total = rung.bills.reduce((s, b) => s + b.cents, 0);
      const title = rung.bills.length === 1 ? `${first.name}, ${whole(first.cents)}, ${late === 0 ? "is due today" : `is ${plural(late, "day")} late`}` : `${rung.bills.length} bills are due or late: ${whole(total)}`;
      return (
        <Hero
          tone="amber"
          icon={<IconBills />}
          title={title}
          actions={
            <>
              {rung.bills.length > 1 && (
                <Link href="/bills" className="ui-btn">
                  All bills
                </Link>
              )}
              <ConfirmControl txnId={first.txnId} cents={first.cents} brand label={rung.bills.length > 1 ? `Mark ${clip(first.name, 18)} paid` : "Mark paid"} />
            </>
          }
        >
          {rung.bills.length > 1
            ? `${andList(rung.bills.slice(0, 3).map((b) => b.name))}${rung.bills.length > 3 ? ` and ${rung.bills.length - 3} more` : ""}; the oldest was due ${fmtDate(first.date)}.`
            : first.autopay
              ? `It's on autopay: mark it paid once the payment shows in the account.`
              : `Due ${fmtDate(first.date)}${v.bills.length > 1 ? `; ${plural(v.bills.length - 1, "more bill comes", "more bills come")} in the next 14 days` : ""}.`}
        </Hero>
      );
    }

    case "split": {
      const u = v.unsplit;
      return (
        <Hero tone="green" icon={<IconCoins />} title={`${whole(summary.readyToAssign)} is ready to assign`} actions={<SplitButton readyCents={summary.readyToAssign} period={summary.period.key} targets={splitTargets} />}>
          {u ? `${u.payee ?? "Income"} (+${fmtCents(u.cents)}, ${fmtDay(u.date)}) came in with no split rule, so it waits here for a job.` : "Income that came in hasn't been given a job in the buckets yet."}
        </Hero>
      );
    }

    case "review": {
      const r = v.review;
      const o = r.oldest!;
      const age = daysBetween(o.at, v.today);
      return (
        <Hero
          tone="blue"
          icon={<IconImports />}
          title={`${plural(r.old, "line has", "lines have")} waited in review for over a week`}
          actions={
            <Link href={o.kind === "line" ? "/imports" : "/spending?status=review"} className="ui-btn-primary">
              Review
            </Link>
          }
        >
          The oldest, {clip(o.payee, 32)} at {fmtCents(o.cents)}, came in {plural(age, "day")} ago; {r.lines + r.drafts} wait in all.
        </Hero>
      );
    }

    case "goal": {
      const g = rung.goal;
      return (
        <Hero
          tone="blue"
          icon={<IconGoal />}
          title={`${g.name} is behind pace: ${whole(g.savedCents)} of ${whole(g.targetCents)}`}
          actions={
            <>
              <Link href={`/plans?goal=${g.id}`} className="ui-btn">
                Open the goal
              </Link>
              {g.monthlyNeedCents > 0 && (
                <Link href={`/month?move=goal:${g.id}&amount=${g.monthlyNeedCents}`} className="ui-btn-primary">
                  Move money to it
                </Link>
              )}
            </>
          }
        >
          {g.targetDate ? `${whole(g.monthlyNeedCents)} a month reaches it by ${fmtDay(g.targetDate)}.` : `${whole(g.remainingCents)} to go.`}
          {g.fundedBy && g.targetDate && g.fundedBy > g.targetDate && ` At the pace so far it is funded by ${fmtDay(g.fundedBy)}.`}
          {rung.behind > 1 && ` ${plural(rung.behind - 1, "other goal is", "other goals are")} behind too.`}
        </Hero>
      );
    }

    case "safe": {
      const flex = summary.buckets.find((b) => b.key === "flex");
      const until = v.settings.periodMode === "payday" ? `until payday on the ${ordinal(Number(safe.nextPayday.slice(8)))}` : `until the ${ordinal(Number(addDays(safe.nextPayday, -1).slice(8)))}`;
      const ahead = safe.spentShare != null ? Math.round((safe.spentShare - safe.elapsedShare) * 100) : 0;
      return (
        <Hero tone="green" icon={<IconToday />} title={`${whole(safe.perDayEuros * 100)} a day is safe ${until}`}>
          {whole(safe.extrasAvailable)} in Extras · {whole(safe.mealCard)} on the meal card
          {!flex?.planned ? " · nothing is planned in Flex this period" : ahead > 5 ? ` · Flex is ${ahead} points ahead of the period` : ""}
        </Hero>
      );
    }
  }
}
