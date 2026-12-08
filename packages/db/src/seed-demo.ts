// `pnpm db:seed-demo`: the demo database (SPEC §9.5), data/budget-demo.db only. Every run
// deletes the file and lives twelve months again, ending today: wallets with opening
// balances, the salary with its split, the meal card per worked day, a bonus four times a
// year, bills, day-to-day spending, a goal, an advance, wishes, an ETF, items, three closed
// periods, an import waiting for review and Claude's own changes. All of it is fictional,
// nobody's real numbers, and all of it is written through the ledger and the ops, as the
// seed (`system` via `seed`) or as Claude, so the demo obeys the same rules as real data.
// A seeded PRNG keeps it reproducible for a given day.

import fs from "node:fs";
import path from "node:path";
import { and, eq, sql } from "drizzle-orm";
import type { Actor, BucketKey } from "@bt/schema";
import { isMainDb, repoRoot } from "./index.ts";
import { migrateDb } from "./migrate.ts";
import * as L from "./ledger.ts";
import { applyBatch, applyOp } from "./ops.ts";
import { activityLog, advance, allocation, bill, category, goal, importLine, item, period, posting, stream, txn, wallet, wish } from "./schema.ts";
import { availableByBucket, walletBalances } from "./totals.ts";
import { periodSummary, safeNow } from "./read.ts";
import { addDays, elapsedShare, periodFor, prevPeriod, today, weekday, type Period } from "./money/periods.ts";
import { isWorkingDay } from "./money/holidays.ts";
import { mealCardLoad } from "./money/mealcard.ts";

process.env.BUDGET_DB = "demo";
// The demo is the same for everyone: it runs on the built-in defaults, never on config/.
process.env.KEEL_CONFIG = "none";
const started = Date.now();

// ── the clock ───────────────────────────────────────────────────────────────
// The ledger stamps "today" from the system clock (a goal's start, a wish's wait, an
// advance's period, the activity log). The seed lives through the year day by day, so it
// moves that clock: `new Date()` and `Date.now()` read the seed's day while real time keeps
// ticking underneath (batch ids stay unique). Dates passed explicitly are untouched.
const RealDate = Date;
const TODAY = today();
let skew = 0;
const ClockDate = function (this: unknown, ...a: unknown[]) {
  if (!new.target) return new RealDate(RealDate.now() + skew).toString();
  return a.length ? Reflect.construct(RealDate, a) : new RealDate(RealDate.now() + skew);
} as unknown as DateConstructor;
Object.setPrototypeOf(ClockDate, RealDate);
Object.defineProperty(ClockDate, "prototype", { value: RealDate.prototype });
Object.defineProperty(ClockDate, "now", { value: () => RealDate.now() + skew });
globalThis.Date = ClockDate;
/** Sets the clock to `day` at hour:min UTC (the same Lisbon day for hours 6-21), never past
 *  the real now: what happens today has already happened. */
const at = (day: string, hour = 12, min = 0) => {
  skew = Math.min(RealDate.UTC(Number(day.slice(0, 4)), Number(day.slice(5, 7)) - 1, Number(day.slice(8, 10)), hour, min), RealDate.now() - 60_000) - RealDate.now();
};

// ── the file ────────────────────────────────────────────────────────────────
const file = path.join(repoRoot(), "data", "budget-demo.db");
if (isMainDb(file)) throw new Error("seed-demo refuses to touch data/budget.db");
for (const f of [file, `${file}-wal`, `${file}-shm`]) {
  try {
    fs.rmSync(f, { force: true });
  } catch (e) {
    console.error(`Could not delete ${path.basename(f)} (${(e as Error).message}). Stop the demo app (pnpm dev:demo) and run again.`);
    process.exit(1);
  }
}
const db = await migrateDb(file);

// ── helpers ─────────────────────────────────────────────────────────────────
let seed = 20261022;
const rnd = () => {
  seed = (seed + 0x6d2b79f5) | 0;
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};
const chance = (p: number) => rnd() < p;
const pick = <T>(xs: readonly T[]): T => xs[Math.floor(rnd() * xs.length)]!;
/** Euros in, cents out, uniformly between min and max. */
const eur = (min: number, max: number) => Math.round((min + rnd() * (max - min)) * 100);
/** Categories whose e-fatura sector refunds VAT: the receipt carries the rate and the NIF, so
 *  the Tax year meters fill. Other expenses carry the NIF with probability `p`. */
const VAT: Record<string, number> = { "Eating out": 13, "Coffee & snacks": 13, Gym: 23, "Transport pass": 6, "Books & culture": 6, "Personal care": 23 };
const receiptOf = (category: string, p = 0.85) => (VAT[category] ? { vatRate: VAT[category], nifOnInvoice: true } : { nifOnInvoice: chance(p) });

function must<T extends object>(what: string, r: L.Result<T>): { ok: true } & T {
  if (!r.ok) throw new Error(`${what}: ${r.error}`);
  return r;
}
async function op(a: Actor, raw: Record<string, unknown>) {
  const r = await applyOp(db, a, raw);
  if (!r.ok) throw new Error(`${String(raw.op)}: ${r.detail}`);
  return r;
}

