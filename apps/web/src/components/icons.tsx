// Hand-inlined icons (Beacon's rule: no icon dependency for a few dozen glyphs).
// 24×24 viewBox, stroke 1.6, sized and coloured by className.

type P = { className?: string };

function Svg({ children, className }: { children: React.ReactNode; className?: string }) {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" className={className} aria-hidden>
      {children}
    </svg>
  );
}

/** App mark: a small boat on an even keel (mast, sail, hull, keel). */
export function IconMark({ className }: P) {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className={className} aria-hidden>
      <path d="M12 4.6 17 11.4H12Z" fill="currentColor" stroke="none" />
      <path d="M12 3.6v9" />
      <path d="M3.8 12.9h16.4l-2.3 3.9a1.5 1.5 0 0 1-1.3.7H7.4a1.5 1.5 0 0 1-1.3-.7Z" />
      <path d="M12 17.6v3" />
    </svg>
  );
}

export function IconOverview({ className }: P) {
  return (
    <Svg className={className}>
      <rect x="3.5" y="3.5" width="7" height="9" rx="1.8" />
      <rect x="13.5" y="3.5" width="7" height="5" rx="1.8" />
      <rect x="13.5" y="11.5" width="7" height="9" rx="1.8" />
      <rect x="3.5" y="15.5" width="7" height="5" rx="1.8" />
    </Svg>
  );
}

export function IconStore({ className }: P) {
  return (
    <Svg className={className}>
      <path d="M4 9.5 5.3 4.5h13.4L20 9.5" />
      <path d="M4 9.5a2.7 2.7 0 0 0 5.3 0 2.7 2.7 0 0 0 5.4 0 2.7 2.7 0 0 0 5.3 0" />
      <path d="M5.5 11.8V20h13v-8.2M10 20v-4.5h4V20" />
    </Svg>
  );
}

export function IconBan({ className }: P) {
  return (
    <Svg className={className}>
      <circle cx="12" cy="12" r="8.5" />
      <path d="m6 6 12 12" />
    </Svg>
  );
}

export function IconFunnel({ className }: P) {
  return (
    <Svg className={className}>
      <path d="M4 5.5h16M6.5 10h11M9 14.5h6M11 19h2" />
    </Svg>
  );
}

export function IconChart({ className }: P) {
  return (
    <Svg className={className}>
      <path d="M4 4v15a1 1 0 0 0 1 1h15" />
      <path d="M8 16v-5M12.5 16V7.5M17 16v-3" />
    </Svg>
  );
}

export function IconSun({ className }: P) {
  return (
    <Svg className={className}>
      <circle cx="12" cy="12" r="4" />
      <path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4" />
    </Svg>
  );
}

export function IconMoon({ className }: P) {
  return (
    <Svg className={className}>
      <path d="M20 14.5A8.5 8.5 0 0 1 9.5 4a8.5 8.5 0 1 0 10.5 10.5Z" />
    </Svg>
  );
}

export function IconCheck({ className }: P) {
  return (
    <Svg className={className}>
      <path d="M5 12.5l4.2 4.2L19 7" />
    </Svg>
  );
}

export function IconClose({ className }: P) {
  return (
    <Svg className={className}>
      <path d="M6 6l12 12M18 6 6 18" />
    </Svg>
  );
}

export function IconComment({ className }: P) {
  return (
    <Svg className={className}>
      <path d="M21 14.5a2 2 0 0 1-2 2H8l-4.5 4V5.5a2 2 0 0 1 2-2H19a2 2 0 0 1 2 2Z" />
    </Svg>
  );
}

export function IconStar({ className, filled }: P & { filled?: boolean }) {
  return (
    <svg viewBox="0 0 24 24" fill={filled ? "currentColor" : "none"} stroke="currentColor" strokeWidth="1.6" strokeLinejoin="round" className={className} aria-hidden>
      <path d="m12 3.6 2.6 5.3 5.8.8-4.2 4.1 1 5.8L12 16.9l-5.2 2.7 1-5.8-4.2-4.1 5.8-.8Z" />
    </svg>
  );
}

export function IconMail({ className }: P) {
  return (
    <Svg className={className}>
      <rect x="3.5" y="5.5" width="17" height="13" rx="2" />
      <path d="m4 7 8 6 8-6" />
    </Svg>
  );
}

