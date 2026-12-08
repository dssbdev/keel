"use server";

import { eq } from "drizzle-orm";
import { schema } from "@bt/db";
import { addDaysOff, assignOpening, generateExpected, getSettings, removeDayOff, setSetting, setSplitRule, updateBucket, upsertCategory, upsertStream, upsertWallet, type AllocTarget } from "@bt/db/ledger";
import { tryParseMoney } from "@bt/db/money/parse";
import { BUCKET_KEYS, DAY_OFF_KINDS, EFATURA_SECTORS, LOADS_FOR, MEAL_MODES, ROLLOVERS, SPLIT_LINE_KINDS, STREAM_KINDS, WALLET_KINDS, type BucketKey, type DayOffKind, type EfaturaSector, type LoadsFor, type MealMode, type Rollover, type SettingKey, type Settings, type SplitLine, type SplitLineKind, type StreamKind, type WalletKind } from "@bt/schema";
import { APP, afterWrite, db } from "@/lib/actions-util";

// Settings (SPEC §8.12, §8.13): every change goes through the ledger as the owner's (APP) and
// lands in the activity log; settings go through setSetting, which merges object values. A
// setting that did not change is not written, so the log only shows real changes.

export type SettingsResult = { ok: true } | { ok: false; error: string; field?: string };

const bad = (error: string, field?: string): SettingsResult => ({ ok: false, error, field });
const isDate = (s: string) => /^\d{4}-\d{2}-\d{2}$/.test(s);
const whole = (n: unknown, min: number, max: number) => (typeof n === "number" && Number.isInteger(n) && n >= min && n <= max ? n : null);
const isBucket = (k: string): k is BucketKey => (BUCKET_KEYS as readonly string[]).includes(k);
/** Euros typed in a field → cents (parseMoney), or null when it is not an amount. */
const cents = (s: string) => (s.trim() ? tryParseMoney(s.trim()) : null);
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

/** Writes one setting when it changed. Object values merge with what is stored. */
async function put<K extends SettingKey>(key: K, value: Settings[K] | Partial<Settings[K]>): Promise<SettingsResult | null> {
  const cur = (await getSettings(db()))[key];
  const next = cur && typeof cur === "object" && !Array.isArray(cur) ? { ...(cur as object), ...(value as object) } : value;
  if (same(cur, next)) return null;
  const r = await setSetting(db(), APP, key, value);
  return r.ok ? null : bad(r.error, key);
}

async function done(...writes: (SettingsResult | null)[]): Promise<SettingsResult> {
  const fail = writes.find((w) => w && !w.ok);
  if (fail) return fail;
  await afterWrite();
  return { ok: true };
}

/** "bucket:flex" or "goal:3" from a target select. */
function targetOf(v: string): AllocTarget | null {
  if (v.startsWith("goal:")) {
    const id = Number(v.slice(5));
    return Number.isInteger(id) && id > 0 ? { bucket: "goals", goalId: id } : null;
  }
  const k = v.replace(/^bucket:/, "");
  return isBucket(k) && k !== "meal_card" ? { bucket: k } : null;
}

// ── setup ───────────────────────────────────────────────────────────────────
export async function actionSetupDone(value: boolean): Promise<SettingsResult> {
  return done(await put("setupDone", !!value));
}

/** Setup step 7: money that was there before the app gets a job (an `opening` allocation). */
export async function actionAssignOpening(input: { target: string; amount: string }): Promise<SettingsResult> {
  const to = targetOf(input.target);
  if (!to) return bad("Pick a bucket or a goal.", "target");
  const c = cents(input.amount);
  if (c == null || c <= 0) return bad(input.amount.trim() ? `“${input.amount.trim()}” is not an amount: try 300 or 1.234,56.` : "Type an amount.", "amount");
  const r = await assignOpening(db(), APP, { to, amountCents: c });
  if (!r.ok) return bad(r.error, "amount");
  return done();
}

// ── wallets ─────────────────────────────────────────────────────────────────
export async function actionSaveWallet(input: { id?: number; name: string; kind: string; opening: string; openingDate: string }): Promise<SettingsResult> {
  if (!(WALLET_KINDS as readonly string[]).includes(input.kind)) return bad("Pick what kind of wallet it is.", "kind");
  const opening = input.opening.trim() ? cents(input.opening) : 0;
  if (opening == null) return bad(`“${input.opening.trim()}” is not an amount.`, "opening");
  const date = input.openingDate.trim();
  if (date && !isDate(date)) return bad("Pick the date of the opening balance.", "openingDate");
  if (opening !== 0 && !date) return bad("An opening balance needs the day it was true.", "openingDate");
  const cur = input.id ? (await db().select().from(schema.wallet).where(eq(schema.wallet.id, input.id)))[0] : undefined;
  if (input.id && !cur) return bad("That wallet no longer exists.");
  const r = await upsertWallet(db(), APP, { name: input.name, kind: input.kind as WalletKind, openingCents: opening, openingDate: date || null, archived: !!cur?.archivedAt }, input.id);
  if (!r.ok) return bad(r.error, r.field);
  return done();
}

