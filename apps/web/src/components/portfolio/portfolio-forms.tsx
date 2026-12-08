"use client";

import { useCallback, useEffect, useState, useTransition } from "react";
import { actionRecordDividend, actionRecordTrade, actionRefreshPrices, actionSaveHolding, actionSetPrice } from "@/app/portfolio/actions";
import { Checkbox, DateField, Select } from "@/components/fields";
import { IconCoins, IconPencil, IconPlus, IconPortfolio, IconRepeat, IconTransfer, IconTrendUp } from "@/components/icons";
import { fmtCents } from "@/lib/format";
import { cn } from "@/lib/utils";
import { Field, HINT, Sheet, SheetActions, type ActionResult } from "./sheet";

// The Portfolio's forms (SPEC §8.7): add or edit a holding (with its first trade), record a
// trade, a dividend or a manual price. One sheet is mounted per page; buttons anywhere open it
// through a window event, preset with the holding they sit next to.

export type FormInstrument = { id: number; isin: string; name: string; ticker: string | null; exchange: string | null; currency: string; assetClass: string | null; targetPct: number | null; note: string | null };
export type FormWallet = { id: number; name: string; cashCents: number };
type FormKind = "holding" | "trade" | "dividend" | "price";
type Open = { form: FormKind; instrumentId?: number; side?: "buy" | "sell" };

const OPEN_EVENT = "bt:portfolio-form";
export const openPortfolioForm = (o: Open) => window.dispatchEvent(new CustomEvent<Open>(OPEN_EVENT, { detail: o }));

const ICONS: Record<FormKind, React.ReactNode> = { holding: <IconPortfolio />, trade: <IconTransfer />, dividend: <IconCoins />, price: <IconTrendUp /> };

/** A button that opens one of the forms. `icon` makes it a square icon button (row actions). */
export function PortfolioFormButton({ form, instrumentId, side, label, variant = "secondary", tip }: { form: FormKind; instrumentId?: number; side?: "buy" | "sell"; label: string; variant?: "primary" | "secondary" | "icon"; tip?: string }) {
  const open = () => openPortfolioForm({ form, instrumentId, side });
  if (variant === "icon")
    return (
      <button type="button" onClick={open} aria-label={label} data-tip={tip ?? label} className="ui-icon-btn">
        <IconPencil className="size-4" />
      </button>
    );
  return (
    <button type="button" onClick={open} data-tip={tip} className={variant === "primary" ? "ui-btn-primary" : "ui-btn"}>
      {form === "holding" && !instrumentId && <IconPlus className="size-4" />}
      {label}
    </button>
  );
}

/** "Refresh prices": the same code as `pnpm prices:sync`; says what came back. */
export function RefreshPrices() {
  const [pending, start] = useTransition();
  const [msg, setMsg] = useState<{ text: string; ok: boolean } | null>(null);
  useEffect(() => {
    if (!msg) return;
    const t = setTimeout(() => setMsg(null), 6000);
    return () => clearTimeout(t);
  }, [msg]);
  return (
    <>
      <button type="button" className="ui-btn" disabled={pending} data-tip="Yahoo closes and ECB rates" onClick={() => start(async () => setMsg(toMsg(await actionRefreshPrices())))}>
        <IconRepeat className={cn("size-4", pending && "animate-spin")} />
        {pending ? "Refreshing…" : "Refresh prices"}
      </button>
      {msg && <Toast text={msg.text} tone={msg.ok ? undefined : "red"} />}
    </>
  );
}

const toMsg = (r: ActionResult) => (r.ok ? { text: r.message, ok: true } : { text: r.error, ok: false });

function Toast({ text, tone }: { text: string; tone?: "red" }) {
  return (
    <div role="status" className={cn("overlay-enter fixed bottom-[calc(env(safe-area-inset-bottom,0px)+4.5rem)] left-1/2 z-[95] max-w-[calc(100vw-2rem)] -translate-x-1/2 rounded-[12px] px-3.5 py-2 text-[13px] shadow-pop md:bottom-6", tone === "red" ? "tone-red" : "bg-ink text-ink-foreground")}>
      {text}
    </div>
  );
}