export function IconChat({ className }: P) {
  return (
    <Svg className={className}>
      <path d="M4 18.5V6.8A2.3 2.3 0 0 1 6.3 4.5h11.4A2.3 2.3 0 0 1 20 6.8v7.4a2.3 2.3 0 0 1-2.3 2.3H8.6L4 20Z" />
    </Svg>
  );
}

export function IconExternal({ className }: P) {
  return (
    <Svg className={className}>
      <path d="M14 4.5h5.5V10M19.5 4.5 11 13M9.5 5.5H6a2 2 0 0 0-2 2V18a2 2 0 0 0 2 2h10.5a2 2 0 0 0 2-2v-3.5" />
    </Svg>
  );
}

export function IconClock({ className }: P) {
  return (
    <Svg className={className}>
      <circle cx="12" cy="12" r="8.5" />
      <path d="M12 7.5V12l3 1.8" />
    </Svg>
  );
}

export function IconAlert({ className }: P) {
  return (
    <Svg className={className}>
      <circle cx="12" cy="12" r="8.5" />
      <path d="M12 7.8v4.9M12 16h.01" />
    </Svg>
  );
}

export function IconInfo({ className }: P) {
  return (
    <Svg className={className}>
      <circle cx="12" cy="12" r="8.5" />
      <path d="M12 11.3v4.9M12 8h.01" />
    </Svg>
  );
}

export function IconUndo({ className }: P) {
  return (
    <Svg className={className}>
      <path d="M9 14 4.5 9.5 9 5" />
      <path d="M4.5 9.5H15a4.5 4.5 0 0 1 0 9h-3.5" />
    </Svg>
  );
}

/** Recurring: bills, subscriptions, split rules, transfers that come back every period. */
export function IconRepeat({ className }: P) {
  return (
    <Svg className={className}>
      <path d="M17 3.5 20.5 7 17 10.5M20.5 7H8a4.5 4.5 0 0 0-4.5 4.5V12M7 20.5 3.5 17 7 13.5M3.5 17H16a4.5 4.5 0 0 0 4.5-4.5V12" />
    </Svg>
  );
}

export function IconArrowRight({ className }: P) {
  return (
    <Svg className={className}>
      <path d="M4.5 12h15M13.5 6l6 6-6 6" />
    </Svg>
  );
}

export function IconPin({ className }: P) {
  return (
    <Svg className={className}>
      <path d="M12 21s-6.5-5.6-6.5-11a6.5 6.5 0 0 1 13 0c0 5.4-6.5 11-6.5 11Z" />
      <circle cx="12" cy="10" r="2.4" />
    </Svg>
  );
}

export function IconImage({ className }: P) {
  return (
    <Svg className={className}>
      <rect x="3.5" y="4.5" width="17" height="15" rx="2" />
      <circle cx="9" cy="10" r="1.8" />
      <path d="m20.5 15.5-4.5-4.5-8 8.5" />
    </Svg>
  );
}

export function IconHourglass({ className }: P) {
  return (
    <Svg className={className}>
      <path d="M6.5 3.5h11M6.5 20.5h11" />
      <path d="M7.5 3.5v3.2c0 1.2.6 2.3 1.6 3L12 12l2.9-2.3c1-.7 1.6-1.8 1.6-3V3.5M7.5 20.5v-3.2c0-1.2.6-2.3 1.6-3L12 12l2.9 2.3c1 .7 1.6 1.8 1.6 3v3.2" />
    </Svg>
  );
}

export function IconSend({ className }: P) {
  return (
    <Svg className={className}>
      <path d="M20.5 3.5 10 14M20.5 3.5 14 20.5 10 14 3.5 10Z" />
    </Svg>
  );
}

export function IconCopy({ className }: P) {
  return (
    <Svg className={className}>
      <rect x="9" y="9" width="11.5" height="11.5" rx="2" />
      <path d="M5.5 15H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h8a2 2 0 0 1 2 2v.5" />
    </Svg>
  );
}

export function IconToday({ className }: P) {
  return (
    <Svg className={className}>
      <rect x="3.5" y="5" width="17" height="15.5" rx="2.2" />
      <path d="M3.5 9.5h17M8 3v3.5M16 3v3.5" />
      <circle cx="12" cy="14.6" r="1.9" fill="currentColor" stroke="none" />
    </Svg>
  );
}

export function IconUsers({ className }: P) {
  return (
    <Svg className={className}>
      <circle cx="9" cy="8.5" r="3.3" />
      <path d="M3 19.5c.6-3.2 3-5 6-5s5.4 1.8 6 5" />
      <path d="M15.5 5.6a3.2 3.2 0 0 1 0 6M17.5 14.8c1.9.6 3.1 2.2 3.5 4.7" />
    </Svg>
  );
}

