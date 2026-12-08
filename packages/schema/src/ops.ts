import { z } from "zod";
import {
  ADVANCE_FROM,
  BILL_KINDS,
  BUCKET_KEYS,
  DAY_OFF_KINDS,
  EFATURA_SECTORS,
  GOAL_KINDS,
  GOAL_STATUSES,
  ITEM_CATEGORIES,
  ITEM_METHODS,
  LOADS_FOR,
  MEAL_MODES,
  SPLIT_LINE_KINDS,
  STREAM_KINDS,
  TRADE_SIDES,
} from "./money.ts";

// The one write contract for Claude (SPEC §5). The same ops arrive through three doors:
//   · MCP tools (apps/mcp): each tool's input is one op without the `op` key;
//   · data/inbox/*.json files (Cowork, scripts): `{ "ops": [ … ] }` or a bare array;
//   · the "Paste from Claude" box in the app (claude.ai on the phone or the web).
// All three end in applyOp()/applyBatch() in packages/db/src/ops.ts, which goes through the
// ledger, so the meal-card rule, the closed-period lock and the activity log apply alike.
//
// Amounts are euros (a number, or a string like "12,40") and always positive: `kind` gives
// the direction. parseMoney turns them into cents. Refs are an id, a slug or an exact name,
// compared accent-blind; two matches is an error that names both.

export const Ref = z.union([z.string().trim().min(1), z.number().int().positive()]);
export type Ref = z.infer<typeof Ref>;
export const When = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "expected YYYY-MM-DD");
export const PeriodKey = z.string().regex(/^\d{4}-\d{2}$/, "expected YYYY-MM");
/** Euros: 12.4, "12,40", "€1.234,56". Converted to cents by parseMoney (never a float in the DB). */
export const Money = z.union([z.number(), z.string().trim().min(1)]);
export type Money = z.infer<typeof Money>;
const Text = z.string().nullable().optional();
/** A bucket key, or a goal ref as `goal:<ref>` or `{ goal: <ref> }`. */
export const Target = z.union([z.enum(BUCKET_KEYS), z.string().regex(/^goal:.+$/), z.object({ goal: Ref })]);
export type Target = z.infer<typeof Target>;
const Receipt = z.object({ vatRate: z.union([z.literal(6), z.literal(13), z.literal(23)]).nullable().optional(), nifOnInvoice: z.boolean().nullable().optional(), efatura: z.enum(EFATURA_SECTORS).nullable().optional() });

export const SplitLineInput = z.object({ target: Target, kind: z.enum(SPLIT_LINE_KINDS), value: Money.optional() });

export const TxnItem = z.object({
  date: When,
  payee: Text,
  amount: Money,
  kind: z.enum(["expense", "income"]).optional(),
  wallet: Ref,
  category: Ref.optional(),
  note: Text,
  status: z.enum(["posted", "review"]).optional(),
  goal: Ref.nullable().optional(),
  /** One payment across wallets or categories: the splits' amounts must sum to `amount`. */
  splits: z.array(z.object({ wallet: Ref.optional(), category: Ref, amount: Money, memo: Text })).optional(),
  receipt: Receipt.optional(),
  refundOf: z.number().int().positive().optional(),
  externalId: Text,
});
export type TxnItem = z.infer<typeof TxnItem>;

const common = { dryRun: z.boolean().optional() };
const op = <N extends string, S extends z.ZodRawShape>(name: N, shape: S) => z.object({ op: z.literal(name), ...common, ...shape });

export const BillFields = {
  name: z.string().trim().min(1),
  kind: z.enum(BILL_KINDS).optional(),
  payeePattern: Text,
  amount: Money,
  min: Money.nullable().optional(),
  max: Money.nullable().optional(),
  everyMonths: z.number().int().min(1).max(24).optional(),
  anchorDay: z.number().int().min(1).max(31),
  anchorMonth: z.number().int().min(1).max(12).nullable().optional(),
  wallet: Ref.nullable().optional(),
  category: Ref.nullable().optional(),
  autopay: z.boolean().optional(),
  url: Text,
  note: Text,
  startedOn: When.nullable().optional(),
  cancelledOn: When.nullable().optional(),
};

