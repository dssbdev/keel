"use client";

import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { IconCalendar, IconChevronDown, IconChevronLeft, IconChevronRight, IconUpload } from "@/components/icons";
import { Tile } from "@/components/ui";
import { MONTH_NAMES, MONTH_SHORT, daysInMonth, fmtDmy, fmtMy, parseDmy, parseMy, todayLisbon } from "@/lib/format";
import { cn } from "@/lib/utils";

// Keel's own form controls (the rule: no browser-default input, picker or dialog anywhere).
// Each keeps a hidden input under `name`, so server-action forms read them like the natives
// they replace: Select (a listbox), DateField and MonthField (typed DD/MM/YYYY and MM/YYYY,
// with their own calendar), Checkbox, FilePicker (a drop zone over a hidden file input) and
// askConfirm (the in-app confirm, mounted once as <ConfirmHost /> in the layout).
// <ValidityHost />, also in the layout, replaces the browser's validation bubble. Popovers
// render into <body>, flip above the field when there's no room below, and Esc closes the
// popover only: dialogs and drawers check popoverOpen() before closing themselves.

const POPOVER = "data-bt-popover";

/** True while a Select or calendar popover is open: Esc belongs to it, not to the dialog. */
export const popoverOpen = () => typeof document !== "undefined" && !!document.querySelector(`[${POPOVER}]`);

type Place = { top: number; left: number; width: number; up: boolean };

/** Where a popover sits under (or above) its anchor; follows scrolls and resizes. */
function usePlace(anchor: React.RefObject<HTMLElement | null>, open: boolean, minWidth: number, height: number): Place | null {
  const [place, setPlace] = useState<Place | null>(null);
  useLayoutEffect(() => {
    if (!open) {
      setPlace(null);
      return;
    }
    const measure = () => {
      const r = anchor.current?.getBoundingClientRect();
      if (!r) return;
      const width = Math.min(Math.max(r.width, minWidth), window.innerWidth - 16);
      const below = window.innerHeight - r.bottom;
      const up = below < height + 12 && r.top > below;
      setPlace({ top: up ? r.top - 6 : r.bottom + 6, left: Math.max(8, Math.min(r.left, window.innerWidth - 8 - width)), width, up });
    };
    measure();
    window.addEventListener("resize", measure);
    window.addEventListener("scroll", measure, true);
    return () => {
      window.removeEventListener("resize", measure);
      window.removeEventListener("scroll", measure, true);
    };
  }, [anchor, open, minWidth, height]);
  return place;
}

/** Closes on a press outside the anchor and the popover. */
function useDismiss(open: boolean, close: () => void, inside: React.RefObject<HTMLElement | null>[]) {
  const closeRef = useRef(close);
  closeRef.current = close;
  useEffect(() => {
    if (!open) return;
    const down = (e: PointerEvent) => {
      if (inside.some((r) => r.current?.contains(e.target as Node))) return;
      closeRef.current();
    };
    document.addEventListener("pointerdown", down, true);
    return () => document.removeEventListener("pointerdown", down, true);
  }, [open]);
}

function Popover({ place, popRef, className, children, ...rest }: { place: Place; popRef: React.RefObject<HTMLDivElement | null>; className?: string; children: React.ReactNode } & React.HTMLAttributes<HTMLDivElement>) {
  return createPortal(
    <div ref={popRef} {...{ [POPOVER]: "" }} {...rest} style={{ top: place.top, left: place.left, minWidth: place.width, maxWidth: "calc(100vw - 16px)", transform: place.up ? "translateY(-100%)" : undefined }} className={cn("ui-pop overlay-enter", className)}>
      {children}
    </div>,
    document.body,
  );
}

// ── Select ──────────────────────────────────────────────────────────────────

export type Option = { value: string; label: string; meta?: string; disabled?: boolean };
export type OptionGroup = { group: string; options: Option[] };
export type Options = (Option | OptionGroup)[];

const flatOptions = (o: Options): Option[] => o.flatMap((x) => ("group" in x ? x.options : [x]));

/** A listbox in place of <select>. Controlled (`value` + `onChange`) or not (`defaultValue`);
 *  `name` posts the value with the form. Keys: arrows, Home/End, Enter/Space, Esc, type-ahead. */
