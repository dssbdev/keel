import { BUCKET_KEYS, type BucketKey } from "@bt/schema";
import type { AllocTarget } from "@bt/db/ledger";
import { tryParseMoney } from "@bt/db/money/parse";

// Helpers shared by the Today and Month server actions (a "use server" file may only export
// async functions, so they live here).

/** What an action hands back to its form: done, or the sentence to show inline. */
export type ActionResult = { ok: true; message?: string } | { ok: false; error: string };

/** The ledger's refusals are lower-case fragments ("only €40 is ready to assign"): as a sentence. */
export const say = (e: string): string => {
  const t = e.trim();
  return `${t.charAt(0).toUpperCase()}${t.slice(1)}${/[.!?]$/.test(t) ? "" : "."}`;
};

export const fail = (error: string): ActionResult => ({ ok: false, error: say(error) });

/** A typed amount in cents (parseMoney), or the sentence that says why not. */
export function amountOf(raw: string | null | undefined, o: { positive?: boolean; label?: string } = {}): number | string {
  const t = (raw ?? "").trim();
  if (!t) return `Type ${o.label ?? "an amount"}.`;
  const c = tryParseMoney(t);
  if (c == null) return `“${t}” is not an amount: try 12,40 or 12.40.`;
  if (o.positive && c <= 0) return "The amount must be more than zero.";
  return c;
}

/** A form value ("flex", "goal:3", "unassigned") as the ledger's target. */
export function targetOf(v: string): AllocTarget | "unassigned" | null {
  if (v === "unassigned") return "unassigned";
  const g = /^goal:(\d+)$/.exec(v);
  if (g) return { bucket: "goals", goalId: Number(g[1]) };
  return (BUCKET_KEYS as readonly string[]).includes(v) && v !== "goals" ? { bucket: v as BucketKey } : null;
}

export const isPeriodKey = (k: string) => /^\d{4}-(0[1-9]|1[0-2])$/.test(k);
