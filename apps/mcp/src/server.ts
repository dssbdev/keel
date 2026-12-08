import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
import { ACTORS, BUCKET_KEYS, IMPORT_LINE_STATUSES, Money, Op, OP_NAMES, PeriodKey, Ref, TXN_KINDS, TXN_STATUSES, When, type Actor, type OpName, type OpResult } from "@bt/schema";
import { dbFile, isMainDb, repoRoot } from "@bt/db";
import { nameOwner } from "@bt/db/config";
import { bill, importBatch, importLine } from "@bt/db/schema";
import { snapshotSoon, writeSnapshot } from "@bt/db/inbox";
import { migrateDb } from "@bt/db/migrate";
import { applyBatch, applyOp } from "@bt/db/ops";
import { actorLabel, closePlan, eur, generateExpected, needCategory, needGoal, needWallet } from "@bt/db/ledger";
import { billsDueWithin, briefing, checkAffordNow, findTransactions, listActivity, listCategories, listStreams, listWallets, pendingExpected, periodSummary, summarizeSpending, walletBalances, type TxnView } from "@bt/db/read";
import { plansView, waitingSaved } from "@bt/db/read-plans";
import { weekLine } from "@bt/db/read-week";
import type { AffordInput } from "@bt/db/money/afford";
import { parseMoney } from "@bt/db/money/parse";
import { addDays, today as lisbonToday } from "@bt/db/money/periods";
import type { Scenario } from "@bt/db/money/projection";

// The MCP server `keel` (stdio): how Claude Desktop and Claude Code on this machine read
// and record the owner's money. It opens the same SQLite file as the app (WAL), so it
// works with the app closed. Reads go through packages/db/src/read*.ts, the same functions
// as the pages; every write tool is one op of packages/schema/src/ops.ts applied by applyOp,
// so the meal-card rule, the closed-period lock and the activity log behave as in the app.
// Writes are logged as Claude's, with the client named in the MCP handshake plus
// BUDGET_ACCOUNT. stdout is the protocol channel: diagnostics go to stderr only.

// A stray console.log (here or in a dependency) would corrupt the protocol: send it to stderr.
console.log = console.info = console.debug = console.error;

// Work from the repo whatever folder the client starts the server in (a Claude config has no
// cwd). A relative BUDGET_DB given by the caller is resolved against the caller's folder
// first; the root .env (the app's, see apps/web/scripts/dev.mjs) fills only what is unset.
const given = process.env.BUDGET_DB?.trim();
if (given && given !== "demo") process.env.BUDGET_DB = path.resolve(given);
process.chdir(repoRoot(path.dirname(fileURLToPath(import.meta.url))));
if (fs.existsSync(".env")) process.loadEnvFile(".env");

const APP_URL = (process.env.BUDGET_URL?.trim() || "http://localhost:3102").replace(/\/+$/, "");
const FILE = dbFile();
const db = await migrateDb(FILE);
await generateExpected(db);

const INSTRUCTIONS = [
  "Keel is {owner}'s personal money app: wallets, buckets and split rules, bills, goals, advances (credit from future me), a wishlist, a portfolio, net worth and a tax-year estimate. Call get_briefing first in every session: it returns the playbook ({owner}'s standing instructions), safe to spend, the period by bucket, what is due, the review queue, goals, advances, recent activity, and the wallets and categories you can name.",
  "Never invent numbers: every amount you say comes from a tool. Results give money as integer cents (fields named cents or ending in Cents) with the euro text beside them (eur, …Eur). Amounts you send are euros with cents (12.4 or \"12,40\") and always positive: kind gives the direction (expense or income). Dates are YYYY-MM-DD in Lisbon time.",
  "Bank statements go through import_statement and wait in the review queue (list_imports, then review_imports on {owner}'s decisions): nothing posts until {owner} confirms. A direct instruction from {owner} (\"I paid 12,40 for lunch with the meal card\") posts at once, marked as yours. Meal-card movements and receipts go in with status review; for receipt photos prefer the gemini bridge's gemini_read when it is available.",
  "Refs (wallet, category, goal, bill, stream, wish, instrument) are an id or the exact name, accent-blind; a ref that fits two is refused and names both: use the id. Every write takes dryRun: true to show what would change. Every write result carries its batch id: undo_batch takes that whole batch back. close_period is a dry run here unless you pass dryRun: false, which you do only when {owner} says to close.",
  "You record money; you never move real money, and you never advise on investments or tax moves.",
].join("\n\n");

const server = new McpServer({ name: "keel", version: "0.1.0" }, { instructions: nameOwner(INSTRUCTIONS) });

// Texts for Claude name the owner as {owner}: the name from config/keel.config.json (or "the
// owner") is filled in here, where every tool and prompt is registered.
const registerTool = server.registerTool.bind(server) as (...a: unknown[]) => unknown;
server.registerTool = ((name: string, cfg: { description?: string }, cb: unknown) => registerTool(name, { ...cfg, description: cfg.description && nameOwner(cfg.description) }, cb)) as typeof server.registerTool;
const registerPrompt = server.registerPrompt.bind(server) as (...a: unknown[]) => unknown;
server.registerPrompt = ((name: string, cfg: { description?: string }, cb: unknown) => registerPrompt(name, { ...cfg, description: cfg.description && nameOwner(cfg.description) }, cb)) as typeof server.registerPrompt;

/** Who is writing: Claude, through MCP, named by the client's handshake ("claude-ai" is the
 *  desktop app, "claude-code" the CLI) plus BUDGET_ACCOUNT when the config sets it. */
function actor(): Actor {
  const name = server.server.getClientVersion()?.name?.trim() || "mcp";
  const account = process.env.BUDGET_ACCOUNT?.trim();
  return { actor: "claude", via: "mcp", client: account ? `${name} · ${account}` : name };
}

