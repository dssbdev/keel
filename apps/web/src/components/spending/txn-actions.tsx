"use client";

import Link from "next/link";
import { useState, useTransition } from "react";
import { actionPostTxn, actionUndoBatch, actionUpdateTxn, actionVoidTxn, type TxnEdit } from "@/app/spending/actions";
import { askConfirm, DateField, Select } from "@/components/fields";
import { IconCheck, IconPencil, IconTrash, IconUndo } from "@/components/icons";
import { plural } from "@/lib/format";

// The detail panel's controls (SPEC §8.3): Post (review → posted, the view's gold button),
// Edit, Void with a reason, Undo batch for what Claude wrote, and the duplicate card's
// "Fix it". Destructive steps ask first.

const LABEL = "mb-1.5 block text-[12.5px] text-muted-foreground";
const ERR = "text-[12.5px] leading-[18px] text-tone-red";
const VAT_OPTIONS = [{ value: "", label: "Not set" }, { value: "6", label: "6%" }, { value: "13", label: "13%" }, { value: "23", label: "23%" }];
const NIF_OPTIONS = [{ value: "", label: "Not set" }, { value: "yes", label: "Yes" }, { value: "no", label: "No" }];

type Option = { id: number; name: string };
export type EditOptions = { wallets: (Option & { food: boolean })[]; categories: (Option & { kind: string; mealCard: boolean })[]; goals: Option[]; sectors: { value: string; label: string }[] };
export type EditInitial = TxnEdit & { kind: string; single: boolean };

type Mode = null | "edit" | "void";

export function TxnActions({ id, status, batch, edit, options, closeHref }: { id: number; status: string; batch: { id: string; count: number; byClaude: boolean } | null; edit: EditInitial | null; options: EditOptions; closeHref: string }) {
  const [mode, setMode] = useState<Mode>(null);
  const [error, setError] = useState<{ msg: string; field?: string } | null>(null);
  const [said, setSaid] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const run = (fn: () => Promise<{ ok: true; sentence?: string } | { ok: false; error: string; field?: string }>, after?: () => void) =>
    start(async () => {
      setError(null);
      const r = await fn();
      if (!r.ok) return setError({ msg: r.error, field: r.field });
      if (r.sentence) setSaid(r.sentence);
      after?.();
    });
  const live = status === "posted" || status === "review";

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap gap-2">
        {status === "review" && (
          <button type="button" className="ui-btn-brand" disabled={pending} onClick={() => run(() => actionPostTxn(id))}>
            <IconCheck className="size-3.5" />
            Post
          </button>
        )}
        {live && edit && (
          <button type="button" className="ui-btn" aria-expanded={mode === "edit"} onClick={() => setMode(mode === "edit" ? null : "edit")}>
            <IconPencil className="size-3.5" />
            Edit
          </button>
        )}
        {live && (
          <button type="button" className="ui-btn" aria-expanded={mode === "void"} onClick={() => setMode(mode === "void" ? null : "void")}>
            <IconTrash className="size-3.5" />
            Void
          </button>
        )}
        {batch?.byClaude && (
          <button
            type="button"
            className="ui-btn"
            disabled={pending}
            data-tip="Voids exactly what this batch of Claude's created"
            onClick={async () => (await askConfirm({ title: "Undo Claude's batch?", body: `It voids ${plural(batch.count, "transaction")} and the allocations it made.`, confirm: "Undo batch", danger: true })) && run(() => actionUndoBatch(batch.id))}
          >
            <IconUndo className="size-3.5" />
            Undo batch
          </button>
        )}
      </div>
      {mode === "void" && <VoidForm pending={pending} onVoid={(reason) => run(() => actionVoidTxn(id, reason), () => setMode(null))} />}
      {mode === "edit" && edit && <EditForm initial={edit} options={options} pending={pending} error={error} onSave={(e) => run(() => actionUpdateTxn(id, e), () => setMode(null))} />}
      {error && mode !== "edit" && <p className={ERR}>{error.msg}</p>}
      {said && (
        <p className="text-[12.5px] text-muted-foreground">
          {said}{" "}
          <Link href={closeHref} className="text-foreground hover:underline">
            Close the panel
          </Link>
        </p>
      )}
    </div>
  );
}

function VoidForm({ pending, onVoid }: { pending: boolean; onVoid: (reason: string) => void }) {
  const [reason, setReason] = useState("");
  return (
    <form
      className="flex flex-wrap items-end gap-2"
      onSubmit={async (e) => {
        e.preventDefault();
        if (await askConfirm({ title: "Void it?", body: "It stops counting everywhere; the row stays, marked void.", confirm: "Void", danger: true })) onVoid(reason);
      }}
    >
      <div className="min-w-0 flex-1">
        <label htmlFor="void-reason" className={LABEL}>
          Why is it void?
        </label>
        <input id="void-reason" autoFocus value={reason} onChange={(e) => setReason(e.target.value)} placeholder="A duplicate, a mistake…" className="ui-input h-8" />
      </div>
      <button type="submit" className="ui-btn" disabled={pending || !reason.trim()}>
        Void it
      </button>
    </form>
  );
}