const SEED: Actor = { actor: "system", via: "seed" };
const DESKTOP: Actor = { actor: "claude", via: "mcp", client: "Claude Desktop · personal" };
const CODE: Actor = { actor: "claude", via: "mcp", client: "Claude Code · work" };
const PASTE: Actor = { actor: "claude", via: "paste", client: "claude.ai" };

const settings = await L.getSettings(db);
const ps = L.periodSettings(settings);
const cur = periodFor(TODAY, ps);
const periods: Period[] = [cur];
while (periods.length < 12) periods.unshift(prevPeriod(periods[0]!.key, ps));
const P = (i: number) => periods[i]!;
/** Day k of period i (k may run past its end or before its start). */
const on = (i: number, k: number) => addDays(P(i).start, k);
/** n days ago, never before the current period (Claude's recent work stays undoable). */
const ago = (n: number) => {
  const d = addDays(TODAY, -n);
  return d < cur.start ? cur.start : d;
};
const indexOf = (d: string) => periods.findIndex((p) => p.start <= d && d < p.end);
const OPEN = addDays(P(0).start, -1);

const wallets = await db.select().from(wallet);
const wid = (name: string) => wallets.find((w) => w.name === name)!.id;
const W = { bank: wid("Bank"), meal: wid("Meal card"), cash: wid("Cash"), revolut: 0, broker: 0 };
const cats = new Map((await db.select().from(category)).map((c) => [c.name, c.id]));
const cat = (n: string) => {
  const id = cats.get(n);
  if (!id) throw new Error(`no category ${n}`);
  return id;
};
const streams = await db.select().from(stream);
const salaryStream = streams.find((s) => s.kind === "salary")!;
const bonusStream = streams.find((s) => s.kind === "bonus")!;
const mealStream = streams.find((s) => s.kind === "meal_card")!;
const dailyByYear = new Map<number, number>();
for (let y = Number(P(0).start.slice(0, 4)); y <= Number(TODAY.slice(0, 4)); y++) dailyByYear.set(y, Number((await L.getParam<number>(db, y, "meal_card_daily_card_eur"))?.value ?? 0));
const dailyEur = (y: number) => dailyByYear.get(y) ?? 0;

/** An ISIN with a valid check digit (letters as 10-35, then Luhn), so the demo ETF passes any check. */
function isin(body: string): string {
  const digits = [...body].map((c) => (/\d/.test(c) ? c : String(c.charCodeAt(0) - 55))).join("");
  let sum = 0;
  for (let i = 0; i < digits.length; i++) {
    let n = Number(digits[digits.length - 1 - i]);
    if (i % 2 === 0) n = n * 2 > 9 ? n * 2 - 9 : n * 2;
    sum += n;
  }
  return body + ((10 - (sum % 10)) % 10);
}

// ── setup, the day before the first period ──────────────────────────────────
at(OPEN, 9, 10);
must("Bank", await L.upsertWallet(db, SEED, { name: "Bank", kind: "bank", openingCents: 235000, openingDate: OPEN, sort: 10 }, W.bank));
must("Meal card", await L.upsertWallet(db, SEED, { name: "Meal card", kind: "meal_card", openingCents: 3820, openingDate: OPEN, sort: 20 }, W.meal));
must("Cash", await L.upsertWallet(db, SEED, { name: "Cash", kind: "cash", openingCents: 6500, openingDate: OPEN, sort: 30 }, W.cash));
W.revolut = must("Revolut", await L.upsertWallet(db, SEED, { name: "Revolut", kind: "bank", openingCents: 12000, openingDate: OPEN, sort: 40 })).id;

must("salary", await L.upsertStream(db, SEED, { name: "Salary", kind: "salary", walletId: W.bank, categoryId: cat("Salary"), amountCents: 145000 }, salaryStream.id));
must("bonus", await L.upsertStream(db, SEED, { name: "Quarterly bonus", kind: "bonus", walletId: W.bank, categoryId: cat("Bonus"), amountCents: 25000, months: [3, 6, 9, 12] }, bonusStream.id));
must("split", await L.setSplitRule(db, SEED, salaryStream.id, [{ target: "fixed", kind: "bills_due" }, { target: "invest", kind: "percent", value: 10 }, { target: "buffer", kind: "percent", value: 10 }, { target: "goals", kind: "goal_needs" }, { target: "extras", kind: "percent", value: 10 }, { target: "flex", kind: "remainder" }]));

