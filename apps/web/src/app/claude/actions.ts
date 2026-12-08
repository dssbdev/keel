"use server";

import { redirect } from "next/navigation";
import { applyBatch } from "@bt/db/ops";
import { getDoc, slugify, undoBatch, writeDoc } from "@bt/db/ledger";
import type { Actor, OpResult } from "@bt/schema";
import { APP, afterWrite, db } from "@/lib/actions-util";
import { buildBrief } from "@/lib/claude-brief";

// The Claude page's actions: the brief behind "Copy for Claude", the paste box that applies
// Claude's ops (the same path as MCP and the inbox, logged as Claude's via "paste"), undoing
// one of Claude's batches (as the owner), and the docs Claude reads first.

const PASTE: Actor = { actor: "claude", via: "paste", client: "claude.ai" };

export async function actionBrief(): Promise<{ ok: true; text: string } | { ok: false; error: string }> {
  try {
    return { ok: true, text: await buildBrief() };
  } catch (e) {
    return { ok: false, error: `The brief could not be built: ${(e as Error).message}` };
  }
}

// ── Paste from Claude ───────────────────────────────────────────────────────
export type PastedResult = OpResult & { href?: string; label?: string };

/** Fences that open and close at the start of a line (indented is fine). A JSON string
 *  cannot put ``` at a line start (its newlines are escaped), so a code snippet inside a
 *  note never ends the block early. paste-ops.tsx counts with the same rule. */
const FENCED = /^[ \t]*```([\w-]*)[^\n]*\n([\s\S]*?)^[ \t]*```[ \t\r]*$/gm;
/** The loose match, for a closing fence glued to the content (`}````). */
const FENCED_LOOSE = /```([\w-]*)[^\n]*\n([\s\S]*?)```/g;