export async function actionArchiveWallet(id: number, archived: boolean): Promise<SettingsResult> {
  const [w] = await db().select().from(schema.wallet).where(eq(schema.wallet.id, id));
  if (!w) return bad("That wallet no longer exists.");
  const r = await upsertWallet(db(), APP, { name: w.name, kind: w.kind, openingCents: w.openingCents, openingDate: w.openingDate, archived }, id);
  if (!r.ok) return bad(r.error);
  return done();
}

// ── income streams and split rules ──────────────────────────────────────────
export type StreamForm = { id?: number; name: string; kind: string; walletId: number; categoryId: number | null; amount: string; months: number[]; mode: string; loadsFor: string; loadDay: "payday" | number; categoryB: boolean; active: boolean };

export async function actionSaveStream(input: StreamForm): Promise<SettingsResult> {
  if (!(STREAM_KINDS as readonly string[]).includes(input.kind)) return bad("Pick the kind of income.", "kind");
  const kind = input.kind as StreamKind;
  const amount = input.amount.trim() ? cents(input.amount) : null;
  if (input.amount.trim() && (amount == null || amount <= 0)) return bad(`“${input.amount.trim()}” is not an amount.`, "amount");
  const mode = kind === "meal_card" ? ((MEAL_MODES as readonly string[]).includes(input.mode) ? (input.mode as MealMode) : null) : null;
  if (kind === "meal_card" && !mode) return bad("Pick how the card is loaded.", "mode");
  if (mode === "fixed_monthly" && !amount) return bad("A fixed monthly load needs its amount.", "amount");
  const loadsFor = kind === "meal_card" ? ((LOADS_FOR as readonly string[]).includes(input.loadsFor) ? (input.loadsFor as LoadsFor) : "current") : null;
  const loadDay = kind === "meal_card" ? (input.loadDay === "payday" ? "payday" : whole(input.loadDay, 1, 31)) : null;
  if (kind === "meal_card" && loadDay == null) return bad("The load day is payday or a day from 1 to 31.", "loadDay");
  const months = kind === "bonus" ? [...new Set(input.months)].filter((m) => whole(m, 1, 12) != null).sort((a, b) => a - b) : null;
  if (kind === "bonus" && !months?.length) return bad("Pick the months it is paid in.", "months");
  const r = await upsertStream(db(), APP, { name: input.name, kind, walletId: input.walletId, categoryId: input.categoryId, amountCents: kind === "meal_card" && mode !== "fixed_monthly" ? null : amount, months, mode, loadsFor, loadDay, categoryB: kind === "extra" && input.categoryB, active: input.active }, input.id);
  if (!r.ok) return bad(r.error, r.field);
  // A salary amount or a new stream makes expected entries possible: create the missing ones.
  await generateExpected(db());
  return done();
}

export async function actionSaveSplitRule(streamId: number | null, raw: { target: string; kind: string; value: string }[]): Promise<SettingsResult> {
  const lines: SplitLine[] = [];
  for (const [i, l] of raw.entries()) {
    const at = `Line ${i + 1}`;
    if (!(SPLIT_LINE_KINDS as readonly string[]).includes(l.kind)) return bad(`${at}: pick what it takes.`, `line${i}`);
    const kind = l.kind as SplitLineKind;
    const t = kind === "goal_needs" ? { bucket: "goals" as const } : targetOf(l.target);
    if (!t) return bad(`${at}: pick a bucket or a goal.`, `line${i}`);
    const target = (t.goalId ? `goal:${t.goalId}` : t.bucket) as SplitLine["target"];
    let value: number | undefined;
    if (kind === "percent") {
      const n = Number(l.value.trim().replace(",", ".").replace("%", ""));
      if (!Number.isFinite(n) || n <= 0 || n > 100) return bad(`${at}: a percent from 0 to 100.`, `line${i}`);
      value = n;
    }
    if (kind === "fixed_amount") {
      const c = cents(l.value);
      if (c == null || c <= 0) return bad(`${at}: type the amount.`, `line${i}`);
      value = c;
    }
    lines.push(value === undefined ? { target, kind } : { target, kind, value });
  }
  const r = await setSplitRule(db(), APP, streamId, lines);
  if (!r.ok) return bad(r.error);
  return done();
}

