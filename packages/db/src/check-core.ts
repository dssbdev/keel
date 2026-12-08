// `pnpm db:check`: the money rules that must never regress (SPEC §9.6), on a throwaway
// database in the OS temp folder. The pure-function cases live in check-money.ts and run
// first; the tax cases come from check-tax.ts when it exists.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { and, eq, isNull } from "drizzle-orm";
import { migrateDb } from "./migrate.ts";
import * as L from "./ledger.ts";
import * as R from "./read.ts";
import { applyBatch, applyOp } from "./ops.ts";
import { allocation, category, importLine, posting, stream, txn, wallet } from "./schema.ts";
import { availableByBucket, readyToAssign, walletBalances } from "./totals.ts";
import { addDays, periodFor, today } from "./money/periods.ts";
import { checkMoney } from "./check-money.ts";
import { checkImports } from "./check-imports.ts";

// The checks run on the built-in defaults, never on this install's config/ (read lazily, so
// setting this after the imports is early enough).
process.env.KEEL_CONFIG = "none";

const file = path.join(os.tmpdir(), `keel-check-${process.pid}.db`);
const db = await migrateDb(file);
const D = L.OWNER;
const C = { actor: "claude", via: "mcp", client: "keel-check" } as const;
let fails = 0;
const check = async (name: string, fn: () => void | Promise<void>) => {
  try {
    await fn();
    console.log(`ok   ${name}`);
  } catch (e) {
    fails++;
    console.log(`FAIL ${name}\n     ${(e as Error).message.split("\n").join("\n     ")}`);
  }
};
const ok = async (raw: unknown) => {
  const r = await applyOp(db, C, raw);
  assert.ok(r.ok, `${(raw as { op: string }).op} failed: ${r.detail}`);
  return r;
};
const refused = async (raw: unknown, re: RegExp) => {
  const r = await applyOp(db, C, raw);
  assert.ok(!r.ok, `${(raw as { op: string }).op} should have been refused`);
  assert.match(r.detail ?? "", re);
  return r;
};
const wid = async (name: string) => (await db.select().from(wallet).where(eq(wallet.name, name)))[0]!.id;
const bal = async (name: string) => (await walletBalances(db)).get(await wid(name)) ?? 0;
const s = await L.getSettings(db);
const ps = L.periodSettings(s);
const T = today();
const cur = periodFor(T, ps);
const prev = periodFor(addDays(cur.start, -1), ps);
const inPrev = addDays(prev.start, 2);

await checkMoney(check);

await check("1 a transfer nets to zero and refuses categories", async () => {
  const before = (await bal("Bank")) + (await bal("Cash"));
  const r = await ok({ op: "transfer", date: T, from: "Bank", to: "Cash", amount: "50" });
  const ps2 = await db.select().from(posting).where(eq(posting.txnId, r.id!));
  assert.equal(ps2.length, 2);
  assert.equal(ps2[0]!.amountCents + ps2[1]!.amountCents, 0);
  assert.ok(ps2.every((p) => p.categoryId === null));
  assert.equal((await bal("Bank")) + (await bal("Cash")), before);
  await refused({ op: "transfer", date: T, from: "Bank", to: "Cash", amount: 5, category: "Groceries" }, /category|unrecognized/i);
});

await check("2 split postings sum to the total; meal card + bank at the same till works", async () => {
  const r = await ok({ op: "add_transactions", items: [{ date: T, payee: "Continente", amount: "42,40", wallet: "Bank", splits: [{ wallet: "Meal card", category: "Groceries", amount: 30 }, { wallet: "Bank", category: "Groceries", amount: "12.40" }] }] });
  const ps2 = await db.select().from(posting).where(eq(posting.txnId, r.id!));
  assert.equal(ps2.reduce((t, p) => t + p.amountCents, 0), -4240);
  assert.deepEqual(ps2.map((p) => p.amountCents).sort(), [-1240, -3000]);
  await refused({ op: "add_transactions", items: [{ date: T, amount: 10, wallet: "Bank", splits: [{ category: "Groceries", amount: 4 }, { category: "Household", amount: 5 }] }] }, /add up to/);
});

await check("3 a meal-card posting in a non-food category is refused", async () => {
  await refused({ op: "add_transactions", items: [{ date: T, payee: "CP", amount: 3, wallet: "Meal card", category: "Transport" }] }, /meal card/);
});

