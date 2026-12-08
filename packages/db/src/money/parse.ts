// Money in and out of text (SPEC §3.1). Amounts are signed integer cents everywhere; this
// file is the only place a typed amount becomes cents.

export class MoneyError extends Error {
  override name = "MoneyError";
}

/** Round half away from zero (1.5 → 2, −1.5 → −2). Never returns −0. */
export function roundHalfAway(x: number): number {
  const r = Math.sign(x) * Math.round(Math.abs(x));
  return r === 0 ? 0 : r;
}

/** Drops binary float noise (219.55499999999998 → 219.555) so a true half still rounds away. */
export function cleanFloat(x: number): number {
  return x === 0 ? 0 : Number(x.toPrecision(13));
}

/** Euros (possibly with sub-cent precision, e.g. 10.455 × 21) → integer cents. */
export function toCents(euros: number): number {
  if (!Number.isFinite(euros)) throw new MoneyError(`${euros} is not an amount.`);
  return roundHalfAway(cleanFloat(euros * 100));
}

const DASHES = /[−‒–﹣－]/g;
const SPACES = /[    ]/g;

function grouped(intPart: string, sep: string): boolean {
  const s = sep === "." ? "\\." : sep;
  return new RegExp(`^\\d{1,3}(?:${s}\\d{3})*$`).test(intPart);
}

function count(s: string, ch: string): number {
  return s.split(ch).length - 1;
}

function fromNumber(n: number): number {
  if (!Number.isFinite(n)) throw new MoneyError(`${n} is not an amount.`);
  const c = n * 100;
  const r = Math.round(c);
  // float-tolerant: 0.1 + 0.2 passes, 1.234 does not
  if (Math.abs(c - r) > Math.max(1e-6, Math.abs(c) * 1e-13)) throw new MoneyError(`${n} has more than two decimals.`);
  if (!Number.isSafeInteger(r)) throw new MoneyError(`${n} is too large to be an amount.`);
  return r === 0 ? 0 : r;
}

/**
 * Parses a typed amount into integer cents. Accepts `12,40`, `12.40`, `1.234,56`, `1,234.56`,
 * `€12`, `12 €`, `-3,5`, `−3,50` (true minus) and spaces as thousands. When both separators
 * appear, the last is the decimal one; a lone separator followed by 1–2 digits is decimal,
 * by exactly 3 digits thousands. A number is read as euros. Throws MoneyError.
 */
export function parseMoney(input: string | number): number {
  if (typeof input === "number") return fromNumber(input);
  const raw = String(input);
  const s = raw.replace(DASHES, "-").replace(SPACES, " ").trim();
  if (!s) throw new MoneyError("The amount is empty: type a number such as 12,40.");
  const unreadable = () => new MoneyError(`"${raw}" is not an amount: type a number such as 12,40.`);

  const lead = /^([+-]?)\s*(€|eur)?\s*([+-]?)\s*/i.exec(s);
  if (!lead) throw unreadable();
  if (lead[1] && lead[3]) throw unreadable();
  const negative = (lead[1] || lead[3]) === "-";
  let body = s.slice(lead[0].length);
  const trail = /\s*(€|eur)$/i.exec(body);
  if (trail) {
    if (lead[2]) throw unreadable();
    body = body.slice(0, trail.index);
  }
  if (!/^[\d., ]+$/.test(body) || !/\d/.test(body)) throw unreadable();

  if (body.includes(" ")) {
    if (!/^\d{1,3}(?: \d{3})+(?:[.,]\d*)?$/.test(body)) throw new MoneyError(`"${raw}" has misplaced spaces: group thousands in threes, like 1 234,56.`);
    body = body.replace(/ /g, "");
  }
  if (body[0] === "." || body[0] === ",") body = "0" + body;
  if (body.endsWith(".") || body.endsWith(",")) throw new MoneyError(`"${raw}" ends with a separator: add the decimals or drop it.`);

  const dots = count(body, "."), commas = count(body, ",");
  let intPart = body;
  let decPart = "";
  if (dots && commas) {
    const decSep = body.lastIndexOf(".") > body.lastIndexOf(",") ? "." : ",";
    const thouSep = decSep === "." ? "," : ".";
    if (count(body, decSep) > 1) throw unreadable();
    const i = body.lastIndexOf(decSep);
    intPart = body.slice(0, i);
    decPart = body.slice(i + 1);
    if (!grouped(intPart, thouSep)) throw new MoneyError(`"${raw}" has misplaced thousands separators.`);
    intPart = intPart.split(thouSep).join("");
  } else if (dots || commas) {
    const sep = dots ? "." : ",";
    const parts = body.split(sep);
    if (parts.length > 2) {
      if (!grouped(body, sep)) throw new MoneyError(`"${raw}" has misplaced thousands separators.`);
      intPart = parts.join("");
    } else if (parts[1].length === 3 && /^[1-9]\d{0,2}$/.test(parts[0])) {
      intPart = parts.join("");
    } else {
      intPart = parts[0];
      decPart = parts[1];
    }
  }
  if (decPart.length > 2) throw new MoneyError(`"${raw}" has more than two decimals.`);
  if (intPart.replace(/^0+/, "").length > 13) throw new MoneyError(`"${raw}" is too large to be an amount.`);
  const cents = Number(intPart) * 100 + Number(decPart.padEnd(2, "0"));
  return negative && cents !== 0 ? -cents : cents;
}

/** parseMoney, or null for empty or unreadable input. */
export function tryParseMoney(input: string | number | null | undefined): number | null {
  if (input === null || input === undefined) return null;
  if (typeof input === "string" && input.trim() === "") return null;
  try {
    return parseMoney(input);
  } catch (e) {
    if (e instanceof MoneyError) return null;
    throw e;
  }
}

/** Euros for computed sentences: `€1,234`, `€12.40`, `−€40` (true minus). Cents only when
 *  the amount isn't whole euros. The app formats its own figures with `fmtCents`. */
export function fmtEur(cents: number): string {
  const abs = Math.abs(Math.round(cents));
  const whole = Math.floor(abs / 100);
  const rest = abs % 100;
  const digits = String(whole).replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  const text = rest ? `€${digits}.${String(rest).padStart(2, "0")}` : `€${digits}`;
  return cents < 0 && abs !== 0 ? `−${text}` : text;
}
