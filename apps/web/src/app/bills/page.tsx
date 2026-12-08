import Link from "next/link";
import { addDays, weekday } from "@bt/db/money/periods";
import { BucketPill, Callout, Card, CardHeader, DuePill, Empty, Figure, KV, Money, Note, Pill, RowText, SegBar, Split, Stat, StatStrip, TD, TH, Tile } from "@/components/ui";
import { ActorMark, MerchantMark, WalletMark } from "@/components/avatar";
import { IconBills, IconCalendar, IconCheck, IconClock, IconExternal, IconInfo, IconPencil, IconPlus, IconRepeat, IconTrendUp } from "@/components/icons";
import { PageShell } from "@/components/page-shell";
import { BillForm } from "@/components/bills/bill-form";
import { MarkPaid } from "@/components/bills/mark-paid";
import { Drawer, DrawerSection } from "@/components/plans/drawer";
import { cadence, centsInput, numberWord } from "@/components/plans/meta";
import { andList, daysBetween, fmtActor, fmtCents, fmtDate, fmtDay, fmtHost, fmtPct, fmtPeriod, plural, relDays, todayLisbon } from "@/lib/format";
import { BILL_STATUS, CHART } from "@/lib/style";
import { cn } from "@/lib/utils";
import { billsView, type BillView, type BillsData, type DueItem } from "./data";
import type { BillFormInput } from "./actions";

export const metadata = { title: "Bills" };

// Bills (SPEC §8.5): the stat strip, the next 30 days by due window,
// every bill in one table, where Fixed goes and what to pay by hand first. ?bill=ID opens the
// editor and history in the drawer, ?bill=new adds one. The view's one gold button is Mark
// paid on the most urgent entry (late or due today).

const whole = (c: number) => fmtCents(c, { whole: true });

export default async function BillsPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const sp = await searchParams;
  const today = todayLisbon();
  const v = await billsView(today);
  const { active, due } = v;

  const fixedMonthly = active.reduce((s, b) => s + b.monthlyCents, 0);
  const subs = active.filter((b) => b.kind === "subscription");
  const subsYear = subs.reduce((s, b) => s + b.annualCents, 0);
  const in14 = due.filter((d) => d.txnId !== null && daysBetween(today, d.date) <= 14);
  const lateN = due.filter((d) => d.late).length;
  const priced = active.filter((b) => b.price);
  const biggest = [...priced].sort((a, b) => Math.abs(b.price!.pct) - Math.abs(a.price!.pct))[0];
  const urgent = due.find((d) => d.txnId !== null && d.date <= today);

  const sel = typeof sp.bill === "string" ? sp.bill : null;
  const open = sel === "new" ? "new" : sel ? (v.bills.find((b) => String(b.id) === sel) ?? null) : null;

  const subtitle = active.length ? [plural(active.length, "bill"), `${whole(fixedMonthly)} a month`, due[0] ? `next: ${due[0].bill.name} ${due[0].late ? `late since ${fmtDay(due[0].date)}` : relDays(due[0].date, today)}` : null].filter(Boolean).join(" · ") : "Nothing set up yet";

  return (
    <PageShell
      title="Bills"
      subtitle={subtitle}
      actions={
        <Link href="/bills?bill=new" scroll={false} className="ui-btn-primary">
          <IconPlus className="size-4" />
          Add bill
        </Link>
      }
    >
      <Banner v={v} fixedMonthly={fixedMonthly} />

      <StatStrip>
        <Stat icon={<IconBills />} tone="blue" label="Fixed per month" value={whole(fixedMonthly)} suffix={active.length ? plural(active.length, "bill") : undefined} />
        <Stat icon={<IconRepeat />} tone="gray" label="Subscriptions per year" value={whole(subsYear)} suffix={subs.length ? plural(subs.length, "subscription") : undefined} />
        <Stat
          icon={<IconCalendar />}
          tone={lateN ? "red" : in14.length ? "amber" : "green"}
          label="Due within 14 days"
          value={whole(in14.reduce((s, d) => s + d.cents, 0))}
          suffix={plural(in14.length, "payment")}
          badge={lateN > 0 && <Pill tone="red">{lateN} late</Pill>}
        />
        <Stat
          icon={<IconTrendUp />}
          tone={priced.length ? "amber" : "gray"}
          label="Price changes"
          value={priced.length}
          badge={
            biggest && (
              <Pill tone={biggest.price!.up ? "amber" : "green"} data-tip={`${biggest.name}: ${fmtCents(biggest.price!.cents)} against ${fmtCents(biggest.amountCents)} on file`}>
                {fmtPct(biggest.price!.pct, { sign: true })}
              </Pill>
            )
          }
        />
      </StatStrip>

      <Split
        aside={
          <>
            <WhereFixed active={active} fixedMonthly={fixedMonthly} plannedCents={v.fixedPlannedCents} periodKey={v.period.key} today={today} />
            <DoFirst due={due} today={today} />
          </>
        }
      >
        <NextThirty due={due} active={active} today={today} urgentTxn={urgent?.txnId ?? null} />
        <AllBills v={v} today={today} />
      </Split>

      {open && <BillDrawer open={open} v={v} today={today} />}
    </PageShell>
  );
}

