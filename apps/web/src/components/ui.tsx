import Link from "next/link";
import type { BucketKey, TxnStatus } from "@bt/schema";
import { cn } from "@/lib/utils";
import { daysBetween, fmtCents, fmtDate, fmtDay, relDays } from "@/lib/format";
import { BUCKET, BILL_STATUS, MEASURE, PACE, TXN_STATUS, type MeasureKey, type PaceKey } from "@/lib/style";

// The shared surface vocabulary, the design language of globals.css. Server-safe: no hooks,
// no handlers. Pages compose these instead of hand-rolling card chrome, so every view
// carries the same rhythm: tile · title · count · hint · right slot, then the content,
// then one sentence (Note / Callout) that says what the content means.

export type Tone = "green" | "amber" | "red" | "blue" | "violet" | "gray";

/** Floating surface. `ink` = the ONE inverted charcoal card a page may carry. */
export function Card({ ink = false, className, children, ...rest }: React.ComponentProps<"div"> & { ink?: boolean }) {
  return (
    <div className={cn(ink ? "ui-card-ink" : "ui-card", className)} {...rest}>
      {children}
    </div>
  );
}

/** Icon tile. No tone = the charcoal header tile; a tone = the tinted "what kind of thing" tile. */
export function Tile({ icon, tone, lg = false, className }: { icon: React.ReactNode; tone?: Tone; lg?: boolean; className?: string }) {
  return <span className={cn(tone ? `ui-tile-soft tone-${tone}` : "ui-tile", lg && "ui-tile-lg", className)}>{icon}</span>;
}

/** Card header row. Lives inside a Card's padding (`p-5`, then `mb-4`), or gets
 *  `className="px-5 pb-3 pt-5"` above a flush list. */
export function CardHeader({
  icon,
  tone,
  title,
  count,
  hint,
  right,
  className,
}: {
  icon?: React.ReactNode;
  /** Tint the icon tile instead of the charcoal default (side cards, soft sections). */
  tone?: Tone;
  title: React.ReactNode;
  count?: number | string | null;
  hint?: React.ReactNode;
  right?: React.ReactNode;
  className?: string;
}) {
  return (
    <div className={cn("flex min-h-7 flex-wrap items-center gap-x-2.5 gap-y-1.5", className)}>
      {icon && <Tile icon={icon} tone={tone} />}
      <h2 className="text-[15px] font-medium tracking-[-0.01em]">{title}</h2>
      {count != null && <span className="ui-count">{count}</span>}
      {hint && <span className="text-[12.5px] text-muted-foreground">{hint}</span>}
      {right && <div className="ml-auto flex items-center gap-2">{right}</div>}
    </div>
  );
}

/** "All →" in a card header or footer: the quiet way onward. */
export function MoreLink({ href, children = "All" }: { href: string; children?: React.ReactNode }) {
  return (
    <Link href={href} className="ui-link">
      {children}
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.6} strokeLinecap="round" strokeLinejoin="round" className="size-3.5" aria-hidden>
        <path d="M5 12h14M13 6l6 6-6 6" />
      </svg>
    </Link>
  );
}

/** One card, N stats split by inset hairlines: the page's opening line. Measured on the
 *  page, not the window: a 2-across grid (no hairlines) until the content box is wide
 *  enough for one hairline-split row. */
export function StatStrip({ className, children }: { className?: string; children: React.ReactNode }) {
  return (
    <div className="@container">
      <div className={cn("ui-card grid grid-cols-2 gap-y-4 py-4 @3xl:flex @3xl:flex-wrap @3xl:divide-x @3xl:divide-border @3xl:*:min-w-40 @3xl:*:flex-1", className)}>{children}</div>
    </div>
  );
}

