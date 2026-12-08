import { revalidatePath } from "next/cache";
import { getDb } from "@bt/db";
import { writeSnapshot } from "@bt/db/inbox";
import { tryParseMoney } from "@bt/db/money/parse";
import type { Actor } from "@bt/schema";

// Shared by every server-actions file. Not a "use server" module itself: it exports a
// constant and plain helpers, which a "use server" file may import but not re-export.

/** Changes made in the app are the owner's (every write goes through the ledger with an Actor). */
export const APP: Actor = { actor: "owner", via: "app" };

export const db = () => getDb();

/** After every write: refresh every page (they all read the same tables) and rewrite
 *  data/snapshot.json for Claude sessions that read the file instead of using MCP. */
export async function afterWrite() {
  revalidatePath("/", "layout");
  try {
    await writeSnapshot(getDb());
  } catch {}
}

/** The shape every form action returns: undefined on success (it redirects), else why not. */
export type FormState = { error?: string; field?: string } | undefined;

export const str = (form: FormData, k: string) => String(form.get(k) ?? "").trim();
export const optStr = (form: FormData, k: string) => (form.has(k) ? str(form, k) || null : undefined);
/** Money from a form field, in cents, read only by parseMoney ("12,40", "1.234,56", "€12").
 *  Undefined when the field is absent, null when it is empty or not an amount. */
export const optCents = (form: FormData, k: string) => {
  if (!form.has(k)) return undefined;
  const t = str(form, k);
  return t ? tryParseMoney(t) : null;
};
/** A positive integer id from a select. Undefined when absent, null when empty or junk. */
export const optId = (form: FormData, k: string) => {
  if (!form.has(k)) return undefined;
  const n = Number(str(form, k));
  return Number.isInteger(n) && n > 0 ? n : null;
};
/** A YYYY-MM-DD date field. Undefined when absent, null when empty or malformed. */
export const optDate = (form: FormData, k: string) => {
  if (!form.has(k)) return undefined;
  const t = str(form, k);
  return /^\d{4}-\d{2}-\d{2}$/.test(t) ? t : null;
};
