import Link from "next/link";
import { addDays } from "@bt/db/money/periods";
import type { AdvanceView, BillDue, ExpectedRow, GoalView, PeriodSummary, TxnView } from "@bt/db/read";
import { Card, CardHeader, Dot, Empty, Meter, MoreLink, Money, Note, PacePill, Pill, ROW, RowText, StatusPill, DuePill } from "@/components/ui";
import { ClaudeMark, MerchantMark } from "@/components/avatar";
import { IconBills, IconCheck, IconMonth, IconPlans, IconReceipt } from "@/components/icons";
import { andList, dayName, fmtActor, fmtCents, fmtDay, fmtPeriod, plural } from "@/lib/format";
import { BUCKET, GOAL_PACE, PACE, paceOf, type GoalPaceKey, type PaceKey } from "@/lib/style";
import { cn } from "@/lib/utils";
import { ConfirmControl } from "./confirm";

// Today's cards (SPEC §8.1): "This period" by bucket and recent transactions in the main
// column; Due next and Plans in brief in the aside (the ink calendar is calendar.tsx). Each
// closes on a sentence computed from its own rows, or on nothing.

const whole = (c: number) => fmtCents(c, { whole: true });
/** Buckets spent day to day, where spent-against-time means something. Fixed is paid in
 *  lumps early in the period and Extras is one-offs, so they only show "over"; Invest,
 *  Buffer and Goals hold money. */
const PACED = new Set(["flex", "meal_card"]);
const GRID = "grid items-center gap-x-3 grid-cols-[minmax(0,1fr)_auto] sm:grid-cols-[minmax(0,1fr)_88px_88px_88px_84px]";

export const paceOfLine = (b: { key: string; planned: number; spent: number; available: number; spentShare: number | null }, elapsedShare: number): PaceKey | null => (b.available < 0 ? "over" : PACED.has(b.key) && b.planned > 0 ? paceOf((b.spentShare ?? 0) * 100, elapsedShare * 100, b.available) : null);

// ── This period ─────────────────────────────────────────────────────────────
export function PeriodCard({ summary }: { summary: PeriodSummary }) {
  const p = summary.period;
  const elapsed = summary.elapsedShare * 100;
  const rows = summary.buckets.filter((b) => ["fixed", "flex", "extras"].includes(b.key) || b.planned || b.spent || b.available);
  const paced = rows.map((b) => ({ b, pace: paceOfLine(b, summary.elapsedShare) }));
  const over = rows.filter((b) => b.available < 0);
  const ahead = paced.filter((x) => x.pace && x.b.planned > 0 && x.b.available >= 0).map((x) => ({ ...x, pts: Math.round((x.b.spentShare ?? 0) * 100 - elapsed) })).sort((a, b) => b.pts - a.pts)[0];
  const planned = rows.some((b) => b.planned);
  const sentence = !planned
    ? "Nothing is planned for this period yet: buckets fill when income is split."
    : over.length
      ? `${andList(over.map((b) => `${b.name} is ${whole(-b.available)} over`))}.`
      : ahead && ahead.pts > 5
        ? `${ahead.b.name} is ${ahead.pts} points ahead of the period: ${whole(ahead.b.spent)} spent of ${whole(ahead.b.planned)} with ${Math.round(elapsed)}% of it gone.`
        : `Every bucket is on pace with ${Math.round(elapsed)}% of the period gone.`;
  return (
    <Card className="overflow-hidden">
      <CardHeader className="px-5 pb-3 pt-5" icon={<IconMonth />} title="This period" hint={`${fmtDay(p.start)} – ${fmtDay(addDays(p.end, -1))} · ${plural(summary.daysLeft, "day")} left`} right={<MoreLink href="/month">Month</MoreLink>} />
      <div className={cn(GRID, "hidden border-b px-5 pb-2 text-[12px] text-muted-foreground sm:grid")}>
        <span>Bucket</span>
        <span className="text-right">Planned</span>
        <span className="text-right">Spent</span>
        <span className="text-right">Left</span>
        <span className="text-right">Pace</span>
      </div>
      <ul className="divide-y">
        {paced.map(({ b, pace }) => (
          <li key={b.key}>
            <Link href={`/month#${b.key}`} className="block px-5 py-3 transition-colors hover:bg-accent/50">
              <span className={GRID}>
                <span className="flex min-w-0 items-center gap-2.5">
                  <Dot color={BUCKET[b.key].color} />
                  <span className="truncate text-[14px]">{b.name}</span>
                </span>
                <Money cents={b.planned} className="hidden text-right text-[13.5px] sm:block" />
                <Money cents={b.spent} className="hidden text-right text-[13.5px] sm:block" />
                <span className="flex items-center justify-end gap-2 text-right text-[13.5px]">
                  <Money cents={b.available} tone={b.available < 0 ? "red" : undefined} />
                  {pace && <PacePill pace={pace} className="sm:hidden" />}
                </span>
                <span className="hidden justify-end sm:flex">{pace ? <PacePill pace={pace} tip={b.planned ? `${Math.round((b.spentShare ?? 0) * 100)}% spent, ${Math.round(elapsed)}% of the period gone` : undefined} /> : null}</span>
              </span>
              {PACED.has(b.key) && b.planned > 0 && <Meter value={(b.spentShare ?? 0) * 100} target={elapsed} tone={PACE[pace ?? "on_pace"].tone} className="mt-2.5" />}
              <span className="mt-1.5 block text-[12px] tabular-nums text-muted-foreground sm:hidden">
                {fmtCents(b.spent)} spent of {fmtCents(b.planned)}
              </span>
            </Link>
          </li>
        ))}
      </ul>
      <Note className="border-t px-5 py-3">
        {sentence}
        {summary.readyToAssign > 0 && ` ${whole(summary.readyToAssign)} is still ready to assign.`}
      </Note>
    </Card>
  );
}

