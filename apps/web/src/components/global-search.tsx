"use client";

import { useEffect, useMemo, useRef, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { searchAll, type SearchResults, type SearchTxn } from "@/lib/search";
import { IconBag, IconBills, IconChevronRight, IconClose, IconGoal, IconSearch } from "@/components/icons";
import { MerchantMark } from "@/components/avatar";
import { NAV } from "@/components/nav-items";
import { Empty, Money, RowText, Tile } from "@/components/ui";
import { fmtCents, fmtDate } from "@/lib/format";
import { GOAL_STATUS, TXN_KIND, TXN_STATUS, WISH_STATUS, fold } from "@/lib/style";
import { cn } from "@/lib/utils";
import type { GoalStatus, TxnKind, TxnStatus, WishStatus } from "@bt/schema";

// ⌘K: one palette for the whole app (Beacon's search palette, money content). The trigger in
// the header and the phone's search button open it through a window event, so neither needs
// to share state with it; Ctrl K / ⌘K and "/" open it from anywhere. Before you type it lists
// every page; from two letters it searches transactions (payee, note, or an exact amount),
// goals, bills and wishes through searchAll, all driven by the same keyboard.

const OPEN_EVENT = "bt:search-open";

/** Opens the palette from anywhere (a button, a shortcut). */
export const openSearch = () => window.dispatchEvent(new Event(OPEN_EVENT));

// Key cap: sans, a hairline "key edge" underneath.
const KBD = "inline-flex h-[18px] min-w-[18px] items-center justify-center rounded-[5px] bg-muted px-1 font-sans text-[10.5px] font-medium leading-none text-muted-foreground shadow-[inset_0_-1px_0_var(--border)]";

function useModKey() {
  const [mac, setMac] = useState(false);
  useEffect(() => setMac(/Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent)), []);
  return mac ? "⌘K" : "Ctrl K";
}

/** The header's search button. `compact` is the phone's icon button. */
export function SearchTrigger({ compact = false, className }: { compact?: boolean; className?: string }) {
  const key = useModKey();
  if (compact)
    return (
      <button type="button" onClick={openSearch} aria-label="Search" className={cn("ui-icon-btn", className)}>
        <IconSearch className="size-[18px]" />
      </button>
    );
  return (
    <button
      type="button"
      onClick={openSearch}
      aria-label={`Search everywhere (${key})`}
      className={cn("flex h-8 min-w-0 cursor-pointer items-center gap-2 rounded-[10px] border border-input bg-card pl-2.5 pr-1.5 text-[13px] text-muted-foreground transition-colors hover:bg-accent hover:text-foreground", className)}
    >
      <IconSearch className="size-3.5 shrink-0" />
      <span className="min-w-0 flex-1 truncate text-left">Search</span>
      <kbd className={KBD}>{key}</kbd>
    </button>
  );
}

const PAGES = NAV.flatMap((g) => g.items.map((i) => ({ ...i, group: g.label })));
const GROUP_LIMIT = 6;

type Row = { key: string; href: string; idx: number; node: React.ReactNode };
type Group = { key: string; label: string; hint?: string; rows: Row[] };

