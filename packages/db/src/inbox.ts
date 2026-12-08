import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { Actor, OpResult } from "@bt/schema";
import { dbFile, getDb, isDemoDb, isMainDb, repoRoot, type Db } from "./index.ts";
import { applyBatch } from "./ops.ts";
import { briefing } from "./read.ts";
import { generateExpectedDaily, now } from "./ledger.ts";

// The file door to the ledger, for Claude sessions without the MCP server (Cowork, a
// script). Claude writes data/inbox/<yyyy-mm-dd>-<what>.json with `{ "ops": [...] }` (the
// contract is packages/schema/src/ops.ts), as .json.tmp first and then renamed; the app
// applies it on its next page load (or start), moves it to data/inbox/done/ with the
// results, and rewrites data/snapshot.json. Only the real database takes part: the demo DB
// never consumes the inbox.

const dataDir = () => path.join(repoRoot(), "data");
export const inboxDir = () => path.join(dataDir(), "inbox");
export const snapshotFile = () => path.join(dataDir(), "snapshot.json");

type Processed = { file: string; processedAt: string; results: OpResult[] };

const INBOX: Actor = { actor: "claude", via: "inbox", client: "inbox file" };

let running: Promise<number> | null = null;

/** Generates today's expected entries (once a day), then applies every pending inbox file.
 *  Returns how many files were processed. */
export function processInbox(db: Db = getDb()): Promise<number> {
  running ??= run(db).finally(() => (running = null));
  return running;
}

async function run(db: Db): Promise<number> {
  await generateExpectedDaily(db).catch(() => 0);
  if (isDemoDb()) return 0;
  const dir = inboxDir();
  if (!fs.existsSync(dir)) return 0;
  const files = fs
    .readdirSync(dir)
    .filter((f) => f.endsWith(".json"))
    .sort();
  if (!files.length) return 0;
  fs.mkdirSync(path.join(dir, "done"), { recursive: true });

  const processed: Processed[] = [];
  for (const f of files) {
    const src = path.join(dir, f);
    const claimed = `${src}.processing`;
    try {
      fs.renameSync(src, claimed); // claim it: a second request skips a file already renamed
    } catch {
      continue;
    }
    try {
      const text = fs.readFileSync(claimed, "utf8");
      const results = await applyBatch(db, INBOX, text);
      const stamp = now().replace(/[:.]/g, "-");
      fs.writeFileSync(path.join(dir, "done", `${stamp}-${f}`), JSON.stringify({ source: f, processedAt: now(), results, original: safeJson(text) }, null, 2));
      fs.rmSync(claimed, { force: true });
      processed.push({ file: f, processedAt: now(), results });
    } catch (e) {
      // Leave the .processing file for a human to look at; the other files still run.
      processed.push({ file: f, processedAt: now(), results: [{ op: "file", ok: false, detail: (e as Error).message }] });
    }
  }
  await writeSnapshot(db, processed);
  return processed.length;
}

function safeJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}

// ── snapshot ────────────────────────────────────────────────────────────────
let snapTimer: ReturnType<typeof setTimeout> | null = null;

/** data/snapshot.json: Claude's briefing (totals and computed answers, never raw statement
 *  rows, IBANs or card numbers). Main database only. Read-only for Claude. */
export async function writeSnapshot(db: Db = getDb(), processed: Processed[] = []) {
  if (!isMainDb(dbFile())) return;
  const b = await briefing(db);
  fs.mkdirSync(dataDir(), { recursive: true });
  const tmp = `${snapshotFile()}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify({ writtenAt: now(), note: "Read-only. Change money through the MCP server keel, data/inbox/*.json or the app's paste box.", inboxProcessed: processed, briefing: b }, null, 2));
  fs.renameSync(tmp, snapshotFile());
}

/** Debounced writeSnapshot, for the MCP server after each write. */
export function snapshotSoon(db: Db = getDb(), ms = 1500) {
  if (snapTimer) clearTimeout(snapTimer);
  snapTimer = setTimeout(() => {
    snapTimer = null;
    writeSnapshot(db).catch(() => {});
  }, ms);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const { migrateDb } = await import("./migrate.ts");
  const db = await migrateDb();
  const n = await processInbox(db);
  await writeSnapshot(db);
  console.log(`inbox: ${n} file${n === 1 ? "" : "s"} applied; snapshot written`);
}
