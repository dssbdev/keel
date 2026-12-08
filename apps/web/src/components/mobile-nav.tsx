"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useState } from "react";
import { IconClose, IconDots, IconMark } from "@/components/icons";
import { APP_NAME, NAV, TAB_ITEMS, isActive, type NavCounts } from "@/components/nav-items";
import { SearchTrigger } from "@/components/global-search";
import { QuickAddButton } from "@/components/quick-add";
import { ThemeToggle } from "@/components/theme-toggle";
import { cn } from "@/lib/utils";

// Phone layout (DESIGN.md "Phone", for `pnpm dev:lan`): the top bar carries the name, the
// demo badge, search and "+ New"; the bottom tabs are Today, Spending, Month, Plans and
// More, which opens the rest of the nav (grouped as in the rail) and the theme switch as a
// sheet. Nothing here scrolls sideways.

const TAB_HREFS = new Set(TAB_ITEMS.map((i) => i.href));
const MORE_GROUPS = NAV.map((g) => ({ label: g.label, items: g.items.filter((i) => !TAB_HREFS.has(i.href)) })).filter((g) => g.items.length);

export function MobileTop({ demo }: { demo: boolean }) {
  return (
    <div className="mb-4 flex items-center gap-1.5 md:hidden">
      <Link href="/" className="mr-1 flex min-w-0 items-center gap-2.5">
        <span className="flex size-7 shrink-0 items-center justify-center rounded-[9px] bg-[#14171e] text-brand dark:bg-white/[0.08]">
          <IconMark className="size-[17px]" />
        </span>
        <span className="truncate text-[16px] font-medium tracking-[-0.02em]">{APP_NAME}</span>
      </Link>
      {demo && (
        <span className="ui-pill tone-amber" data-tip="Reading data/budget-demo.db: made-up money">
          Demo
        </span>
      )}
      <SearchTrigger compact className="ml-auto" />
      <QuickAddButton />
    </div>
  );
}

export function MobileTabs({ counts }: { counts: NavCounts }) {
  const pathname = usePathname();
  const [open, setOpen] = useState(false);
  useEffect(() => setOpen(false), [pathname]);
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && setOpen(false);
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open]);

  const moreItems = MORE_GROUPS.flatMap((g) => g.items);
  const moreActive = moreItems.some((i) => isActive(i.href, pathname));
  const moreDue = moreItems.some((i) => i.tone === "amber" && i.count && counts[i.count] > 0);
  const moreAny = moreItems.some((i) => i.count && counts[i.count] > 0);

  return (
    <>
      {open && (
        <>
          <div className="overlay-enter fixed inset-0 z-[68] bg-black/25 md:hidden" aria-hidden onClick={() => setOpen(false)} />
          <div role="dialog" aria-label="More pages" className="sheet-enter fixed inset-x-0 bottom-[calc(env(safe-area-inset-bottom,0px)+3.5rem)] z-[69] max-h-[calc(100dvh-8rem)] overflow-y-auto rounded-t-[20px] bg-popover p-2 shadow-pop md:hidden">
            {MORE_GROUPS.map((g, gi) => (
              <div key={g.label} className={cn(gi > 0 && "mt-1.5 border-t pt-1.5")}>
                <div className="px-2.5 pb-0.5 pt-1 text-[12px] text-muted-foreground">{g.label}</div>
                <div className="grid grid-cols-2 gap-0.5">
                  {g.items.map(({ href, label, icon: Icon, count, tone }) => {
                    const n = count ? counts[count] : 0;
                    const active = isActive(href, pathname);
                    return (
                      <Link key={href} href={href} aria-current={active ? "page" : undefined} className={cn("flex h-11 min-w-0 items-center gap-2 rounded-[12px] px-2.5 text-[13.5px]", active ? "bg-brand text-brand-foreground" : "hover:bg-accent")}>
                        <Icon className="size-[18px] shrink-0" />
                        <span className="truncate">{label}</span>
                        {n ? <span className={cn("ui-count ml-auto", !active && tone === "amber" && "tone-amber")}>{n}</span> : null}
                      </Link>
                    );
                  })}
                </div>
              </div>
            ))}
            <div className="mt-1.5 border-t pt-1.5">
              <ThemeToggle className="h-11 px-2.5 text-[13.5px]" />
            </div>
          </div>
        </>
      )}
      <nav className="fixed inset-x-0 bottom-0 z-[70] border-t bg-card pb-[env(safe-area-inset-bottom,0px)] md:hidden">
        <ul className="grid grid-cols-5">
          {TAB_ITEMS.map(({ href, label, icon: Icon, count }) => {
            const active = isActive(href, pathname) && !open;
            const n = count ? counts[count] : 0;
            return (
              <li key={href}>
                <Link href={href} aria-current={active ? "page" : undefined} className={cn("relative flex h-14 flex-col items-center justify-center gap-1 text-[11px]", active ? "text-foreground" : "text-muted-foreground")}>
                  <span className={cn("flex h-7 w-12 items-center justify-center rounded-full transition-colors", active && "bg-brand text-brand-foreground")}>
                    <Icon className="size-[19px]" />
                  </span>
                  {label}
                  {n ? <span className="ui-count absolute left-1/2 top-1 ml-2.5 h-4 min-w-4 bg-foreground text-[10px] text-background">{n > 99 ? "99+" : n}</span> : null}
                </Link>
              </li>
            );
          })}
          <li>
            <button
              type="button"
              aria-label="More pages"
              aria-expanded={open}
              onClick={() => setOpen((o) => !o)}
              className={cn("relative flex h-14 w-full cursor-pointer flex-col items-center justify-center gap-1 text-[11px]", open || moreActive ? "text-foreground" : "text-muted-foreground")}
            >
              <span className={cn("flex h-7 w-12 items-center justify-center rounded-full transition-colors", (open || moreActive) && "bg-brand text-brand-foreground")}>{open ? <IconClose className="size-[19px]" /> : <IconDots className="size-[19px]" />}</span>
              More
              {!open && moreAny && <span className={cn("absolute left-1/2 top-2 ml-3 size-2 rounded-full", moreDue ? "fill-tone-amber" : "bg-foreground")} />}
            </button>
          </li>
        </ul>
      </nav>
    </>
  );
}