/** The palette itself: mounted once, in the layout. */
export function GlobalSearch() {
  const router = useRouter();
  const key = useModKey();
  const [open, setOpen] = useState(false);
  const [q, setQ] = useState("");
  const [results, setResults] = useState<SearchResults | null>(null);
  const [highlight, setHighlight] = useState(0);
  const [pending, start] = useTransition();
  const listRef = useRef<HTMLDivElement>(null);
  const seq = useRef(0); // drops out-of-order responses

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        setOpen((o) => !o);
        return;
      }
      if (e.key !== "/" || e.metaKey || e.ctrlKey || e.altKey) return;
      const t = e.target as HTMLElement;
      if (t.isContentEditable || ["INPUT", "TEXTAREA", "SELECT"].includes(t.tagName)) return;
      e.preventDefault();
      setOpen(true);
    };
    const onOpen = () => setOpen(true);
    window.addEventListener("keydown", onKey);
    window.addEventListener(OPEN_EVENT, onOpen);
    return () => {
      window.removeEventListener("keydown", onKey);
      window.removeEventListener(OPEN_EVENT, onOpen);
    };
  }, []);

  useEffect(() => {
    if (open) return;
    setQ("");
    setResults(null);
    setHighlight(0);
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const query = q.trim();
    if (fold(query).length < 2) {
      setResults(null);
      return;
    }
    const t = setTimeout(() => {
      const n = ++seq.current;
      start(async () => {
        const res = await searchAll(query);
        if (n !== seq.current) return;
        setResults(res);
        setHighlight(0);
      });
    }, 180);
    return () => clearTimeout(t);
  }, [open, q]);

  const typed = fold(q);
  const searching = typed.length >= 2;

  const { groups, flat } = useMemo(() => {
    const gs: Group[] = [];
    const pages = typed ? PAGES.filter((p) => fold(p.label).includes(typed) || fold(p.group).includes(typed)) : PAGES;
    if (pages.length) gs.push({ key: "pages", label: typed ? "Pages" : "Jump to", hint: typed ? undefined : "or type two letters to search", rows: pages.map((p) => ({ key: `page-${p.href}`, href: p.href, idx: 0, node: <PageRow label={p.label} group={p.group} icon={<p.icon />} /> })) });
    if (searching && results) {
      if (results.txns.length) gs.push({ key: "txns", label: "Transactions", rows: results.txns.map((t) => ({ key: `txn-${t.id}`, href: `/spending?txn=${t.id}`, idx: 0, node: <TxnRow t={t} /> })) });
      if (results.goals.length) gs.push({ key: "goals", label: "Goals", rows: results.goals.map((g) => ({ key: `goal-${g.id}`, href: `/plans?goal=${g.id}`, idx: 0, node: <PlainRow icon={<IconGoal />} title={g.name} meta={[GOAL_STATUS[g.status as GoalStatus]?.label, `target ${fmtCents(g.targetCents, { whole: true })}`]} /> })) });
      if (results.bills.length) gs.push({ key: "bills", label: "Bills", rows: results.bills.map((b) => ({ key: `bill-${b.id}`, href: `/bills?bill=${b.id}`, idx: 0, node: <PlainRow icon={<IconBills />} title={b.name} meta={[cadence(b.everyMonths), b.cancelled && "cancelled"]} cents={b.amountCents} /> })) });
      if (results.wishes.length) gs.push({ key: "wishes", label: "Wishlist", rows: results.wishes.map((w) => ({ key: `wish-${w.id}`, href: "/plans", idx: 0, node: <PlainRow icon={<IconBag />} title={w.name} meta={[WISH_STATUS[w.status as WishStatus]?.label]} cents={w.priceCents} /> })) });
    }
    const all = gs.flatMap((g) => g.rows);
    all.forEach((r, i) => (r.idx = i));
    return { groups: gs, flat: all };
  }, [results, typed, searching]);

  useEffect(() => {
    listRef.current?.querySelector(`[data-idx="${highlight}"]`)?.scrollIntoView({ block: "nearest" });
  }, [highlight]);

  if (!open) return null;

  const active = Math.min(highlight, flat.length - 1);
  const go = (href: string) => {
    setOpen(false);
    router.push(href);
  };
  const onKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === "Escape") {
      e.preventDefault();
      setOpen(false);
    } else if (e.key === "ArrowDown") {
      e.preventDefault();
      setHighlight((h) => Math.min(h + 1, flat.length - 1));
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      setHighlight((h) => Math.max(h - 1, 0));
    } else if (e.key === "Enter" && flat[active]) {
      e.preventDefault();
      go(flat[active].href);
    }
  };
  const total = results ? results.txns.length + results.goals.length + results.bills.length + results.wishes.length : 0;

  return (
    <div role="dialog" aria-modal aria-label="Search" onKeyDown={onKeyDown} className="fixed inset-0 z-[90]">
      <div onClick={() => setOpen(false)} className="overlay-enter absolute inset-0 bg-black/25" />
      <div className="overlay-enter absolute left-1/2 top-[max(1rem,10vh)] flex max-h-[min(80dvh,640px)] w-[640px] max-w-[calc(100vw-2rem)] -translate-x-1/2 flex-col overflow-hidden rounded-[16px] bg-popover text-popover-foreground shadow-pop">
        <div className="flex h-14 shrink-0 items-center gap-3 border-b pl-5 pr-3">
          <IconSearch className="size-[18px] shrink-0 text-muted-foreground" />
          <input
            autoFocus
            value={q}
            onChange={(e) => {
              setQ(e.target.value);
              setHighlight(0);
            }}
            enterKeyHint="go"
            autoComplete="off"
            placeholder="Payee, note, amount, goal, bill or page"
            aria-label="Search everywhere"
            className="min-w-0 flex-1 bg-transparent text-[16px] outline-none placeholder:text-muted-foreground/60"
          />
          {pending && <span className="shrink-0 text-[12.5px] text-muted-foreground">Searching…</span>}
          <button type="button" onClick={() => setOpen(false)} aria-label="Close search" data-tip="Close (Esc)" className="ui-icon-btn">
            <IconClose className="size-4" />
          </button>
        </div>

        <div ref={listRef} className={cn("min-h-0 flex-1 overflow-y-auto px-2 pb-2", pending && searching && "opacity-70")}>
          {groups.length === 0 && searching && !results ? (
            <Empty className="mt-2" tone="gray" icon={<IconSearch />} title="Searching…" />
          ) : groups.length === 0 ? (
            <Empty className="mt-2" tone="gray" icon={<IconSearch />} title={<>Nothing matches “{q.trim()}”</>}>
              Search reads payees, notes and exact amounts of transactions, and the names of goals, bills and wishes.
            </Empty>
          ) : (
            <>
              {groups.map((g) => (
                <section key={g.key} className="pt-2">
                  <div className="flex items-center gap-2 px-2.5 pb-1.5 pt-1 text-[12.5px] text-muted-foreground">
                    <span className="font-medium text-foreground/80">{g.label}</span>
                    {g.key !== "pages" && <span className="ui-count">{g.rows.length}</span>}
                    {g.hint && <span>· {g.hint}</span>}
                    {g.key !== "pages" && g.rows.length >= GROUP_LIMIT && <span>· the newest {GROUP_LIMIT}</span>}
                  </div>
                  {g.rows.map((r) => (
                    <button
                      key={r.key}
                      type="button"
                      data-idx={r.idx}
                      onClick={() => go(r.href)}
                      onMouseMove={() => r.idx !== active && setHighlight(r.idx)}
                      className={cn("flex w-full cursor-pointer items-center gap-3 rounded-[10px] px-2.5 text-left", g.key === "pages" ? "py-1.5" : "py-2", r.idx === active && "bg-accent")}
                    >
                      {r.node}
                      <IconChevronRight className={cn("size-3.5 shrink-0 text-muted-foreground transition-opacity", r.idx === active ? "opacity-70" : "opacity-0")} />
                    </button>
                  ))}
                </section>
              ))}
              {searching && results && total === 0 && <p className="px-2.5 pb-1 pt-3 text-[12.5px] text-muted-foreground">No transaction, goal, bill or wish matches “{q.trim()}”.</p>}
            </>
          )}
        </div>

        <div className="flex shrink-0 flex-wrap items-center gap-x-4 gap-y-1 border-t px-5 py-2.5 text-[12px] text-muted-foreground max-sm:hidden">
          <span className="flex items-center gap-1">
            <kbd className={KBD}>↑</kbd>
            <kbd className={KBD}>↓</kbd>
            <span className="ml-0.5">to move</span>
          </span>
          <span className="flex items-center gap-1">
            <kbd className={KBD}>Enter</kbd>
            <span className="ml-0.5">to open</span>
          </span>
          <span className="flex items-center gap-1">
            <kbd className={KBD}>Esc</kbd>
            <span className="ml-0.5">to close</span>
          </span>
          <span className="ml-auto tabular-nums">
            {searching && results ? (
              `${total} ${total === 1 ? "result" : "results"}`
            ) : (
              <>
                <kbd className={KBD}>{key}</kbd> opens this anywhere
              </>
            )}
          </span>
        </div>
      </div>
    </div>
  );
}

