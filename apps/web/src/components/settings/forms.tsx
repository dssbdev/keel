"use client";

import { useState, useTransition } from "react";
import { actionAddDaysOff, actionRemoveDaysOff, actionSaveClaudeAccounts, actionSaveGuardrails, actionSaveHolidays, actionSavePeriod, actionSaveProjection, actionSaveTax, actionSaveWishWait, actionSaveYou, actionSetupDone } from "@/app/settings/actions";
import { DateField, Select } from "@/components/fields";
import { IconCheck, IconClose, IconPlus } from "@/components/icons";
import { cn } from "@/lib/utils";
import { Check, errCls, Field, SaveRow, toInput, useSave } from "./kit";

const PAYDAYS = [{ value: "last_working_day", label: "The last working day" }, ...Array.from({ length: 31 }, (_, i) => ({ value: String(i + 1), label: `Day ${i + 1}` }))];

// Settings' plain forms: setup done, the calendar, the period and payday, guardrails, the
// wishlist wait, tax, the projection rates, the owner and the Claude account labels.

// ── setup ───────────────────────────────────────────────────────────────────
export function SetupDone({ done, open }: { done: boolean; open: number }) {
  const { pending, error, run } = useSave();
  return (
    <div className="flex flex-wrap items-center gap-2">
      {done ? (
        <button type="button" className="ui-btn" disabled={pending} onClick={() => run(() => actionSetupDone(false))} data-tip="Today shows the setup hero again">
          Mark as not done
        </button>
      ) : (
        <button type="button" className="ui-btn-primary" disabled={pending} onClick={() => run(() => actionSetupDone(true))} data-tip={open ? `${open} ${open === 1 ? "step has" : "steps have"} no data yet; you can finish them later` : undefined}>
          <IconCheck className="size-3.5" />
          {pending ? "Saving…" : "Mark setup done"}
        </button>
      )}
      {error && <span className="text-[12.5px] text-tone-red">{error.text}</span>}
    </div>
  );
}

// ── calendar ────────────────────────────────────────────────────────────────
/** `municipalDay`: the config's local holiday; without one only Carnaval is offered. */
export function HolidayForm({ carnaval, municipal, carnavalDay, municipalDay }: { carnaval: boolean; municipal: boolean; carnavalDay: string | null; municipalDay: { name: string; day: string } | null }) {
  const [c, setC] = useState(carnaval);
  const [f, setF] = useState(municipal);
  const { pending, error, saved, run, edit } = useSave();
  return (
    <form
      className="space-y-3"
      onSubmit={(e) => {
        e.preventDefault();
        run(() => actionSaveHolidays({ carnaval: c, municipal: f }));
      }}
    >
      <div className="flex flex-col gap-2">
        <Check id="hol-carnaval" checked={c} onChange={edit(setC)}>
          Carnaval{carnavalDay ? ` (${carnavalDay} this year)` : ""}
        </Check>
        {municipalDay && (
          <Check id="hol-municipal" checked={f} onChange={edit(setF)}>
            {municipalDay.name} ({municipalDay.day})
          </Check>
        )}
      </div>
      <SaveRow pending={pending} saved={saved} error={error} disabled={c === carnaval && f === municipal} />
    </form>
  );
}

export function DaysOffForm({ today }: { today: string }) {
  const [from, setFrom] = useState(today);
  const [to, setTo] = useState("");
  const [kind, setKind] = useState("vacation");
  const [note, setNote] = useState("");
  const { pending, error, saved, run, bad, edit, touch } = useSave();
  return (
    <form
      className="flex flex-wrap items-end gap-2"
      onChange={touch}
      onSubmit={(e) => {
        e.preventDefault();
        run(
          () => actionAddDaysOff({ from, to, kind, note }),
          () => {
            setTo("");
            setNote("");
          },
        );
      }}
    >
      <Field id="off-from" label="From" className="w-36">
        <DateField id="off-from" value={from} onChange={edit(setFrom)} invalid={bad("from")} inputClassName={errCls(bad("from"))} />
      </Field>
      <Field id="off-to" label="To (optional)" className="w-36">
        <DateField id="off-to" value={to} min={from} onChange={edit(setTo)} clearable invalid={bad("to")} inputClassName={errCls(bad("to"))} />
      </Field>
      <Field id="off-kind" label="Kind" className="w-32">
        <Select id="off-kind" value={kind} onChange={edit(setKind)} options={[{ value: "vacation", label: "Vacation" }, { value: "sick", label: "Sick" }, { value: "other", label: "Other" }]} className="w-full" />
      </Field>
      <Field id="off-note" label="Note" className="min-w-[8rem] flex-1">
        <input id="off-note" className="ui-input h-8" value={note} onChange={(e) => setNote(e.target.value)} placeholder="A week away" />
      </Field>
      <SaveRow pending={pending} saved={saved} error={error} label="Add days off" />
    </form>
  );
}

