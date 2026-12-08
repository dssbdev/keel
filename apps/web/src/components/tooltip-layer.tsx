"use client";

import { useEffect, useState } from "react";

// One app-wide tooltip for every [data-tip] element (ported from Beacon): a single
// fixed node with event delegation, flips below the target near the viewport top.
export function TooltipLayer() {
  const [tip, setTip] = useState<{ text: string; x: number; y: number; below: boolean; key: number } | null>(null);

  useEffect(() => {
    let current: Element | null = null;
    const show = (el: Element) => {
      const text = el.getAttribute("data-tip");
      if (!text) return;
      const r = el.getBoundingClientRect();
      const below = r.top < 52;
      setTip({ text, x: Math.min(Math.max(r.left + r.width / 2, 16), window.innerWidth - 16), y: below ? r.bottom + 7 : r.top - 7, below, key: Date.now() });
    };
    const over = (e: MouseEvent) => {
      const el = (e.target as Element).closest?.("[data-tip]") ?? null;
      if (el === current) return;
      current = el;
      if (el) show(el);
      else setTip(null);
    };
    const hide = () => {
      current = null;
      setTip(null);
    };
    document.addEventListener("mouseover", over);
    document.addEventListener("scroll", hide, true);
    document.addEventListener("click", hide, true);
    return () => {
      document.removeEventListener("mouseover", over);
      document.removeEventListener("scroll", hide, true);
      document.removeEventListener("click", hide, true);
    };
  }, []);

  if (!tip) return null;
  return (
    <div
      key={tip.key}
      className="overlay-enter pointer-events-none fixed z-[100] max-w-[280px] whitespace-pre-line rounded-[8px] bg-ink px-2 py-1 text-[12px] leading-snug text-ink-foreground shadow-pop"
      style={{ left: tip.x, top: tip.y, transform: `translate(-50%, ${tip.below ? "0" : "-100%"})` }}
    >
      {tip.text}
    </div>
  );
}
