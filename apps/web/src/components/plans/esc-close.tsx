"use client";

import { useEffect } from "react";
import { useRouter } from "next/navigation";

/** Esc closes the drawer (unless a dialog or the quick-add sheet sits on top of it). */
export function EscClose({ href }: { href: string }) {
  const router = useRouter();
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || document.querySelector("[aria-modal]")) return;
      router.push(href, { scroll: false });
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [href, router]);
  return null;
}
