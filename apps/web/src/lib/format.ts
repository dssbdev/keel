// Display formatting. English UI; money is integer cents;
// dates are Lisbon calendar days. Format money only with fmtCents and never show a raw ISO
// date. Server-safe and client-safe: no Node imports.

import { OWNER_LABEL } from "@/lib/owner";

export { today as todayLisbon } from "@bt/db/money/periods";

// ── money ───────────────────────────────────────────────────────────────────

/** The true minus sign (U+2212), never a hyphen. */
export const MINUS = "−";

const group = (n: number) => String(n).replace(/\B(?=(\d{3})+(?!\d))/g, ",");

/** Cents → "€1,234.56", "−€12.40"; `sign` adds "+" to positive amounts ("+€300.00", only where
 *  direction matters); `whole` rounds to whole euros and keeps cents only under €10 ("€23",
 *  "€1,284", "€4.50": heroes and stat tiles). Zero is "€0.00" (or "€0" whole), never signed. */
export function fmtCents(cents: number, o: { whole?: boolean; sign?: boolean } = {}): string {
  const abs = Math.abs(Math.round(cents));
  // Whole euros show cents only under €10, and never ".00" ("€0", "€5", "€4.50").
  const body = o.whole && (abs >= 1000 || abs % 100 === 0) ? group(Math.round(abs / 100)) : `${group(Math.floor(abs / 100))}.${String(abs % 100).padStart(2, "0")}`;
  const zero = /^0(\.00)?$/.test(body);
  const sign = zero ? "" : cents < 0 ? MINUS : o.sign ? "+" : "";
  return `${sign}€${body}`;
}

/** Alias of fmtCents. */
export const fmtEuro = fmtCents;

/** A percent value (31.4 → "31%"). `sign` adds "+" or "−" (price changes, deltas). Non-finite → "—". */
export function fmtPct(n: number | null | undefined, o: { digits?: number; sign?: boolean } = {}): string {
  if (n == null || !Number.isFinite(n)) return "—";
  const body = Math.abs(n).toFixed(o.digits ?? 0);
  const zero = Number(body) === 0;
  const sign = zero ? "" : n < 0 ? MINUS : o.sign ? "+" : "";
  return `${sign}${body}%`;
}

/** part / whole as a percent (0-100), 0 when whole is 0. Not rounded. */
export const pctOf = (part: number, whole: number) => (whole ? (part / whole) * 100 : 0);

// ── dates (Lisbon) ──────────────────────────────────────────────────────────

const DAY = 86_400_000;
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const MONTHS_LONG = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const WEEKDAYS_LONG = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];

const LISBON_DAY = new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Lisbon", year: "numeric", month: "2-digit", day: "2-digit" });
const LISBON_TIME = new Intl.DateTimeFormat("en-GB", { timeZone: "Europe/Lisbon", hour: "2-digit", minute: "2-digit", hourCycle: "h23" });

/** The Lisbon calendar day of a date or a UTC timestamp, as YYYY-MM-DD. */
export function lisbonDay(iso: string | Date): string {
  if (typeof iso === "string" && /^\d{4}-\d{2}-\d{2}$/.test(iso)) return iso;
  return LISBON_DAY.format(typeof iso === "string" ? new Date(iso) : iso);
}

function parts(iso: string) {
  const [y, m, d] = lisbonDay(iso).split("-").map(Number) as [number, number, number];
  return { y, m, d, wd: new Date(Date.UTC(y, m - 1, d)).getUTCDay() };
}

const thisYear = () => Number(lisbonDay(new Date()).slice(0, 4));
const yearSuffix = (y: number) => (y !== thisYear() ? ` ${y}` : "");

/** "Mon 30 Oct" (a day outside the current year adds it: "Thu 30 Oct 2025"). */
export function fmtDate(iso: string | null | undefined): string {
  if (!iso) return "";
  const p = parts(iso);
  return `${WEEKDAYS[p.wd]} ${p.d} ${MONTHS[p.m - 1]}${yearSuffix(p.y)}`;
}

