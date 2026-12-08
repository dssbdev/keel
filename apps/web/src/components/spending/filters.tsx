"use client";

import Form from "next/form";
import { useEffect, useRef, useState } from "react";
import { Select } from "@/components/fields";
import { IconSearch } from "@/components/icons";

// Spending's filters (SPEC §8.3): period, wallet, category and text, as a GET form so the URL
// holds the view (and global search's ?txn= links keep working). A select applies at once;
// the text applies on Enter.

export type FilterOption = { value: string; label: string; group?: string };

export function SpendingFilters({ show, period, wallet, category, q, periods, wallets, categories }: { show: string; period: string; wallet: string; category: string; q: string; periods: FilterOption[]; wallets: FilterOption[]; categories: FilterOption[] }) {
  const form = useRef<HTMLFormElement>(null);
  // What the selects show: a pick at once, and the URL's view when a link changes it
  // (Clear filters, a bar in "Where it went").
  const [v, setV] = useState({ period, wallet, category });
  useEffect(() => setV({ period, wallet, category }), [period, wallet, category]);
  const pick = (k: keyof typeof v) => (x: string) => {
    setV((o) => ({ ...o, [k]: x }));
    form.current?.requestSubmit();
  };
  const groups = [...new Set(categories.map((c) => c.group ?? ""))];
  return (
    <Form ref={form} action="/spending" scroll={false} className="flex flex-wrap items-center gap-2">
      {show && <input type="hidden" name="show" value={show} />}
      <Select name="period" value={v.period} onChange={pick("period")} options={periods} aria-label="Period" />
      <Select name="wallet" value={v.wallet} onChange={pick("wallet")} options={[{ value: "", label: "Every wallet" }, ...wallets]} aria-label="Wallet" />
      <Select name="category" value={v.category} onChange={pick("category")} options={[{ value: "", label: "Every category" }, ...groups.map((g) => ({ group: g, options: categories.filter((c) => (c.group ?? "") === g) }))]} aria-label="Category" className="max-w-48" />
      <label className="relative min-w-40 flex-1 sm:max-w-64">
        <IconSearch className="pointer-events-none absolute left-2.5 top-1/2 size-3.5 -translate-y-1/2 text-muted-foreground" />
        <input type="search" name="q" defaultValue={q} placeholder="Payee or note" aria-label="Search payee or note" className="ui-input h-8 pl-8" />
      </label>
    </Form>
  );
}
