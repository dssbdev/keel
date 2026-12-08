"use client";

import { useState } from "react";
import { EFATURA_SECTORS, ROLLOVERS, WALLET_KINDS, type BucketKey, type EfaturaSector, type Rollover, type SplitLineKind, type StreamKind, type WalletKind } from "@bt/schema";
import { actionArchiveWallet, actionAssignOpening, actionSaveBucket, actionSaveCategory, actionSaveSplitRule, actionSaveStream, actionSaveWallet } from "@/app/settings/actions";
import { WalletMark } from "@/components/avatar";
import { DateField, Select } from "@/components/fields";
import { BucketPill, Money, Pill, RowText } from "@/components/ui";
import { IconChevronDown, IconClose, IconPencil, IconPlus } from "@/components/icons";
import { BUCKET, SECTOR, WALLET_KIND } from "@/lib/style";
import { fmtDay } from "@/lib/format";
import { cn } from "@/lib/utils";
import { Check, errCls, Field, LABEL, SaveRow, toInput, useSave } from "./kit";

// Settings' money islands: wallets, opening money (setup step 7), income streams and their
// split rules, buckets and categories. Each saves through app/settings/actions.ts, which goes
// through the ledger as the owner's.

export type Opt = { value: string; label: string };
const ROLLOVER_LABEL: Record<Rollover, string> = { roll: "Rolls over", sweep: "Sweeps the leftover", reset_sweep: "Sweeps, restarts from plan" };
const SPLIT_KIND: Record<SplitLineKind, string> = { bills_due: "Bills due", percent: "Percent", fixed_amount: "Fixed amount", goal_needs: "Goal needs", remainder: "The rest" };
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const WALLET_KIND_OPTS = WALLET_KINDS.map((k) => ({ value: k, label: WALLET_KIND[k].label }));
const STREAM_KIND_OPTS = [{ value: "extra", label: "Extra (no schedule)" }, { value: "bonus", label: "Bonus (set months)" }, { value: "salary", label: "Salary" }, { value: "meal_card", label: "Meal card" }];
const LOAD_DAY_OPTS = [{ value: "payday", label: "Payday" }, ...Array.from({ length: 28 }, (_, i) => ({ value: String(i + 1), label: `Day ${i + 1}` }))];
const SPLIT_KIND_OPTS = (Object.keys(SPLIT_KIND) as SplitLineKind[]).map((k) => ({ value: k, label: SPLIT_KIND[k] }));
const ROLLOVER_OPTS = ROLLOVERS.map((r) => ({ value: r, label: ROLLOVER_LABEL[r] }));
const BUCKET_OPTS = (Object.keys(BUCKET) as BucketKey[]).filter((k) => k !== "meal_card").map((k) => ({ value: k, label: BUCKET[k].label }));
const SECTOR_OPTS = [{ value: "", label: "None" }, ...EFATURA_SECTORS.map((k) => ({ value: k, label: SECTOR[k].label }))];

// ── wallets ─────────────────────────────────────────────────────────────────
export type WalletView = { id: number; name: string; kind: WalletKind; openingCents: number; openingDate: string | null; archived: boolean; balanceCents: number };

function WalletForm({ w, onDone }: { w?: WalletView; onDone: () => void }) {
  const [name, setName] = useState(w?.name ?? "");
  const [kind, setKind] = useState<WalletKind>(w?.kind ?? "bank");
  const [opening, setOpening] = useState(w?.openingCents ? toInput(w.openingCents) : "");
  const [date, setDate] = useState(w?.openingDate ?? "");
  const { pending, error, saved, run, bad } = useSave();
  const id = w?.id ?? "new";
  return (
    <form
      className="space-y-3"
      onSubmit={(e) => {
        e.preventDefault();
        run(() => actionSaveWallet({ id: w?.id, name, kind, opening, openingDate: date }), onDone);
      }}
    >
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <Field id={`w-name-${id}`} label="Name">
          <input id={`w-name-${id}`} required className={cn("ui-input h-8", errCls(bad("name")))} value={name} onChange={(e) => setName(e.target.value)} placeholder="Bank" />
        </Field>
        <Field id={`w-kind-${id}`} label="Kind">
          <Select id={`w-kind-${id}`} value={kind} onChange={(v) => setKind(v as WalletKind)} options={WALLET_KIND_OPTS} invalid={bad("kind")} className="w-full" />
        </Field>
        <Field id={`w-open-${id}`} label="Opening balance">
          <input id={`w-open-${id}`} inputMode="decimal" className={cn("ui-input h-8 tabular-nums", errCls(bad("opening")))} value={opening} onChange={(e) => setOpening(e.target.value)} placeholder="0,00" />
        </Field>
        <Field id={`w-date-${id}`} label="On the day">
          <DateField id={`w-date-${id}`} value={date} onChange={setDate} clearable invalid={bad("openingDate")} inputClassName={errCls(bad("openingDate"))} />
        </Field>
      </div>
      {kind === "meal_card" && <p className="text-[12px] text-muted-foreground">A meal card takes food categories only, and its money is never counted as free money.</p>}
      <SaveRow pending={pending} saved={saved} error={error} label={w ? "Save" : "Add wallet"}>
        <button type="button" className="ui-btn" disabled={pending} onClick={onDone}>
          Cancel
        </button>
      </SaveRow>
    </form>
  );
}