/** The blue banner: what share of fixed costs subscriptions are and how many renew this
 *  period, else how much the quarterly and yearly bills add a month. Only when true. */
function Banner({ v, fixedMonthly }: { v: BillsData; fixedMonthly: number }) {
  const subs = v.active.filter((b) => b.kind === "subscription");
  const inPeriod = (d: string | undefined) => !!d && d >= v.today && d < v.period.end;
  if (subs.length && fixedMonthly > 0) {
    const pct = Math.round((subs.reduce((s, b) => s + b.monthlyCents, 0) / fixedMonthly) * 100);
    const renew = subs.filter((b) => inPeriod(b.next?.date) || b.late.length > 0).length;
    return (
      <Callout tone="blue" icon={<IconInfo />}>
        Subscriptions are {pct < 1 ? "under 1" : pct}% of fixed costs{renew ? `; ${numberWord(renew)} ${renew === 1 ? "renews" : "renew"} this month` : ""}.
      </Callout>
    );
  }
  const spread = v.active.filter((b) => b.everyMonths > 1);
  if (spread.length) {
    const cents = spread.reduce((s, b) => s + b.monthlyCents, 0);
    return (
      <Callout tone="blue" icon={<IconInfo />}>
        {andList(spread.slice(0, 3).map((b) => b.name))}
        {spread.length > 3 ? ` and ${spread.length - 3} more` : ""} {spread.length === 1 ? "adds" : "add"} {whole(cents)} a month to Fixed, spread across the months between payments.
      </Callout>
    );
  }
  return null;
}

/** A due row: mark, name over when · wallet, amount, the due pill and Mark paid. */
function DueRow({ d, today, brand }: { d: DueItem; today: string; brand: boolean }) {
  return (
    <li className="flex items-center gap-3 px-5 py-3 transition-colors hover:bg-accent/50">
      <Link href={`/bills?bill=${d.bill.id}`} scroll={false} className="flex min-w-0 flex-1 items-center gap-3">
        <MerchantMark name={d.bill.name} />
        <RowText title={d.bill.name} meta={[relDays(d.date, today), d.bill.walletName, d.bill.autopay ? "autopay" : null, d.txnId === null ? "not expected yet" : null]} />
      </Link>
      <Money cents={d.cents} className="shrink-0 text-[14px]" />
      <DuePill date={d.date} today={today} className="max-sm:hidden" />
      {d.txnId !== null && <MarkPaid txnId={d.txnId} cents={d.cents} name={d.bill.name} due={d.date} today={today} brand={brand} />}
    </li>
  );
}

/** Next 30 days, grouped by due window (weeks end on Sunday), plus the quarterly and yearly
 *  bills further out. */
