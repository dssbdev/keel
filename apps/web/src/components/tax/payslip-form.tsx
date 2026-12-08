"use client";

import Link from "next/link";
import { useActionState, useState } from "react";
import { actionSaveGrossBase, actionSavePayslip } from "@/app/tax/actions";
import { DateField, MonthField, Select } from "@/components/fields";
import type { FormState } from "@/lib/actions-util";
import { fmtCents, fmtDay } from "@/lib/format";
import { cn } from "@/lib/utils";

// The Tax year's client islands: the add/edit payslip form, and the gross-base field the
// estimate uses before the first payslip. Both save through app/tax/actions.ts (the ledger,
// as the owner) and the page re-renders from the database.

const LABEL = "mb-1.5 block text-[12.5px] text-muted-foreground";
const HINT = "mt-1 text-[12px] leading-snug text-muted-foreground";

export type PayslipDefaults = {
  month: string;
  payDate: string | null;
  grossBaseCents: number;
  duodecimosCents: number;
  mealExemptCents: number;
  mealTaxableCents: number;
  bonusCents: number;
  irsWithheldCents: number;
  ssWithheldCents: number;
  netCents: number;
  txnId: number | null;
  note: string | null;
};

/** Salary transactions the payslip can point at. */
export type SalaryOption = { id: number; date: string; cents: number; payee: string | null };

const amount = (c: number | undefined) => (c ? (c / 100).toFixed(2) : "");

const MONEY_FIELDS: { name: string; label: string; key: keyof PayslipDefaults }[] = [
  { name: "grossBase", label: "Gross base", key: "grossBaseCents" },
  { name: "duodecimos", label: "Duodécimos", key: "duodecimosCents" },
  { name: "mealExempt", label: "Meal card, exempt", key: "mealExemptCents" },
  { name: "mealTaxable", label: "Meal card, taxable", key: "mealTaxableCents" },
  { name: "bonus", label: "Bonus", key: "bonusCents" },
  { name: "irsWithheld", label: "IRS withheld", key: "irsWithheldCents" },
  { name: "ssWithheld", label: "Social Security", key: "ssWithheldCents" },
  { name: "net", label: "Net pay", key: "netCents" },
];

export function PayslipForm({ defaults, editing, salaries, year }: { defaults: Partial<PayslipDefaults> & { month: string }; editing: boolean; salaries: SalaryOption[]; year: number }) {
  const [state, formAction, pending] = useActionState<FormState, FormData>(actionSavePayslip, undefined);
  const [month, setMonth] = useState(defaults.month);
  const bad = (f: string) => state?.field === f;
  const options = salaries.filter((s) => s.date.slice(0, 7) === month || s.id === defaults.txnId);
  return (
    <form action={formAction} className="space-y-4" id="payslip-form">
      <div className="grid grid-cols-[minmax(0,1fr)] gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <div>
          <label htmlFor="ps-month" className={LABEL}>
            Month
          </label>
          <MonthField id="ps-month" name="month" readOnly={editing} value={month} onChange={setMonth} invalid={bad("month")} inputClassName={cn(editing && "bg-muted", bad("month") && "border-destructive")} />
          {editing && <p className={HINT}>To change the month, add a new payslip.</p>}
        </div>
        <div>
          <label htmlFor="ps-paydate" className={LABEL}>
            Pay date
          </label>
          <DateField id="ps-paydate" name="payDate" defaultValue={defaults.payDate ?? ""} clearable invalid={bad("payDate")} inputClassName={cn(bad("payDate") && "border-destructive")} />
        </div>
        {MONEY_FIELDS.map((f) => (
          <div key={f.name}>
            <label htmlFor={`ps-${f.name}`} className={LABEL}>
              {f.label}
            </label>
            <input id={`ps-${f.name}`} name={f.name} inputMode="decimal" autoComplete="off" placeholder="0,00" defaultValue={amount(defaults[f.key] as number | undefined)} className={cn("ui-input h-8 tabular-nums", bad(f.name) && "border-destructive")} />
          </div>
        ))}
        <div className="sm:col-span-2">
          <label htmlFor="ps-txn" className={LABEL}>
            Salary transaction
          </label>
          <Select id="ps-txn" name="txnId" defaultValue={defaults.txnId ? String(defaults.txnId) : ""} key={month} options={[{ value: "", label: options.length ? "Not linked" : "No salary posted that month" }, ...options.map((s) => ({ value: String(s.id), label: s.payee ? `${fmtDay(s.date)} · ${s.payee}` : fmtDay(s.date), meta: fmtCents(s.cents) }))]} className="w-full" />
        </div>
        <div className="sm:col-span-2">
          <label htmlFor="ps-note" className={LABEL}>
            Note
          </label>
          <input id="ps-note" name="note" defaultValue={defaults.note ?? ""} autoComplete="off" className="ui-input h-8" />
        </div>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <button type="submit" className="ui-btn-primary" disabled={pending}>
          {pending ? "Saving…" : editing ? "Save payslip" : "Add payslip"}
        </button>
        {editing && (
          <Link href={`/tax?year=${year}`} className="ui-btn" scroll={false}>
            Cancel
          </Link>
        )}
        {state?.error && <span className="text-[12.5px] text-tone-red">{state.error}</span>}
      </div>
    </form>
  );
}

/** Before any payslip: the monthly gross base, so the estimate can use 14 × base. */
export function GrossBaseForm({ year, cents }: { year: number; cents: number | null }) {
  const [state, formAction, pending] = useActionState<FormState, FormData>(actionSaveGrossBase, undefined);
  return (
    <form action={formAction} className="flex flex-wrap items-end gap-2">
      <input type="hidden" name="year" value={year} />
      <div className="min-w-0 flex-1 basis-40">
        <label htmlFor="gross-base" className={LABEL}>
          Monthly gross base
        </label>
        <input id="gross-base" name="grossBase" inputMode="decimal" autoComplete="off" placeholder="0,00" defaultValue={amount(cents ?? undefined)} className={cn("ui-input h-8 tabular-nums", state?.field === "grossBase" && "border-destructive")} />
      </div>
      <button type="submit" className="ui-btn" disabled={pending}>
        {pending ? "Saving…" : "Use 14 × base"}
      </button>
      {state?.error && <p className="w-full text-[12.5px] text-tone-red">{state.error}</p>}
    </form>
  );
}