export function Stat({
  icon,
  tone,
  label,
  value,
  suffix,
  badge,
  href,
  children,
}: {
  icon?: React.ReactNode;
  /** Tinted tile (what kind of number this is, toned by its state); omit for the charcoal tile. */
  tone?: Tone;
  label: React.ReactNode;
  /** Money goes in as <Money cents whole /> (whole euros in stat tiles). */
  value: React.ReactNode;
  suffix?: React.ReactNode;
  /** Right-aligned tone pill (a delta, a warning) or any small node. */
  badge?: React.ReactNode;
  href?: string;
  /** Replaces the badge slot with richer content (a meter, a sparkline). */
  children?: React.ReactNode;
}) {
  const body = (
    <>
      {icon && <Tile icon={icon} tone={tone} lg className={cn("max-sm:hidden", href && !tone && "transition-colors group-hover:bg-brand group-hover:text-brand-foreground")} />}
      <span className="min-w-0 flex-1">
        <span className="block truncate text-[12.5px] leading-4 text-muted-foreground transition-colors group-hover:text-foreground">{label}</span>
        <span className="mt-1 flex flex-wrap items-end gap-x-1 gap-y-0.5">
          <span className="text-[22px] font-medium leading-7 tracking-tight tabular-nums">{value}</span>
          {suffix && <span className="truncate pb-[3px] text-[13px] text-muted-foreground">{suffix}</span>}
          {(badge || children) && <span className="ml-auto shrink-0 pb-1 pl-2">{badge || children}</span>}
        </span>
      </span>
    </>
  );
  const cls = "group flex min-w-0 items-center gap-3 px-4 sm:px-5";
  return href ? (
    <Link href={href} className={cls}>
      {body}
    </Link>
  ) : (
    <div className={cls}>{body}</div>
  );
}

/** The page's headline banner: one tinted surface, a solid icon, the ONE thing worth doing
 *  next, and at most two actions. At most one per page, above the stat strip, and only
 *  when there is something true to say. */
export function Hero({
  tone = "green",
  icon,
  title,
  actions,
  className,
  children,
}: {
  tone?: Tone;
  icon?: React.ReactNode;
  title: React.ReactNode;
  actions?: React.ReactNode;
  className?: string;
  children?: React.ReactNode;
}) {
  return (
    <div className={cn("flex flex-wrap items-center gap-x-4 gap-y-3 rounded-[20px] px-5 py-4", `tone-${tone}`, className)}>
      {icon && <span className="inline-flex size-9 shrink-0 items-center justify-center rounded-[11px] bg-current [&>svg]:size-[18px] [&>svg]:text-card">{icon}</span>}
      <div className="min-w-0 flex-1 basis-[18rem]">
        <div className="text-[15px] font-medium tracking-[-0.01em] text-foreground">{title}</div>
        {children && <div className="mt-0.5 text-[13px] leading-relaxed">{children}</div>}
      </div>
      {actions && <div className="flex shrink-0 flex-wrap items-center gap-2">{actions}</div>}
    </div>
  );
}

/** Tinted banner for the one sentence a view wants you to read (the release gate, money freed up). */
export function Callout({
  tone = "blue",
  icon,
  title,
  actions,
  className,
  children,
}: {
  tone?: Tone;
  icon?: React.ReactNode;
  title?: React.ReactNode;
  /** At most two buttons on the right (Plans' "Leave it" / "Buy from Extras"). */
  actions?: React.ReactNode;
  className?: string;
  children?: React.ReactNode;
}) {
  return (
    <div className={cn("ui-callout", actions ? "flex-wrap items-center" : null, `tone-${tone}`, className)}>
      {icon && <span className="mt-px inline-flex size-6 shrink-0 items-center justify-center rounded-[8px] bg-current [&>svg]:size-3.5 [&>svg]:text-card">{icon}</span>}
      <div className="min-w-0 flex-1 basis-[14rem]">
        {title && <div className="font-medium">{title}</div>}
        {children && <div className={title ? "opacity-85" : undefined}>{children}</div>}
      </div>
      {actions && <div className="flex shrink-0 flex-wrap items-center gap-2">{actions}</div>}
    </div>
  );
}

/** The closing sentence of a card: what the numbers above mean, in plain words. Computed
 *  from the card's own data; when nothing true is worth saying, render nothing. */
export function Note({ className, children }: { className?: string; children: React.ReactNode }) {
  return <p className={cn("ui-note", className)}>{children}</p>;
}

/** Label-left / value-right line. `wrap` lets a long value (a path, a URL) wrap right-aligned
 *  instead of pushing past the card edge. */
export function KV({ label, wrap = false, className, children }: { label: React.ReactNode; wrap?: boolean; className?: string; children: React.ReactNode }) {
  return (
    <div className={cn("ui-kv", wrap && "[&>:first-child]:shrink-0 [&>:last-child]:min-w-0 [&>:last-child]:shrink [&>:last-child]:text-right [&>:last-child]:[overflow-wrap:anywhere]", className)}>
      <span>{label}</span>
      <span>{children}</span>
    </div>
  );
}

