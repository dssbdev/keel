"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect } from "react";
import { IconClose } from "@/components/icons";

// The right-hand detail panel, URL-driven (Spending's ?txn=ID, Imports' ?line=ID), after
// Beacon's task panel: the overlay, the cross and Esc close it by dropping the param. Full
// width on a phone, 460px on a desktop. The page renders its content on the server.

export function SidePanel({ closeHref, label, icon, title, meta, children }: { closeHref: string; label: string; icon?: React.ReactNode; title: React.ReactNode; meta?: React.ReactNode; children: React.ReactNode }) {
  const router = useRouter();
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || e.defaultPrevented) return;
      const t = e.target as HTMLElement | null;
      if (t && (t.tagName === "INPUT" || t.tagName === "SELECT" || t.tagName === "TEXTAREA")) return;
      router.replace(closeHref, { scroll: false });
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [closeHref, router]);
  return (
    <>
      <Link href={closeHref} scroll={false} aria-label="Close" tabIndex={-1} className="overlay-enter fixed inset-0 z-[80] bg-black/25" />
      <aside role="dialog" aria-label={label} className="panel-enter fixed inset-y-0 right-0 z-[85] flex w-full max-w-[460px] flex-col overflow-y-auto bg-card pb-[env(safe-area-inset-bottom,0px)] shadow-pop">
        <div className="sticky top-0 z-10 flex items-center gap-3 bg-card px-5 py-3 shadow-[0_1px_0_var(--border)]">
          {icon}
          <div className="min-w-0 flex-1">
            <h2 className="truncate text-[15px] font-medium tracking-[-0.01em]">{title}</h2>
            {meta && <div className="mt-0.5 flex min-w-0 flex-wrap items-center gap-1.5 text-[12.5px] text-muted-foreground">{meta}</div>}
          </div>
          <Link href={closeHref} scroll={false} aria-label="Close" data-tip="Close (Esc)" className="ui-icon-btn -mr-2">
            <IconClose className="size-4" />
          </Link>
        </div>
        <div className="px-5 pb-8 pt-4">{children}</div>
      </aside>
    </>
  );
}