/** "30 Oct" (outside the current year: "30 Oct 2025"). */
export function fmtDay(iso: string | null | undefined): string {
  if (!iso) return "";
  const p = parts(iso);
  return `${p.d} ${MONTHS[p.m - 1]}${yearSuffix(p.y)}`;
}

/** "30 Oct 2026", always with the year. */
export function fmtDayYear(iso: string | null | undefined): string {
  if (!iso) return "";
  const p = parts(iso);
  return `${p.d} ${MONTHS[p.m - 1]} ${p.y}`;
}

const two = (n: number) => String(n).padStart(2, "0");

/** "25/10/2026": the one numeric date format, day first (never month first). */
export function fmtDmy(iso: string | null | undefined): string {
  if (!iso) return "";
  const p = parts(iso);
  return `${two(p.d)}/${two(p.m)}/${p.y}`;
}

/** "10/2026" for a month key ("2026-10"). */
export const fmtMy = (key: string | null | undefined) => (key && /^\d{4}-\d{2}$/.test(key) ? `${key.slice(5, 7)}/${key.slice(0, 4)}` : "");

const fullYear = (y: string) => (y.length === 2 ? 2000 + Number(y) : Number(y));
export const daysInMonth = (y: number, m: number) => new Date(Date.UTC(y, m, 0)).getUTCDate();

/** Day-first text back to YYYY-MM-DD: "25/10/2026", "25-10-26", "25.10" (this year),
 *  "25102026". Null unless it names a real day. */
export function parseDmy(text: string): string | null {
  const t = text.trim();
  const m = /^(\d{1,2})\D+(\d{1,2})(?:\D+(\d{2}|\d{4}))?$/.exec(t) ?? /^(\d{2})(\d{2})(\d{4}|\d{2})?$/.exec(t);
  if (!m) return null;
  const [d, mo, y] = [Number(m[1]), Number(m[2]), m[3] ? fullYear(m[3]) : thisYear()];
  if (mo < 1 || mo > 12 || d < 1 || d > daysInMonth(y, mo)) return null;
  return `${y}-${two(mo)}-${two(d)}`;
}

/** Month text back to a key: "10/2026", "10-26", "102026" → "2026-10". */
export function parseMy(text: string): string | null {
  const m = /^(\d{1,2})\D+(\d{2}|\d{4})$/.exec(text.trim()) ?? /^(\d{2})(\d{4})$/.exec(text.trim());
  if (!m) return null;
  const mo = Number(m[1]);
  return mo >= 1 && mo <= 12 ? `${fullYear(m[2]!)}-${two(mo)}` : null;
}

export { MONTHS as MONTH_SHORT, MONTHS_LONG as MONTH_NAMES };

/** "Wednesday, 22 October" (the greeting line on Today). */
export function fmtDayLong(iso: string): string {
  const p = parts(iso);
  return `${WEEKDAYS_LONG[p.wd]}, ${p.d} ${MONTHS_LONG[p.m - 1]}`;
}

/** "Wednesday" for a day or a timestamp. */
export const weekday = (iso: string) => WEEKDAYS_LONG[parts(iso).wd]!;

/** "14:30" in Lisbon for a UTC timestamp; "" for a plain date. */
export function fmtTime(iso: string | null | undefined): string {
  if (!iso || iso.length <= 10) return "";
  return LISBON_TIME.format(new Date(iso));
}

/** "Mon 30 Oct, 14:30" for a timestamp, "Mon 30 Oct" for a date. */
export function fmtWhen(iso: string | null | undefined): string {
  if (!iso) return "";
  const t = fmtTime(iso);
  return t ? `${fmtDate(iso)}, ${t}` : fmtDate(iso);
}

/** Whole days from day `a` to day `b` (dates or timestamps, compared as Lisbon days). */
export function daysBetween(a: string, b: string): number {
  const x = parts(a);
  const y = parts(b);
  return Math.round((Date.UTC(y.y, y.m - 1, y.d) - Date.UTC(x.y, x.m - 1, x.d)) / DAY);
}

