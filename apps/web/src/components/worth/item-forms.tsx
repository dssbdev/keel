"use client";

import { useCallback, useEffect, useState, useTransition } from "react";
import { DEPRECIATION, ITEM_CATEGORIES, type ItemCategory, type ItemMethod } from "@bt/schema";
import { tryParseMoney } from "@bt/db/money/parse";
import { actionSaveItem } from "@/app/worth/actions";
import { DateField, Select } from "@/components/fields";
import { IconBag, IconPencil, IconPlus } from "@/components/icons";
import { Field, Sheet, SheetActions } from "@/components/portfolio/sheet";
import { fmtCents } from "@/lib/format";
import { CATEGORY_LABEL, METHOD_LABEL } from "./labels";

// Items (SPEC §3.15): add or edit one thing the owner owns. Life and residual left empty keep the
// category's defaults (DEPRECIATION), shown as placeholders; "other" keeps its price.

export type FormItem = { id: number; name: string; category: ItemCategory; boughtOn: string; priceCents: number; method: ItemMethod; lifeMonths: number | null; residualCents: number | null; manualCents: number | null; manualOn: string | null; uses: number | null; warrantyUntil: string | null; soldOn: string | null; soldCents: number | null; note: string | null; txnId: number | null };


const OPEN_EVENT = "bt:item-form";
const openItemForm = (item: FormItem | null) => window.dispatchEvent(new CustomEvent<FormItem | null>(OPEN_EVENT, { detail: item }));

export function ItemFormButton({ item, label }: { item?: FormItem; label: string }) {
  if (item)
    return (
      <button type="button" onClick={() => openItemForm(item)} aria-label={label} data-tip={label} className="ui-icon-btn">
        <IconPencil className="size-4" />
      </button>
    );
  return (
    <button type="button" onClick={() => openItemForm(null)} className="ui-btn">
      <IconPlus className="size-4" />
      {label}
    </button>
  );
}

const money = (c: number | null | undefined) => (c == null ? "" : fmtCents(c));

