"use client";

import Link from "next/link";
import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { actionSaveGoal, type GoalFormInput } from "@/app/plans/actions";
import { DateField, Select } from "@/components/fields";
import { IconClose, IconPlus } from "@/components/icons";
import { ERR, LABEL } from "@/components/plans/meta";
import { GOAL_KIND, GOAL_STATUS } from "@/lib/style";

// The goal editor (every field of upsertGoal, lines included), in the ?goal= drawer. A new
// goal opens its own drawer once saved, so money can move into it straight away.

export function GoalForm({ goalId, initial, closeHref }: { goalId: number | null; initial: GoalFormInput; closeHref: string }) {
  const router = useRouter();
  const [f, setF] = useState<GoalFormInput>(initial);
  const [error, setError] = useState<{ msg: string; field?: string } | null>(null);
  const [saved, setSaved] = useState(false);
  const [pending, start] = useTransition();
  const put = (k: Exclude<keyof GoalFormInput, "lines">) => (v: string) => {
    setF({ ...f, [k]: v });
    setSaved(false);
  };
  const set = (k: Exclude<keyof GoalFormInput, "lines">) => (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => put(k)(e.target.value);
  const setLine = (i: number, k: "label" | "planned", value: string) => {
    setF({ ...f, lines: f.lines.map((l, j) => (j === i ? { ...l, [k]: value } : l)) });
    setSaved(false);
  };
  const bad = (k: string) => (error?.field === k ? true : undefined);
  const fieldError = (k: string) => error?.field === k && <p className={ERR}>{error.msg}</p>;

  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    start(async () => {
      const r = await actionSaveGoal(goalId, f);
      if (!r.ok) return setError({ msg: r.error, field: r.field });
      setError(null);
      if (!goalId) router.push(`/plans?goal=${r.id}`, { scroll: false });
      else setSaved(true);
    });
  };

  return (
    <form onSubmit={submit} className="space-y-3">
      <div>
        <label htmlFor="gf-name" className={LABEL}>
          Name
        </label>
        <input id="gf-name" autoComplete="off" value={f.name} onChange={set("name")} aria-invalid={bad("name")} placeholder="Winter trip, new lens" className="ui-input h-8" />
        {fieldError("name")}
      </div>

      <div className="grid grid-cols-2 gap-3">
        <div className="min-w-0">
          <label htmlFor="gf-kind" className={LABEL}>
            Kind
          </label>
          <Select id="gf-kind" value={f.kind} onChange={put("kind")} options={Object.entries(GOAL_KIND).map(([k, label]) => ({ value: k, label }))} className="w-full" />
        </div>
        <div className="min-w-0">
          <label htmlFor="gf-priority" className={LABEL}>
            Priority (1 = first)
          </label>
          <input id="gf-priority" inputMode="numeric" autoComplete="off" value={f.priority} onChange={set("priority")} aria-invalid={bad("priority")} className="ui-input h-8 tabular-nums" />
          {fieldError("priority")}
        </div>
      </div>

      <div className="grid grid-cols-2 gap-3">
        <div className="min-w-0">
          <label htmlFor="gf-target" className={LABEL}>
            Target
          </label>
          <input id="gf-target" inputMode="decimal" autoComplete="off" value={f.target} onChange={set("target")} aria-invalid={bad("target")} placeholder="1.200" className="ui-input h-8 tabular-nums" />
          {fieldError("target")}
        </div>
        <div className="min-w-0">
          <label htmlFor="gf-date" className={LABEL}>
            By (optional)
          </label>
          <DateField id="gf-date" value={f.date} onChange={put("date")} invalid={bad("date")} clearable />
          {fieldError("date")}
        </div>
      </div>

      {goalId && (
        <div>
          <label htmlFor="gf-status" className={LABEL}>
            Status
          </label>
          <Select id="gf-status" value={f.status} onChange={put("status")} options={Object.entries(GOAL_STATUS).map(([k, s]) => ({ value: k, label: s.label.charAt(0).toUpperCase() + s.label.slice(1) }))} className="w-full" />
        </div>
      )}

      <div>
        <label htmlFor="gf-note" className={LABEL}>
          Vault note (optional)
        </label>
        <input id="gf-note" autoComplete="off" value={f.vaultNote} onChange={set("vaultNote")} placeholder="trips/winter-trip" className="ui-input h-8" />
      </div>

      <div>
        <span className={LABEL}>Lines (optional: what the money is for)</span>
        <div className="space-y-2">
          {f.lines.map((l, i) => (
            <div key={i}>
              <div className="flex items-center gap-2">
                <input aria-label={`Line ${i + 1} label`} value={l.label} onChange={(e) => setLine(i, "label", e.target.value)} aria-invalid={bad(`line${i}`)} placeholder="Flights" className="ui-input h-8 min-w-0 flex-1" />
                <input aria-label={`Line ${i + 1} planned`} inputMode="decimal" value={l.planned} onChange={(e) => setLine(i, "planned", e.target.value)} aria-invalid={bad(`line${i}`)} placeholder="300" className="ui-input h-8 w-28 shrink-0 tabular-nums" />
                <button type="button" aria-label="Remove line" data-tip="Remove line" className="ui-icon-btn shrink-0" onClick={() => setF({ ...f, lines: f.lines.filter((_, j) => j !== i) })}>
                  <IconClose className="size-4" />
                </button>
              </div>
              {fieldError(`line${i}`)}
            </div>
          ))}
          <button type="button" className="ui-btn" onClick={() => setF({ ...f, lines: [...f.lines, { label: "", planned: "" }] })}>
            <IconPlus className="size-3.5" />
            Add a line
          </button>
        </div>
      </div>

      {error && !error.field && <p className={ERR}>{error.msg}</p>}
      <div className="flex items-center justify-end gap-2 pt-1">
        {saved && <span className="mr-auto text-[12.5px] text-tone-green">Saved</span>}
        <Link href={closeHref} scroll={false} className="ui-btn">
          {goalId ? "Close" : "Cancel"}
        </Link>
        <button type="submit" className="ui-btn-primary" disabled={pending}>
          {pending ? "Saving…" : goalId ? "Save changes" : "Add goal"}
        </button>
      </div>
    </form>
  );
}
