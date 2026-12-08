import { and, desc, eq, gte, isNotNull, lt, lte } from "drizzle-orm";
import { DEFAULT_PARAMS, SECTOR_LABELS, SYSTEM_CATEGORIES, type EfaturaSector } from "@bt/schema";
import type { Dbx } from "./index.ts";
import { category, goal, param, payslip, posting, stream, txn, wallet } from "./schema.ts";
import { eur, fold, getSettings, periodSettings, tradesIn } from "./ledger.ts";
import { goalSaved } from "./totals.ts";
import { paydayOf, today as lisbonToday } from "./money/periods.ts";
import { fifo } from "./money/lots.ts";
import { toCents } from "./money/parse.ts";
import { annualEstimate, benefitYearFor, categoryBReserve, gainsTax, jovemCap, jovemExempt, jovemExemptPct, meters, type Bracket, type DeductionParams, type Estimate, type JovemParam, type Meters, type TaxExpense, type VatRefundParam, type VatUsualRates } from "./money/tax.ts";

// The Tax year view (SPEC §6, §8.9), shared by /tax and the MCP tool get_tax_year. Every
// rate, cap and date comes from the `param` table (the latest year at or before the one asked,
// SPEC §6.1), every amount from payslips and the ledger. Nothing here is a tax return.
//
// Rules the numbers follow (stated where they show):
// - Category A gross: the year's payslips; months without one count as the latest payslip of
//   the year (base + duodécimos + taxable meal card). No payslip this year: 14 × the gross base
//   (the latest payslip's, else the `tax.grossBaseCents` setting), and withholding is
//   estimated as the tax the year's tables aim at (IRS Jovem in it only when
//   `appliedInWithholding`), spread over the months paid so far.
// - The estimate covers Category A; IRS Jovem's exempt part on its own line counts A + B.
// - The range: ± 5% of the tax on the whole income (exempt part included, before deductions),
//   ± 10% when the gross comes from 14 × base.
// - A VAT-sector invoice without a VAT rate counts at the `vat_usual_rates` parameter's rate for
//   its sector when there is one, else it is left out; both are counted and shown.

export const TAX_LABEL = "An estimate, not a tax return.";

export type ParamState = { key: string; year: number | null; value: unknown; verified: boolean; source: string | null; fallback: boolean };
export type PayslipRow = typeof payslip.$inferSelect & { grossCents: number; paid: boolean };
export type CalendarItem = { key: string; label: string; from: string | null; to: string; verified: boolean };

export type TaxYearView = {
  year: number;
  today: string;
  label: typeof TAX_LABEL;
  /** One line for Claude and the briefing. */
  summary: string;
  jovem: {
    benefitYear: number | null;
    /** Length of the schedule (10). */
    benefitYears: number;
    pct: number;
    /** min(pct × income A + B, cap). */
    exemptCents: number;
    capCents: number;
    incomeCents: number;
    /** Why there is no exemption, when there is none. */
    reason: string | null;
    warnings: string[];
    appliedInWithholding: boolean;
  };
  income: { grossACents: number; basis: "payslips" | "projected" | "base" | "none"; payslipMonths: number; projectedMonths: number; /** Paydays of the year already past (12 for a past year). */ monthsPaid: number; baseCents: number | null; baseFrom: "payslip" | "setting" | null; categoryBCents: number };
  withheldToDate: { cents: number; basis: "payslips" | "estimate" | "none"; months: number; sentence: string };
  ssToDateCents: number;
  deductions: Meters & { invoices: number; missingVat: number; assumedVat: number; usualRatesVerified: boolean | null };
  estimate: (Estimate & { basis: "payslips" | "projected" | "base"; withheldYearCents: number; window: { from: string; to: string }; notes: string[] }) | null;
  /** Why there is no estimate, when there is none. */
  estimateMissing: string | null;
  calendar: CalendarItem[];
  reserve: { goalId: number | null; savedCents: number; targetCents: number; categoryBCents: number; pct: number; expectedCents: number };
  gains: { dormant: boolean; hasBroker: boolean; sales: number; realisedCents: number; excludedCents: number; taxableCents: number; ratePct: number | null; taxCents: number; longHoldingExclusion: boolean; exclusionRates: boolean; error: string | null };
  payslips: PayslipRow[];
  /** Every parameter as it applies to this year (`fallback` = carried from an earlier year). */
  params: ParamState[];
  /** Keys whose value in force is `verified: false` or carried from an earlier year. */
  unverified: string[];
  /** The January check (SPEC §6.1): the year the owner last confirmed against the current one. */
  paramsCheck: { checkedYear: number; currentYear: number; needed: boolean };
};

