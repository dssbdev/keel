# keel: the MCP server

How Claude Desktop and Claude Code on the same machine read and record money in Keel. It is a stdio MCP server (`src/server.ts`) that opens the same database as the app, `data/budget.db`, so it works with the app closed. Everything Claude needs lives in that database (the playbook doc, the activity log), not in any Claude account's memory, so every Claude account sees the same thing.

Claude records money here. It never moves real money and never advises on investments or tax moves.

## Three doors, one contract

All three apply the same ops (`packages/schema/src/ops.ts`) through the same ledger, so the meal-card rule, the closed-period lock and the activity log behave the same whichever door a change came through.

1. **MCP** (this server): Claude Desktop and Claude Code on the machine that holds the repo.
2. **Inbox files** (Cowork, scripts): write `data/inbox/<yyyy-mm-dd>-<what>.json` holding `{ "ops": [ … ] }`, as `.json.tmp` first and then renamed. The app applies it on its next page load (or `pnpm inbox:sync`) and moves it to `data/inbox/done/` with the results. From Cowork's Linux VM, never run pnpm or node against the repo and never touch the `.db` file.
3. **The paste box** (claude.ai on the phone or the web): "Copy for Claude" on the Claude page copies the period brief; Claude answers with a fenced JSON block of ops; you paste it into "Paste from Claude".

## Commands

```
pnpm mcp                   # starts the server on stdio (Claude starts it; you rarely need this)
pnpm mcp:test              # smoke test: boots the server on a temp database and runs a session
pnpm mcp:test -- --cmd     # the same, through the exact command line registered below
```

The test never touches `data/`: it creates a database in the OS temp folder and deletes it at the end.

## Connect Claude Desktop

Open Claude Desktop → Settings → Developer → Edit Config. That opens `%APPDATA%\Claude\claude_desktop_config.json`. Add `keel` inside the existing `mcpServers` object, next to the servers already there:

```json
{
  "mcpServers": {
    "keel": {
      "command": "cmd",
      "args": ["/c", "pnpm", "--dir", "<path-to-repo>", "-s", "mcp"],
      "env": {
        "BUDGET_ACCOUNT": "personal"
      }
    }
  }
}
```

`<path-to-repo>` is the folder you cloned Keel into; in JSON, write each backslash of a Windows path twice. The `cmd /c` wrapper is for Windows: on macOS and Linux use `"command": "pnpm"` with `"args": ["--dir", "<path-to-repo>", "-s", "mcp"]`.

Quit Claude Desktop from the tray icon and open it again. The keel tools appear in every chat; ask Claude to "call get_briefing" to check. The server's log is `%APPDATA%\Claude\logs\mcp-server-keel.log`.

`BUDGET_ACCOUNT` is the label of the Claude account signed in to that app (use the same labels as Settings → Claude accounts in Keel). Activity then reads "Claude · claude-ai · personal". Leave it out and it reads "Claude · claude-ai". If you switch accounts in the same app, change the label.

## Connect Claude Code

Once per Claude account, each with its own label (on Windows, in PowerShell):

```
claude mcp add keel --scope user -e BUDGET_ACCOUNT=personal -- cmd /c pnpm --dir <path-to-repo> -s mcp
```

On macOS and Linux, leave out `cmd /c`. A second account gets the same line with its own label, for example `BUDGET_ACCOUNT=work`.

`--scope user` makes it available in every folder, not only this repo. The registration lands in the user config of the account that is active in that shell: if a second account runs with its own config folder (`CLAUDE_CONFIG_DIR`), run its line in a shell where that variable is set. Check with `claude mcp list` (keel should say connected) or `/mcp` inside a session. Activity reads "Claude · claude-code · personal" or "Claude · claude-code · work".

## What Claude gets

The texts Claude gets name the owner from `config/keel.config.json` (`owner`), or say "the owner" when the config names nobody.

