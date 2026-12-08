// The tax-year arithmetic (SPEC §6): IRS Jovem, the progressive tax, the e-fatura meters and
// the annual estimate. Pure: every rate, cap and bracket comes in as an argument read from the
// `param` table, never from code. Cents in, cents out; rates and shares are percents.
//
// The annual estimate is an approximation and says so. Its range rule: the point estimate
// (mid) ± 5% of the progressive tax on the whole income (exempt part included, before
// deductions), doubled to ± 10% when the year's gross is not from payslips (14 × base). The
// whole income's tax, not what is left after IRS Jovem, so a large exemption doesn't make the
// range look more precise than the arithmetic is. Positive settlement = a refund to the owner,
// negative = a payment.

import { GENERAL_SECTORS, VAT_SECTORS, type EfaturaSector } from "@bt/schema";
import { cleanFloat, roundHalfAway, toCents } from "./parse.ts";

export type GeneralSector = (typeof GENERAL_SECTORS)[number];
export type VatSector = (typeof VAT_SECTORS)[number];
/** `upTo` in cents (null = the top bracket), `rate` a percent. */
export type Bracket = { upTo: number | null; rate: number };
export type JovemParam = { schedule: number[]; capIas: number };
export type DeductionParams = Partial<Record<GeneralSector, { rate: number; capCents: number }>>;
export type VatRefundParam = { shares: Partial<Record<VatSector, number>>; capCents: number };
/** The usual VAT rate per VAT sector (percent), for invoices recorded without one. */
export type VatUsualRates = Partial<Record<VatSector, number>>;

const round = (x: number) => roundHalfAway(cleanFloat(x));
export const isGeneralSector = (s: string): s is GeneralSector => (GENERAL_SECTORS as readonly string[]).includes(s);
export const isVatSector = (s: string): s is VatSector => (VAT_SECTORS as readonly string[]).includes(s);

// ── IRS Jovem (SPEC §6.2) ───────────────────────────────────────────────────
/** The exemption percent for a benefit year (1-based); 0 outside the schedule. */
export function jovemExemptPct(benefitYear: number | null | undefined, schedule: number[]): number {
  if (!benefitYear || !Number.isInteger(benefitYear) || benefitYear < 1 || benefitYear > schedule.length) return 0;
  return schedule[benefitYear - 1] ?? 0;
}

/** The benefit year of `year`: the override when the owner set one (read off the assessment, it
 *  wins for the year being estimated), else counted from the first year of income (that year
 *  = 1). Null when neither is set or the year comes before the first income. */
export function benefitYearFor(year: number, o: { firstIncomeYear?: number | null; benefitYearOverride?: number | null }): number | null {
  if (o.benefitYearOverride != null && o.benefitYearOverride > 0) return o.benefitYearOverride;
  if (o.firstIncomeYear == null) return null;
  const n = year - o.firstIncomeYear + 1;
  return n >= 1 ? n : null;
}

/** min(pct × income in categories A + B, capIas × IAS), in cents. */
export function jovemExempt(x: { pct: number; incomeCents: number; capIas: number; iasEur: number }): number {
  if (x.pct <= 0 || x.incomeCents <= 0) return 0;
  return Math.min(round((x.incomeCents * x.pct) / 100), jovemCap(x.capIas, x.iasEur));
}

/** The exemption cap in cents: capIas × IAS (55 × €537.13 = €29,542.15 in 2026). */
export const jovemCap = (capIas: number, iasEur: number) => toCents(capIas * iasEur);

// ── the progressive tax (CIRS art. 68.º) ────────────────────────────────────
const sortBrackets = (b: Bracket[]) => [...b].sort((x, y) => (x.upTo ?? Infinity) - (y.upTo ?? Infinity));

/** The unrounded tax on an income by the brackets: each slice at its own rate (the same as the
 *  law's "average rate of the bracket below + marginal rate" reading). */
function rawTax(cents: number, brackets: Bracket[]): number {
  let tax = 0;
  let from = 0;
  for (const b of sortBrackets(brackets)) {
    const to = b.upTo ?? Infinity;
    if (cents > from) tax += ((Math.min(cents, to) - from) * b.rate) / 100;
    from = to;
  }
  return tax;
}

/** The progressive tax on an income, in cents (0 at or below 0). */
export function progressiveTax(taxableCents: number, brackets: Bracket[]): number {
  return taxableCents > 0 ? round(rawTax(taxableCents, brackets)) : 0;
}

/** The average rate (percent, unrounded) of the progressive tax on an income; 0 at or below 0. */
export function averageRate(taxableCents: number, brackets: Bracket[]): number {
  return taxableCents > 0 ? (rawTax(taxableCents, brackets) / taxableCents) * 100 : 0;
}