const cadence = (months: number) => (months === 1 ? "monthly" : months === 12 ? "yearly" : `every ${months} months`);

function PageRow({ label, group, icon }: { label: string; group: string; icon: React.ReactNode }) {
  return (
    <>
      <Tile tone="gray" icon={icon} />
      <span className="min-w-0 flex-1 truncate text-[14px]">{label}</span>
      <span className="shrink-0 text-[12.5px] text-muted-foreground">{group}</span>
    </>
  );
}

function TxnRow({ t }: { t: SearchTxn }) {
  const name = t.payee || t.note || TXN_KIND[t.kind as TxnKind]?.label || "Transaction";
  const income = t.kind === "income";
  return (
    <>
      <MerchantMark name={name} />
      <RowText title={name} meta={[fmtDate(t.date), t.category, t.wallet, t.status !== "posted" && TXN_STATUS[t.status as TxnStatus]?.label, t.payee && t.note && t.note !== t.payee && t.note]} />
      {t.cents !== 0 && <Money cents={t.cents} sign={income} tone={income ? "green" : undefined} className="shrink-0 text-[13.5px]" />}
    </>
  );
}

function PlainRow({ icon, title, meta, cents }: { icon: React.ReactNode; title: string; meta: React.ReactNode[]; cents?: number }) {
  return (
    <>
      <Tile tone="gray" icon={icon} />
      <RowText title={title} meta={meta} />
      {cents != null && <Money cents={cents} className="shrink-0 text-[13.5px]" />}
    </>
  );
}
