import { eq, notInArray, sql, type AnyColumn } from "drizzle-orm";
import { customType, index, integer, primaryKey, real, sqliteTable, text, uniqueIndex } from "drizzle-orm/sqlite-core";
import {
  ACTORS,
  ADVANCE_STATUSES,
  ALLOCATION_SOURCES,
  BILL_KINDS,
  CATEGORY_KINDS,
  DAY_OFF_KINDS,
  ENTITIES,
  GOAL_KINDS,
  GOAL_STATUSES,
  IMPORT_FORMATS,
  IMPORT_LINE_STATUSES,
  ITEM_CATEGORIES,
  ITEM_METHODS,
  LOADS_FOR,
  MEAL_MODES,
  PRICE_SOURCES,
  ROLLOVERS,
  SIGN_MODES,
  STREAM_KINDS,
  TRADE_SIDES,
  TXN_KINDS,
  TXN_SOURCES,
  TXN_STATUSES,
  VIAS,
  WALLET_KINDS,
  WISH_STATUSES,
} from "@bt/schema";
import type { BucketKey, EfaturaSector, SplitLine } from "@bt/schema";

// One database file (SPEC §9.4). Money columns are signed INTEGER cents; quantities and
// prices are REAL. Timestamps are ISO-8601 text in UTC; dates are YYYY-MM-DD in Lisbon.
// Nothing is deleted: transactions are voided (status `void`), allocations get voidedAt.

const createdAt = () => text("created_at").notNull().default(sql`(strftime('%Y-%m-%dT%H:%M:%fZ','now'))`);
const updatedAt = () => text("updated_at").notNull().default(sql`(strftime('%Y-%m-%dT%H:%M:%fZ','now'))`);
/** Who made a change. Stored as text; anything that is not `claude` or `system` reads as
 *  `owner`, so a database written before the owner's id became `owner` needs no migration.
 *  In a WHERE clause compare with `actorIs` (below), not `eq`. */
const actorText = customType<{ data: (typeof ACTORS)[number]; driverData: string }>({
  dataType: () => "text",
  fromDriver: (v) => (v === "claude" || v === "system" ? v : "owner"),
  toDriver: (v) => v,
});
/** The WHERE condition for one actor: `owner` matches every row that is neither Claude's nor the system's. */
export const actorIs = (col: AnyColumn, who: (typeof ACTORS)[number]) => (who === "owner" ? notInArray(col, ["claude", "system"]) : eq(col, who));
const actorCols = () => ({ batchId: text("batch_id"), actor: actorText("actor").notNull().default("owner"), via: text("via", { enum: VIAS }).notNull().default("app"), client: text("client") });

// ── wallets, buckets, categories ────────────────────────────────────────────
export const wallet = sqliteTable("wallet", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  name: text("name").notNull(),
  kind: text("kind", { enum: WALLET_KINDS }).notNull(),
  /** `food` for a meal card: its postings must use a meal-card-eligible category. */
  scope: text("scope"),
  openingCents: integer("opening_cents").notNull().default(0),
  openingDate: text("opening_date"),
  archivedAt: text("archived_at"),
  sort: integer("sort").notNull().default(0),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
});

export const bucket = sqliteTable("bucket", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  key: text("key").$type<BucketKey>().notNull().unique(),
  name: text("name").notNull(),
  rollover: text("rollover", { enum: ROLLOVERS }).notNull().default("roll"),
  sweepTo: text("sweep_to").$type<BucketKey | null>(),
  system: integer("system", { mode: "boolean" }).notNull().default(false),
  sort: integer("sort").notNull().default(0),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
});

export const category = sqliteTable("category", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  name: text("name").notNull(),
  kind: text("kind", { enum: CATEGORY_KINDS }).notNull(),
  bucketId: integer("bucket_id").references(() => bucket.id),
  mealCard: integer("meal_card", { mode: "boolean" }).notNull().default(false),
  efatura: text("efatura").$type<EfaturaSector | null>(),
  /** One-off spending: check_afford's auto source tries Extras first. */
  oneOff: integer("one_off", { mode: "boolean" }).notNull().default(false),
  archivedAt: text("archived_at"),
  sort: integer("sort").notNull().default(0),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
});

