// The money vocabulary (SPEC §3): wallet kinds, buckets, categories, e-fatura sectors,
// statuses, the Actor type, setting defaults, the default playbook and the yearly
// parameters. Every list here is a seed or an enum; the owner's real amounts live in the
// database (SPEC §1), never in code.

// ── wallets ─────────────────────────────────────────────────────────────────
export const WALLET_KINDS = ["bank", "savings", "meal_card", "cash", "broker", "other"] as const;
export type WalletKind = (typeof WALLET_KINDS)[number];
/** Liquid money: what can pay for anything. The meal card is restricted (food only). */
export const LIQUID_KINDS: readonly WalletKind[] = ["bank", "savings", "cash", "broker", "other"];

/** The wallets of a fresh database when the config names none (packages/db/src/config.ts). */
export const DEFAULT_WALLETS: { name: string; kind: WalletKind; scope?: "food" }[] = [
  { name: "Bank", kind: "bank" },
  { name: "Meal card", kind: "meal_card", scope: "food" },
  { name: "Cash", kind: "cash" },
];

// ── transactions ────────────────────────────────────────────────────────────
export const TXN_KINDS = ["expense", "income", "transfer", "adjustment", "trade"] as const;
export type TxnKind = (typeof TXN_KINDS)[number];
export const TXN_STATUSES = ["expected", "review", "posted", "void"] as const;
export type TxnStatus = (typeof TXN_STATUSES)[number];
export const TXN_SOURCES = ["manual", "expected", "import", "mcp", "paste", "inbox", "seed"] as const;
export type TxnSource = (typeof TXN_SOURCES)[number];

// ── buckets ─────────────────────────────────────────────────────────────────
export const BUCKET_KEYS = ["fixed", "flex", "extras", "invest", "buffer", "goals", "meal_card"] as const;
export type BucketKey = (typeof BUCKET_KEYS)[number];
/** At close: `roll` carries the leftover into the next period, `sweep` moves it to `sweepTo`,
 *  `reset_sweep` sweeps and starts the next period from its plan. */
export const ROLLOVERS = ["roll", "reset_sweep", "sweep"] as const;
export type Rollover = (typeof ROLLOVERS)[number];

export const DEFAULT_BUCKETS: { key: BucketKey; name: string; rollover: Rollover; sweepTo: BucketKey | null; system: boolean }[] = [
  { key: "fixed", name: "Fixed", rollover: "sweep", sweepTo: "buffer", system: false },
  { key: "flex", name: "Flex", rollover: "sweep", sweepTo: "buffer", system: false },
  { key: "extras", name: "Extras", rollover: "roll", sweepTo: null, system: false },
  { key: "invest", name: "Invest", rollover: "roll", sweepTo: null, system: false },
  { key: "buffer", name: "Buffer", rollover: "roll", sweepTo: null, system: false },
  { key: "goals", name: "Goals", rollover: "roll", sweepTo: null, system: false },
  { key: "meal_card", name: "Meal card", rollover: "roll", sweepTo: null, system: true },
];

export const ALLOCATION_SOURCES = ["split", "assign", "move", "rollover", "sweep", "advance", "repayment", "opening", "manual"] as const;
export type AllocationSource = (typeof ALLOCATION_SOURCES)[number];
/** Allocations that take money out of "ready to assign" (moves between buckets net to zero;
 *  `opening` gives a job to money that was there before the app, not to income). */
export const ASSIGNING_SOURCES: readonly AllocationSource[] = ["split", "assign"];

// ── e-fatura sectors (SPEC §6.4) ────────────────────────────────────────────
export const GENERAL_SECTORS = ["geral", "saude", "educacao", "habitacao"] as const;
export const VAT_SECTORS = ["vat_restauracao", "vat_reparacao_auto", "vat_cabeleireiro", "vat_veterinario", "vat_cultura", "vat_ginasio", "vat_passes", "vat_imprensa"] as const;
export const EFATURA_SECTORS = [...GENERAL_SECTORS, ...VAT_SECTORS] as const;
export type EfaturaSector = (typeof EFATURA_SECTORS)[number];
export const SECTOR_LABELS: Record<EfaturaSector, string> = {
  geral: "General",
  saude: "Health",
  educacao: "Education",
  habitacao: "Housing",
  vat_restauracao: "Restaurants (VAT)",
  vat_reparacao_auto: "Car repair (VAT)",
  vat_cabeleireiro: "Hairdresser (VAT)",
  vat_veterinario: "Vet (VAT)",
  vat_cultura: "Culture (VAT)",
  vat_ginasio: "Gym (VAT)",
  vat_passes: "Transport passes (VAT)",
  vat_imprensa: "Press (VAT)",
};
export const VAT_RATES = [6, 13, 23] as const;

