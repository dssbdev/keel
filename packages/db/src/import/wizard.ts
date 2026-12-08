import zlib from "node:zlib";
import { eq } from "drizzle-orm";
import type { Actor } from "@bt/schema";
import type { Dbx } from "../index.ts";
import { importProfile, wallet, type ImportColumns } from "../schema.ts";
import { fail, fold, record, type Result, type StagedLine, type WriteOpts } from "../ledger.ts";
import { addDays } from "../money/periods.ts";
import { tryParseMoney } from "../money/parse.ts";

// The generic statement mapper (SPEC §4.3): bytes → text (UTF-8 or Windows-1252, sniffed) →
// a table (CSV with a sniffed delimiter, an HTML table saved as .xls, or the first sheet of
// an .xlsx) → staged lines through a mapping (header row, date format, decimal comma, signed
// amount or debit/credit columns). Account-number, IBAN and card columns never reach `raw`,
// and IBAN- or card-like numbers inside a description are cut to their last four digits
// (CLAUDE.md: no IBANs or card numbers anywhere). A mapping saved per wallet is an
// import_profile row; writing one is not money, so it goes through saveProfile here and is
// logged with record().

export type Encoding = "utf-8" | "windows-1252" | "utf-16le" | "utf-16be";
export const ENCODINGS: Encoding[] = ["utf-8", "windows-1252", "utf-16le", "utf-16be"];
export type FileFormat = "csv" | "html" | "xlsx";
export type DateFormat = "auto" | "dmy" | "mdy" | "ymd";
export type Decimal = "auto" | "," | ".";
export type SignMode = "signed" | "debit_credit";
export const DELIMITERS = [";", ",", "\t", "|"] as const;

/** How to read one bank's file. Missing parts are detected. `skipRows` counts the non-empty
 *  rows above the header row. */
export type Mapping = {
  format?: FileFormat | null;
  delimiter?: string | null;
  encoding?: Encoding | null;
  skipRows?: number | null;
  dateFormat?: DateFormat | null;
  decimal?: Decimal | null;
  signMode?: SignMode | null;
  columns?: ImportColumns | null;
};

export type Skipped = { row: number; reason: string; text?: string };
export type Table = { rows: string[][]; format: FileFormat; encoding: Encoding | null; delimiter: string | null };

export const OLD_XLS = "this is an old binary .xls file: open it in Excel or LibreOffice and save it as CSV";

const clip = (s: string, n = 80) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);
const squash = (s: string) => s.replace(/[\u0000-\u001f  ]/g, " ").replace(/\s+/g, " ").trim();
/** Header names compare folded, punctuation dropped ("Data Mov." = "data mov"). */
export const headKey = (s: string) => fold(s).replace(/[^\p{L}\p{N} ]+/gu, " ").replace(/\s+/g, " ").trim();

// ── bytes → text ────────────────────────────────────────────────────────────

/** Decodes a file. A BOM wins; otherwise `want`, else UTF-8 when the bytes are valid UTF-8,
 *  UTF-16 when every other byte is a NUL, else Windows-1252 (what Portuguese banks export). */
export function decodeBytes(bytes: Uint8Array, want?: Encoding | null): { text: string; encoding: Encoding } {
  let enc: Encoding | null = null;
  let start = 0;
  if (bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) [enc, start] = ["utf-8", 3];
  else if (bytes[0] === 0xff && bytes[1] === 0xfe) [enc, start] = ["utf-16le", 2];
  else if (bytes[0] === 0xfe && bytes[1] === 0xff) [enc, start] = ["utf-16be", 2];
  enc = want ?? enc ?? sniffEncoding(bytes);
  return { text: new TextDecoder(enc).decode(bytes.subarray(start)), encoding: enc };
}

function sniffEncoding(bytes: Uint8Array): Encoding {
  const n = Math.min(bytes.length, 400);
  let even = 0;
  let odd = 0;
  for (let i = 0; i < n; i++) if (bytes[i] === 0) i % 2 ? odd++ : even++;
  if (n >= 4 && odd > n / 3) return "utf-16le";
  if (n >= 4 && even > n / 3) return "utf-16be";
  try {
    new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    return "utf-8";
  } catch {
    return "windows-1252";
  }
}