export function IconBrowser({ className }: P) {
  return (
    <Svg className={className}>
      <rect x="3" y="4.5" width="18" height="15" rx="2" />
      <path d="M3 8.5h18M6 6.5h.01M8.5 6.5h.01" />
      <path d="M7 12.5h6M7 15.5h10" />
    </Svg>
  );
}

export function IconFlag({ className }: P) {
  return (
    <Svg className={className}>
      <path d="M5.5 21V4" />
      <path d="M5.5 4.5h10.8l-2 3.8 2 3.7H5.5" />
    </Svg>
  );
}

export function IconPlus({ className }: P) {
  return (
    <Svg className={className}>
      <path d="M12 5v14M5 12h14" />
    </Svg>
  );
}

export function IconMinus({ className }: P) {
  return (
    <Svg className={className}>
      <path d="M5 12h14" />
    </Svg>
  );
}

export function IconSearch({ className }: P) {
  return (
    <Svg className={className}>
      <circle cx="11" cy="11" r="6.5" />
      <path d="m20 20-4.2-4.2" />
    </Svg>
  );
}

export function IconPencil({ className }: P) {
  return (
    <Svg className={className}>
      <path d="M4 20h4L19.3 8.7a2.1 2.1 0 0 0 0-3L18.3 4.7a2.1 2.1 0 0 0-3 0L4 16Z" />
      <path d="m13.5 6.5 4 4" />
    </Svg>
  );
}

export function IconArrowLeft({ className }: P) {
  return (
    <Svg className={className}>
      <path d="M19 12H5M11 6l-6 6 6 6" />
    </Svg>
  );
}

export function IconCalendar({ className }: P) {
  return (
    <Svg className={className}>
      <rect x="3.5" y="5" width="17" height="15.5" rx="2.2" />
      <path d="M3.5 9.5h17M8 3v3.5M16 3v3.5M8 13.5h2M14 13.5h2M8 16.8h2" />
    </Svg>
  );
}

export function IconGlobe({ className }: P) {
  return (
    <Svg className={className}>
      <circle cx="12" cy="12" r="8.5" />
      <path d="M3.5 12h17M12 3.5c2.3 2.4 3.4 5.2 3.4 8.5s-1.1 6.1-3.4 8.5c-2.3-2.4-3.4-5.2-3.4-8.5s1.1-6.1 3.4-8.5Z" />
    </Svg>
  );
}

export function IconDots({ className }: P) {
  return (
    <Svg className={className}>
      <circle cx="5.5" cy="12" r="1.3" fill="currentColor" stroke="none" />
      <circle cx="12" cy="12" r="1.3" fill="currentColor" stroke="none" />
      <circle cx="18.5" cy="12" r="1.3" fill="currentColor" stroke="none" />
    </Svg>
  );
}

export function IconInbox({ className }: P) {
  return (
    <Svg className={className}>
      <path d="M3.5 13.5 6 5.5h12l2.5 8V18a2 2 0 0 1-2 2h-13a2 2 0 0 1-2-2Z" />
      <path d="M3.5 13.5h4.3l1.4 2.5h5.6l1.4-2.5h4.3" />
    </Svg>
  );
}

export function IconBuilding({ className }: P) {
  return (
    <Svg className={className}>
      <path d="M4.5 20.5V5.8c0-.7.5-1.3 1.2-1.3h7.6c.7 0 1.2.6 1.2 1.3v14.7" />
      <path d="M14.5 9.5h3.8c.7 0 1.2.6 1.2 1.3v9.7M3 20.5h18" />
      <path d="M8 8.5h3M8 12h3M8 15.5h3" />
    </Svg>
  );
}

export function IconFolder({ className }: P) {
  return (
    <Svg className={className}>
      <path d="M3.5 7.2c0-1 .8-1.7 1.7-1.7h4.1l1.9 2.2h7.6c1 0 1.7.8 1.7 1.7v8.4c0 1-.8 1.7-1.7 1.7H5.2c-1 0-1.7-.8-1.7-1.7Z" />
    </Svg>
  );
}

export function IconCode({ className }: P) {
  return (
    <Svg className={className}>
      <path d="m8.5 7-5 5 5 5M15.5 7l5 5-5 5M13.5 4.5l-3 15" />
    </Svg>
  );
}