export function ItemForms({ today }: { today: string }) {
  const [open, setOpen] = useState<{ item: FormItem | null } | null>(null);
  const [category, setCategory] = useState<ItemCategory>("electronics");
  const [method, setMethod] = useState<ItemMethod>("straight_line");
  const [price, setPrice] = useState("");
  const [error, setError] = useState<{ msg: string; field?: string } | null>(null);
  const [toast, setToast] = useState<string | null>(null);
  const [pending, start] = useTransition();

  useEffect(() => {
    const show = (e: Event) => {
      const item = (e as CustomEvent<FormItem | null>).detail;
      setOpen({ item });
      setCategory(item?.category ?? "electronics");
      setMethod(item?.method ?? "straight_line");
      setPrice(money(item?.priceCents));
      setError(null);
    };
    window.addEventListener(OPEN_EVENT, show);
    return () => window.removeEventListener(OPEN_EVENT, show);
  }, []);
  useEffect(() => {
    if (!toast) return;
    const t = setTimeout(() => setToast(null), 4000);
    return () => clearTimeout(t);
  }, [toast]);
  const close = useCallback(() => setOpen(null), []);

  if (!open)
    return toast ? (
      <div role="status" className="overlay-enter fixed bottom-[calc(env(safe-area-inset-bottom,0px)+4.5rem)] left-1/2 z-[95] max-w-[calc(100vw-2rem)] -translate-x-1/2 truncate rounded-[12px] bg-ink px-3.5 py-2 text-[13px] text-ink-foreground shadow-pop md:bottom-6">
        {toast}
      </div>
    ) : null;

  const it = open.item;
  const dep = DEPRECIATION[category];
  const priceCents = tryParseMoney(price);
  const residualDefault = dep && priceCents ? fmtCents(Math.round((priceCents * dep.residualPct) / 100)) : dep ? `${dep.residualPct}% of the price` : "";
  const err = (f: string) => (error?.field === f ? error.msg : null);
  const submit = (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const data = new FormData(e.currentTarget);
    setError(null);
    start(async () => {
      const r = await actionSaveItem(data);
      if (!r.ok) return setError({ msg: r.error, field: r.field });
      setOpen(null);
      setToast(r.message);
    });
  };
  const known = ["name", "category", "method", "boughtOn", "price", "residual", "manual", "sold", "soldOn", "lifeMonths", "uses"];

  return (
    <Sheet title={it ? `Edit ${it.name}` : "Add an item"} icon={<IconBag />} onClose={close}>
      <form onSubmit={submit} className="space-y-3">
        {it && <input type="hidden" name="id" value={it.id} />}
        {it?.txnId != null && <input type="hidden" name="txnId" value={it.txnId} />}
        {it?.manualCents != null && <input type="hidden" name="manualWas" value={it.manualCents} />}
        {it?.manualOn && <input type="hidden" name="manualOn" value={it.manualOn} />}
        <div className="grid grid-cols-[minmax(0,1fr)] gap-3 sm:grid-cols-2">
          <Field label="Name" htmlFor="it-name" error={err("name")} className="sm:col-span-2">
            <input id="it-name" name="name" required autoFocus={!it} defaultValue={it?.name} autoComplete="off" className="ui-input h-8" />
          </Field>
          <Field label="Category" htmlFor="it-category" error={err("category")}>
            <Select
              id="it-category"
              name="category"
              value={category}
              onChange={(v) => {
                const c = v as ItemCategory;
                setCategory(c);
                if (!it) setMethod(DEPRECIATION[c] ? "straight_line" : "none");
              }}
              options={ITEM_CATEGORIES.map((c) => ({ value: c, label: CATEGORY_LABEL[c] }))}
              className="w-full"
            />
          </Field>
          <Field label="Bought on" htmlFor="it-bought" error={err("boughtOn")}>
            <DateField id="it-bought" name="boughtOn" defaultValue={it?.boughtOn ?? today} max={today} />
          </Field>
          <Field label="Paid (€)" htmlFor="it-price" error={err("price")}>
            <input id="it-price" name="price" inputMode="decimal" required value={price} onChange={(e) => setPrice(e.target.value)} autoComplete="off" className="ui-input h-8 tabular-nums" />
          </Field>
          <Field label="Value" htmlFor="it-method" error={err("method")}>
            <Select id="it-method" name="method" value={method} onChange={(v) => setMethod(v as ItemMethod)} options={(Object.keys(METHOD_LABEL) as ItemMethod[]).map((m) => ({ value: m, label: METHOD_LABEL[m] }))} className="w-full" />
          </Field>
          {method === "straight_line" && (
            <>
              <Field label="Life (months)" htmlFor="it-life" error={err("lifeMonths")} hint={dep ? `Empty: ${dep.lifeMonths}, the ${CATEGORY_LABEL[category].toLowerCase()} default.` : "Empty: it keeps its price."}>
                <input id="it-life" name="lifeMonths" inputMode="numeric" defaultValue={it?.lifeMonths ?? ""} placeholder={dep ? String(dep.lifeMonths) : ""} autoComplete="off" className="ui-input h-8 tabular-nums" />
              </Field>
              <Field label="Worth at the end (€)" htmlFor="it-residual" error={err("residual")} hint={dep ? `Empty: ${residualDefault}.` : undefined}>
                <input id="it-residual" name="residual" inputMode="decimal" defaultValue={money(it?.residualCents)} placeholder={dep && priceCents ? residualDefault : ""} autoComplete="off" className="ui-input h-8 tabular-nums" />
              </Field>
            </>
          )}
          {method === "manual" && (
            <Field label="Worth now (€)" htmlFor="it-manual" error={err("manual")}>
              <input id="it-manual" name="manual" inputMode="decimal" defaultValue={money(it?.manualCents)} autoComplete="off" className="ui-input h-8 tabular-nums" />
            </Field>
          )}
          <Field label="Times used" htmlFor="it-uses" error={err("uses")} hint="Optional: gives the cost per use.">
            <input id="it-uses" name="uses" inputMode="numeric" defaultValue={it?.uses ?? ""} autoComplete="off" className="ui-input h-8 tabular-nums" />
          </Field>
          <Field label="Warranty until" htmlFor="it-warranty">
            <DateField id="it-warranty" name="warrantyUntil" defaultValue={it?.warrantyUntil ?? ""} clearable />
          </Field>
          {it && (
            <>
              <Field label="Sold on" htmlFor="it-soldon" error={err("soldOn")}>
                <DateField id="it-soldon" name="soldOn" defaultValue={it.soldOn ?? ""} max={today} clearable />
              </Field>
              <Field label="Sold for (€)" htmlFor="it-sold" error={err("sold")}>
                <input id="it-sold" name="sold" inputMode="decimal" defaultValue={money(it.soldCents)} autoComplete="off" className="ui-input h-8 tabular-nums" />
              </Field>
            </>
          )}
          <Field label="Note" htmlFor="it-note" className="sm:col-span-2">
            <input id="it-note" name="note" defaultValue={it?.note ?? ""} autoComplete="off" className="ui-input h-8" />
          </Field>
        </div>
        {error && !known.includes(error.field ?? "") && <p className="text-[12.5px] text-tone-red">{error.msg}</p>}
        <SheetActions pending={pending} label={it ? "Save" : "Add item"} onCancel={close} />
      </form>
    </Sheet>
  );
}