export function RemoveDaysOff({ dates, label }: { dates: string[]; label: string }) {
  const [pending, start] = useTransition();
  const [err, setErr] = useState<string | null>(null);
  return (
    <>
      <button
        type="button"
        className="ui-icon-btn size-7"
        aria-label={`Remove the days off: ${label}`}
        data-tip={err ?? "Remove"}
        disabled={pending}
        onClick={() =>
          start(async () => {
            const r = await actionRemoveDaysOff(dates);
            if (!r.ok) setErr(r.error);
          })
        }
      >
        <IconClose className="size-3.5" />
      </button>
      {err && <span className="text-[12px] text-tone-red">{err}</span>}
    </>
  );
}

// ── period and payday ───────────────────────────────────────────────────────
export function PeriodForm({ periodMode, paydayDay }: { periodMode: "payday" | "calendar"; paydayDay: string }) {
  const [mode, setMode] = useState(periodMode);
  const [day, setDay] = useState(paydayDay);
  const { pending, error, saved, run, bad, edit } = useSave();
  return (
    <form
      className="space-y-3"
      onSubmit={(e) => {
        e.preventDefault();
        run(() => actionSavePeriod({ periodMode: mode, paydayDay: day }));
      }}
    >
      <div className="grid gap-3 sm:grid-cols-2">
        <Field id="period-mode" label="A period runs">
          <Select id="period-mode" value={mode} onChange={edit((v) => setMode(v as "payday" | "calendar"))} options={[{ value: "payday", label: "From payday to the next payday" }, { value: "calendar", label: "From the 1st to the end of the month" }]} invalid={bad("periodMode")} className="w-full" />
        </Field>
        <Field id="period-payday" label="Payday" hint="On a weekend or a holiday it moves to the working day before.">
          <Select id="period-payday" value={day} onChange={edit(setDay)} options={PAYDAYS} invalid={bad("paydayDay")} className="w-full" />
        </Field>
      </div>
      <SaveRow pending={pending} saved={saved} error={error} disabled={mode === periodMode && day === paydayDay} />
    </form>
  );
}

// ── guardrails ──────────────────────────────────────────────────────────────
export function GuardrailsForm({ maxOutstandingPeriods, maxMonths, oneOpen }: { maxOutstandingPeriods: number; maxMonths: number; oneOpen: boolean }) {
  const [periods, setPeriods] = useState(String(maxOutstandingPeriods));
  const [months, setMonths] = useState(String(maxMonths));
  const [one, setOne] = useState(oneOpen);
  const { pending, error, saved, run, bad, edit, touch } = useSave();
  return (
    <form
      className="space-y-3"
      onChange={touch}
      onSubmit={(e) => {
        e.preventDefault();
        run(() => actionSaveGuardrails({ maxOutstandingPeriods: Number(periods), maxMonths: Number(months), oneOpen: one }));
      }}
    >
      <div className="grid gap-3 sm:grid-cols-2">
        <Field id="g-periods" label="Most owed, in periods of the bucket's plan">
          <input id="g-periods" inputMode="numeric" className={cn("ui-input h-8 tabular-nums", errCls(bad("maxOutstandingPeriods")))} value={periods} onChange={(e) => setPeriods(e.target.value)} />
        </Field>
        <Field id="g-months" label="Longest repayment, in months">
          <input id="g-months" inputMode="numeric" className={cn("ui-input h-8 tabular-nums", errCls(bad("maxMonths")))} value={months} onChange={(e) => setMonths(e.target.value)} />
        </Field>
      </div>
      <Check id="g-one" checked={one} onChange={edit(setOne)}>
        Only one advance open at a time
      </Check>
      <SaveRow pending={pending} saved={saved} error={error} />
    </form>
  );
}

