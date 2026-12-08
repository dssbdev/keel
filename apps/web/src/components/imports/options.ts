import type { CategoryKind } from "@bt/schema";

// Shared by the Imports page and its client pieces (no hooks, no Node).

export type CategoryOption = { id: number; name: string; kind: CategoryKind; mealCard: boolean };

/** The categories a line can take: expense ones for money out, income ones for money in, and
 *  only meal-card categories on a meal card (the ledger refuses the rest). */
export const optionsFor = (line: { amountCents: number; walletScope: string | null }, all: CategoryOption[]) => all.filter((c) => c.kind === (line.amountCents < 0 ? "expense" : "income") && (line.walletScope !== "food" || line.amountCents > 0 || c.mealCard));

/** "Padaria Central (2)" → "Padaria Central": the repeat number the importer adds to the k-th
 *  identical line of a day, dropped for the merchant mark's colour. */
export const merchantOf = (payee: string) => payee.replace(/\s\(\d+\)$/, "");