/** The marginal rate an income sits in (percent). */
export function marginalRate(taxableCents: number, brackets: Bracket[]): number {
  const sorted = sortBrackets(brackets);
  return (sorted.find((b) => b.upTo == null || taxableCents <= b.upTo) ?? sorted[sorted.length - 1])?.rate ?? 0;
}

// ── e-fatura deductions (SPEC §6.4) ─────────────────────────────────────────
/** The VAT inside a gross price × the sector's share: €40 at the gym (23%, share 30%) →
 *  €7.48 of VAT → €2.24 (224). Computed unrounded, rounded once, half away from zero. */
export function vatDeduction(grossCents: number, vatRatePct: number, sharePct: number): number {
  if (vatRatePct <= 0 || sharePct <= 0) return 0;
  return round(((grossCents * vatRatePct) / (100 + vatRatePct)) * (sharePct / 100));
}

/** amount × rate, at most the cap (never below zero). Cents. */
export function generalDeduction(amountCents: number, ratePct: number, capCents: number): number {
  return Math.max(0, Math.min(round((amountCents * ratePct) / 100), capCents));
}

export type TaxExpense = { sector: EfaturaSector; grossCents: number; vatRate: number | null };

export type SectorMeter = {
  sector: EfaturaSector;
  kind: "general" | "vat";
  /** Spent with the NIF on the invoice, year to date. */
  spentCents: number;
  invoices: number;
  /** General: the rate; VAT: the sector's share of the VAT. */
  ratePct: number;
  /** Before any cap. */
  rawCents: number;
  /** General: min(raw, its own cap). VAT: raw (the cap is shared, see `vat`). */
  deductionCents: number;
  /** General: its own cap; VAT: the shared cap. */
  capCents: number;
  /** VAT sectors: invoices left out because they carry no VAT rate (and the sector has no usual rate). */
  missingVat: number;
  /** VAT sectors: invoices without a VAT rate, counted at the sector's usual rate. */
  assumedVat: number;
};

export type Meters = {
  general: SectorMeter[];
  vat: SectorMeter[];
  /** The VAT sectors together against their one cap. */
  vatTotal: { rawCents: number; deductionCents: number; capCents: number; invoices: number; missingVat: number; assumedVat: number };
  /** Every deduction after its cap: what comes off the tax. */
  totalCents: number;
};

/** Year-to-date deductions per sector, each general sector against its own cap and the VAT
 *  sectors against one combined cap. Sectors with no parameter count nothing. An invoice with
 *  no VAT rate counts at the sector's usual rate when `usualRates` has one, else it is left out;
 *  both are counted so the screen can say so. */
export function meters(expenses: TaxExpense[], params: { deductions: DeductionParams | null; vatRefund: VatRefundParam | null; usualRates?: VatUsualRates | null }): Meters {
  const general: SectorMeter[] = GENERAL_SECTORS.map((sector) => {
    const p = params.deductions?.[sector];
    const rows = expenses.filter((e) => e.sector === sector);
    const spentCents = rows.reduce((t, e) => t + e.grossCents, 0);
    const rawCents = p ? Math.max(0, round((spentCents * p.rate) / 100)) : 0;
    return { sector, kind: "general", spentCents, invoices: rows.length, ratePct: p?.rate ?? 0, rawCents, deductionCents: p ? Math.min(rawCents, p.capCents) : 0, capCents: p?.capCents ?? 0, missingVat: 0, assumedVat: 0 };
  });
  const capCents = params.vatRefund?.capCents ?? 0;
  const vat: SectorMeter[] = VAT_SECTORS.map((sector) => {
    const share = params.vatRefund?.shares[sector] ?? 0;
    const usual = params.usualRates?.[sector] ?? null;
    const rows = expenses.filter((e) => e.sector === sector);
    const rated = (e: TaxExpense) => (e.vatRate != null && e.vatRate > 0 ? e.vatRate : null);
    const counted = rows.filter((e) => rated(e) != null || (usual != null && usual > 0));
    const rawCents = Math.max(0, counted.reduce((t, e) => t + vatDeduction(e.grossCents, rated(e) ?? usual!, share), 0));
    return { sector, kind: "vat", spentCents: rows.reduce((t, e) => t + e.grossCents, 0), invoices: rows.length, ratePct: share, rawCents, deductionCents: rawCents, capCents, missingVat: rows.length - counted.length, assumedVat: counted.filter((e) => rated(e) == null).length };
  });
  const vatRaw = vat.reduce((t, m) => t + m.rawCents, 0);
  const vatTotal = { rawCents: vatRaw, deductionCents: Math.min(vatRaw, capCents), capCents, invoices: vat.reduce((t, m) => t + m.invoices, 0), missingVat: vat.reduce((t, m) => t + m.missingVat, 0), assumedVat: vat.reduce((t, m) => t + m.assumedVat, 0) };
  return { general, vat, vatTotal, totalCents: general.reduce((t, m) => t + m.deductionCents, 0) + vatTotal.deductionCents };
}