// ── output ──────────────────────────────────────────────────────────────────
/** Every integer `cents` / `…Cents` field gets its euro text beside it (`eur` / `…Eur`). */
function withEur(v: unknown): unknown {
  if (!v || typeof v !== "object" || Array.isArray(v)) return v;
  const out: Record<string, unknown> = {};
  for (const [k, x] of Object.entries(v)) {
    out[k] = x;
    if (typeof x === "number" && Number.isInteger(x) && (k === "cents" || k.endsWith("Cents"))) out[k === "cents" ? "eur" : `${k.slice(0, -5)}Eur`] = eur(x);
  }
  return out;
}
const json = (data: unknown) => JSON.stringify(data, (_k, v: unknown) => (v === null ? undefined : withEur(v)), 2);
const ok = (data: unknown) => ({ content: [{ type: "text" as const, text: json(data) }] });
const err = (error: string) => ({ ...ok({ ok: false, error }), isError: true });
const READ = { readOnlyHint: true, openWorldHint: false };

/** A ref resolved for a read filter, or an error Claude can act on (never a guess). */
const must = <T>(r: T | string): T => {
  if (typeof r === "string") throw new Error(r);
  return r;
};

const txnOut = (t: TxnView) => ({
  id: t.id,
  date: t.date,
  kind: t.kind,
  status: t.status,
  payee: t.payee,
  note: t.note,
  amountCents: t.amountCents,
  postings: t.postings.map((p) => ({ wallet: p.walletName, category: p.categoryName, bucket: p.bucket, amountCents: p.amountCents, memo: p.memo })),
  goal: t.goalId,
  by: t.actorLabel,
  via: t.via,
  source: t.source,
  batch: t.batchId,
  vatRate: t.vatRate,
  nifOnInvoice: t.nifOnInvoice,
  efatura: t.efatura,
  expectedCents: t.expectedCents,
  refundOf: t.refundOf,
  bill: t.billId,
  stream: t.streamId,
  voidReason: t.voidReason,
});

// ── the snapshot (data/snapshot.json, main database only) ─────────────────────
let wrote = false;
function changed() {
  wrote = true;
  snapshotSoon(db);
}

// ── writes: one tool per op, generated from the contract ────────────────────
/** The op's own zod object without `op`, so the tool takes exactly what the op takes (a strict
 *  op like transfer stays strict: a stray category is refused, not dropped), with notes added
 *  to its fields. Validation stays the op's own. */
function opInput(name: OpName, notes: Record<string, string | undefined>) {
  const schema = Op.options.find((o) => o.shape.op.value === name) as unknown as z.ZodObject<z.ZodRawShape> | undefined;
  if (!schema) throw new Error(`Unknown op ${name}`);
  const base = schema.omit({ op: true });
  return base.extend(Object.fromEntries(Object.entries(base.shape).flatMap(([k, s]) => (notes[k] ? [[k, (s as z.ZodType).describe(nameOwner(notes[k]))]] : []))));
}

const WALLET = "Wallet: id or exact name, e.g. Bank, Meal card, Cash (get_briefing lists them).";
const CATEGORY = "Category: id or exact name, accent-blind, e.g. Eating out, Groceries (get_briefing lists them).";
const EUROS = "Euros, positive: 12.4 or \"12,40\".";
const TARGET = "A bucket (fixed, flex, extras, invest, buffer, goals), or a goal as \"goal:<name or id>\" or { goal: <ref> }.";

/** Notes for fields that mean the same in every op. */
const FIELD: Record<string, string> = {
  dryRun: "true: report exactly what would change and write nothing.",
  date: "YYYY-MM-DD, Lisbon time.",
  amount: `${EUROS} kind (where there is one) gives the direction.`,
  wallet: WALLET,
  category: CATEGORY,
  goal: "Goal: id or exact name.",
  period: "Period key YYYY-MM (get_briefing names the current one).",
  txn: "Transaction id (find_transactions).",
  entry: "Expected entry id (get_briefing, get_period).",
  note: "Free text.",
};

type Write = { title: string; description: string; notes?: Record<string, string>; destructive?: boolean };

