import { SECTOR_LABELS } from "@bt/schema";
import { fmtCents, fmtDayYear } from "@/lib/format";

// Yearly parameters in words (SPEC §6.1): one line per value for the parameters list, and a
// fuller tooltip for the structured ones. Units follow DEFAULT_PARAMS: keys ending `_eur` are
// euros (sub-cent allowed), `capCents`/`upTo` and the mínimo are cents, rates are percents.

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const dm = (iso: string) => `${Number(iso.slice(8, 10))} ${MONTHS[Number(iso.slice(5, 7)) - 1] ?? "?"}`;
const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : null);
const euros = (v: number) => `€${v.toLocaleString("en-GB", { minimumFractionDigits: 2, maximumFractionDigits: 3 })}`;
const label = (k: string) => SECTOR_LABELS[k as keyof typeof SECTOR_LABELS] ?? k;

type Bracket = { upTo: number | null; rate: number };

/** "€537.13", "9 brackets, 12.5% to 48%", "100/75/…/25% · cap 55 × IAS", … */
export function paramText(key: string, v: unknown): string {
  if (v == null) return "not set";
  const n = num(v);
  if (key.endsWith("_eur") && n != null) return euros(n);
  if (key === "minimo_existencia" && n != null) return fmtCents(n, { whole: true });
  if (key === "capital_rate" && n != null) return `${n}%`;
  if (key === "cat_a_specific_ias" && n != null) return `${n} × IAS`;
  if (key === "brackets" && Array.isArray(v) && v.length) {
    const b = v as Bracket[];
    return `${b.length} brackets, ${b[0]!.rate}% to ${b[b.length - 1]!.rate}%`;
  }
  if (key === "irs_jovem" && isObj(v) && Array.isArray(v.schedule)) return `${(v.schedule as number[]).join("/")}% · cap ${v.capIas} × IAS`;
  if (key === "deductions" && isObj(v)) return Object.keys(v).map(label).join(", ");
  if (key === "vat_refund" && isObj(v) && isObj(v.shares)) return `${Object.keys(v.shares).length} sectors, one ${fmtCents(num(v.capCents) ?? 0, { whole: true })} cap`;
  if (key === "irs_calendar" && isObj(v)) {
    const c = v as Record<string, string>;
    return [c.efaturaBy && `e-fatura by ${dm(c.efaturaBy)}`, c.checkFrom && c.checkTo && `check ${dm(c.checkFrom)}–${dm(c.checkTo)}`, c.fileFrom && c.fileTo && `file ${dm(c.fileFrom)}–${fmtDayYear(c.fileTo)}`].filter(Boolean).join(" · ");
  }
  if (key === "vat_usual_rates" && isObj(v)) return Object.entries(v).map(([k, p]) => `${label(k).replace(" (VAT)", "")} ${p}%`).join(" · ");
  if (key === "long_holding_exclusion" && isObj(v) && Array.isArray(v.tiers)) return (v.tiers as { minDays: number; pct: number }[]).map((t) => `${t.pct}% after ${t.minDays} days`).join(" · ");
  if (n != null) return String(n);
  const s = JSON.stringify(v);
  return s.length > 80 ? `${s.slice(0, 79)}…` : s;
}

/** The full detail of a structured value (brackets, caps, shares), for a data-tip. */
export function paramTip(key: string, v: unknown): string | undefined {
  if (key === "brackets" && Array.isArray(v)) return (v as Bracket[]).map((b) => (b.upTo == null ? `above: ${b.rate}%` : `up to ${fmtCents(b.upTo, { whole: true })}: ${b.rate}%`)).join(" · ");
  if (key === "deductions" && isObj(v)) return Object.entries(v as Record<string, { rate: number; capCents: number }>).map(([k, d]) => `${label(k)} ${d.rate}% up to ${fmtCents(d.capCents, { whole: true })}`).join(" · ");
  if (key === "vat_refund" && isObj(v) && isObj(v.shares)) return Object.entries(v.shares as Record<string, number>).map(([k, p]) => `${label(k).replace(" (VAT)", "")} ${p}%`).join(" · ");
  return undefined;
}

/** The value as the edit form shows it: a plain number, or pretty JSON. */
export function paramInput(v: unknown): string {
  if (v == null) return "";
  return typeof v === "number" ? String(v) : JSON.stringify(v, null, 2);
}
