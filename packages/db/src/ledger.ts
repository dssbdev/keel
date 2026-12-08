import { createHash } from "node:crypto";
import { and, asc, eq, gt, inArray, isNotNull, isNull, lte, sql } from "drizzle-orm";
import {
  APP_ONLY_SETTINGS,
  DEFAULT_BUCKETS,
  DEFAULT_DOCS,
  DEFAULT_EXPENSE_CATEGORIES,
  DEFAULT_INCOME_CATEGORIES,
  DEFAULT_PARAMS,
  SETTING_DEFAULTS,
  SYSTEM_CATEGORIES,
  type Actor,
  type AllocationSource,
  type BillKind,
  type BucketKey,
  type DayOffKind,
  type EfaturaSector,
  type Entity,
  type GoalKind,
  type GoalStatus,
  type ItemCategory,
  type ItemMethod,
  type LoadDay,
  type LoadsFor,
  type MealMode,
  type Ref,
  type Settings,
  type SettingKey,
  type SplitLine,
  type StreamKind,
  type TradeSide,
  type TxnSource,
  type WalletKind,
} from "@bt/schema";
import { config, nameOwner, ownerForClaude, ownerLabel } from "./config.ts";
import type { Db, Dbx, Tx } from "./index.ts";
import {
  activityLog,
  advance,
  allocation,
  bill,
  bucket,
  category,
  dayOff,
  dividend,
  doc,
  fxRate,
  goal,
  goalLine,
  importBatch,
  importLine,
  instrument,
  item,
  param,
  payslip,
  period,
  posting,
  price,
  rule,
  setting,
  snapshot,
  splitRule,
  stream,
  trade,
  txn,
  wallet,
  wish,
} from "./schema.ts";
import { activeGoals, allocationsIn, availableByBucket, billsDueCents, goalContributions, goalSaved, loadRefs, readyToAssign, walletBalances, isRestricted, type Refs } from "./totals.ts";
import { addDays, addMonths, daysBetween, monthKey, nextPeriod, paydayOf, periodByKey, periodFor, today as lisbonToday, type Period, type PeriodSettings } from "./money/periods.ts";
import { mealCardLoad } from "./money/mealcard.ts";
import { evaluateSplit } from "./money/split.ts";
import { checkAdvance, installments, repayLastFirst } from "./money/advances.ts";
import { goalProgress } from "./money/goals.ts";
import { itemValue } from "./money/items.ts";
import { fifo, type TradeIn } from "./money/lots.ts";
import { toCents } from "./money/parse.ts";

// The ledger: the ONLY write path (CLAUDE.md). The app's server actions, the MCP server,
// the inbox and the paste box all come through here, so the meal-card rule, the closed-period
// lock, the release gate and the activity log live in one place. Every write takes an Actor
// and a batch id, and leaves one activity_log row per change saying who did it and through
// which door. Nothing is deleted: transactions are voided, allocations get voidedAt.
//
// Functions take a Db or an open transaction (Dbx). Multi-row writes run inside inTx(), so a
// half-applied transfer or split can't exist; ops.ts wraps whole batches the same way for
// `atomic` and `dryRun`.

export type Fail = { ok: false; error: string; field?: string };
export type Result<T extends object = object> = ({ ok: true } & T) | Fail;
export type WriteOpts = { batchId?: string };

