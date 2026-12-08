# Keel configuration

`keel.config.json` holds what is personal to one Keel install: whose money it is and the names a new database starts with. This folder is the committed sample, with made-up values. Your own copy lives in `config/`, which is git-ignored:

```
cp -r config.example config
```

Then edit `config/keel.config.json`.

## How the file is found and read

- Keel uses the file `KEEL_CONFIG` points at, when that variable is set. `KEEL_CONFIG=none` runs on the built-in defaults. Otherwise it reads `config/keel.config.json` in the repo root.
- The file is optional, and so is every key in it. A missing key takes its default; with no file at all, Keel runs on the defaults.
- It is read once per process. After editing it, restart the app and the MCP server.
- The file is strict JSON: no comments, no trailing commas. An unknown key or a wrong value stops the process at start with a message that lists each problem.
- The checks (`pnpm db:check`, `pnpm mcp:test`) and the demo seed (`pnpm db:seed-demo`) ignore the file, so they give the same result on every machine.

## Keys

### `owner`

The name of the person whose money this is. It shows in the sidebar, in the activity log and in the greeting on Today, and it is the name Claude is given in the MCP server's instructions and in the "Copy for Claude" brief.

- A non-empty string, or `null`.
- Default: `null`. The app says "You" and Claude is told about "the owner".
- Settings → You stores a name in the database; that one wins for the greeting on Today.

### `claudeAccounts`

Labels for your Claude subscriptions, shown next to Claude's changes. Use the same labels as `BUDGET_ACCOUNT` in each Claude configuration (see `apps/mcp/README.md`).

- A list of strings; a label cannot contain `·`.
- Default: `[]`.
- This is the default for Settings → Claude accounts: labels saved there win.

### `wallets`

The wallets a new database starts with. An existing database is never changed: rename or add wallets in Settings.

```json
{ "name": "Meal card", "kind": "meal_card", "scope": "food" }
```

| Field | Meaning |
|---|---|
| `name` | The wallet's name. Required. |
| `kind` | `bank`, `savings`, `meal_card`, `cash`, `broker` or `other`. Required. |
| `scope` | `food` for a meal card, which then takes food categories only. Optional. |

- At least one wallet. The salary stream is attached to the first `bank` wallet and the meal-card stream to the first `meal_card` wallet.
- Default: `Bank` (bank), `Meal card` (meal_card, food), `Cash` (cash).

### `bonus`

The scheduled bonus stream a new database starts with: income that arrives on payday in fixed months.

| Field | Meaning |
|---|---|
| `name` | The stream's name. Required. |
| `amountCents` | The net amount in whole cents, or `null` when not known yet. |
| `months` | The months it is paid in, 1-12. An empty list: no expected entries until you pick months in Settings. |

- Default: `{ "name": "Bonus", "amountCents": null, "months": [] }`.

### `municipalHoliday`

Keel counts working days with the Portuguese national holidays. This is the local holiday that Settings → Calendar can observe on top of them.

| Field | Meaning |
|---|---|
| `name` | What the calendar calls the day. Required. |
| `month` | 1-12. Required. |
| `day` | 1-31. Required. |

- Default: `null`. Settings then offers only Carnaval as an optional holiday.
- Whether the day is observed is a setting in the database (off by default); this key says which day it is.

## Other private files in `config/`

- `config/CLAUDE.md`: your own notes for Claude Code. The root `CLAUDE.md` imports it.
- `config/private-terms.txt`: terms `pnpm check:public` refuses to find in a publishable file, one per line (see the README).