// ── buckets ─────────────────────────────────────────────────────────────────
/** Flex and Fixed sweep where the close settings say (close.flexSweepTo / fixedSweepTo); the
 *  other buckets keep their own sweepTo. One control per bucket either way. */
export async function actionSaveBucket(input: { key: string; name: string; rollover: string; sweepTo: string }): Promise<SettingsResult> {
  if (!isBucket(input.key)) return bad("Unknown bucket.");
  if (!input.name.trim()) return bad("A bucket needs a name.", "name");
  const [b] = await db().select().from(schema.bucket).where(eq(schema.bucket.key, input.key));
  if (!b) return bad("Unknown bucket.");
  if (b.system) {
    const r = await updateBucket(db(), APP, input.key, { name: input.name });
    return r.ok ? done() : bad(r.error);
  }
  if (!(ROLLOVERS as readonly string[]).includes(input.rollover)) return bad("Pick what happens at close.", "rollover");
  const rollover = input.rollover as Rollover;
  const sweepTo = input.sweepTo && isBucket(input.sweepTo) ? input.sweepTo : null;
  if (rollover !== "roll" && (!sweepTo || sweepTo === input.key || sweepTo === "meal_card")) return bad("Pick another bucket to sweep into.", "sweepTo");
  const viaClose = input.key === "flex" || input.key === "fixed";
  const r = await updateBucket(db(), APP, input.key, { name: input.name, rollover, ...(viaClose ? {} : { sweepTo: rollover === "roll" ? null : sweepTo }) });
  if (!r.ok) return bad(r.error);
  const w = viaClose && sweepTo ? await put("close", input.key === "flex" ? { flexSweepTo: sweepTo } : { fixedSweepTo: sweepTo }) : null;
  return done(w);
}

// ── categories ──────────────────────────────────────────────────────────────
export async function actionSaveCategory(input: { id?: number; name: string; kind: string; bucket: string; mealCard: boolean; efatura: string; oneOff: boolean; archived: boolean }): Promise<SettingsResult> {
  if (input.kind !== "expense" && input.kind !== "income") return bad("Expense or income.", "kind");
  if (input.kind === "expense" && !isBucket(input.bucket)) return bad("Pick the bucket it counts in.", "bucket");
  if (input.bucket === "meal_card") return bad("The Meal card bucket follows the wallet: pick the bucket the category counts in elsewhere.", "bucket");
  const efatura = input.efatura && (EFATURA_SECTORS as readonly string[]).includes(input.efatura) ? (input.efatura as EfaturaSector) : null;
  const r = await upsertCategory(db(), APP, { name: input.name, kind: input.kind, bucket: input.kind === "expense" ? (input.bucket as BucketKey) : null, mealCard: input.mealCard, efatura: input.kind === "expense" ? efatura : null, oneOff: input.kind === "expense" && input.oneOff, archived: input.archived }, input.id);
  if (!r.ok) return bad(r.error, r.field);
  return done();
}

// ── calendar ────────────────────────────────────────────────────────────────
export async function actionSaveHolidays(input: { carnaval: boolean; municipal: boolean }): Promise<SettingsResult> {
  return done(await put("holidays", { carnaval: !!input.carnaval, municipal: !!input.municipal }));
}

export async function actionAddDaysOff(input: { from: string; to: string; kind: string; note: string }): Promise<SettingsResult> {
  if (!isDate(input.from)) return bad("Pick the first day.", "from");
  const to = input.to || input.from;
  if (!isDate(to) || to < input.from) return bad("The last day can't be before the first.", "to");
  if (!(DAY_OFF_KINDS as readonly string[]).includes(input.kind)) return bad("Vacation, sick or other.", "kind");
  const r = await addDaysOff(db(), APP, { from: input.from, to, kind: input.kind as DayOffKind, note: input.note.trim() || null });
  if (!r.ok) return bad(r.error);
  if (!r.days) return bad("Those days are already off.");
  return done();
}

/** Removes a run of days off (a vacation is one row on the page, one date each in the table). */
export async function actionRemoveDaysOff(dates: string[]): Promise<SettingsResult> {
  if (!dates.length || !dates.every(isDate)) return bad("Not a date.");
  for (const d of dates) {
    const r = await removeDayOff(db(), APP, d);
    if (!r.ok) return bad(r.error);
  }
  return done();
}

// ── period and payday ───────────────────────────────────────────────────────
export async function actionSavePeriod(input: { periodMode: string; paydayDay: string }): Promise<SettingsResult> {
  if (input.periodMode !== "payday" && input.periodMode !== "calendar") return bad("Payday to payday, or calendar months.", "periodMode");
  const day = input.paydayDay === "last_working_day" ? "last_working_day" : whole(Number(input.paydayDay), 1, 31);
  if (day == null) return bad("Payday is the last working day or a day from 1 to 31.", "paydayDay");
  return done(await put("periodMode", input.periodMode), await put("payday", { day, shift: "previous_working_day" }));
}