export const fail = (error: string, field?: string): Fail => ({ ok: false, error, field });
export const now = () => new Date().toISOString();
export const newBatchId = () => `b${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;

class Refused extends Error {}
/** Throw inside inTx() to refuse and roll back everything the function wrote. */
export const refuse = (msg: string): never => {
  throw new Refused(msg);
};

/** Runs `fn` in a transaction (a savepoint when `db` is already one). A Fail result or a
 *  refuse() rolls the writes back and comes out as a Fail. */
export async function inTx<T extends object>(db: Dbx, fn: (tx: Tx) => Promise<Result<T>>): Promise<Result<T>> {
  try {
    return await (db as Db).transaction(async (tx) => {
      const r = await fn(tx);
      if (!r.ok) throw new Refused(r.error);
      return r;
    });
  } catch (e) {
    if (e instanceof Refused) return fail(e.message);
    throw e;
  }
}

// ── words ───────────────────────────────────────────────────────────────────
/** Accent- and case-blind form of a name, for comparisons (SQLite's lower() is ASCII-only). */
export const fold = (s: string | null | undefined) =>
  (s ?? "")
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/\s+/g, " ")
    .trim();

export function slugify(s: string): string {
  return s
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/&/g, "and")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/(^-|-$)/g, "");
}

/** The payee as rules see it: folded, digits and punctuation dropped, whitespace collapsed. */
export const normPayee = (s: string | null | undefined) =>
  fold(s)
    .replace(/[0-9]+/g, " ")
    .replace(/[^a-z& ]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();

/** "€1,234.56", "−€12.40" (true minus): amounts inside messages that reach Claude or the UI. */
export function eur(cents: number, whole = false): string {
  const neg = cents < 0;
  const abs = Math.abs(cents);
  // Whole euros: cents only under €10, and never ".00" ("€0 spent", not "€0.00 spent").
  const showCents = !whole || (abs < 1000 && abs % 100 !== 0);
  const n = showCents ? (abs / 100).toFixed(2) : String(Math.round(abs / 100));
  const [i, d] = n.split(".");
  const body = i!.replace(/\B(?=(\d{3})+(?!\d))/g, ",") + (d ? `.${d}` : "");
  return `${neg ? "−" : ""}€${body}`;
}

const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
/** "October 2026" for a period key. */
export const periodWords = (key: string) => `${MONTHS[Number(key.slice(5, 7)) - 1]} ${key.slice(0, 4)}`;
/** "5 Oct 2026". */
export const dayWords = (iso: string) => `${Number(iso.slice(8, 10))} ${MONTHS[Number(iso.slice(5, 7)) - 1]!.slice(0, 3)} ${iso.slice(0, 4)}`;

// ── actors and the activity log ─────────────────────────────────────────────
/** The owner, working in the app. */
export const OWNER: Actor = { actor: "owner", via: "app" };
export const SYSTEM: Actor = { actor: "system", via: "schedule" };

export function actorLabel(a: Pick<Actor, "actor" | "client">): string {
  if (a.actor === "owner") return ownerLabel();
  if (a.actor === "system") return "System";
  return a.client ? `Claude · ${a.client}` : "Claude";
}

const actorCols = (a: Actor, batchId: string | null) => ({ batchId, actor: a.actor, via: a.via, client: a.client ?? null });

type LogEntry = { action: string; entity: Entity; entityId?: number | null; period?: string | null; summary: string; data?: Record<string, unknown> | null };

export async function record(db: Dbx, a: Actor, batchId: string | null, e: LogEntry) {
  await db.insert(activityLog).values({ at: now(), actor: a.actor, via: a.via, client: a.client ?? null, action: e.action, entity: e.entity, entityId: e.entityId ?? null, period: e.period ?? null, summary: e.summary, data: e.data ?? null, batchId });
}

const sourceOf = (a: Actor): TxnSource => (a.via === "mcp" ? "mcp" : a.via === "paste" ? "paste" : a.via === "inbox" ? "inbox" : a.via === "seed" ? "seed" : a.via === "import" ? "import" : "manual");

// ── settings, params, docs ──────────────────────────────────────────────────
/** The two stored holiday switches. A switch saved under another name by an earlier version
 *  (the local holiday had its own key) reads as `municipal`. */
function holidayFlags(v: unknown): { carnaval: boolean; municipal: boolean } {
  const h = (v && typeof v === "object" ? v : {}) as Record<string, unknown>;
  return { carnaval: h.carnaval === true, municipal: Object.entries(h).some(([k, x]) => k !== "carnaval" && x === true) };
}

/** The stored settings over the defaults; the config supplies the owner's name, the Claude
 *  account labels and the local holiday where the database has none. */
export async function getSettings(db: Dbx): Promise<Settings> {
  const rows = await db.select().from(setting);
  const cfg = config();
  const out = { ...structuredClone(SETTING_DEFAULTS), ownerName: cfg.owner ?? "", claudeAccounts: [...cfg.claudeAccounts] } as Record<string, unknown>;
  for (const r of rows) if (r.key in out) out[r.key] = r.value;
  out.holidays = { ...holidayFlags(out.holidays), municipalDay: cfg.municipalHoliday };
  return out as Settings;
}

export const periodSettings = (s: Pick<Settings, "periodMode" | "payday" | "holidays">): PeriodSettings => ({ periodMode: s.periodMode, payday: s.payday, holidays: s.holidays });

export async function setSetting(db: Dbx, a: Actor, key: string, value: unknown, o: WriteOpts = {}): Promise<Result<{ key: string }>> {
  if (!(key in SETTING_DEFAULTS)) return fail(`no setting "${key}" (known: ${Object.keys(SETTING_DEFAULTS).join(", ")})`, "key");
  const k = key as SettingKey;
  if (APP_ONLY_SETTINGS.includes(k) && !(a.actor === "owner" && a.via === "app")) return fail(`${key} can only be changed by ${ownerForClaude()} in the app (Settings)`, "key");
  const def = SETTING_DEFAULTS[k];
  if (def !== null && typeof def !== typeof value && !(Array.isArray(def) && Array.isArray(value))) return fail(`${key} expects a ${Array.isArray(def) ? "list" : typeof def}`, "value");
  const merged = def && typeof def === "object" && !Array.isArray(def) && value && typeof value === "object" ? { ...(def as object), ...(await getSettings(db))[k] as object, ...(value as object) } : value;
  const v = k === "holidays" ? holidayFlags(merged) : merged;
  await db
    .insert(setting)
    .values({ key, value: v, updatedAt: now() })
    .onConflictDoUpdate({ target: setting.key, set: { value: v, updatedAt: now() } });
  await record(db, a, o.batchId ?? null, { action: "updated", entity: "setting", summary: `Set ${key}`, data: { key, value: v } });
  return { ok: true, key };
}

/** A yearly parameter (SPEC §6.1). Falls back to the latest earlier year (the previous
 *  year's values stay in place until the owner checks the new ones). */
export async function getParam<T = unknown>(db: Dbx, year: number, key: string): Promise<{ year: number; value: T; verified: boolean; source: string | null } | null> {
  const rows = await db
    .select()
    .from(param)
    .where(and(eq(param.key, key), lte(param.year, year)));
  const best = rows.sort((x, y) => y.year - x.year)[0];
  return best ? { year: best.year, value: best.value as T, verified: best.verified, source: best.source } : null;
}

export async function setParam(db: Dbx, a: Actor, input: { year: number; key: string; value: unknown; source?: string | null; verified?: boolean }, o: WriteOpts = {}): Promise<Result<{ key: string }>> {
  if (a.actor !== "owner") return fail(`Parameters are changed by ${ownerForClaude()} in the app (Settings)`);
  const source = input.source ?? config().owner ?? "Owner";
  await db
    .insert(param)
    .values({ year: input.year, key: input.key, value: input.value, source, verified: input.verified ?? true, updatedAt: now() })
    .onConflictDoUpdate({ target: [param.year, param.key], set: { value: input.value, source, verified: input.verified ?? true, updatedAt: now() } });
  await record(db, a, o.batchId ?? null, { action: "updated", entity: "param", summary: `Set ${input.key} for ${input.year}`, data: input });
  return { ok: true, key: input.key };
}

export async function getDoc(db: Dbx, slug: string) {
  const [d] = await db.select().from(doc).where(eq(doc.slug, slug));
  return d ?? null;
}

export async function writeDoc(db: Dbx, a: Actor, slug: string, input: { title?: string | null; body: string }, o: WriteOpts = {}): Promise<Result<{ slug: string }>> {
  const s = slugify(slug);
  if (!s) return fail("A doc needs a slug.", "slug");
  const cur = await getDoc(db, s);
  const title = input.title?.trim() || cur?.title || s.replace(/-/g, " ").replace(/^./, (c) => c.toUpperCase());
  if (cur) await db.update(doc).set({ title, body: input.body, updatedAt: now(), updatedBy: actorLabel(a) }).where(eq(doc.slug, s));
  else await db.insert(doc).values({ slug: s, title, body: input.body, updatedAt: now(), updatedBy: actorLabel(a) });
  await record(db, a, o.batchId ?? null, { action: cur ? "updated" : "created", entity: "doc", summary: `${cur ? "Edited" : "Created"} the doc ${title}`, data: { slug: s, chars: input.body.length } });
  return { ok: true, slug: s };
}

// ── defaults ────────────────────────────────────────────────────────────────
/** Idempotent: buckets, categories, the default wallets and streams (fresh database only),
 *  the split rules, the playbook and the yearly parameters exist. Runs after every migrate. */
export async function ensureDefaults(db: Db) {
  const haveBuckets = new Set((await db.select({ key: bucket.key }).from(bucket)).map((b) => b.key));
  for (const [i, b] of DEFAULT_BUCKETS.entries()) if (!haveBuckets.has(b.key)) await db.insert(bucket).values({ key: b.key, name: b.name, rollover: b.rollover, sweepTo: b.sweepTo, system: b.system, sort: (i + 1) * 10 });
  const buckets = new Map((await db.select().from(bucket)).map((b) => [b.key, b.id]));

  const haveCats = new Set((await db.select({ name: category.name }).from(category)).map((c) => fold(c.name)));
  for (const [i, c] of DEFAULT_EXPENSE_CATEGORIES.entries()) {
    if (!haveCats.has(fold(c.name))) await db.insert(category).values({ name: c.name, kind: "expense", bucketId: buckets.get(c.bucket) ?? null, mealCard: c.mealCard, efatura: c.efatura, oneOff: !!c.oneOff, sort: (i + 1) * 10 });
  }
  for (const [i, name] of DEFAULT_INCOME_CATEGORIES.entries()) {
    const mealCard = name === SYSTEM_CATEGORIES.mealLoad || name === SYSTEM_CATEGORIES.found;
    if (!haveCats.has(fold(name))) await db.insert(category).values({ name, kind: "income", mealCard, sort: 1000 + (i + 1) * 10 });
  }

  const [anyWallet] = await db.select({ id: wallet.id }).from(wallet).limit(1);
  if (!anyWallet) for (const [i, w] of config().wallets.entries()) await db.insert(wallet).values({ name: w.name, kind: w.kind, scope: w.scope ?? null, sort: (i + 1) * 10 });

  const [anyStream] = await db.select({ id: stream.id }).from(stream).limit(1);
  if (!anyStream) {
    const ws = await db.select().from(wallet);
    const cs = await db.select().from(category);
    const bank = ws.find((w) => w.kind === "bank");
    const meal = ws.find((w) => w.kind === "meal_card");
    const cat = (n: string) => cs.find((c) => c.name === n)?.id ?? null;
    if (bank) {
      const [sal] = await db.insert(stream).values({ name: "Salary", kind: "salary", walletId: bank.id, categoryId: cat(SYSTEM_CATEGORIES.salary), sort: 10 }).returning({ id: stream.id });
      const bonus = config().bonus;
      await db.insert(stream).values({ name: bonus.name, kind: "bonus", walletId: bank.id, categoryId: cat(SYSTEM_CATEGORIES.bonus), amountCents: bonus.amountCents, months: bonus.months, sort: 30 });
      await db
        .insert(splitRule)
        .values({ streamId: sal!.id, lines: [{ target: "fixed", kind: "bills_due" }, { target: "flex", kind: "remainder" }] })
        .onConflictDoNothing();
    }
    if (meal) await db.insert(stream).values({ name: "Meal card", kind: "meal_card", walletId: meal.id, categoryId: cat(SYSTEM_CATEGORIES.mealLoad), mode: "per_worked_day", loadsFor: "current", loadDay: "payday", sort: 20 });
  }
  const rules = await db.select({ streamId: splitRule.streamId }).from(splitRule);
  if (!rules.some((r) => r.streamId === null)) await db.insert(splitRule).values({ streamId: null, lines: [] });

  const docs = new Set((await db.select({ slug: doc.slug }).from(doc)).map((d) => d.slug));
  for (const d of DEFAULT_DOCS) if (!docs.has(d.slug)) await db.insert(doc).values({ slug: d.slug, title: d.title, body: nameOwner(d.body), updatedAt: now(), updatedBy: "System" });

  for (const p of DEFAULT_PARAMS) await db.insert(param).values({ year: p.year, key: p.key, value: p.value, source: p.source, verified: p.verified }).onConflictDoNothing();
}

// ── refs: never guess ───────────────────────────────────────────────────────
type Named = { id: number; name: string };

function matchRef<T extends Named>(rows: T[], ref: Ref): T[] {
  const s = String(ref).trim();
  if (typeof ref === "number" || /^\d+$/.test(s)) {
    const hit = rows.filter((r) => r.id === Number(s));
    if (hit.length) return hit;
  }
  const f = fold(s);
  const sl = slugify(s);
  return rows.filter((r) => fold(r.name) === f || slugify(r.name) === sl);
}

/** Exactly one row for a ref, else a sentence: none matches, or two match (named). */
export function oneOf<T extends Named>(rows: T[], ref: Ref, what: string): T | string {
  const found = matchRef(rows, ref);
  if (found.length === 1) return found[0]!;
  if (!found.length) return `no ${what} matches "${ref}" (id or exact name)`;
  return `${found.length} ${what}s match "${ref}" (${found
    .slice(0, 5)
    .map((r) => `${r.name}, id ${r.id}`)
    .join("; ")}): use the id`;
}

export async function needWallet(db: Dbx, ref: Ref) {
  return oneOf((await db.select().from(wallet)).filter((w) => !w.archivedAt || /^\d+$/.test(String(ref))), ref, "wallet");
}
export async function needCategory(db: Dbx, ref: Ref, kind?: "expense" | "income") {
  const rows = (await db.select().from(category)).filter((c) => !kind || c.kind === kind);
  return oneOf(rows, ref, kind ? `${kind} category` : "category");
}
export async function needGoal(db: Dbx, ref: Ref) {
  return oneOf(await db.select().from(goal), ref, "goal");
}
export async function needBill(db: Dbx, ref: Ref) {
  return oneOf(await db.select().from(bill), ref, "bill");
}
export async function needStream(db: Dbx, ref: Ref) {
  return oneOf(await db.select().from(stream), ref, "stream");
}
export async function needWish(db: Dbx, ref: Ref) {
  return oneOf(await db.select().from(wish), ref, "wish");
}
export async function needItem(db: Dbx, ref: Ref) {
  return oneOf(await db.select().from(item), ref, "item");
}
export async function needInstrument(db: Dbx, ref: Ref) {
  const rows = await db.select().from(instrument);
  const byIsin = rows.filter((r) => r.isin === String(ref).trim().toUpperCase() || (r.yahooSymbol && r.yahooSymbol.toUpperCase() === String(ref).trim().toUpperCase()));
  return byIsin.length === 1 ? byIsin[0]! : oneOf(rows, ref, "instrument");
}

// ── periods and the lock ────────────────────────────────────────────────────
export async function periodOf(db: Dbx, date: string, s?: Settings): Promise<Period> {
  return periodFor(date, periodSettings(s ?? (await getSettings(db))));
}

export async function currentPeriod(db: Dbx, s?: Settings, today = lisbonToday()): Promise<Period> {
  return periodOf(db, today, s);
}

/** The closed period holding `date`, if any (closed periods take no postings and no voids). */
export async function closedFor(db: Dbx, date: string): Promise<string | null> {
  const [row] = await db
    .select({ key: period.key })
    .from(period)
    .where(and(isNotNull(period.closedAt), lte(period.start, date), gt(period.end, date)))
    .limit(1);
  return row?.key ?? null;
}

export async function isPeriodClosed(db: Dbx, key: string): Promise<boolean> {
  const [row] = await db.select({ closedAt: period.closedAt }).from(period).where(eq(period.key, key));
  return !!row?.closedAt;
}

const lockedSentence = (key: string) => `${periodWords(key)} is closed: ${ownerForClaude()} reopens it in the app first`;

async function lockCheck(db: Dbx, ...dates: (string | null | undefined)[]) {
  for (const d of dates) {
    if (!d) continue;
    const k = await closedFor(db, d);
    if (k) return lockedSentence(k);
  }
  return null;
}

// ── allocations ─────────────────────────────────────────────────────────────
export type AllocTarget = { bucket: BucketKey; goalId?: number | null };

async function allocate(db: Dbx, a: Actor, batchId: string, refs: Refs, x: { period: string; target: AllocTarget; amountCents: number; source: AllocationSource; txnId?: number | null; advanceId?: number | null; note?: string | null }) {
  if (!x.amountCents) return;
  const b = refs.bucketByKey.get(x.target.bucket);
  if (!b) throw new Error(`no bucket ${x.target.bucket}`);
  await db.insert(allocation).values({ period: x.period, bucketId: b.id, goalId: x.target.goalId ?? null, amountCents: x.amountCents, source: x.source, txnId: x.txnId ?? null, advanceId: x.advanceId ?? null, note: x.note ?? null, ...actorCols(a, batchId) });
}

/** A split-rule target (`fixed`, `goal:3`) as a bucket + goal. */
export const targetOf = (t: SplitLine["target"]): AllocTarget => (t.startsWith("goal:") ? { bucket: "goals", goalId: Number(t.slice(5)) } : { bucket: t as BucketKey });

/** What a goal needs per period now (SPEC §3.11): ceil(remaining / periods left). */
async function goalNeedsFor(db: Dbx, p: Period, s: Settings, today: string): Promise<{ goalId: number; cents: number }[]> {
  const saved = await goalSaved(db);
  const already = new Map<number, number>();
  for (const a of await allocationsIn(db, p.key)) if (a.goalId && a.amountCents > 0 && (a.source === "split" || a.source === "assign")) already.set(a.goalId, (already.get(a.goalId) ?? 0) + a.amountCents);
  const out: { goalId: number; cents: number }[] = [];
  for (const g of await activeGoals(db)) {
    if (!g.targetDate) continue;
    const left = Math.max(1, monthsBetweenKeys(p.key, (await periodOf(db, g.targetDate, s)).key) + 1);
    const prog = goalProgress({ targetCents: g.targetCents, savedCents: saved.get(g.id) ?? 0, startOn: g.createdOn, targetDate: g.targetDate, today, periodsLeft: left, avgMonthlyCents: 0 });
    const need = Math.max(0, prog.monthlyNeedCents - (already.get(g.id) ?? 0));
    if (need > 0) out.push({ goalId: g.id, cents: need });
  }
  return out;
}

const monthsBetweenKeys = (a: string, b: string) => (Number(b.slice(0, 4)) - Number(a.slice(0, 4))) * 12 + Number(b.slice(5, 7)) - Number(a.slice(5, 7));

async function taxReserveGoal(db: Dbx, a: Actor, batchId: string, addCents: number): Promise<number> {
  const [g] = await db.select().from(goal).where(eq(goal.name, "Tax reserve"));
  if (g) {
    await db.update(goal).set({ targetCents: g.targetCents + addCents, updatedAt: now() }).where(eq(goal.id, g.id));
    return g.id;
  }
  const [row] = await db.insert(goal).values({ name: "Tax reserve", kind: "other", targetCents: addCents, priority: 99, createdOn: lisbonToday() }).returning({ id: goal.id });
  await record(db, a, batchId, { action: "created", entity: "goal", entityId: row!.id, summary: "Created the Tax reserve goal (money set aside for Category B, not a tax calculation)" });
  return row!.id;
}

/** Gives posted income its jobs (SPEC §3.6, §3.8, §6.6): meal-card income to the Meal card
 *  bucket; Category B extras first move reservePct into the Tax reserve goal; then the
 *  stream's split rule (or the shared extras rule). No rule: it stays in ready to assign. */
async function splitIncome(db: Dbx, a: Actor, batchId: string, refs: Refs, s: Settings, t: { txnId: number; date: string; walletId: number; categoryId: number | null; streamId: number | null; cents: number }) {
  if (t.cents <= 0) return;
  const p = await periodOf(db, t.date, s);
  if (isRestricted(refs.wallets.get(t.walletId))) {
    await allocate(db, a, batchId, refs, { period: p.key, target: { bucket: "meal_card" }, amountCents: t.cents, source: "split", txnId: t.txnId });
    return;
  }
  const streams = await db.select().from(stream);
  const st = t.streamId ? streams.find((x) => x.id === t.streamId) : streams.find((x) => x.active && x.kind !== "extra" && x.kind !== "meal_card" && x.categoryId === t.categoryId);
  const cat = t.categoryId ? refs.categories.get(t.categoryId) : undefined;
  const categoryB = !!st?.categoryB || fold(cat?.name) === fold(SYSTEM_CATEGORIES.freelance);
  let rest = t.cents;
  if (categoryB && s.reservePct > 0) {
    const reserve = Math.round((t.cents * s.reservePct) / 100);
    const gid = await taxReserveGoal(db, a, batchId, reserve);
    await allocate(db, a, batchId, refs, { period: p.key, target: { bucket: "goals", goalId: gid }, amountCents: reserve, source: "assign", txnId: t.txnId, note: `Tax reserve ${s.reservePct}%` });
    rest -= reserve;
  }
  const rules = await db.select().from(splitRule);
  const r = st && st.kind !== "extra" ? rules.find((x) => x.streamId === st.id) : rules.find((x) => x.streamId === null);
  if (!r || !r.lines.length || rest <= 0) return;
  const fixedId = refs.bucketByKey.get("fixed")?.id;
  const allocs = await allocationsIn(db, p.key);
  const fixedAlready = allocs.filter((x) => x.bucketId === fixedId && (x.source === "split" || x.source === "assign")).reduce((sum, x) => sum + x.amountCents, 0);
  const ctx = { billsDueCents: Math.max(0, (await billsDueCents(db, p)) - fixedAlready), goalNeeds: await goalNeedsFor(db, p, s, t.date) };
  for (const part of evaluateSplit(rest, r.lines, ctx)) await allocate(db, a, batchId, refs, { period: p.key, target: targetOf(part.target), amountCents: part.cents, source: "split", txnId: t.txnId });
}

async function voidAllocationsOf(db: Dbx, txnId: number) {
  await db.update(allocation).set({ voidedAt: now() }).where(and(eq(allocation.txnId, txnId), isNull(allocation.voidedAt)));
}

// ── transactions ────────────────────────────────────────────────────────────
export type Receipt = { vatRate?: number | null; nifOnInvoice?: boolean | null; efatura?: EfaturaSector | null };

export type TxnInput = {
  date: string;
  payee?: string | null;
  /** Positive cents; `kind` gives the direction. */
  amountCents: number;
  kind: "expense" | "income";
  walletId: number;
  categoryId?: number | null;
  note?: string | null;
  status?: "posted" | "review";
  goalId?: number | null;
  splits?: { walletId?: number | null; categoryId: number; amountCents: number; memo?: string | null }[];
  receipt?: Receipt;
  /** A refund of this transaction: a positive posting in its expense category. */
  refundOf?: number | null;
  externalId?: string | null;
  source?: TxnSource;
  streamId?: number | null;
  itemId?: number | null;
  hash?: string | null;
  importLineId?: number | null;
  /** An explicit bucket for every posting (wins over goal, meal card and category). */
  bucketId?: number | null;
};

type Prepared = { input: TxnInput; postings: { walletId: number; categoryId: number; amountCents: number; memo: string | null }[]; efatura: EfaturaSector | null; refund: boolean };

const isDate = (d: string) => /^\d{4}-\d{2}-\d{2}$/.test(d) && !Number.isNaN(Date.parse(`${d}T12:00:00Z`));

async function prepareTxn(db: Dbx, refs: Refs, it: TxnInput): Promise<Prepared | string> {
  if (!isDate(it.date)) return `"${it.date}" is not a date (YYYY-MM-DD)`;
  if (!Number.isInteger(it.amountCents) || it.amountCents <= 0) return "the amount must be positive (kind gives the direction)";
  const locked = await lockCheck(db, it.date);
  if (locked) return locked;
  const w = refs.wallets.get(it.walletId);
  if (!w) return `no wallet ${it.walletId}`;
  if (w.archivedAt) return `${w.name} is archived`;
  const refund = !!it.refundOf;
  if (refund) {
    const [orig] = await db.select().from(txn).where(eq(txn.id, it.refundOf!));
    if (!orig || orig.kind !== "expense") return `transaction ${it.refundOf} is not an expense to refund`;
  }
  const lines = it.splits?.length ? it.splits.map((x) => ({ walletId: x.walletId ?? it.walletId, categoryId: x.categoryId, amountCents: x.amountCents, memo: x.memo ?? null })) : it.categoryId ? [{ walletId: it.walletId, categoryId: it.categoryId, amountCents: it.amountCents, memo: null }] : null;
  if (!lines) return "a category is needed";
  if (it.splits?.length) {
    const sum = lines.reduce((s, l) => s + l.amountCents, 0);
    if (sum !== it.amountCents) return `the splits add up to ${eur(sum)}, not ${eur(it.amountCents)}`;
  }
  const want = refund ? "expense" : it.kind;
  const postings: Prepared["postings"] = [];
  for (const l of lines) {
    if (!Number.isInteger(l.amountCents) || l.amountCents <= 0) return "every split amount must be positive";
    const c = refs.categories.get(l.categoryId);
    if (!c) return `no category ${l.categoryId}`;
    if (c.kind !== want) return `${c.name} is an ${c.kind} category, not ${want === "expense" ? "an expense" : "an income"} one`;
    const lw = refs.wallets.get(l.walletId);
    if (!lw) return `no wallet ${l.walletId}`;
    if (lw.scope === "food" && !c.mealCard) return `${lw.name} is a meal card: ${c.name} can't be paid with it (food categories only)`;
    postings.push({ walletId: l.walletId, categoryId: l.categoryId, amountCents: want === "expense" && !refund ? -l.amountCents : l.amountCents, memo: l.memo });
  }
  if (it.goalId) {
    const [g] = await db.select({ id: goal.id }).from(goal).where(eq(goal.id, it.goalId));
    if (!g) return `no goal ${it.goalId}`;
  }
  const first = refs.categories.get(lines[0]!.categoryId)!;
  const efatura = it.receipt?.efatura !== undefined ? (it.receipt.efatura ?? null) : want === "expense" ? ((first.efatura as EfaturaSector | null) ?? null) : null;
  return { input: it, postings, efatura, refund };
}