export function Select({ id, name, value, defaultValue = "", onChange, options, placeholder = "Pick one", disabled = false, invalid = false, className, "aria-label": ariaLabel }: { id?: string; name?: string; value?: string; defaultValue?: string; onChange?: (value: string) => void; options: Options; placeholder?: string; disabled?: boolean; invalid?: boolean; className?: string; "aria-label"?: string }) {
  const [inner, setInner] = useState(defaultValue);
  const current = value ?? inner;
  const all = useMemo(() => flatOptions(options), [options]);
  const chosen = all.find((o) => o.value === current) ?? null;
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(-1);
  const btn = useRef<HTMLButtonElement>(null);
  const pop = useRef<HTMLDivElement>(null);
  const hidden = useRef<HTMLInputElement>(null);
  const typed = useRef({ text: "", at: 0 });
  const listId = useId();
  const place = usePlace(btn, open, 176, Math.min(296, all.length * 34 + 40));
  useDismiss(open, () => setOpen(false), [btn, pop]);

  useEffect(() => {
    if (open && active >= 0) document.getElementById(`${listId}-${active}`)?.scrollIntoView({ block: "nearest" });
  }, [open, active, listId]);

  const show = () => {
    if (disabled) return;
    // Safari doesn't focus a clicked button: the keys must still reach the list.
    btn.current?.focus();
    setActive(Math.max(0, all.findIndex((o) => o.value === current)));
    setOpen(true);
  };
  const pick = (o: Option | undefined) => {
    if (!o || o.disabled) return;
    // The hidden input changes now, so a form submitted from onChange reads the new value.
    if (hidden.current) hidden.current.value = o.value;
    if (value === undefined) setInner(o.value);
    setOpen(false);
    btn.current?.focus();
    if (o.value !== current) onChange?.(o.value);
  };
  const step = (from: number, by: number) => {
    for (let i = from + by; i >= 0 && i < all.length; i += by) if (!all[i]!.disabled) return i;
    return from;
  };
  const typeAhead = (key: string) => {
    const now = Date.now();
    typed.current = { text: now - typed.current.at < 700 ? typed.current.text + key.toLowerCase() : key.toLowerCase(), at: now };
    const i = all.findIndex((o) => !o.disabled && o.label.toLowerCase().startsWith(typed.current.text));
    if (i >= 0) setActive(i);
    return i;
  };

  const onKey = (e: React.KeyboardEvent) => {
    if (!open) {
      if (["ArrowDown", "ArrowUp", "Enter", " "].includes(e.key)) {
        e.preventDefault();
        show();
      } else if (e.key.length === 1 && !e.metaKey && !e.ctrlKey && !e.altKey) {
        const i = typeAhead(e.key);
        if (i >= 0) pick(all[i]);
      }
      return;
    }
    if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      setOpen(false);
    } else if (e.key === "ArrowDown") {
      e.preventDefault();
      setActive((a) => step(a, 1));
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      setActive((a) => step(a, -1));
    } else if (e.key === "Home") {
      e.preventDefault();
      setActive(step(-1, 1));
    } else if (e.key === "End") {
      e.preventDefault();
      setActive(step(all.length, -1));
    } else if (e.key === "Enter" || e.key === " ") {
      e.preventDefault();
      pick(all[active]);
    } else if (e.key === "Tab") setOpen(false);
    else if (e.key.length === 1 && !e.metaKey && !e.ctrlKey && !e.altKey) typeAhead(e.key);
  };

  let i = -1;
  const row = (o: Option) => {
    const n = ++i;
    const on = o.value === current;
    return (
      <div
        key={`${n}:${o.value}`}
        id={`${listId}-${n}`}
        role="option"
        aria-selected={on}
        aria-disabled={o.disabled || undefined}
        onPointerMove={() => !o.disabled && setActive(n)}
        onClick={() => pick(o)}
        className={cn("flex cursor-pointer items-center gap-2 rounded-[8px] px-2.5 py-1.5 text-[13px]", n === active && "bg-accent", on && "font-medium", o.disabled && "cursor-default opacity-45")}
      >
        <span className="min-w-0 flex-1 truncate">{o.label}</span>
        {o.meta && <span className="shrink-0 text-[12px] font-normal tabular-nums text-muted-foreground">{o.meta}</span>}
        <TickMark className={cn("size-3.5 shrink-0", !on && "invisible")} />
      </div>
    );
  };

  return (
    <>
      <button
        ref={btn}
        id={id}
        type="button"
        role="combobox"
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-controls={open ? listId : undefined}
        aria-activedescendant={open && active >= 0 ? `${listId}-${active}` : undefined}
        aria-invalid={invalid || undefined}
        aria-label={ariaLabel}
        disabled={disabled}
        onClick={() => (open ? setOpen(false) : show())}
        onKeyDown={onKey}
        className={cn("ui-select", className)}
      >
        <span className={cn("min-w-0 flex-1 truncate", !chosen && "text-muted-foreground/70")}>{chosen?.label ?? placeholder}</span>
        {chosen?.meta && <span className="shrink-0 text-[12px] tabular-nums text-muted-foreground">{chosen.meta}</span>}
        <IconChevronDown className={cn("size-3.5 shrink-0 text-muted-foreground transition-transform", open && "rotate-180")} />
      </button>
      {name && <input ref={hidden} type="hidden" name={name} value={current} />}
      {open && place && (
        <Popover place={place} popRef={pop} id={listId} role="listbox" aria-label={ariaLabel} className="max-h-[296px]" onKeyDown={onKey}>
          {all.length === 0 && <p className="px-2.5 py-1.5 text-[13px] text-muted-foreground">Nothing to pick</p>}
          {options.map((x) =>
            "group" in x ? (
              x.options.length > 0 && (
                <div key={`g:${x.group}`} role="group" aria-label={x.group}>
                  <p className="px-2.5 pb-1 pt-2 text-[11.5px] text-muted-foreground">{x.group}</p>
                  {x.options.map(row)}
                </div>
              )
            ) : (
              row(x)
            ),
          )}
        </Popover>
      )}
    </>
  );
}

