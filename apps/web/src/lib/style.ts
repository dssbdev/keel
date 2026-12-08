import { SECTOR_LABELS, type AdvanceStatus, type BucketKey, type EfaturaSector, type GoalKind, type GoalStatus, type ImportLineStatus, type TxnKind, type TxnSource, type TxnStatus, type WalletKind, type WishStatus } from "@bt/schema";
import type { Tone } from "@/components/ui";

// Status → tone + label maps (DESIGN.md "Tones in a money app"). Six tones, one meaning each:
// green = money in, on pace, done, fits now · amber = due, near the limit, cooling off, a price
// change · red = overspent, late, refused · blue = expected, information, setup · violet =
// Claude only · gray = neutral, void, dormant. A "kind of thing" that is not a status (a bucket,
// a wallet kind, a sector) is gray, with its identity carried by `color` (a dot, a chart series).
// Every page reads its labels from here, so a status reads the same everywhere.

/** Tone → class lookups (for when a tone arrives as data). */
export const toneClass = (t?: Tone | null) => (t ? `tone-${t}` : "");
export const toneText = (t?: Tone | null) => (t ? `text-tone-${t}` : "");
export const toneFill = (t?: Tone | null) => (t ? `fill-tone-${t}` : "");

// ── chart ink ───────────────────────────────────────────────────────────────

/** Categorical series: the identity palette below minus violet (violet is Claude's). Mid-tones
 *  that read on both canvases. */
const SERIES = ["#3a66d0", "#1f8a7e", "#b8621b", "#3b8a3e", "#5b6b80", "#9a7420", "#9b4a8f", "#c2415a"] as const;

/** Chart colours (Beacon's CHART rule: validated hues only, always with a label or legend).
 *  `brand` is the ONE highlighted mark a chart may carry (today, the middle projection line);
 *  `muted` is a reference or empty track; `ink` is a target line or axis; `series` colours
 *  categorical parts in order. Anything else takes the entity's identityColor. */
export const CHART = {
  brand: "var(--brand)",
  ink: "var(--foreground)",
  muted: "var(--muted-foreground)",
  track: "var(--muted)",
  blue: "#0284c7",
  amber: "#d97706",
  green: "#059669",
  red: "#dc2626",
  series: SERIES,
} as const;

/** Kanban lane wells (the Month board's bucket columns): a tone softened toward the canvas so
 *  white cards float. "Left to sweep" is the green well. */
export const WELL: Record<Tone, string> = {
  gray: "color-mix(in srgb, var(--foreground) 4.5%, transparent)",
  blue: "color-mix(in srgb, var(--tone-blue-bg) 72%, transparent)",
  amber: "color-mix(in srgb, var(--tone-amber-bg) 72%, transparent)",
  violet: "color-mix(in srgb, var(--tone-violet-bg) 72%, transparent)",
  green: "color-mix(in srgb, var(--tone-green-bg) 72%, transparent)",
  red: "color-mix(in srgb, var(--tone-red-bg) 72%, transparent)",
};

// ── buckets ─────────────────────────────────────────────────────────────────

/** What each euro is for. Pills are gray (a bucket is not a status); `color` is the bucket's
 *  dot and chart series, the same on every page. */
export const BUCKET: Record<BucketKey, { label: string; tone: Tone; color: string }> = {
  fixed: { label: "Fixed", tone: "gray", color: SERIES[0] },
  flex: { label: "Flex", tone: "gray", color: SERIES[1] },
  extras: { label: "Extras", tone: "gray", color: SERIES[2] },
  invest: { label: "Invest", tone: "gray", color: SERIES[3] },
  buffer: { label: "Buffer", tone: "gray", color: SERIES[4] },
  goals: { label: "Goals", tone: "gray", color: SERIES[5] },
  meal_card: { label: "Meal card", tone: "gray", color: SERIES[6] },
};

export const bucketColor = (key: string | null | undefined) => (key && key in BUCKET ? BUCKET[key as BucketKey].color : CHART.muted);

// ── transactions ────────────────────────────────────────────────────────────

/** `posted` is the normal state: StatusPill shows nothing for it unless asked. */
export const TXN_STATUS: Record<TxnStatus, { label: string; tone: Tone }> = {
  expected: { label: "expected", tone: "blue" },
  review: { label: "needs review", tone: "blue" },
  posted: { label: "posted", tone: "gray" },
  void: { label: "void", tone: "gray" },
};

