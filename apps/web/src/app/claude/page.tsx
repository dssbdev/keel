import Link from "next/link";
import { and, eq, inArray, isNotNull, isNull, ne, sql } from "drizzle-orm";
import { getDb, repoRoot, schema } from "@bt/db";
import { inboxDir } from "@bt/db/inbox";
import { listActivity } from "@bt/db/read";
import { getSettings } from "@bt/db/ledger";
import { DEFAULT_DOCS } from "@bt/schema";
import { claudeWho, VIA } from "@/lib/claude-brief";
import { fmtActor, fmtWhen, plural, relDays, todayLisbon } from "@/lib/format";
import { PageShell } from "@/components/page-shell";
import { ActorMark } from "@/components/avatar";
import { BarList, Card, CardHeader, Empty, Hero, Note, Pill, Split, Stat, StatStrip, Tabs, type BarItem } from "@/components/ui";
import { CopyForClaude } from "@/components/copy-for-claude";
import { PasteOps } from "@/components/paste-ops";
import { CopyButton, DocEditor, NewDoc } from "@/components/doc-editor";
import { IconActivity, IconClock, IconCopy, IconLink, IconNote, IconPencil, IconReceipt, IconSpark, IconUndo, IconUsers } from "@/components/icons";
import { OWNER_LABEL } from "@/lib/owner";
import { cn } from "@/lib/utils";
import { UndoBatch } from "./undo-batch";
import type { Metadata } from "next";

export const metadata: Metadata = { title: "Claude" };

// The Claude page: Claude's home in the app. The docs every Claude session reads first (the
// playbook is the app's own CLAUDE.md, so neither subscription keeps money rules in its
// memory), the two doors for a claude.ai chat (Copy for Claude, Paste from Claude), who
// changed what (the owner, Claude per client, the system) with Undo on Claude's batches, and
// the MCP and inbox doors beside it (CLAUDE.md "Claude bridge: three doors").