const jsonish = (b: { lang: string; body: string }) => b.lang === "json" || /^[[{]/.test(b.body);

function fencedBlocks(text: string): { lang: string; body: string }[] {
  const of = (re: RegExp) => [...text.matchAll(re)].map((m) => ({ lang: m[1]!.toLowerCase(), body: m[2]!.trim() }));
  const strict = of(FENCED);
  if (strict.some(jsonish)) return strict;
  const loose = of(FENCED_LOOSE);
  return loose.some(jsonish) ? loose : strict;
}

/** Claude's whole reply may be pasted, prose included: take its json block(s). Unlabelled
 *  blocks count only when they look like JSON. Several blocks become one batch. */
function opsInput(text: string): { input: unknown } | { error: string } {
  const blocks = fencedBlocks(text);
  let picked = blocks.filter((b) => b.lang === "json");
  if (!picked.length) picked = blocks.filter((b) => /^[[{]/.test(b.body));
  if (!picked.length) return { input: text.trim() };
  if (picked.length === 1) return { input: picked[0]!.body };
  const ops: unknown[] = [];
  for (const [n, b] of picked.entries()) {
    try {
      const v = JSON.parse(b.body) as unknown;
      if (Array.isArray(v)) ops.push(...v);
      else if (v && typeof v === "object" && Array.isArray((v as { ops?: unknown }).ops)) ops.push(...(v as { ops: unknown[] }).ops);
      else ops.push(v);
    } catch (e) {
      return { error: `Block ${n + 1} of ${picked.length} is not valid JSON: ${(e as Error).message}` };
    }
  }
  return { input: { ops } };
}

/** Where to look at what an op changed. */
function linkFor(r: OpResult): { href?: string; label?: string } {
  if (!r.ok) return {};
  switch (r.entity) {
    case "txn":
      return r.id ? { href: `/spending?txn=${r.id}`, label: "Spending" } : {};
    case "goal":
      return r.id ? { href: `/plans?goal=${r.id}`, label: "Plans" } : {};
    case "wish":
      return { href: "/plans", label: "Plans" };
    case "advance":
      return { href: "/plans", label: "Plans" };
    case "bill":
      return r.id ? { href: `/bills?bill=${r.id}`, label: "Bills" } : {};
    case "allocation":
      return { href: "/month", label: "Month" };
    case "period":
      return r.ref ? { href: `/month/${r.ref}`, label: "Month" } : {};
    case "import":
    case "rule":
      return { href: "/imports", label: "Imports" };
    case "instrument":
    case "trade":
    case "dividend":
    case "price":
      return { href: "/portfolio", label: "Portfolio" };
    case "item":
      return { href: "/worth", label: "Net worth" };
    case "payslip":
      return { href: "/tax", label: "Tax year" };
    case "doc":
      return r.ref ? { href: `/claude?doc=${r.ref}`, label: `the ${r.ref} doc` } : {};
    case "stream":
    case "split_rule":
      return { href: "/settings#income", label: "Settings" };
    case "day_off":
      return { href: "/settings#calendar", label: "Settings" };
    case "setting":
      return { href: "/settings", label: "Settings" };
    default:
      return {};
  }
}

/** Applies the pasted ops as Claude's (via paste), atomically: one refusal rolls the whole
 *  block back. `dryRun` runs it and rolls back, reporting what each op would change. */
export async function actionApplyOps(text: string, dryRun = false): Promise<{ ok: true; results: PastedResult[]; dryRun: boolean } | { ok: false; error: string }> {
  if (!text?.trim()) return { ok: false, error: "Paste the ops block first." };
  const parsed = opsInput(text);
  if ("error" in parsed) return { ok: false, error: parsed.error };
  const results = await applyBatch(db(), PASTE, parsed.input, { dryRun });
  if (!dryRun && results.some((r) => r.ok)) await afterWrite();
  return { ok: true, dryRun, results: results.map((r) => ({ ...r, ...(dryRun ? {} : linkFor(r)) })) };
}

// ── undo ────────────────────────────────────────────────────────────────────
/** Takes back one batch (voids what it created), as the owner. The ledger refuses a batch that
 *  touches a closed period and says which. */
export async function actionUndoBatch(batch: string): Promise<{ ok: true; detail: string } | { ok: false; error: string }> {
  if (!/^[a-z0-9]{4,40}$/i.test(batch ?? "")) return { ok: false, error: "That is not a batch id." };
  const r = await undoBatch(db(), APP, batch);
  if (!r.ok) return { ok: false, error: r.error };
  await afterWrite();
  return { ok: true, detail: `Voided ${r.txns} ${r.txns === 1 ? "transaction" : "transactions"} and ${r.allocations} ${r.allocations === 1 ? "allocation" : "allocations"}.` };
}

// ── docs ────────────────────────────────────────────────────────────────────
/** `base` is the version (updatedAt) the editor opened. When the doc changed after that
 *  (Claude through MCP or a paste, another tab), saving would silently undo the change. */
export async function actionWriteDoc(slug: string, title: string, body: string, base?: string): Promise<{ ok: true } | { ok: false; error: string }> {
  const cur = await getDoc(db(), slug);
  if (!cur) return { ok: false, error: "That doc no longer exists." };
  if (base && cur.updatedAt !== base) return { ok: false, error: `${cur.updatedBy ?? "Someone"} changed this doc after you opened it, so saving would undo that change. Copy your text, reload the page and edit the new version.` };
  const r = await writeDoc(db(), APP, slug, { title: title.trim() || null, body });
  if (!r.ok) return { ok: false, error: r.error };
  await afterWrite();
  return { ok: true };
}

/** Creates a doc and opens it in edit mode. Returns only when it could not. */
export async function actionNewDoc(rawSlug: string, title: string): Promise<{ ok: false; error: string } | undefined> {
  const slug = slugify(rawSlug || title);
  if (!/^[a-z0-9-]{2,40}$/.test(slug)) return { ok: false, error: "The slug needs 2 to 40 letters, digits or dashes." };
  if (await getDoc(db(), slug)) return { ok: false, error: `There is already a doc called ${slug}.` };
  const name = title.trim() || slug.replace(/-/g, " ").replace(/^./, (c) => c.toUpperCase());
  const r = await writeDoc(db(), APP, slug, { title: name, body: `# ${name}\n\n` });
  if (!r.ok) return { ok: false, error: r.error };
  await afterWrite();
  redirect(`/claude?doc=${r.slug}&edit=1`);
}
