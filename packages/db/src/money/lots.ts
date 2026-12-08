// Portfolio lots (SPEC §3.14): first-in-first-out per (broker wallet, ISIN), cost basis in
// EUR including fees, each lot at its own FX rate.

import { roundHalfAway, toCents } from "./parse.ts";
import { daysBetween } from "./periods.ts";

export type TradeIn = { id: number; date: string; walletId: number; isin: string; side: "buy" | "sell"; quantity: number; price: number; fxToEur: number; feesCents: number };
export type Lot = { walletId: number; isin: string; date: string; quantity: number; costCents: number };
export type Realised = { tradeId: number; date: string; walletId: number; isin: string; quantity: number; proceedsCents: number; costCents: number; gainCents: number; heldDays: number };
export type Holding = { walletId: number; isin: string; quantity: number; costCents: number; avgCost: number };

const EPS = 1e-9;
/** Quantities are REAL: drop float noise (0.3 − 0.1 → 0.2) without touching real precision. */
const tidy = (q: number) => (Math.abs(q) < EPS ? 0 : Number(q.toPrecision(15)));

/** Open lots and realised gains. Trades are taken by date, then id. A buy costs
 *  qty × price × fx (to cents) + fees; a sell brings qty × price × fx − fees. */
export function fifo(trades: TradeIn[]): { lots: Lot[]; realised: Realised[] } {
  const sorted = [...trades].sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : a.id - b.id));
  const open = new Map<string, Lot[]>();
  const realised: Realised[] = [];
  for (const t of sorted) {
    if (!(t.quantity > 0)) throw new Error(`Trade ${t.id}: the quantity must be positive, got ${t.quantity}.`);
    if (!(t.price >= 0) || !(t.fxToEur > 0)) throw new Error(`Trade ${t.id}: the price must be zero or more and the FX rate positive.`);
    if (!Number.isInteger(t.feesCents) || t.feesCents < 0) throw new Error(`Trade ${t.id}: fees must be non-negative cents, got ${t.feesCents}.`);
    const key = `${t.walletId}|${t.isin}`;
    const queue = open.get(key) ?? [];
    open.set(key, queue);
    const gross = toCents(t.quantity * t.price * t.fxToEur);
    if (t.side === "buy") {
      queue.push({ walletId: t.walletId, isin: t.isin, date: t.date, quantity: t.quantity, costCents: gross + t.feesCents });
      continue;
    }
    const held = tidy(queue.reduce((a, l) => a + l.quantity, 0));
    if (t.quantity > held + EPS) throw new Error(`Trade ${t.id} sells ${t.quantity} of ${t.isin} in wallet ${t.walletId} on ${t.date}, but only ${held} is held there.`);
    const oldest = queue[0].date;
    let left = t.quantity;
    let cost = 0;
    while (left > EPS && queue.length > 0) {
      const lot = queue[0];
      if (lot.quantity <= left + EPS) {
        cost += lot.costCents;
        left = tidy(left - lot.quantity);
        queue.shift();
      } else {
        const part = roundHalfAway((lot.costCents * left) / lot.quantity);
        cost += part;
        lot.costCents -= part;
        lot.quantity = tidy(lot.quantity - left);
        left = 0;
      }
    }
    const proceedsCents = gross - t.feesCents;
    realised.push({ tradeId: t.id, date: t.date, walletId: t.walletId, isin: t.isin, quantity: t.quantity, proceedsCents, costCents: cost, gainCents: proceedsCents - cost, heldDays: daysBetween(oldest, t.date) });
  }
  return { lots: [...open.values()].flat(), realised };
}

/** Lots summed per (wallet, ISIN). `avgCost` is EUR cents per unit, unrounded. */
export function holdingsOf(lots: Lot[]): Holding[] {
  const map = new Map<string, Holding>();
  for (const l of lots) {
    const key = `${l.walletId}|${l.isin}`;
    const h = map.get(key) ?? { walletId: l.walletId, isin: l.isin, quantity: 0, costCents: 0, avgCost: 0 };
    h.quantity += l.quantity;
    h.costCents += l.costCents;
    map.set(key, h);
  }
  return [...map.values()].map((h) => ({ ...h, quantity: tidy(h.quantity), avgCost: h.quantity > EPS ? h.costCents / h.quantity : 0 })).filter((h) => h.quantity > 0);
}