const WRITES: Record<OpName, Write> = {
  add_transactions: {
    title: "Record transactions",
    description:
      "Record spending or income: one or more transactions, each with a date, an amount (euros, positive), a wallet and a category, or splits across wallets and categories that add up to the amount (meal card + bank at one till). Status review for drafts (meal-card text, receipts); a direct instruction from {owner} posts. The meal card takes food categories only.",
    notes: { items: "Each: { date, payee?, amount, kind? (expense by default, or income), wallet, category, note?, status? (posted | review), goal?, splits?: [{ wallet?, category, amount, memo? }] summing to amount, receipt?: { vatRate (6 | 13 | 23), nifOnInvoice, efatura }, refundOf? (the expense's txn id), externalId? (skipped when already recorded) }." },
  },
  update_transaction: { title: "Edit a transaction", description: "Edit a posted or review transaction: date, payee, note, status (review → posted), goal, receipt fields; amount, wallet or category only when it has one posting. Refused inside a closed period." },
  void_transaction: { title: "Void a transaction", description: "Void a transaction with a reason: it drops out of every sum and the row stays. Refused inside a closed period.", destructive: true },
  transfer: { title: "Transfer between wallets", description: "Record money moved between two of {owner}'s wallets (bank → cash, bank → savings or the broker). No category; the meal card can't take part. Recording only: it never moves real money.", notes: { from: WALLET, to: WALLET } },
  confirm_expected: { title: "Confirm an expected entry", description: "Confirm an expected entry (salary, meal card load, a bonus, a bill) with the actual amount and date; income is then split into buckets by its rule. Amount and date default to the expected ones." },
  skip_expected: { title: "Skip an expected entry", description: "Skip an expected entry that won't happen: it is voided with the reason and never comes back." },
  set_balance: { title: "Set a wallet's real balance", description: "Reconcile a wallet with its real balance on a date. The difference becomes a visible adjustment: Unlogged spending when money is missing, Found money when there is more.", notes: { balance: "The real balance in euros on that date." } },
  import_statement: {
    title: "Stage a statement",
    description: "Stage a bank statement (CSV text, or a file path on this PC) for review. Nothing posts: the lines wait in the review queue (list_imports) for review_imports. Re-importing the same lines adds nothing.",
    notes: { text: "The statement as CSV text with a header row (date, description, amount or debit/credit).", path: "A statement file on this PC, instead of text.", profile: "An import profile saved in the app (optional)." },
  },
  review_imports: {
    title: "Decide staged lines",
    description: "Decide staged statement lines, on {owner}'s decisions: accept (the suggested category or the matched expected entry), change (another category), split (splits), or reject (never asked about again). Accepting posts the transaction and teaches a payee rule.",
    notes: { decisions: "Each: { line (id from list_imports), action: accept | change | split | reject, category?, matchTo? (an expected entry id), splits?: [{ category, amount }] }." },
  },
  upsert_rule: { title: "Teach a rule", description: "Teach a categorisation rule: a payee pattern maps to a category, optionally only on one wallet.", notes: { pattern: "Part of the payee as statements write it, e.g. continente." } },
  move_money: { title: "Move money between buckets", description: "Give money another job in a period: move it between buckets, into or out of a goal, or from unassigned (ready to assign).", notes: { from: `${TARGET} Or "unassigned".`, to: TARGET } },
  set_split_rule: {
    title: "Set a split rule",
    description: "Set how a stream's income is divided into buckets: ordered lines { target, kind, value? } with kind fixed_amount (euros), percent, bills_due, goal_needs or remainder (last). stream null = the shared rule for extras.",
    notes: { stream: "Stream: id or exact name; null for the extras rule.", lines: `Ordered lines; target is ${TARGET}` },
  },
  upsert_stream: { title: "Add or change an income stream", description: "Add or change an income stream (salary, meal_card, bonus, extra): wallet, category, amount, months, the meal card's mode, loadsFor and load day, categoryB for freelance income.", notes: { stream: "Stream to change: id or exact name (found by name when left out)." } },
  upsert_bill: { title: "Add or change a bill", description: "Add or change a bill or subscription: amount with an optional min/max band, every N months from an anchor day (and month), wallet, category, autopay, a payee pattern for matching imports, started and cancelled dates.", notes: { bill: "Bill to change: id or exact name (found by name when left out)." } },
  upsert_goal: { title: "Add or change a goal", description: "Add or change a goal (trip, purchase, buffer, other): target, date, priority, status, an optional vault note and planned lines.", notes: { goal: "Goal to change: id or exact name (found by name when left out).", target: EUROS } },
  open_advance: { title: "Open an advance", description: "Open an advance (credit from future me) into Flex or Extras: +amount now, repaid in installments from the next N periods. Refused past the guardrails, with the guardrail named. Only when {owner} asks for one.", notes: { from: "The bucket that gets the money now: flex or extras.", months: "Installments, one per period." } },
  repay_advance: { title: "Repay an advance early", description: "Repay an advance early from a bucket, a goal or ready to assign; it settles the last installments first, so the schedule gets shorter.", notes: { advance: "Advance id (list_plans).", from: `${TARGET} Or "unassigned".` } },
  upsert_wish: { title: "Add or change a wish", description: "Add or change a wish (name, price, url, optional goal). It waits 7 days under €50 and 30 days from €50 before it is ready.", notes: { wish: "Wish to change: id or exact name (found by name when left out).", price: EUROS } },
  buy_wish: { title: "Buy a wish", description: "Record buying a wish: creates the expense on the wallet (the amount defaults to the wish's price) and marks the wish bought.", notes: { wish: "Wish: id or exact name." } },
  drop_wish: { title: "Drop a wish", description: "Drop a wish; it counts toward what was not spent this year.", notes: { wish: "Wish: id or exact name." } },
  upsert_instrument: { title: "Add or change an instrument", description: "Add or change an instrument by ISIN (name, Yahoo symbol, exchange, currency, asset class, optional target %). Record keeping only." },
  record_trade: { title: "Record a trade", description: "Record a buy or sell {owner} made: date, instrument, broker wallet, quantity, price in the instrument's currency, FX to EUR, fees. The broker wallet is created with the first trade. Never suggest what to buy or sell.", notes: { instrument: "Instrument: ISIN, Yahoo symbol, id or exact name.", fees: "Fees in euros." } },
  record_dividend: { title: "Record a dividend", description: "Record a dividend received: gross, withheld, country, currency, FX.", notes: { instrument: "Instrument: ISIN, Yahoo symbol, id or exact name.", gross: "Gross in euros.", withheld: "Withheld tax in euros." } },
  set_price: { title: "Set a price", description: "Set a manual closing price for an instrument on a date (it wins over Yahoo for that date).", notes: { instrument: "Instrument: ISIN, Yahoo symbol, id or exact name.", close: "The close in the instrument's currency." } },
  upsert_item: { title: "Add or change an item", description: "Add or change an item {owner} owns: category, bought on, price, depreciation method, uses, warranty, sold on and for.", notes: { item: "Item to change: id or exact name (found by name when left out).", price: EUROS } },
  add_day_off: { title: "Add days off", description: "Add days off (vacation, sick, other) from a date to an optional end date: they lower the working days and the meal card load.", notes: { from: "First day off, YYYY-MM-DD.", to: "Last day off (inclusive); one day when left out." } },
  upsert_payslip: { title: "Add or change a payslip", description: "Add or change one month's payslip: gross base, duodécimos, meal card parts, bonus, IRS and SS withheld, net, and the salary transaction it belongs to. Amounts in euros.", notes: { month: "YYYY-MM.", txn: "The salary transaction id." } },
  close_period: {
    title: "Close a period (dry run by default)",
    description:
      "Month close: sweeps and rolls the leftovers into the next period, takes the net-worth snapshot, writes the month's sentence and locks the period. Through this server it is a dry run unless dryRun: false is passed; the dry run returns the moves and the sentence. Close only when {owner} says so; reopening is {owner}'s, in the app.",
    notes: { dryRun: "Defaults to true here. Pass false only when {owner} says to close.", note: "An optional note for the month." },
    destructive: true,
  },
  write_doc: { title: "Write a doc", description: "Create or replace a doc by slug, such as the playbook ({owner}'s standing instructions for Claude). Replaces the whole body.", notes: { slug: "e.g. playbook." } },
  set_setting: { title: "Change a setting", description: "Change one setting by key (ownerName, periodMode, payday, holidays, wishWait, close, tax, reservePct, hoursPerDay, projectionRates, claudeAccounts, paramsCheckedYear). Object values are merged. guardrails is refused: {owner} changes those in the app." },
  undo_batch: { title: "Undo a batch", description: "Take back one batch: voids exactly the transactions, allocations, advances and trades it created (confirmed expected entries go back to expected, decided import lines back to the queue). Refused inside a closed period.", notes: { batch: "The batch id a write returned (list_activity shows them too)." } },
};