type BillSeed = L.BillInput & { key: string };
const BILLS: BillSeed[] = [
  { key: "rent", name: "Rent", kind: "bill", payeePattern: "renda", amountCents: 45000, anchorDay: 1, walletId: W.bank, categoryId: cat("Rent"), note: "T0 near the river, paid by transfer" },
  { key: "power", name: "Electricity & water", kind: "bill", payeePattern: "edp", amountCents: 4600, minCents: 3000, maxCents: 8000, anchorDay: 12, walletId: W.bank, categoryId: cat("Utilities"), autopay: true },
  { key: "net", name: "Internet & phone", kind: "bill", payeePattern: "meo", amountCents: 3299, minCents: 3299, maxCents: 3299, anchorDay: 8, walletId: W.bank, categoryId: cat("Internet & phone"), autopay: true },
  { key: "gym", name: "Gym", kind: "bill", payeePattern: "atlantico", amountCents: 2990, minCents: 2990, maxCents: 2990, anchorDay: 3, walletId: W.bank, categoryId: cat("Gym"), autopay: true, note: "Ginásio Atlântico, monthly plan" },
  { key: "netflix", name: "Netflix", kind: "subscription", payeePattern: "netflix", amountCents: 1199, minCents: 1199, maxCents: 1199, anchorDay: 15, walletId: W.bank, categoryId: cat("Subscriptions"), autopay: true, url: "https://www.netflix.com" },
  { key: "spotify", name: "Spotify", kind: "subscription", payeePattern: "spotify", amountCents: 899, minCents: 899, maxCents: 899, anchorDay: 26, walletId: W.bank, categoryId: cat("Subscriptions"), autopay: true, url: "https://www.spotify.com" },
  { key: "icloud", name: "iCloud+", kind: "subscription", payeePattern: "apple com bill", amountCents: 299, minCents: 299, maxCents: 299, anchorDay: 28, walletId: W.bank, categoryId: cat("Subscriptions"), autopay: true },
  { key: "strava", name: "Strava", kind: "subscription", payeePattern: "strava", amountCents: 5999, minCents: 5999, maxCents: 5999, everyMonths: 12, anchorDay: 14, anchorMonth: 3, walletId: W.bank, categoryId: cat("Subscriptions"), autopay: true, note: "Yearly plan" },
];
const billIds = new Map<string, number>();
for (const { key, ...b } of BILLS) billIds.set(key, must(b.name, await L.upsertBill(db, SEED, b)).id);
const billKey = new Map([...billIds].map(([k, id]) => [id, k]));

must("ownerName", await L.setSetting(db, SEED, "ownerName", "Alex"));
must("claudeAccounts", await L.setSetting(db, SEED, "claudeAccounts", ["personal", "work"]));
must("tax", await L.setSetting(db, SEED, "tax", { firstIncomeYear: 2023 }));

// Old things the demo's owner has, bought before the year starts.
at(OPEN, 9, 40);
must("bike", await L.upsertItem(db, SEED, { name: "Gravel bike", category: "bike", boughtOn: addDays(OPEN, -540), priceCents: 68000, uses: 210, note: "Commutes and weekend rides" }));
must("watch", await L.upsertItem(db, SEED, { name: "GPS watch", category: "watch", boughtOn: addDays(TODAY, -710), priceCents: 44900, warrantyUntil: addDays(TODAY, 20) }));
must("camera", await L.upsertItem(db, SEED, { name: "Mirrorless camera", category: "camera", boughtOn: addDays(OPEN, -140), priceCents: 78000, uses: 140 }));

// ── what happens on given days ──────────────────────────────────────────────
type Ev = { at: number; run: () => Promise<void> };
const events = new Map<string, Ev[]>();
const when = (d: string, hour: number, run: () => Promise<void>) => {
  if (d > TODAY) return;
  events.set(d, [...(events.get(d) ?? []), { at: hour, run }]);
};
const spend = (date: string, payee: string, category: string, cents: number, walletId = W.bank, extra: Partial<L.TxnInput> = {}, a: Actor = SEED) =>
  L.addTransactions(db, a, [{ date, payee, amountCents: cents, kind: "expense", walletId, categoryId: cat(category), ...extra }]);

// Give the year's opening money a job (setup step 7), in the first period.
when(P(0).start, 7, async () => {
  for (const [bucket, cents] of [["buffer", 180000], ["extras", 40000], ["flex", 13500], ["invest", 20000]] as [BucketKey, number][]) must("opening", await L.assignOpening(db, SEED, { to: { bucket }, amountCents: cents, period: P(0).key }));
});

// Rules learned from earlier statements: hits count how often each one was used.
when(on(1, 4), 19, async () => {
  for (const [pattern, name, hits] of [["continente", "Groceries", 9], ["pingo doce", "Groceries", 6], ["lidl", "Groceries", 5], ["bolt", "Transport", 4], ["farmacia", "Health & pharmacy", 3], ["prozis", "Supplements", 3], ["uber eats", "Delivery", 2], ["netflix", "Subscriptions", 2]] as const)
    for (let n = 0; n < hits; n++) must("rule", await L.upsertRule(db, SEED, { pattern, categoryId: cat(name) }));
});

