import path from "node:path";
import { fileURLToPath } from "node:url";
import { migrate } from "drizzle-orm/libsql/migrator";
import { dbFile, openDb, repoRoot } from "./index.ts";
import { ensureDefaults } from "./ledger.ts";

// Applies drizzle/*.sql to data/budget.db (or BUDGET_DB), then makes sure the buckets,
// categories, default wallets and streams, the playbook and the yearly parameters exist.
// Idempotent. The app runs it on start (src/instrumentation.ts) and the MCP server on boot,
// so a fresh clone needs no manual step. The folder is found from the repo root, not
// import.meta.url: inside a Next.js bundle import.meta.url does not point at this file.
const migrationsFolder = () => path.join(repoRoot(), "packages", "db", "drizzle");

export async function migrateDb(file = dbFile()) {
  const db = openDb(file);
  await migrate(db, { migrationsFolder: migrationsFolder() });
  await ensureDefaults(db);
  return db;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const file = dbFile();
  await migrateDb(file);
  console.log(`migrated ${file}`);
}
