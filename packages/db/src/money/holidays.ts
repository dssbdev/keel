// Working days and Portuguese holidays (SPEC §3.7), plus the calendar primitives the other
// money files build on. Holidays are computed, never stored. Dates are YYYY-MM-DD strings.

/** `municipal`: observe the local holiday `municipalDay` (the config's `municipalHoliday`). */
export type HolidayOpts = { carnaval: boolean; municipal: boolean; municipalDay?: { name: string; month: number; day: number } | null };

const DAY_MS = 86_400_000;
const DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;

export function daysInMonth(year: number, month: number): number {
  return new Date(Date.UTC(year, month, 0)).getUTCDate();
}

export function ymd(year: number, month: number, day: number): string {
  return `${String(year).padStart(4, "0")}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
}

/** Splits a YYYY-MM-DD date, refusing anything that isn't a real calendar day. */
export function parseDate(date: string): { y: number; m: number; d: number } {
  const match = DATE_RE.exec(date);
  if (!match) throw new Error(`Not a YYYY-MM-DD date: "${date}".`);
  const y = Number(match[1]), m = Number(match[2]), d = Number(match[3]);
  if (m < 1 || m > 12 || d < 1 || d > daysInMonth(y, m)) throw new Error(`Not a calendar day: "${date}".`);
  return { y, m, d };
}

/** Days since 1970-01-01 (the date is a calendar day, so UTC arithmetic is exact). */
export function dayNumber(date: string): number {
  const { y, m, d } = parseDate(date);
  return Date.UTC(y, m - 1, d) / DAY_MS;
}

export function fromDayNumber(n: number): string {
  const t = new Date(n * DAY_MS);
  return ymd(t.getUTCFullYear(), t.getUTCMonth() + 1, t.getUTCDate());
}

/** Easter Sunday, Gregorian computus (Meeus/Jones/Butcher). */
export function easterSunday(year: number): string {
  const a = year % 19;
  const b = Math.floor(year / 100);
  const c = year % 100;
  const d = Math.floor(b / 4);
  const e = b % 4;
  const f = Math.floor((b + 8) / 25);
  const g = Math.floor((b - f + 1) / 3);
  const h = (19 * a + b - d - g + 15) % 30;
  const i = Math.floor(c / 4);
  const k = c % 4;
  const l = (32 + 2 * e + 2 * i - h - k) % 7;
  const m = Math.floor((a + 11 * h + 22 * l) / 451);
  const month = Math.floor((h + l - 7 * m + 114) / 31);
  const day = ((h + l - 7 * m + 114) % 31) + 1;
  return ymd(year, month, day);
}

const FIXED: [number, number, string][] = [
  [1, 1, "New Year's Day"],
  [4, 25, "Freedom Day"],
  [5, 1, "Labour Day"],
  [6, 10, "Portugal Day"],
  [8, 15, "Assumption Day"],
  [10, 5, "Republic Day"],
  [11, 1, "All Saints' Day"],
  [12, 1, "Restoration of Independence"],
  [12, 8, "Immaculate Conception"],
  [12, 25, "Christmas Day"],
];

const cache = new Map<string, Map<string, string>>();

function holidayMap(year: number, opts: HolidayOpts): Map<string, string> {
  const local = opts.municipal ? opts.municipalDay : null;
  const key = `${year}|${opts.carnaval ? 1 : 0}|${local ? `${local.month}-${local.day}-${local.name}` : 0}`;
  const hit = cache.get(key);
  if (hit) return hit;
  const map = new Map<string, string>();
  const add = (date: string, name: string) => map.set(date, map.has(date) ? `${map.get(date)} / ${name}` : name);
  for (const [m, d, name] of FIXED) add(ymd(year, m, d), name);
  const easter = dayNumber(easterSunday(year));
  add(fromDayNumber(easter - 2), "Good Friday");
  add(fromDayNumber(easter), "Easter Sunday");
  add(fromDayNumber(easter + 60), "Corpus Christi");
  if (opts.carnaval) add(fromDayNumber(easter - 47), "Carnaval");
  if (local && local.day <= daysInMonth(year, local.month)) add(ymd(year, local.month, local.day), local.name);
  cache.set(key, map);
  return map;
}

/** Observed holidays of a year: date → name. */
export function holidaysOf(year: number, opts: HolidayOpts): Map<string, string> {
  return new Map(holidayMap(year, opts));
}

export function isHoliday(date: string, opts: HolidayOpts): boolean {
  return holidayMap(parseDate(date).y, opts).has(date);
}

/** A weekday that is neither a holiday nor one of the days off. */
export function isWorkingDay(date: string, opts: HolidayOpts, daysOff?: Set<string>): boolean {
  const wd = (((dayNumber(date) + 4) % 7) + 7) % 7;
  if (wd === 0 || wd === 6) return false;
  if (isHoliday(date, opts)) return false;
  return !daysOff?.has(date);
}

/** Month is 1-12. */
export function workingDaysInMonth(year: number, month: number, opts: HolidayOpts, daysOff?: Set<string>): number {
  let n = 0;
  for (let d = 1; d <= daysInMonth(year, month); d++) if (isWorkingDay(ymd(year, month, d), opts, daysOff)) n++;
  return n;
}

export function workingDaysBetween(start: string, endExclusive: string, opts: HolidayOpts, daysOff?: Set<string>): number {
  let n = 0;
  for (let d = dayNumber(start), end = dayNumber(endExclusive); d < end; d++) if (isWorkingDay(fromDayNumber(d), opts, daysOff)) n++;
  return n;
}
