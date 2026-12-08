// Gates for the pure money functions (SPEC §9.6, the money cases). check-core.ts calls
// checkMoney with its runner; `tsx src/check-money.ts` runs them alone.

import assert from "node:assert/strict";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { DEFAULT_PARAMS, type SplitLine } from "@bt/schema";
import { MoneyError, fmtEur, parseMoney, roundHalfAway, toCents, tryParseMoney } from "./money/parse.ts";
import { easterSunday, holidaysOf, isWorkingDay, workingDaysBetween, workingDaysInMonth, type HolidayOpts } from "./money/holidays.ts";
import { addDays, addMonths, daysBetween, daysLeft, elapsedShare, lisbonMonthKey, nextPeriod, paydayOf, periodByKey, periodFor, periodsBetween, prevPeriod, shiftMonth, today, weekday, type PeriodSettings } from "./money/periods.ts";
import { mealCardLoad } from "./money/mealcard.ts";
import { evaluateSplit, largestRemainder, splitEvenly } from "./money/split.ts";
import { paceTone, safeToSpend } from "./money/safe.ts";
import { goalProgress } from "./money/goals.ts";
import { checkAdvance, installments, repayLastFirst, smallestAdvance } from "./money/advances.ts";
import { fifo, holdingsOf, type TradeIn } from "./money/lots.ts";
import { costPerUse, itemValue, monthsElapsed, warrantyEndsSoon } from "./money/items.ts";
import { project, projectYears, runwayMonths, sellEverything } from "./money/projection.ts";
import { checkAfford, type AffordContext } from "./money/afford.ts";

type Check = (name: string, fn: () => void | Promise<void>) => Promise<void>;

const NATIONAL: HolidayOpts = { carnaval: false, municipal: false };
const LOCAL_DAY = { name: "Municipal Day", month: 9, day: 7 };
const PAYDAY: PeriodSettings = { periodMode: "payday", payday: { day: "last_working_day", shift: "previous_working_day" }, holidays: NATIONAL };
const CALENDAR: PeriodSettings = { ...PAYDAY, periodMode: "calendar" };
const GUARDRAILS = { maxOutstandingPeriods: 1, maxMonths: 6, oneOpen: false };

function mealRate(year: number): number {
  const row = DEFAULT_PARAMS.find((p) => p.year === year && p.key === "meal_card_daily_card_eur");
  if (!row) throw new Error(`No meal card rate for ${year}.`);
  return row.value as number;
}