const IMPORTS_URL = `${APP_URL}/imports`;
const withUrl = (r: OpResult) => (r.ok && r.entity === "import" ? { ...r, url: IMPORTS_URL } : r.ok && r.entity === "period" && typeof r.ref === "string" ? { ...r, url: `${APP_URL}/month/${r.ref}/close` } : r);

function reply(r: OpResult, extra: Record<string, unknown> = {}) {
  if (r.ok && !r.dryRun) changed();
  return { ...ok({ ...withUrl(r), ...extra }), isError: !r.ok };
}

async function write(name: OpName, args: Record<string, unknown>) {
  if (name !== "close_period") return reply(await applyOp(db, actor(), { ...args, op: name }));
  // close_period is a dry run unless Claude passes dryRun: false (SPEC §5): the preview adds
  // the moves and the sentence the app's Close page shows.
  const dryRun = args.dryRun !== false;
  const r = await applyOp(db, actor(), { ...args, op: name, dryRun });
  if (!dryRun || !r.ok) return reply(r);
  const plan = await closePlan(db, String(args.period));
  return reply(r, { plan: { sentence: plan.sentence, moves: plan.moves, netWorthCents: plan.netWorth.netWorthCents }, next: nameOwner("Nothing was written. Call close_period again with dryRun: false once {owner} says to close.") });
}

for (const name of OP_NAMES) {
  const w = WRITES[name];
  server.registerTool(name, { title: w.title, description: w.description, inputSchema: opInput(name, { ...FIELD, ...w.notes }), annotations: { readOnlyHint: false, destructiveHint: !!w.destructive, openWorldHint: false } }, async (args) => write(name, args as Record<string, unknown>));
}

server.registerTool(
  "apply_ops",
  {
    title: "Apply several ops",
    description:
      "Apply several changes in one call (e.g. a month of meal-card movements): each item is an op object, the same fields as the matching write tool plus its op name. Atomic by default: one failure rolls the whole batch back. One batch id for all of them, so undo_batch takes them back together. A batch holding close_period runs as a dry run unless that op says dryRun: false.",
    inputSchema: {
      ops: z.array(z.looseObject({ op: z.string().describe(`The op name: ${OP_NAMES.join(", ")}.`) })).min(1).max(500),
      atomic: z.boolean().optional().describe("Default true: all or nothing. false applies each op on its own and reports each."),
      dryRun: z.boolean().optional().describe("true: report what the whole batch would change and write nothing."),
    },
    annotations: { readOnlyHint: false, destructiveHint: true, openWorldHint: false },
  },
  async ({ ops, atomic, dryRun }) => {
    const closeDry = ops.some((o) => o.op === "close_period" && o.dryRun !== false);
    const list = ops.map((o) => (o.op === "close_period" && o.dryRun !== false ? { ...o, dryRun: true } : o));
    const results = await applyBatch(db, actor(), { ops: list }, { atomic, dryRun });
    const good = results.filter((r) => r.ok).length;
    const dry = results.some((r) => r.dryRun);
    const batch = !dry && good ? results.find((r) => r.ok && r.batch)?.batch : undefined;
    if (batch) changed();
    const note = closeDry ? "close_period ran as a dry run (the default here), so the whole batch did: nothing was written." : undefined;
    return { ...ok({ batch, atomic: atomic ?? true, dryRun: dry || undefined, ok: good, failed: results.length - good, note, results: results.map(withUrl) }), isError: good === 0 };
  },
);

// ── reads ───────────────────────────────────────────────────────────────────
server.registerTool(
  "get_briefing",
  {
    title: "Briefing",
    description:
      "Call first in every session. The playbook ({owner}'s standing instructions), today, safe to spend (per day, Extras, the meal card), the period by bucket, ready to assign, bills due within 14 days, pending expected entries, the review queue count, goals' pace, advances outstanding, ready wishes, net worth with its change since the last snapshot, the last 25 activity rows, and the wallets, categories and streams you can name in writes.",
    inputSchema: {},
    annotations: READ,
  },
  async () => {
    const today = lisbonToday();
    const [b, wallets, balances, expense, income, streams] = await Promise.all([briefing(db, today), listWallets(db), walletBalances(db, today), listCategories(db, { kind: "expense" }), listCategories(db, { kind: "income" }), listStreams(db)]);
    return ok({
      loggedAs: actorLabel(actor()),
      app: APP_URL,
      ...b,
      refs: {
        wallets: wallets.map((w) => ({ id: w.id, name: w.name, kind: w.kind, foodOnly: w.scope === "food" || undefined, balanceCents: balances.get(w.id) ?? 0 })),
        expenseCategories: expense.map((c) => ({ id: c.id, name: c.name, bucket: c.bucketKey, mealCard: c.mealCard || undefined, oneOff: c.oneOff || undefined })),
        incomeCategories: income.map((c) => ({ id: c.id, name: c.name })),
        streams: streams.filter((s) => s.active).map((s) => ({ id: s.id, name: s.name, kind: s.kind, amountCents: s.amountCents })),
      },
    });
  },
);