function EditForm({ initial, options, pending, error, onSave }: { initial: EditInitial; options: EditOptions; pending: boolean; error: { msg: string; field?: string } | null; onSave: (e: TxnEdit) => void }) {
  const [v, setV] = useState<TxnEdit>(initial);
  const set = (patch: Partial<TxnEdit>) => setV((x) => ({ ...x, ...patch }));
  const wallet = options.wallets.find((w) => w.id === v.walletId);
  const cats = options.categories.filter((c) => c.kind === (initial.kind === "income" ? "income" : "expense") && (!wallet?.food || initial.kind === "income" || c.mealCard));
  const bad = (f: string) => (error?.field === f ? true : undefined);
  return (
    <form
      className="space-y-3 rounded-[14px] bg-muted/45 p-4"
      onSubmit={(e) => {
        e.preventDefault();
        onSave(v);
      }}
    >
      <div className="grid grid-cols-2 gap-3">
        <div className="col-span-2 min-w-0">
          <label htmlFor="ed-payee" className={LABEL}>
            Payee
          </label>
          <input id="ed-payee" value={v.payee} onChange={(e) => set({ payee: e.target.value })} className="ui-input h-8" />
        </div>
        {initial.single && (
          <div className="min-w-0">
            <label htmlFor="ed-amount" className={LABEL}>
              Amount
            </label>
            <input id="ed-amount" inputMode="decimal" autoComplete="off" value={v.amount ?? ""} onChange={(e) => set({ amount: e.target.value })} aria-invalid={bad("amount")} className="ui-input h-8 tabular-nums" />
          </div>
        )}
        <div className="min-w-0">
          <label htmlFor="ed-date" className={LABEL}>
            Date
          </label>
          <DateField id="ed-date" value={v.date} onChange={(date) => set({ date })} invalid={!!bad("date")} />
        </div>
        {initial.single && (
          <>
            <div className="min-w-0">
              <label htmlFor="ed-wallet" className={LABEL}>
                Wallet
              </label>
              <Select id="ed-wallet" value={v.walletId ? String(v.walletId) : ""} onChange={(x) => set({ walletId: Number(x) || null })} options={options.wallets.map((w) => ({ value: String(w.id), label: w.name }))} placeholder="Pick a wallet" className="w-full" />
            </div>
            <div className="min-w-0">
              <label htmlFor="ed-category" className={LABEL}>
                Category
              </label>
              <Select id="ed-category" value={v.categoryId ? String(v.categoryId) : ""} onChange={(x) => set({ categoryId: Number(x) || null })} options={cats.map((c) => ({ value: String(c.id), label: c.name }))} placeholder="Pick a category" className="w-full" />
            </div>
          </>
        )}
        <div className="col-span-2 min-w-0">
          <label htmlFor="ed-goal" className={LABEL}>
            Goal
          </label>
          <Select id="ed-goal" value={v.goalId ? String(v.goalId) : ""} onChange={(x) => set({ goalId: Number(x) || null })} options={[{ value: "", label: "No goal" }, ...options.goals.map((g) => ({ value: String(g.id), label: g.name }))]} className="w-full" />
        </div>
        {initial.kind !== "income" && (
          <>
            <div className="col-span-2 min-w-0">
              <label htmlFor="ed-sector" className={LABEL}>
                e-fatura sector
              </label>
              <Select id="ed-sector" value={v.efatura} onChange={(efatura) => set({ efatura })} options={[{ value: "", label: "None" }, ...options.sectors]} invalid={!!bad("efatura")} className="w-full" />
            </div>
            <div className="min-w-0">
              <label htmlFor="ed-vat" className={LABEL}>
                VAT rate
              </label>
              <Select id="ed-vat" value={v.vatRate} onChange={(vatRate) => set({ vatRate })} options={VAT_OPTIONS} invalid={!!bad("vatRate")} className="w-full" />
            </div>
            <div className="min-w-0">
              <label htmlFor="ed-nif" className={LABEL}>
                NIF on the invoice
              </label>
              <Select id="ed-nif" value={v.nif} onChange={(x) => set({ nif: x as TxnEdit["nif"] })} options={NIF_OPTIONS} className="w-full" />
            </div>
          </>
        )}
        <div className="col-span-2 min-w-0">
          <label htmlFor="ed-note" className={LABEL}>
            Note
          </label>
          <input id="ed-note" value={v.note} onChange={(e) => set({ note: e.target.value })} className="ui-input h-8" />
        </div>
      </div>
      {!initial.single && <p className="ui-note">It has several postings or is a transfer: its amount, wallet and category change by voiding it and recording it again.</p>}
      {error && <p className={ERR}>{error.msg}</p>}
      <button type="submit" className="ui-btn-primary" disabled={pending}>
        Save
      </button>
    </form>
  );
}

/** "Possible duplicate": Fix it voids this one; Leave it is a link that remembers the pair. */
export function DuplicateFix({ id, otherId, leaveHref }: { id: number; otherId: number; leaveHref: string }) {
  const [pending, start] = useTransition();
  const [error, setError] = useState<string | null>(null);
  return (
    <span className="inline-flex flex-wrap items-center gap-2">
      <button
        type="button"
        className="ui-btn"
        disabled={pending}
        onClick={async () =>
          (await askConfirm({ title: "Void this one as a duplicate?", body: "The other stays.", confirm: "Void", danger: true })) &&
          start(async () => {
            const r = await actionVoidTxn(id, `duplicate of transaction ${otherId}`);
            if (!r.ok) setError(r.error);
          })
        }
      >
        Fix it
      </button>
      <Link href={leaveHref} scroll={false} className="ui-btn">
        Leave it
      </Link>
      {error && <span className={ERR}>{error}</span>}
    </span>
  );
}
