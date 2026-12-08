import Link from "next/link";
import { getDb } from "@bt/db";
import { getParam } from "@bt/db/ledger";
import { listActivity, periodSummary } from "@bt/db/read";
import { addDays } from "@bt/db/money/periods";
import { toCents } from "@bt/db/money/parse";
import { benefitYearFor, jovemExemptPct, type JovemParam } from "@bt/db/money/tax";
import type { BucketKey, Rollover, SplitLine, StreamKind, WalletKind } from "@bt/schema";
import { claudeWho } from "@/lib/claude-brief";
import { andList, fmtCents, fmtDate, fmtDay, plural, relDays, todayLisbon } from "@/lib/format";
import { BUCKET } from "@/lib/style";
import { PageShell } from "@/components/page-shell";
import { Card, CardHeader, Chips, Empty, Note, Pill, Tile } from "@/components/ui";
import { IconBag, IconCalendar, IconCheck, IconColumns, IconCoins, IconImports, IconReceipt, IconRepeat, IconSavings, IconSettings, IconSpark, IconTax, IconTrendUp, IconUsers, IconWallet, IconAlert, IconChevronRight } from "@/components/icons";
import { AddCategory, AddStream, AddWallet, BucketRow, CategoryRow, OpeningForm, SplitRuleEditor, StreamForm, WalletRow, type CategoryView, type Opt, type SplitLineView } from "@/components/settings/money-forms";
import { ClaudeAccountsForm, DaysOffForm, GuardrailsForm, HolidayForm, PeriodForm, ProjectionForm, RemoveDaysOff, SetupDone, TaxForm, WishWaitForm, YouForm } from "@/components/settings/forms";
import { BUCKET_ORDER, monthsWords, settingsView } from "./data";
import type { Metadata } from "next";

export const metadata: Metadata = { title: "Settings" };

// Settings (SPEC §8.12, §8.13): the setup checklist first (each step done or not from the
// data, then "Mark setup done"), then wallets, income streams and split rules, buckets,
// categories, the calendar, the period and payday, guardrails (app-only), the wishlist wait,
// parameters by year (on /tax/params), import profiles, tax settings, projection rates, the
// owner and the Claude account labels. Every write goes through the ledger as the owner's; every
// card closes on what its settings mean, computed from the data.

const STREAM_KIND: Record<StreamKind, string> = { salary: "Salary", meal_card: "Meal card", bonus: "Bonus", extra: "Extra" };
const ROLL_WORD: Record<Rollover, string> = { roll: "rolls over", sweep: "sweeps", reset_sweep: "sweeps and restarts" };
const eur = (c: number) => fmtCents(c, { whole: true });