function TickMark({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" className={className} aria-hidden>
      <path d="m5 12.5 4.5 4.5L19 7.5" />
    </svg>
  );
}

// ── DateField and MonthField ────────────────────────────────────────────────

const WEEK = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
const two = (n: number) => String(n).padStart(2, "0");
const isoOf = (y: number, m: number, d: number) => `${y}-${two(m)}-${two(d)}`;
/** Day `iso` moved by `days` (UTC arithmetic on a plain date). */
function shift(iso: string, days: number) {
  const t = new Date(`${iso}T00:00:00Z`);
  t.setUTCDate(t.getUTCDate() + days);
  return t.toISOString().slice(0, 10);
}
function shiftMonth(iso: string, by: number) {
  const [y, m, d] = iso.split("-").map(Number) as [number, number, number];
  const k = y * 12 + (m - 1) + by;
  const ny = Math.floor(k / 12);
  const nm = (k % 12) + 1;
  return isoOf(ny, nm, Math.min(d, daysInMonth(ny, nm)));
}
/** Typing or pasting digits inserts the slashes: "2510" → "25/10", "25102026" → "25/10/2026".
 *  Deleting back through a slash leaves the text as it is. */
function maskDigits(raw: string, prev: string, groups: number[]) {
  if (/[^\d/]/.test(raw) || (raw.length < prev.length && raw.includes("/"))) return raw;
  const digits = raw.replace(/\D/g, "");
  let out = "";
  let at = 0;
  groups.forEach((g, k) => {
    const part = digits.slice(at, at + g);
    if (!part) return;
    out += (k ? "/" : "") + part;
    at += g;
  });
  return digits.length > at ? raw : out;
}

/** A day field in place of <input type="date">: typed and shown as DD/MM/YYYY, with a
 *  calendar (Monday first). The value is YYYY-MM-DD, or "" when empty. */
