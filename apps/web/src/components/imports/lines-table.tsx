"use client";

import Link from "next/link";
import { Fragment, useState, useTransition } from "react";
import type { ImportLineView } from "@bt/db/read-imports";
import { actionAccept, actionAcceptAll, actionReject } from "@/app/imports/actions";
import { MerchantMark } from "@/components/avatar";
import { askConfirm, Select, type Options } from "@/components/fields";
import { IconCheck, IconChevronRight, IconClose } from "@/components/icons";
import { Money, Pill, RowText, TD, TH } from "@/components/ui";
import { fmtActor, fmtCents, fmtDate, fmtDay, plural } from "@/lib/format";
import { IMPORT_LINE } from "@/lib/style";
import { cn } from "@/lib/utils";
import { merchantOf, optionsFor, type CategoryOption } from "@/components/imports/options";

// The review queue's table (SPEC §8.4): date, description,
// amount, the suggested category (editable), the match, and Accept / Reject / Review per line.
// A line that matched an expected entry offers that entry first: accepting confirms it. A
// decided line shows its state and, once accepted, a link to the transaction.

type Choice = "match" | number | "";

/** The match first, else the learned category when it fits the line (a rule learned on
 *  money out doesn't fit money in). */
export const initialChoice = (l: ImportLineView, categories: CategoryOption[]): Choice => (l.match ? "match" : l.suggestedCategoryId && optionsFor(l, categories).some((c) => c.id === l.suggestedCategoryId) ? l.suggestedCategoryId : "");

export function MatchCell({ line }: { line: ImportLineView }) {
  if (line.status !== "new") {
    const s = IMPORT_LINE[line.status];
    return <Pill tone={s.tone}>{s.label}</Pill>;
  }
  if (line.duplicate) {
    const d = line.duplicate;
    return (
      <Pill tone="amber" data-tip={`Looks like ${d.payee ?? "a transaction"}, ${fmtCents(d.cents)} on ${fmtDate(d.date)}, ${d.status === "review" ? "waiting for review" : "posted"} by ${fmtActor(d.actor, d.client)}`}>
        possible duplicate
      </Pill>
    );
  }
  if (line.match) return <Pill tone="blue" data-tip={`${line.match.payee ?? "Expected entry"} · ${fmtCents(Math.abs(line.match.cents))} expected ${fmtDate(line.match.date)}`}>expected {fmtDay(line.match.date)}</Pill>;
  if (line.bill) return <Pill tone="gray" data-tip={`The payee matches the bill ${line.bill.name}`}>{line.bill.name}</Pill>;
  return <span className="text-muted-foreground/60">—</span>;
}

export function CategorySelect({ line, categories, value, onChange, className }: { line: ImportLineView; categories: CategoryOption[]; value: Choice; onChange: (v: Choice) => void; className?: string }) {
  const options: Options = [...(line.match ? [{ value: "match", label: `Confirm the expected ${line.match.payee ?? "entry"}` }] : []), ...optionsFor(line, categories).map((c) => ({ value: String(c.id), label: c.name, meta: c.id === line.suggestedCategoryId ? "learned" : undefined }))];
  return <Select aria-label={`Category for ${line.payee}`} value={String(value)} onChange={(v) => onChange(v === "match" ? "match" : v ? Number(v) : "")} options={options} placeholder="Pick a category" className={cn("w-full min-w-40", className)} />;
}

