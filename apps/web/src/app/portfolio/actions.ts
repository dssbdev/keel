"use server";

import { fold, inTx, recordDividend, recordTrade, setPrice, transfer, upsertInstrument, upsertWallet } from "@bt/db/ledger";
import { listWallets } from "@bt/db/read";
import { fxOn, syncPrices } from "@bt/db/prices-sync";
import { toCents } from "@bt/db/money/parse";
import { eq } from "drizzle-orm";
import { schema, type Dbx } from "@bt/db";
import { APP, afterWrite, db, optCents, optDate, optId, str } from "@/lib/actions-util";
import type { ActionResult } from "@/components/portfolio/sheet";

// Portfolio writes (SPEC §3.14, §8.7): instruments, trades (the broker wallet picked or created
// by name, the cash optionally moved in or out by a transfer in the same transaction),
// dividends, manual prices and the "Refresh prices" button. Everything goes through the ledger
// as the owner's; nothing here suggests what to buy.

const bad = (error: string, field?: string): ActionResult => ({ ok: false, error, field });

/** A quantity, price, rate or percent (REAL, not money): "1,5" and "1.5" are both 1.5; with
 *  both separators the last one is the decimal point. Null when empty or not a number. */
function decimal(form: FormData, key: string): number | null {
  let t = str(form, key).replace(/[\s€$£%]/g, "");
  if (!t) return null;
  const lastComma = t.lastIndexOf(",");
  const lastDot = t.lastIndexOf(".");
  if (lastComma >= 0 && lastDot >= 0) t = lastComma > lastDot ? t.replace(/\./g, "").replace(",", ".") : t.replace(/,/g, "");
  else t = t.replace(",", ".");
  const n = Number(t);
  return Number.isFinite(n) ? n : null;
}

const ISIN = /^[A-Z]{2}[A-Z0-9]{9}\d$/;

/** The broker wallet named in the form: an id from the select, or a new name (an existing
 *  broker with that name is reused; any other wallet with it is refused). A new one is only
 *  named here: it is created in the trade's transaction. */
async function brokerOf(d: Dbx, form: FormData): Promise<{ id: number } | { name: string } | ActionResult> {
  const picked = str(form, "brokerId");
  if (picked && picked !== "new") {
    const id = Number(picked);
    const w = (await listWallets(d, { archived: true })).find((x) => x.id === id);
    if (!w || w.kind !== "broker") return bad("Pick the broker wallet.", "broker");
    return { id };
  }
  const name = str(form, "brokerName");
  if (!name) return bad("Name the broker (it becomes a wallet).", "broker");
  const same = (await listWallets(d, { archived: true })).find((x) => fold(x.name) === fold(name));
  if (same) return same.kind === "broker" ? { id: same.id } : bad(`${same.name} is already a ${same.kind} wallet: pick another name.`, "broker");
  return { name };
}

type TradeFields = { instrumentId: number; currency: string; name: string };

/** Records one trade from the form's trade fields (shared by "Add a holding" and "Record a trade"). */
async function tradeFrom(form: FormData, ins: TradeFields): Promise<ActionResult> {
  const d = db();
  const side = str(form, "side") === "sell" ? "sell" : "buy";
  const date = optDate(form, "date");
  if (!date) return bad("Pick the trade date.", "date");
  const quantity = decimal(form, "quantity");
  if (quantity == null || !(quantity > 0)) return bad("Type the units, for example 1,5.", "quantity");
  const unitPrice = decimal(form, "price");
  if (unitPrice == null || !(unitPrice > 0)) return bad(`Type the price per unit in ${ins.currency}.`, "price");
  const fees = optCents(form, "fees");
  if (fees === null && str(form, "fees")) return bad(`"${str(form, "fees")}" is not an amount.`, "fees");
  if (fees != null && fees < 0) return bad("Fees can't be negative.", "fees");
  let fx = decimal(form, "fx");
  if (fx != null && !(fx > 0)) return bad("The rate must be positive.", "fx");
  if (fx == null) {
    if (ins.currency === "EUR") fx = 1;
    else {
      const r = await fxOn(d, date, ins.currency);
      if (!r) return bad(`No ECB rate for ${ins.currency} on that day could be found: type it (EUR for 1 ${ins.currency}).`, "fx");
      fx = r.rateToEur;
    }
  }
  const cashWallet = optId(form, "cashWalletId");
  const broker = await brokerOf(d, form);
  if ("ok" in broker) return broker;
  const gross = toCents(quantity * unitPrice * fx);
  const total = side === "buy" ? gross + (fees ?? 0) : gross - (fees ?? 0);
  const r = await inTx(d, async (tx) => {
    let brokerId: number;
    if ("id" in broker) brokerId = broker.id;
    else {
      const made = await upsertWallet(tx, APP, { name: broker.name, kind: "broker", openingDate: date });
      if (!made.ok) return made;
      brokerId = made.id;
    }
    if (side === "buy" && cashWallet) {
      const t = await transfer(tx, APP, { date, fromWalletId: cashWallet, toWalletId: brokerId, amountCents: total, note: `For ${ins.name}` });
      if (!t.ok) return t;
    }
    const rec = await recordTrade(tx, APP, { date, instrumentId: ins.instrumentId, walletId: brokerId, side, quantity, price: unitPrice, fxToEur: fx!, feesCents: fees ?? 0, note: str(form, "note") || null });
    if (!rec.ok) return rec;
    if (side === "sell" && cashWallet && total > 0) {
      const t = await transfer(tx, APP, { date, fromWalletId: brokerId, toWalletId: cashWallet, amountCents: total, note: `From selling ${ins.name}` });
      if (!t.ok) return t;
    }
    return rec;
  });
  if (!r.ok) return bad(r.error);
  await afterWrite();
  return { ok: true, message: `${side === "buy" ? "Bought" : "Sold"} ${quantity} ${ins.name}.` };
}

