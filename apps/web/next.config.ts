import fs from "node:fs";
import path from "node:path";
import type { NextConfig } from "next";

// The owner's name from config/keel.config.json (KEEL_CONFIG points elsewhere; "none" or no
// file means no name), inlined as NEXT_PUBLIC_KEEL_OWNER so client components can show it
// (src/lib/owner.ts). packages/db/src/config.ts reads and checks the whole file.
function ownerName(): string {
  const given = process.env.KEEL_CONFIG?.trim();
  if (given?.toLowerCase() === "none") return "";
  const file = given ? path.resolve(given) : path.join(import.meta.dirname, "..", "..", "config", "keel.config.json");
  try {
    const owner = (JSON.parse(fs.readFileSync(file, "utf8").replace(/^\uFEFF/, "")) as { owner?: unknown }).owner;
    return typeof owner === "string" ? owner.trim() : "";
  } catch {
    return "";
  }
}

// Local-only money app. libsql ships a native binary: keep it out of the bundle.
const nextConfig: NextConfig = {
  serverExternalPackages: ["@libsql/client", "libsql"],
  turbopack: { root: path.join(import.meta.dirname, "..", "..") },
  devIndicators: false,
  env: { NEXT_PUBLIC_KEEL_OWNER: ownerName() },
  // `pnpm dev:demo` builds into .next-demo, so the demo and the real app can run side by side.
  distDir: process.env.BT_DIST_DIR || ".next",
  // `pnpm dev:lan` passes the PC's LAN addresses so the phone may load the dev scripts.
  allowedDevOrigins: (process.env.BT_LAN_ORIGINS ?? "").split(",").filter(Boolean),
  // Statement uploads go through server actions (a year of bank movements is a few MB).
  experimental: { serverActions: { bodySizeLimit: "8mb" } },
};

export default nextConfig;