At connect time the server tells Claude to call `get_briefing` first; never to invent numbers (every amount comes from a tool); that amounts are euros with cents and positive, with `kind` giving the direction; that dates are `YYYY-MM-DD` in Lisbon time; that statements go through `import_statement` and wait for review while a direct instruction from the owner posts at once; to prefer the gemini bridge's `gemini_read` for receipt photos; and never to move real money or advise on investments.

Results are JSON with empty fields left out. Money comes as integer cents (`cents`, or a field ending in `Cents`) with the euro text beside it (`eur`, `…Eur`), so Claude quotes the app's own figures.

Read tools (all `readOnlyHint`):

| Tool | What it returns |
|---|---|
| `get_briefing` | Call first. The playbook, today, safe to spend (per day, Extras, the meal card), the period by bucket, ready to assign, bills due within 14 days, pending expected entries, the review-queue count, goals' pace, advances outstanding, ready wishes, net worth with its change since the last snapshot, the last 25 activity rows, and the wallets (with balances), categories and streams Claude can name in writes. |
| `get_period` `{period?}` | Plan against actual by bucket and category, income arrived against expected, ready to assign, bills still due, the pending expected entries of that period, and the close state with its sentence. |
| `find_transactions` `{text?, from?, to?, wallet?, category?, bucket?, status?, kind?, goal?, batch?, min?, max?, limit?}` | Transactions with their postings, who wrote them and their batch. `min`/`max` are euros. |
| `summarize_spending` `{from, to, by}` | Posted spending grouped by category, payee, bucket, month or wallet. |
| `list_bills` `{dueWithinDays?}` | What is due (with the expected entry to confirm) and every bill with its band, cadence, annual cost and price-changed mark. |
| `list_plans` | The Plans page in one read (`read-plans.ts`): active goals with pace and funded-by date, open wishes with their fit (fits, goal, advance, too big) and its reason, what fits in Extras together now, what dropped wishes saved this year, open advances. |
| `list_imports` `{status?, limit?}` | The review queue: staged statement lines with the file, the suggested category and a matched expected entry or bill. |
| `check_afford` `{amount, date?, from?, category?, oneOff?}` | Whether an amount fits now (Flex, Extras or a goal), per day before and after, Extras left, a goal's delay, the smallest advance within the guardrails or the guardrail that blocks it, the waiting-period date, the cost in work hours, one computed sentence. |
| `get_forecast` `{periods?, scenario?}` | The next periods' ending liquid money, runway, potential capital and the what-if projection. |
| `get_portfolio` | Holdings, value, cost, gains, dividends, allocation against targets. |
| `get_net_worth` `{history?}` | Net worth by part; with history, the snapshot of every closed period. |
| `get_tax_year` `{year?}` | The tax-year estimate (an estimate, not a tax return). |
| `list_activity` `{actor?, batch?, limit?}` | Who changed what, with batch ids. |
| `get_week_line` `{week?}` | The one-line money summary of an ISO week for a weekly review, with the numbers behind it. Claude can write it into your notes; the app never writes outside `data/`. |

`get_forecast`, `get_portfolio` and `get_net_worth` read `packages/db/src/read-portfolio.ts`, and `get_tax_year` reads `read-tax.ts`. While one of those files is missing, its tools answer "not built yet" and every other tool keeps working.