export function DateField({ id, name, value, defaultValue = "", onChange, min, max, disabled = false, readOnly = false, invalid = false, clearable = false, placeholder = "DD/MM/YYYY", className, inputClassName }: { id?: string; name?: string; value?: string; defaultValue?: string; onChange?: (iso: string) => void; min?: string; max?: string; disabled?: boolean; readOnly?: boolean; invalid?: boolean; clearable?: boolean; placeholder?: string; className?: string; inputClassName?: string }) {
  const [inner, setInner] = useState(defaultValue);
  const iso = value ?? inner;
  const [text, setText] = useState(fmtDmy(iso));
  const [bad, setBad] = useState(false);
  const [open, setOpen] = useState(false);
  const wrap = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const hidden = useRef<HTMLInputElement>(null);

  useEffect(() => {
    setText(fmtDmy(iso));
    setBad(false);
  }, [iso]);

  const fits = (d: string) => (!min || d >= min) && (!max || d <= max);
  // What's wrong with the typed text, if anything: it also blocks the form (custom validity),
  // so a half-typed day never posts the last good one.
  const parsed = text.trim() ? parseDmy(text) : null;
  const problem = !text.trim() ? null : !parsed ? "Type the day as DD/MM/YYYY." : !fits(parsed) ? `Pick a day${min ? ` from ${fmtDmy(min)}` : ""}${max ? ` up to ${fmtDmy(max)}` : ""}.` : null;
  useLayoutEffect(() => input.current?.setCustomValidity(problem ?? ""), [problem]);

  const commit = (next: string) => {
    if (hidden.current) hidden.current.value = next;
    if (value === undefined) setInner(next);
    setText(fmtDmy(next));
    setBad(false);
    if (next !== iso) onChange?.(next);
  };
  const settle = () => {
    if (!text.trim()) return iso && commit("");
    if (parsed && !problem) commit(parsed);
    else setBad(true);
  };

  return (
    <div ref={wrap} className={cn("relative min-w-0", className)}>
      <input
        ref={input}
        id={id}
        type="text"
        inputMode="numeric"
        autoComplete="off"
        placeholder={placeholder}
        value={text}
        disabled={disabled}
        readOnly={readOnly}
        aria-invalid={invalid || bad || undefined}
        onChange={(e) => {
          const next = maskDigits(e.target.value, text, [2, 2, 4]);
          setText(next);
          setBad(false);
          const d = next.length === 10 ? parseDmy(next) : null;
          if (d && fits(d)) commit(d);
        }}
        onBlur={settle}
        onKeyDown={(e) => {
          if (e.key === "Enter") settle();
          if (e.key === "ArrowDown" && e.altKey && !readOnly) {
            e.preventDefault();
            setOpen(true);
          }
        }}
        className={cn("ui-input h-8 pr-8 tabular-nums", inputClassName)}
      />
      {!readOnly && (
        <button type="button" tabIndex={-1} disabled={disabled} aria-label="Pick a day" data-tip="Pick a day" onClick={() => setOpen((o) => !o)} className="absolute inset-y-0 right-0 flex w-8 cursor-pointer items-center justify-center text-muted-foreground transition-colors hover:text-foreground">
          <IconCalendar className="size-4" />
        </button>
      )}
      {bad && problem && <p className="mt-1 text-[12.5px] text-tone-red">{problem}</p>}
      {name && <input ref={hidden} type="hidden" name={name} value={iso} />}
      {open && (
        <DayPicker
          anchor={wrap}
          value={iso}
          min={min}
          max={max}
          clearable={clearable}
          onPick={(d) => {
            commit(d);
            setOpen(false);
            input.current?.focus();
          }}
          onClose={() => {
            setOpen(false);
            input.current?.focus();
          }}
        />
      )}
    </div>
  );
}