/** Headline figure: a big number, an inline muted suffix, an optional caption line below. */
export function Figure({ value, suffix, className, children }: { value: React.ReactNode; suffix?: React.ReactNode; className?: string; children?: React.ReactNode }) {
  return (
    <div className={className}>
      <div className="flex flex-wrap items-baseline gap-x-2 gap-y-1">
        <span className="text-[30px] font-medium leading-none tracking-tight tabular-nums">{value}</span>
        {suffix && <span className="text-[13px] text-muted-foreground">{suffix}</span>}
      </div>
      {children && <div className="mt-2 text-[12.5px] text-muted-foreground">{children}</div>}
    </div>
  );
}

/** Outlined mini figure (three in a row above a chart). No tone = charcoal (amounts stay charcoal). */
export function MiniBox({ value, label, tone }: { value: React.ReactNode; label: React.ReactNode; tone?: Tone }) {
  return (
    <div className="ui-minibox">
      <span className={cn("text-[19px] font-medium leading-6 tracking-tight tabular-nums", tone && `text-tone-${tone}`)}>{value}</span>
      <span className="mt-0.5 truncate text-[11.5px] text-muted-foreground">{label}</span>
    </div>
  );
}

export function Pill({ tone = "gray", className, children, ...rest }: React.ComponentProps<"span"> & { tone?: Tone }) {
  return (
    <span className={cn("ui-pill", `tone-${tone}`, className)} {...rest}>
      {children}
    </span>
  );
}

/** Thin progress track: gold fill by default (progress is gold); `tone` (status) or `color` (a
 *  CHART value) overrides it. `target` (0-100) adds the thin charcoal target mark of the
 *  Reports measure bars. Height comes from className (h-1.5 default, h-2 in lists). */
export function Meter({ value, target, color, tone, className }: { value: number; target?: number | null; color?: string | null; tone?: Tone; className?: string }) {
  const pct = Math.max(0, Math.min(100, value));
  const fill = <span className={cn(tone && `fill-tone-${tone}`)} style={{ width: `${pct}%`, minWidth: pct > 0 ? 4 : undefined, backgroundColor: color ?? undefined }} />;
  if (target == null) return <span className={cn("ui-meter block", className)}>{fill}</span>;
  const t = Math.max(0, Math.min(100, target));
  return (
    <span className={cn("relative block h-1.5", className)}>
      <span className="ui-meter block h-full">{fill}</span>
      <span aria-hidden className="absolute -inset-y-[3px] w-[2px] -translate-x-1/2 rounded-full bg-foreground" style={{ left: `${t}%` }} />
    </span>
  );
}

export type BarItem = { key?: string | number; label: React.ReactNode; value: React.ReactNode; pct: number; color?: string | null; tone?: Tone; href?: string; tip?: string };

/** Label + value over a meter, one per row: "where does it go" breakdowns. */
export function BarList({ items, className }: { items: BarItem[]; className?: string }) {
  return (
    <ul className={cn("space-y-3", className)}>
      {items.map((it, i) => {
        const inner = (
          <>
            <span className="flex items-baseline justify-between gap-3 text-[12.5px]">
              <span className="flex min-w-0 items-center gap-1.5 truncate text-foreground/80">{it.label}</span>
              <span className="shrink-0 tabular-nums">{it.value}</span>
            </span>
            <Meter value={it.pct} color={it.color} tone={it.tone} className="mt-1.5 h-2" />
          </>
        );
        return (
          <li key={it.key ?? i} data-tip={it.tip}>
            {it.href ? (
              <Link href={it.href} className="block transition-opacity hover:opacity-75">
                {inner}
              </Link>
            ) : (
              inner
            )}
          </li>
        );
      })}
    </ul>
  );
}

export type MeasureItem = {
  key?: string | number;
  label: React.ReactNode;
  /** The figure on the right of the label ("€412 of €1,000"). */
  value?: React.ReactNode;
  /** Fill, 0-100 of the bar. */
  pct: number;
  /** The target mark, 0-100 of the bar (allocation target, a cap at 100). */
  target?: number | null;
  /** The pill: a MEASURE key ("Above", "Below", "On target", "Full") or any node. */
  state?: MeasureKey | React.ReactNode;
  tone?: Tone;
  color?: string | null;
  href?: string;
  tip?: string;
};

/** One Reports measure bar (Portfolio allocation, Tax-year deductions): label · value, then the
 *  bar with its fill in the row's tone and the thin charcoal target mark, the percent and a pill. */
