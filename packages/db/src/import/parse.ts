import fs from "node:fs";
import type { Ref } from "@bt/schema";
import type { Dbx } from "../index.ts";
import { importProfile } from "../schema.ts";
import { fold, type StagedLine } from "../ledger.ts";
import { colOf, findHeader, mapRows, mappingOf, maskNumbers, numberRepeats, profileForWallet, readTable, sensitiveColumn, type Encoding, type FileFormat, type Mapping, type ProfileRow, type Skipped, type Table } from "./wizard.ts";
import { isRevolut, parseRevolut } from "./profiles/revolut.ts";
import { previewDuplicates, type DupFlag } from "./dedupe.ts";
import { suggestAll } from "./rules.ts";

// A statement (bytes, text or a file path) → staged lines for the review queue (SPEC §4.3).
// Which reader: an explicit profile (an id, a saved profile's name or "revolut") →
// Revolut when its header is there → the profile saved for the wallet → the columns detected
// from the header. The k-th identical line of a day gets " (k)" so it isn't mistaken for a
// re-import. ops.ts (import_statement) and the Imports page call parseStatement, then
// stageImport, which skips lines already imported.

export type ParsedStatement = { lines: StagedLine[]; fileName: string | null; profileId: number | null; profile?: string; skipped?: Skipped[]; format?: FileFormat; encoding?: Encoding | null };

export type StatementSource = { walletId: number; profile?: Ref; text?: string; path?: string; fileName?: string | null; bytes?: Uint8Array | null; mapping?: Mapping | null };

type Loaded = { bytes: Uint8Array | null; text: string | null; fileName: string | null };

function load(x: StatementSource): Loaded | string {
  let bytes = x.bytes?.length ? x.bytes : null;
  let fileName = x.fileName ?? null;
  if (!bytes && !x.text?.trim() && x.path) {
    if (!fs.existsSync(x.path)) return `no file at ${x.path}`;
    bytes = fs.readFileSync(x.path);
    fileName ??= x.path.split(/[\\/]/).pop() ?? null;
  }
  if (!bytes && !x.text?.trim()) return "give the statement as text or a file path";
  return { bytes, text: bytes ? null : (x.text ?? null), fileName };
}

/** An explicit profile ref: an id, "revolut", or a saved profile's name (exactly one). */
async function findProfile(db: Dbx, ref: Ref): Promise<ProfileRow | "revolut" | "auto" | string> {
  const all = await db.select().from(importProfile);
  if (typeof ref === "number" || /^\d+$/.test(ref)) return all.find((p) => p.id === Number(ref)) ?? `no import profile ${ref}`;
  const f = fold(ref);
  if (f === "revolut" || f === "auto") return f;
  const hits = all.filter((p) => fold(p.name) === f);
  return hits.length === 1 ? hits[0]! : hits.length ? `${hits.length} import profiles are called "${ref}": use the id` : `no import profile "${ref}" (saved ones: ${all.map((p) => p.name).join(", ") || "none"})`;
}

const revolutRow = (rows: string[][]) => rows.slice(0, 5).findIndex(isRevolut);

function viaRevolut(t: Table, f: Loaded): ParsedStatement | string {
  const at = revolutRow(t.rows);
  if (at < 0) return "this doesn't look like a Revolut statement (no Type, Completed Date, Amount, State columns)";
  const r = parseRevolut(t.rows, at);
  return { lines: numberRepeats(r.lines), fileName: f.fileName, profileId: null, profile: "Revolut", skipped: r.skipped, format: t.format, encoding: t.encoding };
}

function viaMapping(f: Loaded, m: Mapping, profileId: number | null, name: string): ParsedStatement | string {
  const t = readTable(f, m);
  if (typeof t === "string") return t;
  const r = mapRows(t, m);
  if (typeof r === "string") return r;
  return { lines: numberRepeats(r.lines), fileName: f.fileName, profileId, profile: name, skipped: r.skipped, format: t.format, encoding: t.encoding };
}