// One-offs in Extras, one or two a month.
const ONE_OFFS: [number, number, string, string, number][] = [
  [0, 15, "Zara", "Clothing", 3995],
  [1, 12, "Bertrand", "Books & culture", 1880],
  [1, 18, "FNAC", "Gifts", 8497],
  [2, 23, "Cinema NOS", "Going out & fun", 740],
  [4, 21, "Decathlon", "Clothing", 5499],
  [5, 17, "CP · Porto to Lisboa", "Travel", 2240],
  [5, 18, "Hostel in Lisboa", "Travel", 6400],
  [5, 19, "CP · Lisboa to Porto", "Travel", 2240],
  [7, 13, "Teatro Municipal", "Going out & fun", 1800],
  [8, 11, "Bertrand", "Books & culture", 2290],
];
for (const [i, k, payee, category, cents] of ONE_OFFS) when(on(i, k), 18, async () => void must(payee, await spend(on(i, k), payee, category, cents, W.bank, { receipt: receiptOf(category, 0.7) })));
when(on(8, 25), 20, async () => void must("steam", await revolutSpend(on(8, 25), "Steam", "Going out & fun", 1999)));
when(on(3, 9), 21, async () => void must("aliexpress", await revolutSpend(on(3, 9), "AliExpress", "Household", 1137)));

// Desk speakers: an item with its purchase.
when(on(3, 21), 17, async () => {
  const r = must("speakers", await spend(on(3, 21), "FNAC", "Gear & electronics", 22900, W.bank, { note: "Desk speakers", receipt: { nifOnInvoice: true } }));
  must("speakers item", await L.upsertItem(db, SEED, { name: "Desk speakers", category: "electronics", boughtOn: on(3, 21), priceCents: 22900, warrantyUntil: addDays(on(3, 21), 3 * 365), txnId: r.ids[0]! }));
});

// A freelance job (Category B): 20% goes to the Tax reserve goal, the rest is assigned.
when(on(6, 12), 16, async () => {
  must("freelance", await L.addTransactions(db, SEED, [{ date: on(6, 12), payee: "Website fix for a café", amountCents: 40000, kind: "income", walletId: W.bank, categoryId: cat("Freelance (Category B)"), note: "Recibo verde" }]));
  must("assign", await L.moveMoney(db, SEED, { from: "unassigned", to: { bucket: "extras" }, amountCents: 16000, reason: "Freelance job" }));
  must("assign", await L.moveMoney(db, SEED, { from: "unassigned", to: { bucket: "buffer" }, amountCents: 16000, reason: "Freelance job" }));
});

// A day off sick (after that month's meal-card load was expected) and a booked holiday week.
when(on(4, 10), 9, async () => void must("sick", await L.addDaysOff(db, SEED, { from: on(4, 10), kind: "sick", note: "Flu" })));
when(on(8, 20), 21, async () => {
  let from = on(9, 10);
  while (weekday(from) !== 1) from = addDays(from, 1);
  must("holiday", await L.addDaysOff(db, SEED, { from, to: addDays(from, 4), kind: "vacation", note: "A week in the Algarve" }));
});
when(on(9, 12), 15, async () => void must("algarve", await spend(on(9, 12), "Alojamento · Lagos", "Travel", 18000)));

// Wishes: dropped, bought, ready, waiting.
when(on(4, 6), 22, async () => {
  const w = must("grinder", await L.upsertWish(db, SEED, { name: "Espresso grinder", priceCents: 19900, url: "https://www.worten.pt" }));
  when(on(5, 3), 21, async () => void must("drop", await L.dropWish(db, SEED, w.id)));
});
when(on(5, 11), 22, async () => {
  const w = must("headphones", await L.upsertWish(db, SEED, { name: "Noise-cancelling headphones", priceCents: 24900, url: "https://www.fnac.pt" }));
  when(on(6, 15), 18, async () => void must("buy", await L.buyWish(db, SEED, { wishId: w.id, date: on(6, 15), walletId: W.bank, categoryId: cat("Gear & electronics") })));
});
when(addDays(TODAY, -42), 22, async () => void must("e-reader", await L.upsertWish(db, SEED, { name: "E-reader", priceCents: 16900, url: "https://www.fnac.pt", note: "For the train and the beach" })));
when(addDays(TODAY, -7), 21, async () => void must("shoes", await L.upsertWish(db, SEED, { name: "Trail running shoes", priceCents: 12900 })));
when(addDays(TODAY, -3), 22, async () => void must("book", await L.upsertWish(db, SEED, { name: "Designing Data-Intensive Applications", priceCents: 4250, url: "https://www.bertrand.pt" })));
when(addDays(TODAY, -4), 20, async () => void (await op(CODE, { op: "upsert_wish", name: "Mechanical keyboard", price: "89", note: "Alex asked to park it on the wishlist" })));

// The Winter trip: Claude sets it up two days before a payday; a kick-start from Extras.
let tripId = 0;
const tripDate = addDays(cur.end, 52);
when(on(8, -2), 20, async () => {
  const r = await op(DESKTOP, { op: "upsert_goal", name: "Winter trip", kind: "trip", target: "1100", targetDate: tripDate, priority: 1, lines: [{ label: "Flights", planned: "280" }, { label: "Stay", planned: "520" }, { label: "Food and getting around", planned: "300" }] });
  tripId = r.id!;
});
when(on(8, 1), 19, async () => void must("kick-start", await L.moveMoney(db, SEED, { from: { bucket: "extras" }, to: { bucket: "goals", goalId: tripId }, amountCents: 12000, reason: "Kick-start the Winter trip" })));

