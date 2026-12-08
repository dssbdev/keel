import fs from "node:fs";
import path from "node:path";
import { WALLET_KINDS, type WalletKind } from "@bt/schema";

// What is personal to one Keel install lives in config/keel.config.json, which is
// git-ignored; config.example/ is the committed sample. Code reads anything personal from
// here and falls back to the neutral defaults below, so no name, bank or place is ever
// written into a source file. The file and every key in it are optional.
//
// Where the file is looked for: KEEL_CONFIG when it is set (a path; "none" means run on the
// defaults), else config/keel.config.json in the repo root (the folder above the working
// directory that holds pnpm-workspace.yaml). It is read once per process.

export type ConfigWallet = { name: string; kind: WalletKind; scope?: "food" };
export type MunicipalHoliday = { name: string; month: number; day: number };
export type ConfigBonus = { name: string; amountCents: number | null; months: number[] };

export type KeelConfig = {
  /** The name of the person whose money this is. null: "You" in the app, "the owner" for Claude. */
  owner: string | null;
  /** Default labels for Settings → Claude accounts (one per Claude subscription). */
  claudeAccounts: string[];
  /** The wallets a fresh database starts with. */
  wallets: ConfigWallet[];
  /** The scheduled bonus stream a fresh database starts with. */
  bonus: ConfigBonus;
  /** The local holiday that Settings → Calendar can observe besides the national ones. */
  municipalHoliday: MunicipalHoliday | null;
};

export const CONFIG_DEFAULTS: KeelConfig = {
  owner: null,
  claudeAccounts: [],
  wallets: [
    { name: "Bank", kind: "bank" },
    { name: "Meal card", kind: "meal_card", scope: "food" },
    { name: "Cash", kind: "cash" },
  ],
  bonus: { name: "Bonus", amountCents: null, months: [] },
  municipalHoliday: null,
};

const KEYS = Object.keys(CONFIG_DEFAULTS);

function rootAbove(from: string): string | null {
  let dir = path.resolve(from);
  for (;;) {
    if (fs.existsSync(path.join(dir, "pnpm-workspace.yaml"))) return dir;
    const up = path.dirname(dir);
    if (up === dir) return null;
    dir = up;
  }
}

/** The config file in use, or null when Keel runs on the defaults. */
export function configFile(): string | null {
  const given = process.env.KEEL_CONFIG?.trim();
  if (given) return given.toLowerCase() === "none" ? null : path.resolve(given);
  const root = rootAbove(process.cwd());
  const file = root ? path.join(root, "config", "keel.config.json") : null;
  return file && fs.existsSync(file) ? file : null;
}

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const isName = (v: unknown): v is string => typeof v === "string" && v.trim().length > 0 && v.length <= 60;
const isInt = (v: unknown, min: number, max: number): v is number => typeof v === "number" && Number.isInteger(v) && v >= min && v <= max;

/** Checks a parsed config file and fills the defaults. Throws one error listing every problem. */
export function parseConfig(raw: unknown, file = "config"): KeelConfig {
  const bad: string[] = [];
  if (!isObj(raw)) throw new Error(`keel config: ${file} must hold a JSON object`);
  for (const k of Object.keys(raw)) if (!KEYS.includes(k)) bad.push(`unknown key "${k}" (known: ${KEYS.join(", ")})`);
  const out = structuredClone(CONFIG_DEFAULTS);

  if (raw.owner != null) {
    if (isName(raw.owner)) out.owner = raw.owner.trim();
    else bad.push("owner: a name of up to 60 characters, or null");
  }
  if (raw.claudeAccounts !== undefined) {
    if (Array.isArray(raw.claudeAccounts) && raw.claudeAccounts.every((l) => isName(l) && !l.includes("·"))) out.claudeAccounts = raw.claudeAccounts.map((l: string) => l.trim());
    else bad.push("claudeAccounts: a list of labels (no · in a label)");
  }
  if (raw.wallets !== undefined) {
    const ws = raw.wallets;
    const okWallet = (w: unknown): w is ConfigWallet => isObj(w) && isName(w.name) && WALLET_KINDS.includes(w.kind as WalletKind) && (w.scope === undefined || w.scope === "food") && Object.keys(w).every((k) => ["name", "kind", "scope"].includes(k));
    if (Array.isArray(ws) && ws.length > 0 && ws.every(okWallet)) out.wallets = ws.map((w) => ({ name: w.name.trim(), kind: w.kind, ...(w.scope ? { scope: w.scope } : {}) }));
    else bad.push(`wallets: a non-empty list of { name, kind, scope? } with kind one of ${WALLET_KINDS.join(", ")} and scope "food" for a meal card`);
  }
  if (raw.bonus !== undefined) {
    const b = raw.bonus;
    if (isObj(b) && isName(b.name) && (b.amountCents == null || isInt(b.amountCents, 0, 1e9)) && (b.months === undefined || (Array.isArray(b.months) && b.months.every((m) => isInt(m, 1, 12)))))
      out.bonus = { name: b.name.trim(), amountCents: (b.amountCents as number | null | undefined) ?? null, months: [...new Set((b.months as number[] | undefined) ?? [])].sort((x, y) => x - y) };
    else bad.push("bonus: { name, amountCents (whole cents or null), months (1-12) }");
  }
  if (raw.municipalHoliday != null) {
    const m = raw.municipalHoliday;
    if (isObj(m) && isName(m.name) && isInt(m.month, 1, 12) && isInt(m.day, 1, 31)) out.municipalHoliday = { name: m.name.trim(), month: m.month, day: m.day };
    else bad.push("municipalHoliday: { name, month (1-12), day (1-31) }, or null");
  }
  if (bad.length) throw new Error(`keel config: ${file} is not valid:\n${bad.map((b) => `  - ${b}`).join("\n")}`);
  return out;
}

let loaded: KeelConfig | undefined;

/** The install's configuration, read once per process. */
export function config(): KeelConfig {
  if (loaded) return loaded;
  const file = configFile();
  if (!file) return (loaded = structuredClone(CONFIG_DEFAULTS));
  let raw: unknown;
  try {
    raw = JSON.parse(fs.readFileSync(file, "utf8").replace(/^﻿/, ""));
  } catch (e) {
    throw new Error(`keel config: cannot read ${file}: ${(e as Error).message}`);
  }
  return (loaded = parseConfig(raw, file));
}

/** The owner's name where one has to show in the app: "You" when the config names nobody. */
export const ownerLabel = (): string => config().owner ?? "You";
/** The owner as Claude is told about them: the name, or "the owner". */
export const ownerForClaude = (): string => config().owner ?? "the owner";

/** Fills the {owner} / {Owner} placeholders of a text written for Claude. */
export function nameOwner(text: string): string {
  const who = ownerForClaude();
  return text.replaceAll("{owner}", who).replaceAll("{Owner}", who.charAt(0).toUpperCase() + who.slice(1));
}