export function WalletRow({ w }: { w: WalletView }) {
  const [editing, setEditing] = useState(false);
  const { pending, error, run } = useSave();
  if (editing)
    return (
      <li className="px-5 py-4">
        <WalletForm w={w} onDone={() => setEditing(false)} />
      </li>
    );
  return (
    <li className={cn("flex items-center gap-3 px-5 py-3", w.archived && "opacity-60")}>
      <WalletMark name={w.name} kind={w.kind} />
      <RowText
        title={w.name}
        meta={[
          WALLET_KIND[w.kind].label,
          w.openingDate ? (
            <span key="o">
              opened with <Money cents={w.openingCents} /> on {fmtDay(w.openingDate)}
            </span>
          ) : w.openingCents ? (
            <span key="o">
              opening <Money cents={w.openingCents} />
            </span>
          ) : (
            "no opening balance"
          ),
          w.archived ? "archived" : null,
        ]}
      />
      <Money cents={w.balanceCents} className="text-[14px]" />
      <button type="button" className="ui-icon-btn" aria-label={`Edit ${w.name}`} data-tip="Edit" onClick={() => setEditing(true)}>
        <IconPencil className="size-3.5" />
      </button>
      <button type="button" className="ui-btn h-7 px-2.5 text-[12px]" disabled={pending} onClick={() => run(() => actionArchiveWallet(w.id, !w.archived))} data-tip={w.archived ? "Back in the pickers" : "Leaves the pickers; its history stays"}>
        {w.archived ? "Restore" : "Archive"}
      </button>
      {error && <span className="text-[12px] text-tone-red">{error.text}</span>}
    </li>
  );
}

export function AddWallet() {
  const [open, setOpen] = useState(false);
  if (!open)
    return (
      <button type="button" className="ui-btn" onClick={() => setOpen(true)}>
        <IconPlus className="size-3.5" />
        Add a wallet
      </button>
    );
  return <WalletForm onDone={() => setOpen(false)} />;
}

// ── setup step 7: give the opening money a job ──────────────────────────────
export function OpeningForm({ targets }: { targets: Opt[] }) {
  const [target, setTarget] = useState(targets[0]?.value ?? "");
  const [amount, setAmount] = useState("");
  const { pending, error, saved, run, bad } = useSave();
  return (
    <form
      className="flex flex-wrap items-end gap-2"
      onSubmit={(e) => {
        e.preventDefault();
        run(() => actionAssignOpening({ target, amount }), () => setAmount(""));
      }}
    >
      <Field id="open-amount" label="Amount" className="w-32">
        <input id="open-amount" inputMode="decimal" required className={cn("ui-input h-8 tabular-nums", errCls(bad("amount")))} value={amount} onChange={(e) => setAmount(e.target.value)} placeholder="500" />
      </Field>
      <Field id="open-target" label="Its job" className="min-w-[10rem] flex-1">
        <Select id="open-target" value={target} onChange={setTarget} options={targets} invalid={bad("target")} className="w-full" />
      </Field>
      <SaveRow pending={pending} saved={saved} error={error} label="Give it the job" />
    </form>
  );
}

// ── income streams ──────────────────────────────────────────────────────────
export type StreamView = { id?: number; name: string; kind: StreamKind; walletId: number; categoryId: number | null; amountCents: number | null; months: number[]; mode: string | null; loadsFor: string | null; loadDay: "payday" | number | null; categoryB: boolean; active: boolean };

