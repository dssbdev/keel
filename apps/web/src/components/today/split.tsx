"use client";

import { useState, useTransition } from "react";
import { tryParseMoney } from "@bt/db/money/parse";
import { actionSplit } from "@/app/today/actions";
import { Dialog } from "@/components/month/dialog";
import { IconCoins } from "@/components/icons";
import { fmtCents } from "@/lib/format";
import { cn } from "@/lib/utils";

// Split (SPEC §8.1 hero rung 4): money that arrived without a split rule waits in "ready to
// assign"; this gives it jobs, one amount per bucket or goal, in one go (all or nothing).

export type SplitTarget = { value: string; label: string; availableCents: number };

export function SplitButton({ readyCents, period, targets, brand = true }: { readyCents: number; period: string; targets: SplitTarget[]; brand?: boolean }) {
  const [open, setOpen] = useState(false);
  const [amounts, setAmounts] = useState<Record<string, string>>({});
  const [pending, start] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const typed = Object.values(amounts).reduce((s, a) => s + Math.max(0, tryParseMoney(a) ?? 0), 0);
  const left = readyCents - typed;
  const close = () => {
    setOpen(false);
    setError(null);
  };
  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    start(async () => {
      const r = await actionSplit(Object.entries(amounts).map(([target, amount]) => ({ target, amount })), period);
      if (!r.ok) return setError(r.error);
      setAmounts({});
      close();
    });
  };
  // "Rest here": the remainder lands on one line in a click.
  const rest = (value: string) => {
    const others = Object.entries(amounts).reduce((s, [k, a]) => s + (k === value ? 0 : Math.max(0, tryParseMoney(a) ?? 0)), 0);
    const r = readyCents - others;
    if (r > 0) setAmounts({ ...amounts, [value]: (r / 100).toFixed(2) });
  };

  return (
    <>
      <button type="button" onClick={() => setOpen(true)} className={brand ? "ui-btn-brand" : "ui-btn-primary"}>
        <IconCoins className="size-3.5" />
        Split
      </button>
      <Dialog open={open} onClose={close} title={`Split ${fmtCents(readyCents)}`} icon={<IconCoins />}>
        <form onSubmit={submit} className="space-y-3">
          <ul className="divide-y rounded-[14px] border">
            {targets.map((t) => (
              <li key={t.value} className="flex items-center gap-3 px-3 py-2">
                <label htmlFor={`split-${t.value}`} className="min-w-0 flex-1">
                  <span className="block truncate text-[13.5px]">{t.label}</span>
                  <span className="block text-[12px] tabular-nums text-muted-foreground">{fmtCents(t.availableCents)} available</span>
                </label>
                <button type="button" onClick={() => rest(t.value)} className="ui-link" data-tip={`Put what's left on ${t.label}`}>
                  Rest
                </button>
                <input id={`split-${t.value}`} inputMode="decimal" autoComplete="off" placeholder="0,00" value={amounts[t.value] ?? ""} onChange={(e) => setAmounts({ ...amounts, [t.value]: e.target.value })} className="ui-input h-8 w-28 text-right tabular-nums" />
              </li>
            ))}
          </ul>
          <p className={cn("text-[12.5px] tabular-nums", left < 0 ? "text-tone-red" : "text-muted-foreground")}>{left < 0 ? `${fmtCents(-left)} more than is ready to assign.` : `${fmtCents(left)} stays ready to assign.`}</p>
          {error && <p className="text-[12.5px] text-tone-red">{error}</p>}
          <div className="flex items-center justify-end gap-2 pt-1">
            <button type="button" className="ui-btn" disabled={pending} onClick={close}>
              Cancel
            </button>
            <button type="submit" className="ui-btn-primary" disabled={pending || typed <= 0 || left < 0}>
              {pending ? "Splitting…" : `Split ${fmtCents(typed)}`}
            </button>
          </div>
        </form>
      </Dialog>
    </>
  );
}