// ── categories (SPEC §3.4) ──────────────────────────────────────────────────
export const CATEGORY_KINDS = ["expense", "income"] as const;
export type CategoryKind = (typeof CATEGORY_KINDS)[number];

export const DEFAULT_EXPENSE_CATEGORIES: { name: string; bucket: BucketKey; mealCard: boolean; efatura: EfaturaSector | null; oneOff?: boolean }[] = [
  { name: "Rent", bucket: "fixed", mealCard: false, efatura: "habitacao" },
  { name: "Utilities", bucket: "fixed", mealCard: false, efatura: "geral" },
  { name: "Internet & phone", bucket: "fixed", mealCard: false, efatura: "geral" },
  { name: "Subscriptions", bucket: "fixed", mealCard: false, efatura: "geral" },
  { name: "Insurance", bucket: "fixed", mealCard: false, efatura: "geral" },
  { name: "Gym", bucket: "fixed", mealCard: false, efatura: "vat_ginasio" },
  { name: "Transport pass", bucket: "fixed", mealCard: false, efatura: "vat_passes" },
  { name: "Courses & lessons", bucket: "fixed", mealCard: false, efatura: "educacao" },
  { name: "Groceries", bucket: "flex", mealCard: true, efatura: "geral" },
  { name: "Eating out", bucket: "flex", mealCard: true, efatura: "vat_restauracao" },
  { name: "Coffee & snacks", bucket: "flex", mealCard: true, efatura: "vat_restauracao" },
  { name: "Delivery", bucket: "flex", mealCard: true, efatura: "geral" },
  { name: "Transport", bucket: "flex", mealCard: false, efatura: "geral" },
  { name: "Health & pharmacy", bucket: "flex", mealCard: false, efatura: "saude" },
  { name: "Personal care", bucket: "flex", mealCard: false, efatura: "vat_cabeleireiro" },
  { name: "Household", bucket: "flex", mealCard: false, efatura: "geral" },
  { name: "Supplements", bucket: "flex", mealCard: false, efatura: "geral" },
  { name: "Gear & electronics", bucket: "extras", mealCard: false, efatura: "geral", oneOff: true },
  { name: "Clothing", bucket: "extras", mealCard: false, efatura: "geral", oneOff: true },
  { name: "Going out & fun", bucket: "extras", mealCard: false, efatura: "geral", oneOff: true },
  { name: "Books & culture", bucket: "extras", mealCard: false, efatura: "vat_cultura", oneOff: true },
  { name: "Gifts", bucket: "extras", mealCard: false, efatura: "geral", oneOff: true },
  { name: "Travel", bucket: "extras", mealCard: false, efatura: "geral", oneOff: true },
  { name: "Other", bucket: "extras", mealCard: false, efatura: "geral", oneOff: true },
  { name: "Unlogged spending", bucket: "flex", mealCard: true, efatura: null },
];

export const DEFAULT_INCOME_CATEGORIES = ["Salary", "Meal card load", "Bonus", "Freelance (Category B)", "Sales", "Refunds & IRS", "Interest & dividends", "Gifts received", "Found money", "Other income"] as const;

/** Fixed names the ledger looks up (they exist in every database). */
export const SYSTEM_CATEGORIES = { unlogged: "Unlogged spending", found: "Found money", salary: "Salary", mealLoad: "Meal card load", bonus: "Bonus", freelance: "Freelance (Category B)", dividends: "Interest & dividends", sales: "Sales" } as const;

