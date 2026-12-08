"use client";

import Link from "next/link";
import { useEffect, useMemo, useState, useTransition } from "react";
import { BUCKET_KEYS, type BucketKey } from "@bt/schema";
import { tryParseMoney } from "@bt/db/money/parse";
import { actionQuickAdd, quickAddOptions, suggestFor, type QuickAddField, type QuickAddOptions } from "@/app/actions";
import { IconClose, IconPlus, IconReceipt } from "@/components/icons";
import { Card, CardHeader, Tile } from "@/components/ui";
import { Checkbox, DateField, Select, type Options } from "@/components/fields";
import { fmtCents, plural } from "@/lib/format";
import { BUCKET, SECTOR } from "@/lib/style";
import { cn } from "@/lib/utils";

// Quick add (SPEC §4.1, DESIGN.md "Phone"): one entry form in two places. "+ New" in the
// header opens it as a sheet from any page ("N" from the keyboard): a bottom sheet on a phone,
// a small dialog on a desktop. Today carries it inline as "Log a payment". Typing "12,40
// lunch" in the amount fills the amount and the label, and the label asks for the learned
// category; a meal-card category (food) picks the meal card when its balance covers the
// amount. "Asked for my NIF" starts ticked (the usual case) and marks the receipt
// for the e-fatura meters. Everything posts through actionQuickAdd → the ledger.

const OPEN_EVENT = "bt:quick-add";

/** What a page may preset when it opens the sheet ("Add to goal", "Log income"). */
export type QuickAddPrefill = { kind?: "expense" | "income"; amount?: string; payee?: string; walletId?: number; categoryId?: number; goalId?: number; date?: string };

/** Opens the quick-add sheet from anywhere, optionally preset. */
export const openQuickAdd = (prefill: QuickAddPrefill = {}) => window.dispatchEvent(new CustomEvent<QuickAddPrefill>(OPEN_EVENT, { detail: prefill }));

/** The header's "+ New" (charcoal: the page keeps its one gold button). */
export function QuickAddButton({ className }: { className?: string }) {
  return (
    <button type="button" onClick={() => openQuickAdd()} data-tip="Add an expense or income (N)" className={cn("ui-btn-primary px-2.5", className)}>
      <IconPlus className="size-4" />
      New
    </button>
  );
}

/** "12,40 lunch" → { amount: "12,40", rest: "lunch" }; also "€12 lunch" and "12 € lunch".
 *  Null unless the first part reads as money (parseMoney decides). */
function splitAmount(text: string): { amount: string; rest: string } | null {
  const m = /^\s*(€?\s?[-+]?\d[\d.,]*\s?€?)(?:\s+(\S.*))?$/.exec(text);
  if (!m || tryParseMoney(m[1]!.trim()) == null) return null;
  return { amount: m[1]!.trim(), rest: (m[2] ?? "").trim() };
}

const defaultWallet = (o: QuickAddOptions) => (o.wallets.find((w) => w.kind === "bank") ?? o.wallets.find((w) => w.kind !== "meal_card") ?? o.wallets[0])?.id ?? null;

const LABEL = "mb-1.5 block text-[12.5px] text-muted-foreground";

/** What was just logged: the amount, the category and the label, one line. */
type Logged = { id: number; line: string };