server.registerTool(
  "get_period",
  {
    title: "Period",
    description: "One period (default: the current one): plan against actual by bucket and category, income arrived against expected, ready to assign, bills still due, the pending expected entries dated in it, and whether it is closed (with its sentence).",
    inputSchema: { period: PeriodKey.optional().describe("YYYY-MM; default the current period.") },
    annotations: READ,
  },
  async ({ period }) => {
    const sum = await periodSummary(db, period);
    const p = sum.period;
    const expected = (await pendingExpected(db, addDays(p.end, -1))).filter((e) => e.date >= p.start);
    return ok({
      period: p,
      current: sum.current,
      closed: sum.closed,
      sentence: sum.sentence,
      elapsedShare: Math.round(sum.elapsedShare * 1000) / 1000,
      daysLeft: sum.daysLeft,
      buckets: sum.buckets.map((b) => ({ bucket: b.key, name: b.name, plannedCents: b.planned, spentCents: b.spent, availableCents: b.available, spentShare: b.spentShare === null ? null : Math.round(b.spentShare * 1000) / 1000, tone: b.tone })),
      readyToAssignCents: sum.readyToAssign,
      income: { arrivedCents: sum.income.arrived, expectedCents: sum.income.expected },
      assignedCents: sum.assigned,
      spentCents: sum.spent,
      billsStillDueCents: sum.billsStillDue,
      byCategory: sum.byCategory.map((c) => ({ category: c.name, bucket: c.bucketKey, spentCents: c.spent })),
      expectedEntries: expected.map((e) => ({ entry: e.id, date: e.date, kind: e.kind, payee: e.payee, cents: e.cents, wallet: e.walletName, bill: e.billId, stream: e.streamId, overdue: e.overdue || undefined })),
      url: `${APP_URL}/month/${p.key}`,
    });
  },
);

server.registerTool(
  "find_transactions",
  {
    title: "Find transactions",
    description: "Transactions with their postings, newest first. Filters: text (payee or note), from/to dates (inclusive), wallet, category, bucket, status (default posted, review and expected), kind, goal, batch, min/max (euros, on the absolute amount).",
    inputSchema: {
      text: z.string().trim().min(1).optional().describe("Part of the payee or note."),
      from: When.optional().describe("From this date, inclusive."),
      to: When.optional().describe("To this date, inclusive."),
      wallet: Ref.optional().describe(WALLET),
      category: Ref.optional().describe(CATEGORY),
      bucket: z.enum(BUCKET_KEYS).optional(),
      status: z.union([z.enum(TXN_STATUSES), z.array(z.enum(TXN_STATUSES))]).optional().describe("expected, review, posted or void (or several); default all but void."),
      kind: z.enum(TXN_KINDS).optional(),
      goal: Ref.optional().describe("Goal: id or exact name."),
      batch: z.string().trim().min(1).optional().describe("Only what one batch wrote."),
      min: Money.optional().describe("Euros, at least this much."),
      max: Money.optional().describe("Euros, at most this much."),
      limit: z.number().int().min(1).max(500).optional().describe("Default 50."),
    },
    annotations: READ,
  },
  async (a) => {
    const rows = await findTransactions(db, {
      text: a.text,
      from: a.from,
      to: a.to,
      wallet: a.wallet === undefined ? undefined : must(await needWallet(db, a.wallet)).id,
      category: a.category === undefined ? undefined : must(await needCategory(db, a.category)).id,
      bucket: a.bucket,
      status: a.status,
      kind: a.kind,
      goal: a.goal === undefined ? undefined : must(await needGoal(db, a.goal)).id,
      batch: a.batch,
      min: a.min === undefined ? undefined : parseMoney(a.min),
      max: a.max === undefined ? undefined : parseMoney(a.max),
      limit: a.limit ?? 50,
    });
    return ok({ shown: rows.length, transactions: rows.map(txnOut) });
  },
);

server.registerTool(
  "summarize_spending",
  {
    title: "Spending summary",
    description: "Posted spending between two dates (inclusive), grouped by category, payee, bucket, month or wallet, biggest first. Refunds lower it; transfers and income are left out.",
    inputSchema: { from: When, to: When, by: z.enum(["category", "payee", "bucket", "month", "wallet"]) },
    annotations: READ,
  },
  async ({ from, to, by }) => {
    const rows = await summarizeSpending(db, { from, to, by });
    return ok({ from, to, by, totalCents: rows.reduce((t, r) => t + r.cents, 0), groups: rows });
  },
);

server.registerTool(
  "list_bills",
  {
    title: "Bills",
    description: "Bills and subscriptions: what is due within N days (default 30) with the expected entry to confirm, and every bill with its amount, band, cadence, wallet, category, autopay, annual cost and a price-changed mark.",
    inputSchema: { dueWithinDays: z.number().int().min(0).max(366).optional().describe("Default 30.") },
    annotations: READ,
  },
  async ({ dueWithinDays }) => {
    const [due, rows, wallets, cats] = await Promise.all([billsDueWithin(db, dueWithinDays ?? 30), db.select().from(bill), listWallets(db, { archived: true }), listCategories(db, { archived: true })]);
    const wName = new Map(wallets.map((w) => [w.id, w.name]));
    const cName = new Map(cats.map((c) => [c.id, c.name]));
    const bills = rows.map((b) => ({ id: b.id, name: b.name, kind: b.kind, amountCents: b.amountCents, minCents: b.minCents, maxCents: b.maxCents, everyMonths: b.everyMonths, anchorDay: b.anchorDay, anchorMonth: b.anchorMonth, wallet: b.walletId ? wName.get(b.walletId) : null, category: b.categoryId ? cName.get(b.categoryId) : null, autopay: b.autopay, payeePattern: b.payeePattern, url: b.url, note: b.note, startedOn: b.startedOn, cancelledOn: b.cancelledOn, priceChangedAt: b.priceChangedAt, annualCents: Math.round((b.amountCents * 12) / Math.max(1, b.everyMonths)) }));
    const live = bills.filter((b) => !b.cancelledOn);
    return ok({
      dueWithinDays: dueWithinDays ?? 30,
      due: due.map((d) => ({ bill: d.name, billId: d.billId, entry: d.txnId, date: d.date, daysAway: d.daysAway, cents: d.cents, autopay: d.autopay, priceChanged: d.priceChanged || undefined })),
      annualTotalCents: live.reduce((t, b) => t + b.annualCents, 0),
      bills,
      url: `${APP_URL}/bills`,
    });
  },
);