export function Measure({ item }: { item: MeasureItem }) {
  const st = typeof item.state === "string" && item.state in MEASURE ? MEASURE[item.state as MeasureKey] : null;
  const inner = (
    <>
      <span className="flex items-baseline justify-between gap-3 text-[12.5px]">
        <span className="flex min-w-0 items-center gap-1.5 truncate text-foreground/80">{item.label}</span>
        {item.value != null && <span className="shrink-0 tabular-nums">{item.value}</span>}
      </span>
      <span className="mt-1.5 flex items-center gap-3">
        <Meter value={item.pct} target={item.target} tone={item.tone ?? st?.tone} color={item.color} className="h-2 min-w-0 flex-1" />
        <span className="w-10 shrink-0 text-right text-[12.5px] tabular-nums text-muted-foreground">{Math.round(item.pct)}%</span>
        {st ? <Pill tone={st.tone}>{st.label}</Pill> : item.state ? <span className="shrink-0">{item.state as React.ReactNode}</span> : null}
      </span>
    </>
  );
  return (
    <div data-tip={item.tip}>
      {item.href ? (
        <Link href={item.href} className="block transition-opacity hover:opacity-75">
          {inner}
        </Link>
      ) : (
        inner
      )}
    </div>
  );
}

export function MeasureList({ items, className }: { items: MeasureItem[]; className?: string }) {
  return (
    <ul className={cn("space-y-4", className)}>
      {items.map((it, i) => (
        <li key={it.key ?? i}>
          <Measure item={it} />
        </li>
      ))}
    </ul>
  );
}

export type SegItem = { label: string; n: number; color?: string; tone?: Tone; href?: string };

/** One horizontal bar split into parts (2px gaps), plus the legend that doubles as the
 *  breakdown. Pass `format={(n) => fmtCents(n, { whole: true })}` for money parts. */
