# Keel

Keel is a personal money app for one person: what comes in, where it goes, what each euro is for, and what you own. It runs on your own machine and keeps everything in one SQLite file. Claude can read and record money in it through an MCP server.

![Keel](assets/cards/01-cover.png)

![Buckets and split rules](assets/cards/02-buckets.png)

![The month board](assets/cards/03-month.png)

![Wishlist, goals and advances](assets/cards/04-plans.png)

![Net worth](assets/cards/05-net-worth.png)

![Entries written by Claude](assets/cards/06-claude.png)

The screens in these cards are the demo database: every name, shop and amount is made up.

What it covers:

- wallets (bank, savings, meal card, cash, broker) and transactions, with statement imports that wait for your review;
- buckets (Fixed, Flex, Extras, Invest, Buffer, Goals) and split rules that divide each income between them;
- income streams with expected entries: a salary, a meal card loaded per worked day, a scheduled bonus, extras;
- bills and subscriptions, goals, advances against future months, and a wishlist with a waiting period;
- a portfolio from recorded trades (prices from Yahoo, FX from the ECB), net worth with items, and a projection;
- a tax-year estimate.

Keel was built for Portugal. Money is in euros, dates are in Lisbon time, working days follow the Portuguese holidays, the meal-card rules are the Portuguese ones, and the tax estimate is for Portuguese IRS (an estimate, not a tax return). The yearly figures (brackets, meal-card limits, deduction caps) live in a table you can edit in the app. Keel records money. It never moves real money and never gives investment advice.

There is no login. Run it on your own machine, or on a network you trust.

## Requirements

- Node.js 22.12 or newer
- pnpm 10 (the repo pins `pnpm@10.33.1` in `package.json`)

It is developed on Windows. The scripts avoid shell-specific syntax, so macOS and Linux should work, but they are not tested.

## Install

```
git clone <repo-url> keel
cd keel
pnpm install
```

## Run the demo

The demo database holds a year of made-up money, so you can look around before entering anything real.

```
pnpm db:seed-demo     # writes data/budget-demo.db (every run starts it over)
pnpm dev:demo         # http://localhost:3103
```

## Run it on your own money

```
pnpm dev              # http://localhost:3102, data/budget.db
pnpm dev:lan          # the same, reachable from a phone on the same Wi-Fi
pnpm build
pnpm start            # the built app on 3102 (start:demo for the demo database)
```

On start the app creates the database if it is missing, applies migrations, generates the expected entries and applies anything waiting in `data/inbox/`. A new database starts with default buckets, categories, three wallets and a setup checklist in Settings.

`data/` holds the databases, the inbox and `snapshot.json`. It is git-ignored. Back it up yourself.

## Configuration

### The config file

`config/keel.config.json` holds what is personal to an install: the owner's name, the labels of your Claude accounts, the wallets and the bonus stream a new database starts with, and a local holiday. The `config/` folder is git-ignored; `config.example/` is the committed sample:

```
cp -r config.example config
```

Every key is optional and so is the file. Without it Keel runs on neutral defaults: no name ("You" in the app, "the owner" for Claude), wallets called Bank, Meal card and Cash. [config.example/README.md](./config.example/README.md) describes every key. The file is read once per process, so restart the app and the MCP server after editing it.

The rule the code follows: nothing personal is written into a source file. A name, a bank or a place comes from `config/`, or from the database through Settings.

### Environment variables

All of them can go in a `.env` file in the repo root ([.env.example](./.env.example) is the template). The app and the MCP server both read it. Nothing in it is secret.

| Variable | Meaning |
|---|---|
| `BUDGET_DB` | Unset: `data/budget.db`. `demo`: `data/budget-demo.db`. Any other value: the path of a database file. |
| `BUDGET_ACCOUNT` | The label the MCP server adds to Claude's changes. Set it per Claude configuration, not in `.env`, when you use more than one account. |
| `BUDGET_URL` | Where the app runs, for links in MCP answers. Default `http://localhost:3102`. |
| `KEEL_CONFIG` | Path of the config file. Default `config/keel.config.json`. `none` runs on the built-in defaults. |

## Claude

Claude reaches Keel through three doors. All three apply the same operations (`packages/schema/src/ops.ts`) through the same ledger, and every change is logged as Claude's and can be undone as a batch.

1. **MCP.** The `keel` server (stdio) for Claude Desktop and Claude Code on the same machine. It opens the same database as the app, so it works with the app closed. Register it with:

   ```
   claude mcp add keel --scope user -e BUDGET_ACCOUNT=personal -- pnpm --dir <path-to-repo> -s mcp
   ```

   On Windows put `cmd /c` in front of `pnpm`. [apps/mcp/README.md](./apps/mcp/README.md) has the Claude Desktop config, the tool list and troubleshooting.
2. **Copy and paste.** For claude.ai on a phone or the web: "Copy for Claude" on the Claude page copies a brief of the current period, Claude answers with a JSON block of operations, and you paste it into "Paste from Claude".
3. **Files.** Write `data/inbox/<yyyy-mm-dd>-<what>.json` holding `{ "ops": [...] }` (as `.json.tmp` first, then rename it). The app applies it on the next page load, or run `pnpm inbox:sync`.

## Checks

```
pnpm typecheck
pnpm db:check         # the money rules, on a throwaway database in the OS temp folder
pnpm mcp:test         # the MCP server end to end, on a throwaway database
pnpm check            # all three
pnpm check:public     # nothing private in a publishable file (below)
```

The checks never touch `data/` and ignore `config/`.

### check:public

`pnpm check:public` lists every file git would publish (tracked files, plus untracked ones that `.gitignore` does not exclude) and fails, naming the file and the line, when one of them contains:

- a term from `config/private-terms.txt`: one term per line, case-insensitive; a line written as `/…/` is a regular expression; lines starting with `#` are comments. The file is git-ignored, so your terms are not published either;
- one of the built-in patterns: a home-folder path (`C:\Users\<name>`, `/Users/<name>/`, `/home/<name>/`) or a common secret-key shape.

Without `config/private-terms.txt` only the built-in patterns run. Run it before every push. The allowlist at the top of `scripts/check-public.mjs` names the lines that may hold a private term on purpose (the copyright line of `LICENSE` and the `author` field of `package.json`).

## Layout

| Path | What |
|---|---|
| `packages/schema` | The vocabulary (`money.ts`) and the operations contract (`ops.ts`) |
| `packages/db` | The Drizzle schema, the ledger (the only write path), the read side, the pure money functions, statement imports, the config loader, the demo seed and the checks |
| `packages/prices` | Yahoo and Frankfurter (ECB) adapters for the portfolio |
| `apps/web` | The app (Next.js 16, React 19, Tailwind 4) |
| `apps/mcp` | The MCP server `keel` |
| `scripts/check-public.mjs` | The `check:public` guard |
| `config.example/` | The sample configuration; copy it to `config/` |
| `config/`, `docs/`, `data/` | Private and git-ignored: your configuration, your working notes, your money |

Comments in the code cite `SPEC §n` and `DESIGN.md`. Those are the author's working documents and are not part of the repository.

## Design

One sans-serif typeface (Inter), a warm gold accent used only for where you are and the primary action, and violet reserved for anything Claude wrote, so Claude's changes are never mistaken for yours. Money is formatted in one place (`fmtCents`), dates never show as raw ISO strings, and there are no browser-default controls: selects, date pickers, checkboxes and confirm dialogs are the app's own (`apps/web/src/components/fields.tsx`). Light and dark themes, and a phone layout for `pnpm dev:lan`.

## Licence

MIT. See [LICENSE](./LICENSE).