server.registerTool(
  "list_plans",
  {
    title: "Plans",
    description: "The Plans page in one read: active goals (saved, target, pace, monthly need, funded-by date, lines), open wishes with their ready date and fit (fits, goal, advance or too_big, with the reason), what fits in Extras together now, what dropped wishes saved this year, and open advances (outstanding, installments, the next one).",
    inputSchema: {},
    annotations: READ,
  },
  async () => {
    const today = lisbonToday();
    const [v, saved] = await Promise.all([plansView(db, today), waitingSaved(db, today)]);
    return ok({
      today,
      extrasAvailableCents: v.extrasAvailable,
      extrasInflowCents: v.extrasInflowCents,
      goals: v.goals.map((g) => ({ id: g.id, name: g.name, kind: g.kind, priority: g.priority, targetCents: g.targetCents, targetDate: g.targetDate, savedCents: g.savedCents, remainingCents: g.remainingCents, pct: g.pct, pace: g.pace, expectedByNowCents: g.expectedByNowCents, monthlyNeedCents: g.monthlyNeedCents, fundedBy: g.fundedBy, avgMonthlyCents: g.avgMonthlyCents, lines: g.lines.length ? g.lines : undefined, vaultNote: g.vaultNote })),
      wishes: v.wishes.map((w) => ({ id: w.id, name: w.name, priceCents: w.priceCents, url: w.url, note: w.note, addedOn: w.addedOn, waitUntil: w.waitUntil, ready: w.ready, daysLeft: w.daysLeft, goal: w.goalName, paidFrom: w.paidFrom, fit: w.fit, fitSentence: w.fitSentence, advance: w.advance, periodsOfExtras: w.periodsOfExtras })),
      fitsTogetherNow: { wishes: v.freedUp.fitting.map((w) => w.name), totalCents: v.freedUp.fittingCents, extrasLeftAfterCents: v.freedUp.leftAfterCents },
      notSpentThisYear: { year: saved.year, droppedCents: saved.droppedCents, dropped: saved.dropped.map((w) => w.name), bought: saved.bought, boughtCents: saved.boughtCents },
      advances: v.advances.map((a) => ({ id: a.id, createdOn: a.createdOn, period: a.period, reason: a.reason, bucket: a.bucket, amountCents: a.amountCents, paidCents: a.paidCents, outstandingCents: a.outstandingCents, installments: `${a.installmentsPaid} of ${a.installmentsTotal}`, next: a.next, by: actorLabel({ actor: a.actor as Actor["actor"], client: a.client }), batch: a.batchId })),
      url: `${APP_URL}/plans`,
    });
  },
);

server.registerTool(
  "list_imports",
  {
    title: "Review queue",
    description: "Staged statement lines (default: those waiting for review), newest first: date, payee, amount, wallet, the file they came from, the suggested category, a matched expected entry or bill. Decide them with review_imports.",
    inputSchema: { status: z.enum([...IMPORT_LINE_STATUSES, "all"]).optional().describe("new (default), accepted, rejected, duplicate or all."), limit: z.number().int().min(1).max(1000).optional().describe("Default 200.") },
    annotations: READ,
  },
  async ({ status, limit }) => {
    const want = status ?? "new";
    const [lines, batches, wallets, cats, bills] = await Promise.all([db.select().from(importLine), db.select().from(importBatch), listWallets(db, { archived: true }), listCategories(db, { archived: true }), db.select().from(bill)]);
    const rows = lines.filter((l) => want === "all" || l.status === want).sort((x, y) => (x.date === y.date ? y.id - x.id : x.date < y.date ? 1 : -1));
    const shown = rows.slice(0, limit ?? 200);
    const ids = [...new Set(shown.map((l) => l.matchTxnId).filter((id): id is number => id !== null))];
    const matched = new Map((ids.length ? await findTransactions(db, { ids, status: ["expected", "posted", "review", "void"], limit: ids.length }) : []).map((t) => [t.id, t]));
    const file = new Map(batches.map((b) => [b.id, b.fileName]));
    const wName = new Map(wallets.map((w) => [w.id, w.name]));
    const cName = new Map(cats.map((c) => [c.id, c.name]));
    const bName = new Map(bills.map((b) => [b.id, b.name]));
    return ok({
      status: want,
      total: rows.length,
      shown: shown.length,
      lines: shown.map((l) => {
        const m = l.matchTxnId ? matched.get(l.matchTxnId) : undefined;
        return { line: l.id, date: l.date, payee: l.payee, amountCents: l.amountCents, wallet: wName.get(l.walletId), batch: l.batchId, file: file.get(l.batchId), status: l.status, suggestedCategory: l.suggestedCategoryId ? cName.get(l.suggestedCategoryId) : null, match: m ? { entry: m.id, payee: m.payee, date: m.date, status: m.status, cents: Math.abs(m.amountCents) } : null, bill: l.matchBillId ? bName.get(l.matchBillId) : null, txn: l.txnId };
      }),
      url: IMPORTS_URL,
    });
  },
);

server.registerTool(
  "check_afford",
  {
    title: "Can I afford it?",
    description: "Whether an amount fits now, from Flex, Extras or a goal: Flex per day before and after, Extras left, a goal's new funded-by date and delay, the smallest advance within the guardrails (or the guardrail that blocks it), the waiting-period date if it became a wish, its cost in work hours, and one computed sentence. Facts, not advice.",
    inputSchema: {
      amount: Money.describe(EUROS),
      date: When.optional().describe("Default today."),
      from: z.union([z.enum(["auto", "flex", "extras"]), Ref]).optional().describe("auto (default: Extras for one-off categories, otherwise Flex), flex, extras, or a goal (id or exact name)."),
      category: Ref.optional().describe("What it would be spent on: a one-off category makes auto pick Extras."),
      oneOff: z.boolean().optional().describe("A one-off purchase: auto picks Extras."),
    },
    annotations: READ,
  },
  async (a) => {
    const amountCents = parseMoney(a.amount);
    if (amountCents <= 0) throw new Error("The amount must be positive.");
    const from: AffordInput["from"] = a.from === undefined || a.from === "auto" || a.from === "flex" || a.from === "extras" ? a.from : { goalId: must(await needGoal(db, a.from)).id };
    const oneOff = a.oneOff ?? (a.category === undefined ? undefined : must(await needCategory(db, a.category, "expense")).oneOff);
    const r = await checkAffordNow(db, { amountCents, date: a.date, from, oneOff });
    const advance = !r.advance ? null : "blockedBy" in r.advance ? { blockedBy: r.advance.blockedBy, sentence: r.advance.sentence } : { amountCents: r.advance.amountCents, months: r.advance.months, installmentCents: r.advance.installmentCents };
    return ok({ amountCents, fits: r.fits, source: r.source, goal: r.goal, perDayBeforeCents: r.perDayBefore, perDayAfterCents: r.perDayAfter, extrasAfterCents: r.extrasAfter, advance, wishWaitUntil: r.wishWaitUntil, workHours: r.workHours, sentence: r.sentence });
  },
);

