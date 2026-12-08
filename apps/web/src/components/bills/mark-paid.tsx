"use client";

import { useState, useTransition } from "react";
import { tryParseMoney } from "@bt/db/money/parse";
import { actionMarkPaid } from "@/app/bills/actions";
import { DateField } from "@/components/fields";
import { IconCheck } from "@/components/icons";
import { Dialog } from "@/components/plans/dialog";
import { centsInput, ERR, LABEL } from "@/components/plans/meta";
import { fmtCents, fmtDate } from "@/lib/format";
import { cn } from "@/lib/utils";

// Mark paid (SPEC §3.10): confirms a bill's expected entry. The amount is editable (a price
// that left the bill's band marks it "price changed"); the date defaults to the due date once
// it has passed, else today. `brand` makes it the view's one gold button. Reusable on Today.

export function MarkPaid({ txnId, cents, name, due, today, brand = false, className }: { txnId: number; cents: number; name: string; due: string; today: string; brand?: boolean; className?: string }) {
  const [open, setOpen] = useState(false);
  const [amount, setAmount] = useState(centsInput(cents));
  const [date, setDate] = useState(due <= today ? due : today);
  const [error, setError] = useState<{ msg: string; field?: string } | null>(null);
  const [pending, start] = useTransition();

  const show = () => {
    setAmount(centsInput(cents));
    setDate(due <= today ? due : today);
    setError(null);
    setOpen(true);
  };
  const close = () => setOpen(false);
  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    start(async () => {
      const r = await actionMarkPaid(txnId, amount, date);
      if (!r.ok) return setError({ msg: r.error, field: r.field });
      setOpen(false);
    });
  };
  const typed = tryParseMoney(amount.trim());
  const diff = typed != null && typed > 0 ? typed - cents : 0;

  return (
    <>
      <button type="button" className={cn(brand ? "ui-btn-brand" : "ui-btn", className)} onClick={show}>
        Mark paid
      </button>
      {open && (
        <Dialog title={`Mark ${name} paid`} icon={<IconCheck />} onClose={close}>
          <form onSubmit={submit} className="space-y-3">
            <p className="ui-note">
              Expected {fmtCents(cents)} on {fmtDate(due)}
              {diff !== 0 ? `; this is ${fmtCents(Math.abs(diff))} ${diff > 0 ? "more" : "less"}.` : "."}
            </p>
            <div className="grid grid-cols-2 gap-3">
              <div className="min-w-0">
                <label htmlFor={`mp-amount-${txnId}`} className={LABEL}>
                  Amount paid
                </label>
                <input id={`mp-amount-${txnId}`} autoFocus inputMode="decimal" autoComplete="off" value={amount} onChange={(e) => setAmount(e.target.value)} aria-invalid={error?.field === "amount" || undefined} className="ui-input h-8 tabular-nums" />
              </div>
              <div className="min-w-0">
                <label htmlFor={`mp-date-${txnId}`} className={LABEL}>
                  Paid on
                </label>
                <DateField id={`mp-date-${txnId}`} value={date} onChange={setDate} invalid={error?.field === "date"} />
              </div>
            </div>
            {error && <p className={ERR}>{error.msg}</p>}
            <div className="flex justify-end gap-2 pt-1">
              <button type="button" className="ui-btn" disabled={pending} onClick={close}>
                Cancel
              </button>
              <button type="submit" className="ui-btn-primary" disabled={pending}>
                {pending ? "Saving…" : "Confirm paid"}
              </button>
            </div>
          </form>
        </Dialog>
      )}
    </>
  );
}