// The new lens: the old one sold, then an advance against Extras (Claude), then the lens.
when(on(10, 19), 18, async () => {
  must("sale", await L.addTransactions(db, SEED, [{ date: on(10, 19), payee: "Old kit lens · OLX", amountCents: 12000, kind: "income", walletId: W.bank, categoryId: cat("Sales") }]));
  must("assign", await L.moveMoney(db, SEED, { from: "unassigned", to: { bucket: "extras" }, amountCents: 12000, reason: "Sold the kit lens" }));
});
when(on(10, 20), 21, async () => void (await op(DESKTOP, { op: "open_advance", amount: "240", from: "extras", reason: "New lens", months: 4 })));
when(on(10, 21), 13, async () => void must("lens", await spend(on(10, 21), "FNAC", "Gear & electronics", 33900, W.bank, { note: "50mm f/1.8 lens", receipt: { nifOnInvoice: true } })));

// Balance checks: an unlogged gap on the meal card before a close.
when(on(10, 27), 21, async () => {
  const bal = (await walletBalances(db)).get(W.meal) ?? 0;
  must("meal card check", await L.setBalance(db, SEED, { walletId: W.meal, date: on(10, 27), balanceCents: bal - 640 }));
});

// Claude's recent work in the current period: a pasted chat, a balance check, drafts for
// review (meal-card movements and a receipt) and a note in the playbook.
when(ago(14), 21, async () => {
  const r = await applyBatch(db, PASTE, { ops: [{ op: "add_transactions", items: [{ date: ago(14), payee: "Taberna da Ribeira", amount: "10,50", wallet: "Meal card", category: "Eating out" }, { date: ago(14), payee: "Pingo Doce", amount: "14,73", wallet: "Meal card", category: "Groceries" }] }] });
  if (r.some((x) => !x.ok)) throw new Error(`paste: ${r.map((x) => x.detail).join("; ")}`);
});
when(ago(10), 20, async () => {
  const bal = (await walletBalances(db)).get(W.cash) ?? 0;
  await op(DESKTOP, { op: "set_balance", wallet: "Cash", date: ago(10), balance: (Math.max(0, bal - 320) / 100).toFixed(2) });
});
when(ago(2), 21, async () => {
  await op(DESKTOP, {
    op: "add_transactions",
    items: [
      { date: ago(3), payee: "Pingo Doce", amount: "18,42", wallet: "Meal card", category: "Groceries", status: "review", note: "From the meal-card movements Alex pasted" },
      { date: ago(3), payee: "Café Central", amount: "1,20", wallet: "Meal card", category: "Coffee & snacks", status: "review" },
      { date: ago(2), payee: "O Charneca", amount: "9,50", wallet: "Meal card", category: "Eating out", status: "review" },
      { date: ago(2), payee: "Farmácia Baptista", amount: "12,85", wallet: "Bank", category: "Health & pharmacy", status: "review", receipt: { vatRate: 6, nifOnInvoice: true, efatura: "saude" }, note: "Read from a receipt photo" },
    ],
  });
});
when(ago(1), 21, async () => {
  const pb = await L.getDoc(db, "playbook");
  const notes = ["- Weekday lunches are on the meal card unless it is short; then the rest goes on Bank as a split.", "- \"Mercado\" is the Mercado do Bolhão: Groceries, usually cash.", "- Bolt and Uber rides are Transport; Prozis orders are Supplements.", "- The bonus months: half to the Winter trip while it is open, half to Extras."].join("\n");
  const body = (pb?.body ?? "").replace(/\([^()\n]* writes here what Claude should know[^)]*\)\.?/, notes);
  await op(DESKTOP, { op: "write_doc", slug: "playbook", body: body.includes(notes) ? body : `${body.trimEnd()}\n\n${notes}\n` });
});

// A statement waiting in the review queue: card payments not logged by hand, plus one line
// that repeats a bill already marked paid (it looks like a duplicate).
when(ago(3), 19, async () => {
  const [paid] = await db
    .select({ date: txn.date, payee: txn.payee, cents: posting.amountCents })
    .from(txn)
    .innerJoin(posting, eq(posting.txnId, txn.id))
    .where(and(eq(txn.status, "posted"), sql`${txn.billId} is not null`, eq(posting.walletId, W.bank), sql`${txn.date} >= ${cur.start}`))
    .orderBy(sql`${txn.date} desc`)
    .limit(1);
  const lines: L.StagedLine[] = [
    { date: ago(9), payee: "COMPRA CONTINENTE PORTO", amountCents: -2347 },
    { date: ago(8), payee: "BOLT.EU/O/2610", amountCents: -620 },
    { date: ago(8), payee: "MB WAY ENVIO", amountCents: -1500 },
    { date: ago(7), payee: "FARMACIA BAPTISTA", amountCents: -890 },
    { date: ago(6), payee: "PROZIS.COM", amountCents: -3149 },
    { date: ago(5), payee: "LEVANTAMENTO ATM", amountCents: -4000 },
    { date: ago(4), payee: "PINGO DOCE PORTO", amountCents: -1236 },
  ];
  if (paid) lines.push({ date: paid.date, payee: `${(paid.payee ?? "Bill").toUpperCase()} DD`, amountCents: paid.cents });
  must("import", await L.stageImport(db, SEED, { walletId: W.bank, lines, fileName: "extrato.csv", source: "upload" }));
});

