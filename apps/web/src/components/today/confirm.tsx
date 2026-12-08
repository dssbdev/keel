"use client";

import { useState, useTransition } from "react";
import { actionConfirmExpected, actionSkipExpected } from "@/app/today/actions";
import { IconCheck } from "@/components/icons";
import { cn } from "@/lib/utils";

// Confirming an expected entry (SPEC §3.6): a bill's "Mark paid" posts the expected amount;
// with `edit`, the amount that actually arrived or left is typed over the expected one (income
// always; bills in the close flow). `brand` makes it the view's one gold button.

const plain = (cents: number) => (cents / 100).toFixed(2);

export function ConfirmControl({ txnId, cents, income = false, edit = income, brand = false, skip = false, label, className }: { txnId: number; cents: number; income?: boolean; edit?: boolean; brand?: boolean; skip?: boolean; label?: string; className?: string }) {
  const [amount, setAmount] = useState(plain(cents));
  const [pending, start] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const run = (fn: () => Promise<{ ok: boolean; error?: string }>) =>
    start(async () => {
      const r = await fn();
      setError(r.ok ? null : (r.error ?? null));
    });
  const confirm = () => run(() => actionConfirmExpected(txnId, edit ? amount : undefined));
  return (
    <div className={cn("flex flex-wrap items-center gap-2", className)}>
      {edit && (
        <input
          aria-label={income ? "Amount that arrived" : "Amount paid"}
          data-tip={income ? "The amount that arrived" : "The amount paid"}
          inputMode="decimal"
          autoComplete="off"
          value={amount}
          onChange={(e) => setAmount(e.target.value)}
          onKeyDown={(e) => e.key === "Enter" && confirm()}
          className="ui-input h-8 w-[6.5rem] text-right tabular-nums"
        />
      )}
      <button type="button" disabled={pending} onClick={confirm} className={cn(brand ? "ui-btn-brand" : "ui-btn", pending && "opacity-60")}>
        <IconCheck className="size-3.5" />
        {pending ? "Saving…" : (label ?? (income ? "Confirm" : "Mark paid"))}
      </button>
      {skip && (
        <button type="button" disabled={pending} onClick={() => run(() => actionSkipExpected(txnId))} data-tip="It didn't happen this time: the entry is voided as skipped" className="ui-btn">
          Skip
        </button>
      )}
      {error && <p className="w-full text-[12.5px] text-tone-red">{error}</p>}
    </div>
  );
}