export function StreamForm({ st, wallets, categories, onDone }: { st: StreamView; wallets: Opt[]; categories: Opt[]; onDone?: () => void }) {
  const [name, setName] = useState(st.name);
  const [kind, setKind] = useState<StreamKind>(st.kind);
  const [walletId, setWalletId] = useState(String(st.walletId || wallets[0]?.value || ""));
  const [categoryId, setCategoryId] = useState(st.categoryId ? String(st.categoryId) : "");
  const [amount, setAmount] = useState(toInput(st.amountCents));
  const [months, setMonths] = useState<number[]>(st.months);
  const [mode, setMode] = useState(st.mode ?? "per_worked_day");
  const [loadsFor, setLoadsFor] = useState(st.loadsFor ?? "current");
  const [loadDay, setLoadDay] = useState(st.loadDay == null || st.loadDay === "payday" ? "payday" : String(st.loadDay));
  const [categoryB, setCategoryB] = useState(st.categoryB);
  const [active, setActive] = useState(st.active);
  const { pending, error, saved, run, bad, edit, touch } = useSave();
  const id = st.id ?? "new";
  const isNew = !st.id;
  return (
    <form
      className="space-y-3"
      onChange={touch}
      onSubmit={(e) => {
        e.preventDefault();
        run(() => actionSaveStream({ id: st.id, name, kind, walletId: Number(walletId), categoryId: categoryId ? Number(categoryId) : null, amount, months, mode, loadsFor, loadDay: loadDay === "payday" ? "payday" : Number(loadDay), categoryB, active }), onDone);
      }}
    >
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <Field id={`s-name-${id}`} label="Name">
          <input id={`s-name-${id}`} required className={cn("ui-input h-8", errCls(bad("name")))} value={name} onChange={(e) => setName(e.target.value)} />
        </Field>
        {isNew ? (
          <Field id={`s-kind-${id}`} label="Kind">
            <Select id={`s-kind-${id}`} value={kind} onChange={edit((v) => setKind(v as StreamKind))} options={STREAM_KIND_OPTS} className="w-full" />
          </Field>
        ) : null}
        <Field id={`s-wallet-${id}`} label="Lands in">
          <Select id={`s-wallet-${id}`} value={walletId} onChange={edit(setWalletId)} options={wallets} invalid={bad("walletId")} className="w-full" />
        </Field>
        <Field id={`s-cat-${id}`} label="Category">
          <Select id={`s-cat-${id}`} value={categoryId} onChange={edit(setCategoryId)} options={[{ value: "", label: "None" }, ...categories]} className="w-full" />
        </Field>
        {(kind === "salary" || kind === "bonus" || (kind === "meal_card" && mode === "fixed_monthly")) && (
          <Field id={`s-amount-${id}`} label={kind === "salary" ? "Net amount" : kind === "bonus" ? "Amount (net)" : "Monthly amount"} hint={kind === "salary" ? "Confirming a salary updates it" : undefined}>
            <input id={`s-amount-${id}`} inputMode="decimal" className={cn("ui-input h-8 tabular-nums", errCls(bad("amount")))} value={amount} onChange={(e) => setAmount(e.target.value)} placeholder="1.450,00" />
          </Field>
        )}
        {kind === "meal_card" && (
          <>
            <Field id={`s-mode-${id}`} label="Loaded">
              <Select id={`s-mode-${id}`} value={mode} onChange={edit(setMode)} options={[{ value: "per_worked_day", label: "Per worked day" }, { value: "fixed_monthly", label: "A fixed amount a month" }]} invalid={bad("mode")} className="w-full" />
            </Field>
            <Field id={`s-for-${id}`} label="For">
              <Select id={`s-for-${id}`} value={loadsFor} onChange={edit(setLoadsFor)} options={[{ value: "current", label: "The current month" }, { value: "previous", label: "The previous month" }]} className="w-full" />
            </Field>
            <Field id={`s-day-${id}`} label="On">
              <Select id={`s-day-${id}`} value={loadDay} onChange={edit(setLoadDay)} options={LOAD_DAY_OPTS} invalid={bad("loadDay")} className="w-full" />
            </Field>
          </>
        )}
      </div>
      {kind === "bonus" && (
        <fieldset>
          <legend className={LABEL}>Paid on payday in</legend>
          <div className={cn("flex flex-wrap gap-1.5", bad("months") && "rounded-[10px] ring-1 ring-destructive")}>
            {MONTHS.map((m, i) => {
              const on = months.includes(i + 1);
              return (
                <button key={m} type="button" aria-pressed={on} className={cn("ui-chip", on && "ui-chip-active")} onClick={() => setMonths(on ? months.filter((x) => x !== i + 1) : [...months, i + 1])}>
                  {m}
                </button>
              );
            })}
          </div>
        </fieldset>
      )}
      <div className="flex flex-wrap gap-x-5 gap-y-2">
        {kind === "extra" && (
          <Check id={`s-b-${id}`} checked={categoryB} onChange={edit(setCategoryB)}>
            Category B (freelance): part goes to the Tax reserve
          </Check>
        )}
        <Check id={`s-active-${id}`} checked={active} onChange={edit(setActive)}>
          Active (expected entries are made for it)
        </Check>
      </div>
      <SaveRow pending={pending} saved={saved} error={error} label={isNew ? "Add stream" : "Save"}>
        {onDone && (
          <button type="button" className="ui-btn" disabled={pending} onClick={onDone}>
            Cancel
          </button>
        )}
      </SaveRow>
    </form>
  );
}