async function insertPrepared(db: Dbx, a: Actor, batchId: string, refs: Refs, s: Settings, p: Prepared): Promise<{ id: number; skipped: boolean }> {
  const it = p.input;
  const source = it.source ?? sourceOf(a);
  if (it.externalId) {
    const [dupe] = await db
      .select({ id: txn.id })
      .from(txn)
      .where(and(eq(txn.source, source), eq(txn.externalId, it.externalId)));
    if (dupe) return { id: dupe.id, skipped: true };
  }
  const status = it.status ?? "posted";
  const [row] = await db
    .insert(txn)
    .values({ date: it.date, kind: it.kind === "income" && !p.refund ? "income" : "expense", status, payee: it.payee?.trim() || null, note: it.note?.trim() || null, source, externalId: it.externalId ?? null, hash: it.hash ?? null, streamId: it.streamId ?? null, goalId: it.goalId ?? null, itemId: it.itemId ?? null, refundOf: it.refundOf ?? null, vatRate: it.receipt?.vatRate ?? null, nifOnInvoice: it.receipt?.nifOnInvoice ?? null, efatura: p.efatura, importLineId: it.importLineId ?? null, ...actorCols(a, batchId) })
    .returning({ id: txn.id });
  const id = row!.id;
  for (const x of p.postings) await db.insert(posting).values({ txnId: id, walletId: x.walletId, amountCents: x.amountCents, categoryId: x.categoryId, bucketId: it.bucketId ?? null, memo: x.memo });
  const total = p.postings.reduce((sum, x) => sum + x.amountCents, 0);
  const who = it.payee?.trim() || refs.categories.get(p.postings[0]!.categoryId)?.name || "";
  await record(db, a, batchId, { action: status === "review" ? "drafted" : "posted", entity: "txn", entityId: id, period: (await periodOf(db, it.date, s)).key, summary: `${status === "review" ? "Drafted for review" : p.refund ? "Refund" : it.kind === "income" ? "Income" : "Spent"} ${eur(Math.abs(total))}${who ? ` · ${who}` : ""}` });
  if (status === "posted" && it.kind === "income" && !p.refund) await splitPostings(db, a, batchId, refs, s, id, it.date, it.streamId ?? null);
  return { id, skipped: false };
}

/** Runs splitIncome per wallet for a posted income transaction. */
async function splitPostings(db: Dbx, a: Actor, batchId: string, refs: Refs, s: Settings, txnId: number, date: string, streamId: number | null) {
  const ps = await db.select().from(posting).where(eq(posting.txnId, txnId));
  const byWallet = new Map<number, { cents: number; categoryId: number | null }>();
  for (const x of ps) {
    const cur = byWallet.get(x.walletId) ?? { cents: 0, categoryId: x.categoryId };
    cur.cents += x.amountCents;
    byWallet.set(x.walletId, cur);
  }
  for (const [walletId, v] of byWallet) await splitIncome(db, a, batchId, refs, s, { txnId, date, walletId, categoryId: v.categoryId, streamId, cents: v.cents });
}

/** Records one or more transactions atomically (SPEC §5 add_transactions). An item with an
 *  externalId already recorded from the same source is skipped. */
export async function addTransactions(db: Dbx, a: Actor, items: TxnInput[], o: WriteOpts = {}): Promise<Result<{ ids: number[]; skipped: number; batchId: string }>> {
  if (!items.length) return fail("nothing to add");
  const batchId = o.batchId ?? newBatchId();
  const refs = await loadRefs(db);
  const prepared: Prepared[] = [];
  for (const [i, it] of items.entries()) {
    const v = await prepareTxn(db, refs, it);
    if (typeof v === "string") return fail(items.length > 1 ? `item ${i + 1}: ${v}` : v);
    prepared.push(v);
  }
  const s = await getSettings(db);
  return inTx(db, async (tx) => {
    const ids: number[] = [];
    let skipped = 0;
    for (const p of prepared) {
      const r = await insertPrepared(tx, a, batchId, refs, s, p);
      ids.push(r.id);
      if (r.skipped) skipped++;
    }
    return { ok: true, ids, skipped, batchId };
  });
}

export type TxnPatch = { date?: string; payee?: string | null; note?: string | null; amountCents?: number; walletId?: number; categoryId?: number; goalId?: number | null; status?: "posted" | "review"; receipt?: Receipt };

export async function updateTransaction(db: Dbx, a: Actor, txnId: number, patch: TxnPatch, o: WriteOpts = {}): Promise<Result<{ id: number }>> {
  const [t] = await db.select().from(txn).where(eq(txn.id, txnId));
  if (!t) return fail(`no transaction ${txnId}`);
  if (t.status === "void") return fail(`transaction ${txnId} is void`);
  if (t.status === "expected") return fail(`transaction ${txnId} is an expected entry: confirm or skip it`);
  const locked = await lockCheck(db, t.date, patch.date);
  if (locked) return fail(locked);
  if (patch.date && !isDate(patch.date)) return fail(`"${patch.date}" is not a date`);
  const ps = await db.select().from(posting).where(eq(posting.txnId, txnId));
  const money = patch.amountCents !== undefined || patch.walletId !== undefined || patch.categoryId !== undefined;
  if (money && (ps.length !== 1 || t.kind === "transfer" || t.kind === "trade" || t.kind === "adjustment")) return fail("this transaction has several postings or is a transfer: void it and record it again");
  const refs = await loadRefs(db);
  const p0 = ps[0];
  if (money && p0) {
    if (patch.amountCents !== undefined && (!Number.isInteger(patch.amountCents) || patch.amountCents <= 0)) return fail("the amount must be positive");
    const c = refs.categories.get(patch.categoryId ?? p0.categoryId ?? 0);
    const w = refs.wallets.get(patch.walletId ?? p0.walletId);
    if (!c || !w) return fail("unknown wallet or category");
    const want = t.refundOf ? "expense" : t.kind;
    if (c.kind !== want) return fail(`${c.name} is an ${c.kind} category`);
    if (w.scope === "food" && !c.mealCard) return fail(`${w.name} is a meal card: ${c.name} can't be paid with it (food categories only)`);
  }
  if (patch.goalId) {
    const [g] = await db.select({ id: goal.id }).from(goal).where(eq(goal.id, patch.goalId));
    if (!g) return fail(`no goal ${patch.goalId}`);
  }
  const s = await getSettings(db);
  const batchId = o.batchId ?? newBatchId();
  return inTx(db, async (tx) => {
    const set: Partial<typeof txn.$inferInsert> = { updatedAt: now() };
    if (patch.date !== undefined) set.date = patch.date;
    if (patch.payee !== undefined) set.payee = patch.payee?.trim() || null;
    if (patch.note !== undefined) set.note = patch.note?.trim() || null;
    if (patch.goalId !== undefined) set.goalId = patch.goalId;
    if (patch.status !== undefined) set.status = patch.status;
    if (patch.receipt?.vatRate !== undefined) set.vatRate = patch.receipt.vatRate;
    if (patch.receipt?.nifOnInvoice !== undefined) set.nifOnInvoice = patch.receipt.nifOnInvoice;
    if (patch.receipt?.efatura !== undefined) set.efatura = patch.receipt.efatura;
    await tx.update(txn).set(set).where(eq(txn.id, txnId));
    if (money && p0) {
      const cents = patch.amountCents ?? Math.abs(p0.amountCents);
      const sign = t.kind === "expense" && !t.refundOf ? -1 : 1;
      await tx.update(posting).set({ amountCents: sign * cents, walletId: patch.walletId ?? p0.walletId, categoryId: patch.categoryId ?? p0.categoryId }).where(eq(posting.id, p0.id));
    }
    const nowPosted = (patch.status ?? t.status) === "posted";
    if (t.kind === "income" && !t.refundOf && (money || patch.date !== undefined || patch.status !== undefined)) {
      await voidAllocationsOf(tx, txnId);
      if (nowPosted) await splitPostings(tx, a, batchId, refs, s, txnId, patch.date ?? t.date, t.streamId);
    }
    const changed = Object.keys(patch).filter((k) => (patch as Record<string, unknown>)[k] !== undefined);
    await record(tx, a, batchId, { action: "updated", entity: "txn", entityId: txnId, period: (await periodOf(tx, patch.date ?? t.date, s)).key, summary: `Edited ${t.payee ?? `transaction ${txnId}`} (${changed.join(", ")})`, data: patch as Record<string, unknown> });
    return { ok: true, id: txnId };
  });
}

/** Voids a transaction: excluded from every sum, the row stays (SPEC §3.3). */
export async function voidTransaction(db: Dbx, a: Actor, txnId: number, reason: string, o: WriteOpts = {}): Promise<Result<{ id: number }>> {
  const [t] = await db.select().from(txn).where(eq(txn.id, txnId));
  if (!t) return fail(`no transaction ${txnId}`);
  if (t.status === "void") return fail(`transaction ${txnId} is already void`);
  const locked = await lockCheck(db, t.date);
  if (locked) return fail(locked);
  const batchId = o.batchId ?? newBatchId();
  return inTx(db, async (tx) => {
    await tx.update(txn).set({ status: "void", voidReason: reason.trim() || "voided", voidedAt: now(), updatedAt: now() }).where(eq(txn.id, txnId));
    await voidAllocationsOf(tx, txnId);
    await tx.update(trade).set({ voidedAt: now() }).where(and(eq(trade.cashTxnId, txnId), isNull(trade.voidedAt)));
    await record(tx, a, batchId, { action: "voided", entity: "txn", entityId: txnId, summary: `Voided ${t.payee ?? `transaction ${txnId}`}: ${reason}` });
    return { ok: true, id: txnId };
  });
}

/** Money between two wallets: exactly two postings that sum to zero, no category. Investing
 *  is a transfer to the broker wallet, never an expense. */
export async function transfer(db: Dbx, a: Actor, x: { date: string; fromWalletId: number; toWalletId: number; amountCents: number; note?: string | null }, o: WriteOpts = {}): Promise<Result<{ id: number }>> {
  if (!isDate(x.date)) return fail(`"${x.date}" is not a date`);
  if (!Number.isInteger(x.amountCents) || x.amountCents <= 0) return fail("the amount must be positive");
  if (x.fromWalletId === x.toWalletId) return fail("a transfer needs two different wallets");
  const refs = await loadRefs(db);
  const from = refs.wallets.get(x.fromWalletId);
  const to = refs.wallets.get(x.toWalletId);
  if (!from || !to) return fail("unknown wallet");
  if (isRestricted(from) || isRestricted(to)) return fail("the meal card can't take part in a transfer (its money is food-only)");
  const locked = await lockCheck(db, x.date);
  if (locked) return fail(locked);
  const s = await getSettings(db);
  const batchId = o.batchId ?? newBatchId();
  return inTx(db, async (tx) => {
    const [row] = await tx
      .insert(txn)
      .values({ date: x.date, kind: "transfer", status: "posted", payee: `${from.name} → ${to.name}`, note: x.note?.trim() || null, source: sourceOf(a), ...actorCols(a, batchId) })
      .returning({ id: txn.id });
    await tx.insert(posting).values([
      { txnId: row!.id, walletId: from.id, amountCents: -x.amountCents },
      { txnId: row!.id, walletId: to.id, amountCents: x.amountCents },
    ]);
    await record(tx, a, batchId, { action: "posted", entity: "txn", entityId: row!.id, period: (await periodOf(tx, x.date, s)).key, summary: `Moved ${eur(x.amountCents)} from ${from.name} to ${to.name}` });
    return { ok: true, id: row!.id };
  });
}

/** Reconcile: the real balance on a date; the difference becomes a visible adjustment
 *  ("Unlogged spending" when money is missing, "Found money" when there is more). */
export async function setBalance(db: Dbx, a: Actor, x: { walletId: number; date: string; balanceCents: number }, o: WriteOpts = {}): Promise<Result<{ id?: number; diffCents: number }>> {
  if (!isDate(x.date)) return fail(`"${x.date}" is not a date`);
  const refs = await loadRefs(db);
  const w = refs.wallets.get(x.walletId);
  if (!w) return fail(`no wallet ${x.walletId}`);
  const locked = await lockCheck(db, x.date);
  if (locked) return fail(locked);
  const cur = (await walletBalances(db, x.date)).get(w.id) ?? 0;
  const diff = x.balanceCents - cur;
  if (!diff) return { ok: true, diffCents: 0 };
  const catName = diff < 0 ? SYSTEM_CATEGORIES.unlogged : SYSTEM_CATEGORIES.found;
  const cat = [...refs.categories.values()].find((c) => c.name === catName);
  if (!cat) return fail(`the category ${catName} is missing`);
  const s = await getSettings(db);
  const batchId = o.batchId ?? newBatchId();
  return inTx(db, async (tx) => {
    const [row] = await tx
      .insert(txn)
      .values({ date: x.date, kind: "adjustment", status: "posted", payee: "Balance check", note: `${w.name}: ${eur(cur)} recorded, ${eur(x.balanceCents)} real`, source: sourceOf(a), ...actorCols(a, batchId) })
      .returning({ id: txn.id });
    await tx.insert(posting).values({ txnId: row!.id, walletId: w.id, amountCents: diff, categoryId: cat.id });
    if (diff > 0 && isRestricted(w)) await allocate(tx, a, batchId, refs, { period: (await periodOf(tx, x.date, s)).key, target: { bucket: "meal_card" }, amountCents: diff, source: "split", txnId: row!.id });
    await record(tx, a, batchId, { action: "adjusted", entity: "txn", entityId: row!.id, period: (await periodOf(tx, x.date, s)).key, summary: `${w.name} balance set to ${eur(x.balanceCents)} (${diff < 0 ? "unlogged spending" : "found money"} ${eur(Math.abs(diff))})` });
    return { ok: true, id: row!.id, diffCents: diff };
  });
}

// ── expected entries (SPEC §3.6, §3.10) ─────────────────────────────────────
/** The due dates of a bill inside [start, end). */
export function billDueDates(b: { everyMonths: number; anchorDay: number; anchorMonth: number | null; startedOn: string | null; cancelledOn: string | null }, start: string, end: string): string[] {
  const out: string[] = [];
  let y = Number(start.slice(0, 4));
  let m = Number(start.slice(5, 7)) - 1;
  for (let i = 0; i < 3; i++, m++) {
    if (m > 12) {
      m = 1;
      y++;
    }
    if (m < 1) {
      m = 12;
      y--;
    }
    const every = Math.max(1, b.everyMonths);
    const anchor = b.anchorMonth ?? m;
    if ((((m - anchor) % every) + every) % every !== 0) continue;
    const last = new Date(Date.UTC(y, m, 0)).getUTCDate();
    const d = `${y}-${String(m).padStart(2, "0")}-${String(Math.min(b.anchorDay, last)).padStart(2, "0")}`;
    if (d >= start && d < end && (!b.startedOn || d >= b.startedOn) && (!b.cancelledOn || d < b.cancelledOn) && !out.includes(d)) out.push(d);
  }
  return out;
}

