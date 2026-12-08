"use client";

import Link from "next/link";
import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { actionSaveBill, type BillFormInput } from "@/app/bills/actions";
import { Checkbox, DateField, Select, type Options } from "@/components/fields";
import { ERR, LABEL, MONTH_NAMES } from "@/components/plans/meta";
import { cn } from "@/lib/utils";

// The bill editor (every field of upsertBill), in the ?bill= drawer. A new bill opens its own
// drawer once saved, so its first due date shows at once.

type Opt = { id: number; name: string };
type Cat = Opt & { bucketKey: string | null };

const EVERY = [
  { value: "1", label: "Monthly" },
  { value: "2", label: "Every 2 months" },
  { value: "3", label: "Every 3 months" },
  { value: "4", label: "Every 4 months" },
  { value: "6", label: "Every 6 months" },
  { value: "12", label: "Yearly" },
];
const MONTHS = MONTH_NAMES.map((m, i) => ({ value: String(i + 1), label: m }));

export function BillForm({ billId, initial, wallets, categories, defaultWallet, closeHref }: { billId: number | null; initial: BillFormInput; wallets: Opt[]; categories: Cat[]; defaultWallet: string | null; closeHref: string }) {
  const router = useRouter();
  const [f, setF] = useState<BillFormInput>(initial);
  const [error, setError] = useState<{ msg: string; field?: string } | null>(null);
  const [saved, setSaved] = useState(false);
  const [pending, start] = useTransition();
  const put = (k: keyof BillFormInput) => (v: string) => {
    setF({ ...f, [k]: v });
    setSaved(false);
  };
  const set = (k: keyof BillFormInput) => (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => put(k)(e.target.value);
  const bad = (k: string) => (error?.field === k ? true : undefined);
  const fieldError = (k: string) => error?.field === k && <p className={ERR}>{error.msg}</p>;
  const fixed = categories.filter((c) => c.bucketKey === "fixed");
  const rest = categories.filter((c) => c.bucketKey !== "fixed");
  const asOption = (c: Cat) => ({ value: String(c.id), label: c.name });
  const categoryOptions: Options = [{ value: "", label: `${f.kind === "subscription" ? "Subscriptions" : "Utilities"} (the default)` }, { group: "Fixed", options: fixed.map(asOption) }, { group: "Other buckets", options: rest.map(asOption) }];
  const every = Number(f.everyMonths);

  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    start(async () => {
      const r = await actionSaveBill(billId, f);
      if (!r.ok) return setError({ msg: r.error, field: r.field });
      setError(null);
      if (!billId) router.push(`/bills?bill=${r.id}`, { scroll: false });
      else setSaved(true);
    });
  };

  return (
    <form onSubmit={submit} className="space-y-3">
      <div>
        <label htmlFor="bf-name" className={LABEL}>
          Name
        </label>
        <input id="bf-name" autoComplete="off" value={f.name} onChange={set("name")} aria-invalid={bad("name")} placeholder="Rent, Vodafone, Spotify" className="ui-input h-8" />
        {fieldError("name")}
      </div>

      <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
        <div className="ui-seg" role="radiogroup" aria-label="Kind">
          {(["bill", "subscription"] as const).map((k) => (
            <button key={k} type="button" role="radio" aria-checked={f.kind === k} onClick={() => setF({ ...f, kind: k })} className={cn("ui-seg-item", f.kind === k && "ui-seg-active")}>
              {k === "bill" ? "Bill" : "Subscription"}
            </button>
          ))}
        </div>
        <Checkbox checked={f.autopay} onChange={(v) => setF({ ...f, autopay: v })}>
          Autopay
        </Checkbox>
      </div>

      <div className="grid grid-cols-2 gap-3">
        <div className="min-w-0">
          <label htmlFor="bf-amount" className={LABEL}>
            Amount
          </label>
          <input id="bf-amount" inputMode="decimal" autoComplete="off" value={f.amount} onChange={set("amount")} aria-invalid={bad("amount")} placeholder="12,40" className="ui-input h-8 tabular-nums" />
          {fieldError("amount")}
        </div>
        <div className="min-w-0">
          <label htmlFor="bf-every" className={LABEL}>
            How often
          </label>
          <Select id="bf-every" value={f.everyMonths} onChange={put("everyMonths")} options={EVERY} invalid={bad("everyMonths")} className="w-full" />
          {fieldError("everyMonths")}
        </div>
      </div>

      <div className="grid grid-cols-2 gap-3">
        <div className="min-w-0">
          <label htmlFor="bf-day" className={LABEL}>
            Due on day
          </label>
          <input id="bf-day" inputMode="numeric" autoComplete="off" value={f.anchorDay} onChange={set("anchorDay")} aria-invalid={bad("anchorDay")} className="ui-input h-8 tabular-nums" />
          {fieldError("anchorDay")}
        </div>
        {every > 1 && (
          <div className="min-w-0">
            <label htmlFor="bf-month" className={LABEL}>
              In the month of
            </label>
            <Select id="bf-month" value={f.anchorMonth} onChange={put("anchorMonth")} options={MONTHS} invalid={bad("anchorMonth")} className="w-full" />
            {fieldError("anchorMonth")}
          </div>
        )}
      </div>

      <div className="grid grid-cols-2 gap-3">
        <div className="min-w-0">
          <label htmlFor="bf-min" className={LABEL}>
            Band from (optional)
          </label>
          <input id="bf-min" inputMode="decimal" autoComplete="off" value={f.min} onChange={set("min")} aria-invalid={bad("min")} className="ui-input h-8 tabular-nums" />
          {fieldError("min")}
        </div>
        <div className="min-w-0">
          <label htmlFor="bf-max" className={LABEL}>
            Band to (optional)
          </label>
          <input id="bf-max" inputMode="decimal" autoComplete="off" value={f.max} onChange={set("max")} aria-invalid={bad("max")} className="ui-input h-8 tabular-nums" />
          {fieldError("max")}
        </div>
      </div>

      <div className="grid grid-cols-2 gap-3">
        <div className="min-w-0">
          <label htmlFor="bf-wallet" className={LABEL}>
            Paid from
          </label>
          <Select id="bf-wallet" value={f.walletId} onChange={put("walletId")} options={[{ value: "", label: defaultWallet ? `${defaultWallet} (the first bank)` : "The first bank wallet" }, ...wallets.map((w) => ({ value: String(w.id), label: w.name }))]} className="w-full" />
        </div>
        <div className="min-w-0">
          <label htmlFor="bf-category" className={LABEL}>
            Category
          </label>
          <Select id="bf-category" value={f.categoryId} onChange={put("categoryId")} options={categoryOptions} invalid={bad("categoryId")} className="w-full" />
        </div>
      </div>

      <div>
        <label htmlFor="bf-pattern" className={LABEL}>
          Payee on the statement (optional)
        </label>
        <input id="bf-pattern" autoComplete="off" value={f.payeePattern} onChange={set("payeePattern")} placeholder="VODAFONE PORTUGAL" className="ui-input h-8" />
      </div>

      <div>
        <label htmlFor="bf-url" className={LABEL}>
          Link (optional)
        </label>
        <input id="bf-url" type="url" autoComplete="off" value={f.url} onChange={set("url")} placeholder="https://" className="ui-input h-8" />
      </div>

      <div>
        <label htmlFor="bf-note" className={LABEL}>
          Note (optional)
        </label>
        <textarea id="bf-note" rows={2} value={f.note} onChange={set("note")} className="ui-input min-h-14 resize-none leading-relaxed [field-sizing:content]" />
      </div>

      <div className="grid grid-cols-2 gap-3">
        <div className="min-w-0">
          <label htmlFor="bf-started" className={LABEL}>
            Started on (optional)
          </label>
          <DateField id="bf-started" value={f.startedOn} onChange={put("startedOn")} invalid={bad("startedOn")} clearable />
          {fieldError("startedOn")}
        </div>
        <div className="min-w-0">
          <label htmlFor="bf-cancelled" className={LABEL}>
            Cancelled on (optional)
          </label>
          <DateField id="bf-cancelled" value={f.cancelledOn} onChange={put("cancelledOn")} invalid={bad("cancelledOn")} clearable />
          {fieldError("cancelledOn")}
        </div>
      </div>

      {error && !error.field && <p className={ERR}>{error.msg}</p>}
      <div className="flex items-center justify-end gap-2 pt-1">
        {saved && <span className="mr-auto text-[12.5px] text-tone-green">Saved</span>}
        <Link href={closeHref} scroll={false} className="ui-btn">
          {billId ? "Close" : "Cancel"}
        </Link>
        <button type="submit" className="ui-btn-primary" disabled={pending}>
          {pending ? "Saving…" : billId ? "Save changes" : "Add bill"}
        </button>
      </div>
    </form>
  );
}
