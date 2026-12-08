// `pnpm dev` (real DB, :3102) / `pnpm dev:demo` (data/budget-demo.db, :3103) / `pnpm dev:lan` (real DB,
// reachable from the phone on the same Wi-Fi) / `pnpm start` (the built app, `next start`).
// Cross-platform: sets BUDGET_DB without shell syntax, so it works the same in cmd,
// PowerShell and bash.
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { createRequire } from "node:module";
import { networkInterfaces } from "node:os";

// One .env at the repo root serves the app and the MCP server (BUDGET_ACCOUNT, BUDGET_URL, KEEL_CONFIG, …).
const rootEnv = new URL("../../../.env", import.meta.url);
if (existsSync(rootEnv)) process.loadEnvFile(rootEnv);

const demo = process.argv.includes("--demo");
const lan = process.argv.includes("--lan");
const start = process.argv.includes("--start");
// The demo has its own port and (in dev) its own build folder, so it runs beside the real app.
const PORT = demo ? "3103" : "3102";
const require = createRequire(import.meta.url);
const nextBin = require.resolve("next/dist/bin/next");
const ips = Object.values(networkInterfaces())
  .flat()
  .filter((i) => i && i.family === "IPv4" && !i.internal)
  .map((i) => i.address);
// next.config.ts reads BT_LAN_ORIGINS into allowedDevOrigins: without it the dev server
// refuses the phone's requests for scripts, and the page loads but no button works.
const env = { ...process.env, ...(demo ? { BUDGET_DB: "demo" } : {}), ...(demo && !start ? { BT_DIST_DIR: ".next-demo" } : {}), ...(lan ? { BT_LAN_ORIGINS: ips.join(",") } : {}) };

const args = [nextBin, start ? "start" : "dev", "-p", PORT, ...(lan ? ["-H", "0.0.0.0"] : [])];
if (lan) {
  // No login on this app: only do this on a network you trust (home Wi-Fi, not a café).
  console.log(`\n  On your phone (same Wi-Fi): ${ips.map((ip) => `http://${ip}:${PORT}`).join("  or  ") || "no LAN address found"}`);
  console.log("  Windows asks once to allow Node.js on private networks: allow it.\n");
}
const child = spawn(process.execPath, args, { stdio: "inherit", env });
child.on("exit", (code) => process.exit(code ?? 0));