/** The sheet itself: mounted once, in the layout. */
export function QuickAdd() {
  // null = closed; each opening mounts a fresh form (the key) with its preset.
  const [prefill, setPrefill] = useState<QuickAddPrefill | null>(null);
  const [opening, setOpening] = useState(0);
  const [toast, setToast] = useState<string | null>(null);

  // Open: from the button or a page (event, with an optional preset) or the N key.
  useEffect(() => {
    const show = (p: QuickAddPrefill) => {
      setPrefill(p);
      setOpening((n) => n + 1);
    };
    const onEvent = (e: Event) => show((e as CustomEvent<QuickAddPrefill>).detail ?? {});
    const onKey = (e: KeyboardEvent) => {
      if (e.key.toLowerCase() !== "n" || e.metaKey || e.ctrlKey || e.altKey) return;
      const t = e.target as HTMLElement;
      if (t.isContentEditable || ["INPUT", "TEXTAREA", "SELECT"].includes(t.tagName) || document.querySelector("[role=dialog]")) return;
      e.preventDefault();
      show({});
    };
    window.addEventListener(OPEN_EVENT, onEvent);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener(OPEN_EVENT, onEvent);
      window.removeEventListener("keydown", onKey);
    };
  }, []);

  useEffect(() => {
    if (!toast) return;
    const t = setTimeout(() => setToast(null), 3200);
    return () => clearTimeout(t);
  }, [toast]);

  if (!prefill)
    return toast ? (
      <div role="status" className="overlay-enter fixed bottom-[calc(env(safe-area-inset-bottom,0px)+4.5rem)] left-1/2 z-[95] max-w-[calc(100vw-2rem)] -translate-x-1/2 truncate rounded-[12px] bg-ink px-3.5 py-2 text-[13px] text-ink-foreground shadow-pop md:bottom-6">
        {toast}
      </div>
    ) : null;

  const close = () => setPrefill(null);

  return (
    <div role="dialog" aria-modal aria-label="New entry" className="fixed inset-0 z-[90]" onKeyDown={(e) => e.key === "Escape" && close()}>
      <div className="overlay-enter absolute inset-0 bg-black/25" onClick={close} />
      <EntryForm
        key={opening}
        variant="sheet"
        prefill={prefill}
        onCancel={close}
        onDone={(d) => {
          close();
          setToast(`Added ${d.line}`);
        }}
      />
    </div>
  );
}

/** Today's "Log a payment": the same form inline. It clears itself after each entry and says
 *  what it logged, with a link to the entry in Spending. */
export function LogCard({ initial }: { initial: QuickAddOptions }) {
  const [round, setRound] = useState(0);
  const [logged, setLogged] = useState<Logged | null>(null);
  return (
    <EntryForm
      key={round}
      variant="card"
      initial={initial}
      logged={logged}
      onDone={(d) => {
        setLogged(d);
        setRound((n) => n + 1);
      }}
    />
  );
}

