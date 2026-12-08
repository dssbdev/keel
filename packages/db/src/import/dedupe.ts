import { and, eq, gte, inArray, lte } from "drizzle-orm";
import type { Dbx } from "../index.ts";
import { importLine, posting, txn } from "../schema.ts";
import { lineHash, normPayee, type StagedLine } from "../ledger.ts";
import { addDays, daysBetween } from "../money/periods.ts";

// Duplicates (SPEC §4.3, §4.4, §8.3). Two kinds:
// - already imported: the line's hash (wallet + date + amount + folded description) is in
//   import_line, any status. stageImport skips those, so a re-import adds nothing.
// - likely the same money: a transaction on the same wallet with the same amount within two
//   days and a similar payee — typically a coffee the owner added by hand, then imported. The
//   review queue flags those lines; Spending shows a "Possible duplicate" card for the pair.

export { lineHash };

const STOP = new Set(["compra", "compras", "pagamento", "pag", "trf", "transf", "transferencia", "mbway", "debito", "credito", "lda", "unipessoal", "card", "payment", "purchase", "from", "para", "the", "com", "por", "revolut", "fee"]);
const words = (s: string) => s.split(" ").filter((w) => w.length >= 3 && !STOP.has(w));

/** Two payees name the same merchant: equal or one inside the other once normalised, or a
 *  shared word of three letters or more that isn't banking filler ("compra", "trf"). */
export function similarPayee(a: string | null | undefined, b: string | null | undefined): boolean {
  const x = normPayee(a);
  const y = normPayee(b);
  if (!x || !y) return false;
  if (x === y || x.includes(y) || y.includes(x)) return true;
  const wy = new Set(words(y));
  return words(x).some((w) => wy.has(w));
}

export type Candidate = { txnId: number; walletId: number; date: string; payee: string | null; cents: number; status: string; source: string; actor: string; client: string | null; importLineId: number | null; batchId: string | null };

/** Posted and review transactions dated in [from, to], one row per transaction and wallet
 *  (the amount on that wallet). */
export async function candidates(db: Dbx, from: string, to: string): Promise<Candidate[]> {
  const rows = await db
    .select({ txnId: txn.id, walletId: posting.walletId, date: txn.date, payee: txn.payee, cents: posting.amountCents, status: txn.status, source: txn.source, actor: txn.actor, client: txn.client, importLineId: txn.importLineId, batchId: txn.batchId, kind: txn.kind })
    .from(posting)
    .innerJoin(txn, eq(posting.txnId, txn.id))
    .where(and(inArray(txn.status, ["posted", "review"]), gte(txn.date, from), lte(txn.date, to)));
  const by = new Map<string, Candidate>();
  for (const r of rows) {
    if (r.kind === "transfer" || r.kind === "trade") continue;
    const key = `${r.txnId}|${r.walletId}`;
    const cur = by.get(key);
    if (cur) cur.cents += r.cents;
    else by.set(key, { txnId: r.txnId, walletId: r.walletId, date: r.date, payee: r.payee, cents: r.cents, status: r.status, source: r.source, actor: r.actor, client: r.client, importLineId: r.importLineId, batchId: r.batchId });
  }
  return [...by.values()];
}

export type Probe = { walletId: number; date: string; amountCents: number; payee: string | null; excludeTxnId?: number | null; days?: number };

/** The candidates that look like the same money, nearest date first. */
export function likelyIn(cands: Candidate[], x: Probe): Candidate[] {
  const days = x.days ?? 2;
  return cands
    .filter((c) => c.txnId !== x.excludeTxnId && c.walletId === x.walletId && c.cents === x.amountCents && Math.abs(daysBetween(c.date, x.date)) <= days && similarPayee(c.payee, x.payee))
    .sort((a, b) => Math.abs(daysBetween(a.date, x.date)) - Math.abs(daysBetween(b.date, x.date)) || a.txnId - b.txnId);
}

/** Transactions that look like the same money as the probe (Spending's conflict card). */
export async function likelyDuplicates(db: Dbx, x: Probe): Promise<Candidate[]> {
  const days = x.days ?? 2;
  return likelyIn(await candidates(db, addDays(x.date, -days), addDays(x.date, days)), x);
}

export type DupFlag = "imported" | "repeat" | "likely" | null;
export type DuplicatePreview = { flags: DupFlag[]; imported: number; repeats: number; likely: number; fresh: number };

/** What staging these lines would do, before anything is written: which are already imported
 *  (skipped), which repeat inside the file (skipped), and which look like a transaction that is
 *  already in the ledger (staged, flagged for review). */
export async function previewDuplicates(db: Dbx, walletId: number, lines: StagedLine[]): Promise<DuplicatePreview> {
  const hashes = lines.map((l) => lineHash(walletId, l.date, l.amountCents, l.payee));
  const known = new Set<string>();
  const unique = [...new Set(hashes)];
  for (let i = 0; i < unique.length; i += 400) for (const r of await db.select({ hash: importLine.hash }).from(importLine).where(inArray(importLine.hash, unique.slice(i, i + 400)))) known.add(r.hash);
  const dates = lines.map((l) => l.date).sort();
  const cands = dates.length ? await candidates(db, addDays(dates[0]!, -2), addDays(dates[dates.length - 1]!, 2)) : [];
  const seen = new Set<string>();
  const flags: DupFlag[] = lines.map((l, i) => {
    const h = hashes[i]!;
    if (known.has(h)) return "imported";
    if (seen.has(h)) return "repeat";
    seen.add(h);
    return likelyIn(cands, { walletId, date: l.date, amountCents: l.amountCents, payee: l.payee }).length ? "likely" : null;
  });
  const n = (f: DupFlag) => flags.filter((x) => x === f).length;
  return { flags, imported: n("imported"), repeats: n("repeat"), likely: n("likely"), fresh: n(null) + n("likely") };
}