export const GoalFields = {
  name: z.string().trim().min(1),
  kind: z.enum(GOAL_KINDS).optional(),
  target: Money,
  targetDate: When.nullable().optional(),
  priority: z.number().int().min(1).max(99).optional(),
  status: z.enum(GOAL_STATUSES).optional(),
  vaultNote: Text,
  lines: z.array(z.object({ label: z.string().trim().min(1), planned: Money })).optional(),
};

export const WishFields = { name: z.string().trim().min(1), price: Money, url: Text, goal: Ref.nullable().optional(), note: Text };

export const InstrumentFields = {
  isin: z.string().trim().regex(/^[A-Z]{2}[A-Z0-9]{9}\d$/, "expected an ISIN"),
  name: z.string().trim().min(1),
  yahooSymbol: Text,
  exchange: Text,
  currency: z.string().length(3).optional(),
  assetClass: Text,
  targetPct: z.number().min(0).max(100).nullable().optional(),
  note: Text,
};

export const ItemFields = {
  name: z.string().trim().min(1),
  category: z.enum(ITEM_CATEGORIES).optional(),
  boughtOn: When,
  price: Money,
  method: z.enum(ITEM_METHODS).optional(),
  lifeMonths: z.number().int().positive().nullable().optional(),
  residual: Money.nullable().optional(),
  manualValue: Money.nullable().optional(),
  manualOn: When.nullable().optional(),
  uses: z.number().int().nonnegative().nullable().optional(),
  warrantyUntil: When.nullable().optional(),
  soldOn: When.nullable().optional(),
  soldFor: Money.nullable().optional(),
  note: Text,
};

export const PayslipFields = {
  month: PeriodKey,
  payDate: When.nullable().optional(),
  grossBase: Money.optional(),
  duodecimos: Money.optional(),
  mealExempt: Money.optional(),
  mealTaxable: Money.optional(),
  bonus: Money.optional(),
  irsWithheld: Money.optional(),
  ssWithheld: Money.optional(),
  net: Money.optional(),
  txn: z.number().int().positive().nullable().optional(),
  note: Text,
};

