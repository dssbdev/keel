import { Op, OpBatch, opsOf, type Actor, type BucketKey, type Money, type OpResult, type Ref, type SplitLine, type Target } from "@bt/schema";
import { eq } from "drizzle-orm";
import type { Db, Dbx, Tx } from "./index.ts";
import { activityLog } from "./schema.ts";
import * as L from "./ledger.ts";
import { parseMoney } from "./money/parse.ts";
import { parseStatement } from "./import/parse.ts";

// Applies Claude's ops (packages/schema/src/ops.ts) through the ledger. The MCP server, the
// inbox and the app's paste box all call applyOp / applyBatch, so an op means the same thing
// whichever door it came through. A batch shares one batch id (undo_batch takes it back),
// runs in one transaction by default (`atomic`), and `dryRun` rolls everything back and
// reports what would have changed.

const bad = (op: string, detail: string, ref?: Ref): OpResult => ({ op, ok: false, detail, ref });
const cents = (m: Money) => parseMoney(m);
const optCents = (m: Money | null | undefined) => (m == null ? null : parseMoney(m));

function fromResult(op: string, entity: string, r: L.Result<object>, extra: Partial<OpResult> = {}): OpResult {
  if (!r.ok) return bad(op, r.error);
  const id = "id" in r && typeof r.id === "number" ? r.id : undefined;
  return { op, ok: true, entity, id, ...extra };
}

class Rollback extends Error {
  constructor(readonly results: OpResult[]) {
    super("rollback");
  }
}

/** A target (`flex`, `goal:Trip`, `{ goal: 3 }`) as a bucket + goal id, or a sentence. */
async function needTarget(db: Dbx, t: Target): Promise<L.AllocTarget | string> {
  const ref = typeof t === "object" ? t.goal : t.startsWith("goal:") ? t.slice(5) : null;
  if (ref === null) return { bucket: t as BucketKey };
  const g = await L.needGoal(db, ref);
  return typeof g === "string" ? g : { bucket: "goals", goalId: g.id };
}

async function needFrom(db: Dbx, t: Target | "unassigned"): Promise<L.AllocTarget | "unassigned" | string> {
  return t === "unassigned" ? "unassigned" : needTarget(db, t);
}

/** Upserts find the row by ref, else by exact name (accent-blind), else create. */
async function existing<T extends { id: number; name: string }>(find: (db: Dbx, ref: Ref) => Promise<T | string>, db: Dbx, ref: Ref | undefined, name: string): Promise<number | undefined | string> {
  if (ref !== undefined) {
    const r = await find(db, ref);
    return typeof r === "string" ? r : r.id;
  }
  const r = await find(db, name);
  return typeof r === "string" ? (r.startsWith("no ") ? undefined : r) : r.id;
}

/** Ops that change what's expected (a bill's price, a salary, payday, a day off). After one
 *  lands, the pending expected entries are brought up to date, as the app does after its
 *  own saves: a new phone price shows on the entry due today, not tomorrow. */
const RESHAPES_EXPECTED = new Set(["upsert_bill", "upsert_stream", "add_day_off", "set_setting"]);

async function refreshExpected(db: Dbx, ops: Op[], results: OpResult[]) {
  if (!ops.some((x, i) => RESHAPES_EXPECTED.has(x.op) && results[i]?.ok)) return;
  try {
    await L.generateExpected(db as Db);
  } catch {}
}

/** One op, validated and applied. Never throws: failures come back as `ok: false`. */
export async function applyOp(db: Dbx, a: Actor, raw: unknown, o: { batchId?: string; dryRun?: boolean } = {}): Promise<OpResult> {
  const name = (raw as { op?: string } | null)?.op ?? "?";
  const parsed = Op.safeParse(raw);
  if (!parsed.success) return bad(name, parsed.error.issues.map((i) => `${i.path.join(".") || "op"}: ${i.message}`).join("; "));
  const batchId = o.batchId ?? L.newBatchId();
  if (o.dryRun || parsed.data.dryRun) return dry(db, a, batchId, [parsed.data]).then((r) => r[0]!);
  try {
    const r = await apply(db, a, parsed.data, batchId);
    await refreshExpected(db, [parsed.data], [r]);
    return { ...r, batch: batchId };
  } catch (e) {
    return bad(name, (e as Error).message);
  }
}

