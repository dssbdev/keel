"use server";

import { redirect } from "next/navigation";
import { getParam, getSettings, setParam, setSetting, upsertPayslip } from "@bt/db/ledger";
import { APP, afterWrite, db, optCents, optDate, optId, str, type FormState } from "@/lib/actions-util";

// The Tax year's writes (SPEC §6): payslips, the gross base the estimate uses before the first
// payslip, the yearly parameters and the January check. All of them are the owner's, through the
// ledger (setParam refuses anyone else).

const MONEY = ["grossBase", "duodecimos", "mealExempt", "mealTaxable", "bonus", "irsWithheld", "ssWithheld", "net"] as const;

/** An amount field: 0 when empty, the cents when it reads as an amount, else the error. */
function money(form: FormData, k: string): number | { error: string; field: string } {
  const raw = str(form, k);
  if (!raw) return 0;
  const c = optCents(form, k);
  if (c == null) return { error: `“${raw}” is not an amount: try 1234,56 or 1234.56.`, field: k };
  if (c < 0) return { error: "Amounts on a payslip are positive.", field: k };
  return c;
}

export async function actionSavePayslip(_prev: FormState, form: FormData): Promise<FormState> {
  const month = str(form, "month");
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) return { error: "Pick the payslip's month.", field: "month" };
  const payDate = optDate(form, "payDate");
  if (str(form, "payDate") && !payDate) return { error: "Pick the pay date.", field: "payDate" };
  const v: Partial<Record<(typeof MONEY)[number], number>> = {};
  for (const k of MONEY) {
    const c = money(form, k);
    if (typeof c !== "number") return c;
    v[k] = c;
  }
  if (!v.grossBase) return { error: "Type the gross base pay.", field: "grossBase" };
  const r = await upsertPayslip(db(), APP, { month, payDate: payDate ?? null, grossBaseCents: v.grossBase, duodecimosCents: v.duodecimos, mealExemptCents: v.mealExempt, mealTaxableCents: v.mealTaxable, bonusCents: v.bonus, irsWithheldCents: v.irsWithheld, ssWithheldCents: v.ssWithheld, netCents: v.net, txnId: optId(form, "txnId") ?? null, note: str(form, "note") || null });
  if (!r.ok) return { error: r.error, field: r.field };
  await afterWrite();
  redirect(`/tax?year=${month.slice(0, 4)}`);
}

/** The monthly gross base for 14 × base before the first payslip (kept in the `tax` setting). */
export async function actionSaveGrossBase(_prev: FormState, form: FormData): Promise<FormState> {
  const c = optCents(form, "grossBase");
  if (c == null || c <= 0) return { error: str(form, "grossBase") ? `“${str(form, "grossBase")}” is not an amount: try 1500 or 1.500,00.` : "Type the monthly gross base pay.", field: "grossBase" };
  const r = await setSetting(db(), APP, "tax", { grossBaseCents: c });
  if (!r.ok) return { error: r.error, field: "grossBase" };
  await afterWrite();
  const y = str(form, "year");
  redirect(/^\d{4}$/.test(y) ? `/tax?year=${y}` : "/tax");
}

// ── parameters ──────────────────────────────────────────────────────────────
const isNum = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);
const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const isPct = (v: unknown) => isNum(v) && v >= 0 && v <= 100;
const isCents = (v: unknown) => isNum(v) && Number.isInteger(v) && v >= 0;
const ISO = /^\d{4}-\d{2}-\d{2}$/;