// ── income streams and split rules (SPEC §3.6, §3.8) ────────────────────────
export const STREAM_KINDS = ["salary", "meal_card", "bonus", "extra"] as const;
export type StreamKind = (typeof STREAM_KINDS)[number];
export const MEAL_MODES = ["per_worked_day", "fixed_monthly"] as const;
export type MealMode = (typeof MEAL_MODES)[number];
export const LOADS_FOR = ["current", "previous"] as const;
export type LoadsFor = (typeof LOADS_FOR)[number];
/** "payday", or the day of the month as a number. */
export type LoadDay = "payday" | number;

export const SPLIT_LINE_KINDS = ["fixed_amount", "percent", "bills_due", "goal_needs", "remainder"] as const;
export type SplitLineKind = (typeof SPLIT_LINE_KINDS)[number];
/** One line of a split rule. `target` is a bucket key, or `goal:<id>` for one goal.
 *  `value` is cents for fixed_amount, a percent (0-100) for percent, unused otherwise. */
export type SplitLine = { target: BucketKey | `goal:${number}`; kind: SplitLineKind; value?: number };

// ── bills, goals, advances, wishes (SPEC §3.10-§3.13) ───────────────────────
export const BILL_KINDS = ["bill", "subscription"] as const;
export type BillKind = (typeof BILL_KINDS)[number];
export const GOAL_KINDS = ["trip", "purchase", "buffer", "other"] as const;
export type GoalKind = (typeof GOAL_KINDS)[number];
export const GOAL_STATUSES = ["active", "done", "dropped"] as const;
export type GoalStatus = (typeof GOAL_STATUSES)[number];
export const ADVANCE_STATUSES = ["open", "repaid", "void"] as const;
export type AdvanceStatus = (typeof ADVANCE_STATUSES)[number];
export const ADVANCE_FROM = ["flex", "extras"] as const;
export const WISH_STATUSES = ["waiting", "ready", "bought", "dropped"] as const;
export type WishStatus = (typeof WISH_STATUSES)[number];

// ── portfolio and items (SPEC §3.14, §3.15) ─────────────────────────────────
export const TRADE_SIDES = ["buy", "sell"] as const;
export type TradeSide = (typeof TRADE_SIDES)[number];
export const PRICE_SOURCES = ["yahoo", "manual"] as const;
export const ITEM_CATEGORIES = ["electronics", "camera", "watch", "bike", "furniture", "other"] as const;
export type ItemCategory = (typeof ITEM_CATEGORIES)[number];
export const ITEM_METHODS = ["straight_line", "none", "manual"] as const;
export type ItemMethod = (typeof ITEM_METHODS)[number];
/** Default life (months) and residual share by category. `other` keeps its price. */
export const DEPRECIATION: Record<ItemCategory, { lifeMonths: number; residualPct: number } | null> = {
  electronics: { lifeMonths: 36, residualPct: 20 },
  camera: { lifeMonths: 36, residualPct: 25 },
  watch: { lifeMonths: 48, residualPct: 25 },
  bike: { lifeMonths: 60, residualPct: 30 },
  furniture: { lifeMonths: 84, residualPct: 10 },
  other: null,
};

// ── calendar, imports ───────────────────────────────────────────────────────
export const DAY_OFF_KINDS = ["vacation", "sick", "other"] as const;
export type DayOffKind = (typeof DAY_OFF_KINDS)[number];
export const IMPORT_FORMATS = ["csv", "html", "xlsx"] as const;
export const IMPORT_LINE_STATUSES = ["new", "accepted", "rejected", "duplicate"] as const;
export type ImportLineStatus = (typeof IMPORT_LINE_STATUSES)[number];
export const SIGN_MODES = ["signed", "debit_credit"] as const;

// ── who changed what ────────────────────────────────────────────────────────
/** `via` is the door a change came through; `client` names the Claude app (from the MCP
 *  handshake) plus the account label, so two subscriptions stay apart. */
/** `owner` is the person whose money this is, working in the app. */
export const ACTORS = ["owner", "claude", "system"] as const;
export const VIAS = ["app", "mcp", "inbox", "paste", "import", "seed", "schedule"] as const;
export type Actor = { actor: (typeof ACTORS)[number]; via: (typeof VIAS)[number]; client?: string | null };
export const ENTITIES = ["wallet", "category", "bucket", "txn", "allocation", "period", "stream", "split_rule", "bill", "goal", "advance", "wish", "instrument", "trade", "dividend", "price", "item", "snapshot", "import", "rule", "day_off", "payslip", "param", "doc", "setting", "batch"] as const;
export type Entity = (typeof ENTITIES)[number];