// ── the ledger ──────────────────────────────────────────────────────────────
export const txn = sqliteTable(
  "txn",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    date: text("date").notNull(),
    kind: text("kind", { enum: TXN_KINDS }).notNull(),
    status: text("status", { enum: TXN_STATUSES }).notNull(),
    payee: text("payee"),
    note: text("note"),
    source: text("source", { enum: TXN_SOURCES }).notNull().default("manual"),
    externalId: text("external_id"),
    hash: text("hash"),
    streamId: integer("stream_id"),
    billId: integer("bill_id"),
    /** Expected entries: the due date they were generated for (idempotency key with stream/bill). */
    expectedFor: text("expected_for"),
    /** Expected entries: the computed amount (cents, positive) before the owner confirms. */
    expectedCents: integer("expected_cents"),
    goalId: integer("goal_id"),
    itemId: integer("item_id"),
    refundOf: integer("refund_of"),
    vatRate: integer("vat_rate"),
    nifOnInvoice: integer("nif_on_invoice", { mode: "boolean" }),
    efatura: text("efatura").$type<EfaturaSector | null>(),
    importLineId: integer("import_line_id"),
    voidReason: text("void_reason"),
    voidedAt: text("voided_at"),
    ...actorCols(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    index("txn_date_idx").on(t.date),
    index("txn_status_idx").on(t.status),
    index("txn_batch_idx").on(t.batchId),
    uniqueIndex("txn_external_uq").on(t.source, t.externalId).where(sql`external_id is not null`),
    uniqueIndex("txn_stream_expected_uq").on(t.streamId, t.expectedFor).where(sql`stream_id is not null and expected_for is not null`),
    uniqueIndex("txn_bill_expected_uq").on(t.billId, t.expectedFor).where(sql`bill_id is not null and expected_for is not null`),
  ],
);

export const posting = sqliteTable(
  "posting",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    txnId: integer("txn_id")
      .notNull()
      .references(() => txn.id),
    walletId: integer("wallet_id")
      .notNull()
      .references(() => wallet.id),
    amountCents: integer("amount_cents").notNull(),
    categoryId: integer("category_id").references(() => category.id),
    /** Explicit bucket (wins over goal, meal card and category, SPEC §3.3). */
    bucketId: integer("bucket_id").references(() => bucket.id),
    memo: text("memo"),
  },
  (t) => [index("posting_txn_idx").on(t.txnId), index("posting_wallet_idx").on(t.walletId)],
);

export const allocation = sqliteTable(
  "allocation",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    period: text("period").notNull(),
    bucketId: integer("bucket_id")
      .notNull()
      .references(() => bucket.id),
    goalId: integer("goal_id"),
    amountCents: integer("amount_cents").notNull(),
    source: text("source", { enum: ALLOCATION_SOURCES }).notNull(),
    txnId: integer("txn_id"),
    advanceId: integer("advance_id"),
    note: text("note"),
    voidedAt: text("voided_at"),
    ...actorCols(),
    createdAt: createdAt(),
  },
  (t) => [index("allocation_period_idx").on(t.period), index("allocation_batch_idx").on(t.batchId), index("allocation_txn_idx").on(t.txnId)],
);

export const period = sqliteTable("period", {
  key: text("key").primaryKey(),
  start: text("start").notNull(),
  end: text("end").notNull(),
  closedAt: text("closed_at"),
  closedBy: text("closed_by"),
  /** The batch that closed it: reopening voids that batch's allocations. */
  closeBatchId: text("close_batch_id"),
  sentence: text("sentence"),
  note: text("note"),
});

// ── income and bills ────────────────────────────────────────────────────────
export const stream = sqliteTable("stream", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  name: text("name").notNull(),
  kind: text("kind", { enum: STREAM_KINDS }).notNull(),
  walletId: integer("wallet_id")
    .notNull()
    .references(() => wallet.id),
  categoryId: integer("category_id").references(() => category.id),
  /** Salary and bonus: the last confirmed net; fixed_monthly meal card: the monthly amount. */
  amountCents: integer("amount_cents"),
  /** Bonus months, 1-12. */
  months: text("months", { mode: "json" }).$type<number[] | null>(),
  mode: text("mode", { enum: MEAL_MODES }),
  loadsFor: text("loads_for", { enum: LOADS_FOR }),
  /** "payday" or a day of the month. */
  loadDay: text("load_day", { mode: "json" }).$type<"payday" | number | null>(),
  categoryB: integer("category_b", { mode: "boolean" }).notNull().default(false),
  active: integer("active", { mode: "boolean" }).notNull().default(true),
  sort: integer("sort").notNull().default(0),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
});