function EntryForm({ variant, prefill = {}, initial = null, logged = null, onDone, onCancel }: { variant: "sheet" | "card"; prefill?: QuickAddPrefill; initial?: QuickAddOptions | null; logged?: Logged | null; onDone: (d: Logged) => void; onCancel?: () => void }) {
  const sheet = variant === "sheet";
  const [opts, setOpts] = useState<QuickAddOptions | null>(initial);
  const [kind, setKind] = useState<"expense" | "income">(prefill.kind ?? "expense");
  const [amount, setAmount] = useState(prefill.amount ?? "");
  const [payee, setPayee] = useState(prefill.payee ?? "");
  const [walletId, setWalletId] = useState<number | null>(prefill.walletId ?? (initial ? defaultWallet(initial) : null));
  const [walletTouched, setWalletTouched] = useState(prefill.walletId != null);
  const [categoryId, setCategoryId] = useState<number | null>(prefill.categoryId ?? null);
  const [categoryTouched, setCategoryTouched] = useState(prefill.categoryId != null);
  const [date, setDate] = useState(prefill.date ?? initial?.today ?? "");
  const [goalId, setGoalId] = useState<number | null>(prefill.goalId ?? null);
  const [nif, setNif] = useState(true);
  const [suggestion, setSuggestion] = useState<{ categoryId: number; hits: number } | null>(null);
  const [error, setError] = useState<{ msg: string; field?: QuickAddField } | null>(null);
  const [pending, start] = useTransition();

  // Fresh options (balances move) every time the form mounts.
  useEffect(() => {
    let live = true;
    quickAddOptions()
      .then((o) => {
        if (!live) return;
        setOpts(o);
        setDate((d) => d || o.today);
        setWalletId((w) => w ?? defaultWallet(o));
      })
      .catch(() => live && setError({ msg: "Could not load wallets and categories. Is the database there?" }));
    return () => {
      live = false;
    };
  }, []);

  const split = splitAmount(amount);
  const cents = split ? tryParseMoney(split.amount) : null;
  const categories = useMemo(() => (opts?.categories ?? []).filter((c) => c.kind === kind), [opts, kind]);
  const category = categories.find((c) => c.id === categoryId) ?? null;
  const meal = opts?.wallets.find((w) => w.kind === "meal_card") ?? null;
  // What the suggestion reads: the label field, or the words typed after the amount.
  const lookup = payee.trim() || split?.rest || "";

  // The learned category for the label (unless the owner picked one).
  useEffect(() => {
    if (categoryTouched || lookup.length < 2) return;
    let live = true;
    const t = setTimeout(() => {
      suggestFor(lookup).then((s) => {
        if (!live || !s || !opts?.categories.some((c) => c.id === s.categoryId && c.kind === kind)) return;
        setSuggestion(s);
        setCategoryId(s.categoryId);
      });
    }, 280);
    return () => {
      live = false;
      clearTimeout(t);
    };
  }, [lookup, categoryTouched, kind, opts]);

  // The meal card when the category is food and its balance covers the amount; back to the
  // bank when it no longer fits. Never overrides a wallet the owner picked.
  useEffect(() => {
    if (!opts || walletTouched || !meal) return;
    const fits = kind === "expense" && !!category?.mealCard && cents != null && meal.balanceCents >= Math.abs(cents);
    if (fits && walletId !== meal.id) setWalletId(meal.id);
    else if (!fits && walletId === meal.id) setWalletId(defaultWallet(opts));
  }, [opts, walletTouched, meal, kind, category, cents, walletId]);

  // "12,40 lunch" settles into its two fields when the amount loses focus.
  const settle = () => {
    if (!split?.rest) return;
    setAmount(split.amount);
    if (!payee.trim()) setPayee(split.rest);
  };

  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    const a = split?.rest ? split.amount : amount;
    const p = payee.trim() || split?.rest || "";
    start(async () => {
      const r = await actionQuickAdd({ kind, amount: a, payee: p, walletId, categoryId, date, goalId, nif: kind === "expense" ? nif : null });
      if (!r.ok) {
        setError({ msg: r.error, field: r.field });
        return;
      }
      onDone({ id: r.id, line: [fmtCents(r.cents, { sign: true }), category?.name, p || null].filter(Boolean).join(" · ") });
    });
  };

  // Ids stay unique while the sheet is open over Today's card.
  const id = (k: string) => `${sheet ? "qa" : "lp"}-${k}`;
  const fieldError = (f: QuickAddField) => error?.field === f && <p className="mt-1 text-[12.5px] text-tone-red">{error.msg}</p>;

  // Expense categories grouped by bucket, in the buckets' order; income is one flat list.
  const groups = kind === "expense" ? BUCKET_KEYS.map((k) => ({ key: k, label: BUCKET[k].label, items: categories.filter((c) => c.bucketKey === k) })).filter((g) => g.items.length) : [];
  const ungrouped = kind === "expense" ? categories.filter((c) => !c.bucketKey || !BUCKET_KEYS.includes(c.bucketKey as BucketKey)) : categories;
  const categoryOptions: Options = [...groups.map((g) => ({ group: g.label, options: g.items.map((c) => ({ value: String(c.id), label: c.name })) })), ...ungrouped.map((c) => ({ value: String(c.id), label: c.name }))];

  // The one sentence under the wallet: what the meal card can cover.
  const mealLine =
    meal && kind === "expense" && (walletId === meal.id || category?.mealCard)
      ? cents != null && meal.balanceCents < Math.abs(cents)
        ? `${meal.name} has ${fmtCents(meal.balanceCents)}, not enough for this.`
        : walletId === meal.id
          ? `${meal.name} has ${fmtCents(meal.balanceCents)}${cents != null ? `: ${fmtCents(meal.balanceCents - Math.abs(cents))} left after this` : ""}.`
          : null
      : null;

  const kindSeg = (
    <div className={cn("ui-seg", sheet && "ml-auto")} role="radiogroup" aria-label="Kind">
      {(["expense", "income"] as const).map((k) => (
        <button
          key={k}
          type="button"
          role="radio"
          aria-checked={kind === k}
          onClick={() => {
            if (k === kind) return;
            setKind(k);
            setCategoryId(null);
            setCategoryTouched(false);
            setSuggestion(null);
          }}
          className={cn("ui-seg-item", kind === k && "ui-seg-active")}
        >
          {k === "expense" ? "Expense" : "Income"}
        </button>
      ))}
    </div>
  );

  const amountField = (
    <div className="min-w-0">
      <label htmlFor={id("amount")} className={LABEL}>
        Amount
      </label>
      <input
        id={id("amount")}
        autoFocus={sheet}
        autoComplete="off"
        inputMode="decimal"
        enterKeyHint="next"
        placeholder={sheet ? "12,40 lunch" : "14,50"}
        value={amount}
        onChange={(e) => setAmount(e.target.value)}
        onBlur={settle}
        aria-invalid={error?.field === "amount" || undefined}
        className="ui-input h-11 text-[20px] tabular-nums"
      />
      {fieldError("amount")}
    </div>
  );

  const payeeField = (
    <div className="min-w-0">
      <label htmlFor={id("payee")} className={LABEL}>
        Label
      </label>
      <input id={id("payee")} autoComplete="off" placeholder={kind === "income" ? "Salary, a sale, a refund" : "Sushi at Kampai, Continente"} value={payee} onChange={(e) => setPayee(e.target.value)} className={cn("ui-input", sheet ? "h-8" : "h-11")} />
      {fieldError("payee")}
    </div>
  );

  const categoryField = (
    <div className="min-w-0">
      <label htmlFor={id("category")} className={LABEL}>
        Category
      </label>
      <Select
        id={id("category")}
        value={categoryId ? String(categoryId) : ""}
        onChange={(v) => {
          setCategoryId(v ? Number(v) : null);
          setCategoryTouched(true);
        }}
        options={categoryOptions}
        placeholder={opts ? "Pick one" : "Loading…"}
        invalid={error?.field === "category"}
        className="w-full"
      />
      {suggestion && suggestion.categoryId === categoryId && !categoryTouched && <p className="mt-1 text-[12.5px] text-muted-foreground">Learned from {plural(suggestion.hits, "earlier entry", "earlier entries")}.</p>}
      {fieldError("category")}
    </div>
  );

  const walletField = (
    <div className="min-w-0">
      <label htmlFor={id("wallet")} className={LABEL}>
        {kind === "income" ? "Paid into" : "Paid from"}
      </label>
      <Select
        id={id("wallet")}
        value={walletId ? String(walletId) : ""}
        onChange={(v) => {
          setWalletId(v ? Number(v) : null);
          setWalletTouched(true);
        }}
        options={(opts?.wallets ?? []).map((w) => ({ value: String(w.id), label: w.name, meta: fmtCents(w.balanceCents) }))}
        placeholder={opts ? "Pick one" : "Loading…"}
        invalid={error?.field === "wallet"}
        className="w-full"
      />
      {mealLine && <p className="mt-1 text-[12.5px] text-muted-foreground">{mealLine}</p>}
      {fieldError("wallet")}
    </div>
  );

  const dateField = (
    <div className="min-w-0">
      <label htmlFor={id("date")} className={LABEL}>
        Date
      </label>
      <DateField id={id("date")} value={date} max={opts?.today} onChange={setDate} invalid={error?.field === "date"} />
      {fieldError("date")}
    </div>
  );

  const goalField = opts && opts.goals.length > 0 && (
    <div className="min-w-0">
      <label htmlFor={id("goal")} className={LABEL}>
        Goal
      </label>
      <Select id={id("goal")} value={goalId ? String(goalId) : ""} onChange={(v) => setGoalId(v ? Number(v) : null)} options={[{ value: "", label: "No goal" }, ...opts.goals.map((g) => ({ value: String(g.id), label: g.name }))]} className="w-full" />
      {fieldError("goal")}
    </div>
  );

  // The receipt flag, with the e-fatura sector the category files it under.
  const nifField = kind === "expense" && (
    <Checkbox checked={nif} onChange={setNif}>
      Asked for my NIF
      {nif && category?.efatura && <span className="truncate text-[12.5px] text-muted-foreground">· e-fatura: {SECTOR[category.efatura].label}</span>}
    </Checkbox>
  );

  const submitLabel = pending ? (sheet ? "Adding…" : "Logging…") : kind === "income" ? (sheet ? "Add income" : "Log income") : sheet ? "Add expense" : "Log expense";
  const generalError = error && !error.field && <p className="text-[12.5px] text-tone-red">{error.msg}</p>;

  if (!sheet)
    return (
      <Card className="p-5">
        <CardHeader icon={<IconReceipt />} title={kind === "income" ? "Log income" : "Log a payment"} right={kindSeg} />
        <form onSubmit={submit} className="mt-4 space-y-3">
          <div className="grid grid-cols-[minmax(0,1fr)] gap-3 sm:grid-cols-[11rem_minmax(0,1fr)]">
            {amountField}
            {payeeField}
          </div>
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_10rem]">
            {categoryField}
            {walletField}
            <div className="col-span-2 sm:col-span-1">{dateField}</div>
          </div>
          <div className="flex flex-wrap items-center gap-x-4 gap-y-2.5">
            {nifField}
            <button type="submit" className="ui-btn-primary ml-auto" disabled={pending || !opts}>
              {submitLabel}
            </button>
          </div>
          {generalError}
          {logged && (
            <p role="status" className="ui-note">
              Logged {logged.line}.{" "}
              <Link href={`/spending?txn=${logged.id}`} className="underline underline-offset-2 hover:text-foreground">
                Open it in Spending
              </Link>
            </p>
          )}
        </form>
      </Card>
    );

  return (
    <form
      onSubmit={submit}
      className="sheet-enter absolute inset-x-0 bottom-0 max-h-[92dvh] overflow-y-auto rounded-t-[20px] bg-popover p-5 pb-[calc(env(safe-area-inset-bottom,0px)+1.25rem)] text-popover-foreground shadow-pop md:inset-x-auto md:bottom-auto md:left-1/2 md:top-[max(1rem,10vh)] md:w-[460px] md:-translate-x-1/2 md:rounded-[16px] md:pb-5"
    >
      <div className="mb-4 flex items-center gap-2.5">
        <Tile icon={<IconPlus />} />
        <h2 className="text-[15px] font-medium tracking-[-0.01em]">New entry</h2>
        {kindSeg}
        <button type="button" onClick={onCancel} aria-label="Close" data-tip="Close (Esc)" className="ui-icon-btn -mr-1.5">
          <IconClose className="size-4" />
        </button>
      </div>

      <div className="space-y-3">
        {amountField}
        {payeeField}
        <div className="grid grid-cols-[minmax(0,1fr)] gap-3 sm:grid-cols-2">
          {categoryField}
          {walletField}
        </div>
        <div className="grid grid-cols-2 gap-3">
          {dateField}
          {goalField}
        </div>
        {nifField}
        {generalError}
        <div className="flex items-center justify-end gap-2 pt-1">
          <button type="button" className="ui-btn" disabled={pending} onClick={onCancel}>
            Cancel
          </button>
          <button type="submit" className="ui-btn-primary" disabled={pending || !opts}>
            {submitLabel}
          </button>
        </div>
      </div>
    </form>
  );
}