// ── settings (SPEC §8.12) ───────────────────────────────────────────────────
export type PaydayRule = { day: number | "last_working_day"; shift: "previous_working_day" };

export const SETTING_DEFAULTS = {
  /** The greeting name on Today. Empty: the config's `owner`, else no name. */
  ownerName: "",
  /** Setup checklist (SPEC §8.13): false until the owner finishes it. */
  setupDone: false,
  /** `payday`: a period runs payday to payday; `calendar`: calendar months. */
  periodMode: "payday" as "payday" | "calendar",
  payday: { day: "last_working_day", shift: "previous_working_day" } as PaydayRule,
  /** Optional observed holidays (both off by default). `municipalDay` is never stored: it is
   *  the config's `municipalHoliday`, filled in when the settings are read. */
  holidays: { carnaval: false, municipal: false, municipalDay: null as { name: string; month: number; day: number } | null },
  /** Advance guardrails: changed in the app only; set_setting refuses them from Claude. */
  guardrails: { maxOutstandingPeriods: 1, maxMonths: 6, oneOpen: false },
  /** Wishlist waiting period: days under / at or over the threshold (cents). */
  wishWait: { thresholdCents: 5000, shortDays: 7, longDays: 30 },
  /** Month close: where leftovers go. */
  close: { flexSweepTo: "buffer" as BucketKey, fixedSweepTo: "buffer" as BucketKey },
  /** IRS Jovem (SPEC §6.2). */
  /** `grossBaseCents`: the monthly gross base for the estimate when there are no payslips. */
  tax: { firstIncomeYear: null as number | null, benefitYearOverride: null as number | null, appliedInWithholding: false, birthYear: null as number | null, longHoldingExclusion: false, grossBaseCents: null as number | null },
  /** Category B extras move this share into the "Tax reserve" goal. */
  reservePct: 20,
  /** Hours per working day, for "cost in work hours". */
  hoursPerDay: 8,
  /** Potential capital: the three annual rates (percent) of the projection. */
  projectionRates: [0, 3, 6] as number[],
  /** Labels for the Claude subscriptions, shown next to Claude's changes. Empty: the config's `claudeAccounts`. */
  claudeAccounts: [] as string[],
  /** The year whose parameters the owner last confirmed (the January hero asks for the next). */
  paramsCheckedYear: 2026,
};
export type Settings = typeof SETTING_DEFAULTS;
export type SettingKey = keyof Settings;
/** Keys Claude may never set (SPEC §3.12). */
export const APP_ONLY_SETTINGS: readonly SettingKey[] = ["guardrails"];

// ── yearly parameters (SPEC §6.1) ───────────────────────────────────────────
// Seeds for the `param` table. Unverified values
// say so; the owner edits them in Settings. Computations read the table, never these.
export type ParamSeed = { year: number; key: string; value: unknown; source: string; verified: boolean };
const BRACKETS_2026 = [
  { upTo: 834200, rate: 12.5 },
  { upTo: 1258700, rate: 15.7 },
  { upTo: 1783800, rate: 21.2 },
  { upTo: 2308900, rate: 24.1 },
  { upTo: 2939700, rate: 31.1 },
  { upTo: 4309000, rate: 34.9 },
  { upTo: 4656600, rate: 43.1 },
  { upTo: 8663400, rate: 44.6 },
  { upTo: null, rate: 48 },
];
const DEDUCTIONS = { geral: { rate: 35, capCents: 25000 }, saude: { rate: 15, capCents: 100000 }, educacao: { rate: 30, capCents: 80000 }, habitacao: { rate: 15, capCents: 90000 } };
const VAT_SHARES = { vat_restauracao: 15, vat_reparacao_auto: 15, vat_cabeleireiro: 15, vat_veterinario: 15, vat_cultura: 15, vat_ginasio: 30, vat_passes: 100, vat_imprensa: 100 };
const JOVEM = { schedule: [100, 75, 75, 75, 50, 50, 50, 25, 25, 25], capIas: 55 };