export async function actionSaveHolding(form: FormData): Promise<ActionResult> {
  const d = db();
  const isin = str(form, "isin").replace(/\s+/g, "").toUpperCase();
  if (!ISIN.test(isin)) return bad("An ISIN is two letters, nine letters or digits and a check digit (IE00BK5BQT80).", "isin");
  const name = str(form, "name");
  if (!name) return bad("Give the holding a name.", "name");
  const currency = str(form, "currency").toUpperCase() || "EUR";
  if (!/^[A-Z]{3}$/.test(currency)) return bad("A currency is three letters (EUR, USD, GBP).", "currency");
  const target = decimal(form, "targetPct");
  if (target != null && (target < 0 || target > 100)) return bad("A target is a percent from 0 to 100.", "targetPct");
  const r = await upsertInstrument(d, APP, { isin, name, yahooSymbol: str(form, "yahooSymbol").toUpperCase() || null, exchange: str(form, "exchange") || null, currency, assetClass: str(form, "assetClass") || null, targetPct: target, note: str(form, "instrumentNote") || null });
  if (!r.ok) return bad(r.error);
  await afterWrite();
  if (str(form, "withTrade") !== "1") return { ok: true, message: `Saved ${name}.` };
  const t = await tradeFrom(form, { instrumentId: r.id, currency, name });
  return t.ok ? { ok: true, message: `Saved ${name}. ${t.message}` } : { ok: false, error: `Saved ${name}, but the trade was not recorded: ${t.error}`, field: t.field };
}

export async function actionRecordTrade(form: FormData): Promise<ActionResult> {
  const id = optId(form, "instrumentId");
  if (!id) return bad("Pick the holding.", "instrument");
  const [ins] = await db().select().from(schema.instrument).where(eq(schema.instrument.id, id));
  if (!ins) return bad("That holding no longer exists.", "instrument");
  return tradeFrom(form, { instrumentId: ins.id, currency: ins.currency, name: ins.name });
}

export async function actionRecordDividend(form: FormData): Promise<ActionResult> {
  const instrumentId = optId(form, "instrumentId");
  if (!instrumentId) return bad("Pick the holding.", "instrument");
  const walletId = optId(form, "walletId");
  if (!walletId) return bad("Pick the wallet it was paid into.", "wallet");
  const date = optDate(form, "date");
  if (!date) return bad("Pick the date it was paid.", "date");
  const gross = optCents(form, "gross");
  if (!gross || gross <= 0) return bad("Type the gross amount in euros.", "gross");
  const withheld = optCents(form, "withheld");
  if (withheld === null && str(form, "withheld")) return bad(`"${str(form, "withheld")}" is not an amount.`, "withheld");
  const r = await recordDividend(db(), APP, { date, instrumentId, walletId, grossCents: gross, withheldCents: withheld ?? 0, country: str(form, "country").toUpperCase() || null });
  if (!r.ok) return bad(r.error);
  await afterWrite();
  return { ok: true, message: "Dividend recorded." };
}

export async function actionSetPrice(form: FormData): Promise<ActionResult> {
  const instrumentId = optId(form, "instrumentId");
  if (!instrumentId) return bad("Pick the holding.", "instrument");
  const date = optDate(form, "date");
  if (!date) return bad("Pick the date of the price.", "date");
  const close = decimal(form, "close");
  if (close == null || !(close > 0)) return bad("Type the price per unit.", "close");
  const r = await setPrice(db(), APP, { instrumentId, date, close, source: "manual" });
  if (!r.ok) return bad(r.error);
  await afterWrite();
  return { ok: true, message: "Price saved: it wins over Yahoo's for that day." };
}

/** The same code as `pnpm prices:sync`. Network failures come back as text, never thrown. */
export async function actionRefreshPrices(): Promise<ActionResult> {
  try {
    const r = await syncPrices(db(), APP);
    if (r.prices.length || r.fx.length) await afterWrite();
    if (!r.prices.length && r.errors.length) return { ok: false, error: `${r.sentence} ${r.errors.map((e) => `${e.symbol}: ${e.error}`).join("; ")}` };
    return { ok: true, message: r.sentence };
  } catch (e) {
    return { ok: false, error: (e as Error).message };
  }
}
