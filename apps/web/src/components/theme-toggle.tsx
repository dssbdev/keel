"use client";

import { useEffect, useState } from "react";
import { IconMoon, IconSun } from "@/components/icons";
import { cn } from "@/lib/utils";

// Light / night switch. The stored choice wins over the system setting (the layout's
// inline script applies it before paint). `compact` is the icon button in the nav rail's
// header; the full row sits in the phone's More menu.
export function ThemeToggle({ compact = false, className }: { compact?: boolean; className?: string }) {
  const [dark, setDark] = useState<boolean | null>(null);
  useEffect(() => setDark(document.documentElement.classList.contains("dark")), []);

  function toggle() {
    const next = !dark;
    document.documentElement.classList.toggle("dark", next);
    try {
      localStorage.setItem("bt-theme", next ? "dark" : "light");
    } catch {}
    setDark(next);
  }

  const label = dark ? "Light theme" : "Night theme";
  const Icon = dark ? IconSun : IconMoon;

  if (compact)
    return (
      <button onClick={toggle} data-tip={label} aria-label={label} className={cn("ui-icon-btn", className)}>
        <Icon className="size-[17px]" />
      </button>
    );

  // `className` replaces the row's size (height, padding, type) rather than adding to it.
  return (
    <button
      onClick={toggle}
      aria-label={label}
      className={cn("flex w-full cursor-pointer items-center gap-2.5 rounded-[10px] transition-colors hover:bg-foreground/[0.05] hover:text-foreground", className ?? "h-[34px] px-2.5 text-[13.5px] text-sidebar-foreground")}
    >
      <Icon className="size-[18px] shrink-0" />
      {dark ? "Light" : "Night"}
    </button>
  );
}