export function IconNote({ className }: P) {
  return (
    <Svg className={className}>
      <path d="M6 3.5h8.5l3.5 3.5v12.3c0 .7-.5 1.2-1.2 1.2H6c-.7 0-1.2-.5-1.2-1.2V4.7c0-.7.5-1.2 1.2-1.2Z" />
      <path d="M14 3.5V7.5h4M8 11.5h8M8 15h5.5" />
    </Svg>
  );
}

/** Claude's mark in this app: a four-point spark. Always in a violet tile, never gold. */
export function IconSpark({ className }: P) {
  return (
    <Svg className={className}>
      <path d="M12 3.5c.5 4.4 2.6 6.5 7 7-4.4.5-6.5 2.6-7 7-.5-4.4-2.6-6.5-7-7 4.4-.5 6.5-2.6 7-7Z" />
      <path d="M18.5 16.5c.2 1.4.9 2.1 2.3 2.3-1.4.2-2.1.9-2.3 2.3-.2-1.4-.9-2.1-2.3-2.3 1.4-.2 2.1-.9 2.3-2.3Z" />
    </Svg>
  );
}

export function IconActivity({ className }: P) {
  return (
    <Svg className={className}>
      <path d="M3 12h3.8l2.4-6.5 5.6 13 2.4-6.5H21" />
    </Svg>
  );
}

export function IconUpload({ className }: P) {
  return (
    <Svg className={className}>
      <path d="M12 15.5V4M7.5 8.5 12 4l4.5 4.5" />
      <path d="M4.5 14.5v3.8c0 .7.5 1.2 1.2 1.2h12.6c.7 0 1.2-.5 1.2-1.2v-3.8" />
    </Svg>
  );
}

export function IconSettings({ className }: P) {
  return (
    <Svg className={className}>
      <path d="M4 7h9M17 7h3M4 17h3M11 17h9" />
      <circle cx="15" cy="7" r="2" />
      <circle cx="9" cy="17" r="2" />
    </Svg>
  );
}

export function IconLink({ className }: P) {
  return (
    <Svg className={className}>
      <path d="M10.2 13.8a3.6 3.6 0 0 0 5.1 0l3-3a3.6 3.6 0 0 0-5.1-5.1l-1 1" />
      <path d="M13.8 10.2a3.6 3.6 0 0 0-5.1 0l-3 3a3.6 3.6 0 0 0 5.1 5.1l1-1" />
    </Svg>
  );
}

export function IconTarget({ className }: P) {
  return (
    <Svg className={className}>
      <circle cx="12" cy="12" r="8.5" />
      <circle cx="12" cy="12" r="4.5" />
      <circle cx="12" cy="12" r=".9" fill="currentColor" />
    </Svg>
  );
}

export function IconColumns({ className }: P) {
  return (
    <Svg className={className}>
      <rect x="3.5" y="4.5" width="4.6" height="15" rx="1.4" />
      <rect x="9.7" y="4.5" width="4.6" height="10" rx="1.4" />
      <rect x="15.9" y="4.5" width="4.6" height="6.5" rx="1.4" />
    </Svg>
  );
}

export function IconPhone({ className }: P) {
  return (
    <Svg className={className}>
      <path d="M5.5 4h3l1.5 4-2 1.3a10 10 0 0 0 6.7 6.7L16 14l4 1.5v3c0 .8-.7 1.5-1.5 1.5A15 15 0 0 1 4 5.5C4 4.7 4.7 4 5.5 4Z" />
    </Svg>
  );
}

export function IconTrash({ className }: P) {
  return (
    <Svg className={className}>
      <path d="M4.5 6.5h15M9.5 6.5V4.8c0-.5.4-.8.8-.8h3.4c.5 0 .8.4.8.8v1.7M6.5 6.5l.8 12.3c0 .7.6 1.2 1.2 1.2h7c.7 0 1.2-.5 1.2-1.2l.8-12.3" />
    </Svg>
  );
}

export function IconChevronRight({ className }: P) {
  return (
    <Svg className={className}>
      <path d="M9.5 5.5 16 12l-6.5 6.5" />
    </Svg>
  );
}

export function IconChevronLeft({ className }: P) {
  return (
    <Svg className={className}>
      <path d="M14.5 5.5 8 12l6.5 6.5" />
    </Svg>
  );
}

export function IconChevronDown({ className }: P) {
  return (
    <Svg className={className}>
      <path d="M5.5 9.5 12 16l6.5-6.5" />
    </Svg>
  );
}