/** Runs ops in a transaction, collects what they'd change, then rolls everything back. */
async function dry(db: Dbx, a: Actor, batchId: string, ops: Op[]): Promise<OpResult[]> {
  try {
    await (db as Db).transaction(async (tx) => {
      const results: OpResult[] = [];
      let seen = 0;
      for (const op of ops) {
        let r: OpResult;
        try {
          r = await apply(tx, a, op, batchId);
        } catch (e) {
          r = bad(op.op, (e as Error).message);
        }
        const logged = await tx.select({ summary: activityLog.summary }).from(activityLog).where(eq(activityLog.batchId, batchId));
        results.push({ ...r, dryRun: true, changes: r.ok ? logged.slice(seen).map((l) => l.summary) : undefined });
        seen = logged.length;
        if (!r.ok) break;
      }
      throw new Rollback(results);
    });
  } catch (e) {
    if (e instanceof Rollback) return e.results;
    return [bad(ops[0]?.op ?? "batch", (e as Error).message)];
  }
  return [];
}

export async function applyBatch(db: Db, a: Actor, input: unknown, opts: { atomic?: boolean; dryRun?: boolean } = {}): Promise<OpResult[]> {
  let raw = input;
  if (typeof input === "string") {
    const text = input.trim().replace(/^```(?:json)?\s*/i, "").replace(/```\s*$/, "");
    try {
      raw = JSON.parse(text);
    } catch (e) {
      return [bad("batch", `not JSON: ${(e as Error).message}`)];
    }
  }
  const batch = OpBatch.safeParse(raw);
  if (!batch.success) return [bad("batch", "expected { ops: [...] }, an array of ops, or one op")];
  const flags = !Array.isArray(batch.data) && "ops" in batch.data ? batch.data : {};
  const atomic = opts.atomic ?? (flags as { atomic?: boolean }).atomic ?? true;
  const items = opsOf(batch.data);
  const parsed = items.map((x) => Op.safeParse(x));
  const invalid = parsed.findIndex((p) => !p.success);
  if (invalid !== -1 && atomic) {
    const p = parsed[invalid]!;
    return [bad((items[invalid] as { op?: string })?.op ?? "?", `op ${invalid + 1}: ${p.error!.issues.map((i) => `${i.path.join(".") || "op"}: ${i.message}`).join("; ")} (nothing was applied)`)];
  }
  const ops = parsed.filter((p) => p.success).map((p) => p.data!);
  const batchId = L.newBatchId();
  const dryRun = opts.dryRun ?? (flags as { dryRun?: boolean }).dryRun ?? ops.some((x) => x.dryRun);
  if (dryRun) return dry(db, a, batchId, ops);
  if (!atomic) {
    const out: OpResult[] = [];
    for (const x of items) out.push(await applyOp(db, a, x, { batchId }));
    return out;
  }
  try {
    const results = await db.transaction(async (tx) => {
      const out: OpResult[] = [];
      for (const [i, op] of ops.entries()) {
        let r: OpResult;
        try {
          r = await apply(tx, a, op, batchId);
        } catch (e) {
          r = bad(op.op, (e as Error).message);
        }
        out.push({ ...r, batch: batchId });
        if (!r.ok) {
          for (const later of ops.slice(i + 1)) out.push(bad(later.op, "not applied: an earlier op failed"));
          throw new Rollback(out.map((x) => (x.ok ? { ...x, ok: false, detail: "rolled back: a later op failed" } : x)));
        }
      }
      return out;
    });
    // After the commit: generateExpected writes in its own transaction.
    await refreshExpected(db, ops, results);
    return results;
  } catch (e) {
    if (e instanceof Rollback) return e.results;
    return [bad("batch", (e as Error).message)];
  }
}