await check("4 a void leaves balances as before the transaction, and the row stays", async () => {
  const before = await bal("Bank");
  const r = await ok({ op: "add_transactions", items: [{ date: T, payee: "Mistake", amount: 99, wallet: "Bank", category: "Household" }] });
  assert.equal(await bal("Bank"), before - 9900);
  await ok({ op: "void_transaction", txn: r.id, reason: "typo" });
  assert.equal(await bal("Bank"), before);
  const [row] = await db.select().from(txn).where(eq(txn.id, r.id!));
  assert.equal(row?.status, "void");
});

// Salary with the real-database rule (bills_due → Fixed, remainder → Flex) gives Flex a plan.
await ok({ op: "add_transactions", items: [{ date: T, payee: "Employer", amount: 1500, kind: "income", wallet: "Bank", category: "Salary" }] });

await check("5 an advance raises its bucket now, lowers the next N periods, reaches 0; early repayment shortens it", async () => {
  const p = await R.periodSummary(db);
  const flexBefore = p.buckets.find((b) => b.key === "flex")!.available;
  const r = await ok({ op: "open_advance", amount: 200, from: "flex", reason: "New lens", months: 2 });
  const after = await R.periodSummary(db);
  assert.equal(after.buckets.find((b) => b.key === "flex")!.available, flexBefore + 20000);
  const reps = await db.select().from(allocation).where(and(eq(allocation.advanceId, r.id!), eq(allocation.source, "repayment")));
  assert.deepEqual(reps.map((x) => x.amountCents), [-10000, -10000]);
  assert.ok(reps.every((x) => x.period > cur.key));
  const [adv] = await db.select().from((await import("./schema.ts")).advance).where(eq((await import("./schema.ts")).advance.id, r.id!));
  assert.equal((await L.advanceState(db, adv!, s, T)).outstandingCents, 20000);
  assert.equal((await L.advanceState(db, adv!, s, addDays(cur.start, 100))).outstandingCents, 0);
  const r2 = await ok({ op: "open_advance", amount: 300, from: "flex", reason: "Bike service", months: 3 });
  await ok({ op: "repay_advance", advance: r2.id, amount: 150, from: "flex" });
  const left = (await db.select().from(allocation).where(and(eq(allocation.advanceId, r2.id!), eq(allocation.source, "repayment"), isNull(allocation.voidedAt)))).filter((x) => x.period > cur.key);
  assert.deepEqual(left.map((x) => x.amountCents).sort(), [-10000, -5000]);
});

await check("6 a guardrail breach is refused; guardrails.* is refused from Claude", async () => {
  await refused({ op: "open_advance", amount: 5000, from: "flex", reason: "Too much", months: 6 }, /outstanding|planned|more than/i);
  await refused({ op: "open_advance", amount: 50, from: "flex", reason: "Too long", months: 7 }, /month/i);
  await refused({ op: "set_setting", key: "guardrails", value: { maxMonths: 12 } }, /only be changed by the owner in the app/);
  const r = await L.setSetting(db, D, "guardrails", { maxMonths: 6 });
  assert.ok(r.ok);
});

await check("7 a bonus's expected entries land only in its months", async () => {
  const [st] = await db.select().from(stream).where(eq(stream.kind, "bonus"));
  assert.ok((await L.upsertStream(db, D, { name: st!.name, kind: "bonus", walletId: st!.walletId, categoryId: st!.categoryId, amountCents: 30000, months: [2, 5, 8, 11] }, st!.id)).ok);
  for (let m = 1; m <= 12; m++) await L.generateExpected(db, `2027-${String(m).padStart(2, "0")}-10`);
  const [bonus] = await db.select().from(stream).where(eq(stream.kind, "bonus"));
  const rows = await db.select().from(txn).where(and(eq(txn.streamId, bonus!.id), eq(txn.status, "expected")));
  assert.ok(rows.length >= 4, `only ${rows.length} bonus entries`);
  assert.ok(rows.every((r) => [2, 5, 8, 11].includes(Number(r.date.slice(5, 7)))), rows.map((r) => r.date).join(", "));
  assert.ok(rows.every((r) => r.expectedCents === 30000));
});

await check("11 income with no rule stays in ready to assign", async () => {
  const before = await readyToAssign(db, cur);
  await ok({ op: "add_transactions", items: [{ date: T, payee: "OLX", amount: 80, kind: "income", wallet: "Bank", category: "Sales" }] });
  assert.equal(await readyToAssign(db, cur), before + 8000);
});

await check("13 importing the same file twice adds nothing", async () => {
  const csv = "Date;Description;Amount\n" + `${T};PINGO DOCE PORTO;-23,10\n${T};CAFE CENTRAL;-1,20\n`;
  const a = await ok({ op: "import_statement", wallet: "Bank", text: csv, fileName: "bank.csv" });
  assert.match(a.detail ?? "", /^2 lines/);
  const b = await ok({ op: "import_statement", wallet: "Bank", text: csv, fileName: "bank.csv" });
  assert.match(b.detail ?? "", /^0 lines/);
});

