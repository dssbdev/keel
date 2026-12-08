import Link from "next/link";
import { getDb } from "@bt/db";
import { periodSettings } from "@bt/db/ledger";
import { todayView } from "@bt/db/read-today";
import { daysBetween as dayDiff, nextPeriod } from "@bt/db/money/periods";
import { inboxApplied } from "@/lib/nav-counts";
import { PageShell } from "@/components/page-shell";
import { Pill, Split, Stat, StatStrip, Money, PacePill } from "@/components/ui";
import { IconBag, IconCard, IconMonth, IconToday, IconWallet, IconWorth } from "@/components/icons";
import { fmtCents, fmtDayLong, fmtPeriod, partOfDay, plural } from "@/lib/format";
import { TodayHero, heroHoldsBrand, pickRung } from "@/components/today/hero";
import { DueNextCard, PeriodCard, PlansCard, RecentCard, paceOfLine } from "@/components/today/cards";
import { PeriodCalendar } from "@/components/today/calendar";
import type { SplitTarget } from "@/components/today/split";
import { LogCard } from "@/components/quick-add";
import { quickAddOptions } from "./actions";

// Today, the golden sample (DESIGN.md; SPEC §8.1). Reading order:
// greeting → the hero (the ONE next thing, from the ladder) → the stat strip → "Log a
// payment", "This period" and recent transactions beside the aside (Due next, the ink
// calendar, Plans in brief).
// Every number comes from todayView; every card closes on a computed sentence or nothing.
// One gold button: the hero's when its rung is a confirm or a split, else the first
// expected income's Confirm in Due next.

export default async function Today() {
  await inboxApplied(); // expected entries for the day and Claude's inbox land before the reads
  const [v, entryOptions] = await Promise.all([todayView(getDb()), quickAddOptions()]);
  const { safe, summary, netWorth: nw } = v;
  const ps = periodSettings(v.settings);
  const rung = pickRung(v);
  const heroBrand = heroHoldsBrand(rung);
  const nextName = fmtPeriod(nextPeriod(summary.period.key, ps).key, v.today);
  const periodName = fmtPeriod(summary.period.key, v.today);
  const b = (k: string) => summary.buckets.find((x) => x.key === k)!;
  const flex = b("flex");
  const flexPace = paceOfLine(flex, summary.elapsedShare);

  // Split targets: every bucket money can be given to, then the active goals.
  const splitTargets: SplitTarget[] = rung.kind === "split" ? [...summary.buckets.filter((x) => x.key !== "meal_card" && x.key !== "goals").map((x) => ({ value: x.key, label: x.name, availableCents: x.available })), ...v.goals.map((g) => ({ value: `goal:${g.id}`, label: g.name, availableCents: g.savedCents }))] : [];

  const toPayday = dayDiff(v.today, safe.nextPayday);
  const billsWeek = v.bills.filter((x) => x.daysAway <= 7).length;
  const toReview = v.review.lines + v.review.drafts;
  const subtitle = [fmtDayLong(v.today), v.settings.periodMode === "payday" ? (toPayday === 1 ? "payday tomorrow" : `${toPayday} days to payday`) : `${plural(safe.daysLeft, "day")} left in ${periodName}`, billsWeek ? `${plural(billsWeek, "bill")} due this week` : "no bills due this week", toReview ? `${toReview} to review` : null].filter(Boolean).join(" · ");

  return (
    <PageShell
      title={<h1 className="text-2xl font-medium tracking-[-0.02em]">{[`Good ${partOfDay()}`, v.settings.ownerName].filter(Boolean).join(", ")}</h1>}
      subtitle={subtitle}
      actions={
        v.prevOpen && (
          <Link href={`/month/${v.prevOpen}/close`} className="ui-btn" data-tip={`${fmtPeriod(v.prevOpen, v.today)} is still open: close it to sweep its leftovers and take the snapshot`}>
            <IconMonth className="size-4" />
            Close {fmtPeriod(v.prevOpen, v.today)}
          </Link>
        )
      }
    >
      <TodayHero v={v} rung={rung} nextName={nextName} splitTargets={splitTargets} />

      <StatStrip>
        <Stat label="Safe today" value={<Money cents={safe.perDayEuros * 100} whole tone={safe.flexLeft < 0 ? "red" : undefined} />} suffix="a day" href="/month" icon={<IconToday />} tone={safe.tone} badge={<Pill tone="gray" className="tabular-nums" data-tip={`Until ${v.settings.periodMode === "payday" ? "payday" : "the period ends"}, today included`}>{plural(safe.daysLeft, "day")}</Pill>} />
        <Stat label="Left in Flex" value={<Money cents={flex.available} whole tone={flex.available < 0 ? "red" : undefined} />} href="/month#flex" icon={<IconWallet />} tone={flex.available < 0 ? "red" : flexPace ? (flexPace === "on_pace" ? "green" : flexPace === "fast" ? "amber" : "red") : "gray"} badge={flexPace && <PacePill pace={flexPace} tip={`${Math.round((flex.spentShare ?? 0) * 100)}% of Flex spent, ${Math.round(summary.elapsedShare * 100)}% of the period gone`} />} />
        <Stat label="Extras" value={<Money cents={safe.extrasAvailable} whole tone={safe.extrasAvailable < 0 ? "red" : undefined} />} href="/plans" icon={<IconBag />} tone={safe.extrasAvailable < 0 ? "red" : "gray"} />
        <Stat label="Meal card" value={<Money cents={safe.mealCard} whole />} suffix="food only" href="/spending" icon={<IconCard />} tone="gray" />
        <Stat
          label="Net worth"
          value={<Money cents={nw.netWorthCents} whole />}
          href="/worth"
          icon={<IconWorth />}
          tone={nw.changeCents != null && nw.changeCents > 0 ? "green" : "gray"}
          badge={
            nw.changeCents != null &&
            nw.lastSnapshot && (
              <Pill tone={nw.changeCents > 0 ? "green" : "gray"} className="tabular-nums" data-tip={`Since the ${fmtPeriod(nw.lastSnapshot.period, v.today)} snapshot (${fmtCents(nw.lastSnapshot.netWorthCents, { whole: true })})`}>
                {fmtCents(nw.changeCents, { whole: true, sign: true })}
              </Pill>
            )
          }
        />
      </StatStrip>

      <Split
        aside={
          <>
            <DueNextCard bills={v.bills} income={v.income} today={v.today} brand={!heroBrand} />
            <PeriodCalendar days={v.calendar} today={v.today} name={periodName} />
            <PlansCard goals={v.goals} advances={v.advances} today={v.today} />
          </>
        }
      >
        <LogCard initial={entryOptions} />
        <PeriodCard summary={summary} />
        <RecentCard txns={v.recent} today={v.today} week={v.week} />
      </Split>
    </PageShell>
  );
}