function NextThirty({ due, active, today, urgentTxn }: { due: DueItem[]; active: BillView[]; today: string; urgentTxn: number | null }) {
  const end1 = addDays(today, (7 - weekday(today)) % 7);
  const end2 = addDays(end1, 7);
  const groups = [
    { label: "Late", tone: "red" as const, items: due.filter((d) => d.late) },
    { label: "This week", items: due.filter((d) => !d.late && d.date <= end1) },
    { label: "Next week", items: due.filter((d) => d.date > end1 && d.date <= end2) },
    { label: "Later this month", items: due.filter((d) => d.date > end2) },
  ].filter((g) => g.items.length);
  const in30 = addDays(today, 30);
  const yearly = active
    .filter((b) => b.everyMonths >= 3 && b.next && b.next.date > in30)
    .sort((a, b) => a.next!.date.localeCompare(b.next!.date))
    .slice(0, 4);
  const total = due.reduce((s, d) => s + d.cents, 0);
  const byHand = due.filter((d) => !d.bill.autopay).reduce((s, d) => s + d.cents, 0);
  const late = due.filter((d) => d.late);
  const first = active.filter((b) => b.next).sort((a, b) => a.next!.date.localeCompare(b.next!.date))[0];

  return (
    <Card className="overflow-hidden">
      <CardHeader className="px-5 pb-3 pt-5" icon={<IconCalendar />} title="Next 30 days" count={due.length || null} hint="soonest first" />
      {due.length === 0 && yearly.length === 0 ? (
        <Empty className="mx-5 mb-5" icon={<IconCheck />} title={active.length ? "Nothing due in the next 30 days" : "No bills yet"}>
          {active.length ? (first ? `The next is ${first.name} on ${fmtDate(first.next!.date)}.` : null) : "Each bill you add lands here on its due dates."}
        </Empty>
      ) : (
        <>
          {groups.map((g) => (
            <section key={g.label}>
              <div className="ui-group-row">
                <span className={cn("font-medium", g.tone === "red" ? "text-tone-red" : "text-foreground/80")}>{g.label}</span>
                <span className="ml-auto tabular-nums">{whole(g.items.reduce((s, d) => s + d.cents, 0))}</span>
              </div>
              <ul className="divide-y border-t">
                {g.items.map((d) => (
                  <DueRow key={`${d.bill.id}-${d.date}`} d={d} today={today} brand={d.txnId !== null && d.txnId === urgentTxn} />
                ))}
              </ul>
            </section>
          ))}
          {yearly.length > 0 && (
            <section>
              <div className="ui-group-row">
                <span className="font-medium text-foreground/80">Yearly bills coming up</span>
                <span className="ml-auto tabular-nums">{whole(yearly.reduce((s, b) => s + b.next!.cents, 0))}</span>
              </div>
              <ul className="divide-y border-t">
                {yearly.map((b) => (
                  <li key={b.id}>
                    <Link href={`/bills?bill=${b.id}`} scroll={false} className="flex items-center gap-3 px-5 py-3 transition-colors hover:bg-accent/50">
                      <MerchantMark name={b.name} />
                      <RowText title={b.name} meta={[fmtDate(b.next!.date), cadence(b.everyMonths), `${whole(b.monthlyCents)} a month set aside`]} />
                      <Money cents={b.next!.cents} className="shrink-0 text-[14px]" />
                    </Link>
                  </li>
                ))}
              </ul>
            </section>
          )}
          {due.length > 0 && (
            <Note className="border-t px-5 py-3">
              {whole(total)} in the next 30 days{byHand > 0 && byHand < total ? `, ${whole(byHand)} of it not on autopay` : byHand === total ? ", none of it on autopay" : ", all of it on autopay"}
              {late.length > 0 ? `; ${andList(late.map((d) => d.bill.name).slice(0, 2))}${late.length > 2 ? ` and ${late.length - 2} more` : ""} ${late.length === 1 ? "is" : "are"} late.` : "."}
            </Note>
          )}
        </>
      )}
    </Card>
  );
}

function StatusCell({ b, today }: { b: BillView; today: string }) {
  const pills: React.ReactNode[] = [];
  if (b.cancelled)
    pills.push(
      <Pill key="c" tone={BILL_STATUS.cancelled.tone}>
        cancelled {fmtDay(b.cancelledOn)}
      </Pill>,
    );
  else if (b.status === "paid") pills.push(<DuePill key="s" date={b.statusDate!} today={today} paid />);
  else if (b.status) pills.push(<DuePill key="s" date={b.statusDate!} today={today} />);
  if (b.price && !b.cancelled)
    pills.push(
      <Pill key="p" tone={b.price.up ? BILL_STATUS.price_up.tone : BILL_STATUS.price_down.tone} className="tabular-nums" data-tip={`Paid ${fmtCents(b.price.cents)} on ${fmtDate(b.price.on)}; ${fmtCents(b.amountCents)} on file`}>
        {b.price.up ? "price up" : "price down"} {fmtPct(Math.abs(b.price.pct))}
      </Pill>,
    );
  return <span className="flex flex-wrap items-center gap-1.5">{pills}</span>;
}