// ── the ETF: monthly buys through a broker wallet, monthly closes ───────────
let price = 100;
let insId = 0;
const ETF = isin("IE000NWAW01");
for (let i = 3; i < 12; i++) {
  when(on(i, 3), 10, async () => {
    if (!W.broker) {
      W.broker = must("broker", await L.upsertWallet(db, SEED, { name: "Broker", kind: "broker" })).id;
      insId = must("etf", await L.upsertInstrument(db, SEED, { isin: ETF, name: "Northwind All-World UCITS ETF (Acc)", exchange: "XETRA", currency: "EUR", assetClass: "Equity" })).id;
    }
    price = Math.round(price * (1 + 0.008 + (rnd() - 0.5) * 0.05) * 100) / 100;
    const cash = 14500;
    const quantity = Math.floor(((cash - 100) / 100 / price) * 10000) / 10000;
    must("to broker", await L.transfer(db, SEED, { date: on(i, 3), fromWalletId: W.bank, toWalletId: W.broker, amountCents: cash, note: "Monthly investing" }));
    must("buy", await L.recordTrade(db, SEED, { date: on(i, 3), instrumentId: insId, walletId: W.broker, side: "buy", quantity, price, feesCents: 100 }));
    must("price", await L.setPrice(db, SEED, { instrumentId: insId, date: on(i, 3), close: price }));
  });
  const close = i < 11 ? addDays(P(i).end, -1) : addDays(TODAY, -1);
  when(close, 21, async () => {
    if (!insId) return;
    price = Math.round(price * (1 + (rnd() - 0.45) * 0.03) * 100) / 100;
    must("close", await L.setPrice(db, SEED, { instrumentId: insId, date: close, close: price }));
  });
}

// The three most recent full periods are closed, oldest first, two days after they end.
const closes = new Map<string, string>();
for (const i of [8, 9, 10]) {
  const d = addDays(P(i).end, 2) <= TODAY ? addDays(P(i).end, 2) : TODAY;
  closes.set(d, P(i).key);
}

// ── living the year ─────────────────────────────────────────────────────────
const bonusPlan = [["buffer", 25000]] as [BucketKey | "trip", number][];
let bonusN = 0;
const mealCents = new Map<string, number>();
let lastBarber = OPEN;

/** Expected entries due today: incomes (salary, meal card, the bonus) and bills. */
async function confirmDue(d: string) {
  const due = await db.select().from(txn).where(and(eq(txn.status, "expected"), eq(txn.date, d)));
  const offs = await L.daysOffSet(db);
  due.sort((x, y) => (x.streamId ? 0 : 1) - (y.streamId ? 0 : 1) || x.id - y.id);
  let salaryTxn: number | null = null;
  for (const t of due) {
    if (t.streamId === salaryStream.id) {
      must("salary", await L.confirmExpected(db, SEED, t.id));
      salaryTxn = t.id;
    } else if (t.streamId === mealStream.id) {
      // The employer pays for the days actually worked: a sick day added after the load
      // was expected makes the real load smaller (the expected-vs-actual check).
      const load = mealCardLoad({ loadYear: Number(d.slice(0, 4)), loadMonth: Number(d.slice(5, 7)), loadsFor: "current", mode: "per_worked_day", dailyEur, holidays: settings.holidays, daysOff: offs });
      must("meal card", await L.confirmExpected(db, SEED, t.id, { amountCents: load.cents }));
      mealCents.set(d.slice(0, 7), load.cents);
    } else if (t.streamId === bonusStream.id) {
      must("bonus", await L.confirmExpected(db, SEED, t.id));
      const plan: [BucketKey | "trip", number][] = tripId ? [["trip", 12500], ["extras", 12500]] : bonusN % 3 === 0 ? bonusPlan : bonusN % 3 === 1 ? [["invest", 12500], ["extras", 12500]] : [["extras", 25000]];
      bonusN++;
      for (const [to, cents] of plan) must("assign bonus", await L.moveMoney(db, SEED, { from: "unassigned", to: to === "trip" ? { bucket: "goals", goalId: tripId } : { bucket: to }, amountCents: cents, reason: "The quarterly bonus" }));
    } else if (t.billId) {
      const key = billKey.get(t.billId);
      const i = indexOf(d);
      const m = Number(d.slice(5, 7));
      let cents = t.expectedCents ?? undefined;
      if (key === "power") cents = [12, 1, 2].includes(m) ? eur(58, 66) : [6, 7, 8].includes(m) ? eur(38, 45) : eur(42, 52);
      if (key === "netflix" && i >= 8) cents = 1299;
      must(`bill ${key}`, await L.confirmExpected(db, SEED, t.id, { amountCents: cents }));
      // The invoices carry the owner's NIF (housing and general deductions; the gym's VAT refund).
      if (key === "rent" || key === "power" || key === "net" || key === "gym") must("invoice", await L.updateTransaction(db, SEED, t.id, { receipt: key === "gym" ? { vatRate: 23, nifOnInvoice: true } : { nifOnInvoice: true } }));
      if (key === "netflix" && i >= 8) {
        const b = BILLS.find((x) => x.key === "netflix")!;
        if (b.amountCents !== 1299) {
          Object.assign(b, { amountCents: 1299, minCents: 1299, maxCents: 1299 });
          const { key: _k, ...input } = b;
          must("netflix price", await L.upsertBill(db, SEED, input, t.billId));
        }
      }
    }
  }
  if (salaryTxn) {
    // A payslip that adds up to the net (gross base + duodécimos − SS 11% − IRS withheld).
    const gross = 148000;
    const duo = Math.round(gross / 6);
    const ss = Math.round((gross + duo) * 0.11);
    must("payslip", await L.upsertPayslip(db, SEED, { month: d.slice(0, 7), payDate: d, grossBaseCents: gross, duodecimosCents: duo, mealExemptCents: mealCents.get(d.slice(0, 7)) ?? 0, irsWithheldCents: gross + duo - ss - 145000, ssWithheldCents: ss, netCents: 145000, txnId: salaryTxn }));
  }
}

