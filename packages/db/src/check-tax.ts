// Tax-year gates (SPEC §6, §9.6 case 21). check-core.ts calls checkTax with its runner and
// its throwaway database (after every core case, so the rows added here touch nothing else).
// The rates and caps come from that database's `param` table, seeded from DEFAULT_PARAMS.

import assert from "node:assert/strict";
import { and, eq } from "drizzle-orm";
import type { Db } from "./index.ts";
import * as L from "./ledger.ts";
import { category, wallet } from "./schema.ts";
import { taxYearView, TAX_LABEL } from "./read-tax.ts";
import { annualEstimate, averageRate, benefitYearFor, categoryBReserve, generalDeduction, jovemCap, jovemExempt, jovemExemptPct, meters, progressiveTax, vatDeduction, type Bracket, type DeductionParams, type JovemParam, type VatRefundParam } from "./money/tax.ts";
import { toCents } from "./money/parse.ts";

type Check = (name: string, fn: () => void | Promise<void>) => Promise<void>;

const need = async <T>(db: Db, year: number, key: string) => {
  const p = await L.getParam<T>(db, year, key);
  assert.ok(p, `no ${key} parameter for ${year}`);
  return p.value;
};

export async function checkTax(check: Check, db: Db) {
  await check("21 the VAT meter example: €40 at the gym gives €2.24", async () => {
    assert.equal(vatDeduction(4000, 23, 30), 224);
    const vat = await need<VatRefundParam>(db, 2026, "vat_refund");
    assert.equal(vatDeduction(4000, 23, vat.shares.vat_ginasio!), 224);
    assert.equal(vatDeduction(-4000, 23, 30), -224, "a refund takes it back, half away from zero");
  });

  await check("tax: the IRS Jovem schedule and its cap (55 × IAS 2026)", async () => {
    const j = await need<JovemParam>(db, 2026, "irs_jovem");
    const ias = await need<number>(db, 2026, "ias_eur");
    assert.deepEqual(Array.from({ length: 11 }, (_, i) => jovemExemptPct(i + 1, j.schedule)), [100, 75, 75, 75, 50, 50, 50, 25, 25, 25, 0]);
    assert.equal(jovemExemptPct(null, j.schedule), 0);
    assert.equal(jovemExemptPct(0, j.schedule), 0);
    assert.equal(j.capIas, 55);
    assert.equal(ias, 537.13);
    assert.equal(jovemCap(j.capIas, ias), 2954215, "55 × €537.13 = €29,542.15");
    assert.equal(jovemExempt({ pct: 100, incomeCents: 4000000, capIas: j.capIas, iasEur: ias }), 2954215, "capped");
    assert.equal(jovemExempt({ pct: 75, incomeCents: 2000000, capIas: j.capIas, iasEur: ias }), 1500000);
    assert.equal(benefitYearFor(2026, { firstIncomeYear: 2024 }), 3);
    assert.equal(benefitYearFor(2026, { firstIncomeYear: 2024, benefitYearOverride: 5 }), 5);
    assert.equal(benefitYearFor(2026, { firstIncomeYear: 2027 }), null);
    assert.equal(benefitYearFor(2026, {}), null);
  });

  await check("tax: the progressive tax on the 2026 brackets", async () => {
    const b = await need<Bracket[]>(db, 2026, "brackets");
    assert.equal(progressiveTax(834200, b), 104275, "the first bracket: 12.5% of €8,342");
    // €20,000: 8,342 × 12.5% + 4,245 × 15.7% + 5,251 × 21.2% + 2,162 × 24.1% = €3,343.469 → €3,343.47
    assert.equal(progressiveTax(2000000, b), 334347);
    assert.ok(Math.abs(averageRate(2000000, b) - 16.717345) < 1e-9, `average rate ${averageRate(2000000, b)}`);
    assert.equal(progressiveTax(10000000, b), 3661273, "€100,000 reaches the 48% bracket");
    assert.equal(progressiveTax(0, b), 0);
    assert.equal(progressiveTax(-500, b), 0);
    assert.equal(progressiveTax(2000000, [...b].reverse()), 334347, "bracket order doesn't matter");
  });

  await check("tax: a general deduction stops at its cap; VAT sectors share one cap", async () => {
    const d = await need<DeductionParams>(db, 2026, "deductions");
    const vat = await need<VatRefundParam>(db, 2026, "vat_refund");
    assert.equal(generalDeduction(100000, d.geral!.rate, d.geral!.capCents), 25000, "35% of €1,000 = €350, capped at €250");
    assert.equal(generalDeduction(50000, d.geral!.rate, d.geral!.capCents), 17500);
    assert.equal(generalDeduction(-1000, 35, 25000), 0);
    const m = meters(
      [
        { sector: "geral", grossCents: 100000, vatRate: null },
        { sector: "saude", grossCents: 20000, vatRate: 6 },
        { sector: "vat_ginasio", grossCents: 4000, vatRate: 23 },
        { sector: "vat_restauracao", grossCents: 200000, vatRate: 13 },
        { sector: "vat_passes", grossCents: 300000, vatRate: 6 },
        { sector: "vat_imprensa", grossCents: 200000, vatRate: 6 },
        { sector: "vat_cultura", grossCents: 1000, vatRate: null },
      ],
      { deductions: d, vatRefund: vat },
    );
    assert.equal(m.general.find((x) => x.sector === "geral")!.deductionCents, 25000);
    assert.equal(m.general.find((x) => x.sector === "saude")!.deductionCents, 3000, "15% of €200");
    assert.equal(m.vat.find((x) => x.sector === "vat_ginasio")!.rawCents, 224);
    assert.equal(m.vatTotal.rawCents, 31977, "224 + 3,451 + 16,981 + 11,321");
    assert.equal(m.vatTotal.deductionCents, 25000, "the combined €250 cap");
    assert.equal(m.vatTotal.missingVat, 1, "an invoice without a VAT rate is left out and counted");
    assert.equal(m.totalCents, 25000 + 3000 + 25000);
    const u = meters([{ sector: "vat_cultura", grossCents: 1000, vatRate: null }, { sector: "vat_cultura", grossCents: 4000, vatRate: 23 }], { deductions: d, vatRefund: vat, usualRates: { vat_cultura: 6 } });
    const cult = u.vat.find((x) => x.sector === "vat_cultura")!;
    assert.equal(cult.rawCents, vatDeduction(1000, 6, 15) + vatDeduction(4000, 23, 15), "no rate: the usual rate; a rate on the invoice wins");
    assert.equal(cult.assumedVat, 1);
    assert.equal(cult.missingVat, 0);
  });

  await check("tax: the annual estimate (average rate on the whole, exempt part included)", async () => {
    const b = await need<Bracket[]>(db, 2026, "brackets");
    const ias = await need<number>(db, 2026, "ias_eur");
    const spec = toCents((await need<number>(db, 2026, "cat_a_specific_ias")) * ias);
    assert.equal(spec, 458709, "8.54 × €537.13 = €4,587.09");
    const e = annualEstimate({ grossACents: 2100000, specificDeductionCents: spec, ssPaidCents: 0, exemptCents: 0, brackets: b, deductionsCents: 25000, withheldCents: 250000, minimoCents: 1288000 });
    assert.equal(e.rateBaseCents, 1641291);
    assert.equal(e.taxCents, progressiveTax(1641291, b), "no exemption: the tax is the progressive tax");
    assert.equal(e.mid, 250000 - (e.taxCents - 25000));
    assert.equal(e.kind, "refund");
    assert.equal(e.spreadCents, Math.round(progressiveTax(e.rateBaseCents, b) * 0.05), "± 5% of the tax on the whole income");
    assert.equal(e.high - e.mid, e.spreadCents);
    assert.equal(e.mid - e.low, e.high - e.mid);
    const j = annualEstimate({ grossACents: 2100000, specificDeductionCents: spec, ssPaidCents: 500000, exemptCents: 1000000, brackets: b, deductionsCents: 0, withheldCents: 0 });
    assert.equal(j.lessIs, "ss", "SS above the specific deduction comes off instead");
    assert.equal(j.taxableCents, 2100000 - 500000 - 1000000);
    assert.equal(j.taxCents, Math.round((j.taxableCents * averageRate(j.rateBaseCents, b)) / 100), "the rate of the whole applies to the taxable part");
    assert.equal(j.kind, "payment");
    assert.equal(j.spreadCents, Math.round(progressiveTax(j.rateBaseCents, b) * 0.05), "the exemption doesn't narrow the range");
    const low = annualEstimate({ grossACents: 1300000, specificDeductionCents: spec, ssPaidCents: 0, exemptCents: 0, brackets: b, deductionsCents: 0, withheldCents: 0, minimoCents: 1288000 });
    assert.ok(low.minimoApplied && low.taxCents === 12000, `the mínimo de existência caps the tax at €13,000 − €12,880 = €120 (got ${low.taxCents})`);
    assert.equal(categoryBReserve(12345, 20), 2469);
  });

  await check("tax: taxYearView answers on the check database, from payslips and e-fatura rows", async () => {
    const empty = await taxYearView(db, 2026);
    assert.equal(empty.label, TAX_LABEL);
    assert.equal(empty.year, 2026);
    assert.ok(empty.summary.endsWith(TAX_LABEL));
    assert.ok(empty.unverified.includes("cat_a_specific_ias"), "the unverified specific deduction is flagged");
    assert.equal(empty.calendar.length, 3);
    assert.ok(empty.calendar.every((c) => !c.verified), "the 2026 calendar is unverified");
    const later = await taxYearView(db, 2027);
    assert.ok(later.params.find((p) => p.key === "brackets")?.fallback, "2027 falls back to the 2026 brackets");
    assert.equal(later.calendar.find((c) => c.key === "file")?.to, "2028-06-30", "the calendar moves with the year");

    assert.ok(!(await L.setParam(db, { actor: "claude", via: "mcp", client: "keel-check" }, { year: 2026, key: "ias_eur", value: 1 })).ok, "the ledger refuses parameters from Claude");
    assert.ok((await L.setSetting(db, L.OWNER, "tax", { firstIncomeYear: 2024 })).ok);
    const T = L.today();
    const y = Number(T.slice(0, 4));
    for (const m of ["01", "02"]) assert.ok((await L.upsertPayslip(db, L.OWNER, { month: `${y}-${m}`, payDate: `${y}-${m}-20`, grossBaseCents: 150000, duodecimosCents: 25000, irsWithheldCents: 12000, ssWithheldCents: 19250, netCents: 143750 })).ok);
    const [bank] = await db.select().from(wallet).where(eq(wallet.name, "Bank"));
    const [gym] = await db.select().from(category).where(and(eq(category.name, "Gym"), eq(category.kind, "expense")));
    const add = await L.addTransactions(db, L.OWNER, [{ date: T, payee: "Gym", amountCents: 4000, kind: "expense", walletId: bank!.id, categoryId: gym!.id, receipt: { vatRate: 23, nifOnInvoice: true } }]);
    assert.ok(add.ok, add.ok ? "" : add.error);
    const v = await taxYearView(db, y);
    assert.equal(v.jovem.benefitYear, y - 2024 + 1);
    assert.equal(v.withheldToDate.basis, "payslips");
    assert.equal(v.withheldToDate.cents, 12000 * [`${y}-01-20`, `${y}-02-20`].filter((d) => d <= T).length, "withheld to date counts the payslips already paid");
    assert.equal(v.income.basis, "projected");
    assert.equal(v.income.grossACents, 12 * 175000, "two payslips + ten months like the latest = 14 × base with duodécimos");
    assert.equal(v.deductions.vat.find((x) => x.sector === "vat_ginasio")?.rawCents, 224);
    assert.ok(v.estimate, v.estimateMissing ?? "no estimate");
    assert.equal(v.estimate.withheldYearCents, 12 * 12000);
    assert.ok(v.estimate.low <= v.estimate.mid && v.estimate.mid <= v.estimate.high);
    assert.equal(v.estimate.window.from, `${y + 1}-05-01`);
    assert.ok(v.gains.dormant, "no trades: gains are dormant");
  });
}
