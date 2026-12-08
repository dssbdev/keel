"use server";

import { ITEM_CATEGORIES, ITEM_METHODS, type ItemCategory, type ItemMethod } from "@bt/schema";
import { upsertItem } from "@bt/db/ledger";
import { APP, afterWrite, db, optCents, optDate, optId, str } from "@/lib/actions-util";
import { todayLisbon } from "@/lib/format";
import type { ActionResult } from "@/components/portfolio/sheet";

// Net worth writes (SPEC §3.15): items, through the ledger as the owner's. Empty life and residual
// fields keep the category's defaults (DEPRECIATION), which itemValue applies when it reads.

const bad = (error: string, field?: string): ActionResult => ({ ok: false, error, field });

/** Money that may be left empty: null when empty, a Fail when typed but not an amount. */
function money(form: FormData, key: string): number | null | ActionResult {
  const raw = str(form, key);
  if (!raw) return null;
  const c = optCents(form, key);
  if (c == null || c < 0) return bad(`"${raw}" is not an amount.`, key);
  return c;
}

const isFail = (x: unknown): x is ActionResult => typeof x === "object" && x !== null && "ok" in x;

export async function actionSaveItem(form: FormData): Promise<ActionResult> {
  const id = optId(form, "id") ?? undefined;
  const name = str(form, "name");
  if (!name) return bad("Give the item a name.", "name");
  const category = str(form, "category") as ItemCategory;
  if (!ITEM_CATEGORIES.includes(category)) return bad("Pick a category.", "category");
  const method = str(form, "method") as ItemMethod;
  if (!ITEM_METHODS.includes(method)) return bad("Pick how it loses value.", "method");
  const boughtOn = optDate(form, "boughtOn");
  if (!boughtOn) return bad("Pick the day it was bought.", "boughtOn");
  const price = money(form, "price");
  if (isFail(price)) return price;
  if (price == null) return bad("Type what it cost.", "price");
  const residual = money(form, "residual");
  if (isFail(residual)) return residual;
  const manual = money(form, "manual");
  if (isFail(manual)) return manual;
  if (method === "manual" && manual == null) return bad("Type what it is worth now.", "manual");
  const sold = money(form, "sold");
  if (isFail(sold)) return sold;
  const lifeRaw = str(form, "lifeMonths");
  const lifeMonths = lifeRaw ? Number(lifeRaw) : null;
  if (lifeMonths !== null && !(Number.isInteger(lifeMonths) && lifeMonths > 0)) return bad("Life is a whole number of months.", "lifeMonths");
  const usesRaw = str(form, "uses");
  const uses = usesRaw ? Number(usesRaw) : null;
  if (uses !== null && !(Number.isInteger(uses) && uses >= 0)) return bad("Uses is a whole number.", "uses");
  const soldOn = optDate(form, "soldOn") ?? null;
  if (sold != null && !soldOn) return bad("Pick the day it was sold.", "soldOn");
  // A manual value keeps its date until it changes.
  const manualOn = manual == null ? null : str(form, "manualWas") === String(manual) ? (optDate(form, "manualOn") ?? todayLisbon()) : todayLisbon();
  const r = await upsertItem(db(), APP, { name, category, method, boughtOn, priceCents: price, lifeMonths, residualCents: residual, manualCents: manual, manualOn, uses, warrantyUntil: optDate(form, "warrantyUntil") ?? null, soldOn, soldCents: sold, txnId: optId(form, "txnId") ?? null, note: str(form, "note") || null }, id);
  if (!r.ok) return bad(r.error, r.field);
  await afterWrite();
  return { ok: true, message: id ? `Saved ${name}.` : `Added ${name}.` };
}
