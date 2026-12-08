"use client";

import Link from "next/link";
import { useActionState } from "react";
import { actionSaveParam } from "@/app/tax/actions";
import { Checkbox } from "@/components/fields";
import type { FormState } from "@/lib/actions-util";
import { cn } from "@/lib/utils";

// Edits one yearly parameter (SPEC §6.1) through setParam as the owner: a number for plain
// values, JSON for the structured ones (brackets, caps, the calendar). Saving a value carried
// from an earlier year creates the row for this year; the earlier year keeps its own.

const LABEL = "mb-1.5 block text-[12.5px] text-muted-foreground";
const HINT = "mt-1 text-[12px] leading-snug text-muted-foreground";

export function ParamForm({ year, paramKey, label, value, numeric, source, verified, carriedFrom }: { year: number; paramKey: string | null; label: string; value: string; numeric: boolean; source: string | null; verified: boolean; carriedFrom: number | null }) {
  const [state, formAction, pending] = useActionState<FormState, FormData>(actionSaveParam, undefined);
  const bad = (f: string) => state?.field === f;
  const rows = Math.min(18, Math.max(3, value.split("\n").length + 1));
  return (
    <form action={formAction} className="space-y-3">
      <input type="hidden" name="year" value={year} />
      {paramKey ? (
        <input type="hidden" name="key" value={paramKey} />
      ) : (
        <div>
          <label htmlFor="pf-key" className={LABEL}>
            Key
          </label>
          <input id="pf-key" name="key" required autoComplete="off" placeholder="long_holding_exclusion" className={cn("ui-input h-8", bad("key") && "border-destructive")} />
        </div>
      )}
      <div>
        <label htmlFor="pf-value" className={LABEL}>
          {paramKey ? `${label} for ${year}` : `Value for ${year}`}
        </label>
        {numeric ? (
          <input id="pf-value" name="value" inputMode="decimal" autoComplete="off" defaultValue={value} className={cn("ui-input h-8 tabular-nums", bad("value") && "border-destructive")} />
        ) : (
          <textarea id="pf-value" name="value" rows={rows} spellCheck={false} defaultValue={value} className={cn("ui-input resize-none font-mono text-[12.5px] leading-[18px] [field-sizing:content]", bad("value") && "border-destructive")} />
        )}
        {carriedFrom != null && <p className={HINT}>{`In force from ${carriedFrom}; saving writes it for ${year}.`}</p>}
      </div>
      <div className="grid grid-cols-[minmax(0,1fr)] gap-3 sm:grid-cols-[minmax(0,1fr)_auto] sm:items-end">
        <div>
          <label htmlFor="pf-source" className={LABEL}>
            Source
          </label>
          <input id="pf-source" name="source" autoComplete="off" defaultValue={source ?? ""} placeholder="Portaria, OE, Portal das Finanças…" className="ui-input h-8" />
        </div>
        <Checkbox name="verified" defaultChecked={verified} className="h-8">
          Verified
        </Checkbox>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <button type="submit" className="ui-btn-primary" disabled={pending}>
          {pending ? "Saving…" : "Save value"}
        </button>
        <Link href={`/tax/params?year=${year}`} className="ui-btn" scroll={false}>
          Cancel
        </Link>
        {state?.error && <span className="text-[12.5px] text-tone-red">{state.error}</span>}
      </div>
    </form>
  );
}