// ── guardrails, wishlist, tax, projection, you, Claude ──────────────────────
export async function actionSaveGuardrails(input: { maxOutstandingPeriods: number; maxMonths: number; oneOpen: boolean }): Promise<SettingsResult> {
  const periods = whole(input.maxOutstandingPeriods, 1, 12);
  if (periods == null) return bad("A whole number of periods from 1 to 12.", "maxOutstandingPeriods");
  const months = whole(input.maxMonths, 1, 24);
  if (months == null) return bad("A whole number of months from 1 to 24.", "maxMonths");
  return done(await put("guardrails", { maxOutstandingPeriods: periods, maxMonths: months, oneOpen: !!input.oneOpen }));
}

export async function actionSaveWishWait(input: { threshold: string; shortDays: number; longDays: number }): Promise<SettingsResult> {
  const threshold = cents(input.threshold);
  if (threshold == null || threshold <= 0) return bad("Type the price that switches to the long wait.", "threshold");
  const shortDays = whole(input.shortDays, 0, 365);
  if (shortDays == null) return bad("Days from 0 to 365.", "shortDays");
  const longDays = whole(input.longDays, 0, 365);
  if (longDays == null) return bad("Days from 0 to 365.", "longDays");
  return done(await put("wishWait", { thresholdCents: threshold, shortDays, longDays }));
}

export async function actionSaveTax(input: { firstIncomeYear: string; benefitYearOverride: string; appliedInWithholding: boolean; birthYear: string; longHoldingExclusion: boolean; grossBase: string; reservePct: number }): Promise<SettingsResult> {
  const year = (s: string, field: string, min: number, max: number) => {
    if (!s.trim()) return null;
    const n = whole(Number(s), min, max);
    return n == null ? bad(`A year from ${min} to ${max}.`, field) : n;
  };
  const first = year(input.firstIncomeYear, "firstIncomeYear", 1990, 2100);
  if (first && typeof first === "object") return first;
  const birth = year(input.birthYear, "birthYear", 1940, 2020);
  if (birth && typeof birth === "object") return birth;
  const override = input.benefitYearOverride.trim() ? whole(Number(input.benefitYearOverride), 1, 10) : null;
  if (input.benefitYearOverride.trim() && override == null) return bad("A benefit year from 1 to 10, or empty.", "benefitYearOverride");
  const gross = input.grossBase.trim() ? cents(input.grossBase) : null;
  if (input.grossBase.trim() && (gross == null || gross <= 0)) return bad(`“${input.grossBase.trim()}” is not an amount.`, "grossBase");
  const reserve = whole(input.reservePct, 0, 100);
  if (reserve == null) return bad("A whole percent from 0 to 100.", "reservePct");
  return done(await put("tax", { firstIncomeYear: first as number | null, benefitYearOverride: override, appliedInWithholding: !!input.appliedInWithholding, birthYear: birth as number | null, longHoldingExclusion: !!input.longHoldingExclusion, grossBaseCents: gross }), await put("reservePct", reserve));
}

export async function actionSaveProjection(rates: number[]): Promise<SettingsResult> {
  if (rates.length !== 3 || rates.some((r) => !Number.isFinite(r) || r < -20 || r > 30)) return bad("Three yearly rates, each from −20% to 30%.", "projectionRates");
  return done(await put("projectionRates", rates.map((r) => Math.round(r * 100) / 100)));
}

export async function actionSaveYou(input: { ownerName: string; hoursPerDay: number }): Promise<SettingsResult> {
  const name = input.ownerName.trim();
  if (!name || name.length > 40) return bad("A name of up to 40 characters.", "ownerName");
  const hours = Number(input.hoursPerDay);
  if (!Number.isFinite(hours) || hours <= 0 || hours > 16) return bad("Hours from 0.5 to 16.", "hoursPerDay");
  return done(await put("ownerName", name), await put("hoursPerDay", Math.round(hours * 4) / 4));
}

export async function actionSaveClaudeAccounts(labels: string[]): Promise<SettingsResult> {
  const clean = [...new Set(labels.map((l) => l.trim()).filter(Boolean))];
  if (clean.some((l) => l.length > 40)) return bad("Keep each label under 40 characters.", "claudeAccounts");
  if (clean.some((l) => l.includes("·"))) return bad("A label can't contain the · separator.", "claudeAccounts");
  return done(await put("claudeAccounts", clean));
}
