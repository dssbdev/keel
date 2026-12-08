"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import type { ImportLineView } from "@bt/db/read-imports";
import { tryParseMoney } from "@bt/db/money/parse";
import { actionAccept, actionReject, actionSplit } from "@/app/imports/actions";
import { Select } from "@/components/fields";
import { IconCheck, IconClose, IconPlus } from "@/components/icons";
import { fmtCents } from "@/lib/format";
import { CategorySelect, initialChoice } from "@/components/imports/lines-table";
import { optionsFor, type CategoryOption } from "@/components/imports/options";

// The review panel's decisions for one line: accept (in the chosen category, or confirming
// the matched expected entry), reject, or split across categories. Parts are typed amounts;
// the server reads them with parseMoney and refuses parts that don't add up to the line.

const LABEL = "mb-1.5 block text-[12.5px] text-muted-foreground";
type Part = { categoryId: number | ""; amount: string };

export function LineReview({ line, categories, backHref, startSplit = false }: { line: ImportLineView; categories: CategoryOption[]; backHref: string; startSplit?: boolean }) {
  const router = useRouter();
  const [choice, setChoice] = useState<"match" | number | "">(() => initialChoice(line, categories));
  const [splitting, setSplitting] = useState(startSplit);
  const whole = Math.abs(line.amountCents);
  const [parts, setParts] = useState<Part[]>([{ categoryId: line.suggestedCategoryId ?? "", amount: (whole / 100).toFixed(2) }, { categoryId: "", amount: "" }]);
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const partOptions = optionsFor(line, categories).map((c) => ({ value: String(c.id), label: c.name }));

  const run = (fn: () => Promise<{ ok: true } | { ok: false; error: string }>) =>
    start(async () => {
      setError(null);
      const r = await fn();
      if (!r.ok) return setError(r.error);
      router.replace(backHref, { scroll: false });
    });
  const placed = parts.reduce((s, p) => s + Math.max(0, tryParseMoney(p.amount.trim()) ?? 0), 0);
  const left = whole - placed;
  const setPart = (i: number, patch: Partial<Part>) => setParts((ps) => ps.map((p, j) => (j === i ? { ...p, ...patch } : p)));

  if (line.status !== "new") return null;
  return (
    <div className="space-y-3">
      {!splitting ? (
        <>
          <div>
            <label className={LABEL}>{line.match ? "Confirm or categorise" : "Category"}</label>
            <CategorySelect line={line} categories={categories} value={choice} onChange={setChoice} />
          </div>
          <div className="flex flex-wrap gap-2">
            <button type="button" className="ui-btn-primary" disabled={pending || choice === ""} onClick={() => run(() => actionAccept(line.id, choice as "match" | number, line.suggestedCategoryId))}>
              <IconCheck className="size-3.5" />
              Accept
            </button>
            <button type="button" className="ui-btn" disabled={pending} onClick={() => setSplitting(true)}>
              Split
            </button>
            <button type="button" className="ui-btn" disabled={pending} onClick={() => run(() => actionReject(line.id))}>
              <IconClose className="size-3.5" />
              Reject
            </button>
          </div>
        </>
      ) : (
        <>
          <div className="space-y-2">
            {parts.map((p, i) => (
              <div key={i} className="grid grid-cols-[minmax(0,1fr)_6.5rem_auto] items-center gap-2">
                <Select aria-label={`Part ${i + 1} category`} value={String(p.categoryId)} onChange={(v) => setPart(i, { categoryId: v ? Number(v) : "" })} options={partOptions} placeholder="Category" className="w-full" />
                <input aria-label={`Part ${i + 1} amount`} inputMode="decimal" autoComplete="off" value={p.amount} placeholder="0,00" onChange={(e) => setPart(i, { amount: e.target.value })} className="ui-input h-8 text-right tabular-nums" />
                <button type="button" className="ui-icon-btn" aria-label={`Remove part ${i + 1}`} disabled={parts.length <= 2} onClick={() => setParts((ps) => ps.filter((_, j) => j !== i))}>
                  <IconClose className="size-4" />
                </button>
              </div>
            ))}
          </div>
          <div className="flex items-center justify-between gap-3 text-[12.5px]">
            <button type="button" className="ui-link" onClick={() => setParts((ps) => [...ps, { categoryId: "", amount: left > 0 ? (left / 100).toFixed(2) : "" }])}>
              <IconPlus className="size-3.5" />
              Add a part
            </button>
            <span className={left === 0 ? "text-muted-foreground" : "text-tone-amber"}>{left === 0 ? `Adds up to ${fmtCents(whole)}` : left > 0 ? `${fmtCents(left)} left to place` : `${fmtCents(-left)} over the line`}</span>
          </div>
          <div className="flex flex-wrap gap-2">
            <button type="button" className="ui-btn-primary" disabled={pending || left !== 0} onClick={() => run(() => actionSplit(line.id, parts.map((p) => ({ categoryId: Number(p.categoryId) || 0, amount: p.amount }))))}>
              <IconCheck className="size-3.5" />
              Accept the split
            </button>
            <button type="button" className="ui-btn" disabled={pending} onClick={() => setSplitting(false)}>
              Back
            </button>
          </div>
        </>
      )}
      {error && <p className="text-[12.5px] leading-[18px] text-tone-red">{error}</p>}
    </div>
  );
}
