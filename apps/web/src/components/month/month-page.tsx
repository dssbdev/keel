import Link from "next/link";
import { getDb } from "@bt/db";
import { monthView } from "@bt/db/read-month";
import { addDays } from "@bt/db/money/periods";
import { inboxApplied } from "@/lib/nav-counts";
import { PageShell } from "@/components/page-shell";
import { Callout, Chips, Meter, Money, Pill, Stat, StatStrip } from "@/components/ui";
import { IconCheck, IconChevronLeft, IconChevronRight, IconCoins, IconReceipt, IconSavings, IconTrendUp, IconWallet } from "@/components/icons";
import { fmtCents, fmtDate, fmtDay, fmtPeriod, plural } from "@/lib/format";
import { OWNER_LABEL } from "@/lib/owner";
import { Board, matches, type Show } from "./board";
import { MoveMoney } from "./move-money";

// Month (SPEC §8.2): the period's plan against what happened. Stat
// strip, chips (everything, due, done, Claude's), then the board (board.tsx): "Coming in"
// over Fixed, Flex, Extras/Invest/Buffer/Goals stacked, the meal card, each section opening
// with its leftover in the period's last five days. Close sits in the header, gold while the
// leftovers show.

export type MonthParams = { show?: string; move?: string; amount?: string };

const SHOWS: { key: Show; label: string }[] = [
  { key: "all", label: "Everything" },
  { key: "due", label: "Due" },
  { key: "done", label: "Done" },
  { key: "claude", label: "Claude's" },
];

export async function MonthPage({ periodKey, sp }: { periodKey: string | null; sp: MonthParams }) {
  await inboxApplied();
  const v = await monthView(getDb(), periodKey ?? undefined);
  const { summary } = v;
  const p = summary.period;
  const name = fmtPeriod(p.key, v.today);
  const href = (key: string) => (key === v.current.key ? "/month" : `/month/${key}`);
  const base = href(p.key);
  const show: Show = SHOWS.some((s) => s.key === sp.show) ? (sp.show as Show) : "all";
  // Sweep moves are lines at the top of each section, not cards: they stay out of the counts.
  const cards = v.columns.filter((c) => c.key !== "sweep").flatMap((c) => c.cards);
  const sweepCents = v.sweep ? v.sweep.moves.filter((m) => m.source === "sweep").reduce((s, m) => s + m.cents, 0) : 0;
  const isNow = summary.current;
  const ended = v.today >= p.end;
  const future = v.today < p.start;
  const left = summary.buckets.filter((b) => b.key === "fixed" || b.key === "flex" || b.key === "extras").reduce((s, b) => s + b.available, 0);
  const incomeTotal = summary.income.arrived + summary.income.expected;
  const presetAmount = sp.amount && /^\d+$/.test(sp.amount) ? Number(sp.amount) : null;
  const state = v.closed ? `closed ${fmtDay(v.closed.at)}` : isNow ? `${plural(summary.daysLeft, "day")} left` : ended ? "ended, not closed yet" : `starts ${fmtDate(p.start)}`;
  const due = cards.filter((c) => c.state === "due" || c.state === "late");
  const late = cards.filter((c) => c.state === "late");

  return (
    <PageShell
      wide
      title={
        <div className="flex items-center gap-1">
          <Link href={href(v.prev.key)} className="ui-icon-btn -ml-2" aria-label={`Previous: ${fmtPeriod(v.prev.key, v.today)}`} data-tip={fmtPeriod(v.prev.key, v.today)}>
            <IconChevronLeft className="size-4" />
          </Link>
          <h1 className="text-2xl font-medium tracking-[-0.02em]">{name}</h1>
          <Link href={href(v.next.key)} className="ui-icon-btn" aria-label={`Next: ${fmtPeriod(v.next.key, v.today)}`} data-tip={fmtPeriod(v.next.key, v.today)}>
            <IconChevronRight className="size-4" />
          </Link>
        </div>
      }
      subtitle={`${fmtDay(p.start)} – ${fmtDay(addDays(p.end, -1))} · ${state}${due.length ? ` · ${plural(due.length, "move")} still due${late.length ? `, ${late.length} past ${late.length === 1 ? "its" : "their"} date` : ""}` : ""}`}
      actions={
        <>
          {!isNow && (
            <Link href="/month" className="ui-btn">
              {fmtPeriod(v.current.key, v.today)}
            </Link>
          )}
          {!v.closed && !future && (
            <Link
              href={`/month/${p.key}/close`}
              className={v.sweep ? "ui-btn-brand" : "ui-btn"}
              data-tip={v.sweep ? `${fmtCents(sweepCents, { whole: true })} sweeps at close; the rest rolls into ${fmtPeriod(v.next.key, v.today)}` : ended ? `${name} has ended: close it to sweep the leftovers and take the snapshot` : "The guided close: balances, expected entries, leftovers, snapshot"}
            >
              Close {name}
            </Link>
          )}
          <MoveMoney period={p.key} targets={v.targets} preset={sp.move ? { to: sp.move, amountCents: presetAmount } : null} disabled={v.closed ? `${name} is closed: reopen it to move money` : null} />
        </>
      }
    >
      {v.closed && (
        <Callout
          tone="green"
          icon={<IconCheck />}
          title={v.closed.sentence ?? `${name} is closed`}
          actions={
            <Link href={`/month/${p.key}/close`} className="ui-btn">
              Open the close
            </Link>
          }
        >
          {[v.closed.note, `Closed by ${v.closed.by ?? OWNER_LABEL} on ${fmtDate(v.closed.at)}; nothing dated in ${name} can change until it is reopened.`].filter(Boolean).join(" · ")}
        </Callout>
      )}

      <StatStrip>
        <Stat label="Income" value={<Money cents={summary.income.arrived} whole />} suffix={incomeTotal ? `of ${fmtCents(incomeTotal, { whole: true })}` : "none expected"} icon={<IconTrendUp />} tone={summary.income.expected > 0 ? "blue" : summary.income.arrived > 0 ? "green" : "gray"}>
          {incomeTotal > 0 && <Meter value={(summary.income.arrived / incomeTotal) * 100} tone="green" className="w-12" />}
        </Stat>
        <Stat label={<span data-tip="Given a job this period: splits and assignments">Assigned</span>} value={<Money cents={summary.assigned} whole />} icon={<IconSavings />} tone="gray" />
        <Stat label="Spent" value={<Money cents={summary.spent} whole />} href={`/spending`} icon={<IconReceipt />} tone="gray" />
        <Stat label={<span data-tip="Available in Fixed, Flex and Extras">Left</span>} value={<Money cents={left} whole tone={left < 0 ? "red" : undefined} />} icon={<IconWallet />} tone={left < 0 ? "red" : "gray"} />
        <Stat label="Ready to assign" value={<Money cents={summary.readyToAssign} whole />} icon={<IconCoins />} tone={summary.readyToAssign > 0 ? "green" : "gray"} badge={summary.readyToAssign > 0 && <Pill tone="green">needs a job</Pill>} />
      </StatStrip>

      <Chips items={SHOWS.map((s) => ({ href: s.key === "all" ? base : `${base}?show=${s.key}`, label: s.label, count: cards.filter((c) => matches(c, s.key)).length, active: show === s.key, tone: s.key === "due" && late.length ? "red" : s.key === "claude" ? "violet" : undefined }))} />

      <Board columns={v.columns} show={show} today={v.today} locked={!!v.closed} elapsedShare={summary.elapsedShare} nextName={fmtPeriod(v.next.key, v.today)} prevName={fmtPeriod(v.prev.key, v.today)} />
    </PageShell>
  );
}