/** Income is money in (green ink, "+€"); everything else stays charcoal. */
export const TXN_KIND: Record<TxnKind, { label: string; tone: Tone }> = {
  expense: { label: "Expense", tone: "gray" },
  income: { label: "Income", tone: "green" },
  transfer: { label: "Transfer", tone: "gray" },
  adjustment: { label: "Adjustment", tone: "gray" },
  trade: { label: "Trade", tone: "gray" },
};

export const TXN_SOURCE: Record<TxnSource, string> = {
  manual: "Added by hand",
  expected: "Expected entry",
  import: "Statement import",
  mcp: "Claude",
  paste: "Pasted from Claude",
  inbox: "Inbox file",
  seed: "Demo data",
};

export const IMPORT_LINE: Record<ImportLineStatus, { label: string; tone: Tone }> = {
  new: { label: "needs review", tone: "blue" },
  accepted: { label: "accepted", tone: "green" },
  rejected: { label: "rejected", tone: "gray" },
  duplicate: { label: "possible duplicate", tone: "amber" },
};

// ── pace (buckets against the elapsed share of the period) ─────────────────

export type PaceKey = "on_pace" | "fast" | "too_fast" | "over";

export const PACE: Record<PaceKey, { label: string; tone: Tone }> = {
  on_pace: { label: "on pace", tone: "green" },
  fast: { label: "a bit fast", tone: "amber" },
  too_fast: { label: "too fast", tone: "red" },
  over: { label: "over", tone: "red" },
};

/** DESIGN.md pace rule. Shares are percents (0-100): what share of the plan is spent, and what
 *  share of the period has passed. Green within 5 points of elapsed, amber up to 15 over, red
 *  beyond that; `leftCents` below zero is "over" whatever the shares say. */
export function paceOf(spentPct: number, elapsedPct: number, leftCents?: number | null): PaceKey {
  if (leftCents != null && leftCents < 0) return "over";
  const ahead = spentPct - elapsedPct;
  return ahead <= 5 ? "on_pace" : ahead <= 15 ? "fast" : "too_fast";
}

// ── bills ───────────────────────────────────────────────────────────────────

/** A due bill is ALWAYS amber with the word and a date ("due 3 Nov"): colour is never the only signal. */
export const BILL_STATUS = {
  paid: { label: "paid", tone: "green" },
  due: { label: "due", tone: "amber" },
  late: { label: "late", tone: "red" },
  price_up: { label: "price up", tone: "amber" },
  price_down: { label: "price down", tone: "green" },
  cancelled: { label: "cancelled", tone: "gray" },
} as const satisfies Record<string, { label: string; tone: Tone }>;
export type BillStatusKey = keyof typeof BILL_STATUS;

// ── plans ───────────────────────────────────────────────────────────────────

export const GOAL_KIND: Record<GoalKind, string> = { trip: "Trip", purchase: "Purchase", buffer: "Buffer", other: "Other" };

export const GOAL_STATUS: Record<GoalStatus, { label: string; tone: Tone }> = {
  active: { label: "active", tone: "gray" },
  done: { label: "done", tone: "green" },
  dropped: { label: "dropped", tone: "gray" },
};

/** A goal against its date. Behind is blue (information, the hero ladder's tone), not red. */
export const GOAL_PACE = {
  on_pace: { label: "on pace", tone: "green" },
  ahead: { label: "ahead", tone: "green" },
  behind: { label: "behind", tone: "blue" },
  no_date: { label: "no date", tone: "gray" },
  done: { label: "done", tone: "green" },
} as const satisfies Record<string, { label: string; tone: Tone }>;
export type GoalPaceKey = keyof typeof GOAL_PACE;

/** Waiting = cooling off (amber); ready = it can be bought now (green). */
export const WISH_STATUS: Record<WishStatus, { label: string; tone: Tone }> = {
  waiting: { label: "cooling off", tone: "amber" },
  ready: { label: "ready", tone: "green" },
  bought: { label: "bought", tone: "gray" },
  dropped: { label: "dropped", tone: "gray" },
};

/** The wishlist's fit pill: does the money for it sit in the bucket now. */
export const WISH_FIT = {
  fits: { label: "fits now", tone: "green" },
  short: { label: "not yet", tone: "gray" },
} as const satisfies Record<string, { label: string; tone: Tone }>;

export const ADVANCE_STATUS: Record<AdvanceStatus, { label: string; tone: Tone }> = {
  open: { label: "repaying", tone: "blue" },
  repaid: { label: "repaid", tone: "green" },
  void: { label: "void", tone: "gray" },
};

// ── measure bars (Portfolio allocation, Tax-year deductions) ────────────────

