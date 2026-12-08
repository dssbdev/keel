import type { WalletKind } from "@bt/schema";
import { OWNER_LABEL } from "@/lib/owner";
import { cn } from "@/lib/utils";
import { identityColor, initials } from "@/lib/style";
import { IconActivity, IconCard, IconCoins, IconPortfolio, IconSavings, IconSpark, IconWallet } from "@/components/icons";

export { identityColor };

// Identity marks (DESIGN.md: "every merchant wears a MerchantMark, every wallet and instrument
// a mark of its own"). Marks are soft rounded squares tinted with the entity's own colour,
// which comes from its name (identityColor), so Continente has the same colour on every page.
// The owner is a round avatar; Claude is IconSpark in a violet tile, never gold. Server-safe.
// Every mark carries data-tip = the name.

const AVATAR_SIZE = { xs: "size-4 text-[8px]", sm: "size-5 text-[9px]", md: "size-[26px] text-[10.5px]", lg: "size-10 text-[15px]" } as const;

/** A person: a colour circle with white initials. 26px in rows, 20px inline, 16px in a meta line, 40px in headers. */
export function Avatar({ name, size = "md", className }: { name: string; size?: keyof typeof AVATAR_SIZE; className?: string }) {
  return (
    <span
      data-tip={name}
      className={cn("inline-flex shrink-0 select-none items-center justify-center rounded-full font-medium leading-none tracking-tight text-white", AVATAR_SIZE[size], className)}
      style={{ backgroundColor: identityColor(name) }}
    >
      {initials(name)}
    </span>
  );
}

const MARK_SIZE = { xs: "size-5 rounded-[6px] text-[9px] [&>svg]:size-3", sm: "size-7 rounded-[9px] text-[11.5px] [&>svg]:size-4", md: "size-9 rounded-[11px] text-[13.5px] [&>svg]:size-[18px]", lg: "size-11 rounded-[13px] text-[16px] [&>svg]:size-5" } as const;
export type MarkSize = keyof typeof MARK_SIZE;

/** The shared tinted square: the entity's colour at low alpha behind its own ink. */
function Mark({ name, color, size, className, children }: { name: string; color: string; size: MarkSize; className?: string; children: React.ReactNode }) {
  return (
    <span
      data-tip={name}
      aria-hidden
      className={cn(
        "inline-flex shrink-0 select-none items-center justify-center font-medium leading-none tracking-tight",
        "bg-[color-mix(in_srgb,var(--mark)_14%,var(--card))] text-[var(--mark)] dark:bg-[color-mix(in_srgb,var(--mark)_26%,var(--card))] dark:text-[color-mix(in_srgb,var(--mark)_45%,white)]",
        MARK_SIZE[size],
        className,
      )}
      style={{ "--mark": color } as React.CSSProperties}
    >
      {children}
    </span>
  );
}

/** A merchant or payee: its first letter(s) on a tint of its colour. 28px in rows and side
 *  cards, 36px in two-line list rows, 44px in a detail header, 20px inline. */
export function MerchantMark({ name, size = "sm", className }: { name: string; size?: MarkSize; className?: string }) {
  return (
    <Mark name={name} color={identityColor(name)} size={size} className={className}>
      {initials(name, true)}
    </Mark>
  );
}

const WALLET_ICON: Record<WalletKind, typeof IconWallet> = { bank: IconWallet, savings: IconSavings, meal_card: IconCard, cash: IconCoins, broker: IconPortfolio, other: IconWallet };

/** A wallet: the glyph of its kind (card for the meal card, coins for cash) in its name's colour. */
export function WalletMark({ name, kind, size = "sm", className }: { name: string; kind: WalletKind | string; size?: MarkSize; className?: string }) {
  const Icon = WALLET_ICON[kind as WalletKind] ?? IconWallet;
  return (
    <Mark name={name} color={identityColor(name)} size={size} className={className}>
      <Icon />
    </Mark>
  );
}

/** A portfolio instrument: its ticker's first two letters (else the name's initials) in its colour. */
export function InstrumentMark({ name, ticker, size = "sm", className }: { name: string; ticker?: string | null; size?: MarkSize; className?: string }) {
  const letters = ticker ? ticker.replace(/[^\p{L}\d]/gu, "").slice(0, 2).toUpperCase() : initials(name, true);
  return (
    <Mark name={ticker ? `${name} (${ticker})` : name} color={identityColor(ticker || name)} size={size} className={className}>
      {letters}
    </Mark>
  );
}

const CLAUDE_SIZE = { xs: "size-4 rounded-[5px] [&>svg]:size-2.5", sm: "size-5 rounded-[6px] [&>svg]:size-3", md: "size-[26px] rounded-[8px] [&>svg]:size-3.5", lg: "size-7 rounded-[9px] [&>svg]:size-4" } as const;

/** Claude: IconSpark in a violet tile. Anything Claude wrote carries it with "Claude · <client>"
 *  (fmtActor) as its data-tip. Never gold, never an avatar. */
export function ClaudeMark({ client, size = "md", className }: { client?: string | null; size?: keyof typeof CLAUDE_SIZE; className?: string }) {
  return (
    <span data-tip={client ?? "Claude"} className={cn("tone-violet inline-flex shrink-0 items-center justify-center", CLAUDE_SIZE[size], className)}>
      <IconSpark />
    </span>
  );
}

/** Who made a change: the owner's avatar, Claude's violet spark, a gray tile for the system
 *  (expected entries, schedules). `md` (26px) starts a row; `sm` (16px) sits in a meta line.
 *  Pass `label` (fmtActor's "Claude · Claude Code") for the tooltip. */
export function ActorMark({ actor, label, size = "md", className }: { actor: string; label?: string; size?: "sm" | "md"; className?: string }) {
  if (actor === "owner") return <Avatar name={OWNER_LABEL} size={size === "sm" ? "xs" : "md"} className={className} />;
  if (actor === "claude") return <ClaudeMark client={label} size={size === "sm" ? "xs" : "md"} className={className} />;
  return (
    <span data-tip={label ?? "System"} className={cn("tone-gray inline-flex shrink-0 items-center justify-center", CLAUDE_SIZE[size === "sm" ? "xs" : "md"], className)}>
      <IconActivity />
    </span>
  );
}