export function AddStream({ wallets, categories }: { wallets: Opt[]; categories: Opt[] }) {
  const [open, setOpen] = useState(false);
  if (!open)
    return (
      <button type="button" className="ui-btn" onClick={() => setOpen(true)}>
        <IconPlus className="size-3.5" />
        Add an income stream
      </button>
    );
  return <StreamForm st={{ name: "", kind: "extra", walletId: Number(wallets[0]?.value ?? 0), categoryId: null, amountCents: null, months: [], mode: null, loadsFor: null, loadDay: null, categoryB: false, active: true }} wallets={wallets} categories={categories} onDone={() => setOpen(false)} />;
}

// ── split rules ─────────────────────────────────────────────────────────────
export type SplitLineView = { target: string; kind: SplitLineKind; value: string };

export function SplitRuleEditor({ streamId, lines: initial, targets }: { streamId: number | null; lines: SplitLineView[]; targets: Opt[] }) {
  const [lines, setLines] = useState<SplitLineView[]>(initial);
  const { pending, error, saved, run, bad, touch } = useSave();
  const set = (i: number, patch: Partial<SplitLineView>) => {
    touch();
    setLines(lines.map((l, j) => (j === i ? { ...l, ...patch } : l)));
  };
  const move = (i: number, d: -1 | 1) => {
    const j = i + d;
    if (j < 0 || j >= lines.length) return;
    const next = [...lines];
    [next[i], next[j]] = [next[j]!, next[i]!];
    touch();
    setLines(next);
  };
  const hasRest = lines.some((l) => l.kind === "remainder");
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        run(() => actionSaveSplitRule(streamId, lines));
      }}
      className="space-y-2"
    >
      {lines.length === 0 && <p className="ui-empty">No lines: this income stays in ready to assign until you give it a job.</p>}
      <ol className="space-y-1.5">
        {lines.map((l, i) => (
          <li key={i} className={cn("flex flex-wrap items-center gap-1.5 rounded-[12px] bg-muted/45 p-1.5", bad(`line${i}`) && "ring-1 ring-destructive")}>
            <span className="w-5 text-center text-[12px] tabular-nums text-muted-foreground">{i + 1}</span>
            <Select aria-label={`Line ${i + 1}: what it takes`} value={l.kind} onChange={(v) => set(i, { kind: v as SplitLineKind, value: "" })} options={SPLIT_KIND_OPTS} className="w-36" />
            {(l.kind === "percent" || l.kind === "fixed_amount") && <input aria-label={`Line ${i + 1}: ${l.kind === "percent" ? "percent" : "amount"}`} inputMode="decimal" className="ui-input h-8 w-24 tabular-nums" value={l.value} onChange={(e) => set(i, { value: e.target.value })} placeholder={l.kind === "percent" ? "10 %" : "€50"} />}
            <span className="text-[12.5px] text-muted-foreground">to</span>
            {l.kind === "goal_needs" ? (
              <span className="text-[13px]">each active goal, by priority</span>
            ) : (
              <Select aria-label={`Line ${i + 1}: where it goes`} value={l.target} onChange={(v) => set(i, { target: v })} options={targets} className="min-w-[8rem] flex-1" />
            )}
            <span className="ml-auto flex items-center">
              <button type="button" className="ui-icon-btn size-7" aria-label="Move up" data-tip="Move up" disabled={i === 0} onClick={() => move(i, -1)}>
                <IconChevronDown className="size-3.5 rotate-180" />
              </button>
              <button type="button" className="ui-icon-btn size-7" aria-label="Move down" data-tip="Move down" disabled={i === lines.length - 1} onClick={() => move(i, 1)}>
                <IconChevronDown className="size-3.5" />
              </button>
              <button
                type="button"
                className="ui-icon-btn size-7"
                aria-label="Remove line"
                data-tip="Remove"
                onClick={() => {
                  touch();
                  setLines(lines.filter((_, j) => j !== i));
                }}
              >
                <IconClose className="size-3.5" />
              </button>
            </span>
          </li>
        ))}
      </ol>
      <div className="flex flex-wrap items-center gap-2 pt-1">
        <button
          type="button"
          className="ui-btn"
          onClick={() => {
            touch();
            const line: SplitLineView = { target: hasRest ? "extras" : "flex", kind: hasRest ? "percent" : "remainder", value: "" };
            setLines(hasRest ? [...lines.slice(0, -1), line, lines[lines.length - 1]!] : [...lines, line]);
          }}
        >
          <IconPlus className="size-3.5" />
          Add a line
        </button>
        <SaveRow pending={pending} saved={saved} error={error} label="Save the rule" />
      </div>
    </form>
  );
}