const isZip = (b: Uint8Array) => b[0] === 0x50 && b[1] === 0x4b && b[2] === 3 && b[3] === 4;
const isOle = (b: Uint8Array) => b[0] === 0xd0 && b[1] === 0xcf && b[2] === 0x11 && b[3] === 0xe0;
const looksHtml = (text: string) => /<table[\s>]/i.test(text.slice(0, 200_000)) && /^\s*</.test(text);

// ── text → rows ─────────────────────────────────────────────────────────────

/** Quote-aware CSV: a quote opens only at the start of a cell, "" is a quote inside one, and a
 *  quoted cell may hold the delimiter or a line break. Blank rows are dropped. */
export function parseCsv(text: string, sep: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let q = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]!;
    if (q) {
      if (ch !== '"') cell += ch;
      else if (text[i + 1] === '"') {
        cell += '"';
        i++;
      } else q = false;
    } else if (ch === '"' && !cell.trim()) {
      q = true;
      cell = "";
    } else if (ch === sep) {
      row.push(cell);
      cell = "";
    } else if (ch === "\n" || ch === "\r") {
      if (ch === "\r" && text[i + 1] === "\n") i++;
      row.push(cell);
      rows.push(row);
      row = [];
      cell = "";
    } else cell += ch;
  }
  if (cell || row.length) rows.push([...row, cell]);
  return rows.map((r) => r.map(squash)).filter((r) => r.some((c) => c));
}

/** The delimiter that gives the most rows the same number of columns (more columns breaks a tie). */
export function sniffDelimiter(text: string): string {
  const sample = text.split(/\r?\n/).filter((l) => l.trim()).slice(0, 40).join("\n");
  let best: string = ",";
  let bestScore = -1;
  for (const sep of DELIMITERS) {
    const freq = new Map<number, number>();
    for (const r of parseCsv(sample, sep)) freq.set(r.length, (freq.get(r.length) ?? 0) + 1);
    let width = 1;
    let rows = 0;
    for (const [w, n] of freq) if (w > 1 && (n > rows || (n === rows && w > width))) [width, rows] = [w, n];
    const score = width > 1 ? rows * 100 + width : 0;
    if (score > bestScore) [best, bestScore] = [sep, score];
  }
  return best;
}

const MARKS: Record<string, string> = { acute: "́", grave: "̀", circ: "̂", tilde: "̃", uml: "̈", cedil: "̧" };
const NAMED: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ", euro: "€", ordm: "º", ordf: "ª", deg: "°", middot: "·", ndash: "–", mdash: "—", hellip: "…" };

function entities(s: string): string {
  return s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e: string) => {
    if (e[0] === "#") {
      const n = e[1] === "x" || e[1] === "X" ? parseInt(e.slice(2), 16) : Number(e.slice(1));
      return Number.isFinite(n) && n > 0 && n < 0x110000 ? String.fromCodePoint(n) : m;
    }
    const acc = /^([a-z])(acute|grave|circ|tilde|uml|cedil)$/i.exec(e);
    return acc ? (acc[1]! + MARKS[acc[2]!.toLowerCase()]).normalize("NFC") : (NAMED[e] ?? NAMED[e.toLowerCase()] ?? m);
  });
}

type HtmlTable = { rows: string[][]; row: string[] | null; cell: string | null };

/** Every <table> in an HTML file as rows of cell text (what a bank's ".xls" download often is).
 *  A small tokenizer, no dependency: nested tables keep their own rows. */