async function dailyEurOf(db: Dbx): Promise<(year: number) => number> {
  const rows = await db.select().from(param).where(eq(param.key, "meal_card_daily_card_eur"));
  return (year) => Number(rows.filter((r) => r.year <= year).sort((x, y) => y.year - x.year)[0]?.value ?? rows[0]?.value ?? 0);
}

export async function daysOffSet(db: Dbx): Promise<Set<string>> {
  const rows = await db.select({ date: dayOff.date }).from(dayOff);
  return new Set(rows.map((r) => r.date));
}

type WantedEntry = { date: string; kind: "income" | "expense"; payee: string; walletId: number; categoryId: number | null; cents: number; streamId?: number; billId?: number };
const entryKey = (x: { streamId?: number | null; billId?: number | null; date: string }) => `${x.streamId ? `s${x.streamId}` : `b${x.billId}`}|${x.date}`;

/** Inserts an expected entry, or brings an existing pending one up to date (a new salary
 *  net, a day off that lowers the meal-card load, a bill's new price). A rescheduled entry
 *  that is wanted again comes back; a skipped one never does. */
async function upsertExpected(db: Dbx, refs: Refs, batchId: string, x: WantedEntry): Promise<"made" | "updated" | "kept"> {
  if (x.cents <= 0 || !refs.wallets.get(x.walletId)) return "kept";
  const signed = x.kind === "expense" ? -x.cents : x.cents;
  const [row] = await db
    .insert(txn)
    .values({ date: x.date, kind: x.kind, status: "expected", payee: x.payee, source: "expected", streamId: x.streamId ?? null, billId: x.billId ?? null, expectedFor: x.date, expectedCents: x.cents, ...actorCols(SYSTEM, batchId) })
    .onConflictDoNothing()
    .returning({ id: txn.id });
  if (row) {
    await db.insert(posting).values({ txnId: row.id, walletId: x.walletId, amountCents: signed, categoryId: x.categoryId });
    return "made";
  }
  const [cur] = await db
    .select()
    .from(txn)
    .where(and(x.streamId ? eq(txn.streamId, x.streamId) : eq(txn.billId, x.billId!), eq(txn.expectedFor, x.date)));
  if (!cur) return "kept";
  const revive = cur.status === "void" && cur.voidReason === "rescheduled";
  if (!revive && !(cur.status === "expected" && cur.expectedCents !== x.cents)) return "kept";
  await db.update(txn).set({ status: "expected", voidReason: null, voidedAt: null, expectedCents: x.cents, date: x.date, updatedAt: now() }).where(eq(txn.id, cur.id));
  await db.update(posting).set({ amountCents: signed }).where(eq(posting.txnId, cur.id));
  return "updated";
}

/** Keeps the expected entries of this period and the next in line with the streams, bills
 *  and settings (keyed on stream or bill + due date). New ones are created, pending ones get
 *  today's amount, and pending ones no longer wanted (a payday rule change, a cancelled bill,
 *  a stream turned off) are voided as "rescheduled". Skipped entries stay skipped. Runs at
 *  app start, on the first page load of each day and when the MCP server boots. */
export async function generateExpected(db: Db, todayIso = lisbonToday()): Promise<number> {
  const s = await getSettings(db);
  const ps = periodSettings(s);
  const p0 = periodFor(todayIso, ps);
  const periods = [p0, nextPeriod(p0.key, ps)];
  const refs = await loadRefs(db);
  const daily = await dailyEurOf(db);
  const offs = await daysOffSet(db);
  const streams = (await db.select().from(stream)).filter((x) => x.active);
  const bills = await db.select().from(bill);
  const wanted: WantedEntry[] = [];
  for (const p of periods) {
    const payday = ps.periodMode === "payday" ? p.start : paydayOf(Number(p.key.slice(0, 4)), Number(p.key.slice(5, 7)), ps);
    const paydayMonth = Number(payday.slice(5, 7));
    for (const st of streams) {
      if (st.kind === "salary" && st.amountCents) wanted.push({ date: payday, kind: "income", payee: st.name, walletId: st.walletId, categoryId: st.categoryId, cents: st.amountCents, streamId: st.id });
      if (st.kind === "bonus" && (st.months ?? []).includes(paydayMonth)) wanted.push({ date: payday, kind: "income", payee: st.name, walletId: st.walletId, categoryId: st.categoryId, cents: st.amountCents ?? 0, streamId: st.id });
      if (st.kind === "meal_card") {
        const ld = st.loadDay ?? "payday";
        const date = ld === "payday" ? payday : `${payday.slice(0, 8)}${String(Math.min(Number(ld), 28)).padStart(2, "0")}`;
        if (date < p.start || date >= p.end || (st.mode === "fixed_monthly" && !st.amountCents)) continue;
        const load = mealCardLoad({ loadYear: Number(date.slice(0, 4)), loadMonth: Number(date.slice(5, 7)), loadsFor: (st.loadsFor ?? "current") as LoadsFor, mode: (st.mode ?? "per_worked_day") as MealMode, fixedCents: st.amountCents, dailyEur: daily, holidays: s.holidays, daysOff: offs });
        wanted.push({ date, kind: "income", payee: st.name, walletId: st.walletId, categoryId: st.categoryId, cents: load.cents, streamId: st.id });
      }
    }
    for (const b of bills) {
      const walletId = b.walletId ?? [...refs.wallets.values()].find((w) => w.kind === "bank")?.id;
      if (!walletId) continue;
      for (const d of billDueDates(b, p.start, p.end)) wanted.push({ date: d, kind: "expense", payee: b.name, walletId, categoryId: b.categoryId, cents: b.amountCents, billId: b.id });
    }
  }
  const keys = new Set(wanted.map(entryKey));
  const batchId = newBatchId();
  let made = 0;
  let changed = 0;
  const r = await inTx(db, async (tx) => {
    for (const w of wanted) {
      const res = await upsertExpected(tx, refs, batchId, w);
      if (res === "made") made++;
      if (res === "updated") changed++;
    }
    const pending = await tx
      .select({ id: txn.id, streamId: txn.streamId, billId: txn.billId, expectedFor: txn.expectedFor, date: txn.date })
      .from(txn)
      .where(and(eq(txn.status, "expected"), eq(txn.source, "expected"), sql`${txn.date} >= ${p0.start}`, sql`${txn.date} < ${periods[1]!.end}`));
    const stale = pending.filter((x) => (x.streamId || x.billId) && !keys.has(entryKey({ streamId: x.streamId, billId: x.billId, date: x.expectedFor ?? x.date })));
    if (stale.length)
      await tx
        .update(txn)
        .set({ status: "void", voidReason: "rescheduled", voidedAt: now(), updatedAt: now() })
        .where(
          inArray(
            txn.id,
            stale.map((x) => x.id),
          ),
        );
    const parts = [made ? `generated ${made}` : "", changed ? `updated ${changed}` : "", stale.length ? `rescheduled ${stale.length}` : ""].filter(Boolean);
    if (parts.length) await record(tx, SYSTEM, batchId, { action: "generated", entity: "txn", period: p0.key, summary: `Expected entries: ${parts.join(", ")}` });
    return { ok: true };
  });
  if (!r.ok) throw new Error(r.error);
  return made;
}

const gen = globalThis as unknown as { __btExpectedDay?: string };
/** generateExpected at most once per Lisbon day per process (the inbox runs it on page load). */
export async function generateExpectedDaily(db: Db) {
  const d = lisbonToday();
  if (gen.__btExpectedDay === d) return 0;
  gen.__btExpectedDay = d;
  return generateExpected(db, d);
}

/** Confirms an expected entry with the actual amount and date (SPEC §3.6). Salary and bonus
 *  streams learn the confirmed net; bills outside their band get a "price changed" mark. */
export async function confirmExpected(db: Dbx, a: Actor, txnId: number, x: { amountCents?: number; date?: string } = {}, o: WriteOpts = {}): Promise<Result<{ id: number }>> {
  const [t] = await db.select().from(txn).where(eq(txn.id, txnId));
  if (!t) return fail(`no transaction ${txnId}`);
  if (t.status !== "expected") return fail(`transaction ${txnId} is not an expected entry (it is ${t.status})`);
  const cents = x.amountCents ?? t.expectedCents ?? 0;
  if (!Number.isInteger(cents) || cents <= 0) return fail("the amount must be positive");
  const date = x.date ?? t.date;
  if (!isDate(date)) return fail(`"${date}" is not a date`);
  const locked = await lockCheck(db, date);
  if (locked) return fail(locked);
  const refs = await loadRefs(db);
  const s = await getSettings(db);
  const batchId = o.batchId ?? newBatchId();
  return inTx(db, async (tx) => {
    await tx.update(txn).set({ status: "posted", date, ...actorCols(a, batchId), updatedAt: now() }).where(eq(txn.id, txnId));
    await tx.update(posting).set({ amountCents: t.kind === "expense" ? -cents : cents }).where(eq(posting.txnId, txnId));
    if (t.streamId) {
      const [st] = await tx.select().from(stream).where(eq(stream.id, t.streamId));
      if (st && (st.kind === "salary" || st.kind === "bonus") && st.amountCents !== cents) await tx.update(stream).set({ amountCents: cents, updatedAt: now() }).where(eq(stream.id, st.id));
    }
    if (t.billId) {
      const [b] = await tx.select().from(bill).where(eq(bill.id, t.billId));
      if (b && ((b.minCents != null && cents < b.minCents) || (b.maxCents != null && cents > b.maxCents))) await tx.update(bill).set({ priceChangedAt: date, updatedAt: now() }).where(eq(bill.id, b.id));
    }
    if (t.kind === "income") await splitPostings(tx, a, batchId, refs, s, txnId, date, t.streamId);
    const diff = t.expectedCents != null && t.expectedCents !== cents ? ` (expected ${eur(t.expectedCents)})` : "";
    await record(tx, a, batchId, { action: "confirmed", entity: "txn", entityId: txnId, period: (await periodOf(tx, date, s)).key, summary: `Confirmed ${t.payee ?? "an expected entry"}: ${eur(cents)}${diff}` });
    return { ok: true, id: txnId };
  });
}

export async function skipExpected(db: Dbx, a: Actor, txnId: number, reason?: string | null, o: WriteOpts = {}): Promise<Result<{ id: number }>> {
  const [t] = await db.select().from(txn).where(eq(txn.id, txnId));
  if (!t) return fail(`no transaction ${txnId}`);
  if (t.status !== "expected") return fail(`transaction ${txnId} is not an expected entry`);
  await db.update(txn).set({ status: "void", voidReason: `skipped${reason ? `: ${reason}` : ""}`, voidedAt: now(), updatedAt: now() }).where(eq(txn.id, txnId));
  await record(db, a, o.batchId ?? null, { action: "skipped", entity: "txn", entityId: txnId, summary: `Skipped ${t.payee ?? "an expected entry"} due ${dayWords(t.date)}${reason ? `: ${reason}` : ""}` });
  return { ok: true, id: txnId };
}

// ── buckets: moving money ───────────────────────────────────────────────────
/** What can be taken from a bucket or goal right now in a period. */
async function availableFor(db: Dbx, p: Period, t: AllocTarget, refs: Refs): Promise<number> {
  if (t.goalId) return (await goalSaved(db, refs)).get(t.goalId) ?? 0;
  return (await availableByBucket(db, p, refs)).available[t.bucket];
}

const targetName = async (db: Dbx, t: AllocTarget, refs: Refs) => (t.goalId ? ((await db.select({ name: goal.name }).from(goal).where(eq(goal.id, t.goalId)))[0]?.name ?? `goal ${t.goalId}`) : (refs.bucketByKey.get(t.bucket)?.name ?? t.bucket));

/** Gives money a job: from ready to assign (`assign`), or between buckets/goals (`move`,
 *  two rows that net to zero). Never takes more than is there. */
export async function moveMoney(db: Dbx, a: Actor, x: { period?: string; from: AllocTarget | "unassigned"; to: AllocTarget; amountCents: number; reason?: string | null }, o: WriteOpts = {}): Promise<Result<{ period: string }>> {
  if (!Number.isInteger(x.amountCents) || x.amountCents <= 0) return fail("the amount must be positive");
  const s = await getSettings(db);
  const p = x.period ? periodByKey(x.period, periodSettings(s)) : await currentPeriod(db, s);
  if (await isPeriodClosed(db, p.key)) return fail(lockedSentence(p.key));
  if (x.to.bucket === "meal_card" || (x.from !== "unassigned" && x.from.bucket === "meal_card")) return fail("the Meal card bucket mirrors the meal card: money can't be moved in or out");
  const refs = await loadRefs(db);
  const toName = await targetName(db, x.to, refs);
  const batchId = o.batchId ?? newBatchId();
  if (x.from === "unassigned") {
    const rta = await readyToAssign(db, p, refs);
    if (x.amountCents > rta) return fail(`only ${eur(rta)} is ready to assign`);
    await allocate(db, a, batchId, refs, { period: p.key, target: x.to, amountCents: x.amountCents, source: "assign", note: x.reason ?? null });
    await record(db, a, batchId, { action: "assigned", entity: "allocation", period: p.key, summary: `Gave ${eur(x.amountCents)} to ${toName}${x.reason ? `: ${x.reason}` : ""}` });
    return { ok: true, period: p.key };
  }
  const from = x.from;
  const fromName = await targetName(db, from, refs);
  const avail = await availableFor(db, p, from, refs);
  if (x.amountCents > avail) return fail(`${fromName} has ${eur(avail)} available`);
  return inTx(db, async (tx) => {
    await allocate(tx, a, batchId, refs, { period: p.key, target: from, amountCents: -x.amountCents, source: "move", note: x.reason ?? null });
    await allocate(tx, a, batchId, refs, { period: p.key, target: x.to, amountCents: x.amountCents, source: "move", note: x.reason ?? null });
    await record(tx, a, batchId, { action: "moved", entity: "allocation", period: p.key, summary: `Moved ${eur(x.amountCents)} from ${fromName} to ${toName}${x.reason ? `: ${x.reason}` : ""}` });
    return { ok: true, period: p.key };
  });
}

/** Setup step 7: money that was there before the app gets a job (`opening`). */
export async function assignOpening(db: Dbx, a: Actor, x: { to: AllocTarget; amountCents: number; period?: string }, o: WriteOpts = {}): Promise<Result<{ period: string }>> {
  if (!Number.isInteger(x.amountCents) || x.amountCents === 0) return fail("the amount can't be zero");
  const s = await getSettings(db);
  const p = x.period ? periodByKey(x.period, periodSettings(s)) : await currentPeriod(db, s);
  const refs = await loadRefs(db);
  const batchId = o.batchId ?? newBatchId();
  await allocate(db, a, batchId, refs, { period: p.key, target: x.to, amountCents: x.amountCents, source: "opening" });
  await record(db, a, batchId, { action: "assigned", entity: "allocation", period: p.key, summary: `Opening money: ${eur(x.amountCents)} to ${await targetName(db, x.to, refs)}` });
  return { ok: true, period: p.key };
}

// ── advances (SPEC §3.12) ───────────────────────────────────────────────────
export type AdvanceRow = typeof advance.$inferSelect;

