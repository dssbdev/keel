"use client";

import { useState, useTransition } from "react";
import { tryParseMoney } from "@bt/db/money/parse";
import type { MoveTarget } from "@bt/db/read-month";
import { actionMoveMoney } from "@/app/month/actions";
import { Select } from "@/components/fields";
import { IconTransfer } from "@/components/icons";
import { fmtCents } from "@/lib/format";
import { cn } from "@/lib/utils";
import { Dialog, LABEL } from "./dialog";

// Move money (SPEC §3.5): between buckets and goals, or from ready to assign, inside one
// period. Opened from the Month header, or preset from a link (`?move=flex&amount=4200`, the
// overspent hero's "Move money"): then it opens on its own with the target and amount filled.

export function MoveMoney({ period, targets, preset, disabled }: { period: string; targets: MoveTarget[]; preset?: { to: string; amountCents: number | null } | null; disabled?: string | null }) {
  const firstFrom = (to: string) => [...targets].filter((t) => t.value !== to && t.availableCents > 0).sort((a, b) => (a.value === "unassigned" ? -1 : b.value === "unassigned" ? 1 : b.availableCents - a.availableCents))[0]?.value ?? "unassigned";
  const presetTo = preset && targets.some((t) => t.value === preset.to) ? preset.to : null;
  const [open, setOpen] = useState(!!presetTo && !disabled);
  const [to, setTo] = useState(presetTo ?? targets.find((t) => t.value !== "unassigned")?.value ?? "");
  const [from, setFrom] = useState(firstFrom(presetTo ?? to));
  const [amount, setAmount] = useState(preset?.amountCents ? (preset.amountCents / 100).toFixed(2) : "");
  const [reason, setReason] = useState("");
  const [pending, start] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const src = targets.find((t) => t.value === from);
  const cents = tryParseMoney(amount);
  const tooMuch = src && cents != null && cents > src.availableCents;

  const close = () => {
    setOpen(false);
    setError(null);
  };
  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    start(async () => {
      const r = await actionMoveMoney({ period, from, to, amount, reason });
      if (!r.ok) return setError(r.error);
      setAmount("");
      setReason("");
      close();
    });
  };

  const option = (t: MoveTarget) => ({ value: t.value, label: t.label, meta: fmtCents(t.availableCents) });

  return (
    <>
      <button type="button" onClick={() => setOpen(true)} disabled={!!disabled} data-tip={disabled ?? "Move money between buckets and goals"} className={cn("ui-btn", disabled && "opacity-50")}>
        <IconTransfer className="size-4" />
        Move money
      </button>
      <Dialog open={open} onClose={close} title="Move money" icon={<IconTransfer />}>
        <form onSubmit={submit} className="space-y-3">
          <div className="grid grid-cols-[minmax(0,1fr)] gap-3 sm:grid-cols-2">
            <div>
              <label htmlFor="mm-from" className={LABEL}>
                From
              </label>
              <Select id="mm-from" value={from} onChange={setFrom} options={targets.filter((t) => t.value !== to).map(option)} className="w-full" />
            </div>
            <div>
              <label htmlFor="mm-to" className={LABEL}>
                To
              </label>
              <Select
                id="mm-to"
                value={to}
                onChange={(v) => {
                  setTo(v);
                  if (v === from) setFrom(firstFrom(v));
                }}
                options={targets.filter((t) => t.value !== "unassigned").map(option)}
                className="w-full"
              />
            </div>
          </div>
          <div>
            <label htmlFor="mm-amount" className={LABEL}>
              Amount
            </label>
            <input id="mm-amount" autoFocus inputMode="decimal" autoComplete="off" placeholder="40,00" value={amount} onChange={(e) => setAmount(e.target.value)} className="ui-input h-11 text-[20px] tabular-nums" />
            {tooMuch && src && <p className="mt-1 text-[12.5px] text-tone-red">{src.label} has {fmtCents(src.availableCents)} available.</p>}
          </div>
          <div>
            <label htmlFor="mm-reason" className={LABEL}>
              Why (optional)
            </label>
            <input id="mm-reason" autoComplete="off" placeholder="Dinner out ran over" value={reason} onChange={(e) => setReason(e.target.value)} className="ui-input h-8" />
          </div>
          {error && <p className="text-[12.5px] text-tone-red">{error}</p>}
          <div className="flex items-center justify-end gap-2 pt-1">
            <button type="button" className="ui-btn" disabled={pending} onClick={close}>
              Cancel
            </button>
            <button type="submit" className="ui-btn-primary" disabled={pending || !cents || cents <= 0 || !!tooMuch}>
              {pending ? "Moving…" : cents && cents > 0 ? `Move ${fmtCents(cents)}` : "Move"}
            </button>
          </div>
        </form>
      </Dialog>
    </>
  );
}