export function SegBar({ items, className, legend = true, format }: { items: SegItem[]; className?: string; legend?: boolean; format?: (n: number) => string }) {
  const sum = items.reduce((s, x) => s + x.n, 0);
  return (
    <div className={className}>
      <div className="flex h-2 gap-[2px] overflow-hidden rounded-full bg-muted">
        {sum > 0 &&
          items
            .filter((s) => s.n > 0)
            .map((s) => (
              <span
                key={s.label}
                data-tip={`${s.label} · ${format ? format(s.n) : s.n}`}
                className={cn("h-full", s.tone && `fill-tone-${s.tone}`, !s.tone && !s.color && "bg-foreground/15")}
                style={{ width: `${(s.n / sum) * 100}%`, backgroundColor: s.color }}
              />
            ))}
      </div>
      {legend && (
        <ul className="mt-3 space-y-1">
          {items.map((s) => {
            const row = (
              <>
                <span className={cn("size-2 shrink-0 rounded-full", s.tone && `fill-tone-${s.tone}`, !s.tone && !s.color && "bg-foreground/15")} style={{ backgroundColor: s.color }} />
                <span className="min-w-0 flex-1 truncate text-foreground/80">{s.label}</span>
                <span className="tabular-nums">{format ? format(s.n) : s.n}</span>
                <span className="w-9 text-right tabular-nums text-muted-foreground">{sum > 0 ? Math.round((s.n / sum) * 100) : 0}%</span>
              </>
            );
            return (
              <li key={s.label} className="text-[13px]">
                {s.href ? (
                  <Link href={s.href} className="flex items-center gap-2 py-1 transition-opacity hover:opacity-75">
                    {row}
                  </Link>
                ) : (
                  <span className="flex items-center gap-2 py-1">{row}</span>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}

/** Main column + insight column. Side cards stack at 300px beside the main column once the
 *  content box is ≥ 56rem; below that they drop under it, two across (one on a phone). */
export function Split({ aside, className, children }: { aside: React.ReactNode; className?: string; children: React.ReactNode }) {
  return (
    <div className={cn("@container", className)}>
      <div className="grid grid-cols-[minmax(0,1fr)] items-start gap-x-4 gap-y-5 @4xl:grid-cols-[minmax(0,1fr)_300px]">
        <div className="min-w-0 space-y-5">{children}</div>
        <div className="grid min-w-0 grid-cols-[minmax(0,1fr)] content-start items-start gap-4 @2xl:grid-cols-2 @4xl:grid-cols-[minmax(0,1fr)]">{aside}</div>
      </div>
    </div>
  );
}

/** Friendly empty well: a soft tile, one line that says why it's empty, an optional hint. */
export function Empty({ icon, tone = "green", title, className, children }: { icon?: React.ReactNode; tone?: Tone; title: React.ReactNode; className?: string; children?: React.ReactNode }) {
  return (
    <div className={cn("flex flex-col items-center gap-2 rounded-[14px] bg-muted/55 px-4 py-6 text-center", className)}>
      {icon && <Tile icon={icon} tone={tone} />}
      <div className="text-[13.5px] font-medium">{title}</div>
      {children && <div className="max-w-sm text-[12.5px] leading-[18px] text-muted-foreground">{children}</div>}
    </div>
  );
}

/** Progress ring (gold arc on a muted track) with an optional centre label. */
export function Ring({ value, size = 40, stroke = 4, className, children }: { value: number; size?: number; stroke?: number; className?: string; children?: React.ReactNode }) {
  const pct = Math.max(0, Math.min(100, value));
  const r = (size - stroke) / 2;
  const c = 2 * Math.PI * r;
  return (
    <span className={cn("relative inline-flex shrink-0 items-center justify-center", className)} style={{ width: size, height: size }}>
      <svg viewBox={`0 0 ${size} ${size}`} className="absolute inset-0 -rotate-90" aria-hidden>
        <circle cx={size / 2} cy={size / 2} r={r} fill="none" stroke="var(--muted)" strokeWidth={stroke} />
        {pct > 0 && <circle cx={size / 2} cy={size / 2} r={r} fill="none" stroke="var(--brand)" strokeWidth={stroke} strokeLinecap="round" strokeDasharray={c} strokeDashoffset={c * (1 - pct / 100)} />}
      </svg>
      {children && <span className="relative text-[11px] font-medium tabular-nums">{children}</span>}
    </span>
  );
}

/** Small coloured dot for legend keys and inline identity. `lg` = 10px. */
export function Dot({ color, tone, lg = false, className }: { color?: string | null; tone?: Tone; lg?: boolean; className?: string }) {
  return (
    <span
      className={cn("shrink-0 rounded-full", tone ? `fill-tone-${tone}` : "ring-1 ring-inset ring-foreground/10 dark:ring-foreground/25", lg ? "size-2.5" : "size-2", className)}
      style={tone ? undefined : { backgroundColor: color ?? "var(--muted-foreground)" }}
    />
  );
}

// ── navigation inside a page ────────────────────────────────────────────────

export type TabItem = { href: string; label: React.ReactNode; count?: number | null; active?: boolean; tone?: Tone };

/** Views, modes and ranges as links (`?tab=…`): the gray ui-seg track, the active one raised. */
export function Tabs({ items, className }: { items: TabItem[]; className?: string }) {
  return (
    <nav className={cn("ui-seg max-w-full", className)}>
      {items.map((t) => (
        <Link key={t.href} href={t.href} scroll={false} aria-current={t.active ? "page" : undefined} className={cn("ui-seg-item", t.active && "ui-seg-active")}>
          {t.label}
          {t.count != null && <span className={cn("ui-count", t.tone && `tone-${t.tone}`)}>{t.count}</span>}
        </Link>
      ))}
    </nav>
  );
}

/** Filters and facets as links (`?show=…`): outlined chips, charcoal when on. They wrap on a phone. */
export function Chips({ items, className }: { items: TabItem[]; className?: string }) {
  return (
    <div className={cn("flex flex-wrap items-center gap-2", className)}>
      {items.map((t) => (
        <Link key={t.href} href={t.href} scroll={false} aria-current={t.active ? "true" : undefined} className={cn("ui-chip", t.active && "ui-chip-active")}>
          {t.label}
          {t.count != null && <span className={cn("ui-count", t.tone && !t.active && `tone-${t.tone}`)}>{t.count}</span>}
        </Link>
      ))}
    </div>
  );
}

// ── rows and tables ─────────────────────────────────────────────────────────

/** Rows inside a Card: flush to the card edges, hairline between, soft hover (Beacon's list recipe). */
export const ROW = "flex items-center gap-3 px-5 py-3 text-sm transition-colors hover:bg-accent/50";
/** A real <table> in a Card: the 12px muted header cell and the body cell (first column gets pl-5). */
export const TH = "px-3 py-2 text-left text-[12px] font-normal whitespace-nowrap text-muted-foreground first:pl-5 last:pr-5";
export const TD = "px-3 py-3 align-middle first:pl-5 last:pr-5";

/** Two-line cell: a 14px title over a 12.5px muted meta line. An array meta is joined with
 *  faint middots and empty parts dropped ("Eating out · Meal card · Claude"). */
export function RowText({ title, meta, className }: { title: React.ReactNode; meta?: React.ReactNode | React.ReactNode[]; className?: string }) {
  const m = Array.isArray(meta) ? joinMeta(meta) : meta;
  return (
    <span className={cn("block min-w-0 flex-1", className)}>
      <span className="block truncate text-[14px] leading-5">{title}</span>
      {m != null && m !== false && (!Array.isArray(m) || m.length > 0) && <span className="mt-0.5 flex min-w-0 items-center gap-1.5 truncate text-[12.5px] leading-4 text-muted-foreground">{m}</span>}
    </span>
  );
}

/** Meta parts separated by a faint middot; falsy parts are dropped. */
export function joinMeta(parts: React.ReactNode[]): React.ReactNode[] {
  return parts.filter((p) => p != null && p !== false && p !== "").flatMap((p, i) => (i === 0 ? [p] : [<span key={`dot${i}`} className="text-muted-foreground/50">·</span>, p]));
}

// ── money ───────────────────────────────────────────────────────────────────

/** An amount: fmtCents in tabular figures with the true minus. Ledgers and panels show cents;
 *  heroes and stat tiles pass `whole`. `sign` adds "+" where direction matters (income rows,
 *  changes). `tone` colours the ink: green for income, red only where a bucket or safe to spend
 *  is over. Amounts are charcoal otherwise; never colour every expense red. */
export function Money({ cents, whole, sign, tone, className }: { cents: number; whole?: boolean; sign?: boolean; tone?: Tone; className?: string }) {
  return <span className={cn("whitespace-nowrap tabular-nums", tone && `text-tone-${tone}`, className)}>{fmtCents(cents, { whole, sign })}</span>;
}

/** A bucket's pace against the elapsed share of the period (paceOf in lib/style). */
export function PacePill({ pace, className, tip }: { pace: PaceKey; className?: string; tip?: string }) {
  const p = PACE[pace];
  return (
    <Pill tone={p.tone} className={className} data-tip={tip}>
      {p.label}
    </Pill>
  );
}

/** A transaction's status. `posted` is the normal state and shows nothing unless `showPosted`. */
export function StatusPill({ status, showPosted = false, className, tip }: { status: TxnStatus; showPosted?: boolean; className?: string; tip?: string }) {
  if (status === "posted" && !showPosted) return null;
  const s = TXN_STATUS[status];
  return (
    <Pill tone={s.tone} className={className} data-tip={tip}>
      {s.label}
    </Pill>
  );
}

/** What a posting counts against: a gray pill with the bucket's colour dot. */
export function BucketPill({ bucket, label, className }: { bucket: BucketKey; label?: string; className?: string }) {
  const b = BUCKET[bucket];
  return (
    <Pill tone="gray" className={className}>
      <span aria-hidden className="size-1.5 shrink-0 rounded-full" style={{ backgroundColor: b.color }} />
      {label ?? b.label}
    </Pill>
  );
}

/** A due date as a pill (bills, installments): amber "due 3 Nov" / "due today", red "late since
 *  28 Oct", green "paid" when `paid`. The word always carries the meaning, not only the colour.
 *  `today` is todayLisbon(). */
export function DuePill({ date, today, paid = false, className }: { date: string; today: string; paid?: boolean; className?: string }) {
  if (paid)
    return (
      <Pill tone={BILL_STATUS.paid.tone} className={cn("tabular-nums", className)} data-tip={`Paid · due ${fmtDate(date)}`}>
        {BILL_STATUS.paid.label}
      </Pill>
    );
  const d = daysBetween(today, date);
  const late = d < 0;
  const label = late ? `late since ${fmtDay(date)}` : d === 0 ? "due today" : `due ${fmtDay(date)}`;
  return (
    <Pill tone={late ? BILL_STATUS.late.tone : BILL_STATUS.due.tone} className={cn("tabular-nums", className)} data-tip={`${fmtDate(date)} · ${relDays(date, today)}`}>
      {label}
    </Pill>
  );
}