const PARAM_LABELS: Record<string, string> = {
  meal_card_daily_card_eur: "Meal card limit (card)",
  meal_card_daily_cash_eur: "Meal card limit (cash)",
  ias_eur: "IAS",
  irs_jovem: "IRS Jovem schedule",
  brackets: "IRS brackets",
  minimo_existencia: "Mínimo de existência",
  deductions: "Deductions",
  vat_refund: "VAT refund sectors",
  capital_rate: "Capital income rate",
  cat_a_specific_ias: "Category A specific deduction",
  irs_calendar: "IRS calendar",
  long_holding_exclusion: "Long-holding exclusion",
  vat_usual_rates: "Usual VAT rates",
};
export const paramLabel = (key: string) => PARAM_LABELS[key] ?? key.replace(/_/g, " ");

/** Every parameter key as it stands for `year`: the row of that year, else the latest earlier one. */
export async function paramsFor(db: Dbx, year: number): Promise<ParamState[]> {
  const rows = await db.select().from(param).where(lte(param.year, year));
  const keys = [...new Set([...DEFAULT_PARAMS.map((p) => p.key), ...(await db.select({ key: param.key }).from(param)).map((r) => r.key)])];
  return keys.map((key) => {
    const best = rows.filter((r) => r.key === key).sort((a, b) => b.year - a.year)[0];
    return best ? { key, year: best.year, value: best.value, verified: best.verified, source: best.source, fallback: best.year < year } : { key, year: null, value: null, verified: false, source: null, fallback: false };
  });
}

/** Moves a YYYY-MM-DD by whole years (29 Feb → 28 Feb when the target year isn't leap). */
function shiftYears(date: string, n: number): string {
  const y = Number(date.slice(0, 4)) + n;
  const md = date.slice(5);
  const leap = (y % 4 === 0 && y % 100 !== 0) || y % 400 === 0;
  return `${y}-${md === "02-29" && !leap ? "02-28" : md}`;
}

const isNum = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);