/** Outstanding = amount − installments in periods that have already started. */
export async function advanceState(db: Dbx, adv: AdvanceRow, s: Settings, today = lisbonToday()) {
  const ps = periodSettings(s);
  const rows = await db
    .select()
    .from(allocation)
    .where(and(eq(allocation.advanceId, adv.id), eq(allocation.source, "repayment"), isNull(allocation.voidedAt)))
    .orderBy(asc(allocation.period));
  const inst = rows.map((r) => ({ id: r.id, period: r.period, cents: -r.amountCents, started: periodByKey(r.period, ps).start <= today }));
  const paid = inst.filter((i) => i.started).reduce((sum, i) => sum + i.cents, 0);
  const future = inst.filter((i) => !i.started);
  return { installments: inst, paidCents: paid, outstandingCents: Math.max(0, adv.amountCents - paid), future, next: future[0] ?? null };
}

async function plannedFor(db: Dbx, refs: Refs, key: BucketKey, p: Period, s: Settings): Promise<number> {
  const id = refs.bucketByKey.get(key)?.id;
  const sum = (rows: Awaited<ReturnType<typeof allocationsIn>>) => rows.filter((r) => r.bucketId === id && (r.source === "split" || r.source === "assign")).reduce((t, r) => t + r.amountCents, 0);
  const cur = sum(await allocationsIn(db, p.key));
  if (cur > 0) return cur;
  const prevKey = periodFor(addDays(p.start, -1), periodSettings(s)).key;
  return sum(await allocationsIn(db, prevKey));
}

export async function openAdvance(db: Dbx, a: Actor, x: { amountCents: number; from: "flex" | "extras"; reason: string; months: number }, o: WriteOpts = {}): Promise<Result<{ id: number; installments: number[] }>> {
  if (!Number.isInteger(x.amountCents) || x.amountCents <= 0) return fail("the amount must be positive");
  if (!Number.isInteger(x.months) || x.months < 1) return fail("months must be at least 1");
  if (!x.reason.trim()) return fail("an advance needs a reason");
  const s = await getSettings(db);
  const ps = periodSettings(s);
  const refs = await loadRefs(db);
  const p = await currentPeriod(db, s);
  const open = await db.select().from(advance).where(eq(advance.status, "open"));
  const bucketId = refs.bucketByKey.get(x.from)!.id;
  let outstanding = 0;
  for (const adv of open.filter((v) => v.bucketId === bucketId)) outstanding += (await advanceState(db, adv, s)).outstandingCents;
  const planned = await plannedFor(db, refs, x.from, p, s);
  const check = checkAdvance({ amountCents: x.amountCents, months: x.months, outstandingCents: outstanding, openCount: open.length, plannedCents: planned, guardrails: s.guardrails, bucketName: refs.bucketByKey.get(x.from)!.name });
  if (!check.ok) return fail(check.sentence);
  const inst = installments(x.amountCents, x.months);
  const batchId = o.batchId ?? newBatchId();
  return inTx(db, async (tx) => {
    const [row] = await tx
      .insert(advance)
      .values({ createdOn: lisbonToday(), period: p.key, amountCents: x.amountCents, bucketId, reason: x.reason.trim(), months: x.months, ...actorCols(a, batchId) })
      .returning({ id: advance.id });
    const id = row!.id;
    await allocate(tx, a, batchId, refs, { period: p.key, target: { bucket: x.from }, amountCents: x.amountCents, source: "advance", advanceId: id, note: x.reason });
    let next = p;
    for (const cents of inst) {
      next = nextPeriod(next.key, ps);
      await allocate(tx, a, batchId, refs, { period: next.key, target: { bucket: x.from }, amountCents: -cents, source: "repayment", advanceId: id, note: x.reason });
    }
    await record(tx, a, batchId, { action: "created", entity: "advance", entityId: id, period: p.key, summary: `Advanced ${eur(x.amountCents)} into ${refs.bucketByKey.get(x.from)!.name} for ${x.reason.trim()}, repaid over ${x.months} ${x.months === 1 ? "month" : "months"}` });
    return { ok: true, id, installments: inst };
  });
}

/** Early repayment: money from another bucket or from ready to assign settles the last
 *  installments first, so the schedule gets shorter. */
export async function repayAdvance(db: Dbx, a: Actor, x: { advanceId: number; amountCents: number; from: AllocTarget | "unassigned" }, o: WriteOpts = {}): Promise<Result<{ id: number; outstandingCents: number }>> {
  const [adv] = await db.select().from(advance).where(eq(advance.id, x.advanceId));
  if (!adv) return fail(`no advance ${x.advanceId}`);
  if (adv.status !== "open") return fail(`advance ${x.advanceId} is ${adv.status}`);
  if (!Number.isInteger(x.amountCents) || x.amountCents <= 0) return fail("the amount must be positive");
  const s = await getSettings(db);
  const refs = await loadRefs(db);
  const st = await advanceState(db, adv, s);
  const futureTotal = st.future.reduce((sum, i) => sum + i.cents, 0);
  if (x.amountCents > futureTotal) return fail(`only ${eur(futureTotal)} is left to repay in future periods`);
  const p = await currentPeriod(db, s);
  const advKey = refs.buckets.get(adv.bucketId)!.key;
  if (x.from === "unassigned") {
    const rta = await readyToAssign(db, p, refs);
    if (x.amountCents > rta) return fail(`only ${eur(rta)} is ready to assign`);
  } else {
    const avail = await availableFor(db, p, x.from, refs);
    if (x.amountCents > avail) return fail(`${await targetName(db, x.from, refs)} has ${eur(avail)} available`);
  }
  const schedule = repayLastFirst(
    st.future.map((i) => i.cents),
    x.amountCents,
  );
  const from = x.from;
  const batchId = o.batchId ?? newBatchId();
  return inTx(db, async (tx) => {
    await tx
      .update(allocation)
      .set({ voidedAt: now() })
      .where(
        inArray(
          allocation.id,
          st.future.map((i) => i.id),
        ),
      );
    for (const [i, cents] of schedule.entries()) if (cents) await allocate(tx, a, batchId, refs, { period: st.future[i]!.period, target: { bucket: advKey }, amountCents: -cents, source: "repayment", advanceId: adv.id, note: adv.reason });
    if (from === "unassigned") {
      await allocate(tx, a, batchId, refs, { period: p.key, target: { bucket: advKey }, amountCents: x.amountCents, source: "assign", advanceId: adv.id, note: "early repayment" });
      await allocate(tx, a, batchId, refs, { period: p.key, target: { bucket: advKey }, amountCents: -x.amountCents, source: "repayment", advanceId: adv.id, note: "early repayment set aside" });
    } else await allocate(tx, a, batchId, refs, { period: p.key, target: from, amountCents: -x.amountCents, source: "repayment", advanceId: adv.id, note: "early repayment" });
    const left = schedule.reduce((sum, c) => sum + c, 0);
    if (!left && st.outstandingCents - x.amountCents <= 0) await tx.update(advance).set({ status: "repaid", closedOn: lisbonToday() }).where(eq(advance.id, adv.id));
    await record(tx, a, batchId, { action: "repaid", entity: "advance", entityId: adv.id, period: p.key, summary: `Repaid ${eur(x.amountCents)} of the advance for ${adv.reason} early (${eur(left)} left in future periods)` });
    return { ok: true, id: adv.id, outstandingCents: left };
  });
}

// ── streams, split rules, bills ─────────────────────────────────────────────
export type StreamInput = { name: string; kind: StreamKind; walletId: number; categoryId?: number | null; amountCents?: number | null; months?: number[] | null; mode?: MealMode | null; loadsFor?: LoadsFor | null; loadDay?: LoadDay | null; categoryB?: boolean; active?: boolean };

export async function upsertStream(db: Dbx, a: Actor, x: StreamInput, id?: number, o: WriteOpts = {}): Promise<Result<{ id: number }>> {
  if (!x.name.trim()) return fail("a stream needs a name", "name");
  const refs = await loadRefs(db);
  const w = refs.wallets.get(x.walletId);
  if (!w) return fail(`no wallet ${x.walletId}`);
  if (x.kind === "meal_card" && !isRestricted(w)) return fail(`${w.name} is not a meal card wallet`);
  if (x.categoryId && refs.categories.get(x.categoryId)?.kind !== "income") return fail("a stream needs an income category");
  const vals = { name: x.name.trim(), kind: x.kind, walletId: x.walletId, categoryId: x.categoryId ?? null, amountCents: x.amountCents ?? null, months: x.months ?? null, mode: x.mode ?? null, loadsFor: x.loadsFor ?? null, loadDay: x.loadDay ?? null, categoryB: !!x.categoryB, active: x.active ?? true, updatedAt: now() };
  if (id) {
    await db.update(stream).set(vals).where(eq(stream.id, id));
    await record(db, a, o.batchId ?? null, { action: "updated", entity: "stream", entityId: id, summary: `Updated the income stream ${vals.name}` });
    return { ok: true, id };
  }
  const [row] = await db.insert(stream).values(vals).returning({ id: stream.id });
  await record(db, a, o.batchId ?? null, { action: "created", entity: "stream", entityId: row!.id, summary: `Added the income stream ${vals.name}` });
  return { ok: true, id: row!.id };
}

/** Sets a stream's split rule (null = the shared extras rule). `remainder` must be last. */
export async function setSplitRule(db: Dbx, a: Actor, streamId: number | null, lines: SplitLine[], o: WriteOpts = {}): Promise<Result<{ streamId: number | null }>> {
  const ri = lines.findIndex((l) => l.kind === "remainder");
  if (ri !== -1 && ri !== lines.length - 1) return fail("the remainder line must be the last one");
  for (const l of lines) {
    if (l.kind === "percent" && (l.value == null || l.value < 0 || l.value > 100)) return fail("a percent line needs a value from 0 to 100");
    if (l.kind === "fixed_amount" && (l.value == null || l.value <= 0)) return fail("a fixed amount line needs an amount");
    if (l.target === "meal_card") return fail("the Meal card bucket can't be split into");
  }
  const [cur] = await db
    .select()
    .from(splitRule)
    .where(streamId === null ? isNull(splitRule.streamId) : eq(splitRule.streamId, streamId));
  if (cur) await db.update(splitRule).set({ lines, updatedAt: now() }).where(eq(splitRule.id, cur.id));
  else await db.insert(splitRule).values({ streamId, lines });
  const [st] = streamId ? await db.select({ name: stream.name }).from(stream).where(eq(stream.id, streamId)) : [];
  await record(db, a, o.batchId ?? null, { action: "updated", entity: "split_rule", entityId: streamId, summary: `Set the split rule for ${st?.name ?? "extras"} (${lines.length} ${lines.length === 1 ? "line" : "lines"})`, data: { lines } });
  return { ok: true, streamId };
}

export type BillInput = { name: string; kind?: BillKind; payeePattern?: string | null; amountCents: number; minCents?: number | null; maxCents?: number | null; everyMonths?: number; anchorDay: number; anchorMonth?: number | null; walletId?: number | null; categoryId?: number | null; autopay?: boolean; url?: string | null; note?: string | null; startedOn?: string | null; cancelledOn?: string | null };

export async function upsertBill(db: Dbx, a: Actor, x: BillInput, id?: number, o: WriteOpts = {}): Promise<Result<{ id: number }>> {
  if (!x.name.trim()) return fail("a bill needs a name", "name");
  if (!Number.isInteger(x.amountCents) || x.amountCents <= 0) return fail("a bill needs an amount", "amount");
  const refs = await loadRefs(db);
  const fallback = [...refs.categories.values()].find((c) => c.name === (x.kind === "subscription" ? "Subscriptions" : "Utilities"));
  const categoryId = x.categoryId ?? fallback?.id ?? null;
  if (categoryId && refs.categories.get(categoryId)?.kind !== "expense") return fail("a bill needs an expense category");
  const every = x.everyMonths ?? 1;
  // A bill every 3, 6 or 12 months needs the month of one due date; without it every month
  // would look due. Default: the month it starts, else this month.
  const anchorMonth = x.anchorMonth ?? (every > 1 ? Number((x.startedOn ?? lisbonToday()).slice(5, 7)) : null);
  const vals = { name: x.name.trim(), kind: x.kind ?? "bill", payeePattern: x.payeePattern ?? null, amountCents: x.amountCents, minCents: x.minCents ?? null, maxCents: x.maxCents ?? null, everyMonths: every, anchorDay: x.anchorDay, anchorMonth, walletId: x.walletId ?? null, categoryId, autopay: !!x.autopay, url: x.url ?? null, note: x.note ?? null, startedOn: x.startedOn ?? null, cancelledOn: x.cancelledOn ?? null, updatedAt: now() };
  if (id) {
    const [cur] = await db.select({ amountCents: bill.amountCents }).from(bill).where(eq(bill.id, id));
    // A new amount on file accepts the price change: the "price changed" mark clears.
    await db
      .update(bill)
      .set({ ...vals, ...(cur && cur.amountCents !== vals.amountCents ? { priceChangedAt: null } : {}) })
      .where(eq(bill.id, id));
    await record(db, a, o.batchId ?? null, { action: "updated", entity: "bill", entityId: id, summary: `Updated the bill ${vals.name} (${eur(vals.amountCents)})` });
    return { ok: true, id };
  }
  const [row] = await db.insert(bill).values(vals).returning({ id: bill.id });
  await record(db, a, o.batchId ?? null, { action: "created", entity: "bill", entityId: row!.id, summary: `Added the bill ${vals.name} (${eur(vals.amountCents)} every ${vals.everyMonths === 1 ? "month" : `${vals.everyMonths} months`})` });
  return { ok: true, id: row!.id };
}

// ── goals and wishes ────────────────────────────────────────────────────────
export type GoalInput = { name: string; kind?: GoalKind; targetCents: number; targetDate?: string | null; priority?: number; status?: GoalStatus; vaultNote?: string | null; lines?: { label: string; plannedCents: number }[] };

export async function upsertGoal(db: Dbx, a: Actor, x: GoalInput, id?: number, o: WriteOpts = {}): Promise<Result<{ id: number }>> {
  if (!x.name.trim()) return fail("a goal needs a name", "name");
  if (!Number.isInteger(x.targetCents) || x.targetCents <= 0) return fail("a goal needs a target", "target");
  const batchId = o.batchId ?? newBatchId();
  return inTx(db, async (tx) => {
    const vals = { name: x.name.trim(), kind: x.kind ?? "other", targetCents: x.targetCents, targetDate: x.targetDate ?? null, priority: x.priority ?? 1, status: x.status ?? "active", vaultNote: x.vaultNote ?? null, updatedAt: now(), ...(x.status === "done" ? { doneOn: lisbonToday() } : {}) };
    let gid = id;
    if (gid) await tx.update(goal).set(vals).where(eq(goal.id, gid));
    else gid = (await tx.insert(goal).values({ ...vals, createdOn: lisbonToday() }).returning({ id: goal.id }))[0]!.id;
    if (x.lines) {
      await tx.delete(goalLine).where(eq(goalLine.goalId, gid));
      for (const [i, l] of x.lines.entries()) await tx.insert(goalLine).values({ goalId: gid, label: l.label.trim(), plannedCents: l.plannedCents, sort: i });
    }
    await record(tx, a, batchId, { action: id ? "updated" : "created", entity: "goal", entityId: gid, summary: `${id ? "Updated" : "Added"} the goal ${vals.name} (${eur(vals.targetCents)}${vals.targetDate ? ` by ${dayWords(vals.targetDate)}` : ""})` });
    return { ok: true, id: gid };
  });
}

