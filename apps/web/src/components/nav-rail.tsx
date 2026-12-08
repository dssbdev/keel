"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { IconMark } from "@/components/icons";
import { APP_NAME, NAV, isActive, type NavCounts } from "@/components/nav-items";
import { SearchTrigger } from "@/components/global-search";
import { QuickAddButton } from "@/components/quick-add";
import { ThemeToggle } from "@/components/theme-toggle";
import { OWNER_LABEL } from "@/lib/owner";
import { cn } from "@/lib/utils";

// Beacon's rail (design v2): gold fill where you are, counts on the right, the owner card at
// the foot. The header carries the theme toggle, then search (⌘K) beside "+ New" (quick add,
// charcoal: the gold button belongs to the page). Three groups and eleven rows fit a
// 768px-tall window at 28px rows; from 940px of height they take Beacon's 36px rhythm.
const ROW = "group flex h-7 items-center gap-2.5 rounded-[11px] px-2.5 text-[13.5px] transition-colors [@media(min-height:940px)]:h-9";
const ROW_IDLE = "hover:bg-foreground/[0.05] hover:text-foreground";
const ROW_ACTIVE = "bg-brand font-medium text-brand-foreground";
const GROUP = "[@media(min-height:940px)]:space-y-0.5";
const GROUP_GAP = "mt-2.5 [@media(min-height:940px)]:mt-4";
const GROUP_LABEL = "px-2.5 text-[12px] leading-5 text-muted-foreground [@media(min-height:940px)]:pb-0.5";

export function NavRail({ counts, demo }: { counts: NavCounts; demo: boolean }) {
  const pathname = usePathname();
  return (
    <nav className="hidden w-[232px] shrink-0 flex-col overflow-y-auto bg-sidebar px-3 pb-3 pt-4 text-sidebar-foreground md:flex [@media(min-height:940px)]:pt-5">
      <div className="mb-3 flex items-center gap-2 pl-2 [@media(min-height:940px)]:mb-4">
        <Link href="/" className="flex min-w-0 items-center gap-2.5">
          <span className="flex size-8 shrink-0 items-center justify-center rounded-[10px] bg-[#14171e] text-brand dark:bg-white/[0.08]">
            <IconMark className="size-[18px]" />
          </span>
          <span className="min-w-0">
            <span className="block truncate text-[17px] font-medium leading-5 tracking-[-0.02em] text-foreground">{APP_NAME}</span>
            <span className="block truncate text-[11.5px] leading-4 text-muted-foreground">Money</span>
          </span>
        </Link>
        <ThemeToggle compact className="ml-auto" />
      </div>

      <div className="mb-3 flex items-center gap-2">
        <SearchTrigger className="flex-1" />
        <QuickAddButton />
      </div>

      {NAV.map((group, gi) => (
        <div key={group.label} className={cn(GROUP, gi > 0 && GROUP_GAP)}>
          <div className={GROUP_LABEL}>{group.label}</div>
          {group.items.map(({ href, label, icon: Icon, count, tone }) => {
            const active = isActive(href, pathname);
            const n = count ? counts[count] : 0;
            return (
              <Link key={href} href={href} aria-current={active ? "page" : undefined} className={cn(ROW, active ? ROW_ACTIVE : ROW_IDLE)}>
                <Icon className="size-[18px] shrink-0" />
                <span className="truncate">{label}</span>
                {n ? <span className={cn("ui-count ml-auto", active ? "bg-white/55 text-brand-foreground" : tone === "amber" ? "tone-amber" : "bg-foreground/[0.06]")}>{n}</span> : null}
              </Link>
            );
          })}
        </div>
      ))}

      <div className="mt-auto pt-3">
        <div className="flex items-center gap-2.5 rounded-[14px] bg-card px-2.5 py-2 shadow-card">
          <span className="flex size-8 shrink-0 items-center justify-center rounded-full bg-brand text-[13px] font-medium text-brand-foreground">{OWNER_LABEL.charAt(0).toUpperCase()}</span>
          <span className="min-w-0 flex-1">
            <span className="block truncate text-[13px] font-medium leading-4 text-foreground">{OWNER_LABEL}</span>
            <span className="mt-0.5 flex items-center gap-1.5 text-[11.5px] leading-4 text-muted-foreground" data-tip={demo ? "Reading data/budget-demo.db: made-up money, safe to play with" : "Reading data/budget.db: your real money"}>
              <span className={cn("size-1.5 shrink-0 rounded-full", demo ? "fill-tone-amber" : "fill-tone-green")} />
              {demo ? "Demo data" : "Live data"} · v0.1
            </span>
          </span>
        </div>
      </div>
    </nav>
  );
}
