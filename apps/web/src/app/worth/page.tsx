import Link from "next/link";
import { getDb } from "@bt/db";
import { netWorthView, potentialCapital, scenarioOf, PROJECTION_YEARS, type NetWorthView, type PotentialCapital } from "@bt/db/read-portfolio";
import { advancesWithState, type AdvanceView } from "@bt/db/read";
import { tryParseMoney } from "@bt/db/money/parse";
import { PageShell } from "@/components/page-shell";
import { WalletMark } from "@/components/avatar";
import { Card, CardHeader, Chips, Empty, Figure, KV, Meter, Money, Note, Pill, ROW, RowText, Split, TD, TH, Tile } from "@/components/ui";
import { IconBag, IconCalendar, IconPlans, IconPortfolio, IconTrendUp, IconWallet, IconWorth } from "@/components/icons";
import { HistoryChart, ProjectionChart } from "@/components/worth/charts";
import { ItemFormButton, ItemForms } from "@/components/worth/item-forms";
import { CATEGORY_LABEL } from "@/components/worth/labels";
import { andList, fmtCents, fmtDay, fmtPct, fmtPeriod, plural } from "@/lib/format";
import { CHART, WALLET_KIND } from "@/lib/style";
import { cn } from "@/lib/utils";
import type { WalletKind } from "@bt/schema";
import type { Metadata } from "next";

export const metadata: Metadata = { title: "Net worth" };

// Net worth (SPEC §8.8):
// it opens on the four places money sits, then the history line from snapshots with its
// milestones, potential capital (sell everything today, the projection, the scenario, runway)
// and the items table. The headline figures sit at the top of the aside (above the main
// column on a phone). The projection is a what-if; it names no asset and advises nothing.

type Search = Record<string, string | string[] | undefined>;
const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v) ?? "";
const whole = (c: number) => fmtCents(c, { whole: true });

/** The scenario lives in the URL: raise (€ a month) from month `from`, extra (€ a month), spend (€ once) in month `in`. */
function readScenario(sp: Search) {
  const cents = (k: string) => tryParseMoney(one(sp[k]));
  const month = (k: string) => (one(sp[k]) ? Number.parseInt(one(sp[k]), 10) : null);
  return scenarioOf({ raiseCents: cents("raise"), raiseFrom: month("from"), extrasCents: cents("extra"), spendCents: cents("spend"), spendMonth: month("in") });
}

export default async function WorthPage({ searchParams }: { searchParams: Promise<Search> }) {
  const sp = await searchParams;
  const scenario = readScenario(sp);
  const db = getDb();
  const [v, pc, advances] = await Promise.all([netWorthView(db, { history: true }), potentialCapital(db, scenario), advancesWithState(db, { status: "open" })]);
  const now = v.now;
  const last = now.lastSnapshot;
  const subtitle = last && now.changeCents !== null ? `${fmtCents(now.changeCents, { whole: true, sign: true })} since the ${fmtPeriod(last.period, v.today)} snapshot` : v.snapshots ? null : "No month closed yet";

  return (
    <PageShell title="Net worth" subtitle={subtitle}>
      <Split aside={<Aside v={v} advances={advances} />}>
        {/* On a phone the aside stacks last, so the figures lead the main column there instead. */}
        <Figures v={v} className="@4xl:hidden" />
        <WhereItSits v={v} />
        <HistoryCard v={v} />
        <CapitalCard pc={pc} sp={sp} today={v.today} />
        <ItemsCard v={v} />
      </Split>
      <ItemForms today={v.today} />
    </PageShell>
  );
}