/** "today", "tomorrow", "yesterday", "in 3 days", "3 days ago". `today` is todayLisbon(). */
export function relDays(iso: string | null | undefined, today: string): string {
  if (!iso) return "";
  const n = daysBetween(today, iso);
  if (n === 0) return "today";
  if (n === 1) return "tomorrow";
  if (n === -1) return "yesterday";
  return n > 0 ? `in ${n} days` : `${-n} days ago`;
}

/** A group label for a ledger day: "Today", "Yesterday", else "Mon 20 Oct". */
export function dayName(day: string, today: string): string {
  const n = daysBetween(today, day);
  return n === 0 ? "Today" : n === -1 ? "Yesterday" : fmtDate(day);
}

/** A period key ("2026-10", or any date in it) → "October" in the current year, "Oct 2026"
 *  otherwise. `todayKey` is today's date or period key. */
export function fmtPeriod(key: string, todayKey: string): string {
  const y = Number(key.slice(0, 4));
  const m = Number(key.slice(5, 7));
  return y === Number(todayKey.slice(0, 4)) ? MONTHS_LONG[m - 1]! : `${MONTHS[m - 1]} ${y}`;
}

/** "morning", "afternoon" or "evening" on the Lisbon clock (Today's greeting). */
export function partOfDay(now = new Date()): "morning" | "afternoon" | "evening" {
  const h = Number(LISBON_TIME.format(now).slice(0, 2));
  return h < 12 && h >= 5 ? "morning" : h >= 12 && h < 19 ? "afternoon" : "evening";
}

// ── people and words ────────────────────────────────────────────────────────

/** MCP client names → what the app calls them. */
const CLIENT_NAMES: Record<string, string> = {
  "claude-ai": "Claude app",
  "claude-code": "Claude Code",
  "inbox file": "inbox file",
  paste: "pasted",
};

/** The owner's name (or "You"), "Claude · Claude Code", "Claude · Claude app, work", "System". The MCP
 *  server sends "<client> · <account>" when a config sets BUDGET_ACCOUNT. */
export function fmtActor(actor: string, client?: string | null): string {
  if (actor === "owner") return OWNER_LABEL;
  if (actor === "system") return "System";
  if (!client) return "Claude";
  const [app, ...account] = client.split(" · ");
  const name = app ? (CLIENT_NAMES[app] ?? app) : null;
  return name ? `Claude · ${name}${account.length ? `, ${account.join(" · ")}` : ""}` : "Claude";
}

/** "Continente Hipermercados, S.A." → "Continente Hipermercados": the legal form dropped, for
 *  tight spots (a hero, a button, a chart label). Lists keep the full name. */
export function shortName(name: string): string {
  return name.replace(/[,\s]+(unipessoal[,\s]+)?(lda\.?|limitada|s\.\s?a\.?|sa|unipessoal)$/i, "").trim() || name;
}

/** "https://www.fnac.pt/item/123" → "fnac.pt" (wishlist links). */
export function fmtHost(url: string | null | undefined): string {
  if (!url) return "";
  try {
    return new URL(/^[a-z]+:\/\//i.test(url) ? url : `https://${url}`).hostname.replace(/^www\./, "");
  } catch {
    return url;
  }
}

/** "1 bill", "3 bills" (pass `many` when "s" is wrong). */
export const plural = (n: number, one: string, many = one + "s") => `${n} ${n === 1 ? one : many}`;

/** Cut to `n` characters with an ellipsis, for names and notes inside a sentence. */
export const clip = (s: string, n = 48) => (s.length > n ? s.slice(0, n - 1).trimEnd() + "…" : s);

/** "a", "a and b", "a, b and c". */
export const andList = (xs: string[]) => (xs.length <= 1 ? (xs[0] ?? "") : `${xs.slice(0, -1).join(", ")} and ${xs[xs.length - 1]}`);