export function htmlTables(html: string): string[][][] {
  const src = html.replace(/<!--[\s\S]*?-->/g, "").replace(/<(script|style)\b[\s\S]*?<\/\1\s*>/gi, "");
  const tables: string[][][] = [];
  const stack: HtmlTable[] = [];
  const endCell = (t: HtmlTable) => {
    if (t.cell === null) return;
    (t.row ??= []).push(squash(entities(t.cell.replace(/<[^>]*>/g, " "))));
    t.cell = null;
  };
  const endRow = (t: HtmlTable) => {
    endCell(t);
    if (t.row?.length) t.rows.push(t.row);
    t.row = null;
  };
  let last = 0;
  for (const m of src.matchAll(/<(\/?)(table|tr|td|th)\b[^>]*>|<br\s*\/?>/gi)) {
    const top = stack[stack.length - 1];
    if (top && top.cell !== null) top.cell += src.slice(last, m.index);
    last = m.index + m[0].length;
    if (!m[2]) {
      if (top && top.cell !== null) top.cell += " ";
      continue;
    }
    const close = m[1] === "/";
    const tag = m[2].toLowerCase();
    if (tag === "table") {
      if (!close) stack.push({ rows: [], row: null, cell: null });
      else if (stack.length) {
        const done = stack.pop()!;
        endRow(done);
        tables.push(done.rows);
      }
    } else if (!top) continue;
    else if (tag === "tr") {
      endRow(top);
      if (!close) top.row = [];
    } else {
      endCell(top);
      if (!close) top.cell = "";
    }
  }
  while (stack.length) {
    const done = stack.pop()!;
    endRow(done);
    tables.push(done.rows);
  }
  return tables;
}

/** The table holding the statement: the one with the most rows of three or more cells. */
const mainTable = (tables: string[][][]) => [...tables].sort((a, b) => b.filter((r) => r.length >= 3).length - a.filter((r) => r.length >= 3).length)[0] ?? [];

/** The entries of a zip (an .xlsx) that hold the first sheet's cells. node:zlib, no dependency. */
function unzip(bytes: Uint8Array, want: (name: string) => boolean): Map<string, string> | string {
  const b = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let eocd = -1;
  for (let i = b.length - 22; i >= Math.max(0, b.length - 65_557); i--)
    if (b.readUInt32LE(i) === 0x06054b50) {
      eocd = i;
      break;
    }
  if (eocd < 0) return "the .xlsx file is damaged (no zip directory)";
  const count = b.readUInt16LE(eocd + 10);
  let p = b.readUInt32LE(eocd + 16);
  const out = new Map<string, string>();
  for (let k = 0; k < count; k++) {
    if (p + 46 > b.length || b.readUInt32LE(p) !== 0x02014b50) return "the .xlsx file is damaged (bad zip entry)";
    const method = b.readUInt16LE(p + 10);
    const size = b.readUInt32LE(p + 20);
    const nameLen = b.readUInt16LE(p + 28);
    const local = b.readUInt32LE(p + 42);
    const name = b.toString("utf8", p + 46, p + 46 + nameLen);
    p += 46 + nameLen + b.readUInt16LE(p + 30) + b.readUInt16LE(p + 32);
    if (!want(name)) continue;
    if (local + 30 > b.length || b.readUInt32LE(local) !== 0x04034b50) return "the .xlsx file is damaged (bad zip entry)";
    const start = local + 30 + b.readUInt16LE(local + 26) + b.readUInt16LE(local + 28);
    const data = b.subarray(start, start + size);
    if (method !== 0 && method !== 8) return `the .xlsx file uses zip method ${method}: save it as CSV`;
    try {
      out.set(name, (method === 8 ? zlib.inflateRawSync(data) : data).toString("utf8"));
    } catch {
      return "the .xlsx file is damaged (can't inflate it): save it as CSV";
    }
  }
  return out;
}

const xmlText = (s: string) => entities(s.replace(/<[^>]*>/g, ""));
const colIndex = (ref: string) => [...(/^[A-Z]+/.exec(ref)?.[0] ?? "A")].reduce((n, ch) => n * 26 + ch.charCodeAt(0) - 64, 0) - 1;

/** The first worksheet of an .xlsx as rows of text. Numbers come out as plain "-12.4" (float
 *  noise dropped); date cells stay Excel serials, which parseDateWith reads. */