export function PortfolioForms({ instruments, brokers, wallets, today }: { instruments: FormInstrument[]; brokers: FormWallet[]; wallets: FormWallet[]; today: string }) {
  const [open, setOpen] = useState<Open | null>(null);
  const [error, setError] = useState<{ msg: string; field?: string } | null>(null);
  const [toast, setToast] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const [instrumentId, setInstrumentId] = useState<number | null>(null);
  const [side, setSide] = useState<"buy" | "sell">("buy");
  const [withTrade, setWithTrade] = useState(true);
  const [currency, setCurrency] = useState("EUR");

  useEffect(() => {
    const show = (e: Event) => {
      const o = (e as CustomEvent<Open>).detail;
      const first = o.instrumentId ?? instruments[0]?.id ?? null;
      setOpen(o);
      setError(null);
      setInstrumentId(first);
      setSide(o.side ?? "buy");
      setWithTrade(true);
      setCurrency(instruments.find((i) => i.id === o.instrumentId)?.currency ?? "EUR");
    };
    window.addEventListener(OPEN_EVENT, show);
    return () => window.removeEventListener(OPEN_EVENT, show);
  }, [instruments]);

  useEffect(() => {
    if (!toast) return;
    const t = setTimeout(() => setToast(null), 4000);
    return () => clearTimeout(t);
  }, [toast]);

  const close = useCallback(() => setOpen(null), []);
  const fieldError = (f: string) => (error?.field === f ? error.msg : null);

  if (!open) return toast ? <Toast text={toast} /> : null;

  const editing = open.form === "holding" && open.instrumentId ? instruments.find((i) => i.id === open.instrumentId) : undefined;
  const picked = instruments.find((i) => i.id === instrumentId);
  const run = (action: (f: FormData) => Promise<ActionResult>) => (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const data = new FormData(e.currentTarget);
    setError(null);
    start(async () => {
      const r = await action(data);
      if (!r.ok) return setError({ msg: r.error, field: r.field });
      setOpen(null);
      setToast(r.message);
    });
  };
  const generalError = error && !["isin", "name", "currency", "targetPct", "date", "quantity", "price", "fees", "fx", "broker", "instrument", "wallet", "gross", "withheld", "close"].includes(error.field ?? "") ? <p className="text-[12.5px] text-tone-red">{error.msg}</p> : null;

  const instrumentSelect = (
    <Field label="Holding" htmlFor="pf-instrument" error={fieldError("instrument")}>
      <Select
        id="pf-instrument"
        name="instrumentId"
        value={instrumentId ? String(instrumentId) : ""}
        onChange={(v) => {
          const id = Number(v) || null;
          setInstrumentId(id);
          setCurrency(instruments.find((i) => i.id === id)?.currency ?? "EUR");
        }}
        options={instruments.map((i) => ({ value: String(i.id), label: i.name, meta: i.ticker ?? undefined }))}
        className="w-full"
      />
    </Field>
  );

  const titles: Record<FormKind, string> = { holding: editing ? `Edit ${editing.name}` : "Add a holding", trade: "Record a trade", dividend: "Record a dividend", price: "Set a price" };

  return (
    <Sheet title={titles[open.form]} icon={ICONS[open.form]} onClose={close}>
      {open.form === "holding" && (
        <form onSubmit={run(actionSaveHolding)} className="space-y-3">
          <div className="grid grid-cols-[minmax(0,1fr)] gap-3 sm:grid-cols-2">
            <Field label="ISIN" htmlFor="pf-isin" error={fieldError("isin")} hint={editing ? "The ISIN identifies the holding: it can't change." : undefined}>
              <input id="pf-isin" name="isin" required autoFocus={!editing} readOnly={!!editing} defaultValue={editing?.isin} placeholder="IE00BK5BQT80" autoComplete="off" className="ui-input h-8 tabular-nums" />
            </Field>
            <Field label="Name" htmlFor="pf-name" error={fieldError("name")}>
              <input id="pf-name" name="name" required defaultValue={editing?.name} autoComplete="off" className="ui-input h-8" />
            </Field>
            <Field label="Yahoo symbol" htmlFor="pf-symbol" hint="Daily prices come from it. Empty: you set prices by hand.">
              <input id="pf-symbol" name="yahooSymbol" defaultValue={editing?.ticker ?? ""} placeholder="VWCE.DE" autoComplete="off" className="ui-input h-8" />
            </Field>
            <Field label="Currency it trades in" htmlFor="pf-currency" error={fieldError("currency")}>
              <input id="pf-currency" name="currency" value={currency} onChange={(e) => setCurrency(e.target.value.toUpperCase().slice(0, 3))} maxLength={3} autoComplete="off" className="ui-input h-8" />
            </Field>
            <Field label="Exchange" htmlFor="pf-exchange">
              <input id="pf-exchange" name="exchange" defaultValue={editing?.exchange ?? ""} placeholder="XETRA" autoComplete="off" className="ui-input h-8" />
            </Field>
            <Field label="Asset class" htmlFor="pf-class">
              <input id="pf-class" name="assetClass" defaultValue={editing?.assetClass ?? ""} placeholder="ETF" autoComplete="off" className="ui-input h-8" />
            </Field>
            <Field label="Target share (%)" htmlFor="pf-target" error={fieldError("targetPct")} hint="Optional. Allocation against target appears once one is set.">
              <input id="pf-target" name="targetPct" inputMode="decimal" defaultValue={editing?.targetPct ?? ""} autoComplete="off" className="ui-input h-8 tabular-nums" />
            </Field>
            <Field label="Note" htmlFor="pf-inote">
              <input id="pf-inote" name="instrumentNote" defaultValue={editing?.note ?? ""} autoComplete="off" className="ui-input h-8" />
            </Field>
          </div>
          {!editing && (
            <>
              <Checkbox checked={withTrade} onChange={setWithTrade} className="pt-1">
                Record the first purchase now
              </Checkbox>
              {withTrade && (
                <>
                  <input type="hidden" name="withTrade" value="1" />
                  <input type="hidden" name="side" value="buy" />
                  <TradeFields side="buy" currency={currency || "EUR"} brokers={brokers} wallets={wallets} today={today} fieldError={fieldError} />
                </>
              )}
            </>
          )}
          {generalError}
          <SheetActions pending={pending} label={editing ? "Save" : withTrade ? "Add holding and trade" : "Add holding"} onCancel={close} />
        </form>
      )}

      {open.form === "trade" && (
        <form onSubmit={run(actionRecordTrade)} className="space-y-3">
          {instrumentSelect}
          <div className="ui-seg" role="radiogroup" aria-label="Side">
            {(["buy", "sell"] as const).map((k) => (
              <button key={k} type="button" role="radio" aria-checked={side === k} onClick={() => setSide(k)} className={cn("ui-seg-item", side === k && "ui-seg-active")}>
                {k === "buy" ? "Bought" : "Sold"}
              </button>
            ))}
          </div>
          <input type="hidden" name="side" value={side} />
          <TradeFields side={side} currency={picked?.currency ?? "EUR"} brokers={brokers} wallets={wallets} today={today} fieldError={fieldError} />
          {generalError}
          <SheetActions pending={pending} label={side === "buy" ? "Record purchase" : "Record sale"} onCancel={close} />
        </form>
      )}

      {open.form === "dividend" && (
        <form onSubmit={run(actionRecordDividend)} className="space-y-3">
          {instrumentSelect}
          <div className="grid grid-cols-[minmax(0,1fr)] gap-3 sm:grid-cols-2">
            <Field label="Paid into" htmlFor="pf-dwallet" error={fieldError("wallet")}>
              <Select id="pf-dwallet" name="walletId" defaultValue={String(brokers[0]?.id ?? wallets[0]?.id ?? "")} options={[...brokers, ...wallets].map((w) => ({ value: String(w.id), label: w.name }))} className="w-full" />
            </Field>
            <Field label="Date" htmlFor="pf-ddate" error={fieldError("date")}>
              <DateField id="pf-ddate" name="date" defaultValue={today} max={today} />
            </Field>
            <Field label="Gross (€)" htmlFor="pf-gross" error={fieldError("gross")}>
              <input id="pf-gross" name="gross" inputMode="decimal" required autoComplete="off" className="ui-input h-8 tabular-nums" />
            </Field>
            <Field label="Withheld at source (€)" htmlFor="pf-withheld" error={fieldError("withheld")}>
              <input id="pf-withheld" name="withheld" inputMode="decimal" autoComplete="off" className="ui-input h-8 tabular-nums" />
            </Field>
            <Field label="Country of the payer" htmlFor="pf-country">
              <input id="pf-country" name="country" maxLength={2} placeholder="IE" autoComplete="off" className="ui-input h-8" />
            </Field>
          </div>
          {generalError}
          <SheetActions pending={pending} label="Record dividend" onCancel={close} />
        </form>
      )}

      {open.form === "price" && (
        <form onSubmit={run(actionSetPrice)} className="space-y-3">
          {instrumentSelect}
          <div className="grid grid-cols-2 gap-3">
            <Field label="Date" htmlFor="pf-pdate" error={fieldError("date")}>
              <DateField id="pf-pdate" name="date" defaultValue={today} max={today} />
            </Field>
            <Field label={`Close per unit (${picked?.currency ?? "EUR"})`} htmlFor="pf-close" error={fieldError("close")}>
              <input id="pf-close" name="close" inputMode="decimal" required autoComplete="off" className="ui-input h-8 tabular-nums" />
            </Field>
          </div>
          <p className={HINT}>A price set by hand wins over Yahoo&apos;s for its day.</p>
          {generalError}
          <SheetActions pending={pending} label="Save price" onCancel={close} />
        </form>
      )}
    </Sheet>
  );
}