// Units: keys ending in `_eur` are euros (they carry sub-cent precision, e.g. €10.455 a
// day); `capCents`/`upTo` are cents; rates and shares are percents.
export const DEFAULT_PARAMS: ParamSeed[] = [
  { year: 2025, key: "meal_card_daily_card_eur", value: 10.2, source: "Portaria 2025 (research)", verified: true },
  { year: 2025, key: "meal_card_daily_cash_eur", value: 6, source: "Portaria 2025 (research)", verified: true },
  { year: 2025, key: "ias_eur", value: 522.5, source: "Portaria 2025 (research)", verified: true },
  { year: 2025, key: "irs_jovem", value: JOVEM, source: "CIRS art. 12.º-B (research)", verified: true },
  { year: 2026, key: "meal_card_daily_card_eur", value: 10.455, source: "OE2026 (research)", verified: true },
  { year: 2026, key: "meal_card_daily_cash_eur", value: 6.15, source: "OE2026 (research)", verified: true },
  { year: 2026, key: "ias_eur", value: 537.13, source: "Portaria 2026 (research)", verified: true },
  { year: 2026, key: "irs_jovem", value: JOVEM, source: "CIRS art. 12.º-B (research)", verified: true },
  { year: 2026, key: "brackets", value: BRACKETS_2026, source: "OE2026 (research)", verified: true },
  { year: 2026, key: "minimo_existencia", value: 1288000, source: "OE2026 (research)", verified: true },
  { year: 2026, key: "deductions", value: DEDUCTIONS, source: "CIRS art. 78.º-B to 78.º-E (research)", verified: true },
  { year: 2026, key: "vat_refund", value: { shares: VAT_SHARES, capCents: 25000 }, source: "CIRS art. 78.º-F (research); cultura new in 2026", verified: true },
  { year: 2026, key: "capital_rate", value: 28, source: "CIRS art. 72.º (research)", verified: true },
  { year: 2026, key: "vat_usual_rates", value: { vat_restauracao: 13, vat_reparacao_auto: 23, vat_cabeleireiro: 23, vat_veterinario: 23, vat_cultura: 6, vat_ginasio: 23, vat_passes: 6, vat_imprensa: 6 }, source: "Usual mainland rates, the fallback when an invoice has no rate", verified: false },
  { year: 2026, key: "cat_a_specific_ias", value: 8.54, source: "Assumed 8.54 × IAS = €4,587.09 (research)", verified: false },
  { year: 2026, key: "irs_calendar", value: { efaturaBy: "2027-02-28", checkFrom: "2027-03-16", checkTo: "2027-03-31", fileFrom: "2027-04-01", fileTo: "2027-06-30" }, source: "Assumed to follow the 2026 pattern", verified: false },
];

// {owner} / {Owner} stand for the owner's name: `nameOwner` (packages/db/src/config.ts) fills
// them in when the doc is first written to a database.
// ── docs Claude reads ───────────────────────────────────────────────────────
export const DEFAULT_DOCS: { slug: string; title: string; body: string }[] = [
  {
    slug: "playbook",
    title: "Playbook",
    body: [
      "# How Claude works with Keel",
      "",
      "- Call `get_briefing` first, every session. Every amount you say comes from a tool; never invent one.",
      "- Amounts are euros with cents and always positive; `kind` gives the direction (expense or income).",
      "- Dates are YYYY-MM-DD in Lisbon time.",
      "- Bank statements go through `import_statement` and wait in the review queue. Nothing posts until {owner} confirms.",
      "- When {owner} tells you directly to record something, post it at once (status `posted`). It is marked as yours.",
      "- Meal-card movements and receipt photos: add them with status `review`. Read photos with the gemini bridge's `gemini_read` when it is available.",
      "- You record money; you never move real money and never advise on investments or tax moves.",
      "- Use `dryRun: true` when unsure, and `undo_batch` to take back a batch you wrote.",
      "",
      "## {Owner}'s notes",
      "",
      "({Owner} writes here what Claude should know: names of shops, habits, what counts as what.)",
    ].join("\n"),
  },
];