export async function upsertWish(db: Dbx, a: Actor, x: { name: string; priceCents: number; url?: string | null; goalId?: number | null; note?: string | null }, id?: number, o: WriteOpts = {}): Promise<Result<{ id: number; waitUntil: string }>> {
  if (!x.name.trim()) return fail("a wish needs a name", "name");
  if (!Number.isInteger(x.priceCents) || x.priceCents <= 0) return fail("a wish needs a price", "price");
  const s = await getSettings(db);
  const added = lisbonToday();
  const waitUntil = addDays(added, x.priceCents < s.wishWait.thresholdCents ? s.wishWait.shortDays : s.wishWait.longDays);
  if (id) {
    const [cur] = await db.select().from(wish).where(eq(wish.id, id));
    if (!cur) return fail(`no wish ${id}`);
    const wait = cur.priceCents === x.priceCents ? cur.waitUntil : addDays(cur.addedOn, x.priceCents < s.wishWait.thresholdCents ? s.wishWait.shortDays : s.wishWait.longDays);
    await db.update(wish).set({ name: x.name.trim(), priceCents: x.priceCents, url: x.url ?? null, goalId: x.goalId ?? null, note: x.note ?? null, waitUntil: wait, updatedAt: now() }).where(eq(wish.id, id));
    await record(db, a, o.batchId ?? null, { action: "updated", entity: "wish", entityId: id, summary: `Updated the wish ${x.name.trim()} (${eur(x.priceCents)})` });
    return { ok: true, id, waitUntil: wait };
  }
  const [row] = await db.insert(wish).values({ name: x.name.trim(), priceCents: x.priceCents, url: x.url ?? null, addedOn: added, waitUntil, goalId: x.goalId ?? null, note: x.note ?? null }).returning({ id: wish.id });
  await record(db, a, o.batchId ?? null, { action: "created", entity: "wish", entityId: row!.id, summary: `Wished for ${x.name.trim()} (${eur(x.priceCents)}), waiting until ${dayWords(waitUntil)}` });
  return { ok: true, id: row!.id, waitUntil };
}

export async function buyWish(db: Dbx, a: Actor, x: { wishId: number; date: string; walletId: number; amountCents?: number; categoryId?: number }, o: WriteOpts = {}): Promise<Result<{ id: number; txnId: number }>> {
  const [w] = await db.select().from(wish).where(eq(wish.id, x.wishId));
  if (!w) return fail(`no wish ${x.wishId}`);
  if (w.status === "bought" || w.status === "dropped") return fail(`${w.name} is already ${w.status}`);
  const refs = await loadRefs(db);
  const categoryId = x.categoryId ?? [...refs.categories.values()].find((c) => c.name === "Other")?.id;
  if (!categoryId) return fail("a category is needed");
  const batchId = o.batchId ?? newBatchId();
  return inTx(db, async (tx) => {
    const r = await addTransactions(tx, a, [{ date: x.date, payee: w.name, amountCents: x.amountCents ?? w.priceCents, kind: "expense", walletId: x.walletId, categoryId, goalId: w.goalId, note: "From the wishlist" }], { batchId });
    if (!r.ok) return r;
    await tx.update(wish).set({ status: "bought", txnId: r.ids[0]!, updatedAt: now() }).where(eq(wish.id, w.id));
    await record(tx, a, batchId, { action: "bought", entity: "wish", entityId: w.id, summary: `Bought ${w.name} from the wishlist` });
    return { ok: true, id: w.id, txnId: r.ids[0]! };
  });
}

export async function dropWish(db: Dbx, a: Actor, wishId: number, o: WriteOpts = {}): Promise<Result<{ id: number }>> {
  const [w] = await db.select().from(wish).where(eq(wish.id, wishId));
  if (!w) return fail(`no wish ${wishId}`);
  if (w.status === "bought" || w.status === "dropped") return fail(`${w.name} is already ${w.status}`);
  await db.update(wish).set({ status: "dropped", droppedOn: lisbonToday(), updatedAt: now() }).where(eq(wish.id, wishId));
  await record(db, a, o.batchId ?? null, { action: "dropped", entity: "wish", entityId: wishId, summary: `Dropped ${w.name} (${eur(w.priceCents)} not spent)` });
  return { ok: true, id: wishId };
}

// ── wallets, categories, buckets, calendar ──────────────────────────────────
export async function upsertWallet(db: Dbx, a: Actor, x: { name: string; kind: WalletKind; openingCents?: number; openingDate?: string | null; archived?: boolean; sort?: number }, id?: number, o: WriteOpts = {}): Promise<Result<{ id: number }>> {
  if (!x.name.trim()) return fail("a wallet needs a name", "name");
  const rows = await db.select().from(wallet);
  if (rows.some((w) => w.id !== id && fold(w.name) === fold(x.name))) return fail(`a wallet called ${x.name.trim()} already exists`, "name");
  const vals = { name: x.name.trim(), kind: x.kind, scope: x.kind === "meal_card" ? "food" : null, openingCents: x.openingCents ?? 0, openingDate: x.openingDate ?? null, archivedAt: x.archived ? now() : null, updatedAt: now(), ...(x.sort !== undefined ? { sort: x.sort } : {}) };
  if (id) {
    await db.update(wallet).set(vals).where(eq(wallet.id, id));
    await record(db, a, o.batchId ?? null, { action: "updated", entity: "wallet", entityId: id, summary: `Updated the wallet ${vals.name}` });
    return { ok: true, id };
  }
  const [row] = await db
    .insert(wallet)
    .values({ ...vals, sort: x.sort ?? (rows.length + 1) * 10 })
    .returning({ id: wallet.id });
  await record(db, a, o.batchId ?? null, { action: "created", entity: "wallet", entityId: row!.id, summary: `Added the wallet ${vals.name}${vals.openingCents ? ` (opening ${eur(vals.openingCents)})` : ""}` });
  return { ok: true, id: row!.id };
}

export async function upsertCategory(db: Dbx, a: Actor, x: { name: string; kind: "expense" | "income"; bucket?: BucketKey | null; mealCard?: boolean; efatura?: EfaturaSector | null; oneOff?: boolean; archived?: boolean }, id?: number, o: WriteOpts = {}): Promise<Result<{ id: number }>> {
  if (!x.name.trim()) return fail("a category needs a name", "name");
  const rows = await db.select().from(category);
  if (rows.some((c) => c.id !== id && fold(c.name) === fold(x.name))) return fail(`a category called ${x.name.trim()} already exists`, "name");
  const refs = await loadRefs(db);
  const vals = { name: x.name.trim(), kind: x.kind, bucketId: x.kind === "expense" && x.bucket ? (refs.bucketByKey.get(x.bucket)?.id ?? null) : null, mealCard: !!x.mealCard, efatura: x.efatura ?? null, oneOff: !!x.oneOff, archivedAt: x.archived ? now() : null, updatedAt: now() };
  if (id) {
    await db.update(category).set(vals).where(eq(category.id, id));
    await record(db, a, o.batchId ?? null, { action: "updated", entity: "category", entityId: id, summary: `Updated the category ${vals.name}` });
    return { ok: true, id };
  }
  const [row] = await db
    .insert(category)
    .values({ ...vals, sort: (rows.length + 1) * 10 })
    .returning({ id: category.id });
  await record(db, a, o.batchId ?? null, { action: "created", entity: "category", entityId: row!.id, summary: `Added the category ${vals.name}` });
  return { ok: true, id: row!.id };
}

export async function updateBucket(db: Dbx, a: Actor, key: BucketKey, x: { name?: string; rollover?: "roll" | "reset_sweep" | "sweep"; sweepTo?: BucketKey | null }, o: WriteOpts = {}): Promise<Result<{ key: BucketKey }>> {
  const [b] = await db.select().from(bucket).where(eq(bucket.key, key));
  if (!b) return fail(`no bucket ${key}`);
  if (b.system && (x.rollover || x.sweepTo !== undefined)) return fail(`${b.name} is a system bucket`);
  await db
    .update(bucket)
    .set({ ...(x.name ? { name: x.name.trim() } : {}), ...(x.rollover ? { rollover: x.rollover } : {}), ...(x.sweepTo !== undefined ? { sweepTo: x.sweepTo } : {}), updatedAt: now() })
    .where(eq(bucket.key, key));
  await record(db, a, o.batchId ?? null, { action: "updated", entity: "bucket", entityId: b.id, summary: `Updated the bucket ${x.name ?? b.name}` });
  return { ok: true, key };
}

export async function addDaysOff(db: Dbx, a: Actor, x: { from: string; to?: string | null; kind: DayOffKind; note?: string | null }, o: WriteOpts = {}): Promise<Result<{ days: number }>> {
  const to = x.to ?? x.from;
  if (!isDate(x.from) || !isDate(to) || to < x.from) return fail("expected a date range from ≤ to");
  if (daysBetween(x.from, to) > 366) return fail("a range of at most a year");
  let n = 0;
  for (let d = x.from; d <= to; d = addDays(d, 1)) {
    const r = await db.insert(dayOff).values({ date: d, kind: x.kind, note: x.note ?? null }).onConflictDoNothing().returning({ id: dayOff.id });
    n += r.length;
  }
  await record(db, a, o.batchId ?? null, { action: "created", entity: "day_off", summary: `${n} ${n === 1 ? "day" : "days"} off (${x.kind}) from ${dayWords(x.from)}${to !== x.from ? ` to ${dayWords(to)}` : ""}` });
  return { ok: true, days: n };
}

export async function removeDayOff(db: Dbx, a: Actor, date: string, o: WriteOpts = {}): Promise<Result<{ date: string }>> {
  await db.delete(dayOff).where(eq(dayOff.date, date));
  await record(db, a, o.batchId ?? null, { action: "removed", entity: "day_off", summary: `Removed the day off on ${dayWords(date)}` });
  return { ok: true, date };
}

// ── portfolio and items ─────────────────────────────────────────────────────
export type InstrumentInput = { isin: string; name: string; yahooSymbol?: string | null; exchange?: string | null; currency?: string; assetClass?: string | null; targetPct?: number | null; note?: string | null };

export async function upsertInstrument(db: Dbx, a: Actor, x: InstrumentInput, o: WriteOpts = {}): Promise<Result<{ id: number }>> {
  const isin = x.isin.trim().toUpperCase();
  const vals = { isin, name: x.name.trim(), yahooSymbol: x.yahooSymbol ?? null, exchange: x.exchange ?? null, currency: (x.currency ?? "EUR").toUpperCase(), assetClass: x.assetClass ?? null, targetPct: x.targetPct ?? null, note: x.note ?? null };
  const [cur] = await db.select().from(instrument).where(eq(instrument.isin, isin));
  if (cur) await db.update(instrument).set(vals).where(eq(instrument.id, cur.id));
  const id = cur?.id ?? (await db.insert(instrument).values(vals).returning({ id: instrument.id }))[0]!.id;
  await record(db, a, o.batchId ?? null, { action: cur ? "updated" : "created", entity: "instrument", entityId: id, summary: `${cur ? "Updated" : "Added"} the instrument ${vals.name} (${isin})` });
  return { ok: true, id };
}

/** A trade and its cash side: a `trade` transaction on the broker wallet (no category). */
export async function recordTrade(db: Dbx, a: Actor, x: { date: string; instrumentId: number; walletId: number; side: TradeSide; quantity: number; price: number; fxToEur?: number; feesCents?: number; note?: string | null }, o: WriteOpts = {}): Promise<Result<{ id: number; txnId: number }>> {
  if (!isDate(x.date)) return fail(`"${x.date}" is not a date`);
  if (!(x.quantity > 0) || !(x.price > 0)) return fail("quantity and price must be positive");
  const [ins] = await db.select().from(instrument).where(eq(instrument.id, x.instrumentId));
  if (!ins) return fail(`no instrument ${x.instrumentId}`);
  const refs = await loadRefs(db);
  const w = refs.wallets.get(x.walletId);
  if (!w || w.kind !== "broker") return fail("trades go on a broker wallet");
  const locked = await lockCheck(db, x.date);
  if (locked) return fail(locked);
  const fx = x.fxToEur ?? 1;
  const fees = x.feesCents ?? 0;
  const gross = toCents(x.quantity * x.price * fx);
  const cash = x.side === "buy" ? -(gross + fees) : gross - fees;
  if (x.side === "sell") {
    const trades = await tradesIn(db);
    try {
      fifo([...trades, { id: Number.MAX_SAFE_INTEGER, date: x.date, walletId: w.id, isin: ins.isin, side: "sell", quantity: x.quantity, price: x.price, fxToEur: fx, feesCents: fees }]);
    } catch (e) {
      // fifo names the probe trade by its placeholder id: say "this sale" instead.
      return fail((e as Error).message.replace(/^Trade \d+ sells/, "This sale sells"));
    }
  }
  const s = await getSettings(db);
  const batchId = o.batchId ?? newBatchId();
  return inTx(db, async (tx) => {
    const [t] = await tx
      .insert(txn)
      .values({ date: x.date, kind: "trade", status: "posted", payee: `${x.side === "buy" ? "Bought" : "Sold"} ${ins.name}`, note: x.note ?? null, source: sourceOf(a), ...actorCols(a, batchId) })
      .returning({ id: txn.id });
    await tx.insert(posting).values({ txnId: t!.id, walletId: w.id, amountCents: cash });
    const [row] = await tx
      .insert(trade)
      .values({ date: x.date, instrumentId: ins.id, walletId: w.id, side: x.side, quantity: x.quantity, price: x.price, fxToEur: fx, feesCents: fees, cashTxnId: t!.id, note: x.note ?? null, ...actorCols(a, batchId) })
      .returning({ id: trade.id });
    await record(tx, a, batchId, { action: "recorded", entity: "trade", entityId: row!.id, period: (await periodOf(tx, x.date, s)).key, summary: `${x.side === "buy" ? "Bought" : "Sold"} ${x.quantity} ${ins.name} at ${x.price} ${ins.currency} (${eur(Math.abs(cash))})` });
    return { ok: true, id: row!.id, txnId: t!.id };
  });
}

/** Trades that count (not voided), as FIFO input. */
export async function tradesIn(db: Dbx): Promise<TradeIn[]> {
  const rows = await db
    .select({ id: trade.id, date: trade.date, walletId: trade.walletId, isin: instrument.isin, side: trade.side, quantity: trade.quantity, price: trade.price, fxToEur: trade.fxToEur, feesCents: trade.feesCents })
    .from(trade)
    .innerJoin(instrument, eq(trade.instrumentId, instrument.id))
    .where(isNull(trade.voidedAt));
  return rows;
}