function DayPicker({ anchor, value, min, max, clearable, onPick, onClose }: { anchor: React.RefObject<HTMLElement | null>; value: string; min?: string; max?: string; clearable: boolean; onPick: (iso: string) => void; onClose: () => void }) {
  const today = todayLisbon();
  const [focus, setFocus] = useState(value || (max && today > max ? max : min && today < min ? min : today));
  const pop = useRef<HTMLDivElement>(null);
  const place = usePlace(anchor, true, 288, 340);
  useDismiss(true, onClose, [anchor, pop]);
  const fits = (d: string) => (!min || d >= min) && (!max || d <= max);

  useEffect(() => {
    pop.current?.querySelector<HTMLButtonElement>(`[data-day="${focus}"]`)?.focus();
  }, [focus, place]);

  const [y, m] = focus.split("-").map(Number) as [number, number];
  const first = isoOf(y, m, 1);
  const lead = (new Date(`${first}T00:00:00Z`).getUTCDay() + 6) % 7;
  const days = Array.from({ length: 42 }, (_, k) => shift(first, k - lead));

  const onKey = (e: React.KeyboardEvent) => {
    const go: Record<string, () => string> = { ArrowLeft: () => shift(focus, -1), ArrowRight: () => shift(focus, 1), ArrowUp: () => shift(focus, -7), ArrowDown: () => shift(focus, 7), PageUp: () => shiftMonth(focus, -1), PageDown: () => shiftMonth(focus, 1) };
    if (go[e.key]) {
      e.preventDefault();
      setFocus(go[e.key]!());
    } else if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      onClose();
    }
  };

  if (!place) return null;
  return (
    <Popover place={place} popRef={pop} role="dialog" aria-label="Pick a day" className="w-[288px] p-3" onKeyDown={onKey}>
      <div className="mb-2 flex items-center gap-1">
        <button type="button" aria-label="Previous month" onClick={() => setFocus(shiftMonth(focus, -1))} className="ui-icon-btn">
          <IconChevronLeft className="size-4" />
        </button>
        <p className="flex-1 text-center text-[13.5px] font-medium">
          {MONTH_NAMES[m - 1]} {y}
        </p>
        <button type="button" aria-label="Next month" onClick={() => setFocus(shiftMonth(focus, 1))} className="ui-icon-btn">
          <IconChevronRight className="size-4" />
        </button>
      </div>
      <div className="grid grid-cols-7 gap-0.5 text-center" role="grid">
        {WEEK.map((w) => (
          <span key={w} className="pb-1 text-[11.5px] text-muted-foreground">
            {w.slice(0, 2)}
          </span>
        ))}
        {days.map((d) => {
          const out = d.slice(0, 7) !== focus.slice(0, 7);
          const on = d === value;
          const ok = fits(d);
          return (
            <button
              key={d}
              type="button"
              data-day={d}
              tabIndex={d === focus ? 0 : -1}
              disabled={!ok}
              aria-label={fmtDmy(d)}
              aria-current={d === today ? "date" : undefined}
              aria-pressed={on}
              onClick={() => onPick(d)}
              className={cn(
                "mx-auto flex size-8 cursor-pointer items-center justify-center rounded-[8px] text-[13px] tabular-nums outline-none transition-colors focus-visible:ring-2 focus-visible:ring-ring/40",
                on ? "bg-primary text-primary-foreground" : "hover:bg-accent",
                !on && d === today && "ring-1 ring-inset ring-brand",
                out && !on && "text-muted-foreground/60",
                !ok && "cursor-default opacity-30 hover:bg-transparent",
              )}
            >
              {Number(d.slice(8))}
            </button>
          );
        })}
      </div>
      <div className="mt-2 flex items-center gap-2 border-t pt-2">
        <span className="text-[12px] tabular-nums text-muted-foreground">{value ? fmtDmy(value) : "No day picked"}</span>
        {clearable && value && (
          <button type="button" onClick={() => onPick("")} className="ui-link ml-auto">
            Clear
          </button>
        )}
        {fits(today) && (
          <button type="button" onClick={() => onPick(today)} className={cn("ui-btn h-7 px-2.5", !(clearable && value) && "ml-auto")}>
            Today
          </button>
        )}
      </div>
    </Popover>
  );
}

/** A month field in place of <input type="month">: typed and shown as MM/YYYY, with a
 *  twelve-month picker. The value is YYYY-MM, or "" when empty. */