export const splitRule = sqliteTable("split_rule", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  /** Null = the shared default rule for extras. */
  streamId: integer("stream_id").unique(),
  lines: text("lines", { mode: "json" }).$type<SplitLine[]>().notNull(),
  updatedAt: updatedAt(),
});

export const bill = sqliteTable("bill", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  name: text("name").notNull(),
  kind: text("kind", { enum: BILL_KINDS }).notNull().default("bill"),
  payeePattern: text("payee_pattern"),
  amountCents: integer("amount_cents").notNull(),
  minCents: integer("min_cents"),
  maxCents: integer("max_cents"),
  everyMonths: integer("every_months").notNull().default(1),
  anchorDay: integer("anchor_day").notNull(),
  /** The month (1-12) of one due date, for bills every 3, 6 or 12 months. */
  anchorMonth: integer("anchor_month"),
  walletId: integer("wallet_id").references(() => wallet.id),
  categoryId: integer("category_id").references(() => category.id),
  autopay: integer("autopay", { mode: "boolean" }).notNull().default(false),
  url: text("url"),
  note: text("note"),
  startedOn: text("started_on"),
  cancelledOn: text("cancelled_on"),
  priceChangedAt: text("price_changed_at"),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
});

// ── plans ───────────────────────────────────────────────────────────────────
export const goal = sqliteTable("goal", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  name: text("name").notNull(),
  kind: text("kind", { enum: GOAL_KINDS }).notNull().default("other"),
  targetCents: integer("target_cents").notNull(),
  targetDate: text("target_date"),
  priority: integer("priority").notNull().default(1),
  status: text("status", { enum: GOAL_STATUSES }).notNull().default("active"),
  vaultNote: text("vault_note"),
  createdOn: text("created_on").notNull(),
  doneOn: text("done_on"),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
});

export const goalLine = sqliteTable("goal_line", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  goalId: integer("goal_id")
    .notNull()
    .references(() => goal.id),
  label: text("label").notNull(),
  plannedCents: integer("planned_cents").notNull(),
  sort: integer("sort").notNull().default(0),
});

export const advance = sqliteTable("advance", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  createdOn: text("created_on").notNull(),
  /** The period the money was advanced into. */
  period: text("period").notNull(),
  amountCents: integer("amount_cents").notNull(),
  bucketId: integer("bucket_id")
    .notNull()
    .references(() => bucket.id),
  reason: text("reason").notNull(),
  months: integer("months").notNull(),
  status: text("status", { enum: ADVANCE_STATUSES }).notNull().default("open"),
  closedOn: text("closed_on"),
  ...actorCols(),
  createdAt: createdAt(),
});

export const wish = sqliteTable("wish", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  name: text("name").notNull(),
  priceCents: integer("price_cents").notNull(),
  url: text("url"),
  addedOn: text("added_on").notNull(),
  waitUntil: text("wait_until").notNull(),
  status: text("status", { enum: WISH_STATUSES }).notNull().default("waiting"),
  goalId: integer("goal_id"),
  txnId: integer("txn_id"),
  droppedOn: text("dropped_on"),
  note: text("note"),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
});

// ── portfolio ───────────────────────────────────────────────────────────────
export const instrument = sqliteTable("instrument", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  isin: text("isin").notNull().unique(),
  name: text("name").notNull(),
  yahooSymbol: text("yahoo_symbol"),
  exchange: text("exchange"),
  currency: text("currency").notNull().default("EUR"),
  assetClass: text("asset_class"),
  targetPct: real("target_pct"),
  note: text("note"),
  createdAt: createdAt(),
});

export const trade = sqliteTable("trade", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  date: text("date").notNull(),
  instrumentId: integer("instrument_id")
    .notNull()
    .references(() => instrument.id),
  walletId: integer("wallet_id")
    .notNull()
    .references(() => wallet.id),
  side: text("side", { enum: TRADE_SIDES }).notNull(),
  quantity: real("quantity").notNull(),
  /** In the instrument's currency. */
  price: real("price").notNull(),
  fxToEur: real("fx_to_eur").notNull().default(1),
  feesCents: integer("fees_cents").notNull().default(0),
  cashTxnId: integer("cash_txn_id"),
  note: text("note"),
  voidedAt: text("voided_at"),
  ...actorCols(),
  createdAt: createdAt(),
});