// ── wishlist ────────────────────────────────────────────────────────────────
export function WishWaitForm({ thresholdCents, shortDays, longDays }: { thresholdCents: number; shortDays: number; longDays: number }) {
  const [threshold, setThreshold] = useState(toInput(thresholdCents));
  const [short, setShort] = useState(String(shortDays));
  const [long, setLong] = useState(String(longDays));
  const { pending, error, saved, run, bad, touch } = useSave();
  return (
    <form
      className="space-y-3"
      onChange={touch}
      onSubmit={(e) => {
        e.preventDefault();
        run(() => actionSaveWishWait({ threshold, shortDays: Number(short), longDays: Number(long) }));
      }}
    >
      <div className="grid gap-3 sm:grid-cols-3">
        <Field id="w-threshold" label="Long wait from">
          <input id="w-threshold" inputMode="decimal" className={cn("ui-input h-8 tabular-nums", errCls(bad("threshold")))} value={threshold} onChange={(e) => setThreshold(e.target.value)} />
        </Field>
        <Field id="w-short" label="Days under it">
          <input id="w-short" inputMode="numeric" className={cn("ui-input h-8 tabular-nums", errCls(bad("shortDays")))} value={short} onChange={(e) => setShort(e.target.value)} />
        </Field>
        <Field id="w-long" label="Days from it">
          <input id="w-long" inputMode="numeric" className={cn("ui-input h-8 tabular-nums", errCls(bad("longDays")))} value={long} onChange={(e) => setLong(e.target.value)} />
        </Field>
      </div>
      <SaveRow pending={pending} saved={saved} error={error} />
    </form>
  );
}

// ── tax ─────────────────────────────────────────────────────────────────────
export type TaxValues = { firstIncomeYear: number | null; benefitYearOverride: number | null; appliedInWithholding: boolean; birthYear: number | null; longHoldingExclusion: boolean; grossBaseCents: number | null; reservePct: number };

export function TaxForm({ v }: { v: TaxValues }) {
  const [first, setFirst] = useState(v.firstIncomeYear ? String(v.firstIncomeYear) : "");
  const [override, setOverride] = useState(v.benefitYearOverride ? String(v.benefitYearOverride) : "");
  const [applied, setApplied] = useState(v.appliedInWithholding);
  const [birth, setBirth] = useState(v.birthYear ? String(v.birthYear) : "");
  const [longHold, setLongHold] = useState(v.longHoldingExclusion);
  const [gross, setGross] = useState(toInput(v.grossBaseCents));
  const [reserve, setReserve] = useState(String(v.reservePct));
  const { pending, error, saved, run, bad, edit, touch } = useSave();
  return (
    <form
      className="space-y-3"
      onChange={touch}
      onSubmit={(e) => {
        e.preventDefault();
        run(() => actionSaveTax({ firstIncomeYear: first, benefitYearOverride: override, appliedInWithholding: applied, birthYear: birth, longHoldingExclusion: longHold, grossBase: gross, reservePct: Number(reserve) }));
      }}
    >
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
        <Field id="t-first" label="First year with income" hint="IRS Jovem counts its years from here">
          <input id="t-first" inputMode="numeric" className={cn("ui-input h-8 tabular-nums", errCls(bad("firstIncomeYear")))} value={first} onChange={(e) => setFirst(e.target.value)} placeholder="2023" />
        </Field>
        <Field id="t-override" label="Benefit year (override)" hint="From the assessment, when it differs">
          <input id="t-override" inputMode="numeric" className={cn("ui-input h-8 tabular-nums", errCls(bad("benefitYearOverride")))} value={override} onChange={(e) => setOverride(e.target.value)} placeholder="empty" />
        </Field>
        <Field id="t-birth" label="Birth year" hint="For the year you turn 36">
          <input id="t-birth" inputMode="numeric" className={cn("ui-input h-8 tabular-nums", errCls(bad("birthYear")))} value={birth} onChange={(e) => setBirth(e.target.value)} />
        </Field>
        <Field id="t-gross" label="Monthly gross base" hint="Used when there are no payslips">
          <input id="t-gross" inputMode="decimal" className={cn("ui-input h-8 tabular-nums", errCls(bad("grossBase")))} value={gross} onChange={(e) => setGross(e.target.value)} placeholder="empty" />
        </Field>
        <Field id="t-reserve" label="Category B reserve (%)" hint="Of each freelance income, to the Tax reserve goal">
          <input id="t-reserve" inputMode="numeric" className={cn("ui-input h-8 tabular-nums", errCls(bad("reservePct")))} value={reserve} onChange={(e) => setReserve(e.target.value)} />
        </Field>
      </div>
      <div className="flex flex-col gap-2">
        <Check id="t-applied" checked={applied} onChange={edit(setApplied)}>
          IRS Jovem is already applied in the monthly withholding
        </Check>
        <Check id="t-long" checked={longHold} onChange={edit(setLongHold)}>
          Long-holding exclusion on gains
        </Check>
      </div>
      <SaveRow pending={pending} saved={saved} error={error} />
    </form>
  );
}

