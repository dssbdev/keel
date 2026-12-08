"use client";

import Link from "next/link";
import { useState, useTransition } from "react";
import type { ImportColumns } from "@bt/db/schema";
import type { Inspection } from "@bt/db/import/parse";
import type { Mapping } from "@bt/db/import/wizard";
import { actionInspect, actionWizardStage } from "@/app/imports/wizard/actions";
import { MerchantMark } from "@/components/avatar";
import { Checkbox, FilePicker, Select } from "@/components/fields";
import { IconCheck, IconInfo, IconUpload } from "@/components/icons";
import { Callout, Card, CardHeader, Money, Note, Pill, TD, TH } from "@/components/ui";
import { fmtDate, plural } from "@/lib/format";
import { cn } from "@/lib/utils";
import { merchantOf } from "@/components/imports/options";

// The import wizard (SPEC §4.3) for a bank Keel doesn't know yet. Pick the file and the wallet; the server reads it, detects what it can (encoding,
// delimiter, the header row, the columns, the decimal comma) and previews the lines. Change
// any setting and the preview follows. Save the mapping as the wallet's profile and stage:
// later uploads of the same bank need no mapping.

const LABEL = "mb-1.5 block text-[12.5px] text-muted-foreground";
const ENC_LABEL: Record<string, string> = { "utf-8": "UTF-8", "windows-1252": "Windows-1252 (Latin)", "utf-16le": "UTF-16 LE", "utf-16be": "UTF-16 BE" };
const DELIM_LABEL: Record<string, string> = { ";": "Semicolon ;", ",": "Comma ,", "\t": "Tab", "|": "Pipe |" };
const FORMAT_LABEL: Record<string, string> = { csv: "CSV text", html: "HTML table (a .xls that is a web page)", xlsx: "Excel .xlsx (first sheet)" };
const DATE_OPTIONS = [{ value: "auto", label: "Detect (day first)" }, { value: "dmy", label: "Day / month / year" }, { value: "mdy", label: "Month / day / year" }, { value: "ymd", label: "Year-month-day" }];
const DECIMAL_OPTIONS = [{ value: "auto", label: "Detect" }, { value: ",", label: "Comma (1.234,56)" }, { value: ".", label: "Point (1,234.56)" }];
const SIGN_OPTIONS = [{ value: "signed", label: "One signed column" }, { value: "debit_credit", label: "Debit and credit columns" }];
const FLAG: Record<string, { label: string; tone: "gray" | "amber" }> = { imported: { label: "already imported", tone: "gray" }, repeat: { label: "repeat in the file", tone: "gray" }, likely: { label: "possible duplicate", tone: "amber" } };
type ColKey = keyof ImportColumns;

