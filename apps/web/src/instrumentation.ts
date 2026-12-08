// Runs once when the server starts: bring the database schema up to date (a fresh clone
// needs no manual `pnpm db:migrate`), generate the expected entries for this period and the
// next, apply anything Claude left in data/inbox/, and write data/snapshot.json so Claude
// sees the current state even before the first page load.
export async function register() {
  if (process.env.NEXT_RUNTIME !== "nodejs") return;
  const { migrateDb } = await import("@bt/db/migrate");
  const { generateExpected } = await import("@bt/db/ledger");
  const { processInbox, writeSnapshot } = await import("@bt/db/inbox");
  const db = await migrateDb();
  await generateExpected(db);
  await processInbox(db);
  await writeSnapshot(db);
  // Prices refresh once a Lisbon day, in the background: a slow or offline Yahoo never
  // holds up the start (the demo database is skipped).
  const { syncPricesDaily } = await import("@bt/db/prices-sync");
  syncPricesDaily(db).catch(() => {});
}