async function apply(db: Dbx | Tx, a: Actor, op: Op, batchId: string): Promise<OpResult> {
  const w = { batchId };
  switch (op.op) {
    case "add_transactions": {
      const items: L.TxnInput[] = [];
      for (const [i, it] of op.items.entries()) {
        const at = op.items.length > 1 ? `item ${i + 1}: ` : "";
        const wal = await L.needWallet(db, it.wallet);
        if (typeof wal === "string") return bad(op.op, at + wal, it.wallet);
        const kind = it.refundOf ? "expense" : (it.kind ?? "expense");
        let categoryId: number | undefined;
        if (it.category !== undefined) {
          const c = await L.needCategory(db, it.category, kind);
          if (typeof c === "string") return bad(op.op, at + c, it.category);
          categoryId = c.id;
        }
        const splits: NonNullable<L.TxnInput["splits"]> = [];
        for (const sp of it.splits ?? []) {
          const c = await L.needCategory(db, sp.category, kind);
          if (typeof c === "string") return bad(op.op, at + c, sp.category);
          let wid: number | undefined;
          if (sp.wallet !== undefined) {
            const sw = await L.needWallet(db, sp.wallet);
            if (typeof sw === "string") return bad(op.op, at + sw, sp.wallet);
            wid = sw.id;
          }
          splits.push({ walletId: wid, categoryId: c.id, amountCents: cents(sp.amount), memo: sp.memo ?? null });
        }
        let goalId: number | null = null;
        if (it.goal != null) {
          const g = await L.needGoal(db, it.goal);
          if (typeof g === "string") return bad(op.op, at + g, it.goal);
          goalId = g.id;
        }
        items.push({ date: it.date, payee: it.payee, amountCents: cents(it.amount), kind: it.kind ?? "expense", walletId: wal.id, categoryId, note: it.note, status: it.status ?? "posted", goalId, splits: splits.length ? splits : undefined, receipt: it.receipt ?? undefined, refundOf: it.refundOf ?? null, externalId: it.externalId ?? null });
      }
      const r = await L.addTransactions(db, a, items, w);
      if (!r.ok) return bad(op.op, r.error);
      return { op: op.op, ok: true, entity: "txn", id: r.ids[0], detail: `${r.ids.length - r.skipped} recorded (ids ${r.ids.join(", ")})${r.skipped ? `, ${r.skipped} already recorded` : ""}` };
    }
    case "update_transaction": {
      const patch: L.TxnPatch = { date: op.date, payee: op.payee, note: op.note, status: op.status, receipt: op.receipt ?? undefined };
      if (op.amount !== undefined) patch.amountCents = cents(op.amount);
      if (op.wallet !== undefined) {
        const wal = await L.needWallet(db, op.wallet);
        if (typeof wal === "string") return bad(op.op, wal, op.wallet);
        patch.walletId = wal.id;
      }
      if (op.category !== undefined) {
        const c = await L.needCategory(db, op.category);
        if (typeof c === "string") return bad(op.op, c, op.category);
        patch.categoryId = c.id;
      }
      if (op.goal !== undefined) {
        if (op.goal === null) patch.goalId = null;
        else {
          const g = await L.needGoal(db, op.goal);
          if (typeof g === "string") return bad(op.op, g, op.goal);
          patch.goalId = g.id;
        }
      }
      return fromResult(op.op, "txn", await L.updateTransaction(db, a, op.txn, patch, w));
    }
    case "void_transaction":
      return fromResult(op.op, "txn", await L.voidTransaction(db, a, op.txn, op.reason, w));
    case "transfer": {
      const from = await L.needWallet(db, op.from);
      if (typeof from === "string") return bad(op.op, from, op.from);
      const to = await L.needWallet(db, op.to);
      if (typeof to === "string") return bad(op.op, to, op.to);
      return fromResult(op.op, "txn", await L.transfer(db, a, { date: op.date, fromWalletId: from.id, toWalletId: to.id, amountCents: cents(op.amount), note: op.note }, w));
    }
    case "confirm_expected":
      return fromResult(op.op, "txn", await L.confirmExpected(db, a, op.entry, { amountCents: op.amount === undefined ? undefined : cents(op.amount), date: op.date }, w));
    case "skip_expected":
      return fromResult(op.op, "txn", await L.skipExpected(db, a, op.entry, op.reason, w));
    case "set_balance": {
      const wal = await L.needWallet(db, op.wallet);
      if (typeof wal === "string") return bad(op.op, wal, op.wallet);
      const r = await L.setBalance(db, a, { walletId: wal.id, date: op.date, balanceCents: cents(op.balance) }, w);
      return r.ok ? { op: op.op, ok: true, entity: "txn", id: r.id, detail: r.diffCents ? `adjusted by ${L.eur(r.diffCents)}` : "already matches" } : bad(op.op, r.error);
    }
    case "import_statement": {
      const wal = await L.needWallet(db, op.wallet);
      if (typeof wal === "string") return bad(op.op, wal, op.wallet);
      const parsed = await parseStatement(db, { walletId: wal.id, profile: op.profile, text: op.text, path: op.path, fileName: op.fileName ?? null });
      if (typeof parsed === "string") return bad(op.op, parsed);
      const r = await L.stageImport(db, a, { walletId: wal.id, lines: parsed.lines, fileName: parsed.fileName, profileId: parsed.profileId, source: a.via }, w);
      const notBooked = parsed.skipped?.length ? `; ${parsed.skipped.length} rows not read (${[...new Set(parsed.skipped.map((x) => x.reason))].slice(0, 4).join("; ")})` : "";
      return r.ok ? { op: op.op, ok: true, entity: "import", id: r.batchId, detail: `${r.added} lines waiting for review${r.skipped ? `, ${r.skipped} already imported` : ""}${r.matched ? `, ${r.matched} match expected entries` : ""}${notBooked}` } : bad(op.op, r.error);
    }
    case "review_imports": {
      const decisions: L.ImportDecision[] = [];
      for (const d of op.decisions) {
        let categoryId: number | undefined;
        if (d.category !== undefined) {
          const c = await L.needCategory(db, d.category);
          if (typeof c === "string") return bad(op.op, `line ${d.line}: ${c}`, d.category);
          categoryId = c.id;
        }
        const splits: { categoryId: number; amountCents: number }[] = [];
        for (const sp of d.splits ?? []) {
          const c = await L.needCategory(db, sp.category);
          if (typeof c === "string") return bad(op.op, `line ${d.line}: ${c}`, sp.category);
          splits.push({ categoryId: c.id, amountCents: cents(sp.amount) });
        }
        decisions.push({ lineId: d.line, action: d.action, categoryId, matchTo: d.matchTo, splits: splits.length ? splits : undefined });
      }
      const r = await L.reviewImports(db, a, decisions, w);
      return r.ok ? { op: op.op, ok: true, entity: "import", detail: `${r.accepted} accepted, ${r.rejected} rejected` } : bad(op.op, r.error);
    }
    case "upsert_rule": {
      const c = await L.needCategory(db, op.category);
      if (typeof c === "string") return bad(op.op, c, op.category);
      let walletId: number | null = null;
      if (op.wallet != null) {
        const wal = await L.needWallet(db, op.wallet);
        if (typeof wal === "string") return bad(op.op, wal, op.wallet);
        walletId = wal.id;
      }
      return fromResult(op.op, "rule", await L.upsertRule(db, a, { pattern: op.pattern, categoryId: c.id, walletId }, w));
    }
    case "move_money": {
      const from = await needFrom(db, op.from);
      if (typeof from === "string" && from !== "unassigned") return bad(op.op, from);
      const to = await needTarget(db, op.to);
      if (typeof to === "string") return bad(op.op, to);
      return fromResult(op.op, "allocation", await L.moveMoney(db, a, { period: op.period, from, to, amountCents: cents(op.amount), reason: op.reason }, w));
    }
    case "set_split_rule": {
      let streamId: number | null = null;
      if (op.stream !== null) {
        const st = await L.needStream(db, op.stream);
        if (typeof st === "string") return bad(op.op, st, op.stream);
        streamId = st.kind === "extra" ? null : st.id;
      }
      const lines: SplitLine[] = [];
      for (const l of op.lines) {
        const t = await needTarget(db, l.target);
        if (typeof t === "string") return bad(op.op, t);
        const target = (t.goalId ? `goal:${t.goalId}` : t.bucket) as SplitLine["target"];
        const value = l.value === undefined ? undefined : l.kind === "fixed_amount" ? cents(l.value) : Number(String(l.value).replace(",", ".").replace("%", ""));
        lines.push({ target, kind: l.kind, value });
      }
      return fromResult(op.op, "split_rule", await L.setSplitRule(db, a, streamId, lines, w));
    }
    case "upsert_stream": {
      const id = await existing(L.needStream, db, op.stream, op.name);
      if (typeof id === "string") return bad(op.op, id);
      const wal = await L.needWallet(db, op.wallet);
      if (typeof wal === "string") return bad(op.op, wal, op.wallet);
      let categoryId: number | null = null;
      if (op.category !== undefined) {
        const c = await L.needCategory(db, op.category, "income");
        if (typeof c === "string") return bad(op.op, c, op.category);
        categoryId = c.id;
      }
      return fromResult(op.op, "stream", await L.upsertStream(db, a, { name: op.name, kind: op.kind, walletId: wal.id, categoryId, amountCents: optCents(op.amount), months: op.months ?? null, mode: op.mode ?? null, loadsFor: op.loadsFor ?? null, loadDay: op.loadDay ?? null, categoryB: op.categoryB, active: op.active }, id, w));
    }
    case "upsert_bill": {
      const id = await existing(L.needBill, db, op.bill, op.name);
      if (typeof id === "string") return bad(op.op, id);
      let walletId: number | null = null;
      if (op.wallet != null) {
        const wal = await L.needWallet(db, op.wallet);
        if (typeof wal === "string") return bad(op.op, wal, op.wallet);
        walletId = wal.id;
      }
      let categoryId: number | null = null;
      if (op.category != null) {
        const c = await L.needCategory(db, op.category, "expense");
        if (typeof c === "string") return bad(op.op, c, op.category);
        categoryId = c.id;
      }
      return fromResult(op.op, "bill", await L.upsertBill(db, a, { name: op.name, kind: op.kind, payeePattern: op.payeePattern, amountCents: cents(op.amount), minCents: optCents(op.min), maxCents: optCents(op.max), everyMonths: op.everyMonths, anchorDay: op.anchorDay, anchorMonth: op.anchorMonth, walletId, categoryId, autopay: op.autopay, url: op.url, note: op.note, startedOn: op.startedOn, cancelledOn: op.cancelledOn }, id, w));
    }
    case "upsert_goal": {
      const id = await existing(L.needGoal, db, op.goal, op.name);
      if (typeof id === "string") return bad(op.op, id);
      return fromResult(op.op, "goal", await L.upsertGoal(db, a, { name: op.name, kind: op.kind, targetCents: cents(op.target), targetDate: op.targetDate, priority: op.priority, status: op.status, vaultNote: op.vaultNote, lines: op.lines?.map((l) => ({ label: l.label, plannedCents: cents(l.planned) })) }, id, w));
    }
    case "open_advance": {
      const r = await L.openAdvance(db, a, { amountCents: cents(op.amount), from: op.from, reason: op.reason, months: op.months }, w);
      return r.ok ? { op: op.op, ok: true, entity: "advance", id: r.id, detail: `installments ${r.installments.map((c) => L.eur(c)).join(", ")}` } : bad(op.op, r.error);
    }
    case "repay_advance": {
      const from = await needFrom(db, op.from);
      if (typeof from === "string" && from !== "unassigned") return bad(op.op, from);
      return fromResult(op.op, "advance", await L.repayAdvance(db, a, { advanceId: op.advance, amountCents: cents(op.amount), from }, w));
    }
    case "upsert_wish": {
      const id = await existing(L.needWish, db, op.wish, op.name);
      if (typeof id === "string") return bad(op.op, id);
      let goalId: number | null = null;
      if (op.goal != null) {
        const g = await L.needGoal(db, op.goal);
        if (typeof g === "string") return bad(op.op, g, op.goal);
        goalId = g.id;
      }
      const r = await L.upsertWish(db, a, { name: op.name, priceCents: cents(op.price), url: op.url, goalId, note: op.note }, id, w);
      return r.ok ? { op: op.op, ok: true, entity: "wish", id: r.id, detail: `waits until ${r.waitUntil}` } : bad(op.op, r.error);
    }
    case "buy_wish": {
      const wi = await L.needWish(db, op.wish);
      if (typeof wi === "string") return bad(op.op, wi, op.wish);
      const wal = await L.needWallet(db, op.wallet);
      if (typeof wal === "string") return bad(op.op, wal, op.wallet);
      let categoryId: number | undefined;
      if (op.category !== undefined) {
        const c = await L.needCategory(db, op.category, "expense");
        if (typeof c === "string") return bad(op.op, c, op.category);
        categoryId = c.id;
      }
      return fromResult(op.op, "wish", await L.buyWish(db, a, { wishId: wi.id, date: op.date, walletId: wal.id, amountCents: op.amount === undefined ? undefined : cents(op.amount), categoryId }, w));
    }
    case "drop_wish": {
      const wi = await L.needWish(db, op.wish);
      if (typeof wi === "string") return bad(op.op, wi, op.wish);
      return fromResult(op.op, "wish", await L.dropWish(db, a, wi.id, w));
    }
    case "upsert_instrument":
      return fromResult(op.op, "instrument", await L.upsertInstrument(db, a, { isin: op.isin, name: op.name, yahooSymbol: op.yahooSymbol, exchange: op.exchange, currency: op.currency, assetClass: op.assetClass, targetPct: op.targetPct, note: op.note }, w));
    case "record_trade": {
      const ins = await L.needInstrument(db, op.instrument);
      if (typeof ins === "string") return bad(op.op, ins, op.instrument);
      let wal = await L.needWallet(db, op.wallet);
      if (typeof wal === "string") {
        // The broker wallet is created with the first trade; the owner names it (SPEC §3.14).
        if (!wal.startsWith("no ") || typeof op.wallet !== "string") return bad(op.op, wal, op.wallet);
        const made = await L.upsertWallet(db, a, { name: op.wallet, kind: "broker" }, undefined, w);
        if (!made.ok) return bad(op.op, made.error);
        const again = await L.needWallet(db, made.id);
        if (typeof again === "string") return bad(op.op, again);
        wal = again;
      }
      return fromResult(op.op, "trade", await L.recordTrade(db, a, { date: op.date, instrumentId: ins.id, walletId: wal.id, side: op.side, quantity: op.quantity, price: op.price, fxToEur: op.fxToEur, feesCents: op.fees === undefined ? 0 : cents(op.fees), note: op.note }, w));
    }
    case "record_dividend": {
      const ins = await L.needInstrument(db, op.instrument);
      if (typeof ins === "string") return bad(op.op, ins, op.instrument);
      const wal = await L.needWallet(db, op.wallet);
      if (typeof wal === "string") return bad(op.op, wal, op.wallet);
      return fromResult(op.op, "dividend", await L.recordDividend(db, a, { date: op.date, instrumentId: ins.id, walletId: wal.id, grossCents: cents(op.gross), withheldCents: op.withheld === undefined ? 0 : cents(op.withheld), country: op.country, currency: op.currency, fxToEur: op.fxToEur }, w));
    }
    case "set_price": {
      const ins = await L.needInstrument(db, op.instrument);
      if (typeof ins === "string") return bad(op.op, ins, op.instrument);
      return fromResult(op.op, "price", await L.setPrice(db, a, { instrumentId: ins.id, date: op.date, close: op.close }, w));
    }
    case "upsert_item": {
      const id = await existing(L.needItem, db, op.item, op.name);
      if (typeof id === "string") return bad(op.op, id);
      return fromResult(op.op, "item", await L.upsertItem(db, a, { name: op.name, category: op.category, boughtOn: op.boughtOn, priceCents: cents(op.price), method: op.method, lifeMonths: op.lifeMonths, residualCents: optCents(op.residual), manualCents: optCents(op.manualValue), manualOn: op.manualOn, uses: op.uses, warrantyUntil: op.warrantyUntil, soldOn: op.soldOn, soldCents: optCents(op.soldFor), note: op.note }, id, w));
    }
    case "add_day_off": {
      const r = await L.addDaysOff(db, a, { from: op.from, to: op.to, kind: op.kind, note: op.note }, w);
      return r.ok ? { op: op.op, ok: true, entity: "day_off", detail: `${r.days} added` } : bad(op.op, r.error);
    }
    case "upsert_payslip":
      return fromResult(op.op, "payslip", await L.upsertPayslip(db, a, { month: op.month, payDate: op.payDate, grossBaseCents: optCents(op.grossBase) ?? undefined, duodecimosCents: optCents(op.duodecimos) ?? undefined, mealExemptCents: optCents(op.mealExempt) ?? undefined, mealTaxableCents: optCents(op.mealTaxable) ?? undefined, bonusCents: optCents(op.bonus) ?? undefined, irsWithheldCents: optCents(op.irsWithheld) ?? undefined, ssWithheldCents: optCents(op.ssWithheld) ?? undefined, netCents: optCents(op.net) ?? undefined, txnId: op.txn, note: op.note }, w));
    case "close_period": {
      const r = await L.closePeriod(db, a, op.period, { note: op.note }, w);
      return r.ok ? { op: op.op, ok: true, entity: "period", ref: r.period, detail: r.sentence } : bad(op.op, r.error, op.period);
    }
    case "write_doc": {
      const r = await L.writeDoc(db, a, op.slug, { title: op.title, body: op.body }, w);
      return r.ok ? { op: op.op, ok: true, entity: "doc", ref: r.slug } : bad(op.op, r.error, op.slug);
    }
    case "set_setting": {
      const r = await L.setSetting(db, a, op.key, op.value, w);
      return r.ok ? { op: op.op, ok: true, entity: "setting", ref: r.key } : bad(op.op, r.error, op.key);
    }
    case "undo_batch": {
      const r = await L.undoBatch(db, a, op.batch, w);
      return r.ok ? { op: op.op, ok: true, entity: "batch", ref: op.batch, detail: `voided ${r.txns} transactions and ${r.allocations} allocations` } : bad(op.op, r.error, op.batch);
    }
  }
}