function BillRow({ b, today }: { b: BillView; today: string }) {
  const band = b.minCents != null || b.maxCents != null ? `band ${b.minCents != null ? fmtCents(b.minCents) : "…"} to ${b.maxCents != null ? fmtCents(b.maxCents) : "…"}` : undefined;
  return (
    <tr className={cn("border-t transition-colors hover:bg-accent/50", b.cancelled && "text-muted-foreground")}>
      <td className={TD}>
        <Link href={`/bills?bill=${b.id}`} scroll={false} className="flex min-w-[12rem] items-center gap-3">
          <MerchantMark name={b.name} />
          <RowText title={b.name} meta={[b.kind === "subscription" ? "Subscription" : "Bill", b.categoryName]} />
        </Link>
      </td>
      <td className={cn(TD, "text-right")}>
        <Money cents={b.amountCents} />
        {band && <span className="block text-[12px] text-muted-foreground">{band}</span>}
      </td>
      <td className={TD}>
        <span className="block whitespace-nowrap">{cadence(b.everyMonths)}</span>
        <span className="block whitespace-nowrap text-[12px] tabular-nums text-muted-foreground">{whole(b.annualCents)} a year</span>
      </td>
      <td className={cn(TD, "whitespace-nowrap")}>
        {b.next ? (
          <>
            <span className="block">{fmtDate(b.next.date)}</span>
            <span className="block text-[12px] text-muted-foreground">{relDays(b.next.date, today)}</span>
          </>
        ) : (
          <span className="text-muted-foreground">none</span>
        )}
      </td>
      <td className={TD}>
        <span className="flex items-center gap-2 whitespace-nowrap" data-tip={b.walletDefault ? "No wallet set: the first bank wallet pays it" : undefined}>
          <WalletMark name={b.walletName} kind={b.walletKind} size="xs" />
          {b.walletName}
        </span>
      </td>
      <td className={TD}>{b.autopay ? <Pill tone="gray">autopay</Pill> : <span className="whitespace-nowrap text-[12.5px] text-muted-foreground">by hand</span>}</td>
      <td className={TD}>
        <StatusCell b={b} today={today} />
      </td>
    </tr>
  );
}

function AllBills({ v, today }: { v: BillsData; today: string }) {
  const rows = [...v.active].sort((a, b) => (a.next?.date ?? "9999").localeCompare(b.next?.date ?? "9999") || a.name.localeCompare(b.name));
  const autopay = v.active.filter((b) => b.autopay).length;
  return (
    <Card className="overflow-hidden">
      <CardHeader className="px-5 pb-3 pt-5" icon={<IconBills />} title="All bills" count={v.active.length || null} hint="by next due date" />
      {v.bills.length === 0 ? (
        <Empty className="mx-5 mb-5" icon={<IconBills />} tone="blue" title="No bills yet">
          Add rent, utilities and subscriptions: each due date becomes an expected entry you confirm.
        </Empty>
      ) : (
        <>
          <div className="overflow-x-auto">
            <table className="w-full text-[13.5px]">
              <thead>
                <tr>
                  <th className={TH}>Name</th>
                  <th className={cn(TH, "text-right")}>Amount</th>
                  <th className={TH}>Cadence</th>
                  <th className={TH}>Next due</th>
                  <th className={TH}>Wallet</th>
                  <th className={TH}>Autopay</th>
                  <th className={TH}>Status</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((b) => (
                  <BillRow key={b.id} b={b} today={today} />
                ))}
                {v.cancelled.length > 0 && (
                  <tr className="border-t bg-muted/45">
                    <td colSpan={7} className="px-5 py-1.5 text-[12.5px] text-muted-foreground">
                      Cancelled · {v.cancelled.length}
                    </td>
                  </tr>
                )}
                {v.cancelled.map((b) => (
                  <BillRow key={b.id} b={b} today={today} />
                ))}
              </tbody>
            </table>
          </div>
          {v.active.length > 0 && (
            <Note className="border-t px-5 py-3">
              {v.active.length === 1 ? (autopay ? "It is on autopay." : "It is paid by hand.") : autopay === v.active.length ? `All ${v.active.length} are on autopay.` : autopay === 0 ? `None of the ${v.active.length} is on autopay.` : `${autopay} of the ${v.active.length} ${autopay === 1 ? "is" : "are"} on autopay; the other ${v.active.length - autopay} ${v.active.length - autopay === 1 ? "is" : "are"} paid by hand.`}
            </Note>
          )}
        </>
      )}
    </Card>
  );
}

