import { and, eq, isNull, sql } from "drizzle-orm";
import { schema, type Db } from "@bt/db";
import { goalsWithProgress, listBuckets, listCategories, listStreams, listWallets, walletBalances } from "@bt/db/read";
import { billsDueCents } from "@bt/db/totals";
import { advancesOutstanding, currentPeriod, getParam, getSettings, periodSettings } from "@bt/db/ledger";
import { evaluateSplit } from "@bt/db/money/split";
import { daysInMonth, holidaysOf, isWorkingDay, workingDaysInMonth } from "@bt/db/money/holidays";
import { nextPeriod } from "@bt/db/money/periods";
import type { BucketKey, SplitLine } from "@bt/schema";
import { fmtCents } from "@/lib/format";

// The Settings page's reads: everything it shows, gathered once. Setup steps (SPEC §8.13)
// are computed from the data, never stored: a step is done when its data exists.

export type SetupStep = { n: number; title: string; done: boolean; detail: string; href: string };

const MONTH = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const MONTH_LONG = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
const eur = (c: number) => fmtCents(c, { whole: true });
const weekend = (d: string) => [0, 6].includes(new Date(`${d}T12:00:00Z`).getUTCDay());

/** "Feb, May, Aug and Nov". */
export const monthsWords = (ms: number[]) => {
  const names = ms.map((m) => MONTH[m - 1]!);
  return names.length <= 1 ? (names[0] ?? "") : `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`;
};