export const dividend = sqliteTable("dividend", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  date: text("date").notNull(),
  instrumentId: integer("instrument_id")
    .notNull()
    .references(() => instrument.id),
  walletId: integer("wallet_id")
    .notNull()
    .references(() => wallet.id),
  grossCents: integer("gross_cents").notNull(),
  withheldCents: integer("withheld_cents").notNull().default(0),
  country: text("country"),
  currency: text("currency").notNull().default("EUR"),
  fxToEur: real("fx_to_eur").notNull().default(1),
  cashTxnId: integer("cash_txn_id"),
  createdAt: createdAt(),
});

export const price = sqliteTable(
  "price",
  {
    instrumentId: integer("instrument_id")
      .notNull()
      .references(() => instrument.id),
    date: text("date").notNull(),
    close: real("close").notNull(),
    currency: text("currency").notNull(),
    source: text("source", { enum: PRICE_SOURCES }).notNull(),
  },
  (t) => [primaryKey({ columns: [t.instrumentId, t.date, t.source] })],
);

export const fxRate = sqliteTable(
  "fx_rate",
  {
    date: text("date").notNull(),
    currency: text("currency").notNull(),
    rateToEur: real("rate_to_eur").notNull(),
  },
  (t) => [primaryKey({ columns: [t.date, t.currency] })],
);

// ── items and snapshots ─────────────────────────────────────────────────────
export const item = sqliteTable("item", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  name: text("name").notNull(),
  category: text("category", { enum: ITEM_CATEGORIES }).notNull().default("other"),
  boughtOn: text("bought_on").notNull(),
  priceCents: integer("price_cents").notNull(),
  method: text("method", { enum: ITEM_METHODS }).notNull().default("straight_line"),
  lifeMonths: integer("life_months"),
  residualCents: integer("residual_cents"),
  manualCents: integer("manual_cents"),
  manualOn: text("manual_on"),
  uses: integer("uses"),
  warrantyUntil: text("warranty_until"),
  soldOn: text("sold_on"),
  soldCents: integer("sold_cents"),
  txnId: integer("txn_id"),
  note: text("note"),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
});

export type SnapshotParts = { wallets: { id: number; name: string; kind: string; cents: number }[]; holdings?: { isin: string; name: string; cents: number }[] };

export const snapshot = sqliteTable("snapshot", {
  period: text("period").primaryKey(),
  takenAt: text("taken_at").notNull(),
  liquidCents: integer("liquid_cents").notNull(),
  mealCardCents: integer("meal_card_cents").notNull(),
  investedCents: integer("invested_cents").notNull(),
  itemsCents: integer("items_cents").notNull(),
  advancesCents: integer("advances_cents").notNull(),
  netWorthCents: integer("net_worth_cents").notNull(),
  parts: text("parts", { mode: "json" }).$type<SnapshotParts>(),
});

// ── imports ─────────────────────────────────────────────────────────────────
export type ImportColumns = { date: number | string; description: number | string; amount?: number | string; debit?: number | string; credit?: number | string; balance?: number | string };

export const importProfile = sqliteTable("import_profile", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  name: text("name").notNull(),
  walletId: integer("wallet_id").references(() => wallet.id),
  format: text("format", { enum: IMPORT_FORMATS }).notNull().default("csv"),
  delimiter: text("delimiter"),
  encoding: text("encoding"),
  skipRows: integer("skip_rows").notNull().default(0),
  dateFormat: text("date_format"),
  decimal: text("decimal"),
  columns: text("columns", { mode: "json" }).$type<ImportColumns>(),
  signMode: text("sign_mode", { enum: SIGN_MODES }).notNull().default("signed"),
  createdAt: createdAt(),
});

export const importBatch = sqliteTable("import_batch", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  walletId: integer("wallet_id")
    .notNull()
    .references(() => wallet.id),
  profileId: integer("profile_id"),
  fileName: text("file_name"),
  source: text("source"),
  rows: integer("rows").notNull().default(0),
  ...actorCols(),
  createdAt: createdAt(),
});