// Portfolio, net worth, forecast and tax live in read-portfolio.ts and read-tax.ts, written by
// other parts of the build: until a module lands its tools answer "not built yet" instead of
// taking the server down.
async function optional<T>(file: string, load: () => Promise<T>): Promise<{ mod: T } | { error: string }> {
  try {
    return { mod: await load() };
  } catch (e) {
    const x = e as NodeJS.ErrnoException;
    const first = x.message.split("\n")[0];
    return { error: x.code === "ERR_MODULE_NOT_FOUND" && first?.includes(file) ? "isn't there yet" : `fails to load (${first})` };
  }
}
const notBuilt = (tool: string, file: string, why: string) => err(`${tool} is not built yet: packages/db/src/${file} ${why}. The other tools work.`);

server.registerTool(
  "get_portfolio",
  { title: "Portfolio", description: "Holdings from the recorded trades: value at the last close in EUR (with its date when older than 3 days), cost, unrealised and realised gains (FIFO), dividends, allocation against targets when set. Facts only: never a suggestion of what to buy.", inputSchema: {}, annotations: READ },
  async () => {
    // @ts-ignore -- read-portfolio.ts lands with the portfolio work (SPEC §10, agent D)
    const r = await optional("read-portfolio.ts", () => import("@bt/db/read-portfolio"));
    if ("error" in r) return notBuilt("get_portfolio", "read-portfolio.ts", r.error);
    if (typeof r.mod.portfolioView !== "function") return notBuilt("get_portfolio", "read-portfolio.ts", "has no portfolioView()");
    return ok(await r.mod.portfolioView(db));
  },
);

server.registerTool(
  "get_net_worth",
  {
    title: "Net worth",
    description: "Net worth now by part: liquid, the meal card (restricted), invested, items, and advances shown as owed to future me (they don't reduce it); with history: true, the snapshot of every closed period.",
    inputSchema: { history: z.boolean().optional().describe("Add the per-period snapshots.") },
    annotations: READ,
  },
  async ({ history }) => {
    // @ts-ignore -- read-portfolio.ts lands with the portfolio work (SPEC §10, agent D)
    const r = await optional("read-portfolio.ts", () => import("@bt/db/read-portfolio"));
    if ("error" in r) return notBuilt("get_net_worth", "read-portfolio.ts", r.error);
    if (typeof r.mod.netWorthView !== "function") return notBuilt("get_net_worth", "read-portfolio.ts", "has no netWorthView()");
    return ok(await r.mod.netWorthView(db, { history: history ?? false }));
  },
);

const Scenario = z.object({
  raise: z.object({ amount: Money.describe("Euros a month more."), fromMonth: z.number().int().min(1).max(120).describe("From this month of the projection (1 = next).") }).optional(),
  extras: z.object({ amount: Money.describe("Euros of extras a month.") }).optional(),
  oneOff: z.object({ amount: Money.describe("Euros spent once."), month: z.number().int().min(1).max(120).describe("In this month of the projection (1 = next).") }).optional(),
});

server.registerTool(
  "get_forecast",
  {
    title: "Forecast",
    description: "The next N periods (default 12): expected income − bills − planned allocations − advance installments, the liquid amount at the end of each; runway; potential capital (sell everything today, and the 1/3/5/10-year projection at the three rates). A what-if, not advice: no asset is named.",
    inputSchema: { periods: z.number().int().min(1).max(36).optional().describe("Default 12."), scenario: Scenario.optional().describe("What-if toggles for the projection.") },
    annotations: READ,
  },
  async ({ periods, scenario }) => {
    // @ts-ignore -- read-portfolio.ts lands with the portfolio work (SPEC §10, agent D)
    const r = await optional("read-portfolio.ts", () => import("@bt/db/read-portfolio"));
    if ("error" in r) return notBuilt("get_forecast", "read-portfolio.ts", r.error);
    if (typeof r.mod.forecastView !== "function") return notBuilt("get_forecast", "read-portfolio.ts", "has no forecastView()");
    const sc: Scenario | undefined = scenario ? { raise: scenario.raise ? { cents: parseMoney(scenario.raise.amount), fromMonth: scenario.raise.fromMonth } : undefined, extras: scenario.extras ? { cents: parseMoney(scenario.extras.amount) } : undefined, oneOff: scenario.oneOff ? { cents: parseMoney(scenario.oneOff.amount), month: scenario.oneOff.month } : undefined } : undefined;
    return ok(await r.mod.forecastView(db, { periods: periods ?? 12, scenario: sc }));
  },
);

server.registerTool(
  "get_tax_year",
  {
    title: "Tax year",
    description: "The tax-year estimate (an estimate, not a tax return): Category A income from payslips or 14 × base, IRS Jovem, the e-fatura and VAT-refund meters against their caps, withholding to date, the expected refund or payment as a range, the Category B reserve, realised gains, and the IRS calendar.",
    inputSchema: { year: z.number().int().min(2020).max(2100).optional().describe("Default the current year.") },
    annotations: READ,
  },
  async ({ year }) => {
    // @ts-ignore -- read-tax.ts lands with the tax work (SPEC §10, agent F)
    const r = await optional("read-tax.ts", () => import("@bt/db/read-tax"));
    if ("error" in r) return notBuilt("get_tax_year", "read-tax.ts", r.error);
    if (typeof r.mod.taxYearView !== "function") return notBuilt("get_tax_year", "read-tax.ts", "has no taxYearView()");
    return ok(await r.mod.taxYearView(db, year));
  },
);

