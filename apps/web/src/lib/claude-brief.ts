import { getDb } from "@bt/db";
import { briefing, listCategories, listWallets, walletBalances } from "@bt/db/read";
import { nameOwner } from "@bt/db/config";
import { getDoc, getSettings } from "@bt/db/ledger";
import { addDays } from "@bt/db/money/periods";
import { Money, Op, PeriodKey, Ref, Target, When, type OpName, type Settings } from "@bt/schema";
import type { Tone } from "@/components/ui";
import { fmtActor, fmtCents } from "@/lib/format";
import { BUCKET } from "@/lib/style";

// Server-only. The markdown brief behind "Copy for Claude": what a claude.ai chat on the
// phone or the web needs when it cannot reach the MCP server. It carries the playbook (so
// every Claude account reads the same standing instructions), the current period as briefing()
// sees it, the wallets and categories Claude may name, and how to answer: one fenced JSON
// block of ops that the owner pastes back into the Claude page. The fixed texts name the
// owner as {owner} / {Owner}; `say` fills in the config's name (or "the owner"). The ops reference is derived
// from the zod `Op` union, so it cannot drift from what the paste box accepts. Also home to
// the small helpers the Claude page uses to show who changed what (VIA, claudeWho).

type Briefing = Awaited<ReturnType<typeof briefing>>;
const say = nameOwner;