export const Op = z.discriminatedUnion("op", [
  // transactions
  op("add_transactions", { items: z.array(TxnItem).min(1) }),
  op("update_transaction", {
    txn: z.number().int().positive(),
    date: When.optional(),
    payee: Text,
    note: Text,
    amount: Money.optional(),
    wallet: Ref.optional(),
    category: Ref.optional(),
    goal: Ref.nullable().optional(),
    status: z.enum(["posted", "review"]).optional(),
    receipt: Receipt.optional(),
  }),
  op("void_transaction", { txn: z.number().int().positive(), reason: z.string().trim().min(1) }),
  // Strict: a transfer has no category, so one passed by mistake is refused, not ignored.
  op("transfer", { date: When, from: Ref, to: Ref, amount: Money, note: Text }).strict(),
  // expected entries and balances
  op("confirm_expected", { entry: z.number().int().positive(), amount: Money.optional(), date: When.optional() }),
  op("skip_expected", { entry: z.number().int().positive(), reason: Text }),
  op("set_balance", { wallet: Ref, date: When, balance: Money }),
  // imports and rules
  op("import_statement", { wallet: Ref, profile: Ref.optional(), text: z.string().optional(), path: z.string().optional(), fileName: Text }),
  op("review_imports", {
    decisions: z
      .array(
        z.object({
          line: z.number().int().positive(),
          action: z.enum(["accept", "reject", "change", "split"]),
          category: Ref.optional(),
          matchTo: z.number().int().positive().optional(),
          splits: z.array(z.object({ category: Ref, amount: Money })).optional(),
        }),
      )
      .min(1),
  }),
  op("upsert_rule", { pattern: z.string().trim().min(1), category: Ref, wallet: Ref.nullable().optional() }),
  // buckets, streams and bills
  op("move_money", { period: PeriodKey.optional(), from: z.union([Target, z.literal("unassigned")]), to: Target, amount: Money, reason: Text }),
  op("set_split_rule", { stream: Ref.nullable(), lines: z.array(SplitLineInput) }),
  op("upsert_stream", {
    stream: Ref.optional(),
    name: z.string().trim().min(1),
    kind: z.enum(STREAM_KINDS),
    wallet: Ref,
    category: Ref.optional(),
    amount: Money.nullable().optional(),
    months: z.array(z.number().int().min(1).max(12)).nullable().optional(),
    mode: z.enum(MEAL_MODES).nullable().optional(),
    loadsFor: z.enum(LOADS_FOR).nullable().optional(),
    loadDay: z.union([z.literal("payday"), z.number().int().min(1).max(31)]).nullable().optional(),
    categoryB: z.boolean().optional(),
    active: z.boolean().optional(),
  }),
  op("upsert_bill", { bill: Ref.optional(), ...BillFields }),
  // plans
  op("upsert_goal", { goal: Ref.optional(), ...GoalFields }),
  op("open_advance", { amount: Money, from: z.enum(ADVANCE_FROM), reason: z.string().trim().min(1), months: z.number().int().min(1).max(24) }),
  op("repay_advance", { advance: z.number().int().positive(), amount: Money, from: z.union([Target, z.literal("unassigned")]) }),
  op("upsert_wish", { wish: Ref.optional(), ...WishFields }),
  op("buy_wish", { wish: Ref, date: When, wallet: Ref, amount: Money.optional(), category: Ref.optional() }),
  op("drop_wish", { wish: Ref }),
  // portfolio and items
  op("upsert_instrument", InstrumentFields),
  op("record_trade", { date: When, instrument: Ref, wallet: Ref, side: z.enum(TRADE_SIDES), quantity: z.number().positive(), price: z.number().positive(), fxToEur: z.number().positive().optional(), fees: Money.optional(), note: Text }),
  op("record_dividend", { date: When, instrument: Ref, wallet: Ref, gross: Money, withheld: Money.optional(), country: Text, currency: z.string().length(3).optional(), fxToEur: z.number().positive().optional() }),
  op("set_price", { instrument: Ref, date: When, close: z.number().positive() }),
  op("upsert_item", { item: Ref.optional(), ...ItemFields }),
  // calendar and tax
  op("add_day_off", { from: When, to: When.optional(), kind: z.enum(DAY_OFF_KINDS), note: Text }),
  op("upsert_payslip", PayslipFields),
  // admin
  op("close_period", { period: PeriodKey, note: Text }),
  op("write_doc", { slug: z.string().regex(/^[a-z0-9-]{2,40}$/), title: Text, body: z.string() }),
  op("set_setting", { key: z.string().min(1), value: z.unknown() }),
  op("undo_batch", { batch: z.string().min(1) }),
]);
export type Op = z.infer<typeof Op>;
export type OpName = Op["op"];
export type OpOf<N extends OpName> = Extract<Op, { op: N }>;
export const OP_NAMES = Op.options.map((o) => o.shape.op.value) as OpName[];

/** A file or a pasted block: `{ "ops": [...] }`, a bare array, or one op object. `atomic`
 *  (default true) runs the batch in one DB transaction; `dryRun` rolls it back and reports. */
export const OpBatch = z.union([z.object({ ops: z.array(z.unknown()), atomic: z.boolean().optional(), dryRun: z.boolean().optional() }), z.array(z.unknown()), z.object({ op: z.string() }).passthrough()]);

export function opsOf(batch: z.infer<typeof OpBatch>): unknown[] {
  if (Array.isArray(batch)) return batch;
  if ("ops" in batch && Array.isArray(batch.ops)) return batch.ops;
  return [batch];
}

export type OpResult = { op: string; ok: boolean; detail?: string; entity?: string; id?: number; ref?: string | number; batch?: string; dryRun?: boolean; changes?: string[] };
