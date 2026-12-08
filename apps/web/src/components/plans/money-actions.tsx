"use client";

import { useEffect, useState, useTransition } from "react";
import { tryParseMoney } from "@bt/db/money/parse";
import { installments } from "@bt/db/money/advances";
import { addDays } from "@bt/db/money/periods";
import { actionAddWish, actionBuyWish, actionDropWish, actionMoveToGoal, actionOpenAdvance, actionRepayAdvance } from "@/app/plans/actions";
import { IconBag, IconCoins, IconPlus, IconTransfer } from "@/components/icons";
import { Callout } from "@/components/ui";
import { DateField, Select, type Options } from "@/components/fields";
import { Dialog } from "@/components/plans/dialog";
import { centsInput, ERR, LABEL } from "@/components/plans/meta";
import { fmtCents, fmtDate, plural } from "@/lib/format";
import { cn } from "@/lib/utils";

// The Plans page's money actions, each a button that opens a small dialog: move money into a
// goal, add / buy / drop a wish, open an advance, repay one early. The ledger has the last
// word: its refusal (a guardrail, "only €40 is ready to assign") shows as it is.

/** A place money can come from: "unassigned", "bucket:extras", "goal:3", with what it holds. */
export type Source = { value: string; label: string; cents: number };
type Err = { msg: string; field?: string } | null;

function SourceSelect({ id, sources, value, onChange, invalid }: { id: string; sources: Source[]; value: string; onChange: (v: string) => void; invalid?: boolean }) {
  return <Select id={id} value={value} onChange={onChange} options={sources.map((s) => ({ value: s.value, label: s.label, meta: fmtCents(s.cents), disabled: s.cents <= 0 }))} invalid={invalid} className="w-full" />;
}

const firstWithMoney = (sources: Source[]) => sources.find((s) => s.cents > 0)?.value ?? sources[0]?.value ?? "";

function Buttons({ pending, label, onCancel }: { pending: boolean; label: string; onCancel: () => void }) {
  return (
    <div className="flex justify-end gap-2 pt-1">
      <button type="button" className="ui-btn" disabled={pending} onClick={onCancel}>
        Cancel
      </button>
      <button type="submit" className="ui-btn-primary" disabled={pending}>
        {pending ? "Saving…" : label}
      </button>
    </div>
  );
}

// ── goals ───────────────────────────────────────────────────────────────────
export function MoveToGoal({ goalId, goalName, sources, suggestCents }: { goalId: number; goalName: string; sources: Source[]; suggestCents: number }) {
  const [open, setOpen] = useState(false);
  const [amount, setAmount] = useState("");
  const [from, setFrom] = useState(firstWithMoney(sources));
  const [error, setError] = useState<Err>(null);
  const [pending, start] = useTransition();
  const src = sources.find((s) => s.value === from);
  const typed = tryParseMoney(amount.trim());
  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    start(async () => {
      const r = await actionMoveToGoal(goalId, amount, from);
      if (!r.ok) return setError({ msg: r.error, field: r.field });
      setOpen(false);
    });
  };
  return (
    <>
      <button
        type="button"
        className="ui-btn"
        onClick={() => {
          setAmount(suggestCents > 0 ? centsInput(suggestCents) : "");
          setFrom(firstWithMoney(sources));
          setError(null);
          setOpen(true);
        }}
      >
        <IconTransfer className="size-3.5" />
        Move money in
      </button>
      {open && (
        <Dialog title={`Move money into ${goalName}`} icon={<IconTransfer />} onClose={() => setOpen(false)}>
          <form onSubmit={submit} className="space-y-3">
            <div className="grid grid-cols-2 gap-3">
              <div className="min-w-0">
                <label htmlFor="mg-amount" className={LABEL}>
                  Amount
                </label>
                <input id="mg-amount" autoFocus inputMode="decimal" autoComplete="off" value={amount} onChange={(e) => setAmount(e.target.value)} aria-invalid={error?.field === "amount" || undefined} className="ui-input h-8 tabular-nums" />
              </div>
              <div className="min-w-0">
                <label htmlFor="mg-from" className={LABEL}>
                  From
                </label>
                <SourceSelect id="mg-from" sources={sources} value={from} onChange={setFrom} invalid={error?.field === "from"} />
              </div>
            </div>
            {src && typed != null && typed > 0 && <p className="ui-note">{typed > src.cents ? `${src.label} holds ${fmtCents(src.cents)}: ${fmtCents(typed - src.cents)} short.` : `${src.label} keeps ${fmtCents(src.cents - typed)}.`}</p>}
            {error && <p className={ERR}>{error.msg}</p>}
            <Buttons pending={pending} label="Move" onCancel={() => setOpen(false)} />
          </form>
        </Dialog>
      )}
    </>
  );
}