/** A day of ordinary spending: coffee, lunches, groceries, rides. Food goes on the meal card
 *  while it covers the bill, as a split with the bank when it covers part, else on the bank. */
async function spendDay(d: string) {
  const offs = await L.daysOffSet(db);
  const wd = weekday(d);
  const work = isWorkingDay(d, settings.holidays, offs);
  const bal = await walletBalances(db);
  // The card is paced: a reserve for the days left stays on it, and food beyond that goes
  // on the bank. From the first closed period on it never goes past what the Meal card bucket holds.
  const p = periodFor(d, ps);
  const m = await availableByBucket(db, p);
  const reserve = Math.round(m.allocated.meal_card * Math.max(0, 1 - elapsedShare(p, d) - 0.05));
  let cover = Math.max(0, Math.min((bal.get(W.meal) ?? 0) - reserve, indexOf(d) >= 8 ? m.available.meal_card : Infinity));
  let cash = bal.get(W.cash) ?? 0;
  let rev = bal.get(W.revolut) ?? 0;
  const items: L.TxnInput[] = [];
  const nif = (category: string, p: number) => ({ receipt: receiptOf(category, p) });
  const food = (payee: string, category: string, cents: number) => {
    const categoryId = cat(category);
    if (cover >= cents) {
      cover -= cents;
      items.push({ date: d, payee, amountCents: cents, kind: "expense", walletId: W.meal, categoryId, ...nif(category, 0.85) });
    } else if (cover >= 500) {
      items.push({ date: d, payee, amountCents: cents, kind: "expense", walletId: W.meal, splits: [{ walletId: W.meal, categoryId, amountCents: cover }, { walletId: W.bank, categoryId, amountCents: cents - cover }], note: "Meal card ran short", ...nif(category, 0.85) });
      cover = 0;
    } else items.push({ date: d, payee, amountCents: cents, kind: "expense", walletId: W.bank, categoryId, ...nif(category, 0.85) });
  };
  const needCash = async (cents: number) => {
    if (cash >= cents) return;
    must("atm", await L.transfer(db, SEED, { date: d, fromWalletId: W.bank, toWalletId: W.cash, amountCents: 4000, note: "ATM" }));
    cash += 4000;
  };
  const other = (payee: string, category: string, cents: number, walletId = W.bank, p = 0.3) => items.push({ date: d, payee, amountCents: cents, kind: "expense", walletId, categoryId: cat(category), ...nif(category, p) });

  if (work && chance(0.5)) {
    const c = eur(0.8, 1.9);
    if (chance(0.8)) food(pick(["Café Central", "Pastelaria Sol", "Padaria do Largo"]), "Coffee & snacks", c);
    else {
      await needCash(c);
      cash -= c;
      other("Café Central", "Coffee & snacks", c, W.cash, 0);
    }
  }
  if (work && chance(0.3)) food(pick(["Taberna da Ribeira", "O Charneca", "Tasca do Largo", "Restaurante Cidade Velha"]), "Eating out", eur(7.5, 11.5));
  if ((wd === 5 || wd === 6) && chance(0.2)) other(pick(["Sushi Douro", "Pizzaria Bella", "Marisqueira do Cais"]), "Eating out", eur(14, 26), W.bank, 0.6);
  if (wd === 6 && chance(0.85)) food(pick(["Continente", "Lidl", "Continente"]), "Groceries", eur(24, 52));
  if (wd === 3 && chance(0.5)) food("Pingo Doce", "Groceries", eur(10, 24));
  if (wd === 0 && chance(0.25)) {
    const c = eur(5, 13);
    await needCash(c);
    cash -= c;
    other("Mercado Municipal", "Groceries", c, W.cash, 0);
  }
  if (chance(0.045)) food(pick(["Uber Eats", "Glovo"]), "Delivery", eur(11, 18));
  if (chance(0.07)) {
    const c = eur(3.8, 8.5);
    if (chance(0.3)) {
      if (rev < c) {
        must("top-up", await L.transfer(db, SEED, { date: d, fromWalletId: W.bank, toWalletId: W.revolut, amountCents: 5000, note: "Top-up" }));
        rev += 5000;
      }
      rev -= c;
      other(pick(["Bolt", "Uber"]), "Transport", c, W.revolut, 0);
    } else other(pick(["Bolt", "Uber"]), "Transport", c);
  }
  if (chance(0.03)) other("Farmácia Baptista", "Health & pharmacy", eur(5, 17), W.bank, 0.85);
  if (chance(0.03)) other(pick(["Loja Bazar", "IKEA", "Leroy Merlin"]), "Household", eur(4, 22));
  if (Number(d.slice(8, 10)) === 6) other("Prozis", "Supplements", eur(22, 32), W.bank, 1);
  if (wd === 6 && dayGap(lastBarber, d) >= 35) {
    await needCash(1200);
    cash -= 1200;
    lastBarber = d;
    other("Barbearia do Largo", "Personal care", 1200, W.cash, 0);
  }
  if (items.length) must(`spending ${d}`, await L.addTransactions(db, SEED, items));
}
const dayGap = (a: string, b: string) => (RealDate.UTC(+b.slice(0, 4), +b.slice(5, 7) - 1, +b.slice(8, 10)) - RealDate.UTC(+a.slice(0, 4), +a.slice(5, 7) - 1, +a.slice(8, 10))) / 86_400_000;

