import fs from "node:fs";
import path from "node:path";
import { createClient } from "@libsql/client";
import { drizzle, type LibSQLDatabase } from "drizzle-orm/libsql";
import * as schema from "./schema.ts";

// SQLite via @libsql/client (prebuilt binaries, no native compile).
// The file lives in <repo>/data/. BUDGET_DB=demo switches to the demo database; any other
// value is treated as a path. The app, the MCP server and CLI scripts are separate
// processes on the same file: WAL handles it.

type Db = LibSQLDatabase<typeof schema>;
/** The database or an open transaction: every ledger function takes either. */
type Tx = Parameters<Parameters<Db["transaction"]>[0]>[0];
type Dbx = Db | Tx;

/** Walks up from cwd to the folder holding pnpm-workspace.yaml. */
export function repoRoot(from = process.cwd()): string {
  let dir = path.resolve(from);
  for (;;) {
    if (fs.existsSync(path.join(dir, "pnpm-workspace.yaml"))) return dir;
    const up = path.dirname(dir);
    if (up === dir) throw new Error(`pnpm-workspace.yaml not found above ${from}`);
    dir = up;
  }
}

export function dbFile(): string {
  const v = process.env.BUDGET_DB;
  if (v && v !== "demo") return path.resolve(v);
  return path.join(repoRoot(), "data", v === "demo" ? "budget-demo.db" : "budget.db");
}

export function isDemoDb(): boolean {
  return process.env.BUDGET_DB === "demo";
}

/** The main database (not demo, not a temp file): only it writes data/snapshot.json. */
export function isMainDb(file = dbFile()): boolean {
  return path.resolve(file) === path.join(repoRoot(), "data", "budget.db");
}

export function openDb(file = dbFile()): Db {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  // "file:C:/…" on Windows, "file:/home/…" elsewhere. Not file:///C:/… — libsql would
  // hand "/C:/…" to SQLite.
  // `timeout` is the busy timeout of every pooled connection (a PRAGMA would only reach the
  // first one: transactions borrow fresh connections from libsql's pool).
  const client = createClient({ url: "file:" + file.replace(/\\/g, "/"), timeout: 5000 });
  client.execute("PRAGMA journal_mode = WAL").catch(() => {});
  return drizzle(client, { schema });
}

const g = globalThis as unknown as { __btDb?: Db };

/** Lazily opened, one per process (survives Next.js dev reloads). */
export function getDb(): Db {
  return (g.__btDb ??= openDb());
}

export { schema };
export type { Db, Dbx, Tx };