// ── the wishlist ────────────────────────────────────────────────────────────
type Opt = { id: number; name: string };
type CatOpt = Opt & { bucketKey: string | null };

export function AddWish({ goals, today, wait }: { goals: Opt[]; today: string; wait: { thresholdCents: number; shortDays: number; longDays: number } }) {
  const [open, setOpen] = useState(false);
  const [f, setF] = useState({ name: "", price: "", url: "", goalId: "", note: "" });
  const [error, setError] = useState<Err>(null);
  const [pending, start] = useTransition();
  const cents = tryParseMoney(f.price.trim());
  const days = cents != null && cents > 0 ? (cents < wait.thresholdCents ? wait.shortDays : wait.longDays) : null;
  const until = days != null ? addDays(today, days) : null;
  const set = (k: keyof typeof f) => (e: React.ChangeEvent<HTMLInputElement>) => setF({ ...f, [k]: e.target.value });
  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    start(async () => {
      const r = await actionAddWish(f);
      if (!r.ok) return setError({ msg: r.error, field: r.field });
      setOpen(false);
    });
  };
  return (
    <>
      <button
        type="button"
        className="ui-btn"
        onClick={() => {
          setF({ name: "", price: "", url: "", goalId: "", note: "" });
          setError(null);
          setOpen(true);
        }}
      >
        <IconPlus className="size-4" />
        Add wish
      </button>
      {open && (
        <Dialog title="Add a wish" icon={<IconBag />} onClose={() => setOpen(false)}>
          <form onSubmit={submit} className="space-y-3">
            <div>
              <label htmlFor="aw-name" className={LABEL}>
                What is it
              </label>
              <input id="aw-name" autoFocus autoComplete="off" value={f.name} onChange={set("name")} aria-invalid={error?.field === "name" || undefined} placeholder="Desk lamp" className="ui-input h-8" />
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div className="min-w-0">
                <label htmlFor="aw-price" className={LABEL}>
                  Price
                </label>
                <input id="aw-price" inputMode="decimal" autoComplete="off" value={f.price} onChange={set("price")} aria-invalid={error?.field === "price" || undefined} className="ui-input h-8 tabular-nums" />
              </div>
              <div className="min-w-0">
                <label htmlFor="aw-goal" className={LABEL}>
                  Paid from
                </label>
                <Select id="aw-goal" value={f.goalId} onChange={(v) => setF({ ...f, goalId: v })} options={[{ value: "", label: "Extras" }, ...goals.map((g) => ({ value: String(g.id), label: g.name }))]} className="w-full" />
              </div>
            </div>
            <div>
              <label htmlFor="aw-url" className={LABEL}>
                Link (optional)
              </label>
              <input id="aw-url" type="url" autoComplete="off" value={f.url} onChange={set("url")} placeholder="https://" className="ui-input h-8" />
            </div>
            <div>
              <label htmlFor="aw-note" className={LABEL}>
                Note (optional)
              </label>
              <input id="aw-note" autoComplete="off" value={f.note} onChange={set("note")} className="ui-input h-8" />
            </div>
            {until && days != null && <p className="ui-note">It waits {plural(days, "day")}, until {fmtDate(until)}.</p>}
            {error && <p className={ERR}>{error.msg}</p>}
            <Buttons pending={pending} label="Add wish" onCancel={() => setOpen(false)} />
          </form>
        </Dialog>
      )}
    </>
  );
}