export function MonthField({ id, name, value, defaultValue = "", onChange, min, max, disabled = false, readOnly = false, invalid = false, placeholder = "MM/YYYY", className, inputClassName }: { id?: string; name?: string; value?: string; defaultValue?: string; onChange?: (key: string) => void; min?: string; max?: string; disabled?: boolean; readOnly?: boolean; invalid?: boolean; placeholder?: string; className?: string; inputClassName?: string }) {
  const [inner, setInner] = useState(defaultValue);
  const key = value ?? inner;
  const [text, setText] = useState(fmtMy(key));
  const [bad, setBad] = useState(false);
  const [open, setOpen] = useState(false);
  const [year, setYear] = useState(Number((key || todayLisbon()).slice(0, 4)));
  const wrap = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const hidden = useRef<HTMLInputElement>(null);
  const pop = useRef<HTMLDivElement>(null);
  const place = usePlace(wrap, open, 256, 220);
  const close = () => {
    setOpen(false);
    input.current?.focus();
  };
  useDismiss(open, () => setOpen(false), [wrap, pop]);

  useEffect(() => {
    setText(fmtMy(key));
    setBad(false);
  }, [key]);

  const fits = (k: string) => (!min || k >= min) && (!max || k <= max);
  // As in DateField: half-typed text blocks the form instead of posting the last good month.
  const parsed = text.trim() ? parseMy(text) : null;
  const problem = !text.trim() ? null : !parsed || !fits(parsed) ? "Type the month as MM/YYYY." : null;
  useLayoutEffect(() => input.current?.setCustomValidity(problem ?? ""), [problem]);

  const commit = (next: string) => {
    if (hidden.current) hidden.current.value = next;
    if (value === undefined) setInner(next);
    setText(fmtMy(next));
    setBad(false);
    if (next !== key) onChange?.(next);
  };
  const settle = () => {
    if (!text.trim()) return key && commit("");
    if (parsed && !problem) commit(parsed);
    else setBad(true);
  };
  const thisMonth = todayLisbon().slice(0, 7);

  return (
    <div ref={wrap} className={cn("relative min-w-0", className)}>
      <input
        ref={input}
        id={id}
        type="text"
        inputMode="numeric"
        autoComplete="off"
        placeholder={placeholder}
        value={text}
        disabled={disabled}
        readOnly={readOnly}
        aria-invalid={invalid || bad || undefined}
        onChange={(e) => {
          const next = maskDigits(e.target.value, text, [2, 4]);
          setText(next);
          setBad(false);
          const k = next.length === 7 ? parseMy(next) : null;
          if (k && fits(k)) commit(k);
        }}
        onBlur={settle}
        onKeyDown={(e) => e.key === "Enter" && settle()}
        className={cn("ui-input h-8 pr-8 tabular-nums", inputClassName)}
      />
      {!readOnly && (
        <button
          type="button"
          tabIndex={-1}
          disabled={disabled}
          aria-label="Pick a month"
          data-tip="Pick a month"
          onClick={() => {
            setYear(Number((key || thisMonth).slice(0, 4)));
            setOpen((o) => !o);
          }}
          className="absolute inset-y-0 right-0 flex w-8 cursor-pointer items-center justify-center text-muted-foreground transition-colors hover:text-foreground"
        >
          <IconCalendar className="size-4" />
        </button>
      )}
      {bad && <p className="mt-1 text-[12.5px] text-tone-red">Type the month as MM/YYYY.</p>}
      {name && <input ref={hidden} type="hidden" name={name} value={key} />}
      {open && place && (
        <Popover place={place} popRef={pop} role="dialog" aria-label="Pick a month" className="w-64 p-3" onKeyDown={(e) => {
            if (e.key !== "Escape") return;
            e.preventDefault();
            e.stopPropagation();
            close();
          }}>
          <div className="mb-2 flex items-center gap-1">
            <button type="button" aria-label="Previous year" onClick={() => setYear(year - 1)} className="ui-icon-btn">
              <IconChevronLeft className="size-4" />
            </button>
            <p className="flex-1 text-center text-[13.5px] font-medium tabular-nums">{year}</p>
            <button type="button" aria-label="Next year" onClick={() => setYear(year + 1)} className="ui-icon-btn">
              <IconChevronRight className="size-4" />
            </button>
          </div>
          <div className="grid grid-cols-3 gap-1">
            {MONTH_SHORT.map((label, k) => {
              const mk = `${year}-${two(k + 1)}`;
              const on = mk === key;
              return (
                <button
                  key={mk}
                  type="button"
                  disabled={!fits(mk)}
                  aria-pressed={on}
                  onClick={() => {
                    commit(mk);
                    close();
                  }}
                  className={cn("h-8 cursor-pointer rounded-[8px] text-[13px] transition-colors", on ? "bg-primary text-primary-foreground" : "hover:bg-accent", !on && mk === thisMonth && "ring-1 ring-inset ring-brand", !fits(mk) && "cursor-default opacity-30 hover:bg-transparent")}
                >
                  {label}
                </button>
              );
            })}
          </div>
        </Popover>
      )}
    </div>
  );
}

// ── Checkbox ────────────────────────────────────────────────────────────────