// ── the annual estimate (SPEC §6.5) ─────────────────────────────────────────
export type EstimateInput = {
  /** Category A gross for the year. */
  grossACents: number;
  /** The Category A specific deduction (8.54 × IAS). */
  specificDeductionCents: number;
  /** Social Security paid in the year: used instead of the specific deduction when higher. */
  ssPaidCents: number;
  /** The IRS Jovem exempt part. */
  exemptCents: number;
  brackets: Bracket[];
  /** e-fatura and VAT deductions (after their caps). */
  deductionsCents: number;
  /** Withholding for the year. */
  withheldCents: number;
  /** The mínimo de existência (cents): the tax never leaves less than it after tax. */
  minimoCents?: number | null;
  /** The half-width of the range, as a percent of the tax on the whole income (default 5). */
  spreadPct?: number;
};

export type Estimate = {
  /** max(specific deduction, SS paid). */
  lessCents: number;
  lessIs: "specific" | "ss";
  /** Gross − lessCents: the income whose average rate applies (exempt part included). */
  rateBaseCents: number;
  /** rateBase − the exempt part. */
  taxableCents: number;
  exemptCents: number;
  /** The average rate of the progressive tax on rateBase (percent). */
  avgRatePct: number;
  /** taxable × avgRate (the coleta), after the mínimo de existência. */
  taxCents: number;
  /** True when the mínimo de existência lowered the tax. */
  minimoApplied: boolean;
  /** The deductions that actually came off (never more than the tax). */
  deductionsCents: number;
  /** What the year owes after deductions. */
  owedCents: number;
  withheldCents: number;
  spreadPct: number;
  /** The range's half-width: spreadPct of the progressive tax on rateBase. */
  spreadCents: number;
  /** withheld − owed: positive = refund, negative = payment. */
  mid: number;
  low: number;
  high: number;
  kind: "refund" | "payment" | "even";
};

/** Gross − max(specific deduction, SS) gives the rate base; the exempt part comes off it to
 *  give the taxable income; the tax is the taxable income × the average rate of the
 *  progressive tax on the rate base, exempt part included (AT practice); at most gross − the
 *  mínimo de existência; minus the deductions (not below zero); minus withholding. */
export function annualEstimate(x: EstimateInput): Estimate {
  const ss = Math.max(0, x.ssPaidCents);
  const lessIs = ss > x.specificDeductionCents ? "ss" : "specific";
  const lessCents = Math.min(Math.max(0, x.grossACents), Math.max(ss, x.specificDeductionCents));
  const rateBaseCents = Math.max(0, x.grossACents - lessCents);
  const exemptCents = Math.min(Math.max(0, x.exemptCents), rateBaseCents);
  const taxableCents = rateBaseCents - exemptCents;
  const avgRatePct = averageRate(rateBaseCents, x.brackets);
  let taxCents = round((taxableCents * avgRatePct) / 100);
  let minimoApplied = false;
  if (x.minimoCents != null && x.minimoCents > 0) {
    const most = Math.max(0, x.grossACents - x.minimoCents);
    if (taxCents > most) {
      taxCents = most;
      minimoApplied = true;
    }
  }
  const deductionsCents = Math.min(Math.max(0, x.deductionsCents), taxCents);
  const owedCents = taxCents - deductionsCents;
  const mid = x.withheldCents - owedCents;
  const spreadPct = x.spreadPct ?? 5;
  const spreadCents = round((progressiveTax(rateBaseCents, x.brackets) * spreadPct) / 100);
  return { lessCents, lessIs, rateBaseCents, taxableCents, exemptCents, avgRatePct, taxCents, minimoApplied, deductionsCents, owedCents, withheldCents: x.withheldCents, spreadPct, spreadCents, mid, low: mid - spreadCents, high: mid + spreadCents, kind: mid > 0 ? "refund" : mid < 0 ? "payment" : "even" };
}

// ── Category B (SPEC §6.6) ──────────────────────────────────────────────────
/** The share of Category B income set aside: cents × pct, half away from zero. */
export function categoryBReserve(cents: number, pct: number): number {
  return round((cents * pct) / 100);
}

/** Capital gains tax at a flat rate on the year's net realised gain (losses → 0). */
export function gainsTax(netGainCents: number, ratePct: number): number {
  return netGainCents > 0 ? round((netGainCents * ratePct) / 100) : 0;
}