export async function taxYearView(db: Dbx, year?: number): Promise<TaxYearView> {
  const today = lisbonToday();
  const currentYear = Number(today.slice(0, 4));
  const y = year && Number.isInteger(year) ? year : currentYear;
  const from = `${y}-01-01`;
  const to = `${y + 1}-01-01`;
  const s = await getSettings(db);
  const ps = periodSettings(s);
  const tax = s.tax as typeof s.tax & { grossBaseCents?: number | null };

  const params = await paramsFor(db, y);
  const P = <T>(key: string) => params.find((p) => p.key === key && p.year != null) as (ParamState & { value: T }) | undefined;
  const ias = P<number>("ias_eur");
  const jovemP = P<JovemParam>("irs_jovem");
  const bracketsP = P<Bracket[]>("brackets");
  const minimoP = P<number>("minimo_existencia");
  const specificP = P<number>("cat_a_specific_ias");
  const dedP = P<DeductionParams>("deductions");
  const vatP = P<VatRefundParam>("vat_refund");
  const usualP = P<VatUsualRates>("vat_usual_rates");
  const capitalP = P<number>("capital_rate");
  const calP = P<Record<string, string>>("irs_calendar");
  const exclusionP = P<{ tiers: { minDays: number; pct: number }[] }>("long_holding_exclusion");
  const unverified = params.filter((p) => p.year != null && (!p.verified || p.fallback)).map((p) => p.key);

  // ── payslips ──
  const slips = (await db.select().from(payslip).where(and(gte(payslip.month, `${y}-01`), lte(payslip.month, `${y}-12`)))).sort((a, b) => (a.month < b.month ? -1 : 1));
  const payDay = (month: string) => paydayOf(Number(month.slice(0, 4)), Number(month.slice(5, 7)), ps);
  const payslips: PayslipRow[] = slips.map((p) => ({ ...p, grossCents: p.grossBaseCents + p.duodecimosCents + p.mealTaxableCents + p.bonusCents, paid: (p.payDate ?? payDay(p.month)) <= today }));
  const paid = payslips.filter((p) => p.paid);
  const latest = payslips[payslips.length - 1];
  const latestEver = latest ?? (await db.select().from(payslip).where(lt(payslip.month, `${y}-01`)).orderBy(desc(payslip.month)).limit(1))[0];
  const monthsPaid = Array.from({ length: 12 }, (_, i) => payDay(`${y}-${String(i + 1).padStart(2, "0")}`)).filter((d) => d <= today).length;

  // ── Category B income (the year to date) ──
  const bStreams = new Set((await db.select({ id: stream.id }).from(stream).where(eq(stream.categoryB, true))).map((r) => r.id));
  const incomeRows = await db
    .select({ cents: posting.amountCents, streamId: txn.streamId, cat: category.name, walletKind: wallet.kind })
    .from(posting)
    .innerJoin(txn, eq(posting.txnId, txn.id))
    .innerJoin(wallet, eq(posting.walletId, wallet.id))
    .leftJoin(category, eq(posting.categoryId, category.id))
    .where(and(eq(txn.status, "posted"), eq(txn.kind, "income"), gte(txn.date, from), lt(txn.date, to)));
  const categoryBCents = incomeRows.filter((r) => r.walletKind !== "meal_card" && ((r.streamId != null && bStreams.has(r.streamId)) || fold(r.cat) === fold(SYSTEM_CATEGORIES.freelance))).reduce((t, r) => t + r.cents, 0);

  // ── Category A gross for the year ──
  let basis: TaxYearView["income"]["basis"] = "none";
  let grossACents = 0;
  let ssYear = 0;
  let withheldYear = 0;
  let projectedMonths = 0;
  let baseCents: number | null = null;
  let baseFrom: "payslip" | "setting" | null = null;
  if (latest) {
    projectedMonths = Math.max(0, 12 - payslips.length);
    basis = projectedMonths ? "projected" : "payslips";
    grossACents = payslips.reduce((t, p) => t + p.grossCents, 0) + projectedMonths * (latest.grossBaseCents + latest.duodecimosCents + latest.mealTaxableCents);
    ssYear = payslips.reduce((t, p) => t + p.ssWithheldCents, 0) + projectedMonths * latest.ssWithheldCents;
    withheldYear = payslips.reduce((t, p) => t + p.irsWithheldCents, 0) + projectedMonths * latest.irsWithheldCents;
    baseCents = latest.grossBaseCents;
    baseFrom = "payslip";
  } else {
    baseCents = latestEver?.grossBaseCents || (isNum(tax.grossBaseCents) && tax.grossBaseCents > 0 ? tax.grossBaseCents : null);
    baseFrom = latestEver?.grossBaseCents ? "payslip" : baseCents ? "setting" : null;
    if (baseCents) {
      basis = "base";
      grossACents = 14 * baseCents;
    }
  }

  // ── IRS Jovem ──
  const schedule = jovemP?.value.schedule ?? [];
  const benefitYear = benefitYearFor(y, tax);
  const age = tax.birthYear ? y - tax.birthYear : null;
  let pct = jovemExemptPct(benefitYear, schedule);
  let reason: string | null = null;
  if (!jovemP) reason = `No IRS Jovem parameters for ${y}.`;
  else if (benefitYear == null) reason = tax.firstIncomeYear != null && tax.firstIncomeYear > y ? `Income starts in ${tax.firstIncomeYear}.` : "The first year of income isn't set (Settings, tax).";
  else if (benefitYear > schedule.length) reason = `Past the ${schedule.length} benefit years (this is year ${benefitYear}).`;
  if (age != null && age >= 36 && pct > 0) {
    pct = 0;
    reason = `Past the IRS Jovem age limit (35) in ${y}.`;
  }
  const capCents = jovemP && ias ? jovemCap(jovemP.value.capIas, ias.value) : 0;
  const jovemIncome = grossACents + Math.max(0, categoryBCents);
  const exemptCents = jovemP && ias ? jovemExempt({ pct, incomeCents: jovemIncome, capIas: jovemP.value.capIas, iasEur: ias.value }) : 0;
  const exemptA = jovemP && ias ? jovemExempt({ pct, incomeCents: grossACents, capIas: jovemP.value.capIas, iasEur: ias.value }) : 0;
  const warnings: string[] = [];
  if (benefitYear != null && pct > 0 && benefitYear === schedule.length) warnings.push(`${y} is the last IRS Jovem year (${benefitYear} of ${schedule.length}): from ${y + 1} there is no exemption, so take-home pay drops.`);
  if (age === 36) warnings.push(`You turn 36 in ${y}, past the IRS Jovem age limit (35): this year counts no exemption, so take-home pay drops.`);

  // ── e-fatura deductions ──
  const expRows = await db
    .select({ id: txn.id, efatura: txn.efatura, vatRate: txn.vatRate, cents: posting.amountCents })
    .from(txn)
    .innerJoin(posting, eq(posting.txnId, txn.id))
    .where(and(eq(txn.status, "posted"), eq(txn.kind, "expense"), eq(txn.nifOnInvoice, true), isNotNull(txn.efatura), gte(txn.date, from), lt(txn.date, to)));
  const byTxn = new Map<number, TaxExpense>();
  for (const r of expRows) {
    const e = byTxn.get(r.id) ?? { sector: r.efatura as EfaturaSector, grossCents: 0, vatRate: r.vatRate };
    e.grossCents -= r.cents;
    byTxn.set(r.id, e);
  }
  const expenses = [...byTxn.values()].filter((e) => e.grossCents !== 0 && e.sector in SECTOR_LABELS);
  const m = meters(expenses, { deductions: dedP?.value ?? null, vatRefund: vatP?.value ?? null, usualRates: usualP?.value ?? null });
  const deductions = { ...m, invoices: expenses.length, missingVat: m.vatTotal.missingVat, assumedVat: m.vatTotal.assumedVat, usualRatesVerified: usualP ? usualP.verified && !usualP.fallback : null };

  // ── withholding and SS to date ──
  let withheldToDate: TaxYearView["withheldToDate"];
  const specificCents = specificP && ias ? toCents(specificP.value * ias.value) : 0;
  const brackets = bracketsP?.value ?? null;
  const minimoCents = minimoP?.value ?? null;
  if (latest) {
    const cents = paid.reduce((t, p) => t + p.irsWithheldCents, 0);
    withheldToDate = { cents, basis: "payslips", months: paid.length, sentence: `${eur(cents, true)} withheld from ${paid.length === 1 ? "1 payslip" : `${paid.length} payslips`}.` };
  } else if (basis === "base" && brackets) {
    withheldYear = annualEstimate({ grossACents, specificDeductionCents: specificCents, ssPaidCents: 0, exemptCents: tax.appliedInWithholding ? exemptA : 0, brackets, deductionsCents: 0, withheldCents: 0, minimoCents }).taxCents;
    const cents = Math.round((withheldYear * monthsPaid) / 12);
    withheldToDate = { cents, basis: "estimate", months: monthsPaid, sentence: `No payslips for ${y}: ${eur(cents, true)} is estimated from 14 × the ${eur(baseCents!, true)} gross base over ${monthsPaid === 1 ? "1 month" : `${monthsPaid} months`}${tax.appliedInWithholding ? ", with IRS Jovem in the withholding" : ""}.` };
  } else {
    withheldToDate = { cents: 0, basis: "none", months: 0, sentence: `No payslips for ${y} and no gross base to estimate from.` };
  }
  const ssToDateCents = paid.reduce((t, p) => t + p.ssWithheldCents, 0);

  // ── the annual estimate ──
  let estimate: TaxYearView["estimate"] = null;
  let estimateMissing: string | null = null;
  if (basis === "none") estimateMissing = `Add a payslip for ${y} to estimate the year.`;
  else if (!brackets) estimateMissing = `No IRS brackets for ${y} in the parameters.`;
  else if (!ias || !specificP) estimateMissing = `The IAS or the Category A specific deduction is missing for ${y}.`;
  else {
    const e = annualEstimate({ grossACents, specificDeductionCents: specificCents, ssPaidCents: ssYear, exemptCents: exemptA, brackets, deductionsCents: m.totalCents, withheldCents: withheldYear, minimoCents, spreadPct: basis === "base" ? 10 : 5 });
    const notes: string[] = [];
    if (basis === "payslips") notes.push(`Category A gross from ${payslips.length} payslips.`);
    if (basis === "projected") notes.push(`Category A gross from ${payslips.length === 1 ? "1 payslip" : `${payslips.length} payslips`}; the other ${projectedMonths === 1 ? "month counts" : `${projectedMonths} months count`} as the latest payslip.`);
    if (basis === "base") notes.push(`Category A gross is 14 × the ${eur(baseCents!, true)} gross base; withholding is estimated too.`);
    if (e.lessIs === "ss") notes.push(`Social Security (${eur(ssYear, true)}) is above the specific deduction, so it comes off instead.`);
    if (e.minimoApplied && minimoCents) notes.push(`The mínimo de existência (${eur(minimoCents, true)}) caps the tax.`);
    if (pct > 0 && e.exemptCents > 0) notes.push(`IRS Jovem takes ${eur(e.exemptCents, true)} off the taxable income (${pct}%); the rate still counts it.`);
    if (reason && jovemP) notes.push(`No IRS Jovem exemption: ${reason.charAt(0).toLowerCase()}${reason.slice(1)}`);
    if (categoryBCents > 0) notes.push(`Category B income (${eur(categoryBCents, true)}) is not in this estimate.`);
    const used = ["brackets", "ias_eur", "cat_a_specific_ias", "irs_jovem", "deductions", "vat_refund", "minimo_existencia"].filter((k) => unverified.includes(k));
    if (used.length) notes.push(`Uses unverified values: ${used.map((k) => paramLabel(k)).join(", ")}.`);
    if (e.deductionsCents < m.totalCents) notes.push(`Only ${eur(e.deductionsCents, true)} of the ${eur(m.totalCents, true)} in deductions comes off: the tax is no higher.`);
    if (m.vatTotal.assumedVat) notes.push(`${m.vatTotal.assumedVat === 1 ? "1 VAT invoice counts" : `${m.vatTotal.assumedVat} VAT invoices count`} at the sector's usual rate.`);
    notes.push(`The range is ± ${e.spreadPct}% of the tax on the whole income (${eur(e.spreadCents, true)}).`);
    estimate = { ...e, basis, withheldYearCents: withheldYear, window: { from: `${y + 1}-05-01`, to: `${y + 1}-08-31` }, notes };
  }

  // ── the IRS calendar ──
  const calendar: CalendarItem[] = [];
  if (calP) {
    const shift = y - calP.year!;
    const d = (k: string) => (calP.value[k] ? shiftYears(calP.value[k]!, shift) : null);
    const ok = calP.verified && !calP.fallback;
    const efaturaBy = d("efaturaBy");
    if (efaturaBy) calendar.push({ key: "efatura", label: "Validate e-fatura invoices", from: null, to: efaturaBy, verified: ok });
    const checkTo = d("checkTo");
    if (checkTo) calendar.push({ key: "check", label: "Check deductions", from: d("checkFrom"), to: checkTo, verified: ok });
    const fileTo = d("fileTo");
    if (fileTo) calendar.push({ key: "file", label: "File the return", from: d("fileFrom"), to: fileTo, verified: ok });
  }

  // ── the Category B reserve ──
  const goals = await db.select({ id: goal.id, name: goal.name, targetCents: goal.targetCents }).from(goal);
  const reserveGoal = goals.find((g) => fold(g.name) === fold("Tax reserve"));
  const saved = reserveGoal ? ((await goalSaved(db)).get(reserveGoal.id) ?? 0) : 0;
  const reserve = { goalId: reserveGoal?.id ?? null, savedCents: saved, targetCents: reserveGoal?.targetCents ?? 0, categoryBCents, pct: s.reservePct, expectedCents: categoryBReserve(Math.max(0, categoryBCents), s.reservePct) };

  // ── gains ──
  const trades = await tradesIn(db);
  const hasBroker = (await db.select({ id: wallet.id }).from(wallet).where(eq(wallet.kind, "broker"))).length > 0;
  const gains: TaxYearView["gains"] = { dormant: trades.length === 0, hasBroker, sales: 0, realisedCents: 0, excludedCents: 0, taxableCents: 0, ratePct: capitalP?.value ?? null, taxCents: 0, longHoldingExclusion: !!tax.longHoldingExclusion, exclusionRates: !!exclusionP, error: null };
  if (trades.length) {
    try {
      const realised = fifo(trades).realised.filter((r) => r.date >= from && r.date < to);
      const tiers = [...(exclusionP?.value.tiers ?? [])].sort((a, b) => b.minDays - a.minDays);
      gains.sales = realised.length;
      gains.realisedCents = realised.reduce((t, r) => t + r.gainCents, 0);
      if (tax.longHoldingExclusion && tiers.length) gains.excludedCents = realised.reduce((t, r) => t + (r.gainCents > 0 ? Math.round((r.gainCents * (tiers.find((x) => r.heldDays >= x.minDays)?.pct ?? 0)) / 100) : 0), 0);
      gains.taxableCents = gains.realisedCents - gains.excludedCents;
      gains.taxCents = capitalP ? gainsTax(gains.taxableCents, capitalP.value) : 0;
    } catch (e) {
      gains.error = (e as Error).message;
    }
  }

  const paramsCheck = { checkedYear: s.paramsCheckedYear, currentYear, needed: s.paramsCheckedYear < currentYear };
  const jovem = { benefitYear, benefitYears: schedule.length, pct, exemptCents, capCents, incomeCents: jovemIncome, reason, warnings, appliedInWithholding: !!tax.appliedInWithholding };
  const range = estimate ? `${estimate.low === estimate.high ? eur(Math.abs(estimate.mid), true) : `${eur(estimate.low, true)} to ${eur(estimate.high, true)}`} (${estimate.kind === "refund" ? "a refund" : estimate.kind === "payment" ? "a payment" : "about even"}, May–August ${y + 1})` : null;
  const summary = [`Tax year ${y}`, benefitYear && pct ? `IRS Jovem year ${benefitYear} (${pct}%)` : "no IRS Jovem exemption counted", `${eur(withheldToDate.cents, true)} withheld to date${withheldToDate.basis === "estimate" ? " (estimated)" : ""}`, `${eur(m.totalCents, true)} in e-fatura deductions`, range ? `settlement estimated at ${range}` : estimateMissing?.replace(/.$/, "")].filter(Boolean).join(" · ") + `. ${TAX_LABEL}`;

  return { year: y, today, label: TAX_LABEL, summary, jovem, income: { grossACents, basis, payslipMonths: payslips.length, projectedMonths, monthsPaid, baseCents, baseFrom, categoryBCents }, withheldToDate, ssToDateCents, deductions, estimate, estimateMissing, calendar, reserve, gains, payslips, params, unverified, paramsCheck };
}