/** A drawn checkbox with its label on the right. `name` posts `value` while ticked. */
export function Checkbox({ id, name, value = "on", checked, defaultChecked = false, onChange, disabled = false, className, children }: { id?: string; name?: string; value?: string; checked?: boolean; defaultChecked?: boolean; onChange?: (checked: boolean) => void; disabled?: boolean; className?: string; children?: React.ReactNode }) {
  const [inner, setInner] = useState(defaultChecked);
  const on = checked ?? inner;
  const labelId = useId();
  return (
    <label className={cn("inline-flex min-w-0 cursor-pointer select-none items-center gap-2 text-[13px]", disabled && "cursor-default opacity-60", className)}>
      <button
        id={id}
        type="button"
        role="checkbox"
        aria-checked={on}
        aria-labelledby={children ? labelId : undefined}
        disabled={disabled}
        onClick={() => {
          if (checked === undefined) setInner(!on);
          onChange?.(!on);
        }}
        className={cn("ui-check", on && "ui-check-on")}
      >
        <TickMark className="size-3" />
      </button>
      {children && (
        <span id={labelId} className="inline-flex min-w-0 items-center gap-2">
          {children}
        </span>
      )}
      {name && on && <input type="hidden" name={name} value={value} />}
    </label>
  );
}

// ── FilePicker ──────────────────────────────────────────────────────────────

const fmtSize = (b: number) => (b >= 1_000_000 ? `${(b / 1_000_000).toFixed(1)} MB` : `${Math.max(1, Math.round(b / 1000))} KB`);

/** A drop zone and a "Choose a file" button over a hidden file input (the form still posts
 *  the file under `name`). */
export function FilePicker({ id, name, accept, required = false, hint, onChange, className }: { id?: string; name?: string; accept?: string; required?: boolean; hint?: React.ReactNode; onChange?: (file: File | null) => void; className?: string }) {
  const input = useRef<HTMLInputElement>(null);
  const [file, setFile] = useState<File | null>(null);
  const [over, setOver] = useState(false);
  const take = (f: File | null) => {
    setFile(f);
    onChange?.(f);
  };
  return (
    <div
      onDragOver={(e) => {
        e.preventDefault();
        setOver(true);
      }}
      onDragLeave={() => setOver(false)}
      onDrop={(e) => {
        e.preventDefault();
        setOver(false);
        const f = e.dataTransfer.files?.[0];
        if (!f || !input.current) return;
        const dt = new DataTransfer();
        dt.items.add(f);
        input.current.files = dt.files;
        take(f);
      }}
      className={cn("flex min-w-0 items-center gap-3 rounded-[12px] border border-input bg-card px-3 py-2.5 transition-colors", over && "border-ring bg-accent/60", className)}
    >
      <Tile icon={<IconUpload />} tone="gray" />
      <div className="min-w-0 flex-1">
        <p className="truncate text-[13px]">{file ? file.name : "Drop a file here"}</p>
        <p className="truncate text-[12px] text-muted-foreground">{file ? fmtSize(file.size) : hint}</p>
      </div>
      <button type="button" className="ui-btn shrink-0" onClick={() => input.current?.click()}>
        {file ? "Change" : "Choose a file"}
      </button>
      <input ref={input} id={id} name={name} type="file" accept={accept} required={required} tabIndex={-1} className="sr-only" onChange={(e) => take(e.target.files?.[0] ?? null)} />
    </div>
  );
}

// ── ValidityHost ────────────────────────────────────────────────────────────

/** What a field that blocked its form says (our words, never the browser's). */
function validityText(el: HTMLInputElement) {
  const v = el.validity;
  if (v.customError) return el.validationMessage;
  if (v.valueMissing) return el.type === "file" ? "Choose a file." : "Fill this in.";
  if (v.typeMismatch && el.type === "url") return "Type a full link, like https://example.com.";
  if (v.tooShort) return `At least ${el.minLength} characters.`;
  return "Check this value.";
}

/** Mounted once, in the layout: a field that blocks a form shows Keel's own tip under it
 *  instead of the browser's bubble. The first blocked field gets focus and the tip. */