/** Where Fixed goes: the bills' monthly cost by category, against Fixed's plan this period. */
function WhereFixed({ active, fixedMonthly, plannedCents, periodKey, today }: { active: BillView[]; fixedMonthly: number; plannedCents: number; periodKey: string; today: string }) {
  const byCat = new Map<string, number>();
  for (const b of active) byCat.set(b.categoryName ?? "No category", (byCat.get(b.categoryName ?? "No category") ?? 0) + b.monthlyCents);
  const items = [...byCat.entries()].sort((a, b) => b[1] - a[1]).map(([label, n], i) => ({ label, n, color: CHART.series[i % CHART.series.length] }));
  const top = items[0];
  const share = top && items.length > 1 ? `${top.label} is ${Math.round((top.n / fixedMonthly) * 100)}% of it.` : "";
  const plan = plannedCents > 0 ? `${fmtPeriod(periodKey, today)} plans ${whole(plannedCents)} for Fixed: ${plannedCents >= fixedMonthly ? `${whole(plannedCents - fixedMonthly)} more than the bills` : `${whole(fixedMonthly - plannedCents)} short of them`}.` : "";
  return (
    <Card className="p-5">
      <CardHeader icon={<IconBills />} title="Where Fixed goes" right={<BucketPill bucket="fixed" />} />
      {items.length === 0 ? (
        <Empty className="mt-4" icon={<IconBills />} tone="gray" title="No bills to split yet" />
      ) : (
        <>
          <Figure className="mt-4" value={whole(fixedMonthly)} suffix="a month in bills" />
          <SegBar className="mt-4" items={items} format={whole} />
          {(share || plan) && <Note className="mt-3">{[share, plan].filter(Boolean).join(" ")}</Note>}
        </>
      )}
    </Card>
  );
}

