"use server";

import { newBatchId, reviewImports, stageImport, type ImportDecision } from "@bt/db/ledger";
import { parseStatement } from "@bt/db/import/parse";
import { importLinesByIds } from "@bt/db/read-imports";
import { listCategories } from "@bt/db/read";
import { tryParseMoney } from "@bt/db/money/parse";
import { APP, afterWrite, db } from "@/lib/actions-util";
import { fmtCents, plural } from "@/lib/format";
import { optionsFor } from "@/components/imports/options";

// Imports (SPEC §4.3, §4.4, §8.4): upload a statement → parseStatement → stageImport, and the
// review decisions → reviewImports. Everything is the owner's (APP). Nothing posts on upload:
// the release gate holds every line until a decision here.

export type ActionResult<T extends object = object> = ({ ok: true } & T) | { ok: false; error: string };

export type NotBooked = { row: number; reason: string; text?: string };
export type UploadResult = { ok: true; sentence: string; notBooked: NotBooked[]; notBookedCount: number } | { ok: false; error: string; wizard?: number } | undefined;

/** The largest file the form sends (next.config.ts raises the server-action body limit to 8 MB). */
const MAX_BYTES = 7_500_000;

export async function actionUpload(_prev: UploadResult, form: FormData): Promise<UploadResult> {
  const file = form.get("file");
  const walletId = Number(form.get("wallet"));
  const profile = String(form.get("profile") ?? "auto");
  if (!(file instanceof File) || !file.size) return { ok: false, error: "Pick a statement file." };
  if (file.size > MAX_BYTES) return { ok: false, error: "The file is over 7 MB: export a shorter period." };
  if (!Number.isInteger(walletId) || walletId <= 0) return { ok: false, error: "Pick the wallet the statement belongs to." };
  const d = db();
  const p = await parseStatement(d, { walletId, profile: profile === "auto" ? undefined : /^\d+$/.test(profile) ? Number(profile) : profile, bytes: new Uint8Array(await file.arrayBuffer()), fileName: file.name });
  if (typeof p === "string") return { ok: false, error: p.charAt(0).toUpperCase() + p.slice(1) + (p.endsWith(".") ? "" : "."), wizard: walletId };
  const notBooked = p.skipped ?? [];
  if (!p.lines.length) return { ok: false, error: notBooked.length ? `No line to stage: ${plural(notBooked.length, "row was", "rows were")} not booked (${notBooked[0]!.reason}).` : "No line to stage: the file has no rows with a date, a description and an amount.", wizard: walletId };
  const r = await stageImport(d, APP, { walletId, lines: p.lines, fileName: p.fileName, profileId: p.profileId, source: APP.via });
  if (!r.ok) return { ok: false, error: r.error };
  await afterWrite();
  const parts = [r.skipped ? `${r.skipped} already imported` : null, r.matched ? `${r.matched} matched to expected entries` : null, notBooked.length ? `${plural(notBooked.length, "row")} not booked` : null].filter(Boolean);
  const sentence = r.added ? `Staged ${plural(r.added, "line")} from ${p.fileName ?? "the file"} (${p.profile ?? "detected columns"})${parts.length ? `: ${parts.join(", ")}` : ""}.` : `Nothing new in ${p.fileName ?? "the file"}: ${parts.join(", ") || "every line was imported before"}.`;
  return { ok: true, sentence, notBooked: notBooked.slice(0, 6), notBookedCount: notBooked.length };
}

/** Accept one line: "match" confirms the expected entry it matched; a category posts it
 *  (a different category than the suggestion is a change; both teach the rule). */
export async function actionAccept(lineId: number, choice: "match" | number, suggested: number | null): Promise<ActionResult> {
  const decision: ImportDecision = choice === "match" ? { lineId, action: "accept" } : { lineId, action: choice === suggested ? "accept" : "change", categoryId: choice };
  return decide([decision]);
}

export async function actionReject(lineId: number): Promise<ActionResult> {
  return decide([{ lineId, action: "reject" }]);
}

/** Split one line across categories. Parts are typed amounts; they must add up to the line. */
export async function actionSplit(lineId: number, parts: { categoryId: number; amount: string }[]): Promise<ActionResult> {
  const [line] = await importLinesByIds(db(), [lineId]);
  if (!line) return { ok: false, error: "That line is gone." };
  const splits: { categoryId: number; amountCents: number }[] = [];
  for (const [i, x] of parts.entries()) {
    const cents = tryParseMoney(x.amount.trim());
    if (!x.categoryId) return { ok: false, error: `Part ${i + 1}: pick a category.` };
    if (cents == null || cents <= 0) return { ok: false, error: `Part ${i + 1}: “${x.amount.trim() || "nothing"}” is not an amount.` };
    splits.push({ categoryId: x.categoryId, amountCents: cents });
  }
  if (splits.length < 2) return { ok: false, error: "A split needs two parts or more." };
  const sum = splits.reduce((s, x) => s + x.amountCents, 0);
  const whole = Math.abs(line.amountCents);
  if (sum !== whole) return { ok: false, error: `The parts add up to ${fmtCents(sum)}, not ${fmtCents(whole)}.` };
  return decide([{ lineId, action: "split", splits }]);
}

async function decide(decisions: ImportDecision[]): Promise<ActionResult> {
  const r = await reviewImports(db(), APP, decisions);
  if (!r.ok) return { ok: false, error: r.error.charAt(0).toUpperCase() + r.error.slice(1) };
  await afterWrite();
  return { ok: true };
}

/** Accepts every line given that has a match or a suggested category, skipping possible
 *  duplicates. One batch (one undo); when one line is refused, the rest still go and the
 *  refusal is reported. */
export async function actionAcceptAll(lineIds: number[]): Promise<ActionResult<{ accepted: number; refused: string[] }>> {
  const d = db();
  const cats = (await listCategories(d)).map((c) => ({ id: c.id, name: c.name, kind: c.kind, mealCard: !!c.mealCard }));
  const lines = (await importLinesByIds(d, lineIds.filter((x) => Number.isInteger(x) && x > 0))).filter((l) => l.status === "new" && !l.duplicate && (l.match || optionsFor(l, cats).some((c) => c.id === l.suggestedCategoryId)));
  if (!lines.length) return { ok: false, error: "No line here has a suggestion to accept." };
  const decisions: ImportDecision[] = lines.map((l) => (l.match ? { lineId: l.id, action: "accept" } : { lineId: l.id, action: "accept", categoryId: l.suggestedCategoryId! }));
  const batchId = newBatchId();
  const all = await reviewImports(d, APP, decisions, { batchId });
  let accepted = 0;
  const refused: string[] = [];
  if (all.ok) accepted = all.accepted;
  else
    for (const dec of decisions) {
      const r = await reviewImports(d, APP, [dec], { batchId });
      if (r.ok) accepted += r.accepted;
      else refused.push(r.error);
    }
  if (accepted) await afterWrite();
  return accepted || !refused.length ? { ok: true, accepted, refused } : { ok: false, error: refused[0]! };
}