/** Buy (the expense through buyWish) and Drop (asks once more). */
export function WishActions({ wish, wallets, categories, defaultCategoryId, defaultWalletId, today, initialBuy = false }: { wish: { id: number; name: string; priceCents: number; goalName: string | null }; wallets: Opt[]; categories: CatOpt[]; defaultCategoryId: number | null; defaultWalletId: number | null; today: string; initialBuy?: boolean }) {
  const [open, setOpen] = useState(false);
  const [armed, setArmed] = useState(false);
  // ?buy=ID (the freed-up banner) opens the dialog once mounted: it portals into <body>.
  useEffect(() => {
    if (initialBuy) setOpen(true);
  }, [initialBuy]);
  const [f, setF] = useState({ amount: centsInput(wish.priceCents), date: today, walletId: defaultWalletId ? String(defaultWalletId) : "", categoryId: defaultCategoryId ? String(defaultCategoryId) : "" });
  const [error, setError] = useState<Err>(null);
  const [pending, start] = useTransition();
  const put = (k: keyof typeof f) => (v: string) => setF({ ...f, [k]: v });
  const groups = (["extras", "flex", "fixed"] as const).map((k) => ({ k, items: categories.filter((c) => c.bucketKey === k) })).filter((g) => g.items.length);
  const other = categories.filter((c) => !["extras", "flex", "fixed"].includes(c.bucketKey ?? ""));
  const asOption = (c: CatOpt) => ({ value: String(c.id), label: c.name });
  const categoryOptions: Options = [{ value: "", label: "Pick one" }, ...groups.map((g) => ({ group: g.k === "extras" ? "Extras" : g.k === "flex" ? "Flex" : "Fixed", options: g.items.map(asOption) })), ...other.map(asOption)];
  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    start(async () => {
      const r = await actionBuyWish(wish.id, f);
      if (!r.ok) return setError({ msg: r.error, field: r.field });
      setOpen(false);
    });
  };
  const drop = () =>
    start(async () => {
      const r = await actionDropWish(wish.id);
      if (!r.ok) setError({ msg: r.error });
    });
  return (
    <span className="flex items-center justify-end gap-1.5">
      <button type="button" className="ui-btn" onClick={() => setOpen(true)}>
        Buy
      </button>
      {armed ? (
        <button type="button" className="ui-btn text-tone-red" disabled={pending} onClick={drop} onBlur={() => setArmed(false)}>
          {pending ? "Dropping…" : "Drop it"}
        </button>
      ) : (
        <button type="button" className="ui-btn" onClick={() => setArmed(true)} data-tip="Drop it: it counts as not spent">
          Drop
        </button>
      )}
      {!open && error && <span className={cn(ERR, "mt-0")}>{error.msg}</span>}
      {open && (
        <Dialog title={`Buy ${wish.name}`} icon={<IconBag />} onClose={() => setOpen(false)}>
          <form onSubmit={submit} className="space-y-3">
            <div className="grid grid-cols-2 gap-3">
              <div className="min-w-0">
                <label htmlFor={`bw-amount-${wish.id}`} className={LABEL}>
                  It cost
                </label>
                <input id={`bw-amount-${wish.id}`} autoFocus inputMode="decimal" autoComplete="off" value={f.amount} onChange={(e) => setF({ ...f, amount: e.target.value })} aria-invalid={error?.field === "amount" || undefined} className="ui-input h-8 tabular-nums" />
              </div>
              <div className="min-w-0">
                <label htmlFor={`bw-date-${wish.id}`} className={LABEL}>
                  On
                </label>
                <DateField id={`bw-date-${wish.id}`} max={today} value={f.date} onChange={put("date")} invalid={error?.field === "date"} />
              </div>
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div className="min-w-0">
                <label htmlFor={`bw-wallet-${wish.id}`} className={LABEL}>
                  Paid from
                </label>
                <Select id={`bw-wallet-${wish.id}`} value={f.walletId} onChange={put("walletId")} options={[{ value: "", label: "Pick one" }, ...wallets.map((w) => ({ value: String(w.id), label: w.name }))]} invalid={error?.field === "wallet"} className="w-full" />
              </div>
              <div className="min-w-0">
                <label htmlFor={`bw-cat-${wish.id}`} className={LABEL}>
                  Category
                </label>
                <Select id={`bw-cat-${wish.id}`} value={f.categoryId} onChange={put("categoryId")} options={categoryOptions} invalid={error?.field === "category"} className="w-full" />
              </div>
            </div>
            {wish.goalName && <p className="ui-note">It counts against {wish.goalName}.</p>}
            {error && <p className={ERR}>{error.msg}</p>}
            <Buttons pending={pending} label="Record the purchase" onCancel={() => setOpen(false)} />
          </form>
        </Dialog>
      )}
    </span>
  );
}

// ── advances ────────────────────────────────────────────────────────────────
type Room = { plannedCents: number; limitCents: number; outstandingCents: number };