/** Date, units, price, fees, the ECB rate, the broker wallet and where the cash comes from or goes. */
function TradeFields({ side, currency, brokers, wallets, today, fieldError }: { side: "buy" | "sell"; currency: string; brokers: FormWallet[]; wallets: FormWallet[]; today: string; fieldError: (f: string) => string | null }) {
  const [broker, setBroker] = useState<string>(brokers[0] ? String(brokers[0].id) : "new");
  return (
    <div className="grid grid-cols-[minmax(0,1fr)] gap-3 sm:grid-cols-2">
      <Field label="Date" htmlFor="pf-date" error={fieldError("date")}>
        <DateField id="pf-date" name="date" defaultValue={today} max={today} />
      </Field>
      <Field label="Units" htmlFor="pf-qty" error={fieldError("quantity")}>
        <input id="pf-qty" name="quantity" inputMode="decimal" required placeholder="1,5" autoComplete="off" className="ui-input h-8 tabular-nums" />
      </Field>
      <Field label={`Price per unit (${currency})`} htmlFor="pf-price" error={fieldError("price")}>
        <input id="pf-price" name="price" inputMode="decimal" required autoComplete="off" className="ui-input h-8 tabular-nums" />
      </Field>
      <Field label="Fees (€)" htmlFor="pf-fees" error={fieldError("fees")}>
        <input id="pf-fees" name="fees" inputMode="decimal" placeholder="0" autoComplete="off" className="ui-input h-8 tabular-nums" />
      </Field>
      {currency !== "EUR" && (
        <Field label={`EUR for 1 ${currency}`} htmlFor="pf-fx" error={fieldError("fx")} hint="Empty: the ECB rate of the trade date.">
          <input id="pf-fx" name="fx" inputMode="decimal" autoComplete="off" className="ui-input h-8 tabular-nums" />
        </Field>
      )}
      <Field label="Broker" htmlFor="pf-broker" error={fieldError("broker")} hint={broker === "new" ? "It becomes a broker wallet." : undefined}>
        {brokers.length > 0 && (
          <Select id="pf-broker" name="brokerId" value={broker} onChange={setBroker} options={[...brokers.map((b) => ({ value: String(b.id), label: b.name, meta: fmtCents(b.cashCents) })), { value: "new", label: "New broker…" }]} className="mb-2 w-full" />
        )}
        {broker === "new" && <input id={brokers.length ? "pf-broker-name" : "pf-broker"} name="brokerName" placeholder="Broker name" autoComplete="off" className="ui-input h-8" />}
      </Field>
      <Field label={side === "buy" ? "Paid from" : "Proceeds"} htmlFor="pf-cash" hint={side === "buy" ? "A wallet here records the transfer to the broker too." : "A wallet here records the transfer out of the broker too."}>
        <Select id="pf-cash" name="cashWalletId" options={[{ value: "", label: side === "buy" ? "Cash already at the broker" : "Stay at the broker" }, ...wallets.map((w) => ({ value: String(w.id), label: w.name, meta: fmtCents(w.cashCents) }))]} className="w-full" />
      </Field>
    </div>
  );
}