function WhereItSits({ v }: { v: NetWorthView }) {
  const top = [...v.sits].sort((a, b) => b.cents - a.cents)[0]!;
  const total = v.sits.reduce((s, x) => s + Math.max(0, x.cents), 0);
  return (
    <Card className="p-5">
      <CardHeader icon={<IconWorth />} title="Where it sits" className="mb-4" />
      <div className="grid grid-cols-2 gap-3 @3xl:grid-cols-4">
        {v.sits.map((s, i) => {
          const body = (
            <>
              <span className="block truncate text-[12.5px] text-muted-foreground">{s.label}</span>
              <span className="mt-1 block text-[19px] font-medium leading-6 tracking-tight tabular-nums">{whole(s.cents)}</span>
              <span className="mt-2 flex items-center gap-2">
                <Meter value={s.pct} color={CHART.series[i]} className="h-1.5 min-w-0 flex-1" />
                <span className="w-9 shrink-0 text-right text-[12px] tabular-nums text-muted-foreground">{fmtPct(s.pct)}</span>
              </span>
            </>
          );
          return s.key === "invested" ? (
            <Link key={s.key} href="/portfolio" data-tip={`${s.label} · ${fmtCents(s.cents)}`} className="ui-row-card block p-3.5 transition-colors hover:bg-accent/40">
              {body}
            </Link>
          ) : (
            <div key={s.key} data-tip={`${s.label} · ${fmtCents(s.cents)}`} className="ui-row-card p-3.5">
              {body}
            </div>
          );
        })}
      </div>
      {total > 0 && (
        <Note className="mt-4">
          {top.label} is {fmtPct(top.pct)} of the {whole(total)}
          {v.goalMoneyCents > 0 ? `; ${whole(v.goalMoneyCents)} of the liquid money is saved in goals` : ""}.
        </Note>
      )}
    </Card>
  );
}

function HistoryCard({ v }: { v: NetWorthView }) {
  const h = v.history;
  const first = h[0];
  const latest = h[h.length - 1];
  const reached = v.milestones[v.milestones.length - 1];
  return (
    <Card className="p-5">
      <CardHeader icon={<IconTrendUp />} title="History" count={h.length || null} hint="net worth at each month's close" />
      {!h.length ? (
        <Empty icon={<IconCalendar />} tone="gray" title="The first snapshot is taken when a month is closed." className="mt-4" />
      ) : (
        <>
          <HistoryChart points={h.map((p) => ({ period: p.period, cents: p.netWorthCents }))} milestones={v.milestones} todayKey={v.today} />
          <Note>
            {h.length > 1 && first && latest ? `${fmtCents(latest.netWorthCents - first.netWorthCents, { whole: true, sign: true })} from ${fmtPeriod(first.period, v.today)} to ${fmtPeriod(latest.period, v.today)}` : `One snapshot so far: ${fmtPeriod(latest!.period, v.today)}, ${whole(latest!.netWorthCents)}`}
            {reached ? `; first above ${whole(reached.thresholdCents)} in ${fmtPeriod(reached.period, v.today)}.` : "."}
          </Note>
        </>
      )}
    </Card>
  );
}

/** The scenario's chips: each active part, clicked to drop it. */
function scenarioChips(sp: Search) {
  const keep = (drop: string[]) => {
    const q = new URLSearchParams();
    for (const k of ["raise", "from", "extra", "spend", "in"]) if (!drop.includes(k) && one(sp[k])) q.set(k, one(sp[k]));
    const s = q.toString();
    return `/worth${s ? `?${s}` : ""}`;
  };
  const out: { href: string; label: string; active: boolean }[] = [];
  const c = (k: string) => tryParseMoney(one(sp[k]));
  const raise = c("raise");
  if (raise && raise > 0) out.push({ href: keep(["raise", "from"]), label: `Raise ${whole(raise)} a month from month ${Number.parseInt(one(sp.from), 10) || 1}`, active: true });
  const extra = c("extra");
  if (extra && extra > 0) out.push({ href: keep(["extra"]), label: `Extras ${whole(extra)} a month`, active: true });
  const spend = c("spend");
  if (spend && spend > 0) out.push({ href: keep(["spend", "in"]), label: `Spend ${whole(spend)} in month ${Number.parseInt(one(sp.in), 10) || 1}`, active: true });
  return out;
}

const INPUT = "ui-input h-8 tabular-nums";
const SMALL = "mb-1.5 block text-[12px] text-muted-foreground";