function Row({ line, categories, reviewHref, selected }: { line: ImportLineView; categories: CategoryOption[]; reviewHref: string; selected: boolean }) {
  const [choice, setChoice] = useState<Choice>(() => initialChoice(line, categories));
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const isNew = line.status === "new";
  const run = (fn: () => Promise<{ ok: true } | { ok: false; error: string }>) =>
    start(async () => {
      setError(null);
      const r = await fn();
      if (!r.ok) setError(r.error);
    });
  const income = line.amountCents > 0;
  return (
    <Fragment>
      <tr className={cn("border-t transition-colors", selected ? "bg-accent/60" : "hover:bg-accent/40", !isNew && "text-muted-foreground")}>
        <td className={cn(TD, "whitespace-nowrap text-[13px] tabular-nums")}>{fmtDate(line.date)}</td>
        <td className={cn(TD, "min-w-56 max-w-80")}>
          <Link href={reviewHref} scroll={false} className="flex min-w-0 items-center gap-3">
            <MerchantMark name={merchantOf(line.payee)} />
            <RowText title={line.payee} meta={[line.walletName, line.fileName, line.balanceCents != null ? `balance ${fmtCents(line.balanceCents)}` : null]} />
          </Link>
        </td>
        <td className={cn(TD, "text-right text-[13.5px]")}>
          <Money cents={line.amountCents} sign={income} tone={income ? "green" : undefined} />
        </td>
        <td className={cn(TD, "min-w-44")}>{isNew ? <CategorySelect line={line} categories={categories} value={choice} onChange={setChoice} /> : <span className="text-muted-foreground/60">—</span>}</td>
        <td className={TD}>
          <MatchCell line={line} />
        </td>
        <td className={cn(TD, "whitespace-nowrap text-right")}>
          {isNew ? (
            <span className="inline-flex items-center gap-1.5">
              <button type="button" className="ui-btn" disabled={pending || choice === ""} data-tip={choice === "match" ? "Confirm the expected entry with this amount and date" : "Post it in this category and remember the payee"} onClick={() => run(() => actionAccept(line.id, choice as "match" | number, line.suggestedCategoryId))}>
                <IconCheck className="size-3.5" />
                Accept
              </button>
              <Link href={`${reviewHref}&split=1`} scroll={false} className="ui-btn" data-tip="Split it across categories">
                Split
              </Link>
              <button type="button" className="ui-icon-btn" disabled={pending} aria-label={`Reject ${line.payee}`} data-tip="Reject: it stays rejected and is never asked about again" onClick={() => run(() => actionReject(line.id))}>
                <IconClose className="size-4" />
              </button>
              <Link href={reviewHref} scroll={false} className="ui-icon-btn" aria-label={`Review ${line.payee}`} data-tip="Review: the statement row, the match, a possible duplicate">
                <IconChevronRight className="size-4" />
              </Link>
            </span>
          ) : line.status === "accepted" && line.txnId ? (
            <Link href={`/spending?txn=${line.txnId}`} className="ui-link">
              Open
            </Link>
          ) : null}
        </td>
      </tr>
      {error && (
        <tr>
          <td colSpan={6} className="px-5 pb-3 text-right text-[12.5px] text-tone-red">
            {error}
          </td>
        </tr>
      )}
    </Fragment>
  );
}

export function LinesTable({ lines, categories, base, selectedId }: { lines: ImportLineView[]; categories: CategoryOption[]; base: string; selectedId: number | null }) {
  const sep = base.includes("?") ? "&" : "?";
  return (
    <div className="overflow-x-auto">
      <table className="w-full min-w-[860px] border-collapse text-sm">
        <thead>
          <tr>
            <th className={TH}>Date</th>
            <th className={TH}>Description</th>
            <th className={cn(TH, "text-right")}>Amount</th>
            <th className={TH}>Category</th>
            <th className={TH}>Match</th>
            <th className={cn(TH, "text-right")}>
              <span className="sr-only">Decide</span>
            </th>
          </tr>
        </thead>
        <tbody>
          {lines.map((l) => (
            <Row key={`${l.id}-${l.status}-${l.suggestedCategoryId}-${l.match?.txnId}`} line={l} categories={categories} reviewHref={`${base}${sep}line=${l.id}`} selected={l.id === selectedId} />
          ))}
        </tbody>
      </table>
    </div>
  );
}

/** "Accept all suggested": every line here with a match or a learned category, possible
 *  duplicates left alone. The view's one gold button. */
export function AcceptAll({ ids, count }: { ids: number[]; count: number }) {
  const [pending, start] = useTransition();
  const [said, setSaid] = useState<string | null>(null);
  if (!count) return null;
  const go = async () => {
    if (!(await askConfirm({ title: `Accept ${plural(count, "line")}?`, body: "Each posts now with its match or learned category, as one batch you can undo.", confirm: `Accept ${plural(count, "line")}` }))) return;
    start(async () => {
      const r = await actionAcceptAll(ids);
      setSaid(r.ok ? `Accepted ${plural(r.accepted, "line")}${r.refused.length ? `; ${r.refused.length} refused: ${r.refused[0]}` : ""}.` : r.error);
    });
  };
  return (
    <span className="inline-flex flex-wrap items-center justify-end gap-2">
      {said && <span className="text-[12.5px] text-muted-foreground">{said}</span>}
      <button type="button" className="ui-btn-brand" disabled={pending} onClick={go}>
        <IconCheck className="size-3.5" />
        Accept all suggested
        <span className="tabular-nums opacity-80">{count}</span>
      </button>
    </span>
  );
}
