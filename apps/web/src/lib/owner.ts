// The owner's name, from config/keel.config.json through next.config.ts (which inlines it, so
// server and client components read the same value). No name in the config: "You".
export const OWNER: string | null = process.env.NEXT_PUBLIC_KEEL_OWNER?.trim() || null;
export const OWNER_LABEL: string = OWNER ?? "You";
