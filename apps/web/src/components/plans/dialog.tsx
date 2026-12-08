"use client";

import { useEffect } from "react";
import { createPortal } from "react-dom";
import { popoverOpen } from "@/components/fields";
import { IconClose } from "@/components/icons";
import { Tile } from "@/components/ui";

// A small dialog for one money action (Mark paid, Buy, Repay early, Move money): a bottom
// sheet on a phone, a centred card on a desktop, the quick-add sheet's look. Rendered into
// <body> so a table cell or the drawer never clips it. Esc and the overlay close it.

export function Dialog({ title, icon, onClose, children }: { title: React.ReactNode; icon?: React.ReactNode; onClose: () => void; children: React.ReactNode }) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || popoverOpen()) return;
      e.stopPropagation();
      onClose();
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [onClose]);
  return createPortal(
    <div role="dialog" aria-modal aria-label={typeof title === "string" ? title : undefined} className="fixed inset-0 z-[88]">
      <div className="overlay-enter absolute inset-0 bg-black/25" onClick={onClose} />
      <div className="sheet-enter absolute inset-x-0 bottom-0 max-h-[92dvh] overflow-y-auto rounded-t-[20px] bg-popover p-5 pb-[calc(env(safe-area-inset-bottom,0px)+1.25rem)] text-popover-foreground shadow-pop md:inset-x-auto md:bottom-auto md:left-1/2 md:top-[max(1rem,12vh)] md:w-[440px] md:-translate-x-1/2 md:rounded-[16px] md:pb-5">
        <div className="mb-4 flex items-center gap-2.5">
          {icon && <Tile icon={icon} />}
          <h2 className="min-w-0 flex-1 truncate text-[15px] font-medium tracking-[-0.01em]">{title}</h2>
          <button type="button" onClick={onClose} aria-label="Close" data-tip="Close (Esc)" className="ui-icon-btn -mr-1.5">
            <IconClose className="size-4" />
          </button>
        </div>
        {children}
      </div>
    </div>,
    document.body,
  );
}