export function ImportWizard({ wallets, categories, defaultWallet }: { wallets: { id: number; name: string }[]; categories: { id: number; name: string }[]; defaultWallet: number | null }) {
  const [file, setFile] = useState<File | null>(null);
  const [walletId, setWalletId] = useState<number | null>(defaultWallet);
  const [insp, setInsp] = useState<Inspection | null>(null);
  const [mapping, setMapping] = useState<Mapping>({});
  const [error, setError] = useState<string | null>(null);
  const [name, setName] = useState("");
  const [save, setSave] = useState(true);
  const [pending, start] = useTransition();
  const catName = new Map(categories.map((c) => [c.id, c.name]));
  const walletName = wallets.find((w) => w.id === walletId)?.name ?? "";

  const form = (f: File, w: number, m: Mapping | null) => {
    const fd = new FormData();
    fd.set("file", f);
    fd.set("wallet", String(w));
    if (m) fd.set("mapping", JSON.stringify(m));
    return fd;
  };
  const inspect = (f: File | null, w: number | null, m: Mapping | null) => {
    if (!f || !w) return;
    if (f.size > 7_500_000) return setError("The file is over 7 MB: export a shorter period.");
    start(async () => {
      const r = await actionInspect(form(f, w, m));
      if (!r.ok) {
        setInsp(null);
        return setError(r.error);
      }
      setError(null);
      setInsp(r.inspection);
      setMapping(r.inspection.mapping);
      setName((n) => n || r.inspection.saved?.name || `${wallets.find((x) => x.id === w)?.name ?? "Bank"} statement`);
    });
  };
  /** A setting changed: re-read with it. Reading the file differently (encoding, delimiter,
   *  header row) re-detects the columns. */
  const change = (patch: Mapping, redetect = false) => {
    const next = { ...mapping, ...patch, ...(redetect ? { columns: null, decimal: null, dateFormat: null, signMode: null } : {}) };
    setMapping(next);
    inspect(file, walletId, next);
  };

  const header = insp?.header ?? [];
  const usable = header.map((h, i) => ({ i, label: h ? `${h}` : `Column ${i + 1}` })).filter((c) => !insp?.hidden.includes(c.i));
  const idxOf = (ref: number | string | null | undefined) => (ref == null || ref === "" ? -1 : typeof ref === "number" ? ref : header.findIndex((h) => h.trim().toLowerCase() === String(ref).trim().toLowerCase()));
  const refOf = (i: number) => (i < 0 ? undefined : header[i] && header.filter((h) => h === header[i]).length === 1 ? header[i]! : i);
  const cols = mapping.columns ?? null;
  const setCol = (k: ColKey, i: number) => {
    const base: Partial<ImportColumns> = { ...(cols ?? {}) };
    const ref = refOf(i);
    if (ref === undefined) delete base[k];
    else base[k] = ref;
    if (base.date === undefined || base.description === undefined) return setMapping({ ...mapping, columns: (base as ImportColumns) ?? null });
    change({ columns: base as ImportColumns });
  };
  const signed = (mapping.signMode ?? (cols?.amount != null ? "signed" : "debit_credit")) === "signed";
  const res = insp?.result;
  const ok = res && !("error" in res) ? res : null;

  const stage = () => {
    if (!file || !walletId) return;
    start(async () => {
      const fd = form(file, walletId, mapping);
      fd.set("name", name);
      if (save) fd.set("save", "on");
      const r = await actionWizardStage(fd);
      if (r && !r.ok) setError(r.error);
    });
  };

  const columnOptions = usable.map((c) => ({ value: String(c.i), label: c.label }));
  const colSelect = (k: ColKey, label: string, optional = false) => (
    <div className="min-w-0">
      <label className={LABEL}>{label}</label>
      <Select aria-label={label} value={String(idxOf(cols?.[k]))} onChange={(v) => setCol(k, Number(v))} options={optional ? [{ value: "-1", label: "None" }, ...columnOptions] : columnOptions} placeholder="Pick a column" className="w-full" />
    </div>
  );

  return (
    <div className="space-y-5">
      <Card className="p-5">
        <CardHeader icon={<IconUpload />} title="The file" hint={insp ? `${FORMAT_LABEL[insp.format]}${insp.encoding ? ` · ${ENC_LABEL[insp.encoding]}` : ""}` : null} />
        <div className="mt-4 grid grid-cols-[minmax(0,1fr)] gap-3 sm:grid-cols-[minmax(0,1fr)_14rem]">
          <div className="min-w-0">
            <label htmlFor="wz-file" className={LABEL}>
              Statement file
            </label>
            <FilePicker
              id="wz-file"
              accept=".csv,.txt,.tsv,.xls,.xlsx,.htm,.html"
              hint="CSV, Excel or HTML, up to 7 MB"
              onChange={(f) => {
                setFile(f);
                setMapping({});
                setInsp(null);
                inspect(f, walletId, null);
              }}
            />
          </div>
          <div className="min-w-0">
            <label htmlFor="wz-wallet" className={LABEL}>
              Wallet
            </label>
            <Select
              id="wz-wallet"
              value={walletId ? String(walletId) : ""}
              onChange={(v) => {
                const w = Number(v) || null;
                setWalletId(w);
                inspect(file, w, mapping.columns ? mapping : null);
              }}
              options={wallets.map((w) => ({ value: String(w.id), label: w.name }))}
              placeholder="Pick a wallet"
              className="w-full"
            />
          </div>
        </div>
        {pending && <p className="mt-3 text-[12.5px] text-muted-foreground">Reading the file…</p>}
        {error && <p className="mt-3 text-[12.5px] leading-[18px] text-tone-red">{error}</p>}
        {insp?.revolut && (
          <Callout tone="blue" icon={<IconInfo />} className="mt-4" title="This is a Revolut statement.">
            Upload it on{" "}
            <Link href="/imports" className="underline underline-offset-2">
              Imports
            </Link>{" "}
            with the Revolut profile: it keeps completed rows only and books fees as their own lines, which a generic mapping doesn&apos;t.
          </Callout>
        )}
        {insp?.saved && !insp.revolut && <Note className="mt-3">{walletName} already has the profile &ldquo;{insp.saved.name}&rdquo;; saving under the same name updates it.</Note>}
      </Card>

      {insp && (
        <Card className="p-5">
          <CardHeader title="How to read it" hint={`header on row ${(mapping.skipRows ?? insp.headerRow) + 1}`} />
          <div className="mt-4 grid grid-cols-2 gap-3 sm:grid-cols-3">
            {insp.format !== "xlsx" && (
              <div className="min-w-0">
                <label className={LABEL}>Encoding</label>
                <Select aria-label="Encoding" value={mapping.encoding ?? insp.encoding ?? "utf-8"} onChange={(v) => change({ encoding: v as Mapping["encoding"] }, true)} options={Object.entries(ENC_LABEL).map(([value, label]) => ({ value, label }))} className="w-full" />
              </div>
            )}
            {insp.format === "csv" && (
              <div className="min-w-0">
                <label className={LABEL}>Delimiter</label>
                <Select aria-label="Delimiter" value={mapping.delimiter ?? insp.delimiter ?? ";"} onChange={(v) => change({ delimiter: v, skipRows: null }, true)} options={Object.entries(DELIM_LABEL).map(([value, label]) => ({ value, label }))} className="w-full" />
              </div>
            )}
            <div className="min-w-0">
              <label className={LABEL}>Header row</label>
              <Select aria-label="Header row" value={String(mapping.skipRows ?? insp.headerRow)} onChange={(v) => change({ skipRows: Number(v) }, true)} options={insp.rows.map((r, i) => ({ value: String(i), label: `Row ${i + 1}: ${r.filter(Boolean).slice(0, 3).join(", ").slice(0, 40)}` }))} className="w-full" />
            </div>
            <div className="min-w-0">
              <label className={LABEL}>Dates</label>
              <Select aria-label="Dates" value={mapping.dateFormat ?? "auto"} onChange={(v) => change({ dateFormat: v as Mapping["dateFormat"] })} options={DATE_OPTIONS} className="w-full" />
            </div>
            {insp.format !== "xlsx" && (
              <div className="min-w-0">
                <label className={LABEL}>Decimals</label>
                <Select aria-label="Decimals" value={mapping.decimal ?? "auto"} onChange={(v) => change({ decimal: v as Mapping["decimal"] })} options={DECIMAL_OPTIONS} className="w-full" />
              </div>
            )}
            <div className="min-w-0">
              <label className={LABEL}>Amounts</label>
              <Select aria-label="Amounts" value={signed ? "signed" : "debit_credit"} onChange={(v) => change({ signMode: v as Mapping["signMode"], columns: cols ? { date: cols.date, description: cols.description, ...(cols.balance != null ? { balance: cols.balance } : {}) } : null })} options={SIGN_OPTIONS} className="w-full" />
            </div>
          </div>
          <div className="mt-4 grid grid-cols-2 gap-3 border-t pt-4 sm:grid-cols-3">
            {colSelect("date", "Date")}
            {colSelect("description", "Description")}
            {signed ? colSelect("amount", "Amount (signed)") : colSelect("debit", "Debit (money out)")}
            {!signed && colSelect("credit", "Credit (money in)")}
            {colSelect("balance", "Balance after", true)}
          </div>
          {insp.hidden.length > 0 && <Note className="mt-3">{plural(insp.hidden.length, "column")} with account or card numbers ({insp.hidden.map((i) => header[i]).join(", ")}) {insp.hidden.length === 1 ? "is" : "are"} never read or stored.</Note>}
        </Card>
      )}

      {insp && (
        <Card className="overflow-hidden">
          <CardHeader className="px-5 pb-3 pt-5" title="The file as read" hint={`first ${plural(insp.rows.length, "row")}`} />
          <div className="overflow-x-auto">
            <table className="w-full border-collapse text-[12.5px]">
              <tbody>
                {insp.rows.map((r, i) => {
                  const isHeader = i === (mapping.skipRows ?? insp.headerRow);
                  return (
                    <tr key={i} className={cn("border-t", isHeader && "bg-muted/60", i < (mapping.skipRows ?? insp.headerRow) && "text-muted-foreground/60")}>
                      <td className="w-10 px-3 py-1.5 pl-5 text-right tabular-nums text-muted-foreground">{i + 1}</td>
                      {r.map((c, j) => (
                        <td key={j} className={cn("max-w-56 truncate whitespace-nowrap px-3 py-1.5", isHeader && "font-medium", insp.hidden.includes(j) && "text-muted-foreground/60")}>
                          {c}
                        </td>
                      ))}
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </Card>
      )}

      {res && (
        <Card className="overflow-hidden">
          <CardHeader className="px-5 pb-3 pt-5" icon={<IconCheck />} title="What would be staged" count={ok ? ok.total : null} />
          {!ok ? (
            <Callout tone="red" className="mx-5 mb-5">
              {"error" in res ? res.error.charAt(0).toUpperCase() + res.error.slice(1) : null}
            </Callout>
          ) : (
            <>
              <div className="overflow-x-auto">
                <table className="w-full min-w-[640px] border-collapse text-sm">
                  <thead>
                    <tr>
                      <th className={TH}>Date</th>
                      <th className={TH}>Description</th>
                      <th className={cn(TH, "text-right")}>Amount</th>
                      <th className={TH}>Learned category</th>
                      <th className={TH}>Duplicate</th>
                    </tr>
                  </thead>
                  <tbody>
                    {ok.lines.map((l, i) => (
                      <tr key={i} className="border-t">
                        <td className={cn(TD, "whitespace-nowrap text-[13px] tabular-nums")}>{fmtDate(l.date)}</td>
                        <td className={cn(TD, "max-w-72")}>
                          <span className="flex min-w-0 items-center gap-3">
                            <MerchantMark name={merchantOf(l.payee)} size="xs" />
                            <span className="truncate">{l.payee}</span>
                          </span>
                        </td>
                        <td className={cn(TD, "text-right")}>
                          <Money cents={l.amountCents} sign={l.amountCents > 0} tone={l.amountCents > 0 ? "green" : undefined} />
                        </td>
                        <td className={cn(TD, "text-[13px]")}>{l.categoryId ? catName.get(l.categoryId) : <span className="text-muted-foreground/60">—</span>}</td>
                        <td className={TD}>{l.flag ? <Pill tone={FLAG[l.flag]!.tone}>{FLAG[l.flag]!.label}</Pill> : null}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              <Note className="border-t px-5 py-3">
                {plural(ok.total, "line")} read
                {ok.total > ok.lines.length ? ` (the first ${ok.lines.length} shown)` : ""}: {ok.fresh} would be staged
                {ok.imported ? `, ${ok.imported} already imported` : ""}
                {ok.repeats ? `, ${ok.repeats} repeated inside the file` : ""}
                {ok.likely ? `; ${plural(ok.likely, "looks", "look")} like ${ok.likely === 1 ? "a transaction" : "transactions"} already in the ledger and will be flagged` : ""}.
                {ok.skippedCount ? ` ${plural(ok.skippedCount, "row")} skipped: ${ok.skipped.slice(0, 3).map((s) => `row ${s.row}, ${s.reason}`).join("; ")}${ok.skippedCount > 3 ? "; …" : ""}.` : ""}
              </Note>
              <div className="flex flex-wrap items-end gap-3 border-t px-5 py-4">
                <Checkbox checked={save} onChange={setSave} className="h-8">
                  Save as {walletName}&apos;s profile
                </Checkbox>
                {save && <input aria-label="Profile name" value={name} onChange={(e) => setName(e.target.value)} placeholder="Profile name" className="ui-input h-8 w-56" />}
                <button type="button" className="ui-btn-brand ml-auto" disabled={pending || !ok.fresh} onClick={stage}>
                  Stage {plural(ok.fresh, "line")} for review
                </button>
              </div>
            </>
          )}
        </Card>
      )}
    </div>
  );
}