export default async function SettingsPage() {
  const db = getDb();
  const today = todayLisbon();
  const v = await settingsView(db, today);
  const { s } = v;
  const [summary, claude, jovem] = await Promise.all([periodSummary(db, undefined, s, today), listActivity(db, { actor: "claude", limit: 500 }), getParam<JovemParam>(db, Number(today.slice(0, 4)), "irs_jovem")]);

  const live = v.wallets.filter((w) => !w.archivedAt);
  const walletOpts: Opt[] = live.map((w) => ({ value: String(w.id), label: w.name }));
  const incomeCats: Opt[] = v.categories.filter((c) => c.kind === "income" && !c.archivedAt).map((c) => ({ value: String(c.id), label: c.name }));
  const targets: Opt[] = [...BUCKET_ORDER.filter((k) => k !== "meal_card").map((k) => ({ value: k, label: v.buckets.find((b) => b.key === k)?.name ?? BUCKET[k].label })), ...v.goals.map((g) => ({ value: `goal:${g.id}`, label: `Goal: ${g.name}` }))];
  const bucketName = (k: string) => v.buckets.find((b) => b.key === k)?.name ?? BUCKET[k as BucketKey]?.label ?? k;
  const goalName = (id: number) => v.goals.find((g) => g.id === id)?.name ?? `goal ${id}`;
  const targetName = (t: string) => (t.startsWith("goal:") ? goalName(Number(t.slice(5))) : bucketName(t));

  // ── setup ──
  const open = v.steps.filter((x) => !x.done).length;
  const unassigned = v.openingLiquid - v.openingAssigned;

  // ── wallets ──
  const bal = (id: number) => v.balances.get(id) ?? 0;
  const liquid = live.filter((w) => w.kind !== "meal_card");
  const meals = live.filter((w) => w.kind === "meal_card");
  const archivedW = v.wallets.length - live.length;
  const walletsNote = live.length ? `${eur(liquid.reduce((t, w) => t + bal(w.id), 0))} liquid across ${plural(liquid.length, "wallet")}${meals.length ? `; ${andList(meals.map((w) => w.name))} ${meals.length === 1 ? "holds" : "hold"} ${eur(meals.reduce((t, w) => t + bal(w.id), 0))}, food only` : ""}.` : null;

  // ── income and split rules ──
  const streamLine = (st: (typeof v.streams)[number]) => {
    const wallet = v.wallets.find((w) => w.id === st.walletId)?.name ?? "no wallet";
    if (st.kind === "salary") return st.amountCents ? `${eur(st.amountCents)} net into ${wallet} on payday` : `Into ${wallet}; the net amount isn't set`;
    if (st.kind === "meal_card") return `${st.mode === "fixed_monthly" ? `${eur(st.amountCents ?? 0)} a month` : "Per worked day"} onto ${wallet}, for the ${st.loadsFor === "previous" ? "previous" : "current"} month, ${st.loadDay === "payday" || st.loadDay == null ? "on payday" : `on day ${st.loadDay}`}`;
    if (st.kind === "bonus") return `${eur(st.amountCents ?? 0)} into ${wallet} on payday in ${monthsWords(st.months ?? [])}`;
    return `Recorded when it happens, into ${wallet}${st.categoryB ? "; Category B, part to the Tax reserve" : ""}`;
  };
  const ruleLines = (streamId: number | null): SplitLineView[] => (v.rules.find((r) => r.streamId === streamId)?.lines ?? []).map((l) => ({ target: l.target, kind: l.kind, value: l.value == null ? "" : l.kind === "fixed_amount" ? (l.value / 100).toFixed(2) : String(l.value) }));
  const preview = (lines: SplitLine[], amount: number) => {
    const parts = v.previewOf(lines, amount);
    if (!parts.length) return null;
    const total = parts.reduce((t, p) => t + p.cents, 0);
    const rest = amount - total;
    return `On ${eur(amount)} this period: ${parts.map((p) => `${targetName(p.target)} ${eur(p.cents)}`).join(", ")}${rest > 0 ? `; ${eur(rest)} stays ready to assign` : ""}.`;
  };
  const splitStreams = v.streams.filter((x) => x.active && (x.kind === "salary" || x.kind === "bonus"));

  // ── buckets ──
  const sweepOf = (key: BucketKey, sweepTo: string | null) => (key === "flex" ? s.close.flexSweepTo : key === "fixed" ? s.close.fixedSweepTo : (sweepTo as BucketKey | null));
  const rolls = v.buckets.filter((b) => !b.system && b.rollover === "roll").map((b) => b.name);
  const sweeps = v.buckets.filter((b) => !b.system && b.rollover !== "roll").map((b) => `${b.name} ${ROLL_WORD[b.rollover]} into ${bucketName(sweepOf(b.key, b.sweepTo) ?? "buffer")}`);
  const bucketsNote = `At close, ${[...sweeps, rolls.length ? `${andList(rolls)} roll over` : null].filter(Boolean).join("; ")}. An overspent bucket carries the gap into the next period.`;

  // ── categories ──
  const catView = (c: (typeof v.categories)[number]): CategoryView => ({ id: c.id, name: c.name, kind: c.kind, bucketKey: (c.bucketKey as BucketKey | null) ?? null, mealCard: !!c.mealCard, efatura: c.efatura ?? null, oneOff: !!c.oneOff, archived: !!c.archivedAt, uses: v.uses.get(c.id) ?? 0 });
  const expense = v.categories.filter((c) => c.kind === "expense");
  const income = v.categories.filter((c) => c.kind === "income");
  const unused = v.categories.filter((c) => !c.archivedAt && !v.uses.get(c.id)).length;
  const onCard = expense.filter((c) => c.mealCard && !c.archivedAt).length;
  const catsNote = `${plural(expense.length - expense.filter((c) => c.archivedAt).length, "expense category", "expense categories")}, ${onCard} the meal card can pay; ${plural(income.length - income.filter((c) => c.archivedAt).length, "income category", "income categories")}.${unused ? ` ${unused} never used.` : ""}${v.archivedCats ? ` ${v.archivedCats} archived.` : ""}`;

  // ── calendar ──
  const c = v.calendar;
  const yearStart = `${c.year}-01-01`;
  const runs: { dates: string[]; kind: string; note: string | null }[] = [];
  for (const d of v.daysOff.filter((x) => x.date >= yearStart)) {
    const lastRun = runs[runs.length - 1];
    if (lastRun && lastRun.kind === d.kind && lastRun.note === d.note && addDays(lastRun.dates[lastRun.dates.length - 1]!, 1) === d.date) lastRun.dates.push(d.date);
    else runs.push({ dates: [d.date], kind: d.kind, note: d.note });
  }
  const load = c.dailyEur != null ? toCents(c.dailyEur * c.working) : null;
  const calendarNote = `${c.month} has ${plural(c.working, "working day")}: ${c.weekdays} weekdays${c.holidays.length ? `, ${plural(c.holidays.length, "holiday")} (${c.holidays.map((h) => `${h.name}, ${fmtDay(h.date)}`).join("; ")})` : ", no holiday"}${c.off ? ` and ${plural(c.off, "day")} off` : ""}.${load != null ? ` At €${c.dailyEur} a day the meal card load for it is ${fmtCents(load)}.` : ""}`;

  // ── period ──
  const periodNote = `This period runs ${fmtDate(v.period.start)} to ${fmtDate(addDays(v.period.end, -1))}; the next ${s.periodMode === "payday" ? "payday" : "period starts"} ${s.periodMode === "payday" ? "is" : "on"} ${fmtDate(v.nextPayday)}.`;

  // ── guardrails ──
  const planned = (k: BucketKey) => summary.buckets.find((b) => b.key === k)?.planned ?? 0;
  const g = s.guardrails;
  const guardNote = `Advances are capped at ${g.maxOutstandingPeriods === 1 ? "one period" : `${g.maxOutstandingPeriods} periods`} of planned money (${eur(g.maxOutstandingPeriods * planned("flex"))} against Flex, ${eur(g.maxOutstandingPeriods * planned("extras"))} against Extras this period), repaid over at most ${plural(g.maxMonths, "month")}, ${g.oneOpen ? "one open at a time" : "several open at once"}. ${v.outstanding ? `${fmtCents(v.outstanding)} is owed to future me now.` : "Nothing is owed to future me now."} Claude can't change these.`;

  // ── wishlist ──
  const w = s.wishWait;
  const wishNote = `A wish under ${eur(w.thresholdCents)} waits ${plural(w.shortDays, "day")}; from ${eur(w.thresholdCents)}, ${plural(w.longDays, "day")}.${v.waiting.length ? ` ${plural(v.waiting.length, "wish", "wishes")} ${v.waiting.length === 1 ? "is" : "are"} waiting, ${eur(v.waiting.reduce((t, x) => t + x, 0))} in all.` : ""}`;

  // ── tax ──
  const year = Number(today.slice(0, 4));
  const by = benefitYearFor(year, s.tax);
  const schedule = jovem?.value.schedule ?? [];
  const pct = jovemExemptPct(by, schedule);
  const turns36 = s.tax.birthYear ? s.tax.birthYear + 36 : null;
  const taxNote = by == null ? "Without the first year of income, the estimate counts no IRS Jovem exemption." : `${year} is IRS Jovem year ${by}${schedule.length ? ` of ${schedule.length}` : ""}: ${pct ? `${pct}% exempt` : "no exemption"}${s.tax.appliedInWithholding ? ", already applied in the withholding" : ""}.${turns36 ? ` You turn 36 in ${turns36}.` : ""} ${s.reservePct}% of each Category B income goes to the Tax reserve.`;

  // ── you ──
  const salaryNet = v.salary?.amountCents ?? 0;
  const hourCents = salaryNet && c.working ? Math.round(salaryNet / (c.working * s.hoursPerDay)) : 0;

  // ── Claude labels ──
  const accounts = s.claudeAccounts.filter(Boolean);
  const lastBy = new Map<string, string>();
  for (const a of claude) {
    const acc = claudeWho(a.client, accounts).account;
    if (acc && !lastBy.has(acc)) lastBy.set(acc, a.at);
  }
  const silent = accounts.filter((x) => !lastBy.has(x));
  const claudeNote = accounts.length === 0 ? null : silent.length === accounts.length ? `No change by Claude carries ${accounts.length === 1 ? "this label" : "these labels"} yet.` : `${accounts.filter((x) => lastBy.has(x)).map((x) => `${x} last wrote ${relDays(lastBy.get(x)!, today)}`).join("; ")}${silent.length ? `; nothing from ${silent.join(" or ")} yet` : ""}.`;

  const subtitle = [s.setupDone ? "setup done" : `setup: ${7 - open} of 7 steps`, plural(live.length, "wallet"), plural(v.streams.filter((x) => x.active).length, "income stream"), s.periodMode === "payday" ? "payday to payday" : "calendar months"].join(" · ");
  const NAV = [
    ["setup", "Setup"],
    ["wallets", "Wallets"],
    ["income", "Income"],
    ["buckets", "Buckets"],
    ["categories", "Categories"],
    ["calendar", "Calendar"],
    ["period", "Period"],
    ["guardrails", "Guardrails"],
    ["wishlist", "Wishlist"],
    ["params", "Parameters"],
    ["imports", "Imports"],
    ["tax", "Tax"],
    ["projection", "Projection"],
    ["you", "You"],
    ["claude", "Claude"],
  ] as const;

  return (
    <PageShell title="Settings" subtitle={subtitle}>
      <Chips items={NAV.map(([id, label]) => ({ href: `#${id}`, label }))} />

      <Card id="setup" className="scroll-mt-20 overflow-hidden">
        <CardHeader className="px-5 pb-3 pt-5" icon={<IconSettings />} title="Setup" count={`${7 - open} of 7`} right={s.setupDone ? <Pill tone="green">done</Pill> : undefined} />
        <ol className="divide-y border-t">
          {v.steps.map((st) => (
            <li key={st.n}>
              <Link href={st.href} className="flex items-center gap-3 px-5 py-2.5 transition-colors hover:bg-accent/50">
                {st.done ? <Tile icon={<IconCheck />} tone="green" /> : <span className="ui-tile-soft tone-gray text-[12px] tabular-nums">{st.n}</span>}
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-[13.5px]">{st.title}</span>
                  <span className="block truncate text-[12.5px] text-muted-foreground">{st.detail}</span>
                </span>
                <IconChevronRight className="size-3.5 shrink-0 text-muted-foreground/50" />
              </Link>
            </li>
          ))}
        </ol>
        {(unassigned > 0 || !v.steps[6]!.done) && v.openingLiquid > 0 && (
          <div className="border-t px-5 py-4">
            <div className="mb-3 text-[13px]">
              Give your current money a job: <span className="tabular-nums">{fmtCents(Math.max(0, unassigned))}</span> of the opening balances has none yet.
            </div>
            <OpeningForm targets={targets} />
          </div>
        )}
        <div className="flex flex-wrap items-center justify-between gap-3 border-t px-5 py-3">
          <Note>{s.setupDone ? "Setup is done: Today leads with money, not setup." : open ? `${plural(open, "step")} ${open === 1 ? "has" : "have"} no data yet. Today keeps the setup hero until setup is marked done.` : "Every step has data. Mark setup done and Today leads with money."}</Note>
          <SetupDone done={s.setupDone} open={open} />
        </div>
      </Card>

      <Card id="wallets" className="scroll-mt-20 overflow-hidden">
        <CardHeader className="px-5 pb-3 pt-5" icon={<IconWallet />} title="Wallets" count={live.length} hint={archivedW ? `${archivedW} archived` : "where the money sits"} />
        <ul className="divide-y border-t">
          {v.wallets.map((x) => (
            <WalletRow key={x.id} w={{ id: x.id, name: x.name, kind: x.kind as WalletKind, openingCents: x.openingCents, openingDate: x.openingDate, archived: !!x.archivedAt, balanceCents: bal(x.id) }} />
          ))}
        </ul>
        <div className="border-t px-5 py-4">
          <AddWallet />
        </div>
        {walletsNote && <Note className="border-t px-5 py-3">{walletsNote}</Note>}
      </Card>

      <Card id="income" className="scroll-mt-20 overflow-hidden">
        <CardHeader className="px-5 pb-3 pt-5" icon={<IconCoins />} title="Income streams" count={v.streams.filter((x) => x.active).length} hint="what comes in, and when it is expected" />
        <ul className="divide-y border-t">
          {v.streams.map((st) => (
            <li key={st.id}>
              <details className="group">
                <summary className="flex cursor-pointer list-none items-center gap-3 px-5 py-3 transition-colors hover:bg-accent/50 [&::-webkit-details-marker]:hidden">
                  <Tile icon={<IconCoins />} tone={st.active ? "green" : "gray"} />
                  <span className="min-w-0 flex-1">
                    <span className="flex items-center gap-2 text-[13.5px]">
                      {st.name}
                      <Pill tone="gray">{STREAM_KIND[st.kind]}</Pill>
                      {!st.active && <Pill tone="gray">inactive</Pill>}
                    </span>
                    <span className="block truncate text-[12.5px] text-muted-foreground">{streamLine(st)}</span>
                  </span>
                  <IconChevronRight className="size-3.5 shrink-0 text-muted-foreground/50 transition-transform group-open:rotate-90" />
                </summary>
                <div className="px-5 pb-4 pt-1">
                  <StreamForm st={{ id: st.id, name: st.name, kind: st.kind, walletId: st.walletId, categoryId: st.categoryId, amountCents: st.amountCents, months: st.months ?? [], mode: st.mode, loadsFor: st.loadsFor, loadDay: st.loadDay ?? null, categoryB: st.categoryB, active: st.active }} wallets={walletOpts} categories={incomeCats} />
                </div>
              </details>
            </li>
          ))}
        </ul>
        <div className="border-t px-5 py-4">
          <AddStream wallets={walletOpts} categories={incomeCats} />
        </div>
      </Card>

      <Card id="split" className="scroll-mt-20 p-5">
        <CardHeader className="mb-4" icon={<IconColumns />} title="Split rules" hint="how each income is divided into buckets, in order" />
        <div className="space-y-6">
          {[...splitStreams.map((st) => ({ key: String(st.id), id: st.id as number | null, title: st.name, amount: st.amountCents ?? 0 })), { key: "extras", id: null as number | null, title: "Extras and other income", amount: 10000 }].map((r) => {
            const rule = v.rules.find((x) => x.streamId === r.id);
            const note = rule ? preview(rule.lines, r.amount) : null;
            return (
              <section key={r.key} aria-label={r.title}>
                <h3 className="ui-section-label mb-2">{r.title}</h3>
                <SplitRuleEditor streamId={r.id} lines={ruleLines(r.id)} targets={targets} />
                {note ? <Note className="mt-2">{note}</Note> : !rule?.lines.length ? <Note className="mt-2">With no lines it lands in ready to assign, and Today asks where it should go.</Note> : null}
              </section>
            );
          })}
        </div>
      </Card>

      <Card id="buckets" className="scroll-mt-20 overflow-hidden">
        <CardHeader className="px-5 pb-3 pt-5" icon={<IconSavings />} title="Buckets" count={v.buckets.length} hint="what each euro is for, and what happens to the leftover at close" />
        <ul className="divide-y border-t">
          {v.buckets.map((b) => (
            <BucketRow key={b.key} b={{ key: b.key, name: b.name, rollover: b.rollover, sweepTo: sweepOf(b.key, b.sweepTo), system: b.system }} sweepOptions={v.buckets.filter((x) => !x.system).map((x) => ({ value: x.key, label: x.name }))} />
          ))}
        </ul>
        <Note className="border-t px-5 py-3">{bucketsNote}</Note>
      </Card>

      <Card id="categories" className="scroll-mt-20 overflow-hidden">
        <CardHeader className="px-5 pb-3 pt-5" icon={<IconReceipt />} title="Categories" count={v.categories.length - v.archivedCats} hint="bucket, meal card and e-fatura sector" />
        <div className="ui-group-row">Expense</div>
        <ul className="divide-y">
          {expense.map((x) => (
            <CategoryRow key={x.id} c={catView(x)} />
          ))}
        </ul>
        <div className="ui-group-row">Income</div>
        <ul className="divide-y">
          {income.map((x) => (
            <CategoryRow key={x.id} c={catView(x)} />
          ))}
        </ul>
        <div className="border-t px-5 py-4">
          <AddCategory />
        </div>
        <Note className="border-t px-5 py-3">{catsNote}</Note>
      </Card>

      <Card id="calendar" className="scroll-mt-20 p-5">
        <CardHeader className="mb-4" icon={<IconCalendar />} title="Calendar" hint="working days drive the meal card load" />
        <div className="grid grid-cols-[minmax(0,1fr)] gap-6 lg:grid-cols-[16rem_minmax(0,1fr)]">
          <div>
            <h3 className="ui-section-label mb-2">Observed holidays besides the national ones</h3>
            <HolidayForm carnaval={s.holidays.carnaval} municipal={s.holidays.municipal} carnavalDay={c.carnaval ? fmtDay(c.carnaval) : null} municipalDay={c.municipal ? { name: c.municipal.name, day: fmtDay(c.municipal.date) } : null} />
          </div>
          <div>
            <h3 className="ui-section-label mb-2">Days off in {c.year}</h3>
            {runs.length ? (
              <ul className="ui-row-card mb-3 divide-y overflow-hidden">
                {runs.map((r) => {
                  const label = r.dates.length === 1 ? fmtDate(r.dates[0]!) : `${fmtDay(r.dates[0]!)} to ${fmtDay(r.dates[r.dates.length - 1]!)}`;
                  return (
                    <li key={r.dates[0]} className="flex items-center gap-3 px-3 py-2 text-[13px]">
                      <span className="min-w-0 flex-1 truncate">
                        {label}
                        {r.note && <span className="text-muted-foreground"> · {r.note}</span>}
                      </span>
                      <Pill tone="gray">{r.kind}</Pill>
                      <RemoveDaysOff dates={r.dates} label={label} />
                    </li>
                  );
                })}
              </ul>
            ) : (
              <p className="ui-empty mb-3">No days off this year.</p>
            )}
            <DaysOffForm today={today} />
          </div>
        </div>
        <Note className="mt-4 border-t pt-3">{calendarNote}</Note>
      </Card>

      <div className="grid grid-cols-[minmax(0,1fr)] items-start gap-5 lg:grid-cols-2">
        <Card id="period" className="scroll-mt-20 p-5">
          <CardHeader className="mb-4" icon={<IconRepeat />} title="Period and payday" />
          <PeriodForm periodMode={s.periodMode} paydayDay={String(s.payday.day)} />
          <Note className="mt-4 border-t pt-3">{periodNote}</Note>
        </Card>

        <Card id="guardrails" className="scroll-mt-20 p-5">
          <CardHeader className="mb-4" icon={<IconAlert />} title="Advance guardrails" hint="only here, never by Claude" />
          <GuardrailsForm maxOutstandingPeriods={g.maxOutstandingPeriods} maxMonths={g.maxMonths} oneOpen={g.oneOpen} />
          <Note className="mt-4 border-t pt-3">{guardNote}</Note>
        </Card>

        <Card id="wishlist" className="scroll-mt-20 p-5">
          <CardHeader className="mb-4" icon={<IconBag />} title="Wishlist waiting periods" />
          <WishWaitForm thresholdCents={w.thresholdCents} shortDays={w.shortDays} longDays={w.longDays} />
          <Note className="mt-4 border-t pt-3">{wishNote}</Note>
        </Card>

        <Card id="params" className="scroll-mt-20 p-5">
          <CardHeader
            className="mb-4"
            icon={<IconTax />}
            title="Parameters by year"
            right={
              <Link href={`/tax/params?year=${year}`} className="ui-btn">
                Open
              </Link>
            }
          />
          <p className="text-[13px] leading-relaxed text-muted-foreground">The meal card&apos;s daily limit, IAS, brackets, deduction caps and the IRS calendar, one row per year with its source.</p>
          <Note className="mt-4 border-t pt-3">
            {v.params.years.length ? `${plural(v.params.count, "value")} for ${andList(v.params.years.map(String))}${v.params.unverified ? `, ${v.params.unverified} unverified` : ", all verified"}. The last year checked is ${s.paramsCheckedYear}${s.paramsCheckedYear < year ? `: ${year} still uses the latest earlier values` : ""}.` : "No parameters yet."}
          </Note>
        </Card>

        <Card id="imports" className="scroll-mt-20 overflow-hidden">
          <CardHeader
            className="px-5 pb-3 pt-5"
            icon={<IconImports />}
            title="Import profiles"
            count={v.profiles.length || null}
            right={
              <Link href="/imports/wizard" className="ui-btn">
                Map a statement
              </Link>
            }
          />
          {v.profiles.length ? (
            <ul className="divide-y border-t">
              {v.profiles.map((p) => (
                <li key={p.id} className="flex items-center gap-3 px-5 py-2.5 text-[13px]">
                  <span className="min-w-0 flex-1 truncate">{p.name}</span>
                  <span className="text-[12.5px] text-muted-foreground">{v.wallets.find((x) => x.id === p.walletId)?.name ?? "any wallet"}</span>
                  <Pill tone="gray">{p.format}</Pill>
                </li>
              ))}
            </ul>
          ) : (
            <Empty className="mx-5 mb-5" icon={<IconImports />} tone="gray" title="No saved profiles yet">
              The import wizard saves one per wallet the first time it maps a statement.
            </Empty>
          )}
        </Card>

        <Card id="projection" className="scroll-mt-20 p-5">
          <CardHeader className="mb-4" icon={<IconTrendUp />} title="Projection rates" hint="potential capital, on Net worth" />
          <ProjectionForm rates={s.projectionRates} />
          <Note className="mt-4 border-t pt-3">The projection compounds the monthly contributions at {andList(s.projectionRates.map((r) => `${r}%`))} a year. What-if, not advice.</Note>
        </Card>

        <Card id="you" className="scroll-mt-20 p-5">
          <CardHeader className="mb-4" icon={<IconUsers />} title="You" />
          <YouForm ownerName={s.ownerName} hoursPerDay={s.hoursPerDay} />
          {hourCents > 0 && <Note className="mt-4 border-t pt-3">{`At ${fmtCents(salaryNet)} net over ${c.month}'s ${c.working} working days of ${s.hoursPerDay} hours, an hour of work is ${fmtCents(hourCents)}.`}</Note>}
        </Card>
      </div>

      <Card id="tax" className="scroll-mt-20 p-5">
        <CardHeader className="mb-4" icon={<IconTax />} title="Tax" hint="IRS Jovem and the Category B reserve" />
        <TaxForm v={{ ...s.tax, grossBaseCents: s.tax.grossBaseCents ?? null, reservePct: s.reservePct }} />
        <Note className="mt-4 border-t pt-3">{taxNote}</Note>
      </Card>

      <Card id="claude" className="scroll-mt-20 p-5">
        <CardHeader className="mb-4" icon={<IconSpark />} tone="violet" title="Claude accounts" hint="the labels that tell the subscriptions apart" />
        <ClaudeAccountsForm labels={s.claudeAccounts} />
        <Note className="mt-4 border-t pt-3">
          Put the same label in BUDGET_ACCOUNT in each Claude config (see{" "}
          <Link href="/claude" className="underline underline-offset-2 hover:text-foreground">
            Connect Claude
          </Link>
          ), and every change shows which account made it.{claudeNote && ` ${claudeNote}`}
        </Note>
      </Card>
    </PageShell>
  );
}