// ── buckets ─────────────────────────────────────────────────────────────────
export type BucketView = { key: BucketKey; name: string; rollover: Rollover; sweepTo: BucketKey | null; system: boolean };

export function BucketRow({ b, sweepOptions }: { b: BucketView; sweepOptions: Opt[] }) {
  const [name, setName] = useState(b.name);
  const [rollover, setRollover] = useState<Rollover>(b.rollover);
  const [sweepTo, setSweepTo] = useState<string>(b.sweepTo ?? sweepOptions.find((o) => o.value !== b.key)?.value ?? "");
  const { pending, error, saved, run, bad, edit, touch } = useSave();
  const dirty = name !== b.name || rollover !== b.rollover || (rollover !== "roll" && sweepTo !== (b.sweepTo ?? ""));
  return (
    <li className="px-5 py-3">
      <form
        className="flex flex-wrap items-center gap-2"
        onChange={touch}
        onSubmit={(e) => {
          e.preventDefault();
          run(() => actionSaveBucket({ key: b.key, name, rollover, sweepTo }));
        }}
      >
        <span aria-hidden className="size-2.5 shrink-0 rounded-full" style={{ backgroundColor: BUCKET[b.key].color }} />
        <input aria-label={`${b.name}: name`} className={cn("ui-input h-8 w-36", errCls(bad("name")))} value={name} onChange={(e) => setName(e.target.value)} />
        {b.system ? (
          <span className="text-[12.5px] text-muted-foreground">Mirrors the meal card: it fills with each load and rolls over.</span>
        ) : (
          <>
            <Select aria-label={`${b.name}: at close`} value={rollover} onChange={edit((v) => setRollover(v as Rollover))} options={ROLLOVER_OPTS} invalid={bad("rollover")} className="w-56" />
            {rollover !== "roll" && (
              <>
                <span className="text-[12.5px] text-muted-foreground">to</span>
                <Select aria-label={`${b.name}: sweeps to`} value={sweepTo} onChange={edit(setSweepTo)} options={sweepOptions.filter((o) => o.value !== b.key)} invalid={bad("sweepTo")} className="w-40" />
              </>
            )}
          </>
        )}
        {(dirty || saved || error) && (
          <span className="ml-auto">
            <SaveRow pending={pending} saved={saved && !dirty} error={error} disabled={!dirty} />
          </span>
        )}
      </form>
    </li>
  );
}

// ── categories ──────────────────────────────────────────────────────────────
export type CategoryView = { id?: number; name: string; kind: "expense" | "income"; bucketKey: BucketKey | null; mealCard: boolean; efatura: EfaturaSector | null; oneOff: boolean; archived: boolean; uses: number };