export async function parseStatement(db: Dbx, x: StatementSource): Promise<ParsedStatement | string> {
  const f = load(x);
  if (typeof f === "string") return f;
  if (x.mapping) return viaMapping(f, x.mapping, null, "the wizard's mapping");
  const chosen = x.profile != null && x.profile !== "" ? await findProfile(db, x.profile) : "auto";
  if (typeof chosen === "object") return viaMapping(f, mappingOf(chosen), chosen.id, chosen.name);
  if (chosen !== "revolut" && chosen !== "auto") return chosen;
  const t = readTable(f);
  if (typeof t === "string") return t;
  if (chosen === "revolut" || (chosen === "auto" && revolutRow(t.rows) >= 0)) return viaRevolut(t, f);
  const saved = await profileForWallet(db, x.walletId);
  if (saved) return viaMapping(f, mappingOf(saved), saved.id, saved.name);
  return viaMapping(f, {}, null, "detected columns");
}

// ── the wizard's look at a file, before anything is staged ──────────────────

export type PreviewLine = StagedLine & { flag: DupFlag; categoryId: number | null };

export type Inspection = {
  fileName: string | null;
  format: FileFormat;
  encoding: Encoding | null;
  delimiter: string | null;
  /** The first rows as read (masked; account-number columns hidden), header included. */
  rows: string[][];
  headerRow: number;
  header: string[];
  /** Columns that never reach the database (account numbers, IBANs, cards). */
  hidden: number[];
  /** The mapping in effect, detected parts filled in. */
  mapping: Mapping;
  revolut: boolean;
  saved: { id: number; name: string } | null;
  result: { lines: PreviewLine[]; total: number; skipped: Skipped[]; skippedCount: number; imported: number; repeats: number; likely: number; fresh: number } | { error: string };
};

/** Reads a file with a mapping (detected where missing) and says what staging it would do:
 *  the first lines with their learned category and duplicate flag, and the skipped rows. */
export async function inspectStatement(db: Dbx, x: StatementSource & { previewRows?: number }): Promise<Inspection | string> {
  const f = load(x);
  if (typeof f === "string") return f;
  const m: Mapping = x.mapping ?? {};
  const t = readTable(f, m);
  if (typeof t === "string") return t;
  const headerRow = Math.min(m.skipRows ?? findHeader(t.rows), Math.max(0, t.rows.length - 1));
  const header = t.rows[headerRow] ?? [];
  const hidden = header.map((h, i) => (sensitiveColumn(h) ? i : -1)).filter((i) => i >= 0);
  const rows = t.rows.slice(0, headerRow + 1 + (x.previewRows ?? 12)).map((r, ri) => r.map((c, i) => (ri !== headerRow && hidden.includes(i) && c ? "hidden" : maskNumbers(c))));
  const saved = await profileForWallet(db, x.walletId);
  const revolut = revolutRow(t.rows) >= 0;
  const base = { fileName: f.fileName, format: t.format, encoding: t.encoding, delimiter: t.delimiter, rows, headerRow, header, hidden, revolut, saved: saved ? { id: saved.id, name: saved.name } : null };
  const mapped = mapRows(t, { ...m, skipRows: headerRow });
  if (typeof mapped === "string") return { ...base, mapping: { ...m, format: t.format, encoding: t.encoding, delimiter: t.delimiter, skipRows: headerRow }, result: { error: mapped } };
  const mapping: Mapping = { format: t.format, encoding: t.encoding, delimiter: t.delimiter, skipRows: headerRow, dateFormat: mapped.dateFormat, decimal: mapped.decimal, signMode: mapped.signMode, columns: mapped.columns };
  const lines = numberRepeats(mapped.lines);
  const dup = await previewDuplicates(db, x.walletId, lines);
  const shown = lines.slice(0, 15);
  const cats = await suggestAll(db, x.walletId, shown);
  return {
    ...base,
    mapping,
    result: { lines: shown.map((l, i) => ({ ...l, flag: dup.flags[i] ?? null, categoryId: cats[i] ?? null })), total: lines.length, skipped: mapped.skipped.slice(0, 8), skippedCount: mapped.skipped.length, imported: dup.imported, repeats: dup.repeats, likely: dup.likely, fresh: dup.fresh },
  };
}

/** A column ref as the wizard's selects hold it: the header name, else the index. */
export const columnRef = (header: string[], i: number) => (i < 0 ? undefined : header[i] && header.filter((h) => h === header[i]).length === 1 ? header[i] : i);
export { colOf };