export async function checkMoney(check: Check): Promise<void> {
  await check("8 working days 2026 match §3.7, a municipal day toggles September, Easter 2027 is 28 March", () => {
    const expected = [21, 20, 22, 21, 20, 20, 23, 21, 22, 21, 21, 20];
    const got = expected.map((_, i) => workingDaysInMonth(2026, i + 1, NATIONAL));
    assert.deepEqual(got, expected);
    assert.equal(got.reduce((a, b) => a + b, 0), 252);
    assert.equal(workingDaysBetween("2026-01-01", "2027-01-01", NATIONAL), 252);
    assert.equal(workingDaysInMonth(2026, 9, { carnaval: false, municipal: true, municipalDay: LOCAL_DAY }), 21);
    assert.equal(workingDaysInMonth(2026, 9, { carnaval: false, municipal: false, municipalDay: LOCAL_DAY }), 22);
    assert.equal(workingDaysInMonth(2026, 9, { carnaval: false, municipal: true }), 22);
    assert.equal(workingDaysInMonth(2026, 2, { carnaval: true, municipal: false }), 19);
    assert.equal(easterSunday(2026), "2026-04-05");
    assert.equal(easterSunday(2027), "2027-03-28");
    const h = holidaysOf(2026, NATIONAL);
    assert.equal(h.size, 13);
    assert.equal(h.get("2026-04-03"), "Good Friday");
    assert.equal(h.get("2026-06-04"), "Corpus Christi");
    assert.equal(holidaysOf(2026, { carnaval: true, municipal: true, municipalDay: LOCAL_DAY }).get("2026-02-17"), "Carnaval");
    assert.equal(isWorkingDay("2026-10-05", NATIONAL), false);
    assert.equal(isWorkingDay("2026-10-06", NATIONAL, new Set(["2026-10-06"])), false);
    assert.equal(isWorkingDay("2026-10-06", NATIONAL), true);
  });

  await check("9 meal card load = the year's rate × (working days − days off)", () => {
    assert.equal(mealRate(2025), 10.2);
    assert.equal(mealRate(2026), 10.455);
    const base = { loadYear: 2026, loadMonth: 10, loadsFor: "current" as const, mode: "per_worked_day" as const, dailyEur: mealRate, holidays: NATIONAL, daysOff: new Set<string>() };
    assert.deepEqual(mealCardLoad(base), { cents: 21956, forYear: 2026, forMonth: 10, workingDays: 21, daysOff: 0 });
    assert.equal(toCents(10.455 * 21), 21956);
    // two weekdays off count; a Saturday and the 5 Oct holiday don't
    const off = mealCardLoad({ ...base, daysOff: new Set(["2026-10-07", "2026-10-08", "2026-10-10", "2026-10-05", "2026-11-02"]) });
    assert.equal(off.daysOff, 2);
    assert.equal(off.cents, toCents(10.455 * 19));
    assert.equal(off.cents, 19865);
    const oct2025 = mealCardLoad({ ...base, loadYear: 2025 });
    assert.equal(oct2025.workingDays, 23);
    assert.equal(oct2025.cents, 23460);
    // January 2026 loading for December 2025 uses the 2025 rate
    const prev = mealCardLoad({ ...base, loadMonth: 1, loadsFor: "previous" });
    assert.deepEqual(prev, { cents: 20400, forYear: 2025, forMonth: 12, workingDays: 20, daysOff: 0 });
    assert.equal(mealCardLoad({ ...base, mode: "fixed_monthly", fixedCents: 18000 }).cents, 18000);
  });

  await check("10 split-rule parts sum exactly to the income, no cent drift", () => {
    const demo: SplitLine[] = [
      { target: "fixed", kind: "bills_due" },
      { target: "invest", kind: "percent", value: 10 },
      { target: "buffer", kind: "percent", value: 10 },
      { target: "goals", kind: "goal_needs" },
      { target: "extras", kind: "percent", value: 10 },
      { target: "flex", kind: "remainder" },
    ];
    const ctx = { billsDueCents: 85000, goalNeeds: [{ goalId: 1, cents: 12345 }, { goalId: 2, cents: 6789 }] };
    const thirds: SplitLine[] = [{ target: "invest", kind: "percent", value: 33.3333 }, { target: "buffer", kind: "percent", value: 33.3333 }, { target: "extras", kind: "percent", value: 33.3333 }, { target: "flex", kind: "remainder" }];
    const odd: SplitLine[] = [{ target: "invest", kind: "percent", value: 7.5 }, { target: "buffer", kind: "percent", value: 12.25 }, { target: "fixed", kind: "fixed_amount", value: 333 }, { target: "flex", kind: "remainder" }];
    for (const amount of [1, 7, 99, 100, 101, 9999, 99999, 100001, 123457, 250000, 333333, 1000003, 271828]) {
      for (const lines of [demo, thirds, odd]) {
        const parts = evaluateSplit(amount, lines, ctx);
        assert.equal(parts.reduce((a, p) => a + p.cents, 0), amount, `amount ${amount}`);
        for (const p of parts) assert.ok(Number.isInteger(p.cents) && p.cents > 0, `part ${JSON.stringify(p)}`);
      }
    }
    assert.deepEqual(evaluateSplit(250000, demo, ctx), [
      { target: "fixed", kind: "bills_due", cents: 85000 },
      { target: "invest", kind: "percent", cents: 25000 },
      { target: "buffer", kind: "percent", cents: 25000 },
      { target: "goal:1", kind: "goal_needs", cents: 12345 },
      { target: "goal:2", kind: "goal_needs", cents: 6789 },
      { target: "extras", kind: "percent", cents: 25000 },
      { target: "flex", kind: "remainder", cents: 70866 },
    ]);
    // bills larger than the income take all of it; nothing goes negative
    assert.deepEqual(evaluateSplit(50000, demo, ctx), [{ target: "fixed", kind: "bills_due", cents: 50000 }]);
    // 100 cents in thirds: the odd cent goes to the largest remainder, the first line on a tie
    assert.deepEqual(evaluateSplit(100, thirds, ctx).map((p) => p.cents), [34, 33, 33]);
    // without a remainder line the rest stays unassigned
    const noRest = evaluateSplit(100001, [{ target: "invest", kind: "percent", value: 12.5 }, { target: "buffer", kind: "percent", value: 33.333 }], ctx);
    assert.deepEqual(noRest.map((p) => p.cents), [12500, 33333]);
    // lines after the remainder are ignored
    assert.deepEqual(evaluateSplit(1000, [{ target: "flex", kind: "remainder" }, { target: "extras", kind: "fixed_amount", value: 500 }], ctx), [{ target: "flex", kind: "remainder", cents: 1000 }]);
    assert.deepEqual(largestRemainder(-100, [1, 1, 1]), [-34, -33, -33]);
    assert.deepEqual(largestRemainder(10, [0, 0, 0]), [4, 3, 3]);
    assert.deepEqual(largestRemainder(0, [2, 1]), [0, 0]);
    assert.deepEqual(largestRemainder(1000, [0.5, 0.25, 0.25]), [500, 250, 250]);
    assert.deepEqual(splitEvenly(1001, 4), [251, 250, 250, 250]);
  });

  await check("16 every parseMoney case in §3.1", () => {
    const good: [string | number, number][] = [
      ["12,40", 1240], ["12.40", 1240], ["1.234,56", 123456], ["1,234.56", 123456], ["€12", 1200], ["12 €", 1200], ["-3,5", -350], ["−3,50", -350],
      ["1 234,56", 123456], ["1 234,56", 123456], ["1.234", 123400], ["1,234", 123400], ["12,5", 1250], ["0,05", 5], ["1.234.567,89", 123456789],
      ["1,234,567.89", 123456789], ["1 234 567", 123456700], ["12", 1200], ["€ 1.234,56", 123456], ["-€12", -1200], ["€-12", -1200], ["12,40 EUR", 1240],
      [",50", 50], ["+7", 700], ["0", 0], ["-0,00", 0], [12.4, 1240], [0.1 + 0.2, 30], [-3.5, -350], [12, 1200], [1234.56, 123456],
    ];
    for (const [input, cents] of good) assert.equal(parseMoney(input), cents, `parseMoney(${JSON.stringify(input)})`);
    const bad: (string | number)[] = ["", "   ", "abc", "1,2345", "12.345,678", "1.2.3", "12,34.56", "12.", "--3", "€12€", "1 23", "0.123", "12,3,4", "1234.567", 1.234, Number.NaN, Number.POSITIVE_INFINITY];
    for (const input of bad) assert.throws(() => parseMoney(input), MoneyError, `parseMoney(${JSON.stringify(input)}) should throw`);
    assert.throws(() => parseMoney("1,2345"), /more than two decimals/);
    assert.equal(tryParseMoney(null), null);
    assert.equal(tryParseMoney(""), null);
    assert.equal(tryParseMoney("abc"), null);
    assert.equal(tryParseMoney("12,40"), 1240);
    assert.equal(roundHalfAway(2.5), 3);
    assert.equal(roundHalfAway(-2.5), -3);
    assert.ok(Object.is(roundHalfAway(-0.4), 0));
    assert.equal(toCents(0.1 + 0.2), 30);
    assert.equal(toCents(-12.345), -1235);
    assert.equal(fmtEur(123456), "€1,234.56");
    assert.equal(fmtEur(-4000), "−€40");
    assert.equal(fmtEur(30000), "€300");
  });

  await check("17 a Lisbon time just after midnight on the 1st belongs to the new day and period", () => {
    const juneNight = new Date("2026-06-30T23:30:00Z"); // 00:30 on 1 July in Lisbon (UTC+1)
    assert.equal(juneNight.toISOString().slice(0, 10), "2026-06-30");
    assert.equal(today(juneNight), "2026-07-01");
    assert.equal(lisbonMonthKey(juneNight), "2026-07");
    assert.deepEqual(periodFor(today(juneNight), CALENDAR), { key: "2026-07", start: "2026-07-01", end: "2026-08-01" });
    const octNight = new Date("2026-10-31T23:30:00Z"); // still 31 October in Lisbon (UTC+0 after 25 Oct)
    assert.equal(today(octNight), "2026-10-31");
    assert.equal(periodFor(today(octNight), CALENDAR).key, "2026-10");
    // payday mode: 00:30 on payday (30 Sep, UTC+1) is the new period, 23:30 the day before is not
    assert.equal(periodFor(today(new Date("2026-09-29T23:30:00Z")), PAYDAY).key, "2026-10");
    assert.equal(periodFor(today(new Date("2026-09-29T22:30:00Z")), PAYDAY).key, "2026-09");
  });

  await check("paydays and periods: last working day, shifts, the most-days label", () => {
    assert.equal(paydayOf(2026, 10, PAYDAY), "2026-10-30");
    assert.equal(paydayOf(2026, 11, PAYDAY), "2026-11-30");
    assert.equal(paydayOf(2026, 10, { ...PAYDAY, payday: { day: 5, shift: "previous_working_day" } }), "2026-10-02");
    assert.equal(paydayOf(2026, 2, { ...PAYDAY, payday: { day: 31, shift: "previous_working_day" } }), "2026-02-27");
    const nov = { key: "2026-11", start: "2026-10-30", end: "2026-11-30" };
    assert.deepEqual(periodFor("2026-10-30", PAYDAY), nov);
    assert.deepEqual(periodFor("2026-11-29", PAYDAY), nov);
    assert.deepEqual(periodFor("2026-10-29", PAYDAY), { key: "2026-10", start: "2026-09-30", end: "2026-10-30" });
    assert.deepEqual(periodByKey("2026-11", PAYDAY), nov);
    assert.deepEqual(nextPeriod("2026-11", PAYDAY), { key: "2026-12", start: "2026-11-30", end: "2026-12-31" });
    assert.deepEqual(nextPeriod("2026-12", PAYDAY), { key: "2027-01", start: "2026-12-31", end: "2027-01-29" });
    assert.equal(prevPeriod("2026-11", PAYDAY).key, "2026-10");
    // SPEC's example shape: 28 Oct–27 Nov holds 4 October days and 26 November days → 2026-11
    assert.deepEqual(periodFor("2026-11-01", { ...PAYDAY, payday: { day: 28, shift: "previous_working_day" } }), { key: "2026-11", start: "2026-10-28", end: "2026-11-27" });
    // day 16: 16 Oct–16 Nov is 16 + 15 days → October; 16 Nov–16 Dec is 15 + 15 → the tie goes to December
    const mid = { ...PAYDAY, payday: { day: 16, shift: "previous_working_day" as const } };
    assert.deepEqual(periodFor("2026-10-20", mid), { key: "2026-10", start: "2026-10-16", end: "2026-11-16" });
    assert.deepEqual(periodFor("2026-11-20", mid), { key: "2026-12", start: "2026-11-16", end: "2026-12-16" });
    assert.deepEqual(periodByKey("2026-12", CALENDAR), { key: "2026-12", start: "2026-12-01", end: "2027-01-01" });
    assert.deepEqual(periodsBetween("2026-11", "2027-02"), ["2026-11", "2026-12", "2027-01", "2027-02"]);
    assert.equal(daysLeft(nov, "2026-11-22"), 8);
    assert.equal(daysLeft(nov, "2026-12-01"), 0);
    assert.equal(daysLeft(nov, "2026-10-01"), 31);
    assert.equal(elapsedShare(nov, "2026-11-22"), 24 / 31);
    assert.equal(elapsedShare(nov, "2026-10-01"), 0);
    assert.equal(addMonths("2026-01-31", 1), "2026-02-28");
    assert.equal(addMonths("2024-01-31", 1), "2024-02-29");
    assert.equal(addMonths("2026-03-31", -1), "2026-02-28");
    assert.equal(addMonths("2026-11-15", 3), "2027-02-15");
    assert.equal(addDays("2026-12-31", 1), "2027-01-01");
    assert.equal(daysBetween("2026-10-30", "2026-11-30"), 31);
    assert.equal(weekday("2026-10-30"), 5);
    assert.equal(shiftMonth("2027-01", -1), "2026-12");
  });

  await check("18 FIFO lots per broker; realised gains use each lot's own FX rate", () => {
    const isin = "IE00B4L5Y983";
    const trades: TradeIn[] = [
      { id: 3, date: "2026-06-10", walletId: 1, isin, side: "sell", quantity: 15, price: 120, fxToEur: 0.92, feesCents: 100 },
      { id: 1, date: "2026-01-10", walletId: 1, isin, side: "buy", quantity: 10, price: 100, fxToEur: 0.9, feesCents: 100 },
      { id: 4, date: "2026-02-01", walletId: 2, isin, side: "buy", quantity: 3, price: 100, fxToEur: 0.9, feesCents: 0 },
      { id: 2, date: "2026-03-10", walletId: 1, isin, side: "buy", quantity: 10, price: 110, fxToEur: 0.95, feesCents: 100 },
    ];
    const { lots, realised } = fifo(trades);
    // cost = lot 1 whole (€900 at 0.90 + €1 fees) + half of lot 2 (€1,045 at 0.95 + €1 fees); the sell's 0.92 touches proceeds only
    assert.deepEqual(realised, [{ tradeId: 3, date: "2026-06-10", walletId: 1, isin, quantity: 15, proceedsCents: 165500, costCents: 90100 + 52300, gainCents: 23100, heldDays: 151 }]);
    assert.deepEqual(lots, [{ walletId: 1, isin, date: "2026-03-10", quantity: 5, costCents: 52300 }, { walletId: 2, isin, date: "2026-02-01", quantity: 3, costCents: 27000 }]);
    assert.deepEqual(holdingsOf(lots), [{ walletId: 1, isin, quantity: 5, costCents: 52300, avgCost: 10460 }, { walletId: 2, isin, quantity: 3, costCents: 27000, avgCost: 9000 }]);
    // wallet 2's lots are its own: selling 4 there fails
    assert.throws(() => fifo([...trades, { id: 5, date: "2026-07-01", walletId: 2, isin, side: "sell", quantity: 4, price: 120, fxToEur: 0.92, feesCents: 0 }]), /only 3 is held/);
    const tiny = fifo([
      { id: 1, date: "2026-01-02", walletId: 1, isin, side: "buy", quantity: 0.1, price: 10, fxToEur: 1, feesCents: 0 },
      { id: 2, date: "2026-01-03", walletId: 1, isin, side: "buy", quantity: 0.2, price: 10, fxToEur: 1, feesCents: 0 },
      { id: 3, date: "2026-01-04", walletId: 1, isin, side: "sell", quantity: 0.3, price: 20, fxToEur: 1, feesCents: 0 },
    ]);
    assert.deepEqual(tiny.lots, []);
    assert.equal(tiny.realised[0].gainCents, 300);
  });

  await check("22 safe to spend matches a worked example, fixed shortfall included", () => {
    // Fixed holds €200 against €350 of bills still due: €150 comes out of Flex's €600
    const s = safeToSpend({ flexAvailable: 60000, fixedAvailable: 20000, billsStillDue: 35000, daysLeft: 7, flexPlanned: 120000, flexSpent: 60000, elapsedShare: 0.4 });
    assert.deepEqual(s, { fixedShortfall: 15000, flexLeft: 45000, perDayCents: 6428, perDayEuros: 64, spentShare: 0.5, tone: "amber" });
    const short = safeToSpend({ flexAvailable: 60000, fixedAvailable: 0, billsStillDue: 70000, daysLeft: 7, flexPlanned: 120000, flexSpent: 60000, elapsedShare: 0.6 });
    assert.equal(short.flexLeft, -10000);
    assert.equal(short.perDayCents, 0);
    assert.equal(short.tone, "red");
    assert.equal(safeToSpend({ flexAvailable: 5000, fixedAvailable: 0, billsStillDue: 0, daysLeft: 0, flexPlanned: 0, flexSpent: 0, elapsedShare: 1 }).spentShare, null);
    assert.equal(paceTone(0.15, 0.1), "green");
    assert.equal(paceTone(0.25, 0.1), "amber");
    assert.equal(paceTone(0.2501, 0.1), "red");
    assert.equal(paceTone(0.1, 0.5, true), "red");
  });

  await check("advances: installments, last-first repayment, guardrails, smallest advance", () => {
    assert.deepEqual(installments(10000, 3), [3334, 3333, 3333]);
    assert.deepEqual(repayLastFirst([3334, 3333, 3333], 5000), [3334, 1666, 0]);
    assert.deepEqual(repayLastFirst([3334, 3333, 3333], 10000), [0, 0, 0]);
    assert.throws(() => repayLastFirst([100, 100], 300), /more than the €2 still scheduled/);
    const base = { amountCents: 20000, months: 2, outstandingCents: 0, openCount: 0, plannedCents: 130000, guardrails: GUARDRAILS, bucketName: "Flex" };
    assert.deepEqual(checkAdvance(base), { ok: true });
    const big = checkAdvance({ ...base, amountCents: 100000, outstandingCents: 40000 });
    assert.equal(big.ok, false);
    assert.equal(!big.ok && big.guardrail, "maxOutstanding");
    assert.equal(!big.ok && big.sentence, "Advances against Flex are capped at €1,300 outstanding, one period of planned Flex; this one would make it €1,400 (€400 is owed already).");
    const long = checkAdvance({ ...base, months: 8 });
    assert.equal(!long.ok && long.sentence, "An advance runs at most 6 months; this one asks for 8 months.");
    const one = checkAdvance({ ...base, openCount: 1, guardrails: { ...GUARDRAILS, oneOpen: true } });
    assert.equal(!one.ok && one.guardrail, "oneOpen");
    const s = { shortCents: 4000, outstandingCents: 0, openCount: 0, plannedCents: 130000, guardrails: GUARDRAILS, bucketName: "Flex" };
    assert.deepEqual(smallestAdvance(s), { amountCents: 4000, months: 1, installmentCents: 4000 });
    assert.deepEqual(smallestAdvance({ ...s, shortCents: 100001 }), { amountCents: 100001, months: 2, installmentCents: 50001 });
    assert.ok("blockedBy" in smallestAdvance({ ...s, shortCents: 140000 }));
  });

  await check("goals: monthly need, straight-line pace, funded-by", () => {
    const g = goalProgress({ targetCents: 200000, savedCents: 50000, startOn: "2026-01-01", targetDate: "2027-01-01", today: "2026-07-02", periodsLeft: 6, avgMonthlyCents: 25000 });
    assert.deepEqual(g, { remainingCents: 150000, pct: 25, monthlyNeedCents: 25000, expectedByNowCents: 99726, onPace: false, fundedBy: "2027-01-02" });
    const done = goalProgress({ targetCents: 1000, savedCents: 1200, startOn: "2026-01-01", targetDate: null, today: "2026-07-02", periodsLeft: 0, avgMonthlyCents: 0 });
    assert.deepEqual(done, { remainingCents: 0, pct: 100, monthlyNeedCents: 0, expectedByNowCents: null, onPace: null, fundedBy: "2026-07-02" });
    assert.equal(goalProgress({ targetCents: 1000, savedCents: 0, startOn: "2026-01-01", targetDate: null, today: "2026-07-02", periodsLeft: 0, avgMonthlyCents: 0 }).fundedBy, null);
  });

  await check("items: straight line with category defaults, cost per use, warranty", () => {
    const laptop = { priceCents: 120000, boughtOn: "2025-10-22", category: "electronics" as const, method: "straight_line" as const, lifeMonths: null, residualCents: null, manualCents: null, soldOn: null };
    assert.equal(itemValue(laptop, "2026-10-22"), 88000);
    assert.equal(itemValue(laptop, "2026-10-21"), 120000 - Math.round((96000 * 11) / 36));
    assert.equal(itemValue(laptop, "2029-02-22"), 24000);
    assert.equal(itemValue({ ...laptop, category: "camera", lifeMonths: 24, residualCents: 0 }, "2026-04-22"), 90000);
    assert.equal(itemValue({ ...laptop, category: "other" }, "2027-10-22"), 120000);
    assert.equal(itemValue({ ...laptop, method: "none" }, "2027-10-22"), 120000);
    assert.equal(itemValue({ ...laptop, method: "manual", manualCents: 70000 }, "2027-10-22"), 70000);
    assert.equal(itemValue({ ...laptop, soldOn: "2026-05-01" }, "2026-10-22"), 0);
    assert.equal(monthsElapsed("2026-01-31", "2026-02-28"), 1);
    assert.equal(monthsElapsed("2026-01-31", "2026-02-27"), 0);
    assert.equal(costPerUse(120000, 300), 400);
    assert.equal(costPerUse(120000, null), null);
    assert.equal(warrantyEndsSoon("2026-11-10", "2026-10-22"), true);
    assert.equal(warrantyEndsSoon("2026-12-31", "2026-10-22"), false);
    assert.equal(warrantyEndsSoon("2026-10-01", "2026-10-22"), false);
  });

  await check("projection: 0% equals the plain sum, scenarios, sell everything, runway", () => {
    const flat = project({ startCents: 100000, monthlyCents: 50000, annualRatePct: 0, months: 12 });
    assert.deepEqual(flat, Array.from({ length: 12 }, (_, i) => 100000 + 50000 * (i + 1)));
    assert.deepEqual(projectYears({ startCents: 100000, monthlyCents: 50000, annualRatePct: 0 }, [1, 3]), [{ years: 1, cents: 700000 }, { years: 3, cents: 1900000 }]);
    const what = project({ startCents: 100000, monthlyCents: 50000, annualRatePct: 0, months: 12, scenario: { raise: { cents: 10000, fromMonth: 7 }, extras: { cents: 5000 }, oneOff: { cents: 200000, month: 3 } } });
    assert.equal(what[11], 700000 + 60000 + 60000 - 200000);
    assert.equal(project({ startCents: 100000, monthlyCents: 0, annualRatePct: 3, months: 12 })[11], 103000);
    assert.equal(sellEverything({ liquidCents: 500000, holdingsCents: 300000, unrealisedGainCents: 100000, itemsCents: 88000, capitalRatePct: 28 }), 860000);
    assert.equal(sellEverything({ liquidCents: 500000, holdingsCents: 300000, unrealisedGainCents: -50000, itemsCents: 0, capitalRatePct: 28 }), 800000);
    assert.equal(runwayMonths(600000, 180000), 3.3);
    assert.equal(runwayMonths(600000, 0), null);
  });

  await check("check_afford: Extras, Flex, the smallest advance, a goal's delay", () => {
    const ctx: AffordContext = {
      today: "2026-10-22", daysLeft: 8, nextPayday: "2026-10-30",
      flexAvailable: 30000, fixedAvailable: 50000, billsStillDue: 40000, flexPlanned: 120000, flexSpent: 90000, elapsedShare: 0.75,
      extrasAvailable: 14000, extrasPlanned: 20000,
      goals: [{ id: 1, name: "Japan trip", targetCents: 300000, savedCents: 120000, startOn: "2026-01-01", targetDate: "2027-06-01", periodsLeft: 8, avgMonthlyCents: 20000 }],
      outstandingByBucket: { flex: 0, extras: 0 }, openAdvances: 0, guardrails: GUARDRAILS,
      salaryNetCents: 200000, workingDaysThisMonth: 21, hoursPerDay: 8,
      wishWait: { thresholdCents: 5000, shortDays: 7, longDays: 30 },
    };
    const extras = checkAfford(ctx, { amountCents: 12000, oneOff: true });
    assert.equal(extras.fits, true);
    assert.equal(extras.source, "extras");
    assert.equal(extras.extrasAfter, 2000);
    assert.equal(extras.sentence, "€120 fits in Extras, leaving €20.");
    assert.equal(extras.wishWaitUntil, "2026-11-21");
    assert.equal(extras.workHours, 10.1);
    const flex = checkAfford(ctx, { amountCents: 6000 });
    assert.equal(flex.source, "flex");
    assert.equal(flex.perDayBefore, 3750);
    assert.equal(flex.perDayAfter, 3000);
    assert.equal(flex.sentence, "€60 fits in Flex, leaving €240: €30 a day instead of €37.");
    assert.equal(flex.wishWaitUntil, "2026-11-21");
    const over = checkAfford(ctx, { amountCents: 34000 });
    assert.equal(over.fits, false);
    assert.deepEqual(over.advance, { amountCents: 4000, months: 1, installmentCents: 4000 });
    assert.equal(over.sentence, "€340 doesn't fit in Flex: it would leave −€40. An advance of €40 over 1 month fits the guardrails.");
    const blocked = checkAfford({ ...ctx, openAdvances: 1, guardrails: { ...GUARDRAILS, oneOpen: true } }, { amountCents: 34000 });
    assert.deepEqual(blocked.advance, { blockedBy: "oneOpen", sentence: "Only one advance can be open at a time, and one is open already." });
    const goal = checkAfford(ctx, { amountCents: 50000, from: { goalId: 1 } });
    assert.equal(goal.fits, true);
    assert.deepEqual(goal.goal, { name: "Japan trip", fundedByBefore: "2027-07-22", fundedByAfter: "2027-10-22", delayDays: 92 });
    assert.equal(goal.sentence, "€500 fits in the goal \"Japan trip\", leaving €700 saved; funded-by moves from 22 Jul 2027 to 22 Oct 2027 (92 days later).");
    assert.equal(checkAfford({ ...ctx, salaryNetCents: null }, { amountCents: 100 }).workHours, null);
    assert.equal(checkAfford(ctx, { amountCents: 100 }).wishWaitUntil, addDays("2026-10-22", 7));
  });
}

// Run alone: `pnpm --filter @bt/db exec tsx src/check-money.ts`
const self = fileURLToPath(import.meta.url);
const argv1 = process.argv[1] ? path.resolve(process.argv[1]) : "";
const same = process.platform === "win32" ? argv1.toLowerCase() === self.toLowerCase() : argv1 === self;
if (same) {
  let failed = 0;
  await checkMoney(async (name, fn) => {
    try {
      await fn();
      console.log(`ok ${name}`);
    } catch (e) {
      failed++;
      console.log(`FAIL ${name}\n  ${e instanceof Error ? e.message : String(e)}`);
    }
  });
  if (failed > 0) {
    console.log(`${failed} money check(s) failed`);
    process.exit(1);
  }
}