// ── Recent transactions ─────────────────────────────────────────────────────
export function RecentCard({ txns, today, week }: { txns: TxnView[]; today: string; week: { spentCents: number; count: number } }) {
  const claude = txns.filter((t) => t.actor === "claude").length;
  return (
    <Card className="overflow-hidden">
      <CardHeader className="px-5 pb-3 pt-5" icon={<IconReceipt />} title="Recent transactions" right={<MoreLink href="/spending" />} />
      {txns.length === 0 ? (
        <Empty className="mx-5 mb-5" icon={<IconReceipt />} tone="gray" title="No transactions yet">
          Add one with New, import a statement, or ask Claude.
        </Empty>
      ) : (
        <>
          <ul className="divide-y border-t">
            {txns.map((t) => {
              const main = t.postings.find((p) => p.categoryName) ?? t.postings[0];
              const wallets = [...new Set(t.postings.map((p) => p.walletName))].join(" + ");
              const income = t.kind === "income";
              const title = t.payee ?? main?.categoryName ?? (t.kind === "transfer" ? "Transfer" : "Entry");
              return (
                <li key={t.id}>
                  <Link href={`/spending?txn=${t.id}`} className={ROW}>
                    <MerchantMark name={title} />
                    <RowText
                      title={title}
                      meta={[
                        t.payee ? main?.categoryName : null,
                        wallets,
                        t.actor === "claude" ? (
                          <span key="c" className="inline-flex items-center gap-1 text-tone-violet">
                            <ClaudeMark client={fmtActor(t.actor, t.client)} size="xs" />
                            {fmtActor(t.actor, t.client)}
                          </span>
                        ) : null,
                      ]}
                    />
                    <span className="hidden shrink-0 text-[12.5px] text-muted-foreground sm:inline">{dayName(t.date, today)}</span>
                    <StatusPill status={t.status} className="hidden sm:inline-flex" />
                    <Money cents={t.amountCents} sign={income} tone={income ? "green" : undefined} className="shrink-0 text-[13.5px]" />
                  </Link>
                </li>
              );
            })}
          </ul>
          <Note className="border-t px-5 py-3">
            {week.count ? `${fmtCents(week.spentCents)} of day-to-day spending in the last 7 days, across ${plural(week.count, "transaction")}.` : "No day-to-day spending in the last 7 days."}
            {claude > 0 && ` Claude recorded ${claude} of these ${txns.length}.`}
          </Note>
        </>
      )}
    </Card>
  );
}

// ── Due next ────────────────────────────────────────────────────────────────
type DueItem = { key: string; txnId: number; name: string; cents: number; date: string; daysAway: number; income: boolean; autopay: boolean; priceChanged: boolean; wallet: string };

