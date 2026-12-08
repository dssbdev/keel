"use server";

import type { CategoryKind, EfaturaSector, WalletKind } from "@bt/schema";
import { addTransactions } from "@bt/db/ledger";
import { listCategories, listGoals, listWallets, suggestCategory, walletBalances } from "@bt/db/read";
import { today } from "@bt/db/money/periods";
import { tryParseMoney } from "@bt/db/money/parse";
import { APP, afterWrite, db } from "@/lib/actions-util";

// Quick add (SPEC §4.1): the global "+ New" sheet on every page and the "Log a payment" card
// on Today. Its options load here, so the layout stays light. An entry posts through the
// ledger as the owner's (status posted, source manual), with "asked for my NIF" as its receipt
// flag; the ledger refuses what breaks a rule (a non-food category on the meal card) and says
// which field.

export type QuickAddOptions = {
  today: string;
  wallets: { id: number; name: string; kind: WalletKind; balanceCents: number }[];
  categories: { id: number; name: string; kind: CategoryKind; bucketKey: string | null; mealCard: boolean; efatura: EfaturaSector | null }[];
  goals: { id: number; name: string }[];
};

export async function quickAddOptions(): Promise<QuickAddOptions> {
  const d = db();
  const [wallets, categories, goals, balances] = await Promise.all([listWallets(d), listCategories(d), listGoals(d, { status: "active" }), walletBalances(d)]);
  return {
    today: today(),
    wallets: wallets.filter((w) => !w.archivedAt).map((w) => ({ id: w.id, name: w.name, kind: w.kind as WalletKind, balanceCents: balances.get(w.id) ?? 0 })),
    categories: categories.map((c) => ({ id: c.id, name: c.name, kind: c.kind as CategoryKind, bucketKey: c.bucketKey ?? null, mealCard: !!c.mealCard, efatura: (c.efatura as EfaturaSector | null) ?? null })),
    goals: goals.map((g) => ({ id: g.id, name: g.name })),
  };
}

/** The learned category for a payee or note ("lunch", "Continente"), or null. */
export async function suggestFor(payee: string): Promise<{ categoryId: number; hits: number } | null> {
  const p = payee.trim();
  if (p.length < 2) return null;
  try {
    return await suggestCategory(db(), p);
  } catch {
    return null;
  }
}

export type QuickAddField = "amount" | "payee" | "wallet" | "category" | "date" | "goal";
/** `nif`: the owner asked for the NIF on the invoice (expenses only; it feeds the e-fatura meters). */
export type QuickAddInput = { kind: "expense" | "income"; amount: string; payee: string; walletId: number | null; categoryId: number | null; date: string; goalId: number | null; nif: boolean | null };
export type QuickAddResult = { ok: true; id: number; cents: number } | { ok: false; error: string; field?: QuickAddField };

const FIELDS: QuickAddField[] = ["amount", "payee", "wallet", "category", "date", "goal"];
/** The ledger names fields its own way ("walletId", "txns.0.amountCents"): map them to the sheet's. */
const fieldOf = (f: string | undefined): QuickAddField | undefined => (f ? FIELDS.find((k) => f.toLowerCase().includes(k)) : undefined);

export async function actionQuickAdd(input: QuickAddInput): Promise<QuickAddResult> {
  if (input.kind !== "expense" && input.kind !== "income") return { ok: false, error: "Pick expense or income." };
  const raw = input.amount.trim();
  const parsed = raw ? tryParseMoney(raw) : null;
  if (parsed == null || parsed === 0) return { ok: false, field: "amount", error: raw ? `“${raw}” is not an amount: try 12,40 or 12.40.` : "Type an amount." };
  if (!input.walletId) return { ok: false, field: "wallet", error: input.kind === "income" ? "Pick the wallet it went into." : "Pick the wallet it came from." };
  if (!input.categoryId) return { ok: false, field: "category", error: "Pick a category." };
  if (!/^\d{4}-\d{2}-\d{2}$/.test(input.date)) return { ok: false, field: "date", error: "Pick a date." };
  const cents = Math.abs(parsed);
  const payee = input.payee.trim();
  const r = await addTransactions(db(), APP, [{ date: input.date, kind: input.kind, amountCents: cents, walletId: input.walletId, categoryId: input.categoryId, status: "posted", source: "manual", ...(payee ? { payee } : {}), ...(input.goalId ? { goalId: input.goalId } : {}), ...(input.kind === "expense" && input.nif != null ? { receipt: { nifOnInvoice: input.nif } } : {}) }]);
  if (!r.ok) return { ok: false, error: r.error, field: fieldOf(r.field) };
  await afterWrite();
  return { ok: true, id: r.ids[0]!, cents: input.kind === "income" ? cents : -cents };
}