// ── projection ──────────────────────────────────────────────────────────────
export function ProjectionForm({ rates }: { rates: number[] }) {
  const [vals, setVals] = useState(rates.map(String));
  const { pending, error, saved, run, bad, touch } = useSave();
  const names = ["Low", "Middle", "High"];
  return (
    <form
      className="space-y-3"
      onChange={touch}
      onSubmit={(e) => {
        e.preventDefault();
        run(() => actionSaveProjection(vals.map((x) => Number(x.replace(",", ".")))));
      }}
    >
      <div className="grid grid-cols-3 gap-3">
        {[0, 1, 2].map((i) => (
          <Field key={i} id={`p-rate-${i}`} label={`${names[i]} (% a year)`}>
            <input id={`p-rate-${i}`} inputMode="decimal" className={cn("ui-input h-8 tabular-nums", errCls(bad("projectionRates")))} value={vals[i] ?? ""} onChange={(e) => setVals(vals.map((x, j) => (j === i ? e.target.value : x)))} />
          </Field>
        ))}
      </div>
      <SaveRow pending={pending} saved={saved} error={error} />
    </form>
  );
}

// ── you ─────────────────────────────────────────────────────────────────────
export function YouForm({ ownerName, hoursPerDay }: { ownerName: string; hoursPerDay: number }) {
  const [name, setName] = useState(ownerName);
  const [hours, setHours] = useState(String(hoursPerDay));
  const { pending, error, saved, run, bad, touch } = useSave();
  return (
    <form
      className="space-y-3"
      onChange={touch}
      onSubmit={(e) => {
        e.preventDefault();
        run(() => actionSaveYou({ ownerName: name, hoursPerDay: Number(hours.replace(",", ".")) }));
      }}
    >
      <div className="grid gap-3 sm:grid-cols-2">
        <Field id="you-name" label="Name on Today">
          <input id="you-name" required className={cn("ui-input h-8", errCls(bad("ownerName")))} value={name} onChange={(e) => setName(e.target.value)} />
        </Field>
        <Field id="you-hours" label="Hours in a working day" hint="For the cost of a purchase in work hours">
          <input id="you-hours" inputMode="decimal" className={cn("ui-input h-8 tabular-nums", errCls(bad("hoursPerDay")))} value={hours} onChange={(e) => setHours(e.target.value)} />
        </Field>
      </div>
      <SaveRow pending={pending} saved={saved} error={error} />
    </form>
  );
}

// ── Claude account labels ───────────────────────────────────────────────────
export function ClaudeAccountsForm({ labels }: { labels: string[] }) {
  const [values, setValues] = useState(labels.length ? labels : [""]);
  const { pending, error, saved, run, bad, touch } = useSave();
  return (
    <form
      className="space-y-3"
      onSubmit={(e) => {
        e.preventDefault();
        run(() => actionSaveClaudeAccounts(values));
      }}
    >
      <div className="space-y-1.5">
        {values.map((v, i) => (
          <div key={i} className="flex items-center gap-1.5">
            <input
              aria-label={`Account label ${i + 1}`}
              className={cn("ui-input h-8", errCls(bad("claudeAccounts")))}
              placeholder={i === 0 ? "personal" : "work"}
              value={v}
              onChange={(e) => {
                touch();
                setValues(values.map((x, j) => (j === i ? e.target.value : x)));
              }}
            />
            <button
              type="button"
              className="ui-icon-btn"
              aria-label="Remove"
              data-tip="Remove"
              onClick={() => {
                touch();
                setValues(values.filter((_, j) => j !== i));
              }}
            >
              <IconClose className="size-3.5" />
            </button>
          </div>
        ))}
        {values.length < 4 && (
          <button type="button" className="ui-btn" onClick={() => setValues([...values, ""])}>
            <IconPlus className="size-3.5" />
            Add a label
          </button>
        )}
      </div>
      <SaveRow pending={pending} saved={saved} error={error} />
    </form>
  );
}
