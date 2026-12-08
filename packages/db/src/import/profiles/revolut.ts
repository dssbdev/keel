import type { StagedLine } from "../../ledger.ts";
import { headKey, maskNumbers, parseAmountWith, parseDateWith, type Skipped } from "../wizard.ts";

// Revolut's account statement CSV (SPEC §4.3, columns verified): Type, Product, Started Date,
// Completed Date, Description, Amount, Fee, Currency, State, Balance. Only COMPLETED rows are
// booked, on the Completed Date. A fee is its own line. A currency EXCHANGE and a pocket,
// vault or savings move would be a transfer to a Revolut wallet Keel doesn't have, so they
// are skipped with the reason. There is no id column: the dedupe hash does the job.

export const REVOLUT_HEADER = ["Type", "Product", "Started Date", "Completed Date", "Description", "Amount", "Fee", "Currency", "State", "Balance"] as const;
const NEEDED = ["type", "started date", "completed date", "description", "amount", "currency", "state"];

export const isRevolut = (header: string[]) => {
  const h = new Set(header.map(headKey));
  return NEEDED.every((k) => h.has(k));
};

export function parseRevolut(rows: string[][], headerRow: number): { lines: StagedLine[]; skipped: Skipped[] } {
  const header = (rows[headerRow] ?? []).map(headKey);
  const at = (r: string[], k: string) => (r[header.indexOf(k)] ?? "").trim();
  const lines: StagedLine[] = [];
  const skipped: Skipped[] = [];
  for (const [k, r] of rows.slice(headerRow + 1).entries()) {
    const n = k + 1;
    const type = at(r, "type").toUpperCase();
    const product = at(r, "product");
    const state = at(r, "state").toUpperCase();
    const currency = at(r, "currency").toUpperCase();
    const desc = maskNumbers(at(r, "description").replace(/\s+/g, " "));
    const text = `${desc} · ${at(r, "amount")} ${currency}`.trim();
    const skip = (reason: string) => skipped.push({ row: n, reason, text });
    if (state !== "COMPLETED") {
      skip(state ? `${state.toLowerCase()}: only completed rows are booked` : "no state: only completed rows are booked");
      continue;
    }
    if (type === "EXCHANGE") {
      skip("a currency exchange between Revolut balances: there's no wallet for the other side");
      continue;
    }
    if (product && headKey(product) !== "current") {
      skip(`a ${product} row: a savings or vault move needs a wallet of its own`);
      continue;
    }
    if (type === "TRANSFER" && /\b(pocket|vault|savings)\b/i.test(desc)) {
      skip("a pocket or vault move: there's no wallet for it here");
      continue;
    }
    if (currency && currency !== "EUR") {
      skip(`in ${currency}: wallets are euro only`);
      continue;
    }
    const date = parseDateWith(at(r, "completed date"), "auto");
    const amount = parseAmountWith(at(r, "amount"), ".");
    if (!date || amount == null) {
      skip(date ? "no readable amount" : "no completed date");
      continue;
    }
    const fee = Math.abs(parseAmountWith(at(r, "fee"), ".") ?? 0);
    const balance = parseAmountWith(at(r, "balance"), ".");
    const raw = { type, ...(product ? { product } : {}), started: at(r, "started date"), state };
    const payee = desc || type.toLowerCase();
    if (amount !== 0) lines.push({ date, payee, amountCents: amount, balanceCents: fee ? null : balance, raw });
    if (fee) lines.push({ date, payee: `Revolut fee · ${payee}`, amountCents: -fee, balanceCents: balance, raw: { ...raw, fee: true } });
    if (!amount && !fee) skip("the amount is zero");
  }
  return { lines, skipped };
}