export async function recordDividend(db: Dbx, a: Actor, x: { date: string; instrumentId: number; walletId: number; grossCents: number; withheldCents?: number; country?: string | null; currency?: string; fxToEur?: number }, o: WriteOpts = {}): Promise<Result<{ id: number; txnId: number }>> {
  const [ins] = await db.select().from(instrument).where(eq(instrument.id, x.instrumentId));
  if (!ins) return fail(`no instrument ${x.instrumentId}`);
  const refs = await loadRefs(db);
  const cat = [...refs.categories.values()].find((c) => c.name === SYSTEM_CATEGORIES.dividends);
  if (!cat) return fail("the category Interest & dividends is missing");
  const net = x.grossCents - (x.withheldCents ?? 0);
  if (net <= 0) return fail("the dividend after withholding must be positive");
  const batchId = o.batchId ?? newBatchId();
  return inTx(db, async (tx) => {
    const r = await addTransactions(tx, a, [{ date: x.date, payee: `Dividend · ${ins.name}`, amountCents: net, kind: "income", walletId: x.walletId, categoryId: cat.id }], { batchId });
    if (!r.ok) return r;
    const [row] = await tx
      .insert(dividend)
      .values({ date: x.date, instrumentId: ins.id, walletId: x.walletId, grossCents: x.grossCents, withheldCents: x.withheldCents ?? 0, country: x.country ?? null, currency: x.currency ?? "EUR", fxToEur: x.fxToEur ?? 1, cashTxnId: r.ids[0]! })
      .returning({ id: dividend.id });
    await record(tx, a, batchId, { action: "recorded", entity: "dividend", entityId: row!.id, summary: `Dividend from ${ins.name}: ${eur(x.grossCents)} gross, ${eur(x.withheldCents ?? 0)} withheld` });
    return { ok: true, id: row!.id, txnId: r.ids[0]! };
  });
}

/** A manual price wins for its date (SPEC §3.14). `source: "yahoo"` is the daily sync. */
export async function setPrice(db: Dbx, a: Actor, x: { instrumentId: number; date: string; close: number; currency?: string; source?: "manual" | "yahoo" }, o: WriteOpts = {}): Promise<Result<{ instrumentId: number }>> {
  const [ins] = await db.select().from(instrument).where(eq(instrument.id, x.instrumentId));
  if (!ins) return fail(`no instrument ${x.instrumentId}`);
  if (!(x.close > 0)) return fail("the price must be positive");
  const source = x.source ?? "manual";
  await db
    .insert(price)
    .values({ instrumentId: ins.id, date: x.date, close: x.close, currency: x.currency ?? ins.currency, source })
    .onConflictDoUpdate({ target: [price.instrumentId, price.date, price.source], set: { close: x.close } });
  if (source === "manual") await record(db, a, o.batchId ?? null, { action: "updated", entity: "price", entityId: ins.id, summary: `Price of ${ins.name} on ${dayWords(x.date)}: ${x.close} ${x.currency ?? ins.currency}` });
  return { ok: true, instrumentId: ins.id };
}

export type ItemInput = { name: string; category?: ItemCategory; boughtOn: string; priceCents: number; method?: ItemMethod; lifeMonths?: number | null; residualCents?: number | null; manualCents?: number | null; manualOn?: string | null; uses?: number | null; warrantyUntil?: string | null; soldOn?: string | null; soldCents?: number | null; txnId?: number | null; note?: string | null };

export async function upsertItem(db: Dbx, a: Actor, x: ItemInput, id?: number, o: WriteOpts = {}): Promise<Result<{ id: number }>> {
  if (!x.name.trim()) return fail("an item needs a name", "name");
  if (!isDate(x.boughtOn)) return fail("an item needs the date it was bought", "boughtOn");
  if (!Number.isInteger(x.priceCents) || x.priceCents < 0) return fail("an item needs a price", "price");
  const vals = { name: x.name.trim(), category: x.category ?? "other", boughtOn: x.boughtOn, priceCents: x.priceCents, method: x.method ?? (x.category && x.category !== "other" ? "straight_line" : "none"), lifeMonths: x.lifeMonths ?? null, residualCents: x.residualCents ?? null, manualCents: x.manualCents ?? null, manualOn: x.manualOn ?? null, uses: x.uses ?? null, warrantyUntil: x.warrantyUntil ?? null, soldOn: x.soldOn ?? null, soldCents: x.soldCents ?? null, txnId: x.txnId ?? null, note: x.note ?? null, updatedAt: now() } as const;
  if (id) {
    await db.update(item).set(vals).where(eq(item.id, id));
    await record(db, a, o.batchId ?? null, { action: "updated", entity: "item", entityId: id, summary: `Updated the item ${vals.name}` });
    return { ok: true, id };
  }
  const [row] = await db.insert(item).values(vals).returning({ id: item.id });
  await record(db, a, o.batchId ?? null, { action: "created", entity: "item", entityId: row!.id, summary: `Added the item ${vals.name} (${eur(vals.priceCents)})` });
  return { ok: true, id: row!.id };
}

export type PayslipInput = { month: string; payDate?: string | null; grossBaseCents?: number; duodecimosCents?: number; mealExemptCents?: number; mealTaxableCents?: number; bonusCents?: number; irsWithheldCents?: number; ssWithheldCents?: number; netCents?: number; txnId?: number | null; note?: string | null };

export async function upsertPayslip(db: Dbx, a: Actor, x: PayslipInput, o: WriteOpts = {}): Promise<Result<{ id: number }>> {
  if (!/^\d{4}-\d{2}$/.test(x.month)) return fail("a payslip needs its month (YYYY-MM)", "month");
  const vals = { month: x.month, payDate: x.payDate ?? null, grossBaseCents: x.grossBaseCents ?? 0, duodecimosCents: x.duodecimosCents ?? 0, mealExemptCents: x.mealExemptCents ?? 0, mealTaxableCents: x.mealTaxableCents ?? 0, bonusCents: x.bonusCents ?? 0, irsWithheldCents: x.irsWithheldCents ?? 0, ssWithheldCents: x.ssWithheldCents ?? 0, netCents: x.netCents ?? 0, txnId: x.txnId ?? null, note: x.note ?? null, updatedAt: now() };
  const [cur] = await db.select().from(payslip).where(eq(payslip.month, x.month));
  if (cur) await db.update(payslip).set(vals).where(eq(payslip.id, cur.id));
  const id = cur?.id ?? (await db.insert(payslip).values(vals).returning({ id: payslip.id }))[0]!.id;
  await record(db, a, o.batchId ?? null, { action: cur ? "updated" : "created", entity: "payslip", entityId: id, summary: `${cur ? "Updated" : "Added"} the payslip for ${periodWords(x.month)}` });
  return { ok: true, id };
}

// ── imports (SPEC §4.3, §4.4) ───────────────────────────────────────────────
/** The dedupe hash: wallet + date + amount + normalised description. */
export const lineHash = (walletId: number, date: string, amountCents: number, description: string) =>
  createHash("sha256")
    .update(`${walletId}|${date}|${amountCents}|${fold(description).replace(/\s+/g, " ")}`)
    .digest("hex")
    .slice(0, 32);

export type StagedLine = { date: string; payee: string; amountCents: number; balanceCents?: number | null; raw?: Record<string, unknown> };

/** The learned category for a payee: the rule whose pattern is in the normalised payee,
 *  longest pattern first, most hits second. */
export async function suggestCategoryFor(db: Dbx, payee: string, walletId?: number | null): Promise<{ categoryId: number; hits: number; ruleId: number } | null> {
  const n = normPayee(payee);
  if (!n) return null;
  const rules = (await db.select().from(rule)).filter((r) => r.pattern && n.includes(r.pattern) && (!r.walletId || !walletId || r.walletId === walletId));
  rules.sort((x, y) => y.pattern.length - x.pattern.length || y.hits - x.hits);
  const r = rules[0];
  return r ? { categoryId: r.categoryId, hits: r.hits, ruleId: r.id } : null;
}

/** An expected entry on the same wallet within ±3 days and ±10% of the amount. */
export async function matchExpected(db: Dbx, walletId: number, date: string, amountCents: number): Promise<number | null> {
  const rows = await db
    .select({ id: txn.id, date: txn.date, cents: posting.amountCents })
    .from(txn)
    .innerJoin(posting, eq(posting.txnId, txn.id))
    .where(and(eq(txn.status, "expected"), eq(posting.walletId, walletId)));
  const hits = rows.filter((r) => Math.abs(daysBetween(r.date, date)) <= 3 && Math.sign(r.cents) === Math.sign(amountCents) && Math.abs(Math.abs(amountCents) - Math.abs(r.cents)) <= Math.abs(r.cents) * 0.1);
  hits.sort((x, y) => Math.abs(daysBetween(x.date, date)) - Math.abs(daysBetween(y.date, date)));
  return hits[0]?.id ?? null;
}

/** Stages statement lines for review: nothing posts until the owner confirms (the release
 *  gate). A line whose hash was already imported is skipped, so a re-import adds nothing. */
export async function stageImport(db: Dbx, a: Actor, x: { walletId: number; lines: StagedLine[]; fileName?: string | null; profileId?: number | null; source?: string | null }, o: WriteOpts = {}): Promise<Result<{ batchId: number; added: number; skipped: number; matched: number }>> {
  const refs = await loadRefs(db);
  const w = refs.wallets.get(x.walletId);
  if (!w) return fail(`no wallet ${x.walletId}`);
  const bills = await db.select().from(bill);
  const batchId = o.batchId ?? newBatchId();
  return inTx(db, async (tx) => {
    const [b] = await tx
      .insert(importBatch)
      .values({ walletId: w.id, profileId: x.profileId ?? null, fileName: x.fileName ?? null, source: x.source ?? null, rows: x.lines.length, ...actorCols(a, batchId) })
      .returning({ id: importBatch.id });
    let added = 0;
    let skipped = 0;
    let matched = 0;
    const seen = new Set<string>();
    for (const l of x.lines) {
      if (!isDate(l.date) || !Number.isInteger(l.amountCents) || !l.amountCents) {
        skipped++;
        continue;
      }
      const hash = lineHash(w.id, l.date, l.amountCents, l.payee);
      const [dupe] = await tx.select({ id: importLine.id }).from(importLine).where(eq(importLine.hash, hash)).limit(1);
      if (dupe || seen.has(hash)) {
        skipped++;
        continue;
      }
      seen.add(hash);
      const sug = await suggestCategoryFor(tx, l.payee, w.id);
      const matchTxnId = await matchExpected(tx, w.id, l.date, l.amountCents);
      const np = normPayee(l.payee);
      const matchBill = bills.find((bl) => bl.payeePattern && np.includes(normPayee(bl.payeePattern)));
      if (matchTxnId) matched++;
      await tx.insert(importLine).values({ batchId: b!.id, walletId: w.id, date: l.date, payee: l.payee.trim(), amountCents: l.amountCents, balanceCents: l.balanceCents ?? null, raw: l.raw ?? null, hash, suggestedCategoryId: sug?.categoryId ?? null, matchTxnId, matchBillId: matchBill?.id ?? null });
      added++;
    }
    await tx.update(importBatch).set({ rows: added }).where(eq(importBatch.id, b!.id));
    await record(tx, a, batchId, { action: "imported", entity: "import", entityId: b!.id, summary: `Staged ${added} ${added === 1 ? "line" : "lines"} from ${x.fileName ?? "a statement"} for ${w.name}${skipped ? ` (${skipped} already imported)` : ""}` });
    return { ok: true, batchId: b!.id, added, skipped, matched };
  });
}

/** Teaches a rule: the normalised payee maps to the category (hits go up). */
export async function upsertRule(db: Dbx, a: Actor, x: { pattern: string; categoryId: number; walletId?: number | null }, o: WriteOpts & { silent?: boolean } = {}): Promise<Result<{ id: number }>> {
  const pattern = normPayee(x.pattern);
  if (!pattern) return fail("a rule needs a pattern with letters");
  const [cur] = await db
    .select()
    .from(rule)
    .where(and(eq(rule.pattern, pattern), x.walletId ? eq(rule.walletId, x.walletId) : isNull(rule.walletId)));
  if (cur) {
    await db.update(rule).set({ categoryId: x.categoryId, hits: cur.hits + 1, lastUsed: now() }).where(eq(rule.id, cur.id));
    return { ok: true, id: cur.id };
  }
  const [row] = await db.insert(rule).values({ pattern, categoryId: x.categoryId, walletId: x.walletId ?? null, hits: 1, lastUsed: now(), createdBy: actorLabel(a) }).returning({ id: rule.id });
  if (!o.silent) await record(db, a, o.batchId ?? null, { action: "created", entity: "rule", entityId: row!.id, summary: `Learned: "${pattern}" is ${(await db.select({ name: category.name }).from(category).where(eq(category.id, x.categoryId)))[0]?.name ?? "a category"}` });
  return { ok: true, id: row!.id };
}

export type ImportDecision = { lineId: number; action: "accept" | "reject" | "change" | "split"; categoryId?: number; matchTo?: number; splits?: { categoryId: number; amountCents: number }[] };

/** Decides staged lines: accept/change post them (or confirm the matched expected entry)
 *  and teach a rule; reject keeps the line as rejected so it is never asked about again. */
export async function reviewImports(db: Dbx, a: Actor, decisions: ImportDecision[], o: WriteOpts = {}): Promise<Result<{ accepted: number; rejected: number; txnIds: number[] }>> {
  const batchId = o.batchId ?? newBatchId();
  return inTx(db, async (tx) => {
    let accepted = 0;
    let rejected = 0;
    const txnIds: number[] = [];
    for (const d of decisions) {
      const [l] = await tx.select().from(importLine).where(eq(importLine.id, d.lineId));
      if (!l) return fail(`no import line ${d.lineId}`);
      if (l.status !== "new") return fail(`line ${d.lineId} is already ${l.status}`);
      if (d.action === "reject") {
        await tx.update(importLine).set({ status: "rejected", decidedAt: now() }).where(eq(importLine.id, l.id));
        rejected++;
        continue;
      }
      const match = d.matchTo ?? (d.action === "accept" && !d.categoryId ? l.matchTxnId : null);
      let txnId: number;
      if (match) {
        const r = await confirmExpected(tx, a, match, { amountCents: Math.abs(l.amountCents), date: l.date }, { batchId });
        if (!r.ok) return fail(`line ${l.id}: ${r.error}`);
        txnId = match;
        await tx.update(txn).set({ hash: l.hash, importLineId: l.id }).where(eq(txn.id, txnId));
      } else {
        const categoryId = d.categoryId ?? l.suggestedCategoryId;
        if (!categoryId && d.action !== "split") return fail(`line ${l.id} (${l.payee}): a category is needed`);
        const splits = d.action === "split" ? d.splits : undefined;
        if (d.action === "split" && !splits?.length) return fail(`line ${l.id}: split needs splits`);
        const r = await addTransactions(tx, a, [{ date: l.date, payee: l.payee, amountCents: Math.abs(l.amountCents), kind: l.amountCents < 0 ? "expense" : "income", walletId: l.walletId, categoryId: categoryId ?? undefined, splits, source: "import", hash: l.hash, importLineId: l.id }], { batchId });
        if (!r.ok) return fail(`line ${l.id} (${l.payee}): ${r.error}`);
        txnId = r.ids[0]!;
        if (categoryId) await upsertRule(tx, a, { pattern: l.payee, categoryId }, { batchId, silent: true });
      }
      await tx.update(importLine).set({ status: "accepted", txnId, decidedAt: now() }).where(eq(importLine.id, l.id));
      txnIds.push(txnId);
      accepted++;
    }
    await record(tx, a, batchId, { action: "reviewed", entity: "import", summary: `Reviewed ${decisions.length} imported ${decisions.length === 1 ? "line" : "lines"}: ${accepted} accepted, ${rejected} rejected` });
    return { ok: true, accepted, rejected, txnIds };
  });
}

