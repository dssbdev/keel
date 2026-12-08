import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { OP_NAMES } from "@bt/schema";
import { repoRoot, schema } from "@bt/db";
import { migrateDb } from "@bt/db/migrate";
import { today as lisbonToday } from "@bt/db/money/periods";

// Smoke test for the keel MCP server (SPEC §7.5). Boots it over stdio on a throwaway database
// in the OS temp folder (never data/), then runs a realistic session: the briefing, a salary,
// a lunch on the meal card, a split at the supermarket, a transfer, a statement import with its
// review, an advance, a month close in dry run, and the reads. It checks that writes are
// logged as Claude's under the handshake name and the account label, that an ambiguous ref is
// refused, that a dry run and a rolled-back atomic batch change nothing, and that undo_batch
// takes a batch back. Exits non-zero on any failure.
//   pnpm mcp:test              boots `node --import tsx src/server.ts`
//   pnpm mcp:test -- --cmd     boots it through the README's registration line:
//                              cmd /c pnpm --dir <repo> -s mcp (Windows)

const here = path.dirname(fileURLToPath(import.meta.url));
const repo = repoRoot(here);
const viaCmd = process.argv.includes("--cmd");
const dbPath = path.join(os.tmpdir(), `keel-mcp-test-${process.pid}.db`);
const CLIENT = "keel-test";
const ACCOUNT = "test-account";
const LABEL = `Claude · ${CLIENT} · ${ACCOUNT}`;
const dbFiles = [dbPath, `${dbPath}-wal`, `${dbPath}-shm`, `${dbPath}-journal`];

const READS = ["get_briefing", "get_period", "find_transactions", "summarize_spending", "list_bills", "list_plans", "list_imports", "check_afford", "get_forecast", "get_portfolio", "get_net_worth", "get_tax_year", "list_activity", "get_week_line"];
const EXPECTED = [...READS, ...OP_NAMES, "apply_ops"];

// --cmd passes only the README config's env (the SDK adds its default inherited variables,
// PATH among them), as Claude Desktop does; otherwise the whole environment.
// KEEL_CONFIG=none: the test runs on the built-in defaults, never on this install's config/.
process.env.KEEL_CONFIG = "none";
const configEnv = { BUDGET_ACCOUNT: ACCOUNT, BUDGET_DB: dbPath, KEEL_CONFIG: "none" };
const env: Record<string, string> = {};
if (!viaCmd) for (const [k, v] of Object.entries(process.env)) if (v !== undefined) env[k] = v;
Object.assign(env, configEnv);

const transport = viaCmd
  ? new StdioClientTransport({ command: "cmd", args: ["/c", "pnpm", "--dir", repo, "-s", "mcp"], env })
  : new StdioClientTransport({ command: process.execPath, args: ["--import", import.meta.resolve("tsx"), path.join(here, "server.ts")], env, cwd: path.resolve(here, "..") });
const client = new Client({ name: CLIENT, version: "0.1.0" });
const transportErrors: string[] = [];
client.onerror = (e) => transportErrors.push(e.message);

let passed = 0;
const failures: string[] = [];
const skipped: string[] = [];
function check(name: string, cond: unknown, detail?: unknown) {
  if (cond) {
    passed++;
    console.log(`  ok   ${name}`);
  } else {
    failures.push(name);
    console.log(`  FAIL ${name}${detail === undefined ? "" : `\n       ${typeof detail === "string" ? detail.slice(0, 900) : JSON.stringify(detail).slice(0, 900)}`}`);
  }
}

type Result = { isError: boolean; data: any; text: string };
async function call(name: string, args: Record<string, unknown> = {}): Promise<Result> {
  // An input the tool's schema refuses may come back as a protocol error rather than a result.
  const r = await client.callTool({ name, arguments: args }).catch((e: Error) => ({ isError: true, content: [{ type: "text", text: e.message }] }));
  const text = (r.content as { type: string; text?: string }[])[0]?.text ?? "";
  let data: any = null;
  try {
    data = JSON.parse(text);
  } catch {}
  return { isError: !!r.isError, data, text };
}

const find = async (args: Record<string, unknown>) => ((await call("find_transactions", args)).data?.transactions ?? []) as any[];