async function revolutSpend(d: string, payee: string, category: string, cents: number) {
  const rev = (await walletBalances(db)).get(W.revolut) ?? 0;
  if (rev < cents) must("top-up", await L.transfer(db, SEED, { date: d, fromWalletId: W.bank, toWalletId: W.revolut, amountCents: Math.ceil((cents - rev) / 5000) * 5000, note: "Top-up" }));
  return spend(d, payee, category, cents, W.revolut);
}

for (let d = P(0).start; d <= TODAY; d = addDays(d, 1)) {
  at(d, 7, 5);
  if (periods.some((p) => p.start === d)) await L.generateExpected(db, d);
  await confirmDue(d);
  for (const e of (events.get(d) ?? []).sort((x, y) => x.at - y.at)) {
    at(d, e.at, Math.floor(rnd() * 50));
    await e.run();
  }
  at(d, 18, Math.floor(rnd() * 50));
  await spendDay(d);
  const key = closes.get(d);
  if (key) {
    at(d, 21, 30);
    must(`close ${key}`, await L.closePeriod(db, SEED, key));
  }
}

// ── back to today ───────────────────────────────────────────────────────────
skew = 0;
await L.generateExpected(db);
must("setupDone", await L.setSetting(db, SEED, "setupDone", true));

const count = async (q: Promise<{ n: number }[]>) => (await q)[0]?.n ?? 0;
const n = sql<number>`count(*)`;
const byStatus = await db.select({ status: txn.status, n }).from(txn).groupBy(txn.status);
const byActor = await db.select({ actor: activityLog.actor, n }).from(activityLog).groupBy(activityLog.actor);
const bal = await walletBalances(db);
const safe = await safeNow(db);
const sum = await periodSummary(db);
const closed = await db.select({ key: period.key, sentence: period.sentence }).from(period).where(sql`${period.closedAt} is not null`);
const lines = (await db.select({ status: importLine.status, n }).from(importLine).groupBy(importLine.status)).map((r) => `${r.n} ${r.status}`).join(", ");
const money = (c: number) => L.eur(c);

console.log(`demo database: ${file}`);
console.log(`periods ${P(0).key} to ${cur.key}; closed: ${closed.map((c) => c.key).join(", ")}`);
for (const c of closed) console.log(`  ${c.sentence}`);
console.log(`transactions: ${byStatus.map((r) => `${r.n} ${r.status}`).join(", ")}`);
console.log(`allocations: ${await count(db.select({ n }).from(allocation))}, bills: ${await count(db.select({ n }).from(bill))}, goals: ${await count(db.select({ n }).from(goal))}, advances: ${await count(db.select({ n }).from(advance))}, wishes: ${await count(db.select({ n }).from(wish))}, items: ${await count(db.select({ n }).from(item))}`);
console.log(`import lines: ${lines}`);
console.log(`activity: ${byActor.map((r) => `${r.n} ${r.actor}`).join(", ")}`);
console.log(`wallets: ${(await db.select().from(wallet)).map((w) => `${w.name} ${money(bal.get(w.id) ?? 0)}`).join(", ")}`);
console.log(`this period (${sum.period.key}): ${sum.buckets.map((b) => `${b.name} ${money(b.available)} left of ${money(b.planned)}`).join(", ")}; ready to assign ${money(sum.readyToAssign)}`);
console.log(`safe to spend: €${safe.perDayEuros} a day for ${safe.daysLeft} days (${safe.tone}), Extras ${money(safe.extrasAvailable)}, meal card ${money(safe.mealCard)}`);
console.log(`done in ${((RealDate.now() - started) / 1000).toFixed(1)} s`);
(db as unknown as { $client?: { close(): void } }).$client?.close();