Write tools, one per op (the input is the op's own shape without `op`; every one takes `dryRun`):

| Group | Tools |
|---|---|
| Transactions | `add_transactions`, `update_transaction`, `void_transaction` (destructive), `transfer` |
| Expected entries and balances | `confirm_expected`, `skip_expected`, `set_balance` |
| Imports and rules | `import_statement`, `review_imports`, `upsert_rule` |
| Buckets, streams and bills | `move_money`, `set_split_rule`, `upsert_stream`, `upsert_bill` |
| Plans | `upsert_goal`, `open_advance`, `repay_advance`, `upsert_wish`, `buy_wish`, `drop_wish` |
| Portfolio and items | `upsert_instrument`, `record_trade`, `record_dividend`, `set_price`, `upsert_item` |
| Calendar and tax | `add_day_off`, `upsert_payslip` |
| Admin | `close_period` (destructive; a dry run unless `dryRun: false`), `write_doc`, `set_setting`, `undo_batch` |
| Several at once | `apply_ops` `{ops, atomic?, dryRun?}`: atomic by default, one batch id for all |

Prompts:

| Prompt | What it does |
|---|---|
| `monthly-close` `{period?}` | Walks the close: balances, expected entries, the review queue, leftovers, advances, then the snapshot and the sentence, asking before each write. |
| `weekly-check` `{week?}` | Safe to spend, the week line, what waits on the owner this week, goals and advances. |
| `afford-check` `{amount, what?, from?}` | `check_afford`, answered with the tool's own numbers and sentence. |

## How it behaves

- **Every write is Claude's.** Writes go through `applyOp`/`applyBatch` (`packages/db/src/ops.ts`) into the ledger (`packages/db/src/ledger.ts`), the only write path. The actor is `{ actor: "claude", via: "mcp", client }`, where `client` is the name the Claude app sends when it connects (`claude-ai` for Claude Desktop, `claude-code` for Claude Code) plus ` · BUDGET_ACCOUNT` when set. The app shows it as "Claude · <client>" with the violet spark.
- **Imports post nothing until the owner confirms.** `import_statement` only stages lines; `review_imports` posts them on the owner's decisions. A direct instruction from the owner posts at once.
- **Refs never guess.** A wallet, category, goal, bill, stream, wish or instrument is its id or exact name, compared accent-blind. A ref that fits two is refused and names both: use the id.
- **Nothing is deleted.** `void_transaction` keeps the row. Every write result carries its batch id, and `undo_batch` voids exactly what that batch created. Closed periods refuse postings and voids until the owner reopens them in the app.
- **Dry runs.** `dryRun: true` on any write reports exactly what would change and writes nothing. `close_period` is a dry run here unless `dryRun: false` is passed; its preview lists the moves and the month's sentence, the same as the app's Close page. A batch holding `close_period` runs as a dry run unless that op says `dryRun: false`.
- **Atomic batches.** `apply_ops` runs in one database transaction by default: one failing op rolls back the whole batch. `atomic: false` applies each op on its own.
- **Guardrails are app-only.** `set_setting` refuses `guardrails`; the owner changes them in Settings.
- **One database.** The app and the server share `data/budget.db` in WAL mode; either runs without the other. On start the server applies pending migrations and generates the expected entries of this period and the next (a fresh clone needs no setup step).
- **The snapshot.** After writes, the server rewrites `data/snapshot.json` (the briefing: totals and computed answers, never raw statement rows), debounced, and once more on shutdown, only when it runs on `data/budget.db`.
- **stdout is the protocol.** The server writes diagnostics to stderr only.

Environment variables (the server also reads the repo's root `.env`, which fills only what the config leaves unset):

| Variable | Effect |
|---|---|
| `BUDGET_DB` | Unset: `data/budget.db`. `demo`: `data/budget-demo.db`. Any other value: that file. |
| `BUDGET_ACCOUNT` | The account label added to the actor (see above). |
| `BUDGET_URL` | Where the app runs, for the links in results. Default `http://localhost:3102`. |
| `KEEL_CONFIG` | The config file. Default `config/keel.config.json`; `none` runs on the built-in defaults. |

## Troubleshooting

- **"Failed to switch pnpm to v…"** in the log: the repo pins `packageManager: pnpm@10.33.1` (the version installed globally). If the global pnpm changes, update the pin in the root `package.json`, or add `"npm_config_manage_package_manager_versions": "false"` to the config's `env`.
- **"'pnpm' is not recognized"**: the Claude app does not see the npm folder on PATH. Use the full path of `pnpm.cmd` (`where pnpm` prints it) in place of `pnpm` in `args`.
- **No tools in Claude**: read `%APPDATA%\Claude\logs\mcp-server-keel.log`, then run `pnpm mcp:test -- --cmd` from the repo: it starts the server through the same command line.