/** Do these first: late entries, and bills not on autopay due within 7 days. */
function DoFirst({ due, today }: { due: DueItem[]; today: string }) {
  const items = due.filter((d) => d.late || (!d.bill.autopay && daysBetween(today, d.date) <= 7));
  const sum = items.reduce((s, d) => s + d.cents, 0);
  const late = items.filter((d) => d.late);
  return (
    <Card className="overflow-hidden">
      <CardHeader className="px-5 pb-3 pt-5" icon={<IconClock />} title="Do these first" count={items.length || null} hint="late, or by hand within 7 days" />
      {items.length === 0 ? (
        <Empty className="mx-5 mb-5" icon={<IconCheck />} title="Nothing to pay by hand this week" />
      ) : (
        <>
          <ul className="divide-y border-t">
            {items.map((d) => (
              <li key={`${d.bill.id}-${d.date}`} className="flex items-center gap-2.5 px-5 py-2.5 transition-colors hover:bg-accent/50">
                <Link href={`/bills?bill=${d.bill.id}`} scroll={false} className="flex min-w-0 flex-1 items-center gap-2.5">
                  <MerchantMark name={d.bill.name} size="xs" />
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-[13.5px]">{d.bill.name}</span>
                    <span className="block truncate text-[12px] text-muted-foreground">
                      <Money cents={d.cents} /> · {d.bill.walletName}
                    </span>
                  </span>
                </Link>
                <DuePill date={d.date} today={today} />
                {d.bill.url && (
                  <a href={/^[a-z]+:\/\//i.test(d.bill.url) ? d.bill.url : `https://${d.bill.url}`} target="_blank" rel="noreferrer" aria-label={`Open ${fmtHost(d.bill.url)}`} data-tip={`Pay at ${fmtHost(d.bill.url)}`} className="ui-icon-btn -mr-1.5 size-7">
                    <IconExternal className="size-3.5" />
                  </a>
                )}
              </li>
            ))}
          </ul>
          <Note className="border-t px-5 py-3">
            {late.length > 0 ? `${plural(late.length, "payment is", "payments are")} past due: ${whole(late.reduce((s, d) => s + d.cents, 0))}. ` : ""}
            {items.length > late.length ? `${whole(sum - late.reduce((s, d) => s + d.cents, 0))} to pay by hand by ${fmtDay(items[items.length - 1]!.date)}.` : ""}
          </Note>
        </>
      )}
    </Card>
  );
}

/** The drawer: what's next for the bill (Mark paid) with an Edit jump, its numbers, the
 *  editor, its history. */
function BillDrawer({ open, v, today }: { open: BillView | "new"; v: BillsData; today: string }) {
  const b = open === "new" ? null : open;
  const initial: BillFormInput = b
    ? { name: b.name, kind: b.kind, payeePattern: b.payeePattern ?? "", amount: centsInput(b.amountCents), min: b.minCents != null ? centsInput(b.minCents) : "", max: b.maxCents != null ? centsInput(b.maxCents) : "", everyMonths: String(b.everyMonths), anchorDay: String(b.anchorDay), anchorMonth: String(b.anchorMonth ?? Number(today.slice(5, 7))), walletId: b.walletId ? String(b.walletId) : "", categoryId: b.categoryId ? String(b.categoryId) : "", autopay: b.autopay, url: b.url ?? "", note: b.note ?? "", startedOn: b.startedOn ?? "", cancelledOn: b.cancelledOn ?? "" }
    : { name: "", kind: "bill", payeePattern: "", amount: "", min: "", max: "", everyMonths: "1", anchorDay: String(Number(today.slice(8, 10))), anchorMonth: String(Number(today.slice(5, 7))), walletId: "", categoryId: "", autopay: false, url: "", note: "", startedOn: "", cancelledOn: "" };
  // Keyed by bill: switching bills inside the drawer remounts the editor with that bill's values.
  const form = <BillForm key={b?.id ?? "new"} billId={b?.id ?? null} initial={initial} wallets={v.wallets} categories={v.categories} defaultWallet={v.defaultWallet} closeHref="/bills" />;
  if (!b)
    return (
      <Drawer closeHref="/bills" label="New bill" icon={<Tile icon={<IconBills />} />} title="New bill">
        {form}
      </Drawer>
    );

  const entry = b.late[0] ?? b.pending[0] ?? null;
  const paid = b.posted;
  const avg = paid.length ? Math.round(paid.reduce((s, e) => s + e.cents, 0) / paid.length) : 0;
  const lastPaid = paid[0];
  return (
    <Drawer closeHref="/bills" label={b.name} icon={<MerchantMark name={b.name} size="sm" />} title={b.name}>
      <div>
        <div className="flex flex-wrap items-center gap-1.5">
          <Pill tone="gray">{b.kind === "subscription" ? "Subscription" : "Bill"}</Pill>
          <Pill tone="gray">{cadence(b.everyMonths)}</Pill>
          {b.autopay && <Pill tone="gray">autopay</Pill>}
          <StatusCell b={b} today={today} />
          <a href="#bill-edit" className="ui-btn ml-auto h-7 px-2.5">
            <IconPencil className="size-3.5" />
            Edit
          </a>
        </div>
        {b.cancelled ? (
          <Callout tone="gray" icon={<IconInfo />} className="mt-4" title={`Cancelled on ${fmtDate(b.cancelledOn)}`}>
            {lastPaid ? `Last paid ${fmtCents(lastPaid.cents)} on ${fmtDate(lastPaid.date)}.` : "It was never paid through Keel."}
          </Callout>
        ) : entry ? (
          <Callout
            tone={entry.date < today ? "red" : "amber"}
            icon={<IconCalendar />}
            className="mt-4"
            title={entry.date < today ? `Late since ${fmtDate(entry.date)}` : entry.date === today ? "Due today" : `Due ${fmtDate(entry.date)}`}
            actions={<MarkPaid txnId={entry.txnId} cents={entry.cents} name={b.name} due={entry.date} today={today} />}
          >
            {fmtCents(entry.cents)} expected from {b.walletName}
            {b.autopay ? ", on autopay." : ", paid by hand."}
          </Callout>
        ) : b.next ? (
          <Callout tone="blue" icon={<IconCalendar />} className="mt-4" title={`Next due ${fmtDate(b.next.date)}`}>
            {fmtCents(b.next.cents)}, {relDays(b.next.date, today)}
            {lastPaid ? `; last paid ${fmtCents(lastPaid.cents)} on ${fmtDate(lastPaid.date)}.` : "."}
          </Callout>
        ) : null}
      </div>

      <DrawerSection title="The numbers">
        <KV label="Amount on file">
          <Money cents={b.amountCents} />
        </KV>
        {(b.minCents != null || b.maxCents != null) && (
          <KV label="Band">
            {b.minCents != null ? fmtCents(b.minCents) : "…"} to {b.maxCents != null ? fmtCents(b.maxCents) : "…"}
          </KV>
        )}
        <KV label="A month, spread">
          <Money cents={b.monthlyCents} />
        </KV>
        <KV label="A year">
          <Money cents={b.annualCents} />
        </KV>
        {paid.length > 0 && (
          <KV label={`Paid ${plural(paid.length, "time")}, on average`}>
            <Money cents={avg} />
          </KV>
        )}
        {b.price && (
          <Note className="mt-1">
            The payment of {fmtDate(b.price.on)}, {fmtCents(b.price.cents)}, is {fmtPct(Math.abs(b.price.pct))} {b.price.up ? "above" : "below"} the {fmtCents(b.amountCents)} on file.
          </Note>
        )}
      </DrawerSection>

      <DrawerSection id="bill-edit" title="Edit">
        {form}
      </DrawerSection>

      <DrawerSection title="History" right={b.entries.length > 0 && <span className="ui-count">{b.entries.length}</span>}>
        {b.entries.length === 0 ? (
          <p className="ui-empty">No entries yet: the first one appears with its period.</p>
        ) : (
          <ul className="divide-y rounded-[14px] border">
            {b.entries.slice(0, 24).map((e) => (
              <li key={e.txnId} className="flex items-center gap-3 px-3 py-2.5">
                <ActorMark actor={e.actor} label={fmtActor(e.actor, e.client)} size="sm" />
                <span className="min-w-0 flex-1">
                  <span className="block text-[13.5px]">{fmtDate(e.date)}</span>
                  <span className="block truncate text-[12px] text-muted-foreground">
                    {e.status === "posted" ? `Paid · ${fmtActor(e.actor, e.client)}` : e.status === "expected" ? "Expected" : (e.voidReason ?? "void")}
                    {e.status === "posted" && e.due !== e.date ? ` · due ${fmtDay(e.due)}` : ""}
                  </span>
                </span>
                <Money cents={e.cents} className={cn("shrink-0", e.status === "void" && "text-muted-foreground line-through")} />
                {e.status === "expected" ? <DuePill date={e.date} today={today} /> : e.status === "posted" ? <Pill tone="green">paid</Pill> : <Pill tone="gray">{e.voidReason?.startsWith("skipped") ? "skipped" : "void"}</Pill>}
              </li>
            ))}
          </ul>
        )}
        {paid.length > 1 && (
          <Note className="mt-2">
            {plural(paid.length, "payment")} since {fmtDate(paid[paid.length - 1]!.date)}
            {paid.some((e) => e.cents !== paid[0]!.cents) ? `, from ${fmtCents(Math.min(...paid.map((e) => e.cents)))} to ${fmtCents(Math.max(...paid.map((e) => e.cents)))}.` : `, each ${fmtCents(paid[0]!.cents)}.`}
          </Note>
        )}
      </DrawerSection>
    </Drawer>
  );
}