/** A fresh database with two wallets whose names fold the same ("Revolut", "REVOLUT"), written
 *  directly before the server starts: the ledger refuses to create such a pair, which is the
 *  point of the refs rule, so only a direct insert can stage the ambiguity. */
async function prepareDb() {
  for (const f of dbFiles) fs.rmSync(f, { force: true });
  const db = await migrateDb(dbPath);
  await db.insert(schema.wallet).values([{ name: "Revolut", kind: "bank", sort: 90 }, { name: "REVOLUT", kind: "bank", sort: 91 }]);
  // drizzle() hands back the libsql client as $client; the package's Db type leaves it out.
  (db as unknown as { $client: { close(): void } }).$client.close();
}

async function main() {
  console.log(`keel MCP smoke test · ${viaCmd ? "via cmd /c pnpm --dir <repo> -s mcp" : "via node --import tsx"} · db ${dbPath}`);
  await prepareDb();
  await client.connect(transport);
  const today = lisbonToday();

  // ── the server and its tools ──────────────────────────────────────────────
  check("server names itself keel", client.getServerVersion()?.name === "keel", client.getServerVersion());
  check("server sends its instructions", client.getInstructions()?.includes("get_briefing") && client.getInstructions()?.includes("never move real money"));

  const { tools } = await client.listTools();
  const names = tools.map((t) => t.name);
  const missing = EXPECTED.filter((n) => !names.includes(n));
  const extra = names.filter((n) => !EXPECTED.includes(n));
  check(`lists exactly the expected tools (${tools.length}: ${READS.length} reads, ${OP_NAMES.length} ops, apply_ops)`, !missing.length && !extra.length, { missing, extra });
  const tool = (n: string) => tools.find((t) => t.name === n);
  const props = (n: string) => (tool(n)?.inputSchema.properties ?? {}) as Record<string, { description?: string }>;
  check("a write tool's schema is the op's shape without op, with field notes", !!props("transfer").from && !!props("transfer").amount?.description && !!props("transfer").dryRun && !("op" in props("transfer")), Object.keys(props("transfer")));
  check("every write takes dryRun", OP_NAMES.every((n) => "dryRun" in props(n)), OP_NAMES.filter((n) => !("dryRun" in props(n))));
  check("read tools are read-only", READS.every((n) => tool(n)?.annotations?.readOnlyHint === true));
  check("void_transaction and close_period are destructive, add_transactions is a plain write", tool("void_transaction")?.annotations?.destructiveHint === true && tool("close_period")?.annotations?.destructiveHint === true && tool("add_transactions")?.annotations?.readOnlyHint === false && tool("add_transactions")?.annotations?.destructiveHint === false);

  const { prompts } = await client.listPrompts();
  check("prompts monthly-close, weekly-check, afford-check", ["monthly-close", "weekly-check", "afford-check"].every((n) => prompts.some((p) => p.name === n)), prompts.map((p) => p.name));
  const afford = await client.getPrompt({ name: "afford-check", arguments: { amount: "89,90", what: "running shoes" } });
  const affordText = (afford.messages[0]?.content as { text?: string }).text ?? "";
  check("afford-check prompt carries the amount into check_afford", affordText.includes('check_afford with amount "89,90"') && affordText.includes("running shoes"), affordText);

  // ── a realistic session ───────────────────────────────────────────────────
  const brief = await call("get_briefing");
  check("get_briefing returns the playbook", !brief.isError && String(brief.data?.playbook).includes("get_briefing"), brief.text.slice(0, 300));
  check("get_briefing names the actor from the handshake and the account", brief.data?.loggedAs === LABEL, brief.data?.loggedAs);
  check("get_briefing lists the wallets and categories to name", ["Bank", "Meal card", "Cash"].every((n) => brief.data?.refs?.wallets?.some((w: { name: string }) => w.name === n)) && brief.data?.refs?.expenseCategories?.some((c: { name: string; mealCard?: boolean }) => c.name === "Eating out" && c.mealCard), brief.data?.refs);
  check("money comes as cents with the euro text beside it", typeof brief.data?.safeToSpend?.perDayCents === "number" && typeof brief.data?.safeToSpend?.perDayEur === "string", brief.data?.safeToSpend);
  const periodKey: string = brief.data?.period?.key;

  const salary = await call("add_transactions", { items: [{ date: today, payee: "Salary", amount: 1500, kind: "income", wallet: "Bank", category: "Salary" }] });
  check("add_transactions: a salary posts and carries its batch id", !salary.isError && salary.data?.ok && typeof salary.data?.batch === "string", salary.data);

  const lunch = await call("add_transactions", { items: [{ date: today, payee: "Tasca do Zé", amount: "12,40", wallet: "Meal card", category: "Eating out" }] });
  check("add_transactions: a lunch on the meal card in Eating out", !lunch.isError && lunch.data?.ok && lunch.data?.entity === "txn", lunch.data);
  const lunchBatch: string = lunch.data?.batch;
  const lunchRow = (await find({ text: "Tasca" }))[0];
  check("the lunch is Claude's, through mcp, on the meal card bucket", lunchRow?.by === LABEL && lunchRow?.via === "mcp" && lunchRow?.postings?.[0]?.bucket === "meal_card" && lunchRow?.amountCents === -1240 && lunchRow?.amountEur === "−€12.40", lunchRow);

  const gear = await call("add_transactions", { items: [{ date: today, payee: "Worten", amount: 30, wallet: "Meal card", category: "Gear & electronics" }] });
  check("the meal card refuses a non-food category", gear.isError && String(gear.data?.detail).includes("meal card"), gear.data);

  const split = await call("add_transactions", { items: [{ date: today, payee: "Continente", amount: "42,40", wallet: "Bank", splits: [{ wallet: "Meal card", category: "Groceries", amount: 30 }, { wallet: "Bank", category: "Groceries", amount: "12,40" }] }] });
  check("add_transactions: a split (Continente: €30 meal card + €12.40 bank)", !split.isError && split.data?.ok, split.data);
  const cont = (await find({ text: "Continente" }))[0];
  check("the split is one transaction with two postings on two wallets", cont?.amountCents === -4240 && cont?.postings?.length === 2 && cont.postings.some((p: { wallet: string; amountCents: number }) => p.wallet === "Meal card" && p.amountCents === -3000) && cont.postings.some((p: { wallet: string; amountCents: number }) => p.wallet === "Bank" && p.amountCents === -1240), cont);

  const moved = await call("transfer", { date: today, from: "Bank", to: "Cash", amount: 50, note: "ATM" });
  check("transfer: Bank → Cash", !moved.isError && moved.data?.ok, moved.data);
  const withCat = await call("transfer", { date: today, from: "Bank", to: "Cash", amount: 5, category: "Other" });
  const withCatOps = await call("apply_ops", { ops: [{ op: "transfer", date: today, from: "Bank", to: "Cash", amount: 5, category: "Other" }] });
  check("a transfer with a category is refused, not ignored (tool and apply_ops)", withCat.isError && withCat.text.includes("category") && withCatOps.isError && withCatOps.text.includes("category") && (await find({ kind: "transfer" })).length === 1, [withCat.text, withCatOps.text]);

  const csv = ["Date;Description;Amount", `${today};PINGO DOCE PORTO;-23,45`, `${today};UBER TRIP;-8,90`].join("\n");
  const staged = await call("import_statement", { wallet: "Bank", text: csv, fileName: "test-statement.csv" });
  check("import_statement stages two lines and posts nothing", !staged.isError && staged.data?.ok && String(staged.data?.detail).startsWith("2 lines waiting") && staged.data?.url?.endsWith("/imports"), staged.data);
  check("nothing from the statement is posted yet", !(await find({ text: "PINGO" })).length);
  const again = await call("import_statement", { wallet: "Bank", text: csv, fileName: "test-statement.csv" });
  check("re-importing the same statement adds nothing", !again.isError && String(again.data?.detail).startsWith("0 lines waiting") && String(again.data?.detail).includes("2 already imported"), again.data);
  const queue = await call("list_imports");
  const pingo = queue.data?.lines?.find((l: { payee: string }) => l.payee === "PINGO DOCE PORTO");
  const uber = queue.data?.lines?.find((l: { payee: string }) => l.payee === "UBER TRIP");
  check("list_imports shows the two lines waiting, with the file", queue.data?.total === 2 && pingo?.amountCents === -2345 && pingo?.file === "test-statement.csv" && pingo?.wallet === "Bank", queue.data);
  const decided = await call("review_imports", { decisions: [{ line: pingo?.line, action: "accept", category: "Groceries" }, { line: uber?.line, action: "reject" }] });
  check("review_imports: accept one, reject one", !decided.isError && decided.data?.detail === "1 accepted, 1 rejected", decided.data);
  const after = await call("list_imports");
  const accepted = await call("list_imports", { status: "accepted" });
  const posted = (await find({ text: "PINGO" }))[0];
  check("the queue is empty and the accepted line is posted from the import", after.data?.total === 0 && accepted.data?.lines?.[0]?.txn === posted?.id && posted?.status === "posted" && posted?.source === "import", { after: after.data, accepted: accepted.data, posted });

  const adv = await call("open_advance", { amount: 100, from: "flex", reason: "Concert tickets", months: 2 });
  check("open_advance: €100 into Flex over 2 periods", !adv.isError && adv.data?.ok && String(adv.data?.detail).includes("€50.00, €50.00"), adv.data);
  const plans = await call("list_plans");
  check("list_plans shows the open advance", plans.data?.advances?.some((v: { reason: string; outstandingCents: number }) => v.reason === "Concert tickets" && v.outstandingCents === 10000), plans.data);

  const period = await call("get_period");
  const flex = period.data?.buckets?.find((b: { bucket: string }) => b.bucket === "flex");
  check("get_period: Flex planned holds the salary split and the advance", !period.isError && period.data?.period?.key === periodKey && flex?.plannedCents === 160000 && Array.isArray(period.data?.expectedEntries), { flex, key: period.data?.period });

  const close = await call("close_period", { period: periodKey });
  check("close_period is a dry run by default, with the moves and the sentence", !close.isError && close.data?.dryRun === true && typeof close.data?.plan?.sentence === "string" && Array.isArray(close.data?.plan?.moves) && close.data?.changes?.some((c: string) => c.startsWith("Closed")), close.data);
  const stillOpen = await call("get_period", { period: periodKey });
  const closedLog = await call("list_activity", { limit: 200 });
  check("the dry run closed nothing", stillOpen.data?.closed === false && !closedLog.data?.activity?.some((a: { action: string }) => a.action === "closed"), stillOpen.data);

  // ── the rules ─────────────────────────────────────────────────────────────
  const dry = await call("add_transactions", { items: [{ date: today, payee: "Dry run café", amount: 2, wallet: "Cash", category: "Coffee & snacks" }], dryRun: true });
  check("a dry run reports the change", !dry.isError && dry.data?.dryRun === true && dry.data?.changes?.length === 1, dry.data);
  check("a dry run writes nothing", !(await find({ text: "Dry run" })).length);

  const twoWrite = await call("add_transactions", { items: [{ date: today, payee: "Ambiguous", amount: 3, wallet: "Revolut", category: "Other" }] });
  check("an ambiguous wallet on a write is refused, naming both", twoWrite.isError && String(twoWrite.data?.detail).includes("2 wallets match") && (String(twoWrite.data?.detail).match(/id \d+/g) ?? []).length === 2, twoWrite.data);
  const twoRead = await call("find_transactions", { wallet: "revolut" });
  check("an ambiguous wallet on a read is refused", twoRead.isError && twoRead.text.includes("2 wallets match"), twoRead.text);

  const coffee = { op: "add_transactions", items: [{ date: today, payee: "Atomic coffee", amount: 2, wallet: "Cash", category: "Coffee & snacks" }] };
  const nowhere = { op: "transfer", date: today, from: "Cash", to: "Nowhere", amount: 1 };
  const atomic = await call("apply_ops", { ops: [coffee, nowhere] });
  check("an atomic batch with a failing op is refused as a whole", atomic.isError && atomic.data?.ok === 0 && String(atomic.data?.results?.[0]?.detail).includes("rolled back") && String(atomic.data?.results?.[1]?.detail).includes("no wallet matches"), atomic.data);
  check("the atomic batch rolled back", !(await find({ text: "Atomic coffee" })).length);
  const loose = await call("apply_ops", { ops: [coffee, nowhere], atomic: false });
  check("atomic: false applies what it can and reports each op", !loose.isError && loose.data?.ok === 1 && loose.data?.failed === 1 && typeof loose.data?.batch === "string", loose.data);
  check("the non-atomic batch wrote the coffee", (await find({ text: "Atomic coffee" })).length === 1);
  const undoLoose = await call("undo_batch", { batch: loose.data?.batch });
  check("undo_batch takes an apply_ops batch back", !undoLoose.isError && undoLoose.data?.ok && !(await find({ text: "Atomic coffee" })).length, undoLoose.data);

  const undo = await call("undo_batch", { batch: lunchBatch });
  check("undo_batch voids the lunch", !undo.isError && undo.data?.detail === "voided 1 transactions and 0 allocations", undo.data);
  const voided = await find({ text: "Tasca", status: "void" });
  check("the lunch row stays, as void", !(await find({ text: "Tasca" })).length && voided.length === 1 && String(voided[0]?.voidReason).includes(lunchBatch), voided);
  const twice = await call("undo_batch", { batch: lunchBatch });
  check("undoing it twice is refused", twice.isError && String(twice.data?.detail).includes("nothing to undo"), twice.data);

  const mine = await call("list_activity", { actor: "claude", limit: 200 });
  check("every write is logged as Claude · keel-test · test-account, through mcp", mine.data?.shown > 5 && mine.data.activity.every((a: { who: string; via: string }) => a.who === LABEL && a.via === "mcp"), mine.data?.activity?.slice(0, 3));

  // ── the other reads ───────────────────────────────────────────────────────
  const afforded = await call("check_afford", { amount: "20" });
  check("check_afford answers with a computed sentence", !afforded.isError && typeof afforded.data?.fits === "boolean" && afforded.data?.amountCents === 2000 && String(afforded.data?.sentence).includes("€20"), afforded.data);
  const week = await call("get_week_line");
  check("get_week_line: spent, Flex pace, meal card and the new advance", !week.isError && week.data?.parts?.spentCents === 3585 && week.data?.parts?.mealCardCents === 3000 && /^Money W\d+: €36 spent at a €[\d,]+ Flex pace · meal card €30 · new advance €100 \(Concert tickets\)$/.test(week.data?.line ?? ""), week.data);
  const spend = await call("summarize_spending", { from: today, to: today, by: "category" });
  check("summarize_spending groups by category", !spend.isError && spend.data?.groups?.find((g: { key: string }) => g.key === "Groceries")?.cents === 6585, spend.data);
  const bills = await call("list_bills", { dueWithinDays: 14 });
  check("list_bills answers", !bills.isError && Array.isArray(bills.data?.due) && Array.isArray(bills.data?.bills), bills.text.slice(0, 300));
  const badRef = await call("find_transactions", { category: "No such category" });
  check("a missing ref on a read is an error that says so", badRef.isError && badRef.text.includes("no category matches"), badRef.text);

  for (const [name, args] of [["get_portfolio", {}], ["get_net_worth", { history: true }], ["get_forecast", { periods: 3 }], ["get_tax_year", {}]] as const) {
    const r = await call(name, args);
    if (r.isError && r.text.includes("not built yet")) {
      skipped.push(name);
      console.log(`  skip ${name}: ${r.data?.error ?? r.text}`);
    } else check(`${name} answers`, !r.isError, r.text.slice(0, 400));
  }

  check("no stray output on the protocol channel", !transportErrors.length, transportErrors);
}

let crashed: unknown = null;
try {
  await main();
} catch (e) {
  crashed = e;
}
await client.close().catch(() => {});
for (const f of dbFiles) {
  try {
    fs.rmSync(f, { force: true });
  } catch {}
}
if (crashed) {
  console.error("MCP smoke test FAILED:", crashed);
  process.exit(1);
}
console.log(`\n${passed} passed, ${failures.length} failed${skipped.length ? `, ${skipped.length} skipped (not built yet: ${skipped.join(", ")})` : ""}`);
if (failures.length) {
  console.log(`MCP smoke test FAILED: ${failures.join("; ")}`);
  process.exit(1);
}
console.log("MCP smoke test: OK");
