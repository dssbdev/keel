import Link from "next/link";
import { and, eq, gte, lt } from "drizzle-orm";
import { getDb, schema } from "@bt/db";
import { SYSTEM_CATEGORIES } from "@bt/schema";
import { taxYearView, type TaxYearView } from "@bt/db/read-tax";
import { PageShell } from "@/components/page-shell";
import { Card, CardHeader, Empty, Figure, Hero, KV, MeasureList, Meter, Money, MoreLink, Note, Pill, Split, Stat, StatStrip, TD, TH, Tabs, type MeasureItem } from "@/components/ui";
import { IconCalendar, IconCoins, IconPencil, IconPlus, IconPortfolio, IconReceipt, IconSavings, IconSettings, IconTax, IconTrendDown, IconTrendUp } from "@/components/icons";
import { GrossBaseForm, PayslipForm, type PayslipDefaults, type SalaryOption } from "@/components/tax/payslip-form";
import { andList, fmtCents, fmtDay, fmtDayYear, fmtPct, fmtPeriod, plural, relDays, todayLisbon } from "@/lib/format";
import { SECTOR } from "@/lib/style";
import { cn } from "@/lib/utils";
import type { Metadata } from "next";

export const metadata: Metadata = { title: "Tax year" };

// Tax year (SPEC §6, §8.9), on the Reports measure bars: the stat strip (IRS Jovem, withheld,
// deductions, the settlement range), the deduction meters against their caps, the estimate's
// arithmetic, the payslips; beside them the IRS calendar, the Category B reserve and gains.
// Every number comes from taxYearView (the same answer Claude gets from get_tax_year); the
// page ends with the fixed line "An estimate, not a tax return."

const w = (c: number) => fmtCents(c, { whole: true });
const pad = (n: number) => String(n).padStart(2, "0");

/** The settlement as a range: "€120–€180" for a refund or a payment, "−€20 to +€40" across zero. */
function rangeText(e: NonNullable<TaxYearView["estimate"]>): { value: string; suffix: string } {
  const one = e.low === e.high;
  if (e.low >= 0) return { value: one ? w(e.mid) : `${w(e.low)}–${w(e.high)}`, suffix: e.mid === 0 ? "even" : "refund" };
  if (e.high <= 0) return { value: one ? w(-e.mid) : `${w(-e.high)}–${w(-e.low)}`, suffix: "to pay" };
  return { value: `${fmtCents(e.low, { whole: true, sign: true })} to ${fmtCents(e.high, { whole: true, sign: true })}`, suffix: "about even" };
}

/** The deduction meters: each general sector against its own cap, then the VAT sectors' one cap. */
function meterItems(v: TaxYearView): { general: MeasureItem[]; vat: MeasureItem[] } {
  const d = v.deductions;
  const pct = (raw: number, cap: number) => (cap > 0 ? Math.min(100, (raw / cap) * 100) : 0);
  const general = d.general.map((m) => ({
    key: m.sector,
    label: SECTOR[m.sector].label,
    value: (
      <>
        <Money cents={m.deductionCents} /> <span className="text-muted-foreground">of {w(m.capCents)}</span>
      </>
    ),
    pct: pct(m.rawCents, m.capCents),
    target: 100,
    state: m.capCents > 0 && m.rawCents >= m.capCents ? ("full" as const) : undefined,
    tip: `${fmtCents(m.spentCents)} spent · ${m.ratePct}% · ${plural(m.invoices, "invoice")}${m.rawCents > m.capCents ? ` · ${fmtCents(m.rawCents)} before the cap` : ""}`,
  }));
  const t = d.vatTotal;
  const vat: MeasureItem[] = [
    {
      key: "vat",
      label: "All VAT sectors",
      value: (
        <>
          <Money cents={t.deductionCents} /> <span className="text-muted-foreground">of {w(t.capCents)}</span>
        </>
      ),
      pct: pct(t.rawCents, t.capCents),
      target: 100,
      state: t.capCents > 0 && t.rawCents >= t.capCents ? ("full" as const) : undefined,
      tip: `${plural(t.invoices, "invoice")}${t.rawCents > t.capCents ? ` · ${fmtCents(t.rawCents)} before the cap` : ""}`,
    },
    ...d.vat
      .filter((m) => m.invoices > 0)
      .map((m) => ({ key: m.sector, label: SECTOR[m.sector].label.replace(" (VAT)", ""), value: <Money cents={m.rawCents} />, pct: pct(m.rawCents, m.capCents), tip: `${fmtCents(m.spentCents)} spent · ${m.ratePct}% of the VAT · ${plural(m.invoices, "invoice")}${m.assumedVat ? ` · ${m.assumedVat} at the usual rate` : ""}${m.missingVat ? ` · ${m.missingVat} without a VAT rate, left out` : ""}` })),
  ];
  return { general, vat };
}