const DAY = 86_400_000;
const FIXED = DEFAULT_DOCS.map((d) => d.slug);
/** The default playbook's placeholder line, whoever it names. */
const STARTER = /\([^()\n]* writes here what Claude should know/;
const ACTORS = ["owner", "claude", "system"] as const;
type ActorKey = (typeof ACTORS)[number];
const ACTOR_LABEL: Record<ActorKey, string> = { owner: OWNER_LABEL, claude: "Claude", system: "System" };
const words = (s: string) => s.split(/\s+/).filter(Boolean).length;
/** The app and account without the "Claude · " prefix, for lists that are all Claude's. */
const bare = (label: string) => label.replace(/^Claude · /, "").replace(/^Claude$/, "No client named");

function Code({ text, label }: { text: string; label: string }) {
  return (
    <div className="flex items-start gap-1.5">
      <pre className="min-w-0 flex-1 whitespace-pre-wrap rounded-[10px] bg-muted px-3 py-2 font-mono text-[11.5px] leading-relaxed [overflow-wrap:anywhere]">{text}</pre>
      <CopyButton text={text} label={label} />
    </div>
  );
}

export default async function ClaudePage({ searchParams }: { searchParams: Promise<{ doc?: string; edit?: string; actor?: string }> }) {
  const sp = await searchParams;
  const db = getDb();
  const today = todayLisbon();
  const actor = ACTORS.includes(sp.actor as ActorKey) ? (sp.actor as ActorKey) : undefined;
  const [docs, settings, rows, claudeRows, byActor, drafts, closed] = await Promise.all([
    db.select().from(schema.doc),
    getSettings(db),
    listActivity(db, { actor, limit: 40 }),
    listActivity(db, { actor: "claude", limit: 2000 }),
    db.select({ actor: schema.activityLog.actor, n: sql<number>`count(*)` }).from(schema.activityLog).groupBy(schema.activityLog.actor),
    db.select({ n: sql<number>`count(*)` }).from(schema.txn).where(and(eq(schema.txn.status, "review"), eq(schema.txn.actor, "claude"))),
    db.select({ key: schema.period.key, start: schema.period.start, end: schema.period.end }).from(schema.period).where(isNotNull(schema.period.closedAt)),
  ]);
  const sorted = [...docs].sort((a, b) => (FIXED.indexOf(a.slug) + 1 || 99) - (FIXED.indexOf(b.slug) + 1 || 99) || a.title.localeCompare(b.title));
  const selected = sorted.find((d) => d.slug === (sp.doc ?? "playbook")) ?? null;
  const accounts = settings.claudeAccounts.filter(Boolean);
  const count = (k: ActorKey) => byActor.filter((r) => r.actor === k).reduce((sum, r) => sum + r.n, 0);
  const total = ACTORS.reduce((s, k) => s + count(k), 0);
  const draftsN = drafts[0]?.n ?? 0;

  // ── Claude's batches that can still be undone: live rows, none in a closed period ──
  const claudeBatches = [...new Set(claudeRows.map((r) => r.batchId).filter((b): b is string => !!b))];
  const live = new Map<string, { txns: number; allocs: number; locked: boolean }>();
  if (claudeBatches.length) {
    const inClosed = (d: string) => closed.some((p) => p.start <= d && d < p.end);
    const closedKeys = new Set(closed.map((p) => p.key));
    const [ts, als, advs] = await Promise.all([
      db.select({ batch: schema.txn.batchId, date: schema.txn.date }).from(schema.txn).where(and(inArray(schema.txn.batchId, claudeBatches), ne(schema.txn.status, "void"))),
      db.select({ batch: schema.allocation.batchId, period: schema.allocation.period }).from(schema.allocation).where(and(inArray(schema.allocation.batchId, claudeBatches), isNull(schema.allocation.voidedAt))),
      db.select({ batch: schema.advance.batchId }).from(schema.advance).where(and(inArray(schema.advance.batchId, claudeBatches), ne(schema.advance.status, "void"))),
    ]);
    const get = (b: string) => {
      let v = live.get(b);
      if (!v) live.set(b, (v = { txns: 0, allocs: 0, locked: false }));
      return v;
    };
    for (const t of ts) {
      if (!t.batch) continue;
      const v = get(t.batch);
      v.txns++;
      v.locked ||= inClosed(t.date);
    }
    for (const a of als) {
      if (!a.batch) continue;
      const v = get(a.batch);
      v.allocs++;
      v.locked ||= closedKeys.has(a.period);
    }
    for (const a of advs) if (a.batch) get(a.batch);
  }
  const undoable = [...live.entries()].filter(([, v]) => !v.locked);

  // ── this week, the last change, where Claude connects from ──
  const now = Date.now();
  const since = new Date(now - 7 * DAY).toISOString();
  const before = new Date(now - 14 * DAY).toISOString();
  const week = claudeRows.filter((a) => a.at >= since).length;
  const lastWeek = claudeRows.filter((a) => a.at < since && a.at >= before).length;
  const pasted = claudeRows.filter((a) => a.at >= since && a.via === "paste").length;
  const last = claudeRows[0];
  const lastAge = last ? Math.round((now - Date.parse(last.at)) / DAY) : null;
  const seen = new Map<string, { n: number; last: string; account: string | null }>();
  for (const a of claudeRows) {
    const k = fmtActor("claude", a.client);
    const v = seen.get(k);
    if (v) v.n += 1;
    else seen.set(k, { n: 1, last: a.at, account: claudeWho(a.client, accounts).account });
  }
  const seenRank = [...seen].sort((a, b) => b[1].n - a[1].n);
  const byLast = [...seen].sort((a, b) => b[1].last.localeCompare(a[1].last));
  const silent = accounts.filter((acc) => ![...seen.values()].some((v) => v.account === acc));

  // ── the docs ──
  const playbook = docs.find((d) => d.slug === "playbook");
  const untouched = !!playbook && (STARTER.test(playbook.body) || !playbook.body.trim());

  const hero = untouched ? (
    <Hero
      tone="blue"
      icon={<IconPencil />}
      title="Fill in your notes in the playbook"
      actions={
        <Link href="/claude?edit=1" className="ui-btn-primary">
          Edit the playbook
        </Link>
      }
    >
      The notes section still holds its starter line. Claude reads the playbook at the start of every session, so shop names and habits written there save a question each time.
    </Hero>
  ) : draftsN > 0 ? (
    <Hero
      tone="blue"
      icon={<IconReceipt />}
      title={`${plural(draftsN, "draft")} by Claude ${draftsN === 1 ? "waits" : "wait"} for review`}
      actions={
        <Link href="/spending?status=review" className="ui-btn-primary">
          Review {draftsN === 1 ? "it" : "them"}
        </Link>
      }
    >
      Drafts count nowhere until you post them: not in balances, not in buckets.
    </Hero>
  ) : claudeRows.length === 0 ? (
    <Hero tone="blue" icon={<IconLink />} title="Claude has not changed anything yet">
      Register the keel server, or copy the brief into a claude.ai chat and paste its answer back. Whatever Claude changes shows up here as Claude&apos;s.
    </Hero>
  ) : null;

  const repo = repoRoot();
  const label = accounts[0] ?? "personal";
  const codeCmd = `claude mcp add keel --scope user -e BUDGET_ACCOUNT=${label} -- cmd /c pnpm --dir ${repo} -s mcp`;
  const desktopJson = JSON.stringify({ mcpServers: { keel: { command: "cmd", args: ["/c", "pnpm", "--dir", repo, "-s", "mcp"], env: { BUDGET_ACCOUNT: accounts[1] ?? label } } } }, null, 2);

  const subtitle = [plural(sorted.length, "doc") + " Claude reads", week === 0 ? "no changes by Claude in the last 7 days" : `${plural(week, "change")} by Claude in the last 7 days`, ...(last ? [`the latest ${relDays(last.at, today)}`] : [])].join(" · ");
  const tabHref = (k?: ActorKey) => `/claude${k ? `?actor=${k}` : ""}${sp.doc ? `${k ? "&" : "?"}doc=${sp.doc}` : ""}#activity`;
  // Undo sits on the newest row of each of Claude's batches.
  const firstOfBatch = new Set<number>();
  const seenBatch = new Set<string>();
  for (const r of rows) {
    if (!r.batchId || r.actor !== "claude" || seenBatch.has(r.batchId)) continue;
    seenBatch.add(r.batchId);
    firstOfBatch.add(r.id);
  }

  return (
    <PageShell title="Claude" subtitle={subtitle}>
      {hero}

      <StatStrip>
        <Stat
          label="Changes this week"
          value={week}
          href="/claude?actor=claude#activity"
          icon={<IconSpark />}
          tone="violet"
          badge={
            lastWeek > 0 &&
            week !== lastWeek && (
              <Pill tone="gray" className="tabular-nums" data-tip={`${plural(lastWeek, "change")} the 7 days before`}>
                {week > lastWeek ? "+" : "−"}
                {Math.abs(week - lastWeek)} vs last wk
              </Pill>
            )
          }
        />
        <Stat label="Drafts to review" value={draftsN} href={draftsN ? "/spending?status=review" : undefined} icon={<IconReceipt />} tone={draftsN ? "blue" : "gray"} />
        <Stat label="Batches to undo" value={undoable.length} suffix={undoable.length === 1 ? "batch" : "batches"} icon={<IconUndo />} tone="gray" />
        <Stat label="Last change" value={last ? relDays(last.at, today) : "none yet"} icon={<IconClock />} tone={lastAge == null ? "gray" : lastAge <= 1 ? "green" : lastAge > 7 ? "amber" : "gray"} />
      </StatStrip>

      <Split
        aside={
          <>
            <Card className="p-5">
              <CardHeader icon={<IconUsers />} tone="violet" title="Claude by client" hint={claudeRows.length === 2000 ? "the last 2,000 changes" : "every change"} />
              {seenRank.length === 0 ? (
                <Empty className="mt-4" icon={<IconSpark />} tone="violet" title="No client yet">
                  The app and account show up here after Claude&apos;s first change.
                </Empty>
              ) : (
                <>
                  <BarList className="mt-4" items={seenRank.map(([k, v]): BarItem => ({ key: k, label: bare(k), value: v.n, pct: (v.n / claudeRows.length) * 100, tone: "violet", tip: `last ${fmtWhen(v.last)}` }))} />
                  <Note className="mt-3">
                    {byLast.length === 1
                      ? `Every change came from ${bare(byLast[0]![0])}, the last ${relDays(byLast[0]![1].last, today)}.`
                      : `${bare(byLast[0]![0])} wrote last, ${relDays(byLast[0]![1].last, today)}; ${byLast
                          .slice(1, 4)
                          .map(([k, v]) => `${bare(k)} ${relDays(v.last, today)}`)
                          .join(", ")}.`}
                    {silent.length > 0 && ` Nothing from ${silent.join(" or ")} yet: check BUDGET_ACCOUNT in ${silent.length === 1 ? "its" : "their"} config.`}
                  </Note>
                </>
              )}
            </Card>

            <Card className="p-5">
              <CardHeader icon={<IconLink />} tone="blue" title="Connect Claude" hint="three doors, one set of rules" />
              <div className="mt-4 space-y-4 text-[12.5px]">
                <div className="space-y-1.5">
                  <div>Claude Code, once in any terminal:</div>
                  <Code text={codeCmd} label="the command" />
                </div>
                <details className="group">
                  <summary className="cursor-pointer list-none text-muted-foreground hover:text-foreground [&::-webkit-details-marker]:hidden">
                    <span className="group-open:hidden">Show the Claude Desktop config</span>
                    <span className="hidden group-open:inline">Hide the Claude Desktop config</span>
                  </summary>
                  <div className="mt-2 space-y-1.5">
                    <div>
                      Add this to <span className="font-mono">%APPDATA%\Claude\claude_desktop_config.json</span> and restart the app.
                    </div>
                    <Code text={desktopJson} label="the config" />
                  </div>
                </details>
                <div className="space-y-1.5">
                  <div>
                    Cowork or a script: a .json file with <span className="font-mono">{'{ "ops": [...] }'}</span> dropped in this folder is applied on the next page load and moved to done/.
                  </div>
                  <Code text={inboxDir()} label="the folder path" />
                </div>
              </div>
              <Note className="mt-4">
                BUDGET_ACCOUNT names the subscription next to Claude&apos;s changes.{" "}
                {accounts.length ? <>Use {accounts.join(" or ")}, the labels set in </> : <>Set the labels in </>}
                <Link href="/settings#claude" className="underline underline-offset-2 hover:text-foreground">
                  Settings
                </Link>
                . The server works with the app closed; <span className="font-mono">pnpm mcp:test</span> checks it.
              </Note>
            </Card>
          </>
        }
      >
        <div className="space-y-3">
          <nav aria-label="Docs" className="flex flex-wrap items-center gap-1.5">
            {sorted.map((d) => (
              <Link key={d.slug} href={d.slug === "playbook" ? "/claude" : `/claude?doc=${d.slug}`} className={cn("ui-chip", selected?.slug === d.slug && "ui-chip-active")} aria-current={selected?.slug === d.slug ? "page" : undefined}>
                {d.title}
              </Link>
            ))}
            <NewDoc />
          </nav>
          {selected ? (
            <DocEditor
              key={selected.slug}
              doc={selected}
              startEditing={sp.edit === "1"}
              isDefault={FIXED.includes(selected.slug)}
              note={selected.body.trim() ? `${plural(words(selected.body), "word")}. ${FIXED.includes(selected.slug) ? "Claude reads it at the start of every session, through MCP or in a copied brief." : `Claude reads it when it asks for the ${selected.slug} doc by name.`}` : undefined}
            />
          ) : (
            <Card className="p-5">
              <Empty icon={<IconNote />} tone="gray" title={`There is no doc called ${sp.doc ?? "playbook"}`}>
                <Link href="/claude" className="underline underline-offset-2 hover:text-foreground">
                  Open the playbook
                </Link>
              </Empty>
            </Card>
          )}
        </div>

        <div className="@container">
          <div className="grid grid-cols-[minmax(0,1fr)] items-start gap-4 @2xl:grid-cols-2">
            <Card className="p-5">
              <CardHeader icon={<IconCopy />} title="Copy for Claude" hint="the phone or the web" />
              <p className="mt-3 text-[13px] leading-relaxed text-muted-foreground">The playbook, this period (safe to spend, buckets, bills due, expected entries, goals, advances, wallets and categories) and how to answer with ops. Paste it into a claude.ai chat, then paste Claude&apos;s json block back here.</p>
              <div className="mt-4">
                <CopyForClaude label="Copy the brief" />
              </div>
              <Note className="mt-4">{pasted === 0 ? "Nothing came back through the paste box in the last 7 days." : `${plural(pasted, "change")} came back through the paste box in the last 7 days${pasted < week ? `, of Claude's ${week}` : ", every one of Claude's"}.`}</Note>
            </Card>
            <PasteOps />
          </div>
        </div>

        <Card id="activity" className="scroll-mt-20 overflow-hidden">
          <CardHeader className="px-5 pb-3 pt-5" icon={<IconActivity />} title="Activity" hint="who changed what, newest first" right={<Tabs items={[{ href: tabHref(), label: "All", count: total, active: !actor }, ...ACTORS.map((k) => ({ href: tabHref(k), label: ACTOR_LABEL[k], count: count(k), active: actor === k, tone: k === "claude" ? ("violet" as const) : undefined }))]} />} />
          {rows.length === 0 ? (
            <Empty className="mx-5 mb-5" icon={actor === "claude" ? <IconSpark /> : <IconActivity />} tone={actor === "claude" ? "violet" : "gray"} title={actor ? `Nothing by ${ACTOR_LABEL[actor]} yet` : "Nothing has changed yet"}>
              Every change, through any door, lands here with who made it.
            </Empty>
          ) : (
            <>
              <ul className="divide-y border-t">
                {rows.map((a) => {
                  const who = a.actor === "claude" ? fmtActor("claude", a.client) : a.who;
                  const batch = a.batchId ? live.get(a.batchId) : undefined;
                  const showUndo = a.actor === "claude" && firstOfBatch.has(a.id) && batch && !batch.locked;
                  return (
                    <li key={a.id} className="flex items-start gap-3 px-5 py-2.5">
                      <ActorMark actor={a.actor} label={who} className="mt-0.5" />
                      <span className="min-w-0 flex-1">
                        <span className="block text-[13.5px] leading-snug [overflow-wrap:anywhere]">{a.summary}</span>
                        <span className="mt-0.5 flex min-w-0 flex-wrap items-center gap-x-1.5 text-[12px] text-muted-foreground">
                          <span className={cn(a.actor === "claude" && "text-tone-violet")}>{who}</span>
                          {a.batchId && a.actor === "claude" && (
                            <>
                              <span className="text-muted-foreground/50">·</span>
                              <span className="font-mono text-[11px]" data-tip="Batch id: undo_batch takes it">
                                {a.batchId}
                              </span>
                            </>
                          )}
                          {batch?.locked && firstOfBatch.has(a.id) && (
                            <>
                              <span className="text-muted-foreground/50">·</span>
                              <span>in a closed period</span>
                            </>
                          )}
                        </span>
                      </span>
                      <Pill tone={VIA[a.via]?.tone ?? "gray"} className="hidden shrink-0 sm:inline-flex">
                        {VIA[a.via]?.label ?? a.via}
                      </Pill>
                      <span className="shrink-0 text-[12px] tabular-nums text-muted-foreground" data-tip={fmtWhen(a.at)}>
                        {relDays(a.at, today)}
                      </span>
                      {showUndo && <UndoBatch batch={a.batchId!} what={[batch.txns ? plural(batch.txns, "transaction") : null, batch.allocs ? plural(batch.allocs, "allocation") : null].filter(Boolean).join(" and ") + (batch.txns || batch.allocs ? "." : "")} />}
                    </li>
                  );
                })}
              </ul>
              <ActivityNote rows={rows} total={actor ? count(actor) : total} actor={actor} />
            </>
          )}
        </Card>
      </Split>
    </PageShell>
  );
}

/** The closing sentence of the activity card: which doors the shown changes came through. */
function ActivityNote({ rows, total, actor }: { rows: { via: string; actor: string }[]; total: number; actor?: ActorKey }) {
  if (rows.length < 3) return null;
  const byVia = new Map<string, number>();
  for (const r of rows) byVia.set(r.via, (byVia.get(r.via) ?? 0) + 1);
  const rank = [...byVia].sort((a, b) => b[1] - a[1]);
  const name = (v: string) => VIA[v]?.label ?? v;
  const shown = rows.length < total ? `the latest ${rows.length} of ${total.toLocaleString("en-US")}` : `all ${rows.length}`;
  const claude = actor ? null : rows.filter((r) => r.actor === "claude").length;
  return (
    <Note className="border-t px-5 py-3">
      {rank.length === 1 ? `Of ${shown}, every change came through ${name(rank[0]![0])}` : `Of ${shown}, ${rank.map(([v, n]) => `${n} came through ${name(v)}`).join(", ")}`}
      {claude ? `; ${claude} ${claude === 1 ? "is" : "are"} Claude's.` : "."}
    </Note>
  );
}