server.registerTool(
  "list_activity",
  {
    title: "Activity",
    description: "The activity log, newest first: who changed what ({owner} in the app, Claude through MCP, the inbox or the paste box, the system's expected entries), with each change's batch id. Filter by actor or batch.",
    inputSchema: { actor: z.enum(ACTORS).optional(), batch: z.string().trim().min(1).optional().describe("Only one batch."), limit: z.number().int().min(1).max(200).optional().describe("Default 30.") },
    annotations: READ,
  },
  async ({ actor: who, batch, limit }) => {
    const rows = await listActivity(db, { actor: who, batch, limit: limit ?? 30 });
    return ok({ shown: rows.length, activity: rows.map((r) => ({ at: r.at, who: r.who, via: r.via, action: r.action, entity: r.entity, entityId: r.entityId, period: r.period, summary: r.summary, batch: r.batchId })) });
  },
);

server.registerTool(
  "get_week_line",
  {
    title: "Week line",
    description: "The one-line money summary of an ISO week for {owner}'s weekly review, e.g. \"Money W41: €164 spent at a €196 Flex pace · meal card €48 · Winter trip 62% (+€50) · no new advances\", with the numbers behind it. Give the line as is; it goes into the vault under the vault's rules (the app never writes to the vault).",
    inputSchema: { week: z.string().trim().min(1).optional().describe("ISO week YYYY-Www (or Www for this year); default the current week in Lisbon.") },
    annotations: READ,
  },
  async ({ week }) => ok(await weekLine(db, week)),
);

// ── prompts ─────────────────────────────────────────────────────────────────
const say = (text: string) => ({ messages: [{ role: "user" as const, content: { type: "text" as const, text } }] });

server.registerPrompt(
  "monthly-close",
  { title: "Month close", description: "Walk {owner} through closing a period (SPEC §3.18) with the keel tools: balances, expected entries, the review queue, leftovers, advances, then the snapshot and the sentence.", argsSchema: { period: z.string().optional().describe("YYYY-MM; default the period get_briefing says is still open.") } },
  ({ period }) =>
    say(
      [
        `Walk me through the month close of ${period?.trim() ? `period ${period.trim()}` : "the period to close (get_briefing's period.previousPeriodOpen names the previous period while it is still open; otherwise ask me which one)"}, one step at a time, using the keel tools. Every amount you say comes from a tool. Ask me before each write.`,
        "1. Balances: call get_period for the period, then ask me for the real balance of each wallet (get_briefing lists them) on the period's last day. Call set_balance for each one I give; a difference becomes a visible adjustment.",
        "2. Expected entries: go through the period's pending expected entries (get_period, expectedEntries). Confirm each with confirm_expected (actual amount and date) or skip it with skip_expected, as I say.",
        "3. The review queue: list_imports. Decide the lines with me through review_imports, or leave some on purpose.",
        "4. Leftovers: call close_period for the period (a dry run by default) and show me the moves: what sweeps where and what rolls over.",
        "5. Advances: list_plans shows the open advances and each one's next installment.",
        "6. The snapshot and the sentence: read me the month's sentence from the dry run and ask for an optional note. Only when I say to close, call close_period with dryRun: false (and the note). Closing locks the period; reopening is mine, in the app.",
        "End with the sentence as written and the batch id.",
      ].join("\n"),
    ),
);

server.registerPrompt(
  "weekly-check",
  { title: "Weekly check", description: "The Sunday money check: safe to spend, the week line for the vault's weekly review, what is waiting on {owner}, goals and advances.", argsSchema: { week: z.string().optional().describe("ISO week YYYY-Www; default this week.") } },
  ({ week }) =>
    say(
      [
        `Weekly money check for ${week?.trim() ? week.trim() : "this ISO week"}, with the keel tools. Every amount comes from a tool.`,
        "1. get_briefing: safe to spend per day and its tone, Extras, the meal card, ready to assign.",
        `2. get_week_line${week?.trim() ? ` { week: "${week.trim()}" }` : ""}: give me the line as is, for the weekly review in my vault (written there under the vault's rules; the app never writes to the vault).`,
        "3. What waits on me this week: expected entries due or overdue (confirm or skip), bills due within 7 days (list_bills with dueWithinDays 7), the review queue (list_imports), ready wishes (list_plans).",
        "4. Goals and advances (list_plans): which goal is behind pace, with its numbers, and what each open advance still owes.",
        "Keep it short: facts and the decisions waiting on me, no tips.",
      ].join("\n"),
    ),
);

server.registerPrompt(
  "afford-check",
  {
    title: "Can I afford it?",
    description: "check_afford for an amount, answered with the tool's own numbers and sentence.",
    argsSchema: { amount: z.string().describe("Euros, e.g. 120 or 89,90."), what: z.string().optional().describe("What it is, e.g. running shoes."), from: z.string().optional().describe("auto, flex, extras or a goal's name.") },
  },
  ({ amount, what, from }) =>
    say(
      [
        `Can I afford ${amount}${what?.trim() ? ` for ${what.trim()}` : ""}? Call check_afford with amount "${amount}"${from?.trim() ? ` and from "${from.trim()}"` : ""}${what?.trim() ? "; if it is a one-off purchase, pass its category or oneOff: true" : ""}.`,
        "Answer with the tool's sentence and its numbers: whether it fits now, Flex per day before and after, Extras left, a goal's funded-by delay, the smallest advance within the guardrails (or the guardrail that blocks it), the waiting-period date if it became a wish, and its cost in work hours.",
        "Don't decide for me and give no investment advice. If I want to wait, offer upsert_wish; open an advance (open_advance) only if I ask for one.",
      ].join("\n"),
    ),
);

// ── boot ────────────────────────────────────────────────────────────────────
let closing = false;
async function shutdown() {
  if (closing) return;
  closing = true;
  // The debounced snapshot may not have fired yet: write it now (it no-ops off the main DB).
  if (wrote) await writeSnapshot(db).catch((e: unknown) => console.error(`keel: snapshot not written: ${(e as Error).message}`));
  process.exit(0);
}

process.stdin.on("end", () => void shutdown());
process.on("SIGTERM", () => void shutdown());
process.on("SIGINT", () => void shutdown());

await server.connect(new StdioServerTransport());
console.error(`keel mcp server running (stdio) on ${FILE}${isMainDb(FILE) ? "" : " · snapshot off (not data/budget.db)"}`);