export function IconWeek({ className }: P) {
  return (
    <Svg className={className}>
      <path d="M21 11V6.5a2 2 0 0 0-2-2H5a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h5" />
      <path d="M3 9.5h18M8 2.5v4M16 2.5v4" />
      <circle cx="17" cy="17" r="4.5" />
      <path d="M17 15v2l1.3 1" />
    </Svg>
  );
}

export function IconMonth({ className }: P) {
  return (
    <Svg className={className}>
      <rect x="3" y="4.5" width="18" height="16" rx="2" />
      <path d="M3 9.5h18M8 2.5v4M16 2.5v4" />
      <path d="M8 13.5h.01M12 13.5h.01M16 13.5h.01M8 17h.01M12 17h.01" />
    </Svg>
  );
}

export function IconBell({ className }: P) {
  return (
    <Svg className={className}>
      <path d="M6 16.5V11a6 6 0 0 1 12 0v5.5l1.5 1.5h-15Z" />
      <path d="M10 20.5a2.2 2.2 0 0 0 4 0" />
    </Svg>
  );
}

export function IconEuro({ className }: P) {
  return (
    <Svg className={className}>
      <path d="M17.5 6.5A6.5 6.5 0 1 0 17.5 17.5" />
      <path d="M4.5 10.5h9M4.5 13.5h9" />
    </Svg>
  );
}

export function IconSheet({ className }: P) {
  return (
    <Svg className={className}>
      <rect x="4" y="4" width="16" height="16" rx="2" />
      <path d="M4 9.5h16M4 14.5h16M10 9.5V20" />
    </Svg>
  );
}

// ── Keel: money glyphs (same 24×24 grid, stroke 1.6) ────────────────────────

/** A wallet: where money sits (the bank account, the meal card, cash). */
export function IconWallet({ className }: P) {
  return (
    <Svg className={className}>
      <path d="M17.5 7.5V6a1.5 1.5 0 0 0-1.5-1.5H6.2A2.7 2.7 0 0 0 3.5 7.2" />
      <rect x="3.5" y="7.5" width="17" height="12" rx="2.2" />
      <path d="M20.5 11.5h-3.3a2 2 0 0 0 0 4h3.3" />
    </Svg>
  );
}

/** A goal: a target with the arrow's tail sticking out. */
export function IconGoal({ className }: P) {
  return (
    <Svg className={className}>
      <circle cx="11" cy="13" r="7.5" />
      <circle cx="11" cy="13" r="3.5" />
      <path d="M11 13 19.5 4.5M16.8 3.8v3.4h3.4" />
    </Svg>
  );
}

/** A trip (seen from above). */
export function IconPlane({ className }: P) {
  return (
    <Svg className={className}>
      <path d="M12 3c.9 0 1.5.8 1.5 1.8v4.7l7 4v2l-7-2v4l2 1.5V21L12 20l-3.5 1v-2l2-1.5v-4l-7 2v-2l7-4V4.8C10.5 3.8 11.1 3 12 3Z" />
    </Svg>
  );
}

/** A till receipt: spending, one transaction. */
export function IconReceipt({ className }: P) {
  return (
    <Svg className={className}>
      <path d="M6 3.5h12v17l-2-1.3-2 1.3-2-1.3-2 1.3-2-1.3-2 1.3Z" />
      <path d="M9 8h6M9 11.5h6M9 15h3.5" />
    </Svg>
  );
}

/** A payment card (the meal card is one). */
export function IconCard({ className }: P) {
  return (
    <Svg className={className}>
      <rect x="3" y="5.5" width="18" height="13" rx="2.2" />
      <path d="M3 9.5h18M6.5 14.5h3.5" />
    </Svg>
  );
}

export function IconTrendUp({ className }: P) {
  return (
    <Svg className={className}>
      <path d="M3.5 17 9.5 11l4 4 7-7.5" />
      <path d="M15.5 7.5h5v5" />
    </Svg>
  );
}

export function IconTrendDown({ className }: P) {
  return (
    <Svg className={className}>
      <path d="M3.5 7 9.5 13l4-4 7 7.5" />
      <path d="M15.5 16.5h5v-5" />
    </Svg>
  );
}