export const MEASURE = {
  on_target: { label: "On target", tone: "green" },
  above: { label: "Above", tone: "amber" },
  below: { label: "Below", tone: "blue" },
  full: { label: "Full", tone: "green" },
} as const satisfies Record<string, { label: string; tone: Tone }>;
export type MeasureKey = keyof typeof MEASURE;

/** Where a value sits against a target (both percents). `cap` reads a cap instead of a target:
 *  reaching it is "Full", below it is "Below", never "Above". `tolerance` is in points. */
export function measureOf(pct: number, target: number, o: { cap?: boolean; tolerance?: number } = {}): MeasureKey {
  const tol = o.tolerance ?? 2;
  if (o.cap) return pct >= target ? "full" : "below";
  return Math.abs(pct - target) <= tol ? "on_target" : pct > target ? "above" : "below";
}

// ── wallets and sectors ─────────────────────────────────────────────────────

/** The meal card is restricted (food only): shown on its own, never counted as liquid money. */
export const WALLET_KIND: Record<WalletKind, { label: string; tone: Tone }> = {
  bank: { label: "Bank", tone: "gray" },
  savings: { label: "Savings", tone: "gray" },
  meal_card: { label: "Meal card", tone: "gray" },
  cash: { label: "Cash", tone: "gray" },
  broker: { label: "Broker", tone: "gray" },
  other: { label: "Other", tone: "gray" },
};

/** e-fatura sectors: gray pills with a series colour for the Tax-year meters. */
export const SECTOR: Record<EfaturaSector, { label: string; tone: Tone; color: string }> = {
  geral: { label: SECTOR_LABELS.geral, tone: "gray", color: SERIES[4] },
  saude: { label: SECTOR_LABELS.saude, tone: "gray", color: SERIES[1] },
  educacao: { label: SECTOR_LABELS.educacao, tone: "gray", color: SERIES[0] },
  habitacao: { label: SECTOR_LABELS.habitacao, tone: "gray", color: SERIES[2] },
  vat_restauracao: { label: SECTOR_LABELS.vat_restauracao, tone: "gray", color: SERIES[5] },
  vat_reparacao_auto: { label: SECTOR_LABELS.vat_reparacao_auto, tone: "gray", color: SERIES[3] },
  vat_cabeleireiro: { label: SECTOR_LABELS.vat_cabeleireiro, tone: "gray", color: SERIES[6] },
  vat_veterinario: { label: SECTOR_LABELS.vat_veterinario, tone: "gray", color: SERIES[7] },
  vat_cultura: { label: SECTOR_LABELS.vat_cultura, tone: "gray", color: SERIES[0] },
  vat_ginasio: { label: SECTOR_LABELS.vat_ginasio, tone: "gray", color: SERIES[1] },
  vat_passes: { label: SECTOR_LABELS.vat_passes, tone: "gray", color: SERIES[2] },
  vat_imprensa: { label: SECTOR_LABELS.vat_imprensa, tone: "gray", color: SERIES[3] },
};

// ── identity ────────────────────────────────────────────────────────────────

/** Identity colours for marks (DESIGN.md: "identity colour comes from the data"). Mid-tones
 *  that carry white initials at ≥4.3:1 and still read on the dark canvas. The name picks one,
 *  so Continente wears the same colour on every page. */
const IDENTITY = ["#1f8a7e", "#3b8a3e", "#3a66d0", "#7250c9", "#c2415a", "#b8621b", "#5b6b80", "#9a7420", "#9b4a8f"];

/** Accent-blind, case-blind comparison key (the same rule as the ledger's refs). */
export const fold = (s: string) => s.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase().trim();

export function identityColor(name: string): string {
  let h = 0;
  for (const ch of fold(name)) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  return IDENTITY[h % IDENTITY.length]!;
}

/** Words a mark never uses: legal forms and Portuguese particles. */
const SKIP = new Set(["lda", "lda.", "unipessoal", "sa", "s.a.", "s.a", "de", "da", "do", "das", "dos", "e", "&", "-", "the", "and"]);

/** "Ana Costa" → "AC" (person: first + last); with `merchant`, the first two words that are not
 *  a legal form or a particle: "Pingo Doce" → "PD", "Continente" → "C". */
export function initials(name: string, merchant = false): string {
  const words = name
    .replace(/[,()]/g, " ")
    .split(/\s+/)
    .filter((w) => w && !SKIP.has(w.toLowerCase()) && /\p{L}|\d/u.test(w));
  if (words.length === 0) return "?";
  const first = (w: string) => [...w.replace(/^[^\p{L}\d]+/u, "")][0]?.toUpperCase() ?? "";
  if (words.length === 1) return first(words[0]!);
  return first(words[0]!) + first(merchant ? words[1]! : words[words.length - 1]!);
}