/** The month a new payslip most likely is: the latest paid month without one. */
function nextPayslipMonth(v: TaxYearView): string {
  const have = new Set(v.payslips.map((p) => p.month));
  for (let m = v.income.monthsPaid; m >= 1; m--) if (!have.has(`${v.year}-${pad(m)}`)) return `${v.year}-${pad(m)}`;
  const last = v.payslips[v.payslips.length - 1]?.month;
  const n = last ? Math.min(12, Number(last.slice(5, 7)) + 1) : 1;
  return `${v.year}-${pad(n)}`;
}

async function salaryOptions(year: number): Promise<SalaryOption[]> {
  const db = getDb();
  const { txn, posting, category } = schema;
  const rows = await db
    .select({ id: txn.id, date: txn.date, cents: posting.amountCents, payee: txn.payee, cat: category.name })
    .from(txn)
    .innerJoin(posting, eq(posting.txnId, txn.id))
    .innerJoin(category, eq(posting.categoryId, category.id))
    .where(and(eq(txn.status, "posted"), eq(txn.kind, "income"), gte(txn.date, `${year}-01-01`), lt(txn.date, `${year + 1}-01-01`)));
  const out = new Map<number, SalaryOption>();
  for (const r of rows.filter((x) => x.cat === SYSTEM_CATEGORIES.salary)) {
    const o = out.get(r.id) ?? { id: r.id, date: r.date, cents: 0, payee: r.payee };
    o.cents += r.cents;
    out.set(r.id, o);
  }
  return [...out.values()].sort((a, b) => (a.date < b.date ? 1 : -1));
}