await check("14 an import line within ±3 days and ±10% matches an expected entry", async () => {
  const due = addDays(cur.start, 5);
  await ok({ op: "upsert_bill", name: "Vodafone", amount: 30, anchorDay: Number(due.slice(8, 10)), wallet: "Bank", category: "Internet & phone" });
  await L.generateExpected(db, T);
  const exp = (await db.select().from(txn).where(and(eq(txn.status, "expected"), eq(txn.payee, "Vodafone")))).find((x) => x.date >= cur.start && x.date < cur.end);
  assert.ok(exp, "no expected Vodafone entry");
  await ok({ op: "import_statement", wallet: "Bank", text: `Date;Description;Amount\n${addDays(exp.date, 2)};VODAFONE PORTUGAL;-31,50\n` });
  const [line] = await db.select().from(importLine).where(eq(importLine.payee, "VODAFONE PORTUGAL"));
  assert.equal(line?.matchTxnId, exp.id);
  await ok({ op: "review_imports", decisions: [{ line: line!.id, action: "accept" }] });
  const [after] = await db.select().from(txn).where(eq(txn.id, exp.id));
  assert.equal(after?.status, "posted");
});

await check("expected entries follow a bill's new price at once, through the op; a cancelled bill's pending entries go", async () => {
  const pendingVodafone = async () => (await db.select().from(txn).where(and(eq(txn.payee, "Vodafone"), eq(txn.status, "expected")))).filter((x) => x.date >= cur.start);
  assert.ok((await pendingVodafone()).length >= 1, "a pending Vodafone entry for the next period");
  // No generateExpected call here: the op itself brings the pending entries up to date
  // (2026-10-25: a new phone price set through the inbox left today's entry at the old one).
  await ok({ op: "upsert_bill", name: "Vodafone", amount: 35, anchorDay: Number((await pendingVodafone())[0]!.date.slice(8, 10)), wallet: "Bank", category: "Internet & phone" });
  assert.ok((await pendingVodafone()).every((x) => x.expectedCents === 3500));
  await ok({ op: "upsert_bill", name: "Vodafone", amount: 35, anchorDay: Number((await pendingVodafone())[0]!.date.slice(8, 10)), wallet: "Bank", category: "Internet & phone", cancelledOn: T });
  assert.equal((await pendingVodafone()).length, 0);
  const gone = await db.select().from(txn).where(and(eq(txn.payee, "Vodafone"), eq(txn.voidReason, "rescheduled")));
  assert.ok(gone.length >= 1);
});

await check("15 two wallets or categories with the same folded name make a ref fail and name both", async () => {
  await db.insert(wallet).values([{ name: "Poupança", kind: "savings" }, { name: "poupanca", kind: "savings" }]);
  const r = await refused({ op: "set_balance", wallet: "Poupanca", date: T, balance: 10 }, /2 wallets match/);
  assert.match(r.detail ?? "", /Poupança, id \d+; poupanca, id \d+/);
  await db.insert(category).values([{ name: "Café", kind: "expense" }, { name: "CAFE", kind: "expense" }]);
  await refused({ op: "add_transactions", items: [{ date: T, amount: 1, wallet: "Cash", category: "cafe" }] }, /2 expense categorys? match/);
});

await check("19 an atomic batch rolls back on failure, and a dry run writes nothing", async () => {
  const before = await bal("Cash");
  const res = await applyBatch(db, C, { ops: [{ op: "add_transactions", items: [{ date: T, payee: "A", amount: 5, wallet: "Cash", category: "Household" }] }, { op: "add_transactions", items: [{ date: T, payee: "B", amount: 5, wallet: "Nowhere", category: "Household" }] }] });
  assert.ok(res.every((r) => !r.ok), JSON.stringify(res));
  assert.equal(await bal("Cash"), before);
  const dry = await applyBatch(db, C, { dryRun: true, ops: [{ op: "add_transactions", items: [{ date: T, payee: "Dry", amount: 7, wallet: "Cash", category: "Household" }] }] });
  assert.ok(dry[0]?.ok && dry[0].dryRun && dry[0].changes?.length, JSON.stringify(dry));
  assert.equal(await bal("Cash"), before);
  assert.equal((await db.select().from(txn).where(eq(txn.payee, "Dry"))).length, 0);
});