function CategoryForm({ c, onDone }: { c: CategoryView; onDone: () => void }) {
  const [name, setName] = useState(c.name);
  const [kind, setKind] = useState(c.kind);
  const [bucket, setBucket] = useState<string>(c.bucketKey ?? "flex");
  const [mealCard, setMealCard] = useState(c.mealCard);
  const [efatura, setEfatura] = useState<string>(c.efatura ?? "");
  const [oneOff, setOneOff] = useState(c.oneOff);
  const [archived, setArchived] = useState(c.archived);
  const { pending, error, saved, run, bad } = useSave();
  const id = c.id ?? "new";
  return (
    <form
      className="space-y-3"
      onSubmit={(e) => {
        e.preventDefault();
        run(() => actionSaveCategory({ id: c.id, name, kind, bucket, mealCard, efatura, oneOff, archived }), onDone);
      }}
    >
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <Field id={`c-name-${id}`} label="Name">
          <input id={`c-name-${id}`} required className={cn("ui-input h-8", errCls(bad("name")))} value={name} onChange={(e) => setName(e.target.value)} />
        </Field>
        {!c.id && (
          <Field id={`c-kind-${id}`} label="Kind">
            <Select id={`c-kind-${id}`} value={kind} onChange={(v) => setKind(v as "expense" | "income")} options={[{ value: "expense", label: "Expense" }, { value: "income", label: "Income" }]} className="w-full" />
          </Field>
        )}
        {kind === "expense" && (
          <>
            <Field id={`c-bucket-${id}`} label="Counts in">
              <Select id={`c-bucket-${id}`} value={bucket} onChange={setBucket} options={BUCKET_OPTS} invalid={bad("bucket")} className="w-full" />
            </Field>
            <Field id={`c-sector-${id}`} label="e-fatura sector">
              <Select id={`c-sector-${id}`} value={efatura} onChange={setEfatura} options={SECTOR_OPTS} className="w-full" />
            </Field>
          </>
        )}
      </div>
      <div className="flex flex-wrap gap-x-5 gap-y-2">
        {kind === "expense" && (
          <>
            <Check id={`c-meal-${id}`} checked={mealCard} onChange={setMealCard}>
              The meal card can pay it
            </Check>
            <Check id={`c-oneoff-${id}`} checked={oneOff} onChange={setOneOff}>
              One-off (Can I afford it? takes it from Extras first)
            </Check>
          </>
        )}
        {c.id && (
          <Check id={`c-arch-${id}`} checked={archived} onChange={setArchived}>
            Archived (out of the pickers; its history stays)
          </Check>
        )}
      </div>
      <SaveRow pending={pending} saved={saved} error={error} label={c.id ? "Save" : "Add category"}>
        <button type="button" className="ui-btn" disabled={pending} onClick={onDone}>
          Cancel
        </button>
      </SaveRow>
    </form>
  );
}

export function CategoryRow({ c }: { c: CategoryView }) {
  const [editing, setEditing] = useState(false);
  if (editing)
    return (
      <li className="px-5 py-4">
        <CategoryForm c={c} onDone={() => setEditing(false)} />
      </li>
    );
  return (
    <li className={cn("flex flex-wrap items-center gap-x-3 gap-y-1.5 px-5 py-2.5", c.archived && "opacity-60")}>
      <span className="min-w-[9rem] flex-1 truncate text-[13.5px]">{c.name}</span>
      <span className="flex flex-wrap items-center gap-1.5">
        {c.bucketKey && <BucketPill bucket={c.bucketKey} />}
        {c.mealCard && c.kind === "expense" && <Pill tone="gray">meal card</Pill>}
        {c.efatura && <Pill tone="gray">{SECTOR[c.efatura].label}</Pill>}
        {c.oneOff && <Pill tone="gray">one-off</Pill>}
        {c.archived && <Pill tone="gray">archived</Pill>}
      </span>
      <span className="w-20 text-right text-[12px] tabular-nums text-muted-foreground">{c.uses ? `${c.uses} ${c.uses === 1 ? "use" : "uses"}` : "unused"}</span>
      <button type="button" className="ui-icon-btn size-7" aria-label={`Edit ${c.name}`} data-tip="Edit" onClick={() => setEditing(true)}>
        <IconPencil className="size-3.5" />
      </button>
    </li>
  );
}

export function AddCategory() {
  const [open, setOpen] = useState(false);
  if (!open)
    return (
      <button type="button" className="ui-btn" onClick={() => setOpen(true)}>
        <IconPlus className="size-3.5" />
        Add a category
      </button>
    );
  return <CategoryForm c={{ name: "", kind: "expense", bucketKey: "flex", mealCard: false, efatura: "geral", oneOff: false, archived: false, uses: 0 }} onDone={() => setOpen(false)} />;
}