export const importLine = sqliteTable(
  "import_line",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    batchId: integer("batch_id")
      .notNull()
      .references(() => importBatch.id),
    walletId: integer("wallet_id")
      .notNull()
      .references(() => wallet.id),
    date: text("date").notNull(),
    payee: text("payee").notNull(),
    amountCents: integer("amount_cents").notNull(),
    balanceCents: integer("balance_cents"),
    raw: text("raw", { mode: "json" }).$type<Record<string, unknown>>(),
    hash: text("hash").notNull(),
    status: text("status", { enum: IMPORT_LINE_STATUSES }).notNull().default("new"),
    suggestedCategoryId: integer("suggested_category_id"),
    matchTxnId: integer("match_txn_id"),
    matchBillId: integer("match_bill_id"),
    txnId: integer("txn_id"),
    decidedAt: text("decided_at"),
    createdAt: createdAt(),
  },
  (t) => [index("import_line_hash_idx").on(t.hash), index("import_line_status_idx").on(t.status)],
);

export const rule = sqliteTable("rule", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  /** The normalised payee (fold, whitespace collapsed, digits dropped). */
  pattern: text("pattern").notNull(),
  categoryId: integer("category_id")
    .notNull()
    .references(() => category.id),
  walletId: integer("wallet_id"),
  hits: integer("hits").notNull().default(0),
  lastUsed: text("last_used"),
  createdBy: text("created_by"),
  createdAt: createdAt(),
});

// ── calendar and tax ────────────────────────────────────────────────────────
export const dayOff = sqliteTable("day_off", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  date: text("date").notNull().unique(),
  kind: text("kind", { enum: DAY_OFF_KINDS }).notNull(),
  note: text("note"),
  createdAt: createdAt(),
});

export const payslip = sqliteTable("payslip", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  /** YYYY-MM */
  month: text("month").notNull().unique(),
  payDate: text("pay_date"),
  grossBaseCents: integer("gross_base_cents").notNull().default(0),
  duodecimosCents: integer("duodecimos_cents").notNull().default(0),
  mealExemptCents: integer("meal_exempt_cents").notNull().default(0),
  mealTaxableCents: integer("meal_taxable_cents").notNull().default(0),
  bonusCents: integer("bonus_cents").notNull().default(0),
  irsWithheldCents: integer("irs_withheld_cents").notNull().default(0),
  ssWithheldCents: integer("ss_withheld_cents").notNull().default(0),
  netCents: integer("net_cents").notNull().default(0),
  txnId: integer("txn_id"),
  note: text("note"),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
});

export const param = sqliteTable(
  "param",
  {
    year: integer("year").notNull(),
    key: text("key").notNull(),
    value: text("value", { mode: "json" }).$type<unknown>().notNull(),
    source: text("source"),
    verified: integer("verified", { mode: "boolean" }).notNull().default(false),
    updatedAt: updatedAt(),
  },
  (t) => [primaryKey({ columns: [t.year, t.key] })],
);

// ── system ──────────────────────────────────────────────────────────────────
export const doc = sqliteTable("doc", {
  slug: text("slug").primaryKey(),
  title: text("title").notNull(),
  body: text("body").notNull().default(""),
  updatedAt: updatedAt(),
  updatedBy: text("updated_by"),
});

export const setting = sqliteTable("setting", {
  key: text("key").primaryKey(),
  value: text("value", { mode: "json" }).$type<unknown>().notNull(),
  updatedAt: updatedAt(),
});

/** Who changed what. Never edited. */
export const activityLog = sqliteTable(
  "activity_log",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    at: text("at").notNull(),
    actor: actorText("actor").notNull(),
    via: text("via", { enum: VIAS }).notNull(),
    client: text("client"),
    action: text("action").notNull(),
    entity: text("entity", { enum: ENTITIES }).notNull(),
    entityId: integer("entity_id"),
    period: text("period"),
    summary: text("summary").notNull(),
    data: text("data", { mode: "json" }).$type<Record<string, unknown> | null>(),
    batchId: text("batch_id"),
  },
  (t) => [index("activity_at_idx").on(t.at), index("activity_batch_idx").on(t.batchId)],
);