export function ValidityHost() {
  const [tip, setTip] = useState<{ el: HTMLInputElement; anchor: HTMLElement; text: string } | null>(null);
  const [at, setAt] = useState<{ top: number; left: number } | null>(null);
  useEffect(() => {
    let taken = false;
    const onInvalid = (e: Event) => {
      e.preventDefault();
      if (taken) return;
      taken = true;
      setTimeout(() => (taken = false), 0);
      const el = e.target as HTMLInputElement;
      // A hidden file input shows its tip on the drop zone around it.
      const anchor = el.classList.contains("sr-only") ? (el.parentElement ?? el) : el;
      anchor.scrollIntoView({ block: "nearest" });
      if (!el.classList.contains("sr-only")) el.focus();
      setTip({ el, anchor, text: validityText(el) });
    };
    document.addEventListener("invalid", onInvalid, true);
    return () => document.removeEventListener("invalid", onInvalid, true);
  }, []);
  useLayoutEffect(() => {
    if (!tip) return;
    const clear = () => setTip(null);
    const place = () => {
      const r = tip.anchor.getBoundingClientRect();
      setAt({ top: r.bottom + 6, left: Math.max(8, Math.min(r.left, window.innerWidth - 248)) });
    };
    place();
    const t = setTimeout(clear, 4000);
    tip.el.addEventListener("input", clear);
    tip.el.addEventListener("blur", clear);
    window.addEventListener("scroll", place, true);
    window.addEventListener("resize", place);
    return () => {
      clearTimeout(t);
      tip.el.removeEventListener("input", clear);
      tip.el.removeEventListener("blur", clear);
      window.removeEventListener("scroll", place, true);
      window.removeEventListener("resize", place);
    };
  }, [tip]);
  if (!tip || !at) return null;
  return createPortal(
    <p role="alert" style={at} className="overlay-enter fixed z-[120] max-w-60 rounded-[10px] bg-ink px-2.5 py-1.5 text-[12.5px] text-ink-foreground shadow-pop">
      {tip.text}
    </p>,
    document.body,
  );
}

// ── askConfirm ──────────────────────────────────────────────────────────────

type Ask = { title: string; body?: string; confirm?: string; danger?: boolean };
const ASK_EVENT = "bt:confirm";

/** The in-app confirm, in place of window.confirm: resolves true on the confirm button. */
export function askConfirm(ask: Ask): Promise<boolean> {
  return new Promise((resolve) => {
    if (!document.querySelector("[data-bt-confirm-host]")) return resolve(false);
    window.dispatchEvent(new CustomEvent(ASK_EVENT, { detail: { ...ask, resolve } }));
  });
}

/** Mounted once, in the layout. */
export function ConfirmHost() {
  const [ask, setAsk] = useState<(Ask & { resolve: (ok: boolean) => void }) | null>(null);
  const yes = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    const on = (e: Event) => setAsk((e as CustomEvent<Ask & { resolve: (ok: boolean) => void }>).detail);
    window.addEventListener(ASK_EVENT, on);
    return () => window.removeEventListener(ASK_EVENT, on);
  }, []);
  useEffect(() => {
    if (!ask) return;
    yes.current?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      e.stopPropagation();
      done(false);
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [ask]);
  const done = (ok: boolean) => {
    ask?.resolve(ok);
    setAsk(null);
  };
  return (
    <div data-bt-confirm-host="">
      {ask &&
        createPortal(
          <div role="alertdialog" aria-modal aria-label={ask.title} className="fixed inset-0 z-[110]">
            <div className="overlay-enter absolute inset-0 bg-black/25" onClick={() => done(false)} />
            <div className="sheet-enter absolute inset-x-0 bottom-0 rounded-t-[20px] bg-popover p-5 pb-[calc(env(safe-area-inset-bottom,0px)+1.25rem)] text-popover-foreground shadow-pop md:inset-x-auto md:bottom-auto md:left-1/2 md:top-[max(1rem,18vh)] md:w-[400px] md:-translate-x-1/2 md:rounded-[16px] md:pb-5">
              <h2 className="text-[15px] font-medium tracking-[-0.01em]">{ask.title}</h2>
              {ask.body && <p className="mt-1.5 text-[13px] text-muted-foreground">{ask.body}</p>}
              <div className="mt-5 flex justify-end gap-2">
                <button type="button" className="ui-btn" onClick={() => done(false)}>
                  Cancel
                </button>
                <button ref={yes} type="button" className={cn("ui-btn-primary", ask.danger && "bg-destructive text-destructive-foreground hover:bg-destructive/90")} onClick={() => done(true)}>
                  {ask.confirm ?? "Confirm"}
                </button>
              </div>
            </div>
          </div>,
          document.body,
        )}
    </div>
  );
}