// ── formatting ──────────────────────────────────────────────────────────────
const LISBON = new Intl.DateTimeFormat("en-GB", { timeZone: "Europe/Lisbon", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
const WD = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];

/** "2026-10-06 14:30" in Lisbon time for a timestamp; a bare date stays a date. */
function stamp(iso: string | null | undefined): string {
  if (!iso) return "";
  if (iso.length <= 10) return iso;
  const p = Object.fromEntries(LISBON.formatToParts(new Date(iso)).map((x) => [x.type, x.value]));
  return `${p.year}-${p.month}-${p.day} ${p.hour}:${p.minute}`;
}
/** "2026-10-30 (Fri)": ISO for Claude's ops, the weekday for the reader. */
const day = (iso: string) => `${iso} (${WD[new Date(`${iso}T12:00:00Z`).getUTCDay()]})`;
const eur = (c: number) => fmtCents(c);
const oneLine = (s: string | null | undefined) => (s ?? "").replace(/\s+/g, " ").trim();
const cell = (s: string) => s.replace(/\|/g, "\\|");
const table = (head: string[], rows: string[][]) => [`| ${head.join(" | ")} |`, `|${head.map(() => "---").join("|")}|`, ...rows.map((r) => `| ${r.map(cell).join(" | ")} |`)].join("\n");
const TONE_WORD: Record<string, string> = { green: "on pace", amber: "fast", red: "too fast" };

/** Shifts headings down so the playbook sits under the brief's own sections; code stays put. */
function demote(md: string, by: number, dropTitle = false): string {
  const lines = md.replace(/\r\n?/g, "\n").trim().split("\n");
  if (dropTitle && /^#\s/.test(lines[0] ?? "")) lines.shift();
  let fenced = false;
  return lines
    .map((l) => {
      if (/^\s{0,3}(```|~~~)/.test(l)) fenced = !fenced;
      if (fenced) return l;
      const h = /^(#{1,6})(\s.*)$/.exec(l);
      return h ? `${"#".repeat(Math.min(6, h[1]!.length + by))}${h[2]}` : l;
    })
    .join("\n")
    .trim();
}

// ── the sections ────────────────────────────────────────────────────────────
function header(today: string): string {
  return [
    "# Keel brief for Claude",
    "",
    `Copied from Keel, ${say("{owner}")}'s money app, on ${stamp(new Date().toISOString())} (Lisbon time). Today is ${day(today)}.`,
    say('This chat has no connection to Keel: work from what is written here, and never invent an amount. When something should be recorded, answer with ops as described in "How to answer" at the end. {Owner} pastes them into Keel (Claude page, Paste from Claude), which applies them as Claude\'s changes.'),
  ].join("\n");
}

async function playbook(): Promise<string> {
  const d = await getDoc(getDb(), "playbook");
  if (!d?.body.trim()) return say("## Playbook: {owner}'s standing instructions\n\nThe playbook is empty.");
  return [say("## Playbook: {owner}'s standing instructions"), "", `Last edited ${stamp(d.updatedAt)}${d.updatedBy ? ` by ${d.updatedBy}` : ""}.`, "", demote(d.body, 1, true)].join("\n");
}

function periodSection(b: Briefing, s: Settings): string {
  const p = b.period;
  const key = p.key;
  const name = `${MONTHS[Number(key.slice(5, 7)) - 1]} ${key.slice(0, 4)}`;
  const last = addDays(p.end, -1);
  const safe = b.safeToSpend;
  const out = [
    `## The period: ${name}`,
    "",
    `${day(p.start)} to ${day(last)}, ${s.periodMode === "payday" ? "payday to payday" : "a calendar month"}; ${safe.daysLeft === 1 ? "1 day left" : `${safe.daysLeft} days left`}, today included.`,
    "",
    `- Safe to spend: ${eur(safe.perDayCents)} a day until ${day(safe.until)} (Flex left ${eur(safe.flexLeftCents)}${safe.fixedShortfallCents ? `, after covering a Fixed shortfall of ${eur(safe.fixedShortfallCents)}` : ""}).`,
    `- Extras available: ${eur(safe.extrasCents)}. Meal card balance: ${eur(safe.mealCardCents)} (food only, never free money).`,
    `- Income arrived ${eur(p.incomeArrivedCents)}${p.incomeExpectedCents ? `, ${eur(p.incomeExpectedCents)} still expected` : ""}. Ready to assign: ${eur(p.readyToAssignCents)}.`,
    `- Net worth ${eur(b.netWorth.cents)}${b.netWorth.changeSinceSnapshotCents != null ? ` (${b.netWorth.changeSinceSnapshotCents >= 0 ? "+" : ""}${eur(b.netWorth.changeSinceSnapshotCents)} since the last close)` : ""}; owed to future me ${eur(b.netWorth.owedToFutureMeCents)}.`,
    p.previousPeriodOpen ? `- The previous period (${p.previousPeriodOpen}) is not closed yet.` : null,
    "",
    "### Buckets",
    "",
    table(
      ["Bucket", "Key", "Planned", "Spent", "Left", "Pace"],
      p.buckets.map((x) => [BUCKET[x.bucket]?.label ?? x.bucket, `\`${x.bucket}\``, eur(x.plannedCents), eur(x.spentCents), eur(x.leftCents), x.leftCents < 0 ? "over" : x.tone ? TONE_WORD[x.tone]! : "—"]),
    ),
  ];
  return out.filter((l) => l !== null).join("\n");
}

function dueSection(b: Briefing): string {
  const out: string[] = [];
  out.push("### Bills due in the next 14 days", "");
  out.push(b.billsDue14.length ? table(["Bill", "Amount", "Due", "Autopay", "Entry"], b.billsDue14.map((x) => [x.bill, eur(x.cents), day(x.date), x.autopay ? "yes" : "no", String(x.entry)])) : "None.");
  out.push("", "### Expected income (confirm_expected takes the entry number)", "");
  out.push(b.expectedEntries.length ? table(["Entry", "What", "Amount", "Date", "Wallet"], b.expectedEntries.map((x) => [String(x.entry), x.payee ?? "", eur(x.cents), `${day(x.date)}${x.overdue ? ", overdue" : ""}`, x.wallet])) : "None in the next 14 days.");
  out.push("", `### Review queue`, "", b.reviewQueue ? `${b.reviewQueue} ${b.reviewQueue === 1 ? "item waits" : "items wait"} for ${say("{owner}")} (imported lines and drafts). Nothing there counts until ${say("{owner}")} confirms.` : "Empty.");
  return out.join("\n");
}

function plansSection(b: Briefing): string {
  const out = ["### Goals", ""];
  out.push(b.goals.length ? table(["Goal", "Saved", "Target", "By", "Monthly need", "On pace"], b.goals.map((g) => [g.goal, eur(g.savedCents), eur(g.targetCents), g.targetDate ? day(g.targetDate) : "no date", eur(g.monthlyNeedCents), g.onPace == null ? "—" : g.onPace ? "yes" : "behind"])) : "No active goals.");
  out.push("", "### Advances (credit from future me)", "");
  out.push(b.advances.length ? table(["Advance", "Reason", "Bucket", "Outstanding", "Next installment"], b.advances.map((a) => [String(a.advance), a.reason, a.bucket, eur(a.outstandingCents), a.next ? `${eur(a.next.cents)} in ${a.next.period}` : "—"])) : "None open.");
  if (b.readyWishes.length) out.push("", "### Wishes past their waiting period", "", ...b.readyWishes.map((w) => `- ${w.wish} (${eur(w.priceCents)}), wish ${w.id}`));
  return out.join("\n");
}

async function namesSection(): Promise<string> {
  const db = getDb();
  const [ws, bal, cats] = await Promise.all([listWallets(db), walletBalances(db), listCategories(db)]);
  const expense = cats.filter((c) => c.kind === "expense");
  const income = cats.filter((c) => c.kind === "income");
  return [
    "## Names Claude may use",
    "",
    "### Wallets",
    "",
    table(["Wallet", "Kind", "Balance"], ws.map((w) => [w.name, w.kind === "meal_card" ? "meal card (food categories only)" : w.kind, eur(bal.get(w.id) ?? 0)])),
    "",
    "### Expense categories (and the bucket each counts in)",
    "",
    expense.map((c) => `- ${c.name}: ${c.bucketKey ? (BUCKET[c.bucketKey as keyof typeof BUCKET]?.label ?? c.bucketKey) : "no bucket"}${c.mealCard ? ", meal card OK" : ""}`).join("\n"),
    "",
    "### Income categories",
    "",
    income.map((c) => `- ${c.name}`).join("\n"),
  ].join("\n");
}

function activitySection(b: Briefing): string {
  if (!b.activity.length) return "";
  return ["### Recent changes in Keel", "", ...b.activity.slice(0, 12).map((a) => `- ${stamp(a.at)} · ${a.who}: ${oneLine(a.summary)}`)].join("\n");
}

// ── how to answer: the ops reference ────────────────────────────────────────
/** What each op is for. Typed against the union, so a new op fails the typecheck until it is described here. */
const PURPOSE: Record<OpName, string> = {
  add_transactions: "Record spending or income. amount is positive; kind (expense, the default, or income) gives the direction. status posted when {owner} told you directly, review for anything read from a screenshot, a receipt or pasted movements. splits divide one payment across wallets (meal card + bank at the same till) or categories and must add up to amount. goal tags spending to a goal.",
  update_transaction: "Change a recorded transaction by its number: date, payee, note, amount, wallet, category, goal, status (review → posted confirms a draft) or receipt fields. Amount, wallet and category only on single-posting transactions.",
  void_transaction: "Void a transaction (it stays, excluded from every sum). Needs a reason.",
  transfer: "Money between two of {owner}'s wallets (an ATM withdrawal, a top-up, money to the broker). No category: a transfer is never spending.",
  confirm_expected: "Confirm an expected entry (salary, meal card load, a bill) by its entry number, with the real amount and date when they differ.",
  skip_expected: "Skip an expected entry that will not happen (a bill cancelled this month).",
  set_balance: "The real balance of a wallet on a date. The difference becomes a visible adjustment (Unlogged spending or Found money).",
  import_statement: "Stage a bank statement for review. Nothing posts until {owner} confirms each line.",
  review_imports: "{Owner}'s decisions on staged statement lines (accept, reject, change, split). Only when {owner} gave them.",
  upsert_rule: "Teach a rule: a payee pattern maps to a category.",
  move_money: "Give money a job: from ready to assign (`unassigned`) or from one bucket or goal to another, in the current period unless period is given.",
  set_split_rule: "Replace an income stream's split rule (stream null = the shared rule for extras). Lines run in order; remainder is last. value is a percent (0-100) on percent lines and euros on fixed_amount lines.",
  upsert_stream: "Add or change an income stream (salary, meal card, bonus, extra).",
  upsert_bill: "Add or change a bill or subscription: amount, band (min, max), every N months from an anchor day (and month).",
  upsert_goal: "Add or change a goal: target, date, priority, and lines (a trip's flights, stay, food).",
  open_advance: "Credit from future me: puts money into Flex or Extras now and takes it back in installments over the next months. Refused past the guardrails, which Claude cannot change.",
  repay_advance: "Repay an advance early from a bucket, a goal or ready to assign.",
  upsert_wish: "Put something on the wishlist; it waits 7 days under €50 and 30 days from €50 before it is ready.",
  buy_wish: "Record buying a wish (creates the expense).",
  drop_wish: "Drop a wish (it counts as money not spent).",
  upsert_instrument: "Add or change a portfolio instrument by ISIN. Record only what {owner} bought; never suggest what to buy.",
  record_trade: "A buy or sell on a broker wallet, with its price, fees and FX.",
  record_dividend: "A dividend received on a broker wallet.",
  set_price: "A closing price for an instrument on a date.",
  upsert_item: "Something {owner} owns (bike, camera, watch): price, date bought, depreciation, uses, warranty.",
  add_day_off: "Days off (vacation, sick, other); they lower the meal card load.",
  upsert_payslip: "A month's payslip figures (gross, duodécimos, meal card, IRS and SS withheld, net).",
  close_period: "Close a period (leftovers sweep or roll, a snapshot, the month's sentence). Only when {owner} asks; reopening is {owner}'s, in the app.",
  write_doc: "Replace the whole body of a doc (the playbook, or a new slug). Only when {owner} asks for it.",
  set_setting: "Change one setting. The advance guardrails are refused: only {owner} changes them in the app.",
  undo_batch: "Take back one batch of changes by its batch id (every result carries it).",
};

type Z = { def: { type: string; innerType?: Z; options?: Z[]; entries?: Record<string, string | number>; values?: unknown[]; element?: Z; shape?: Record<string, Z>; checks?: { _zod?: { def?: { check?: string } } }[] }; shape?: Record<string, Z> };

function unwrap(s: Z): { s: Z; optional: boolean } {
  let optional = false;
  while (s.def.innerType) {
    if (s.def.type === "optional" || s.def.type === "default") optional = true;
    s = s.def.innerType;
  }
  return { s, optional };
}

function typeOf(s: Z): string {
  if (s === (When as unknown as Z)) return "date";
  if (s === (PeriodKey as unknown as Z)) return "YYYY-MM";
  if (s === (Ref as unknown as Z)) return "ref";
  if (s === (Money as unknown as Z)) return "euros";
  if (s === (Target as unknown as Z)) return "bucket key or goal:<ref>";
  switch (s.def.type) {
    case "string":
      return "text";
    case "number":
      return s.def.checks?.some((c) => c._zod?.def?.check === "number_format") ? "int" : "number";
    case "boolean":
      return "true or false";
    case "enum":
      return Object.values(s.def.entries ?? {}).join(" | ");
    case "literal":
      return (s.def.values ?? []).map(String).join(" | ");
    case "array":
      return `list of ${typeOf(unwrap(s.def.element!).s)}`;
    case "object":
      return `{ ${fieldList(s)} }`;
    case "union":
      return (s.def.options ?? []).map((o) => typeOf(unwrap(o).s)).join(" or ");
    default:
      return "any";
  }
}

function fieldList(obj: Z): string {
  const shape = obj.def.shape ?? obj.shape ?? {};
  return Object.entries(shape)
    .filter(([k]) => k !== "op" && k !== "dryRun")
    .map(([k, v]) => {
      const { s, optional } = unwrap(v);
      const t = typeOf(s);
      return `${k}${optional ? "" : "*"}${t === "text" ? "" : ` (${t})`}`;
    })
    .join(", ");
}

function opsReference(): string {
  const options = (Op as unknown as Z).def.options ?? [];
  return options
    .map((o) => {
      const name = String(((o.def.shape ?? o.shape ?? {}).op?.def.values ?? [])[0]) as OpName;
      return `- \`${name}\`: ${PURPOSE[name] ?? ""}\n  Fields: ${fieldList(o)}`;
    })
    .join("\n");
}

async function howToAnswer(today: string): Promise<string> {
  const ws = await listWallets(getDb());
  const meal = ws.find((w) => w.kind === "meal_card")?.name ?? "Meal card";
  const bank = ws.find((w) => w.kind === "bank")?.name ?? "Bank";
  const cash = ws.find((w) => w.kind === "cash")?.name ?? "Cash";
  const lunch = { op: "add_transactions", items: [{ date: today, payee: "Taberna da Sé", amount: "9,80", wallet: meal, category: "Eating out", status: "posted" }] };
  const split = { op: "add_transactions", items: [{ date: today, payee: "Continente", amount: "46,20", wallet: meal, category: "Groceries", status: "review", splits: [{ wallet: meal, category: "Groceries", amount: "30,00" }, { wallet: bank, category: "Groceries", amount: "16,20" }], note: `The meal card covered €30, ${bank} the rest` }] };
  const atm = { op: "transfer", date: today, from: bank, to: cash, amount: "40", note: "ATM" };
  const balance = { op: "set_balance", wallet: meal, date: today, balance: "61,35" };
  const block = (label: string, ops: object[]) => [label, "", "```json", JSON.stringify({ ops }, null, 2), "```"].join("\n");
  return [
    "## How to answer",
    "",
    say("Answer {owner} in plain prose first. When something should be recorded in Keel, end your reply with ONE fenced json block `{ \"ops\": [...] }`. {Owner} pastes it into Keel (Claude page, Paste from Claude). The whole block is applied in one go through the same rules as the MCP tools, logged as Claude's; if one op is refused, nothing is applied and the reason is shown. {Owner} can dry-run it first."),
    "",
    "Rules:",
    say("- Every amount comes from what {owner} gave you or from this brief. Never invent one, never round one."),
    "- Amounts are euros (\"12,40\" or 12.4), always positive; kind gives the direction.",
    `- Dates are YYYY-MM-DD in Lisbon time. Today is ${today}.`,
    "- Refer to wallets, categories, goals, bills and wishes by the exact names in this brief (accent-blind) or by id. A name that fits two is refused: use the id.",
    `- ${meal} is a meal card: food categories only. Its balance is never free money.`,
    say("- Status review for anything read from a photo, a screenshot or pasted movements; posted only when {owner} tells you directly to record it."),
    "- Receipts: add vatRate, nifOnInvoice and efatura in receipt when the receipt shows them.",
    "- Claude records money. It never moves real money and never advises on investments or tax moves.",
    "- Add \"dryRun\": true to an op when unsure; undo_batch takes a batch back.",
    "",
    "### Ops",
    "",
    "Every op is an object with \"op\" and the fields listed. * marks a required field. ref = an id or the exact name. euros = a number or a string like \"12,40\". date = YYYY-MM-DD. text is the default type. Bucket keys: fixed, flex, extras, invest, buffer, goals (meal_card is the system bucket that mirrors the card).",
    "",
    opsReference(),
    "",
    "### Examples (the shape only; the amounts are invented)",
    "",
    block(say(`A lunch on ${meal}, which {owner} told you about:`), [lunch]),
    "",
    block(`A split at the till: the meal card covered part, ${bank} the rest (from a receipt, so status review):`, [split]),
    "",
    block(`A transfer: cash from the ATM:`, [atm]),
    "",
    block(`The real balance of ${meal} from a screenshot:`, [balance]),
  ].join("\n");
}

// ── activity display (the Claude page) ──────────────────────────────────────
/** The door a change came through, as a pill. */
export const VIA: Record<string, { label: string; tone: Tone }> = {
  app: { label: "app", tone: "gray" },
  mcp: { label: "MCP", tone: "blue" },
  inbox: { label: "inbox file", tone: "amber" },
  paste: { label: "pasted", tone: "violet" },
  import: { label: "import", tone: "gray" },
  seed: { label: "seed", tone: "gray" },
  schedule: { label: "schedule", tone: "gray" },
};

/** "Claude · Claude Code" plus the account label when the client carries one
 *  ("claude-code · work") or is one of the labels from Settings. */
export function claudeWho(client: string | null | undefined, accounts: string[] = []): { label: string; app: string | null; account: string | null } {
  const parts = (client ?? "").split(" · ").map((s) => s.trim()).filter(Boolean);
  const account = parts.length > 1 ? parts.slice(1).join(" · ") : parts[0] && accounts.includes(parts[0]) ? parts[0] : null;
  const app = parts.length > 1 || !account ? (parts[0] ?? null) : null;
  return { label: fmtActor("claude", client), app, account };
}

// ── entry point ─────────────────────────────────────────────────────────────
/** The markdown brief for a claude.ai chat: playbook, the period, names, how to answer. */
export async function buildBrief(): Promise<string> {
  const db = getDb();
  const [b, s] = await Promise.all([briefing(db), getSettings(db)]);
  const parts = [header(b.today), await playbook(), periodSection(b, s), dueSection(b), plansSection(b), await namesSection(), activitySection(b), await howToAnswer(b.today)];
  return parts.filter(Boolean).join("\n\n") + "\n";
}