export function xlsxRows(bytes: Uint8Array): string[][] | string {
  const files = unzip(bytes, (n) => n === "xl/sharedStrings.xml" || /^xl\/worksheets\/sheet\d+\.xml$/.test(n));
  if (typeof files === "string") return files;
  const sheetName = [...files.keys()].filter((n) => n.startsWith("xl/worksheets/")).sort((a, b) => Number(/\d+/.exec(a.slice(14))?.[0]) - Number(/\d+/.exec(b.slice(14))?.[0]))[0];
  if (!sheetName) return "the .xlsx file has no worksheet";
  const shared = [...(files.get("xl/sharedStrings.xml") ?? "").matchAll(/<si\b[^>]*>([\s\S]*?)<\/si>/g)].map((m) => [...m[1]!.matchAll(/<t\b[^>]*>([\s\S]*?)<\/t>/g)].map((t) => xmlText(t[1]!)).join(""));
  const rows: string[][] = [];
  for (const rm of files.get(sheetName)!.matchAll(/<row\b[^>]*>([\s\S]*?)<\/row>/g)) {
    const row: string[] = [];
    let next = 0;
    for (const cm of rm[1]!.matchAll(/<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
      const attrs = cm[1]!;
      const ref = /\br="([A-Z]+)\d*"/.exec(attrs)?.[1];
      const i = ref ? colIndex(ref) : next;
      next = i + 1;
      const type = /\bt="(\w+)"/.exec(attrs)?.[1] ?? "n";
      const body = cm[2] ?? "";
      const v = /<v>([\s\S]*?)<\/v>/.exec(body)?.[1];
      let text = "";
      if (type === "s") text = shared[Number(v)] ?? "";
      else if (type === "inlineStr") text = xmlText(/<is>([\s\S]*?)<\/is>/.exec(body)?.[1] ?? "");
      else if (type === "n" && v != null && v !== "" && Number.isFinite(Number(v))) text = String(Number(Number(v).toPrecision(15)));
      else text = xmlText(v ?? "");
      while (row.length < i) row.push("");
      row[i] = squash(text);
    }
    if (row.some((c) => c)) rows.push(row);
  }
  return rows;
}

/** A file (bytes) or pasted text as a table. Old binary .xls is refused with what to do. */
export function readTable(src: { bytes?: Uint8Array | null; text?: string | null }, m: Mapping = {}): Table | string {
  let text = src.text ?? null;
  let encoding: Encoding | null = null;
  if (src.bytes?.length) {
    if (isOle(src.bytes)) return OLD_XLS;
    if (isZip(src.bytes)) {
      const rows = xlsxRows(src.bytes);
      return typeof rows === "string" ? rows : { rows, format: "xlsx", encoding: null, delimiter: null };
    }
    const d = decodeBytes(src.bytes, m.encoding);
    text = d.text;
    encoding = d.encoding;
  }
  if (!text?.trim()) return "the file is empty";
  text = text.replace(/^﻿/, "");
  if (m.format === "html" || looksHtml(text)) {
    const rows = mainTable(htmlTables(text));
    return rows.length ? { rows, format: "html", encoding, delimiter: null } : "the HTML file has no table rows";
  }
  if (/^\s*<[?!a-z]/i.test(text) && m.format !== "csv") return "this is an XML or web file without a table: open it in Excel or LibreOffice and save it as CSV";
  const delimiter = m.delimiter || sniffDelimiter(text);
  return { rows: parseCsv(text, delimiter), format: "csv", encoding, delimiter };
}

// ── columns ─────────────────────────────────────────────────────────────────

const KEYS: Record<keyof ImportColumns, string[]> = {
  date: ["date", "data", "completed date", "data mov", "data movimento", "data do movimento", "data lancamento", "data de lancamento", "data operacao", "data da operacao", "booking date", "transaction date", "data valor", "value date"],
  description: ["description", "descricao", "descritivo", "designacao", "descricao do movimento", "movimento", "payee", "merchant", "details", "detalhes", "narrative", "concept"],
  amount: ["amount", "montante", "valor", "importancia", "quantia"],
  debit: ["debit", "debito", "debitos", "saida", "saidas", "money out", "paid out", "withdrawal"],
  credit: ["credit", "credito", "creditos", "entrada", "entradas", "money in", "paid in", "deposit"],
  balance: ["balance", "saldo", "saldo contabilistico", "saldo disponivel", "saldo apos movimento"],
};

/** Columns that never reach `raw`: account numbers, IBANs, cards. */
const SENSITIVE = /\b(iban|nib|swift|bic|conta|contas|account|acct|card|cartao|cartoes|pan)\b|n\s*º|numero d[eo] conta/;
export const sensitiveColumn = (name: string) => SENSITIVE.test(headKey(name)) || /n\.?\s*º/i.test(name);

/** IBAN- or card-like numbers cut to their last four ("…9015"). Deterministic, so the dedupe
 *  hash of a re-imported line is the same. */
export const maskNumbers = (s: string) =>
  s.replace(/\b[A-Z]{2}\d{2}(?:[ -]?[A-Z0-9]{4}){2,7}(?:[ -]?[A-Z0-9]{1,4})?\b/g, (m) => `…${m.replace(/[ -]/g, "").slice(-4)}`).replace(/\b\d(?:[ -]?\d){11,}\b/g, (m) => `…${m.replace(/\D/g, "").slice(-4)}`);

function findCol(header: string[], keys: string[], taken: Set<number>): number {
  const h = header.map(headKey);
  for (const k of keys) {
    const i = h.findIndex((x, j) => x === k && !taken.has(j));
    if (i >= 0) return i;
  }
  for (const k of keys) {
    const i = h.findIndex((x, j) => x.startsWith(`${k} `) && !taken.has(j));
    if (i >= 0) return i;
  }
  return -1;
}

/** Date, description and amount (or debit/credit) columns read from a header row, by name.
 *  Null when the row doesn't hold them. */
export function guessColumns(header: string[]): ImportColumns | null {
  const taken = new Set<number>();
  const pick = (k: keyof ImportColumns) => {
    const i = findCol(header, KEYS[k], taken);
    if (i >= 0) taken.add(i);
    return i;
  };
  const date = pick("date");
  const description = pick("description");
  const amount = pick("amount");
  const debit = pick("debit");
  const credit = pick("credit");
  const balance = pick("balance");
  if (date < 0 || description < 0 || (amount < 0 && debit < 0 && credit < 0)) return null;
  const name = (i: number) => (i >= 0 ? header[i]! : undefined);
  return { date: header[date]!, description: header[description]!, ...(amount >= 0 ? { amount: name(amount) } : { debit: name(debit), credit: name(credit) }), ...(balance >= 0 ? { balance: name(balance) } : {}) };
}

/** The header row: the first of the top 30 that names the columns, else the first row as wide
 *  as most of the file (a bank's preamble — account, period — sits above it). */
export function findHeader(rows: string[][]): number {
  const top = rows.slice(0, 30);
  const named = top.findIndex((r) => guessColumns(r));
  if (named >= 0) return named;
  const freq = new Map<number, number>();
  for (const r of rows) freq.set(r.length, (freq.get(r.length) ?? 0) + 1);
  const width = [...freq].sort((a, b) => b[1] - a[1] || b[0] - a[0])[0]?.[0] ?? 0;
  return Math.max(0, top.findIndex((r) => r.length === width));
}

/** A mapped column: an index, a header name (folded), or a number written as text. */
export function colOf(ref: number | string | null | undefined, header: string[]): number {
  if (ref == null || ref === "") return -1;
  if (typeof ref === "number") return ref;
  const k = headKey(ref);
  const i = header.findIndex((h) => headKey(h) === k);
  return i >= 0 ? i : /^\d+$/.test(ref) ? Number(ref) : -1;
}

// ── cells ───────────────────────────────────────────────────────────────────

const MONTH_WORDS: Record<string, number> = { jan: 1, fev: 2, feb: 2, mar: 3, abr: 4, apr: 4, mai: 5, may: 5, jun: 6, jul: 7, ago: 8, aug: 8, set: 9, sep: 9, out: 10, oct: 10, nov: 11, dez: 12, dec: 12 };

function ymd(y: number, m: number, d: number): string | null {
  if (m < 1 || m > 12 || d < 1) return null;
  const last = new Date(Date.UTC(y, m, 0)).getUTCDate();
  return d > last ? null : `${y}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
}
const fullYear = (y: string) => (y.length === 2 ? 2000 + Number(y) : Number(y));

/** A statement date → YYYY-MM-DD. Reads 2026-10-14 (with a time), 14/10/2026, 14-10-26,
 *  14.10.2026, "14 Out 2026", and Excel serial days. `auto` is day-first (Portugal) unless the
 *  second part can only be a day. */
export function parseDateWith(raw: string, fmt: DateFormat | null = "auto"): string | null {
  const t = raw.trim();
  if (/^\d{5}(\.\d+)?$/.test(t)) {
    const n = Math.floor(Number(t));
    return n > 20_000 && n < 80_000 ? addDays("1899-12-30", n) : null;
  }
  let m = /^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})(?!\d)/.exec(t);
  if (m) return ymd(Number(m[1]), Number(m[2]), Number(m[3]));
  m = /^(\d{1,2})[-/. ]+(\p{L}{3,})\.?[-/. ]+(\d{4}|\d{2})(?!\d)/u.exec(t);
  if (m) {
    const mo = MONTH_WORDS[fold(m[2]!).slice(0, 3)];
    return mo ? ymd(fullYear(m[3]!), mo, Number(m[1])) : null;
  }
  m = /^(\d{1,2})[-/.](\d{1,2})[-/.](\d{4}|\d{2})(?!\d)/.exec(t);
  if (!m) return null;
  const a = Number(m[1]);
  const b = Number(m[2]);
  const y = fullYear(m[3]!);
  return fmt === "mdy" || (fmt !== "dmy" && a <= 12 && b > 12) ? ymd(y, a, b) : ymd(y, b, a);
}

/** A statement amount → signed cents, through tryParseMoney. `,`/`.` names the decimal
 *  separator (the other one is thousands); `auto` leaves it to parseMoney's rules. Reads a
 *  trailing minus ("12,40-"), brackets ("(12,40)"), "EUR" and "€". */
export function parseAmountWith(raw: string, decimal: Decimal | null = "auto"): number | null {
  let t = raw.replace(/[\s  ]/g, "").replace(/eur|€/gi, "").replace(/[−–]/g, "-");
  if (!t) return null;
  let neg = false;
  if (/^\(.+\)$/.test(t)) [neg, t] = [true, t.slice(1, -1)];
  if (/^[^-].*-$/.test(t)) [neg, t] = [true, t.slice(0, -1)];
  if (decimal === "," || decimal === ".") {
    t = decimal === "," ? t.replace(/\./g, "").replace(",", ".") : t.replace(/,/g, "");
    if (/\.\d{3,}$/.test(t) || (t.match(/\./g)?.length ?? 0) > 1) return null;
  }
  const v = tryParseMoney(t);
  return v == null ? null : neg ? -Math.abs(v) : v;
}

/** The decimal separator most amounts in a column use. */
export function guessDecimal(values: string[]): Decimal {
  let comma = 0;
  let dot = 0;
  for (const v of values) {
    if (/\d,\d{1,2}\)?-?$/.test(v.trim())) comma++;
    else if (/\d\.\d{1,2}\)?-?$/.test(v.trim())) dot++;
  }
  return comma > dot ? "," : dot > comma ? "." : "auto";
}

/** dmy or mdy when a date column proves it (a part over 12), else auto (day first). */
export function guessDateFormat(values: string[]): DateFormat {
  for (const v of values) {
    const m = /^(\d{1,2})[-/.](\d{1,2})[-/.]\d{2,4}/.exec(v.trim());
    if (m && Number(m[1]) > 12) return "dmy";
    if (m && Number(m[2]) > 12) return "mdy";
  }
  return "auto";
}

// ── rows → staged lines ─────────────────────────────────────────────────────

export type Mapped = { lines: StagedLine[]; skipped: Skipped[]; header: string[]; headerRow: number; columns: ImportColumns; decimal: Decimal; dateFormat: DateFormat; signMode: SignMode };

/** Applies a mapping to a table. A row without a date, a description or an amount is skipped
 *  with the reason (a bank's footer lands here too). */
export function mapRows(t: Table, m: Mapping = {}): Mapped | string {
  const headerRow = m.skipRows ?? findHeader(t.rows);
  const header = t.rows[headerRow] ?? [];
  const columns = m.columns ?? guessColumns(header);
  if (!columns) return `couldn't find the date, description and amount columns in "${clip(header.join(" | "), 120)}": map them in the import wizard`;
  const di = colOf(columns.date, header);
  const si = colOf(columns.description, header);
  const ai = colOf(columns.amount, header);
  const dbi = colOf(columns.debit, header);
  const cri = colOf(columns.credit, header);
  const bi = colOf(columns.balance, header);
  if (di < 0) return `the date column "${columns.date}" isn't in this file`;
  if (si < 0) return `the description column "${columns.description}" isn't in this file`;
  const signMode: SignMode = m.signMode ?? (ai >= 0 ? "signed" : "debit_credit");
  if (signMode === "signed" && ai < 0) return "map the amount column (or switch to debit and credit columns)";
  if (signMode === "debit_credit" && dbi < 0 && cri < 0) return "map the debit and credit columns (or switch to one signed amount)";
  const body = t.rows.slice(headerRow + 1);
  const amountCells = body.slice(0, 200).flatMap((r) => [ai, dbi, cri].filter((i) => i >= 0).map((i) => r[i] ?? ""));
  const decimal: Decimal = t.format === "xlsx" ? "auto" : (m.decimal ?? guessDecimal(amountCells));
  const dateFormat: DateFormat = m.dateFormat ?? guessDateFormat(body.slice(0, 200).map((r) => r[di] ?? ""));
  const used = new Set([di, si, ai, dbi, cri, bi]);
  const keep = header.map((h, i) => ({ h: h || `column ${i + 1}`, i })).filter((c) => !used.has(c.i) && !sensitiveColumn(c.h));
  const lines: StagedLine[] = [];
  const skipped: Skipped[] = [];
  for (const [k, r] of body.entries()) {
    const n = k + 1;
    const text = clip(maskNumbers(r.filter((c, i) => c && !sensitiveColumn(header[i] ?? "")).join(" · ")));
    const dateRaw = r[di] ?? "";
    const date = parseDateWith(dateRaw, dateFormat);
    if (!date) {
      skipped.push({ row: n, reason: dateRaw ? `"${clip(dateRaw, 24)}" isn't a date` : "no date", text });
      continue;
    }
    const payee = maskNumbers(squash(r[si] ?? ""));
    if (!payee) {
      skipped.push({ row: n, reason: "no description", text });
      continue;
    }
    let cents: number | null;
    if (signMode === "signed") cents = parseAmountWith(r[ai] ?? "", decimal);
    else {
      const d = dbi >= 0 && r[dbi] ? parseAmountWith(r[dbi]!, decimal) : 0;
      const c = cri >= 0 && r[cri] ? parseAmountWith(r[cri]!, decimal) : 0;
      cents = d == null || c == null || (!(dbi >= 0 && r[dbi]) && !(cri >= 0 && r[cri])) ? null : Math.abs(c) - Math.abs(d);
    }
    if (cents == null) {
      skipped.push({ row: n, reason: "no readable amount", text });
      continue;
    }
    if (cents === 0) {
      skipped.push({ row: n, reason: "the amount is zero", text });
      continue;
    }
    const balanceCents = bi >= 0 ? parseAmountWith(r[bi] ?? "", decimal) : null;
    const raw = Object.fromEntries(keep.filter((c) => r[c.i]).slice(0, 12).map((c) => [c.h, clip(maskNumbers(r[c.i]!), 200)]));
    lines.push({ date, payee, amountCents: cents, balanceCents, raw });
  }
  return { lines, skipped, header, headerRow, columns, decimal, dateFormat, signMode };
}

/** The k-th identical line of one day (same date, amount and payee) gets " (k)", so two
 *  coffees at the same price are two lines, and re-importing the file still adds nothing. */
export function numberRepeats(lines: StagedLine[]): StagedLine[] {
  const seen = new Map<string, number>();
  return lines.map((l) => {
    const key = `${l.date}|${l.amountCents}|${fold(l.payee)}`;
    const n = (seen.get(key) ?? 0) + 1;
    seen.set(key, n);
    return n > 1 ? { ...l, payee: `${l.payee} (${n})` } : l;
  });
}

// ── profiles (import_profile) ───────────────────────────────────────────────

export type ProfileRow = typeof importProfile.$inferSelect;

export const mappingOf = (p: ProfileRow): Mapping => ({ format: p.format, delimiter: p.delimiter, encoding: (p.encoding as Encoding | null) ?? null, skipRows: p.skipRows, dateFormat: (p.dateFormat as DateFormat | null) ?? "auto", decimal: (p.decimal as Decimal | null) ?? "auto", signMode: p.signMode, columns: p.columns });

/** The newest profile saved for a wallet. */
export async function profileForWallet(db: Dbx, walletId: number): Promise<ProfileRow | null> {
  const rows = await db.select().from(importProfile).where(eq(importProfile.walletId, walletId));
  return rows.sort((a, b) => b.id - a.id)[0] ?? null;
}

export type ProfileInput = { name: string; walletId: number | null; mapping: Mapping & { format: FileFormat; columns: ImportColumns } };

/** Saves a mapping as a profile (same name and wallet = an update). Not money, so it is not a
 *  ledger write; it is logged like one. */
export async function saveProfile(db: Dbx, a: Actor, x: ProfileInput, o: WriteOpts = {}): Promise<Result<{ id: number }>> {
  const name = squash(x.name);
  if (!name) return fail("give the profile a name", "name");
  const m = x.mapping;
  if (!m.columns?.date || !m.columns.description || (m.columns.amount == null && m.columns.debit == null && m.columns.credit == null)) return fail("map the date, description and amount columns first", "columns");
  const [w] = x.walletId ? await db.select({ id: wallet.id, name: wallet.name }).from(wallet).where(eq(wallet.id, x.walletId)) : [];
  if (x.walletId && !w) return fail(`no wallet ${x.walletId}`, "wallet");
  const vals = { name, walletId: x.walletId, format: m.format, delimiter: m.format === "csv" ? (m.delimiter ?? null) : null, encoding: m.format === "xlsx" ? null : (m.encoding ?? null), skipRows: Math.max(0, m.skipRows ?? 0), dateFormat: m.dateFormat ?? "auto", decimal: m.decimal ?? "auto", columns: m.columns, signMode: m.signMode ?? (m.columns.amount != null ? "signed" : "debit_credit") };
  const same = (await db.select().from(importProfile).where(x.walletId ? eq(importProfile.walletId, x.walletId) : undefined)).find((p) => fold(p.name) === fold(name) && (p.walletId ?? null) === (x.walletId ?? null));
  let id: number;
  if (same) {
    await db.update(importProfile).set(vals).where(eq(importProfile.id, same.id));
    id = same.id;
  } else id = (await db.insert(importProfile).values(vals).returning({ id: importProfile.id }))[0]!.id;
  await record(db, a, o.batchId ?? null, { action: same ? "updated" : "created", entity: "import", entityId: id, summary: `${same ? "Updated" : "Saved"} the import profile "${name}"${w ? ` for ${w.name}` : ""}` });
  return { ok: true, id };
}
