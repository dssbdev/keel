"use client";

import { useEffect } from "react";
import { IconClose } from "@/components/icons";
import { Tile } from "@/components/ui";
import { cn } from "@/lib/utils";

// The dialog the Portfolio and Net worth forms open in: a bottom sheet on a phone, a centred
// dialog on a desktop (quick add's recipe), plus the field pieces those forms share.

export function Sheet({ title, icon, onClose, className, children }: { title: string; icon: React.ReactNode; onClose: () => void; className?: string; children: React.ReactNode }) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);
  return (
    <div role="dialog" aria-modal aria-label={title} className="fixed inset-0 z-[90]">
      <div className="overlay-enter absolute inset-0 bg-black/25" onClick={onClose} />
      <div className={cn("sheet-enter absolute inset-x-0 bottom-0 max-h-[92dvh] overflow-y-auto rounded-t-[20px] bg-popover p-5 pb-[calc(env(safe-area-inset-bottom,0px)+1.25rem)] text-popover-foreground shadow-pop md:inset-x-auto md:bottom-auto md:left-1/2 md:top-[max(1rem,6vh)] md:max-h-[88dvh] md:w-[520px] md:-translate-x-1/2 md:rounded-[16px] md:pb-5", className)}>
        <div className="mb-4 flex items-center gap-2.5">
          <Tile icon={icon} />
          <h2 className="text-[15px] font-medium tracking-[-0.01em]">{title}</h2>
          <button type="button" onClick={onClose} aria-label="Close" data-tip="Close (Esc)" className="ui-icon-btn -mr-1.5 ml-auto">
            <IconClose className="size-4" />
          </button>
        </div>
        {children}
      </div>
    </div>
  );
}

export const LABEL = "mb-1.5 block text-[12.5px] text-muted-foreground";
export const HINT = "mt-1 text-[12.5px] text-muted-foreground";

/** A labelled field; `error` shows under it in red when the server named this field. */
export function Field({ label, htmlFor, hint, error, className, children }: { label: string; htmlFor: string; hint?: React.ReactNode; error?: string | null; className?: string; children: React.ReactNode }) {
  return (
    <div className={cn("min-w-0", className)}>
      <label htmlFor={htmlFor} className={LABEL}>
        {label}
      </label>
      {children}
      {error ? <p className="mt-1 text-[12.5px] text-tone-red">{error}</p> : hint ? <p className={HINT}>{hint}</p> : null}
    </div>
  );
}

/** Cancel + submit, right-aligned. */
export function SheetActions({ pending, label, onCancel }: { pending: boolean; label: string; onCancel: () => void }) {
  return (
    <div className="flex items-center justify-end gap-2 pt-1">
      <button type="button" className="ui-btn" disabled={pending} onClick={onCancel}>
        Cancel
      </button>
      <button type="submit" className="ui-btn-primary" disabled={pending}>
        {pending ? "Saving…" : label}
      </button>
    </div>
  );
}

/** What every form action here returns. */
export type ActionResult = { ok: true; message: string } | { ok: false; error: string; field?: string };