function CapitalCard({ pc, sp, today }: { pc: PotentialCapital; sp: Search; today: string }) {
  const mid = pc.projections.find((p) => p.highlight) ?? pc.projections[0]!;
  const ten = mid.atYears.find((a) => a.years === 10)?.cents ?? mid.points[mid.points.length - 1]!;
  const st = pc.sellToday;
  const basis = pc.monthly.basis === "history" ? `the average of ${andList(pc.monthly.periods.map((k) => fmtPeriod(k, today)))}` : pc.monthly.basis === "split_rule" ? "what the split rules set aside" : "nothing set aside yet";
  const chips = scenarioChips(sp);
  const r = pc.runway;
  return (
    <Card className="p-5">
      <CardHeader icon={<IconTrendUp />} title="Potential capital" className="mb-4" />
      <div className="grid grid-cols-[minmax(0,1fr)] gap-x-6 gap-y-4 @3xl:grid-cols-2">
        <Figure value={whole(st.cents)} suffix="if everything were sold today">
          {whole(st.liquidCents)} liquid + {whole(st.holdingsCents)} holdings{st.taxCents > 0 ? ` − ${whole(st.taxCents)} (${fmtPct(st.capitalRatePct)} on gains)` : ""} + {whole(st.itemsCents)} items
        </Figure>
        <Figure value={whole(ten)} suffix={`in 10 years at ${mid.ratePct}% a year`}>
          From {whole(pc.startCents)} in cash and holdings, adding {whole(pc.monthly.cents)} a month ({basis})
        </Figure>
      </div>
      <ProjectionChart lines={pc.projections} years={PROJECTION_YEARS} />
      <div className="overflow-x-auto">
        <table className="w-full min-w-[420px] text-sm">
          <thead>
            <tr className="border-b">
              <th className={TH}>Rate a year</th>
              {PROJECTION_YEARS.map((y) => (
                <th key={y} className={`${TH} text-right`}>
                  {plural(y, "year")}
                </th>
              ))}
            </tr>
          </thead>
          <tbody className="divide-y">
            {pc.projections.map((p) => (
              <tr key={p.ratePct}>
                <td className={cn(TD, "py-2")}>
                  <span className="flex items-center gap-2">
                    <span aria-hidden className="size-2 rounded-full" style={{ backgroundColor: p.highlight ? CHART.brand : CHART.muted }} />
                    {p.ratePct}%
                  </span>
                </td>
                {p.atYears.map((a) => (
                  <td key={a.years} className={cn(TD, "py-2 text-right")}>
                    <Money cents={a.cents} whole className={p.highlight ? undefined : "text-muted-foreground"} />
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <div className="mt-5 space-y-3">
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-[12.5px] text-muted-foreground">What if</span>
          {chips.length ? (
            <>
              <Chips items={chips} />
              <Link href="/worth" scroll={false} className="ui-link">
                Clear
              </Link>
            </>
          ) : (
            <span className="text-[12.5px] text-muted-foreground">nothing changes</span>
          )}
        </div>
        <form method="get" action="/worth" className="grid grid-cols-2 items-end gap-3 @3xl:grid-cols-[repeat(5,minmax(0,1fr))_auto]">
          <label className="min-w-0">
            <span className={SMALL}>Raise, € a month</span>
            <input name="raise" inputMode="decimal" defaultValue={one(sp.raise)} autoComplete="off" className={INPUT} />
          </label>
          <label className="min-w-0">
            <span className={SMALL}>from month</span>
            <input name="from" inputMode="numeric" defaultValue={one(sp.from)} placeholder="1" autoComplete="off" className={INPUT} />
          </label>
          <label className="min-w-0">
            <span className={SMALL}>Extras, € a month</span>
            <input name="extra" inputMode="decimal" defaultValue={one(sp.extra)} autoComplete="off" className={INPUT} />
          </label>
          <label className="min-w-0">
            <span className={SMALL}>One-off spend, €</span>
            <input name="spend" inputMode="decimal" defaultValue={one(sp.spend)} autoComplete="off" className={INPUT} />
          </label>
          <label className="min-w-0">
            <span className={SMALL}>in month</span>
            <input name="in" inputMode="numeric" defaultValue={one(sp.in)} placeholder="1" autoComplete="off" className={INPUT} />
          </label>
          <button type="submit" className="ui-btn justify-center">
            Apply
          </button>
        </form>
      </div>

      <div className="mt-5 border-t pt-4">
        <KV label="Runway">{r.months === null ? "—" : `${r.months.toFixed(1)} months`}</KV>
        <KV label="Liquid outside goals">
          <Money cents={r.freeCents} />
        </KV>
        <KV label="Fixed + Flex spending a month">{r.periods.length ? <Money cents={r.avgMonthlySpendCents} /> : "—"}</KV>
        <Note className="mt-2">{r.months === null ? "Runway needs a closed month to average Fixed and Flex spending over." : `${whole(r.freeCents)} covers ${r.months.toFixed(1)} months of Fixed and Flex spending at the average of ${andList(r.periods.map((k) => fmtPeriod(k, today)))}.`}</Note>
      </div>
      <p className="mt-4 text-[12.5px] text-muted-foreground">{pc.label}</p>
    </Card>
  );
}

function ItemsCard({ v }: { v: NetWorthView }) {
  const t = v.itemsTotals;
  return (
    <Card id="items" className="scroll-mt-4 overflow-hidden">
      <CardHeader icon={<IconBag />} title="Items" count={t.count || null} hint={t.count ? `${whole(t.paidCents)} paid · ${whole(t.valueCents)} now` : undefined} className="px-5 pb-3 pt-5" right={<ItemFormButton label="Add an item" />} />
      {!v.items.length ? (
        <div className="px-5 pb-5">
          <Empty icon={<IconBag />} tone="gray" title="No items recorded yet." />
        </div>
      ) : (
        <>
          <div className="overflow-x-auto">
            <table className="w-full min-w-[700px] text-sm">
              <thead>
                <tr className="border-b">
                  <th className={TH}>Item</th>
                  <th className={TH}>Bought</th>
                  <th className={`${TH} text-right`}>Paid</th>
                  <th className={`${TH} text-right`}>Worth now</th>
                  <th className={`${TH} text-right`}>Per use</th>
                  <th className={TH}>Warranty</th>
                  <th className={TH}>
                    <span className="sr-only">Edit</span>
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y">
                {v.items.map((i) => {
                  const sold = !!i.soldOn && i.soldOn <= v.today;
                  const life = i.lifeMonths ?? i.defaults?.lifeMonths ?? null;
                  const how = i.method === "none" ? "keeps its price" : i.method === "manual" ? `set by hand${i.manualOn ? ` on ${fmtDay(i.manualOn)}` : ""}` : life ? `over ${life} months` : "keeps its price";
                  return (
                    <tr key={i.id} className={cn("transition-colors hover:bg-accent/50", sold && "text-muted-foreground")}>
                      <td className={TD}>
                        <RowText title={i.name} meta={[CATEGORY_LABEL[i.category], how, i.note]} />
                      </td>
                      <td className={cn(TD, "whitespace-nowrap tabular-nums")}>{fmtDay(i.boughtOn)}</td>
                      <td className={cn(TD, "text-right")}>
                        <Money cents={i.priceCents} />
                      </td>
                      <td className={cn(TD, "text-right")}>
                        {sold ? (
                          <Pill tone="gray" data-tip={i.soldCents != null ? `Sold for ${fmtCents(i.soldCents)}` : undefined}>
                            sold {fmtDay(i.soldOn)}
                          </Pill>
                        ) : (
                          <>
                            <Money cents={i.valueCents} />
                            <span className="mt-0.5 block text-[12.5px] leading-4 tabular-nums text-muted-foreground">{fmtPct(i.valuePct)} of price</span>
                          </>
                        )}
                      </td>
                      <td className={cn(TD, "text-right")} data-tip={i.uses != null ? plural(i.uses, "use") : undefined}>
                        {i.costPerUseCents != null ? <Money cents={i.costPerUseCents} /> : <span className="text-muted-foreground">—</span>}
                      </td>
                      <td className={cn(TD, "whitespace-nowrap")}>
                        {i.warrantyEndsSoon ? (
                          <Pill tone="amber" data-tip="The warranty ends within 30 days">
                            ends {fmtDay(i.warrantyUntil)}
                          </Pill>
                        ) : i.warrantyUntil && i.warrantyUntil >= v.today ? (
                          <span className="text-[12.5px] tabular-nums text-muted-foreground">until {fmtDay(i.warrantyUntil)}</span>
                        ) : (
                          <span className="text-muted-foreground">—</span>
                        )}
                      </td>
                      <td className={cn(TD, "w-10")}>
                        <ItemFormButton label={`Edit ${i.name}`} item={{ id: i.id, name: i.name, category: i.category, boughtOn: i.boughtOn, priceCents: i.priceCents, method: i.method, lifeMonths: i.lifeMonths, residualCents: i.residualCents, manualCents: i.manualCents, manualOn: i.manualOn, uses: i.uses, warrantyUntil: i.warrantyUntil, soldOn: i.soldOn, soldCents: i.soldCents, note: i.note, txnId: i.txnId }} />
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          {t.count > 0 && (
            <Note className="px-5 pb-5 pt-3">
              {plural(t.count, "item")} worth {whole(t.valueCents)}, {fmtPct((t.valueCents / Math.max(1, t.paidCents)) * 100)} of the {whole(t.paidCents)} paid{t.warrantySoon ? `; ${plural(t.warrantySoon, "warranty ends", "warranties end")} within 30 days` : ""}.
            </Note>
          )}
        </>
      )}
    </Card>
  );
}

/** The headline: net worth with its change since the last snapshot, then the four parts. */
function Figures({ v, className }: { v: NetWorthView; className?: string }) {
  const now = v.now;
  const last = now.lastSnapshot;
  const parts = [
    { label: "Liquid", cents: now.liquidCents, icon: <IconWallet />, href: null },
    { label: "Invested", cents: now.investedCents, icon: <IconPortfolio />, href: "/portfolio" },
    { label: "Items", cents: now.itemsCents, icon: <IconBag />, href: "#items" },
    { label: "Owed to future me", cents: now.advancesCents, icon: <IconPlans />, href: "/plans" },
  ];
  const change =
    now.changeCents !== null && last ? (
      <Pill tone={now.changeCents > 0 ? "green" : "gray"} className="tabular-nums" data-tip={`Since the ${fmtPeriod(last.period, v.today)} snapshot`}>
        {fmtCents(now.changeCents, { whole: true, sign: true })}
      </Pill>
    ) : undefined;
  return (
    <Card className={cn("overflow-hidden", className)}>
      <div className="p-5">
        <CardHeader icon={<IconWorth />} title="Net worth" right={change} />
        <Figure className="mt-4" value={whole(now.netWorthCents)} />
      </div>
      <ul className="divide-y border-t">
        {parts.map((p) => {
          const body = (
            <>
              <Tile icon={p.icon} tone="gray" />
              <span className="min-w-0 flex-1 truncate">{p.label}</span>
              <Money cents={p.cents} whole />
            </>
          );
          return <li key={p.label}>{p.href ? <Link href={p.href} className={ROW}>{body}</Link> : <div className={cn(ROW, "hover:bg-transparent")}>{body}</div>}</li>;
        })}
      </ul>
    </Card>
  );
}

function Aside({ v, advances }: { v: NetWorthView; advances: AdvanceView[] }) {
  const liquid = v.now.wallets.filter((w) => w.kind !== "meal_card" && w.cents !== 0).sort((a, b) => b.cents - a.cents);
  const total = liquid.reduce((s, w) => s + w.cents, 0);
  const top = liquid[0];
  const owed = advances.reduce((s, a) => s + a.outstandingCents, 0);
  return (
    <>
      <Figures v={v} className="hidden @4xl:block" />
      <Card className="overflow-hidden">
        <CardHeader icon={<IconWallet />} tone="gray" title="Liquid by wallet" count={liquid.length || null} className="px-5 pb-3 pt-5" />
        {liquid.length ? (
          <>
            <ul className="divide-y border-t">
              {liquid.map((w) => (
                <li key={w.id} className={ROW}>
                  <WalletMark name={w.name} kind={w.kind} />
                  <RowText title={w.name} meta={WALLET_KIND[w.kind as WalletKind]?.label} />
                  <Money cents={w.cents} />
                </li>
              ))}
            </ul>
            {top && total > 0 && <Note className="px-5 pb-5 pt-3">{`${top.name} holds ${fmtPct((top.cents / total) * 100)} of the ${whole(total)} liquid.`}</Note>}
          </>
        ) : (
          <Note className="px-5 pb-5">No liquid money recorded yet.</Note>
        )}
      </Card>
      {advances.length > 0 && (
        <Card className="overflow-hidden">
          <CardHeader icon={<IconPlans />} tone="blue" title="Owed to future me" count={advances.length} className="px-5 pb-3 pt-5" />
          <ul className="divide-y border-t">
            {advances.map((a) => (
              <li key={a.id}>
                <Link href="/plans" className={ROW}>
                  <RowText title={a.reason} meta={[`${a.installmentsPaid} of ${a.installmentsTotal} repaid`, a.next ? `next ${whole(a.next.cents)} in ${fmtPeriod(a.next.period, v.today)}` : null]} />
                  <Money cents={a.outstandingCents} />
                </Link>
              </li>
            ))}
          </ul>
          <Note className="px-5 pb-5 pt-3">{`${whole(owed)} left to repay over the next ${plural(Math.max(...advances.map((a) => a.installmentsTotal - a.installmentsPaid)), "period")}.`}</Note>
        </Card>
      )}
    </>
  );
}