/** What a known key must look like; null when the value fits. */
function shapeError(key: string, v: unknown): string | null {
  if (key.endsWith("_eur") || key === "cat_a_specific_ias") return isNum(v) && v > 0 ? null : "a positive number (euros may carry three decimals, e.g. 10.455)";
  if (key === "minimo_existencia") return isCents(v) ? null : "whole cents (€12,880 is 1288000)";
  if (key === "capital_rate") return isPct(v) ? null : "a percent from 0 to 100";
  if (key === "brackets") {
    if (!Array.isArray(v) || !v.length) return "a list of { upTo, rate }";
    const ok = v.every((b, i) => isObj(b) && isPct(b.rate) && (i === v.length - 1 ? b.upTo === null : isCents(b.upTo) && (i === 0 || (b.upTo as number) > ((v[i - 1] as { upTo: number }).upTo ?? 0))));
    return ok ? null : "rising upTo limits in cents with a percent rate each, the last one with upTo null";
  }
  if (key === "irs_jovem") return isObj(v) && Array.isArray(v.schedule) && v.schedule.length > 0 && v.schedule.every(isPct) && isNum(v.capIas) && v.capIas > 0 ? null : "{ schedule: [percents], capIas: number }";
  if (key === "deductions") return isObj(v) && Object.values(v).every((d) => isObj(d) && isPct(d.rate) && isCents(d.capCents)) ? null : "{ sector: { rate, capCents } }";
  if (key === "vat_refund") return isObj(v) && isObj(v.shares) && Object.values(v.shares).every(isPct) && isCents(v.capCents) ? null : "{ shares: { sector: percent }, capCents }";
  if (key === "vat_usual_rates") return isObj(v) && Object.values(v).every(isPct) ? null : "{ vat_sector: percent }";
  if (key === "irs_calendar") return isObj(v) && Object.values(v).every((d) => typeof d === "string" && ISO.test(d)) ? null : "{ name: \"YYYY-MM-DD\" }";
  if (key === "long_holding_exclusion") return isObj(v) && Array.isArray(v.tiers) && v.tiers.every((t) => isObj(t) && isCents(t.minDays) && isPct(t.pct)) ? null : "{ tiers: [{ minDays, pct }] }";
  return null;
}

export async function actionSaveParam(_prev: FormState, form: FormData): Promise<FormState> {
  const year = Number(str(form, "year"));
  if (!Number.isInteger(year) || year < 2000 || year > 2100) return { error: "Pick a year.", field: "year" };
  const key = str(form, "key");
  if (!/^[a-z][a-z0-9_]*$/.test(key)) return { error: "A key is lower-case letters, digits and underscores (e.g. ias_eur).", field: "key" };
  const raw = str(form, "value");
  if (!raw) return { error: "Type the value.", field: "value" };
  const prev = await getParam(db(), year, key);
  let value: unknown;
  const numeric = typeof prev?.value === "number" || key.endsWith("_eur") || key === "minimo_existencia" || key === "capital_rate" || key === "cat_a_specific_ias";
  if (numeric) {
    const n = Number(raw.replace(/\s/g, "").replace(",", "."));
    if (!Number.isFinite(n)) return { error: `“${raw}” is not a number.`, field: "value" };
    value = n;
  } else {
    try {
      value = JSON.parse(raw);
    } catch {
      return { error: "The value isn't valid JSON: check the quotes, commas and brackets.", field: "value" };
    }
  }
  if (prev && Array.isArray(prev.value) !== Array.isArray(value)) return { error: `${key} holds ${Array.isArray(prev.value) ? "a list" : "no list"}; keep its shape.`, field: "value" };
  const bad = shapeError(key, value);
  if (bad) return { error: `${key} expects ${bad}.`, field: "value" };
  const r = await setParam(db(), APP, { year, key, value, source: str(form, "source") || null, verified: form.get("verified") === "on" });
  if (!r.ok) return { error: r.error };
  await afterWrite();
  redirect(`/tax/params?year=${year}`);
}

/** The January check (SPEC §6.1): the owner confirms the year's values. */
export async function actionMarkChecked(form: FormData): Promise<void> {
  const year = Number(str(form, "year"));
  if (!Number.isInteger(year)) return;
  const s = await getSettings(db());
  if (year > s.paramsCheckedYear) {
    const r = await setSetting(db(), APP, "paramsCheckedYear", year);
    if (r.ok) await afterWrite();
  }
  redirect(`/tax/params?year=${year}`);
}
