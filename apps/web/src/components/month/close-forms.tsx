"use client";

import { useState, useTransition } from "react";
import { actionClosePeriod, actionReopenPeriod, actionSetBalance } from "@/app/month/actions";
import { WalletMark } from "@/components/avatar";
import { IconCheck, IconUndo } from "@/components/icons";
import { fmtCents } from "@/lib/format";
import { WALLET_KIND } from "@/lib/style";
import { cn } from "@/lib/utils";

// The Close flow's writes (SPEC §3.18): a wallet's real balance, the close itself (with the
// optional note) and the app-only reopen.

type Done = { ok: boolean; text: string } | null;

function Result({ r }: { r: Done }) {
  return r ? <p className={cn("w-full text-[12.5px]", r.ok ? "text-muted-foreground" : "text-tone-red")}>{r.text}</p> : null;
}

/** Step 1: one wallet. The real balance on `date`; the difference becomes an adjustment. */
export function BalanceRow({ walletId, name, kind, recordedCents, date, locked }: { walletId: number; name: string; kind: string; recordedCents: number; date: string; locked: boolean }) {
  const [amount, setAmount] = useState("");
  const [pending, start] = useTransition();
  const [r, setR] = useState<Done>(null);
  const check = () =>
    start(async () => {
      const x = await actionSetBalance(walletId, date, amount);
      setR(x.ok ? { ok: true, text: x.message ?? "Saved." } : { ok: false, text: x.error });
      if (x.ok) setAmount("");
    });
  return (
    <li className="flex flex-wrap items-center gap-x-3 gap-y-2 px-5 py-3">
      <WalletMark name={name} kind={kind} />
      <span className="min-w-0 flex-1 basis-40">
        <span className="block truncate text-[14px]">{name}</span>
        <span className="block truncate text-[12.5px] text-muted-foreground">
          {WALLET_KIND[kind as keyof typeof WALLET_KIND]?.label ?? kind} · recorded <span className="tabular-nums">{fmtCents(recordedCents)}</span>
        </span>
      </span>
      {!locked && (
        <span className="flex items-center gap-2">
          <input aria-label={`Real balance of ${name}`} inputMode="decimal" autoComplete="off" placeholder={(recordedCents / 100).toFixed(2)} value={amount} onChange={(e) => setAmount(e.target.value)} onKeyDown={(e) => e.key === "Enter" && amount.trim() && check()} className="ui-input h-8 w-28 text-right tabular-nums" />
          <button type="button" className="ui-btn" disabled={pending || !amount.trim()} onClick={check}>
            {pending ? "Checking…" : "Check"}
          </button>
        </span>
      )}
      <Result r={r} />
    </li>
  );
}

/** Step 7: the note and the Close button (the flow's one gold button). */
export function CloseForm({ periodKey, name, early }: { periodKey: string; name: string; early: string | null }) {
  const [note, setNote] = useState("");
  const [pending, start] = useTransition();
  const [r, setR] = useState<Done>(null);
  const close = () =>
    start(async () => {
      const x = await actionClosePeriod(periodKey, note);
      setR(x.ok ? { ok: true, text: x.message ?? "Closed." } : { ok: false, text: x.error });
    });
  return (
    <div className="mt-4 space-y-3">
      <label htmlFor="close-note" className="block text-[12.5px] text-muted-foreground">
        A note for the month (optional)
      </label>
      <textarea id="close-note" rows={3} value={note} onChange={(e) => setNote(e.target.value)} className="ui-input min-h-20 resize-none leading-relaxed [field-sizing:content]" />
      {early && <p className="text-[12.5px] text-tone-amber">{early}</p>}
      <div className="flex flex-wrap items-center gap-2">
        <button type="button" className="ui-btn-brand" disabled={pending} onClick={close}>
          <IconCheck className="size-3.5" />
          {pending ? "Closing…" : `Close ${name}`}
        </button>
        <Result r={r} />
      </div>
    </div>
  );
}

/** App-only: reopening voids the close's sweeps and rollovers and unlocks the period. Two clicks. */
export function ReopenButton({ periodKey, name }: { periodKey: string; name: string }) {
  const [sure, setSure] = useState(false);
  const [pending, start] = useTransition();
  const [r, setR] = useState<Done>(null);
  const reopen = () =>
    start(async () => {
      const x = await actionReopenPeriod(periodKey);
      setR(x.ok ? { ok: true, text: x.message ?? "Reopened." } : { ok: false, text: x.error });
      setSure(false);
    });
  return (
    <span className="flex flex-wrap items-center gap-2">
      {sure ? (
        <>
          <span className="text-[12.5px]">Undo the close&rsquo;s sweeps and unlock {name}?</span>
          <button type="button" className="ui-btn" disabled={pending} onClick={() => setSure(false)}>
            Keep it closed
          </button>
          <button type="button" className="ui-btn-primary" disabled={pending} onClick={reopen}>
            {pending ? "Reopening…" : "Reopen"}
          </button>
        </>
      ) : (
        <button type="button" className="ui-btn" onClick={() => setSure(true)}>
          <IconUndo className="size-3.5" />
          Reopen {name}
        </button>
      )}
      <Result r={r} />
    </span>
  );
}