export async function settingsView(db: Db, today: string) {
  const s = await getSettings(db);
  const ps = periodSettings(s);
  const [wallets, balances, streams, rules, buckets, categories, goals, daysOff, profiles, params, opening, billCount, waiting, posted] = await Promise.all([
    listWallets(db, { archived: true }),
    walletBalances(db),
    listStreams(db),
    db.select().from(schema.splitRule),
    listBuckets(db),
    listCategories(db, { archived: true }),
    goalsWithProgress(db, { status: "active" }, today, s),
    db.select().from(schema.dayOff).orderBy(schema.dayOff.date),
    db.select().from(schema.importProfile),
    db.select({ year: schema.param.year, verified: schema.param.verified }).from(schema.param),
    db.select({ cents: sql<number>`coalesce(sum(${schema.allocation.amountCents}), 0)`, n: sql<number>`count(*)` }).from(schema.allocation).where(and(eq(schema.allocation.source, "opening"), isNull(schema.allocation.voidedAt))),
    db.select({ n: sql<number>`count(*)` }).from(schema.bill).where(isNull(schema.bill.cancelledOn)),
    db.select({ price: schema.wish.priceCents }).from(schema.wish).where(eq(schema.wish.status, "waiting")),
    db.select({ categoryId: schema.posting.categoryId, n: sql<number>`count(*)` }).from(schema.posting).groupBy(schema.posting.categoryId),
  ]);
  const period = await currentPeriod(db, s, today);
  const live = wallets.filter((w) => !w.archivedAt);
  const salary = streams.find((x) => x.kind === "salary" && x.active);
  const meal = streams.find((x) => x.kind === "meal_card" && x.active);
  const bonus = streams.find((x) => x.kind === "bonus" && x.active);
  const salaryRule = salary ? rules.find((r) => r.streamId === salary.id) : undefined;
  const openingLiquid = live.filter((w) => w.kind !== "meal_card").reduce((t, w) => t + w.openingCents, 0);
  const openingAssigned = Number(opening[0]?.cents ?? 0);
  const hasOpening = live.some((w) => w.openingDate || w.openingCents);
  const custom = (salaryRule?.lines ?? []).some((l) => l.kind !== "bills_due" && l.kind !== "remainder");
  const due = await billsDueCents(db, period);
  const bills = Number(billCount[0]?.n ?? 0);

  // ── the calendar: this month's working days ──
  const y = Number(today.slice(0, 4));
  const m = Number(today.slice(5, 7));
  const prefix = today.slice(0, 8);
  let weekdays = 0;
  for (let d = 1; d <= daysInMonth(y, m); d++) if (!weekend(`${prefix}${String(d).padStart(2, "0")}`)) weekdays++;
  const holidays = [...holidaysOf(y, s.holidays)].filter(([d]) => d.startsWith(prefix) && !weekend(d)).map(([date, name]) => ({ date, name }));
  const off = daysOff.filter((d) => d.date.startsWith(prefix) && isWorkingDay(d.date, s.holidays)).length;
  const working = workingDaysInMonth(y, m, s.holidays, new Set(daysOff.map((d) => d.date)));
  const daily = await getParam<number>(db, y, "meal_card_daily_card_eur");
  const carnaval = [...holidaysOf(y, { carnaval: true, municipal: false })].find(([, n]) => /carnaval/i.test(n))?.[0] ?? null;

  // ── what a split rule gives on an amount this period (bills due, goal needs as they are now) ──
  const goalNeeds = goals.filter((g) => g.targetDate && g.monthlyNeedCents > 0).map((g) => ({ goalId: g.id, cents: g.monthlyNeedCents }));
  const previewOf = (lines: SplitLine[], amount: number) => (amount > 0 && lines.length ? evaluateSplit(amount, lines, { billsDueCents: due, goalNeeds }) : []);

  const steps: SetupStep[] = [
    { n: 1, title: "Wallets with their opening balances", done: hasOpening, detail: hasOpening ? `${live.length} ${live.length === 1 ? "wallet" : "wallets"}, ${eur(openingLiquid)} at opening outside the meal card` : "No opening balance yet", href: "#wallets" },
    { n: 2, title: "Salary: net amount and payday", done: !!salary?.amountCents, detail: salary?.amountCents ? `${eur(salary.amountCents)} net, paid ${s.payday.day === "last_working_day" ? "on the last working day" : `on day ${s.payday.day}`}` : "The net amount isn't set", href: "#income" },
    { n: 3, title: "The meal card", done: !!meal?.mode, detail: meal ? `${meal.mode === "fixed_monthly" ? `${eur(meal.amountCents ?? 0)} a month` : "Per worked day"}, for the ${meal.loadsFor === "previous" ? "previous" : "current"} month, loaded ${meal.loadDay === "payday" || meal.loadDay == null ? "on payday" : `on day ${meal.loadDay}`}` : "No meal card stream", href: "#income" },
    { n: 4, title: "The bonus months and amount", done: !!bonus?.months?.length, detail: bonus?.months?.length ? `${eur(bonus.amountCents ?? 0)} in ${monthsWords(bonus.months)}` : "Not set", href: "#income" },
    { n: 5, title: "Bills", done: bills > 0, detail: bills ? `${bills} ${bills === 1 ? "bill" : "bills"}, ${eur(due)} due per period` : "No bills yet", href: "/bills" },
    { n: 6, title: "Split percentages", done: custom, detail: custom ? `${salaryRule!.lines.length} lines on the salary` : "Still the default: bills due to Fixed, the rest to Flex", href: "#income" },
    { n: 7, title: "Give your current money a job", done: Number(opening[0]?.n ?? 0) > 0, detail: openingAssigned ? `${eur(openingAssigned)} of ${eur(openingLiquid)} has a job` : openingLiquid ? `${eur(openingLiquid)} has no job yet` : "Set the opening balances first", href: "#setup" },
  ];

  return {
    s,
    period,
    nextPayday: s.periodMode === "payday" ? period.end : nextPeriod(period.key, ps).start,
    wallets,
    balances,
    streams,
    rules,
    buckets,
    categories,
    archivedCats: categories.filter((c) => c.archivedAt).length,
    uses: new Map(posted.map((p) => [p.categoryId, Number(p.n)])),
    goals,
    daysOff,
    profiles,
    params: { years: [...new Set(params.map((p) => p.year))].sort(), unverified: params.filter((p) => !p.verified).length, count: params.length },
    steps,
    openingLiquid,
    openingAssigned,
    salary,
    salaryRule,
    previewOf,
    due,
    calendar: { year: y, month: MONTH_LONG[m - 1]!, weekdays, holidays, off, working, dailyEur: daily ? Number(daily.value) : null, carnaval, municipal: s.holidays.municipalDay ? { name: s.holidays.municipalDay.name, date: `${y}-${String(s.holidays.municipalDay.month).padStart(2, "0")}-${String(s.holidays.municipalDay.day).padStart(2, "0")}` } : null },
    outstanding: await advancesOutstanding(db, s, today),
    waiting: waiting.map((w) => w.price),
  };
}

export type SettingsView = Awaited<ReturnType<typeof settingsView>>;
export const BUCKET_ORDER: BucketKey[] = ["fixed", "flex", "extras", "invest", "buffer", "goals", "meal_card"];
