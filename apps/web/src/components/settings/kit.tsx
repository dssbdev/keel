"use client";

import { useState, useTransition } from "react";
import type { SettingsResult } from "@/app/settings/actions";
import { Checkbox } from "@/components/fields";
import { IconCheck } from "@/components/icons";

// Shared by the Settings page's client islands: one save hook, the save row, field label and
// hint classes, a labelled checkbox. Each form saves through one server action; the page
// re-renders from the database and "Saved" shows until the next edit. Select, Check and a
// day picked on the calendar fire no change event for the form's onChange, so their setters
// go through `edit`, which clears "Saved" too.

export const LABEL = "mb-1.5 block text-[12.5px] text-muted-foreground";
export const HINT = "mt-1 text-[12px] leading-snug text-muted-foreground";

/** Cents as a form value ("1450.00"); parseMoney reads it back. Empty for null. */
export const toInput = (cents: number | null | undefined) => (cents == null ? "" : (cents / 100).toFixed(2));

export function useSave() {
  const [pending, start] = useTransition();
  const [error, setError] = useState<{ text: string; field?: string } | null>(null);
  const [saved, setSaved] = useState(false);
  const run = (fn: () => Promise<SettingsResult>, after?: () => void) =>
    start(async () => {
      const r = await fn();
      if (!r.ok) {
        setSaved(false);
        return setError({ text: r.error, field: r.field });
      }
      setError(null);
      setSaved(true);
      after?.();
    });
  const edit =
    <T,>(set: (v: T) => void) =>
    (v: T) => {
      setSaved(false);
      set(v);
    };
  return { pending, error, saved, run, edit, touch: () => setSaved(false), bad: (f: string) => error?.field === f };
}

export function SaveRow({ pending, saved, error, disabled, label = "Save", children }: { pending: boolean; saved: boolean; error: { text: string } | null; disabled?: boolean; label?: string; children?: React.ReactNode }) {
  return (
    <div className="flex flex-wrap items-center gap-2">
      <button type="submit" className="ui-btn-primary" disabled={pending || disabled}>
        {pending ? "Saving…" : label}
      </button>
      {children}
      {saved && !error && (
        <span className="inline-flex items-center gap-1 text-[12.5px] text-muted-foreground">
          <IconCheck className="size-3.5" />
          Saved
        </span>
      )}
      {error && <span className="text-[12.5px] text-tone-red">{error.text}</span>}
    </div>
  );
}

/** A drawn checkbox (components/fields) with its label on the right. */
export function Check({ id, checked, onChange, children, className }: { id: string; checked: boolean; onChange: (v: boolean) => void; children: React.ReactNode; className?: string }) {
  return (
    <Checkbox id={id} checked={checked} onChange={onChange} className={className}>
      <span>{children}</span>
    </Checkbox>
  );
}

/** Label above a control, with an optional hint below. */
export function Field({ id, label, hint, className, children }: { id: string; label: React.ReactNode; hint?: React.ReactNode; className?: string; children: React.ReactNode }) {
  return (
    <div className={className}>
      <label htmlFor={id} className={LABEL}>
        {label}
      </label>
      {children}
      {hint && <p className={HINT}>{hint}</p>}
    </div>
  );
}

/** The red border on the field a refusal named. */
export const errCls = (on: boolean) => (on ? "border-destructive" : undefined);
