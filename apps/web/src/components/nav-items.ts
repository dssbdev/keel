import { IconBills, IconImports, IconMonth, IconPlans, IconPortfolio, IconReceipt, IconSettings, IconSpark, IconTax, IconToday, IconWorth } from "@/components/icons";

// One nav definition for the desktop rail, the phone tab bar and the search palette's
// "Jump to" list (SPEC §8 Shell). Money is the day-to-day; Plans is what the money is for;
// Admin holds imports, the tax year, Claude's page and settings.

/** The app's name (SPEC: "Keel", the working name). One place to change it. */
export const APP_NAME = "Keel";

/** review → Spending and the Imports badge · expected → Month · due → Bills (amber) · wishes → Plans. */
export type NavCounts = { review: number; expected: number; due: number; wishes: number };
export type NavItem = { href: string; label: string; icon: typeof IconToday; count?: keyof NavCounts; tone?: "amber" };

export const NAV: { label: string; items: NavItem[] }[] = [
  {
    label: "Money",
    items: [
      { href: "/", label: "Today", icon: IconToday },
      { href: "/month", label: "Month", icon: IconMonth, count: "expected" },
      { href: "/spending", label: "Spending", icon: IconReceipt, count: "review" },
      { href: "/bills", label: "Bills", icon: IconBills, count: "due", tone: "amber" },
    ],
  },
  {
    label: "Plans",
    items: [
      { href: "/plans", label: "Plans", icon: IconPlans, count: "wishes" },
      { href: "/portfolio", label: "Portfolio", icon: IconPortfolio },
      { href: "/worth", label: "Net worth", icon: IconWorth },
    ],
  },
  {
    label: "Admin",
    items: [
      { href: "/imports", label: "Imports", icon: IconImports, count: "review" },
      { href: "/tax", label: "Tax year", icon: IconTax },
      { href: "/claude", label: "Claude", icon: IconSpark },
      { href: "/settings", label: "Settings", icon: IconSettings },
    ],
  },
];

const ALL = NAV.flatMap((g) => g.items);
const item = (href: string) => ALL.find((i) => i.href === href)!;

/** The phone's bottom tabs (DESIGN.md): Today, Spending, Month, Plans; "More" opens the rest. */
export const TAB_ITEMS: NavItem[] = [item("/"), item("/spending"), item("/month"), item("/plans")];

export const isActive = (href: string, pathname: string) => (href === "/" ? pathname === "/" : pathname === href || pathname.startsWith(`${href}/`));