export function DueNextCard({ bills, income, today, brand }: { bills: BillDue[]; income: ExpectedRow[]; today: string; brand: boolean }) {
  const items: DueItem[] = [
    ...bills.map((b) => ({ key: `b${b.txnId}`, txnId: b.txnId, name: b.name, cents: b.cents, date: b.date, daysAway: b.daysAway, income: false, autopay: b.autopay, priceChanged: b.priceChanged, wallet: "" })),
    ...income.map((e) => ({ key: `i${e.id}`, txnId: e.id, name: e.payee ?? "Income", cents: e.cents, date: e.date, daysAway: e.daysAway, income: true, autopay: false, priceChanged: false, wallet: e.walletName })),
  ].sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : a.txnId - b.txnId));
  const brandId = brand ? items.find((i) => i.income)?.txnId : undefined;
  const billSum = bills.reduce((s, b) => s + b.cents, 0);
  const auto = bills.filter((b) => b.autopay).reduce((s, b) => s + b.cents, 0);
  const inSum = income.reduce((s, e) => s + e.cents, 0);
  return (
    <Card className="overflow-hidden">
      <CardHeader className="px-5 pb-3 pt-5" icon={<IconBills />} title="Due next" count={items.length || null} hint="14 days" right={<MoreLink href="/bills">Bills</MoreLink>} />
      {items.length === 0 ? (
        <Empty className="mx-5 mb-5" icon={<IconCheck />} title="Nothing due in the next 14 days" />
      ) : (
        <>
          <ul className="divide-y border-t">
            {items.map((it) => (
              <li key={it.key} className="px-5 py-3">
                <div className="flex items-center gap-3">
                  <MerchantMark name={it.name} />
                  <RowText title={it.name} meta={[<Money key="m" cents={it.cents} sign={it.income} tone={it.income ? "green" : undefined} />, it.income ? it.wallet : it.autopay ? "autopay" : null]} />
                  {it.income ? (
                    <Pill tone="blue" className="tabular-nums" data-tip={`Expected ${fmtDay(it.date)}: not real until you confirm it`}>
                      {it.daysAway < 0 ? `since ${fmtDay(it.date)}` : it.daysAway === 0 ? "today" : fmtDay(it.date)}
                    </Pill>
                  ) : (
                    <DuePill date={it.date} today={today} />
                  )}
                </div>
                <div className="mt-2 flex flex-wrap items-center justify-end gap-2 pl-10">
                  {it.priceChanged && <Pill tone="amber">price changed</Pill>}
                  <ConfirmControl txnId={it.txnId} cents={it.cents} income={it.income} brand={it.txnId === brandId} className="justify-end" />
                </div>
              </li>
            ))}
          </ul>
          <Note className="border-t px-5 py-3">
            {bills.length ? `${whole(billSum)} of bills in the next 14 days${auto ? `, ${whole(auto)} of it on autopay` : ""}` : "No bills in the next 14 days"}
            {income.length ? `; ${whole(inSum)} expected in.` : "."}
          </Note>
        </>
      )}
    </Card>
  );
}

// ── Plans in brief ──────────────────────────────────────────────────────────
const goalPace = (g: GoalView): GoalPaceKey => (g.pct >= 100 ? "done" : g.onPace === null ? "no_date" : g.onPace ? "on_pace" : "behind");

export function PlansCard({ goals, advances, today }: { goals: GoalView[]; advances: AdvanceView[]; today: string }) {
  const top = goals.slice(0, 2);
  const owed = advances.reduce((s, a) => s + a.outstandingCents, 0);
  const lent = advances.reduce((s, a) => s + a.amountCents, 0);
  const paid = advances.reduce((s, a) => s + a.paidCents, 0);
  const next = advances.map((a) => a.next).filter((n): n is { period: string; cents: number } => !!n).sort((a, b) => (a.period < b.period ? -1 : 1));
  const nextSum = next.filter((n) => n.period === next[0]?.period).reduce((s, n) => s + n.cents, 0);
  const dated = top.filter((g) => g.monthlyNeedCents > 0 && g.targetDate);
  const need = dated.reduce((s, g) => s + g.monthlyNeedCents, 0);
  return (
    <Card className="p-5">
      <CardHeader icon={<IconPlans />} title="Plans" count={goals.length || null} right={<MoreLink href="/plans" />} />
      {top.length === 0 && advances.length === 0 ? (
        <Empty className="mt-4" icon={<IconPlans />} tone="gray" title="No goals or advances yet" />
      ) : (
        <div className="mt-4 space-y-4">
          {top.map((g) => {
            const pace = GOAL_PACE[goalPace(g)];
            return (
              <Link key={g.id} href={`/plans?goal=${g.id}`} className="block transition-opacity hover:opacity-75">
                <span className="flex items-center gap-2">
                  <span className="min-w-0 flex-1 truncate text-[13.5px]">{g.name}</span>
                  <Pill tone={pace.tone}>{pace.label}</Pill>
                </span>
                <Meter value={g.pct} className="mt-2 h-2" />
                <span className="mt-1.5 flex items-baseline justify-between gap-2 text-[12px] tabular-nums text-muted-foreground">
                  <span>
                    {whole(g.savedCents)} of {whole(g.targetCents)}
                  </span>
                  <span>{g.targetDate ? `by ${fmtDay(g.targetDate)}` : `${g.pct}%`}</span>
                </span>
              </Link>
            );
          })}
          {advances.length > 0 && (
            <Link href="/plans" className="block border-t pt-4 transition-opacity hover:opacity-75">
              <span className="flex items-center gap-2">
                <span className="min-w-0 flex-1 truncate text-[13.5px]">Owed to future me</span>
                <Money cents={owed} className="text-[13.5px]" />
              </span>
              <Meter value={lent ? (paid / lent) * 100 : 0} className="mt-2 h-2" />
              <span className="mt-1.5 block text-[12px] tabular-nums text-muted-foreground">
                {whole(paid)} of {whole(lent)} repaid{next[0] ? ` · next ${whole(nextSum)} in ${fmtPeriod(next[0].period, today)}` : ""}
              </span>
            </Link>
          )}
        </div>
      )}
      {need > 0 && <Note className="mt-4">{dated.length === 1 ? `${whole(need)} a month reaches ${dated[0]!.name} by ${fmtDay(dated[0]!.targetDate)}.` : `${whole(need)} a month reaches both by their dates.`}</Note>}
    </Card>
  );
}