export default async function TaxPage({ searchParams }: { searchParams: Promise<{ year?: string; payslip?: string }> }) {
  const sp = await searchParams;
  const today = todayLisbon();
  const thisYear = Number(today.slice(0, 4));
  const asked = Number(sp.year);
  const year = Number.isInteger(asked) && asked > 1990 && asked < 2200 ? asked : thisYear;
  const [v, salaries] = await Promise.all([taxYearView(getDb(), year), salaryOptions(year)]);
  const j = v.jovem;
  const e = v.estimate;
  const d = v.deductions;
  const range = e ? rangeText(e) : null;
  const { general, vat } = meterItems(v);

  const years = [...new Set([thisYear - 1, thisYear, year])].sort();
  const editing = sp.payslip ? v.payslips.find((p) => p.month === sp.payslip) : undefined;
  const defaults: Partial<PayslipDefaults> & { month: string } = editing ?? { month: nextPayslipMonth(v) };
  const fileItem = v.calendar.find((c) => c.key === "file");
  const nextDate = v.calendar.find((c) => c.to >= today);
  const unverifiedDates = v.calendar.filter((c) => !c.verified).length;
  const fullSectors = [...d.general.filter((m) => m.capCents > 0 && m.rawCents >= m.capCents).map((m) => SECTOR[m.sector].label), ...(d.vatTotal.capCents > 0 && d.vatTotal.rawCents >= d.vatTotal.capCents ? ["the VAT cap"] : [])];
  const noCaps = d.vatTotal.capCents === 0 && d.general.every((m) => m.capCents === 0);
  const totals = v.payslips.reduce((t, p) => ({ gross: t.gross + p.grossCents, irs: t.irs + p.irsWithheldCents, ss: t.ss + p.ssWithheldCents, net: t.net + p.netCents }), { gross: 0, irs: 0, ss: 0, net: 0 });
  const r = v.reserve;
  const g = v.gains;

  const subtitle = [`${year} income`, j.benefitYear && j.pct ? `IRS Jovem year ${j.benefitYear} of ${j.benefitYears}` : null, fileItem ? `filing ${fileItem.from ? `${fmtDay(fileItem.from)} – ` : "by "}${fmtDayYear(fileItem.to)}` : null].filter(Boolean).join(" · ");

  return (
    <PageShell
      title="Tax year"
      subtitle={subtitle}
      actions={
        <>
          <Tabs items={years.map((y) => ({ href: `/tax?year=${y}`, label: String(y), active: y === year }))} />
          <Link href={`/tax/params?year=${year}`} className="ui-btn">
            <IconSettings className="size-3.5" />
            Parameters
            {v.unverified.length > 0 && <span className="ui-count tone-blue">{v.unverified.length}</span>}
          </Link>
        </>
      }
    >
      {v.paramsCheck.needed ? (
        <Hero
          tone="blue"
          icon={<IconCalendar />}
          title={`${v.paramsCheck.currentYear}'s tax values aren't checked yet`}
          actions={
            <Link href={`/tax/params?year=${v.paramsCheck.currentYear}`} className="ui-btn-primary">
              Check the values
            </Link>
          }
        >
          {`The values last checked are ${v.paramsCheck.checkedYear}'s; they stay in place until you check ${v.paramsCheck.currentYear}'s.`}
        </Hero>
      ) : j.warnings.length > 0 ? (
        <Hero tone="amber" icon={<IconTax />} title={j.warnings[0]}>
          {j.warnings[1]}
        </Hero>
      ) : null}

      <StatStrip>
        <Stat icon={<IconTax />} tone={j.pct > 0 ? "green" : "gray"} label="IRS Jovem" value={j.benefitYear && j.pct ? `Year ${j.benefitYear}` : "None"} suffix={j.pct > 0 ? `${j.pct}% exempt` : j.benefitYear == null ? "not set" : "no exemption"} badge={j.warnings.length ? <Pill tone="amber">{j.benefitYear === j.benefitYears ? "last year" : "ends"}</Pill> : null} />
        <Stat icon={<IconReceipt />} tone={v.withheldToDate.basis === "estimate" ? "blue" : undefined} label="Withheld to date" value={<Money cents={v.withheldToDate.cents} whole />} suffix={v.withheldToDate.basis === "payslips" ? `from ${plural(v.withheldToDate.months, "payslip")}` : v.withheldToDate.basis === "estimate" ? "14 × base" : "no payslips"} badge={v.withheldToDate.basis === "estimate" ? <Pill tone="blue">estimate</Pill> : null} />
        <Stat icon={<IconCoins />} label="Deductions to date" value={<Money cents={d.totalCents} whole />} suffix={plural(d.invoices, "invoice")} />
        <Stat icon={e && e.mid < 0 ? <IconTrendDown /> : <IconTrendUp />} tone={!e ? "gray" : range!.suffix === "refund" ? "green" : range!.suffix === "to pay" ? "amber" : "blue"} label="Estimated settlement" value={range ? range.value : "—"} suffix={range ? `${range.suffix}, May–Aug ${year + 1}` : v.income.basis === "none" ? "needs a payslip" : "not estimated"} />
      </StatStrip>

      <Split
        aside={
          <>
            <Card className="p-5">
              <CardHeader icon={<IconCalendar />} tone="blue" title="IRS calendar" hint={`${year} income`} className="mb-4" />
              {v.calendar.length ? (
                <ul className="space-y-3">
                  {v.calendar.map((c) => (
                    <li key={c.key} className="flex items-start gap-3">
                      <span className="min-w-0 flex-1">
                        <span className="block text-[13.5px] leading-5">{c.label}</span>
                        <span className="block text-[12.5px] tabular-nums text-muted-foreground" data-tip={relDays(c.to, today)}>
                          {c.from ? `${fmtDay(c.from)} – ${fmtDay(c.to)}` : `by ${fmtDay(c.to)}`}
                        </span>
                      </span>
                      {!c.verified ? <Pill tone="blue">unverified</Pill> : c.to < today ? <Pill tone="gray">past</Pill> : null}
                    </li>
                  ))}
                  {e && (
                    <li className="flex items-start gap-3">
                      <span className="min-w-0 flex-1">
                        <span className="block text-[13.5px] leading-5">{e.mid < 0 ? "The payment" : "The refund"}</span>
                        <span className="block text-[12.5px] tabular-nums text-muted-foreground">{`${fmtDay(e.window.from)} – ${fmtDay(e.window.to)}`}</span>
                      </span>
                      <Pill tone="blue">estimate</Pill>
                    </li>
                  )}
                </ul>
              ) : (
                <Empty icon={<IconCalendar />} tone="gray" title={`No IRS calendar for ${year} in the parameters.`} />
              )}
              {nextDate && (
                <Note>
                  {`Next: ${nextDate.label.charAt(0).toLowerCase()}${nextDate.label.slice(1)} ${nextDate.from && nextDate.from > today ? `from ${fmtDay(nextDate.from)}, ${relDays(nextDate.from, today)}` : `by ${fmtDay(nextDate.to)}, ${relDays(nextDate.to, today)}`}${unverifiedDates ? `; ${unverifiedDates === v.calendar.length ? "the dates are" : unverifiedDates === 1 ? "1 date is" : `${unverifiedDates} dates are`} unverified.` : "."}`}
                </Note>
              )}
            </Card>

            <Card className="p-5">
              <CardHeader icon={<IconSavings />} tone="green" title="Category B reserve" hint="set aside, not a tax calculation" right={r.goalId ? <MoreLink href={`/plans?goal=${r.goalId}`}>Goal</MoreLink> : null} className="mb-4" />
              {r.categoryBCents <= 0 && r.goalId == null ? (
                <Empty icon={<IconSavings />} tone="gray" title={`No Category B income in ${year}.`} />
              ) : (
                <>
                  <Figure value={<Money cents={r.savedCents} whole />} suffix={r.expectedCents > 0 ? `of ${w(r.expectedCents)} (${r.pct}%)` : "in the Tax reserve"} />
                  {r.expectedCents > 0 && <Meter value={(r.savedCents / r.expectedCents) * 100} className="mt-3 h-2" />}
                  <div className="mt-4 space-y-0.5">
                    <KV label={`Category B income, ${year}`}>
                      <Money cents={r.categoryBCents} />
                    </KV>
                    <KV label={`${r.pct}% of it`}>
                      <Money cents={r.expectedCents} />
                    </KV>
                  </div>
                  <Note>{r.expectedCents <= 0 ? `The Tax reserve holds ${w(r.savedCents)}; no Category B income in ${year} yet.` : r.savedCents >= r.expectedCents ? `The Tax reserve holds ${w(r.savedCents)}, at least ${r.pct}% of this year's ${w(r.categoryBCents)}.` : `The Tax reserve is ${w(r.expectedCents - r.savedCents)} short of ${r.pct}% of this year's ${w(r.categoryBCents)}.`}</Note>
                </>
              )}
            </Card>

            <Card className="p-5">
              <CardHeader icon={<IconPortfolio />} tone="gray" title="Gains" hint={g.dormant ? "dormant" : `${year}, FIFO`} className="mb-4" />
              {g.dormant ? (
                <Empty icon={<IconPortfolio />} tone="gray" title={g.hasBroker ? "No trades recorded yet." : "No broker yet: no realised gains."} />
              ) : g.error ? (
                <Empty icon={<IconPortfolio />} tone="amber" title="The trades don't add up.">
                  {g.error}
                </Empty>
              ) : (
                <>
                  <div className="space-y-0.5">
                    <KV label="Realised">
                      <Money cents={g.realisedCents} />
                    </KV>
                    {g.longHoldingExclusion && (
                      <KV label="Long-holding exclusion">{g.exclusionRates ? <Money cents={-g.excludedCents} /> : <span className="text-muted-foreground">on, no rates</span>}</KV>
                    )}
                    <KV label={g.ratePct != null ? `Estimated tax at ${g.ratePct}%` : "Estimated tax"}>
                      <Money cents={g.taxCents} />
                    </KV>
                  </div>
                  <Note>{g.sales ? `${plural(g.sales, "sale")} in ${year}${g.longHoldingExclusion ? "" : "; the long-holding exclusion is off"}.` : `No sales in ${year}.`}</Note>
                </>
              )}
            </Card>
          </>
        }
      >
        <Card className="p-5">
          <CardHeader icon={<IconCoins />} title="Deductions" count={d.invoices} hint={`e-fatura, ${year}`} className="mb-5" />
          {noCaps ? (
            <Empty icon={<IconCoins />} tone="gray" title={`No deduction caps for ${year} in the parameters.`}>
              <Link href={`/tax/params?year=${year}`} className="ui-link">
                Parameters
              </Link>
            </Empty>
          ) : (
            <>
              <MeasureList items={general} />
              <div className="mb-4 mt-6 flex items-baseline gap-2">
                <h3 className="text-[13.5px] font-medium">VAT refund</h3>
                <span className="text-[12.5px] text-muted-foreground">{`one ${w(d.vatTotal.capCents)} cap for every sector`}</span>
              </div>
              <MeasureList items={vat} />
            </>
          )}
          <Note>
            {d.invoices === 0
              ? `No invoices with your NIF on them in ${year} yet.`
              : `${w(d.totalCents)} off the tax from ${plural(d.invoices, "invoice")}${fullSectors.length ? `; ${andList(fullSectors)} ${fullSectors.length === 1 ? "is" : "are"} full` : ""}${d.assumedVat ? `; ${d.assumedVat} VAT ${d.assumedVat === 1 ? "invoice counts" : "invoices count"} at the usual rate` : ""}${d.missingVat ? `; ${plural(d.missingVat, "invoice")} without a VAT rate left out` : ""}.`}
          </Note>
        </Card>

        <Card className="p-5">
          <CardHeader icon={<IconTax />} title="The estimate" hint={`${year} income, Category A`} className="mb-4" />
          {e ? (
            <>
              <div className="space-y-0.5">
                <KV label="Gross income">
                  <Money cents={v.income.grossACents} />
                </KV>
                <KV label={e.lessIs === "ss" ? "Social Security" : "Specific deduction"}>
                  <Money cents={-e.lessCents} />
                </KV>
                {e.exemptCents > 0 && (
                  <KV label={`IRS Jovem, ${j.pct}% exempt`}>
                    <Money cents={-e.exemptCents} />
                  </KV>
                )}
                <KV label="Taxable income">
                  <Money cents={e.taxableCents} />
                </KV>
                <KV label={`Tax at the average rate (${fmtPct(e.avgRatePct, { digits: 1 })})`}>
                  <Money cents={e.taxCents} />
                </KV>
                <KV label="e-fatura deductions">
                  <Money cents={-e.deductionsCents} />
                </KV>
                <KV label="Owed for the year">
                  <Money cents={e.owedCents} />
                </KV>
                <KV label={v.income.basis === "base" ? "Withheld for the year (estimated)" : "Withheld for the year"}>
                  <Money cents={e.withheldYearCents} />
                </KV>
                <KV label="Settlement" className="font-medium">
                  <span className="tabular-nums">
                    {range!.value} <span className="font-normal text-muted-foreground">{range!.suffix}</span>
                  </span>
                </KV>
              </div>
              <ul className="mt-4 space-y-1 text-[12.5px] leading-[18px] text-muted-foreground">
                {e.notes.map((n) => (
                  <li key={n}>{n}</li>
                ))}
              </ul>
            </>
          ) : (
            <Empty icon={<IconTax />} tone="blue" title={v.estimateMissing ?? "No estimate yet."}>
              {v.income.basis === "none" && <GrossBaseForm year={year} cents={v.income.baseCents} />}
            </Empty>
          )}
        </Card>

        <Card>
          <CardHeader
            icon={<IconReceipt />}
            title="Payslips"
            count={v.payslips.length}
            hint={v.withheldToDate.basis === "payslips" ? null : v.withheldToDate.sentence}
            right={
              editing ? (
                <Link href={`/tax?year=${year}#payslip-form`} className="ui-btn" scroll={false}>
                  <IconPlus className="size-3.5" />
                  New
                </Link>
              ) : null
            }
            className="px-5 pb-3 pt-5"
          />
          {v.payslips.length > 0 && (
            <div className="overflow-x-auto">
              <table className="w-full min-w-[640px] text-[13px]">
                <thead>
                  <tr className="border-y border-border">
                    <th className={TH}>Month</th>
                    <th className={cn(TH, "text-right")}>Gross</th>
                    <th className={cn(TH, "text-right")}>IRS</th>
                    <th className={cn(TH, "text-right")}>Social Security</th>
                    <th className={cn(TH, "text-right")}>Net</th>
                    <th className={TH}>
                      <span className="sr-only">Edit</span>
                    </th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-border">
                  {v.payslips.map((p) => (
                    <tr key={p.id} className={cn("transition-colors hover:bg-accent/50", editing?.id === p.id && "bg-accent/50")}>
                      <td className={TD}>
                        <span className="block leading-5">{fmtPeriod(p.month, today)}</span>
                        <span className="block text-[12.5px] text-muted-foreground" data-tip={[`Base ${fmtCents(p.grossBaseCents)}`, p.duodecimosCents ? `duodécimos ${fmtCents(p.duodecimosCents)}` : null, p.mealTaxableCents ? `taxable meal card ${fmtCents(p.mealTaxableCents)}` : null, p.mealExemptCents ? `exempt meal card ${fmtCents(p.mealExemptCents)}` : null, p.bonusCents ? `bonus ${fmtCents(p.bonusCents)}` : null].filter(Boolean).join(" · ")}>
                          {[p.payDate ? `paid ${fmtDay(p.payDate)}` : p.paid ? "paid" : "not paid yet", p.bonusCents ? "bonus" : null, p.txnId ? "linked" : null, p.note].filter(Boolean).join(" · ")}
                        </span>
                      </td>
                      <td className={cn(TD, "text-right")}>
                        <Money cents={p.grossCents} />
                      </td>
                      <td className={cn(TD, "text-right")}>
                        <Money cents={p.irsWithheldCents} />
                      </td>
                      <td className={cn(TD, "text-right")}>
                        <Money cents={p.ssWithheldCents} />
                      </td>
                      <td className={cn(TD, "text-right")}>
                        <Money cents={p.netCents} />
                      </td>
                      <td className={cn(TD, "w-10 text-right")}>
                        <Link href={`/tax?year=${year}&payslip=${p.month}#payslip-form`} scroll={false} className="ui-icon-btn" aria-label={`Edit the ${fmtPeriod(p.month, today)} payslip`} data-tip="Edit">
                          <IconPencil className="size-3.5" />
                        </Link>
                      </td>
                    </tr>
                  ))}
                </tbody>
                {v.payslips.length > 1 && (
                  <tfoot>
                    <tr className="border-t border-border text-muted-foreground">
                      <td className={TD}>{`${v.payslips.length} payslips`}</td>
                      <td className={cn(TD, "text-right")}>
                        <Money cents={totals.gross} />
                      </td>
                      <td className={cn(TD, "text-right")}>
                        <Money cents={totals.irs} />
                      </td>
                      <td className={cn(TD, "text-right")}>
                        <Money cents={totals.ss} />
                      </td>
                      <td className={cn(TD, "text-right")}>
                        <Money cents={totals.net} />
                      </td>
                      <td className={TD} />
                    </tr>
                  </tfoot>
                )}
              </table>
            </div>
          )}
          <div className={cn("p-5", v.payslips.length > 0 && "border-t border-border")}>
            <h3 className="mb-3 text-[13.5px] font-medium">{editing ? `Edit the ${fmtPeriod(editing.month, today)} payslip` : "Add a payslip"}</h3>
            <PayslipForm key={editing?.month ?? "new"} defaults={defaults} editing={!!editing} salaries={salaries} year={year} />
          </div>
        </Card>
      </Split>

      <p className="pb-2 pt-1 text-center text-[12.5px] text-muted-foreground">{v.label}</p>
    </PageShell>
  );
}