await check("20 undo_batch voids exactly what that batch created", async () => {
  const before = await bal("Cash");
  const keep = await ok({ op: "add_transactions", items: [{ date: T, payee: "Keep", amount: 2, wallet: "Cash", category: "Household" }] });
  const res = await applyBatch(db, C, { ops: [{ op: "add_transactions", items: [{ date: T, payee: "U1", amount: 3, wallet: "Cash", category: "Household" }, { date: T, payee: "U2", amount: 4, wallet: "Cash", category: "Household" }] }, { op: "move_money", from: "unassigned", to: "buffer", amount: 1 }] });
  assert.ok(res.every((r) => r.ok), JSON.stringify(res));
  const batch = res[0]!.batch!;
  await ok({ op: "undo_batch", batch });
  assert.equal(await bal("Cash"), before - 200);
  const [k] = await db.select().from(txn).where(eq(txn.id, keep.id!));
  assert.equal(k?.status, "posted");
  assert.equal((await db.select().from(allocation).where(and(eq(allocation.batchId, batch), isNull(allocation.voidedAt)))).length, 0);
});

await check("12 close sweeps and rolls per the rules, writes the snapshot and locks; reopening voids the close", async () => {
  await ok({ op: "add_transactions", items: [{ date: inPrev, payee: "Employer", amount: 1000, kind: "income", wallet: "Bank", category: "Salary" }, { date: inPrev, payee: "Lidl", amount: 100, wallet: "Bank", category: "Groceries" }] });
  await ok({ op: "move_money", period: prev.key, from: "flex", to: "extras", amount: 50 });
  const before = await availableByBucket(db, prev);
  const flexLeft = before.available.flex;
  const fixedLeft = before.available.fixed;
  assert.ok(flexLeft > 0 && fixedLeft >= 0);
  const r = await ok({ op: "close_period", period: prev.key });
  assert.match(r.detail ?? "", /spent of/);
  const closed = await availableByBucket(db, prev);
  assert.equal(closed.available.flex, 0);
  assert.equal(closed.available.extras, 0);
  const nextAllocs = (await db.select().from(allocation).where(and(eq(allocation.period, cur.key), isNull(allocation.voidedAt)))).filter((a) => a.source === "sweep" || a.source === "rollover");
  const refs = await (await import("./totals.ts")).loadRefs(db);
  const to = (k: string) => nextAllocs.filter((a) => refs.buckets.get(a.bucketId)?.key === k).reduce((t, a) => t + a.amountCents, 0);
  assert.equal(to("buffer"), flexLeft + fixedLeft, "Flex and Fixed leftovers sweep to Buffer");
  assert.equal(to("extras"), 5000, "extras roll over");
  const snap = await db.select().from((await import("./schema.ts")).snapshot).where(eq((await import("./schema.ts")).snapshot.period, prev.key));
  assert.equal(snap.length, 1);
  await refused({ op: "add_transactions", items: [{ date: inPrev, payee: "Late", amount: 1, wallet: "Cash", category: "Household" }] }, /closed/);
  const lidl = (await db.select().from(txn).where(eq(txn.payee, "Lidl")))[0]!;
  await refused({ op: "void_transaction", txn: lidl.id, reason: "x" }, /closed/);
  assert.ok(!(await L.reopenPeriod(db, C, prev.key)).ok, "Claude can't reopen");
  assert.ok((await L.reopenPeriod(db, D, prev.key)).ok);
  assert.equal((await availableByBucket(db, prev)).available.flex, flexLeft);
  await ok({ op: "add_transactions", items: [{ date: inPrev, payee: "Late", amount: 1, wallet: "Cash", category: "Household" }] });
});

await check("briefing and check_afford answer from the ledger", async () => {
  const b = await R.briefing(db);
  assert.equal(b.period.key, cur.key);
  assert.ok(typeof b.safeToSpend.perDay === "number");
  const a = await R.checkAffordNow(db, { amountCents: 2000 });
  assert.ok(a.sentence.length > 10);
});

const tax = path.join(import.meta.dirname, "check-tax.ts");
if (fs.existsSync(tax)) {
  const mod = (await import(pathToFileURL(tax).href)) as { checkTax?: (c: typeof check, d: typeof db) => Promise<void> };
  await mod.checkTax?.(check, db);
}

// Last: it adds its own "(check)" wallets and import lines.
await checkImports(check, db);

(db as unknown as { $client: { close(): void } }).$client.close();
for (const f of [file, `${file}-wal`, `${file}-shm`]) {
  try {
    fs.rmSync(f, { force: true });
  } catch {} // Windows may still hold the file for a moment; it's in the temp folder
}
console.log(fails ? `\n${fails} failing` : "\nall passing");
process.exit(fails ? 1 : 0);
