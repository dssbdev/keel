"use client";

import { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { IconClose } from "@/components/icons";
import { Tile } from "@/components/ui";

// The small dialog the Split and Move money forms open in: a bottom sheet on a phone, a
// centred card on a desktop (quick add's shape). Esc and the backdrop close it.

export const LABEL = "mb-1.5 block text-[12.5px] text-muted-foreground";

export function Dialog({ open, onClose, title, icon, width = 440, children }: { open: boolean; onClose: () => void; title: React.ReactNode; icon: React.ReactNode; width?: number; children: React.ReactNode }) {
  const [mounted, setMounted] = useState(false);
  useEffect(() => setMounted(true), []);
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, onClose]);
  if (!open || !mounted) return null;
  return createPortal(
    <div role="dialog" aria-modal className="fixed inset-0 z-[90]">
      <div className="overlay-enter absolute inset-0 bg-black/25" onClick={onClose} />
      <div
        className="sheet-enter absolute inset-x-0 bottom-0 max-h-[92dvh] overflow-y-auto rounded-t-[20px] bg-popover p-5 pb-[calc(env(safe-area-inset-bottom,0px)+1.25rem)] text-popover-foreground shadow-pop md:inset-x-auto md:bottom-auto md:left-1/2 md:top-[max(1rem,10vh)] md:w-[var(--w)] md:-translate-x-1/2 md:rounded-[16px] md:pb-5"
        style={{ "--w": `${width}px` } as React.CSSProperties}
      >
        <div className="mb-4 flex items-center gap-2.5">
          <Tile icon={icon} />
          <h2 className="text-[15px] font-medium tracking-[-0.01em]">{title}</h2>
          <button type="button" onClick={onClose} aria-label="Close" data-tip="Close (Esc)" className="ui-icon-btn -mr-1.5 ml-auto">
            <IconClose className="size-4" />
          </button>
        </div>
        {children}
      </div>
    </div>,
    document.body,
  );
}