// ── net worth parts and snapshots (SPEC §3.15) ──────────────────────────────
/** Holdings at market value in EUR cents (last close on or before `asOf`, its FX). */
export async function investedValue(db: Dbx, asOf = lisbonToday()): Promise<{ cents: number; costCents: number; holdings: { isin: string; name: string; cents: number }[] }> {
  const trades = (await tradesIn(db)).filter((t) => t.date <= asOf);
  if (!trades.length) return { cents: 0, costCents: 0, holdings: [] };
  const { lots } = fifo(trades);
  const ins = await db.select().from(instrument);
  const prices = await db.select().from(price);
  const fxRows = (await db.select().from(fxRate).where(lte(fxRate.date, asOf))).sort((x, y) => (x.date < y.date ? 1 : -1));
  const byIsin = new Map<string, { qty: number; cost: number }>();
  for (const l of lots) {
    const cur = byIsin.get(l.isin) ?? { qty: 0, cost: 0 };
    cur.qty += l.quantity;
    cur.cost += l.costCents;
    byIsin.set(l.isin, cur);
  }
  let cents = 0;
  let costCents = 0;
  const holdings: { isin: string; name: string; cents: number }[] = [];
  for (const [isin, h] of byIsin) {
    const i = ins.find((x) => x.isin === isin);
    if (!i || h.qty <= 0) continue;
    const ps = prices.filter((p) => p.instrumentId === i.id && p.date <= asOf).sort((x, y) => (x.date === y.date ? (x.source === "manual" ? -1 : 1) : x.date < y.date ? 1 : -1));
    const last = ps[0];
    // London listings quote in pence (GBp): price/100 in GBP.
    const cur = last?.currency === "GBp" ? "GBP" : last?.currency;
    const fx = !last || cur === "EUR" ? 1 : (fxRows.find((r) => r.currency === cur)?.rateToEur ?? 1);
    const v = last ? toCents(h.qty * last.close * (last.currency === "GBp" ? 0.01 : 1) * fx) : h.cost;
    cents += v;
    costCents += h.cost;
    holdings.push({ isin, name: i.name, cents: v });
  }
  return { cents, costCents, holdings };
}

export async function itemsValue(db: Dbx, asOf = lisbonToday()): Promise<number> {
  const rows = await db.select().from(item);
  return rows.filter((i) => i.boughtOn <= asOf).reduce((sum, i) => sum + itemValue({ priceCents: i.priceCents, boughtOn: i.boughtOn, category: i.category, method: i.method, lifeMonths: i.lifeMonths, residualCents: i.residualCents, manualCents: i.manualCents, soldOn: i.soldOn && i.soldOn <= asOf ? i.soldOn : null }, asOf), 0);
}

export async function advancesOutstanding(db: Dbx, s: Settings, today = lisbonToday()): Promise<number> {
  let sum = 0;
  for (const adv of await db.select().from(advance).where(eq(advance.status, "open"))) sum += (await advanceState(db, adv, s, today)).outstandingCents;
  return sum;
}

export type NetWorth = { liquidCents: number; mealCardCents: number; investedCents: number; itemsCents: number; advancesCents: number; netWorthCents: number; wallets: { id: number; name: string; kind: string; cents: number }[] };

/** Net worth on a date. Advances are owed to future me: shown, never subtracted. */
export async function netWorthOn(db: Dbx, asOf = lisbonToday(), s?: Settings): Promise<NetWorth> {
  const settings = s ?? (await getSettings(db));
  const refs = await loadRefs(db);
  const bal = await walletBalances(db, asOf);
  const wallets = [...refs.wallets.values()].filter((w) => !w.archivedAt || (bal.get(w.id) ?? 0) !== 0).map((w) => ({ id: w.id, name: w.name, kind: w.kind, cents: bal.get(w.id) ?? 0 }));
  const liquidCents = wallets.filter((w) => w.kind !== "meal_card").reduce((sum, w) => sum + w.cents, 0);
  const mealCardCents = wallets.filter((w) => w.kind === "meal_card").reduce((sum, w) => sum + w.cents, 0);
  const investedCents = (await investedValue(db, asOf)).cents;
  const itemsCents = await itemsValue(db, asOf);
  const advancesCents = await advancesOutstanding(db, settings, asOf);
  return { liquidCents, mealCardCents, investedCents, itemsCents, advancesCents, netWorthCents: liquidCents + mealCardCents + investedCents + itemsCents, wallets };
}

// ── month close (SPEC §3.18) ────────────────────────────────────────────────
export type ClosePlan = { period: string; moves: { bucket: BucketKey; goalId: number | null; cents: number; to: BucketKey; source: "sweep" | "rollover" }[]; sentence: string; netWorth: NetWorth };

/** What closing a period would write: leftovers swept or rolled per bucket, the snapshot and
 *  the month's sentence. Overspending rolls into the next period as a negative. */
export async function closePlan(db: Dbx, key: string, s?: Settings): Promise<ClosePlan> {
  const settings = s ?? (await getSettings(db));
  const ps = periodSettings(settings);
  const p = periodByKey(key, ps);
  const refs = await loadRefs(db);
  const { allocated, spent, available } = await availableByBucket(db, p, refs);
  const moves: ClosePlan["moves"] = [];
  for (const b of refs.buckets.values()) {
    const left = available[b.key];
    if (!left) continue;
    if (b.key === "goals") {
      const goalsId = b.id;
      const per = new Map<number | null, number>();
      for (const x of await allocationsIn(db, key)) if (x.bucketId === goalsId) per.set(x.goalId, (per.get(x.goalId) ?? 0) + x.amountCents);
      const tagged = await db
        .select({ goalId: txn.goalId, cents: posting.amountCents, categoryId: posting.categoryId })
        .from(posting)
        .innerJoin(txn, eq(posting.txnId, txn.id))
        .where(and(eq(txn.status, "posted"), isNotNull(txn.goalId), sql`${txn.date} >= ${p.start}`, sql`${txn.date} < ${p.end}`));
      for (const t of tagged) if (refs.categories.get(t.categoryId ?? 0)?.kind === "expense") per.set(t.goalId, (per.get(t.goalId) ?? 0) + t.cents);
      for (const [goalId, cents] of per) if (cents) moves.push({ bucket: "goals", goalId, cents, to: "goals", source: "rollover" });
      continue;
    }
    const sweepTo = b.key === "flex" ? settings.close.flexSweepTo : b.key === "fixed" ? settings.close.fixedSweepTo : (b.sweepTo as BucketKey | null);
    const sweeps = left > 0 && b.rollover !== "roll" && sweepTo && sweepTo !== b.key;
    moves.push({ bucket: b.key, goalId: null, cents: left, to: sweeps ? sweepTo : b.key, source: sweeps ? "sweep" : "rollover" });
  }
  const nw = await netWorthOn(db, addDays(p.end, -1), settings);
  const [prev] = await db
    .select()
    .from(snapshot)
    .where(sql`${snapshot.period} < ${key}`)
    .orderBy(sql`${snapshot.period} desc`)
    .limit(1);
  const spentTotal = spent.fixed + spent.flex + spent.extras;
  const planned = allocated.fixed + allocated.flex + allocated.extras;
  const allocs = await allocationsIn(db, key);
  const aside = allocs.filter((x) => ["invest", "buffer", "goals"].includes(refs.buckets.get(x.bucketId)?.key ?? "") && x.source !== "rollover" && x.source !== "sweep").reduce((sum, x) => sum + x.amountCents, 0);
  const change = prev ? nw.netWorthCents - prev.netWorthCents : null;
  const sentence = `${MONTHS[Number(key.slice(5, 7)) - 1]}: ${eur(spentTotal, true)} spent of ${eur(planned, true)} planned, ${eur(Math.max(0, aside), true)} put aside${change === null ? "" : `, net worth ${change >= 0 ? "+" : ""}${eur(change, true)}`}`;
  return { period: key, moves, sentence, netWorth: nw };
}

/** Closes a period: writes the sweeps and rollovers into the next period (and the matching
 *  negatives into this one, so it ends at zero), takes the snapshot, writes the sentence and
 *  locks the period. Reopening is the owner's, in the app. */
export async function closePeriod(db: Dbx, a: Actor, key: string, x: { note?: string | null } = {}, o: WriteOpts = {}): Promise<Result<{ period: string; sentence: string; moves: number }>> {
  if (await isPeriodClosed(db, key)) return fail(`${periodWords(key)} is already closed`);
  const s = await getSettings(db);
  const ps = periodSettings(s);
  const p = periodByKey(key, ps);
  if (p.start > lisbonToday()) return fail(`${periodWords(key)} hasn't started yet`);
  const plan = await closePlan(db, key, s);
  const next = nextPeriod(key, ps);
  const refs = await loadRefs(db);
  const batchId = o.batchId ?? newBatchId();
  return inTx(db, async (tx) => {
    for (const m of plan.moves) {
      await allocate(tx, a, batchId, refs, { period: key, target: { bucket: m.bucket, goalId: m.goalId }, amountCents: -m.cents, source: m.source, note: `Close of ${periodWords(key)}` });
      await allocate(tx, a, batchId, refs, { period: next.key, target: { bucket: m.to, goalId: m.to === "goals" ? m.goalId : null }, amountCents: m.cents, source: m.source, note: `From ${periodWords(key)}` });
    }
    const nw = plan.netWorth;
    const snap = { takenAt: now(), liquidCents: nw.liquidCents, mealCardCents: nw.mealCardCents, investedCents: nw.investedCents, itemsCents: nw.itemsCents, advancesCents: nw.advancesCents, netWorthCents: nw.netWorthCents, parts: { wallets: nw.wallets } };
    await tx
      .insert(snapshot)
      .values({ period: key, ...snap })
      .onConflictDoUpdate({ target: snapshot.period, set: snap });
    const row = { start: p.start, end: p.end, closedAt: now(), closedBy: actorLabel(a), closeBatchId: batchId, sentence: plan.sentence, note: x.note ?? null };
    await tx
      .insert(period)
      .values({ key, ...row })
      .onConflictDoUpdate({ target: period.key, set: row });
    await record(tx, a, batchId, { action: "closed", entity: "period", period: key, summary: `Closed ${periodWords(key)}. ${plan.sentence}` });
    return { ok: true, period: key, sentence: plan.sentence, moves: plan.moves.length };
  });
}

/** App-only (the owner): voids that close's allocations and unlocks the period. */
export async function reopenPeriod(db: Dbx, a: Actor, key: string, o: WriteOpts = {}): Promise<Result<{ period: string }>> {
  if (!(a.actor === "owner" && a.via === "app")) return fail(`only ${ownerForClaude()} reopens a period, in the app`);
  const [row] = await db.select().from(period).where(eq(period.key, key));
  if (!row?.closedAt) return fail(`${periodWords(key)} is not closed`);
  const batchId = o.batchId ?? newBatchId();
  return inTx(db, async (tx) => {
    if (row.closeBatchId) await tx.update(allocation).set({ voidedAt: now() }).where(and(eq(allocation.batchId, row.closeBatchId), isNull(allocation.voidedAt)));
    await tx.update(period).set({ closedAt: null, closedBy: null, closeBatchId: null }).where(eq(period.key, key));
    await record(tx, a, batchId, { action: "reopened", entity: "period", period: key, summary: `Reopened ${periodWords(key)}` });
    return { ok: true, period: key };
  });
}

// ── undo ────────────────────────────────────────────────────────────────────
/** Voids exactly what one batch created: its transactions (confirmed expected entries go
 *  back to expected), its allocations, advances and trades. Refused if any of it sits in a
 *  closed period. */
export async function undoBatch(db: Dbx, a: Actor, batchId: string, o: WriteOpts = {}): Promise<Result<{ txns: number; allocations: number }>> {
  const txns = (await db.select().from(txn).where(eq(txn.batchId, batchId))).filter((t) => t.status !== "void");
  const allocs = await db
    .select()
    .from(allocation)
    .where(and(eq(allocation.batchId, batchId), isNull(allocation.voidedAt)));
  const advs = (await db.select().from(advance).where(eq(advance.batchId, batchId))).filter((v) => v.status !== "void");
  if (!txns.length && !allocs.length && !advs.length) return fail(`nothing to undo in batch ${batchId}`);
  for (const t of txns) {
    const locked = await lockCheck(db, t.date);
    if (locked) return fail(locked);
  }
  for (const x of allocs) if (await isPeriodClosed(db, x.period)) return fail(lockedSentence(x.period));
  const undoId = o.batchId ?? newBatchId();
  return inTx(db, async (tx) => {
    for (const t of txns) {
      if (t.source === "expected" && t.status === "posted" && t.expectedCents != null) {
        await tx.update(txn).set({ status: "expected", date: t.expectedFor ?? t.date, batchId: null, actor: "system", via: "schedule", client: null, updatedAt: now() }).where(eq(txn.id, t.id));
        await tx.update(posting).set({ amountCents: t.kind === "expense" ? -t.expectedCents : t.expectedCents }).where(eq(posting.txnId, t.id));
      } else await tx.update(txn).set({ status: "void", voidReason: `undo of batch ${batchId}`, voidedAt: now(), updatedAt: now() }).where(eq(txn.id, t.id));
      await voidAllocationsOf(tx, t.id);
    }
    await tx.update(allocation).set({ voidedAt: now() }).where(and(eq(allocation.batchId, batchId), isNull(allocation.voidedAt)));
    for (const v of advs) await tx.update(advance).set({ status: "void", closedOn: lisbonToday() }).where(eq(advance.id, v.id));
    await tx.update(trade).set({ voidedAt: now() }).where(and(eq(trade.batchId, batchId), isNull(trade.voidedAt)));
    await tx.update(importLine).set({ status: "new", txnId: null, decidedAt: null }).where(inArray(importLine.txnId, txns.length ? txns.map((t) => t.id) : [-1]));
    await record(tx, a, undoId, { action: "undone", entity: "batch", summary: `Undid batch ${batchId}: ${txns.length} ${txns.length === 1 ? "transaction" : "transactions"}, ${allocs.length} ${allocs.length === 1 ? "allocation" : "allocations"}`, data: { batch: batchId } });
    return { ok: true, txns: txns.length, allocations: allocs.length };
  });
}

// ── helpers other modules use ───────────────────────────────────────────────
export { addDays, addMonths, monthKey, lisbonToday as today };
export async function goalAvgMonthly(db: Dbx, goalId: number): Promise<number> {
  const per = await goalContributions(db, goalId);
  if (!per.size) return 0;
  const vals = [...per.values()];
  return Math.round(vals.reduce((s2, v) => s2 + v, 0) / vals.length);
}