/** Bills and subscriptions: a bill with its due clock. */
export function IconBills({ className }: P) {
  return (
    <Svg className={className}>
      <path d="M11 20.5H6.5A1.5 1.5 0 0 1 5 19V5a1.5 1.5 0 0 1 1.5-1.5h8l4 4V10" />
      <path d="M14.5 3.5v4h4M8.5 9h4M8.5 12.5h2.5" />
      <circle cx="16.5" cy="16.5" r="4" />
      <path d="M16.5 14.8v1.9l1.2.8" />
    </Svg>
  );
}

/** The portfolio: a pie with one slice pulled out. */
export function IconPortfolio({ className }: P) {
  return (
    <Svg className={className}>
      <path d="M20.5 13A8.5 8.5 0 1 1 11 3.5" />
      <path d="M14 3.6a7 7 0 0 1 6.4 6.4H14Z" />
    </Svg>
  );
}

/** Net worth: the layers of what the owner has (liquid, invested, items). */
export function IconWorth({ className }: P) {
  return (
    <Svg className={className}>
      <path d="m12 3.5 8.5 4.5-8.5 4.5L3.5 8Z" />
      <path d="m3.5 12 8.5 4.5 8.5-4.5" />
      <path d="m3.5 16 8.5 4.5 8.5-4.5" />
    </Svg>
  );
}

/** The tax year: a form with a percent sign. */
export function IconTax({ className }: P) {
  return (
    <Svg className={className}>
      <path d="M14 3.5H7A1.5 1.5 0 0 0 5.5 5v14A1.5 1.5 0 0 0 7 20.5h10a1.5 1.5 0 0 0 1.5-1.5V8Z" />
      <path d="M14 3.5V8h4.5M9 16.5l6-6" />
      <circle cx="9.6" cy="11.1" r=".9" />
      <circle cx="14.4" cy="15.9" r=".9" />
    </Svg>
  );
}

/** Imports: statements dropping into the tray. */
export function IconImports({ className }: P) {
  return (
    <Svg className={className}>
      <path d="M12 3.5v9.5M8 9l4 4 4-4" />
      <path d="M3.5 14.5h4.3l1.4 2.5h5.6l1.4-2.5h4.3V19a1.5 1.5 0 0 1-1.5 1.5H5A1.5 1.5 0 0 1 3.5 19Z" />
    </Svg>
  );
}

/** Plans: a route from here to a flag (goals, the wishlist, advances). */
export function IconPlans({ className }: P) {
  return (
    <Svg className={className}>
      <circle cx="6" cy="18" r="2.2" />
      <path d="M8.2 18H15a3 3 0 0 0 0-6H9a3 3 0 0 1 0-6h4" />
      <path d="M17 10V3.5h3.5l-1 1.6 1 1.6H17" />
    </Svg>
  );
}

/** Cash, coins, a pile of money. */
export function IconCoins({ className }: P) {
  return (
    <Svg className={className}>
      <ellipse cx="12" cy="6.5" rx="7" ry="3" />
      <path d="M5 6.5v5c0 1.7 3.1 3 7 3s7-1.3 7-3v-5" />
      <path d="M5 11.5v5c0 1.7 3.1 3 7 3s7-1.3 7-3v-5" />
    </Svg>
  );
}

/** A piggy bank: savings. */
export function IconSavings({ className }: P) {
  return (
    <Svg className={className}>
      <path d="M19 10.5h1.5v3.5H18.6a7 7 0 0 1-2.1 2.6V19.5h-3v-1.8a8 8 0 0 1-3 0v1.8h-3v-2.9A6 6 0 0 1 4.5 11.5c0-3.3 3.1-5.5 7-5.5 1.3 0 2.5.2 3.5.7L17.5 5v3.3c.7.6 1.2 1.4 1.5 2.2Z" />
      <path d="M14.5 10.5h.01" />
    </Svg>
  );
}

/** A shopping bag: the wishlist, a purchase. */
export function IconBag({ className }: P) {
  return (
    <Svg className={className}>
      <path d="M5.5 7.5h13l-1 12a1.2 1.2 0 0 1-1.2 1H7.7a1.2 1.2 0 0 1-1.2-1Z" />
      <path d="M9 10V7a3 3 0 0 1 6 0v3" />
    </Svg>
  );
}

/** Moving money between wallets or buckets. */
export function IconTransfer({ className }: P) {
  return (
    <Svg className={className}>
      <path d="M4.5 8.5h15M15.5 4.5l4 4-4 4" />
      <path d="M19.5 15.5h-15M8.5 11.5l-4 4 4 4" />
    </Svg>
  );
}
