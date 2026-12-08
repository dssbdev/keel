"use server";

import { redirect } from "next/navigation";
import type { ImportColumns } from "@bt/db/schema";
import { stageImport } from "@bt/db/ledger";
import { inspectStatement, parseStatement, type Inspection } from "@bt/db/import/parse";
import { DELIMITERS, ENCODINGS, saveProfile, type Mapping } from "@bt/db/import/wizard";
import { APP, afterWrite, db } from "@/lib/actions-util";

// The import wizard (SPEC §4.3): read an unknown file with a mapping (detected where missing),
// preview what staging would do, then save the mapping as the wallet's profile and stage the
// lines. The file travels with every request (the 8 MB server-action limit in next.config.ts is plenty for a
// statement); nothing is kept on the server between steps.

export type InspectResult = { ok: true; inspection: Inspection } | { ok: false; error: string };

const MAX_BYTES = 7_500_000;
const FORMATS = ["csv", "html", "xlsx"] as const;
const DATE_FORMATS = ["auto", "dmy", "mdy", "ymd"] as const;
const DECIMALS = ["auto", ",", "."] as const;
const SIGN_MODES = ["signed", "debit_credit"] as const;

const pick = <T extends string>(x: unknown, list: readonly T[]): T | null => ((list as readonly unknown[]).includes(x) ? (x as T) : null);
const col = (x: unknown): number | string | undefined => (typeof x === "number" && Number.isInteger(x) && x >= 0 && x < 500 ? x : typeof x === "string" && x.trim() ? x.trim().slice(0, 200) : undefined);

/** The browser's mapping, trusted only field by field. */
function readMapping(raw: FormDataEntryValue | null): Mapping | null {
  if (typeof raw !== "string" || !raw) return null;
  let v: Record<string, unknown>;
  try {
    v = JSON.parse(raw) as Record<string, unknown>;
  } catch {
    return null;
  }
  const c = (v.columns ?? {}) as Record<string, unknown>;
  const date = col(c.date);
  const description = col(c.description);
  const extra = Object.fromEntries((["amount", "debit", "credit", "balance"] as const).map((k) => [k, col(c[k])]).filter(([, x]) => x !== undefined));
  const columns: ImportColumns | null = date !== undefined && description !== undefined ? { date, description, ...extra } : null;
  const skip = Number(v.skipRows);
  return { format: pick(v.format, FORMATS), encoding: pick(v.encoding, ENCODINGS), delimiter: pick(v.delimiter, DELIMITERS), skipRows: Number.isInteger(skip) && skip >= 0 && skip <= 500 && v.skipRows !== null ? skip : null, dateFormat: pick(v.dateFormat, DATE_FORMATS), decimal: pick(v.decimal, DECIMALS), signMode: pick(v.signMode, SIGN_MODES), columns };
}

async function fileOf(form: FormData): Promise<{ bytes: Uint8Array; name: string } | string> {
  const file = form.get("file");
  if (!(file instanceof File) || !file.size) return "Pick a statement file.";
  if (file.size > MAX_BYTES) return "The file is over 7 MB: export a shorter period.";
  return { bytes: new Uint8Array(await file.arrayBuffer()), name: file.name };
}

const sentence = (s: string) => s.charAt(0).toUpperCase() + s.slice(1) + (/[.:]$/.test(s) ? "" : ".");

export async function actionInspect(form: FormData): Promise<InspectResult> {
  const f = await fileOf(form);
  if (typeof f === "string") return { ok: false, error: f };
  const walletId = Number(form.get("wallet"));
  if (!Number.isInteger(walletId) || walletId <= 0) return { ok: false, error: "Pick the wallet the statement belongs to." };
  const r = await inspectStatement(db(), { walletId, bytes: f.bytes, fileName: f.name, mapping: readMapping(form.get("mapping")) });
  return typeof r === "string" ? { ok: false, error: sentence(r) } : { ok: true, inspection: r };
}

/** Saves the mapping as the wallet's profile (when asked), then stages the lines and opens
 *  the review queue. */
export async function actionWizardStage(form: FormData): Promise<{ ok: false; error: string }> {
  const f = await fileOf(form);
  if (typeof f === "string") return { ok: false, error: f };
  const walletId = Number(form.get("wallet"));
  if (!Number.isInteger(walletId) || walletId <= 0) return { ok: false, error: "Pick the wallet the statement belongs to." };
  const mapping = readMapping(form.get("mapping"));
  if (!mapping?.columns) return { ok: false, error: "Map the date, description and amount columns first." };
  const d = db();
  let profileId: number | null = null;
  if (form.get("save") === "on") {
    const saved = await saveProfile(d, APP, { name: String(form.get("name") ?? ""), walletId, mapping: { ...mapping, format: mapping.format ?? "csv", columns: mapping.columns } });
    if (!saved.ok) return { ok: false, error: sentence(saved.error) };
    profileId = saved.id;
  }
  const p = await parseStatement(d, profileId ? { walletId, profile: profileId, bytes: f.bytes, fileName: f.name } : { walletId, mapping, bytes: f.bytes, fileName: f.name });
  if (typeof p === "string") return { ok: false, error: sentence(p) };
  if (!p.lines.length) return { ok: false, error: "No line to stage: no row has a date, a description and an amount with this mapping." };
  const r = await stageImport(d, APP, { walletId, lines: p.lines, fileName: p.fileName, profileId: p.profileId, source: APP.via });
  if (!r.ok) return { ok: false, error: sentence(r.error) };
  await afterWrite();
  redirect(`/imports?show=review&wallet=${walletId}`);
}