export function OpenAdvance({ maxMonths, rooms, firstPeriod }: { maxMonths: number; rooms: { flex: Room; extras: Room }; firstPeriod: string }) {
  const [open, setOpen] = useState(false);
  const [f, setF] = useState({ amount: "", from: "extras", reason: "", months: "3" });
  const [error, setError] = useState<Err>(null);
  const [pending, start] = useTransition();
  const cents = tryParseMoney(f.amount.trim());
  const n = Number(f.months);
  const each = cents != null && cents > 0 && n >= 1 ? installments(cents, n) : null;
  const room = rooms[f.from as "flex" | "extras"];
  const name = f.from === "flex" ? "Flex" : "Extras";
  const set = (k: keyof typeof f) => (e: React.ChangeEvent<HTMLInputElement>) => setF({ ...f, [k]: e.target.value });
  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    start(async () => {
      const r = await actionOpenAdvance(f);
      if (!r.ok) return setError({ msg: r.error, field: r.field });
      setOpen(false);
    });
  };
  return (
    <>
      <button
        type="button"
        className="ui-btn"
        onClick={() => {
          setF({ amount: "", from: "extras", reason: "", months: String(Math.min(3, maxMonths)) });
          setError(null);
          setOpen(true);
        }}
      >
        <IconPlus className="size-4" />
        Open an advance
      </button>
      {open && (
        <Dialog title="Open an advance" icon={<IconTransfer />} onClose={() => setOpen(false)}>
          <form onSubmit={submit} className="space-y-3">
            <div className="ui-seg" role="radiogroup" aria-label="Into">
              {(["extras", "flex"] as const).map((k) => (
                <button key={k} type="button" role="radio" aria-checked={f.from === k} onClick={() => setF({ ...f, from: k })} className={cn("ui-seg-item", f.from === k && "ui-seg-active")}>
                  Into {k === "flex" ? "Flex" : "Extras"}
                </button>
              ))}
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div className="min-w-0">
                <label htmlFor="oa-amount" className={LABEL}>
                  Amount
                </label>
                <input id="oa-amount" autoFocus inputMode="decimal" autoComplete="off" value={f.amount} onChange={set("amount")} aria-invalid={error?.field === "amount" || undefined} className="ui-input h-8 tabular-nums" />
              </div>
              <div className="min-w-0">
                <label htmlFor="oa-months" className={LABEL}>
                  Paid back over
                </label>
                <Select id="oa-months" value={f.months} onChange={(v) => setF({ ...f, months: v })} options={Array.from({ length: Math.max(1, maxMonths) }, (_, i) => ({ value: String(i + 1), label: plural(i + 1, "month") }))} className="w-full" />
              </div>
            </div>
            <div>
              <label htmlFor="oa-reason" className={LABEL}>
                What it's for
              </label>
              <input id="oa-reason" autoComplete="off" value={f.reason} onChange={set("reason")} aria-invalid={error?.field === "reason" || undefined} placeholder="New lens" className="ui-input h-8" />
            </div>
            <p className="ui-note">
              {room.limitCents > 0 ? `${name} can carry ${fmtCents(room.limitCents, { whole: true })} of advances${room.outstandingCents > 0 ? `; ${fmtCents(room.outstandingCents, { whole: true })} is owed already` : ""}.` : `${name} has no planned allocation yet, so it can't take an advance.`}
              {each ? ` ${each[0] === each[each.length - 1] ? fmtCents(each[0]!) : `About ${fmtCents(each[0]!)}`} a month for ${plural(n, "month")}, from ${firstPeriod}.` : ""}
            </p>
            {error && (error.field ? <p className={ERR}>{error.msg}</p> : <Callout tone="red">{error.msg}</Callout>)}
            <Buttons pending={pending} label="Open it" onCancel={() => setOpen(false)} />
          </form>
        </Dialog>
      )}
    </>
  );
}

export function RepayAdvance({ advance, sources }: { advance: { id: number; reason: string; outstandingCents: number; futureCents: number }; sources: Source[] }) {
  const [open, setOpen] = useState(false);
  const [amount, setAmount] = useState(centsInput(advance.futureCents));
  const [from, setFrom] = useState(firstWithMoney(sources));
  const [error, setError] = useState<Err>(null);
  const [pending, start] = useTransition();
  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    start(async () => {
      const r = await actionRepayAdvance(advance.id, amount, from);
      if (!r.ok) return setError({ msg: r.error, field: r.field });
      setOpen(false);
    });
  };
  if (advance.futureCents <= 0) return null;
  return (
    <>
      <button
        type="button"
        className="ui-btn"
        onClick={() => {
          setAmount(centsInput(advance.futureCents));
          setFrom(firstWithMoney(sources));
          setError(null);
          setOpen(true);
        }}
      >
        Repay early
      </button>
      {open && (
        <Dialog title={`Repay ${advance.reason} early`} icon={<IconCoins />} onClose={() => setOpen(false)}>
          <form onSubmit={submit} className="space-y-3">
            <div className="grid grid-cols-2 gap-3">
              <div className="min-w-0">
                <label htmlFor={`ra-amount-${advance.id}`} className={LABEL}>
                  Amount
                </label>
                <input id={`ra-amount-${advance.id}`} autoFocus inputMode="decimal" autoComplete="off" value={amount} onChange={(e) => setAmount(e.target.value)} aria-invalid={error?.field === "amount" || undefined} className="ui-input h-8 tabular-nums" />
              </div>
              <div className="min-w-0">
                <label htmlFor={`ra-from-${advance.id}`} className={LABEL}>
                  From
                </label>
                <SourceSelect id={`ra-from-${advance.id}`} sources={sources} value={from} onChange={setFrom} invalid={error?.field === "from"} />
              </div>
            </div>
            <p className="ui-note">{fmtCents(advance.futureCents)} is scheduled in future periods; money paid now settles the last installments first.</p>
            {error && <p className={ERR}>{error.msg}</p>}
            <Buttons pending={pending} label="Repay" onCancel={() => setOpen(false)} />
          </form>
        </Dialog>
      )}
    </>
  );
}
