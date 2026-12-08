# CLAUDE.md: working on this repo

This repo is **Keel**, a personal money app for one person. It covers:
- income streams: a salary, a meal card, a scheduled bonus, and extras;
- buckets and split rules;
- bills and subscriptions;
- goals, advances against future months, and the wishlist;
- a portfolio;
- net worth with items and potential capital;
- a Portuguese tax-year estimate.

Claude reads and writes it through the MCP server `keel`. README.md says how to install, run and configure it.

## Public and private

The repo is public. Three folders are private and git-ignored:

| Path | What |
|---|---|
| `config/` | This install's settings (`keel.config.json`), the owner's notes for Claude (`CLAUDE.md`, imported at the end of this file) and `private-terms.txt` |
| `docs/` | Working documents: the spec, the design rulebook, session logs, research |
| `data/` | The databases, the Claude inbox and `snapshot.json` |

- **Nothing personal goes into a committed file.** No name, employer, bank, place, home-folder path, account label or real amount, in code, comments, tests, seeds or docs.
- **Code reads anything personal from `config/keel.config.json`** through `packages/db/src/config.ts` and falls back to a neutral default when the file or the key is missing. A new personal value means a new config key with a default, a line in `config.example/README.md`, and a made-up value in `config.example/keel.config.json`.
- **Texts for Claude name the owner as `{owner}` / `{Owner}`** and go through `nameOwner` (the MCP server's descriptions, the brief, the default playbook). In the app the name is `OWNER_LABEL` (`apps/web/src/lib/owner.ts`).
- **The demo seed and the checks ignore `config/`** (`KEEL_CONFIG=none`) and use made-up names only.
- **Run `pnpm check:public` before handing work back.** It fails when a publishable file holds a term from `config/private-terms.txt` or a home-folder path or key shape.
- Comments cite `SPEC §n` and `DESIGN.md`: both live in `docs/` when present. Don't add new references that only make sense with them.

## Map

| Path | What |
|---|---|
| `packages/schema/src/money.ts` | The vocabulary: wallet kinds, buckets, default categories, e-fatura sectors, statuses, the `Actor` type, setting defaults, the default playbook |
| `packages/schema/src/ops.ts` | **The one write contract for Claude** (zod `Op`), used by MCP, `data/inbox/` and the paste box |
| `packages/db/src/config.ts` | The config loader: keys, defaults, validation, `nameOwner` |
| `packages/db/src/schema.ts` | Drizzle schema, one SQLite file (`data/budget.db`) |
| `packages/db/src/ledger.ts` | **The only write path.** Every mutation takes an `Actor` and leaves one `activity_log` row |
| `packages/db/src/read.ts` | The read side shared by the app, MCP and the snapshot, including `briefing()`; per-area reads live in `read-<area>.ts` |
| `packages/db/src/ops.ts` | `applyOp` / `applyBatch` (with `atomic` and `dryRun`) |
| `packages/db/src/money/` | Pure functions: `parseMoney`, periods, holidays, meal card, split, safe to spend, afford, goals, advances, FIFO lots, items, projection, tax |
| `packages/db/src/import/` | Statement profiles, the generic wizard, dedupe, matching, rules |
| `packages/prices` | Yahoo and Frankfurter adapters |
| `apps/web` | The app (Next 16), port 3102; the demo (`pnpm dev:demo`) on 3103, built into `.next-demo`, so both can run at once |
| `apps/mcp` | The MCP server `keel` (stdio). Its README has the registration commands |
| `scripts/check-public.mjs` | The `check:public` guard |

## Rules that are easy to break

- **Every write goes through `packages/db/src/ledger.ts`** with an `Actor`:
  - in the app, `APP` (`{ actor: "owner", via: "app" }`);
  - in MCP, `{ actor: "claude", via: "mcp", client }`;
  - in the inbox, `via: "inbox"`;
  - in the paste box, `via: "paste"`;
  - generated entries, `{ actor: "system", via: "schedule" }`.

  Never write tables directly from a page, script or tool.
- **The actor column reads as `owner` for anything that is not `claude` or `system`** (older databases stored another id for the owner). In a WHERE clause use `actorIs` from `schema.ts`, not `eq`, and sum rather than pick when grouping by actor in SQL.
- **Money is signed integer cents.** Never store a float amount. Parse input only with `parseMoney`, format only with `fmtCents`. Splits and installments use the largest remainder, so the parts always add up to the whole.
- **Time is Europe/Lisbon.** `today()` and period boundaries come from `money/periods.ts`. Never use `toISOString().slice(0, 10)`: it breaks month boundaries.
- **Nothing is deleted.** Transactions are voided and allocations get `voidedAt`. Closed periods are locked, and only the owner reopens them, from the app. `undo_batch` voids exactly what one batch created.
- **Transfers, splits and batches are atomic** (one DB transaction). A half-applied transfer breaks balances. Every write accepts `dryRun`.
- **The meal card is restricted.** Its postings must use a meal-card-eligible category, and its balance is never free money: it's shown on its own and excluded from safe to spend and from liquid money.
- **Imports post nothing until the owner confirms** (the release gate). A direct instruction from the owner to Claude posts at once, marked as Claude's.
- **Refs never guess.** A wallet, category, goal, bill, stream or instrument resolves only when exactly one matches. Names compare accent-blind (`fold`), never with SQLite's `lower()`.
- **Advance guardrails are app-only.** `set_setting` refuses `guardrails.*` from Claude.
- **Parameters that change by year live in the `param` table:** meal-card limits, IAS, brackets, deduction caps, the IRS calendar. Never put them in code; mark unverified values `verified: false`.
- **No IBANs, card numbers or credentials, anywhere.** Importers ignore account-number columns. `data/snapshot.json` carries totals and computed answers, not raw statement rows.
- **Claude records money; it never moves real money and never gives investment advice.** The portfolio screen never nudges and never names what to buy. The projection is labelled "what-if, not advice". The tax view is labelled "an estimate, not a tax return".
- **No browser-default controls.**
  - Use `apps/web/src/components/fields.tsx`: `Select`, `DateField`/`MonthField`, `Checkbox`, `FilePicker` and `askConfirm`.
  - Never use `<select>`, `type="date|month|checkbox|file|number"` or `window.confirm`.
  - Numeric dates are DD/MM/YYYY (`fmtDmy`), never month first.
- **Claude is marked, never disguised.** Anything Claude wrote carries `IconSpark` in a violet tile and "Claude · <client>". The gold accent is never used for Claude.
- **Claude's context lives in the app.** The playbook doc and the activity log are what every Claude account reads. Don't move them into memory files.
- **The app never writes outside `data/`.** The weekly line comes from `get_week_line`; where it goes is up to the Claude session that asked.
- **No dependency without a job:**
  - Icons are hand-inlined, and `cn` is three lines.
  - The MCP SDK and zod are the expected extras.
- **Never commit `config/`, `data/` or `docs/`.**

## Claude bridge: three doors, one contract

1. **MCP** (Claude Desktop and Claude Code on the same machine): the `keel` server.
   - Call `get_briefing` first.
   - There are read tools, one write tool per op, `apply_ops` (atomic by default) and `undo_batch`.
   - The server opens the same `data/budget.db` (WAL) and works with the app closed.
2. **Phone and web (claude.ai)**:
   - "Copy for Claude" copies the period brief.
   - Claude answers with a fenced JSON block of ops.
   - The owner pastes that into "Paste from Claude", applied as `via: "paste"`.
3. **Files (scripts, sandboxed sessions)**: write `data/inbox/<yyyy-mm-dd>-<what>.json` with `{ "ops": [...] }`.
   - Write it as `.json.tmp` first, then rename it to `.json`.
   - The app applies it on its next page load (or `pnpm inbox:sync`) and moves it to `data/inbox/done/` with the results.
   - From a sandbox or VM that only sees the folder, never run pnpm or node against the repo and never touch the `.db` file.

## Commands

The scripts are in README.md.
- **pnpm:** the root `package.json` pins `pnpm@10.33.1`.
- **After editing `packages/db/src/schema.ts`:** run `pnpm db:generate`, then `pnpm db:migrate`.
- **Before handing work back:** `pnpm typecheck`, `pnpm db:check`, `pnpm mcp:test`, `pnpm check:public`, and `next build` for app changes.
- **Regressions:** a rule broken once gets a case in `packages/db/src/check-core.ts`.

## Conventions

- **Code:** TypeScript strict, ESM. Workspace packages export `.ts` directly (no build step). Node ≥ 22.12, pnpm. English for code and UI.
- **Windows:** scripts must not use POSIX env syntax (`VAR=x cmd`); see `apps/web/scripts/dev.mjs`. Shell heredocs mangle backslashes on Windows, so write patch scripts to a file first.
- **House style:**
  - Never align code with extra spaces.
  - Chains and call-site objects go on one line.
  - Keep helpers in a few util files.
- **Dev server:**
  - A stale `.next/dev/lock` blocks restarts.
  - An HTML 404 on an existing API route means a corrupted Turbopack cache: delete `apps/web/.next/dev`.
  - When dev misbehaves, verify with `next build` + `next start`.

@config/CLAUDE.md
