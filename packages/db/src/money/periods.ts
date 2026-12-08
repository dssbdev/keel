// Lisbon dates and budget periods (SPEC §3.1, §3.5). `today()` and every period boundary are
// computed in Europe/Lisbon, never with toISOString().slice(0, 10).

import type { PaydayRule } from "@bt/schema";
import { dayNumber, daysInMonth, fromDayNumber, isWorkingDay, parseDate, ymd, type HolidayOpts } from "./holidays.ts";

export type { PaydayRule };
export type PeriodSettings = { periodMode: "payday" | "calendar"; payday: PaydayRule; holidays: HolidayOpts };
/** `end` is exclusive. `key` is the YYYY-MM label. */
export type Period = { key: string; start: string; end: string };

const LISBON = new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Lisbon", year: "numeric", month: "2-digit", day: "2-digit" });
const KEY_RE = /^(\d{4})-(\d{2})$/;

/** The calendar day in Lisbon at instant `d`. */
export function lisbonDate(d: Date = new Date()): string {
  const parts = LISBON.formatToParts(d);
  const get = (type: string) => parts.find((p) => p.type === type)?.value ?? "";
  return `${get("year")}-${get("month")}-${get("day")}`;
}

export function today(now?: Date): string {
  return lisbonDate(now);
}

export function lisbonMonthKey(d?: Date): string {
  return monthKey(lisbonDate(d));
}

export function addDays(date: string, n: number): string {
  return fromDayNumber(dayNumber(date) + n);
}

/** Adds calendar months, clamping the day (31 Jan + 1 month = 28 or 29 Feb). */
export function addMonths(date: string, n: number): string {
  const { y, m, d } = parseDate(date);
  const idx = y * 12 + (m - 1) + n;
  const ny = Math.floor(idx / 12);
  const nm = idx - ny * 12 + 1;
  return ymd(ny, nm, Math.min(d, daysInMonth(ny, nm)));
}

/** b − a in days. */
export function daysBetween(a: string, b: string): number {
  return dayNumber(b) - dayNumber(a);
}

/** 0 = Sunday … 6 = Saturday. */
export function weekday(date: string): number {
  return (((dayNumber(date) + 4) % 7) + 7) % 7;
}

export function monthKey(date: string): string {
  const { y, m } = parseDate(date);
  return ymd(y, m, 1).slice(0, 7);
}

function parseKey(key: string): { y: number; m: number } {
  const match = KEY_RE.exec(key);
  const y = Number(match?.[1]), m = Number(match?.[2]);
  if (!match || m < 1 || m > 12) throw new Error(`Not a YYYY-MM period key: "${key}".`);
  return { y, m };
}

export function shiftMonth(key: string, n: number): string {
  const { y, m } = parseKey(key);
  return addMonths(ymd(y, m, 1), n).slice(0, 7);
}

export function lastDayOfMonth(year: number, month: number): number {
  return daysInMonth(year, month);
}

/** The payday of a month: day N (clamped to the month) or its last working day, moved back
 *  to the previous working day when it lands on a weekend or holiday. */
export function paydayOf(year: number, month: number, s: PeriodSettings): string {
  const last = daysInMonth(year, month);
  const day = s.payday.day === "last_working_day" ? last : Math.min(Math.max(1, Math.floor(s.payday.day)), last);
  let date = ymd(year, month, day);
  while (!isWorkingDay(date, s.holidays)) date = addDays(date, -1);
  return date;
}

function paydayAt(idx: number, s: PeriodSettings): string {
  const y = Math.floor(idx / 12);
  return paydayOf(y, idx - y * 12 + 1, s);
}

/** The calendar month holding most of [start, end); a tie goes to the later month. */
function labelOf(start: string, end: string): string {
  let best = monthKey(start);
  let bestDays = -1;
  const lastKey = monthKey(addDays(end, -1));
  for (let k = monthKey(start); k <= lastKey; k = shiftMonth(k, 1)) {
    const from = `${k}-01` > start ? `${k}-01` : start;
    const next = `${shiftMonth(k, 1)}-01`;
    const to = next < end ? next : end;
    const days = daysBetween(from, to);
    if (days >= bestDays) {
      best = k;
      bestDays = days;
    }
  }
  return best;
}

function paydayPeriod(idx: number, s: PeriodSettings): Period {
  const start = paydayAt(idx, s);
  const end = paydayAt(idx + 1, s);
  return { key: labelOf(start, end), start, end };
}

function calendarPeriod(key: string): Period {
  return { key, start: `${key}-01`, end: `${shiftMonth(key, 1)}-01` };
}

/** The period holding `date`. Payday mode: payday (inclusive) to the next payday (exclusive),
 *  labelled with the calendar month holding most of its days (28 Oct–26 Nov is 2026-11). */
export function periodFor(date: string, s: PeriodSettings): Period {
  if (s.periodMode === "calendar") return calendarPeriod(monthKey(date));
  const { y, m } = parseDate(date);
  let idx = y * 12 + m;
  while (paydayAt(idx, s) > date) idx--;
  return paydayPeriod(idx, s);
}

/** The period labelled `key`. With a mid-month payday two neighbouring periods can share a
 *  label (and a label can be skipped): the first one wins, and a skipped label falls back to
 *  the period holding the 15th of that month. */
export function periodByKey(key: string, s: PeriodSettings): Period {
  if (s.periodMode === "calendar") {
    parseKey(key);
    return calendarPeriod(key);
  }
  const { y, m } = parseKey(key);
  const k = y * 12 + (m - 1);
  for (let idx = k - 2; idx <= k + 1; idx++) {
    const p = paydayPeriod(idx, s);
    if (p.key === key) return p;
  }
  return periodFor(`${key}-15`, s);
}

export function nextPeriod(key: string, s: PeriodSettings): Period {
  return periodFor(periodByKey(key, s).end, s);
}

export function prevPeriod(key: string, s: PeriodSettings): Period {
  return periodFor(addDays(periodByKey(key, s).start, -1), s);
}

export function periodDays(p: Period): number {
  return daysBetween(p.start, p.end);
}

/** Days from today (inclusive) to the end (exclusive): 0 once past, the full length before it starts. */
export function daysLeft(p: Period, today: string): number {
  if (today >= p.end) return 0;
  if (today < p.start) return periodDays(p);
  return daysBetween(today, p.end);
}

/** Share of the period elapsed, today included (0..1). */
export function elapsedShare(p: Period, today: string): number {
  if (today < p.start) return 0;
  if (today >= p.end) return 1;
  return (daysBetween(p.start, today) + 1) / periodDays(p);
}

/** YYYY-MM keys from `fromKey` to `toKey`, both included (empty when from is after to). */
export function periodsBetween(fromKey: string, toKey: string): string[] {
  parseKey(fromKey);
  parseKey(toKey);
  const out: string[] = [];
  for (let k = fromKey; k <= toKey; k = shiftMonth(k, 1)) out.push(k);
  return out;
}
