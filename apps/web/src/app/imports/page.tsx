import Link from "next/link";
import { getDb } from "@bt/db";
import { findTransactions, listCategories, listWallets } from "@bt/db/read";
import { importLineView, importQueue, listImportProfiles, recentBatches, rulesLearned, IMPORT_SHOWS, type ImportLineView, type ImportShow } from "@bt/db/read-imports";
import { PageShell } from "@/components/page-shell";
import { MerchantMark, WalletMark } from "@/components/avatar";
import { BarList, Callout, Card, CardHeader, Chips, Empty, Figure, KV, Money, MoreLink, Note, Pill, Split } from "@/components/ui";
import { IconCard, IconClock, IconClose, IconImports, IconInfo, IconRepeat, IconSpark, IconUpload } from "@/components/icons";
import { AcceptAll, LinesTable, MatchCell } from "@/components/imports/lines-table";
import { LineReview } from "@/components/imports/line-review";
import { UploadForm, type ProfileChoice } from "@/components/imports/upload-form";
import { merchantOf, optionsFor, type CategoryOption } from "@/components/imports/options";
import { SidePanel } from "@/components/spending/panel";
import { clip, fmtActor, fmtCents, fmtDate, fmtDay, plural, relDays, todayLisbon } from "@/lib/format";
import { IMPORT_LINE } from "@/lib/style";

// Imports (SPEC §8.4): the review queue behind the release gate.
// Chips (all / needs review / matched / duplicates) over the lines table; each line carries
// its learned category, its match and a duplicate flag, and is accepted, rejected or split.
// ?line=ID opens the review panel at the top of the aside. Side cards: upload a statement,
// waiting on you, rules learned, the meal-card note. Every card ends on a computed sentence.

type SP = { show?: string; line?: string; wallet?: string; more?: string; split?: string };

const SHOW_LABEL: Record<ImportShow, string> = { all: "All", review: "Needs review", matched: "Matched", duplicates: "Duplicates" };
const PAGE = 100;

export default async function ImportsPage({ searchParams }: { searchParams: Promise<SP> }) {
  const sp = await searchParams;
  const d = getDb();
  const today = todayLisbon();
  const walletFilter = Number(sp.wallet) || null;
  const limit = PAGE * Math.max(1, Math.min(20, Number(sp.more) || 1));
  const asked = IMPORT_SHOWS.includes(sp.show as ImportShow) ? (sp.show as ImportShow) : null;
  const first = await importQueue(d, { show: asked ?? "review", limit, wallet: walletFilter });
  // With no chip asked for, the queue opens on what needs review, or on everything when nothing does.
  const show: ImportShow = asked ?? (first.counts.review ? "review" : "all");
  const lineId = Number(sp.line) || null;
  const [q, rules, wallets, cats, profiles, batches, drafts, picked] = await Promise.all([
    show === (asked ?? "review") ? first : importQueue(d, { show, limit, wallet: walletFilter }),
    rulesLearned(d),
    listWallets(d),
    listCategories(d),
    listImportProfiles(d),
    recentBatches(d, 3),
    findTransactions(d, { status: "review", limit: 500 }),
    lineId ? importLineView(d, lineId) : Promise.resolve(null),
  ]);
  const categories: CategoryOption[] = cats.map((c) => ({ id: c.id, name: c.name, kind: c.kind, mealCard: !!c.mealCard }));

  const link = (patch: Partial<SP>) => {
    const p = new URLSearchParams(Object.entries({ show: sp.show, wallet: sp.wallet, more: sp.more, ...patch }).filter(([, v]) => v) as [string, string][]);
    const s = p.toString();
    return s ? `/imports?${s}` : "/imports";
  };
  const base = link({ show, line: undefined });

  const waiting = q.counts.review;
  const fresh = q.lines.filter((l) => l.status === "new");
  const suggestible = fresh.filter((l) => !l.duplicate && (l.match || optionsFor(l, categories).some((c) => c.id === l.suggestedCategoryId)));

  // The upload card's choices: detect, Revolut, every saved profile.
  const profileChoices: ProfileChoice[] = [{ value: "auto", label: "Detect" }, { value: "revolut", label: "Revolut" }, ...profiles.map((p) => ({ value: String(p.id), label: p.walletName ? `${p.name} · ${p.walletName}` : p.name }))];
  const uploadWallets = wallets.filter((w) => w.kind !== "meal_card").map((w) => ({ id: w.id, name: w.name }));
  const lastBatch = batches[0];
  const defaultWallet = lastBatch ? (uploadWallets.find((w) => w.name === lastBatch.walletName)?.id ?? uploadWallets[0]?.id ?? null) : (uploadWallets[0]?.id ?? null);

  // Rules learned: the top payees by hits.
  const maxHits = Math.max(1, ...rules.map((r) => r.hits));
  const topRule = rules[0];

  // The meal card: Claude adds the movements for review; they wait in Spending.
  const mealName = wallets.find((w) => w.kind === "meal_card")?.name ?? "Meal card";
  const mealDrafts = drafts.filter((t) => t.postings.some((p) => p.walletKind === "meal_card"));
  const mealByClaude = mealDrafts.filter((t) => t.actor === "claude").length;

  const subtitle = waiting
    ? [plural(waiting, "line waits", "lines wait") + " for you", q.counts.matched ? `${q.counts.matched} matched to expected entries` : null, q.counts.duplicates ? `${plural(q.counts.duplicates, "possible duplicate")}` : null, `${plural(rules.length, "rule")} learned`].filter(Boolean).join(" · ")
    : q.counts.all
      ? `Every imported line is decided · ${plural(q.counts.all, "line")} imported · ${plural(rules.length, "rule")} learned`
      : "No statement imported yet";

  const chips = IMPORT_SHOWS.map((s) => ({ href: link({ show: s, line: undefined, more: undefined }), label: SHOW_LABEL[s], count: q.counts[s], active: s === show, tone: s === "review" ? ("blue" as const) : s === "duplicates" ? ("amber" as const) : undefined }));
  const filteredWallet = walletFilter ? wallets.find((w) => w.id === walletFilter) : null;

  return (
    <PageShell
      title="Imports"
      subtitle={subtitle}
      actions={
        <Link href="/imports/wizard" className="ui-btn">
          <IconUpload className="size-4" />
          Map a new file
        </Link>
      }
    >
      <Callout tone="blue" icon={<IconInfo />} title="Release gate is on: nothing posts until you confirm.">
        {waiting ? `${plural(waiting, "line")} from ${plural(q.statements || 1, "statement")} ${waiting === 1 ? "waits" : "wait"}: ${q.ready} ${q.ready === 1 ? "has" : "have"} a learned category or an expected entry to confirm.` : null}
      </Callout>

      {picked && <ReviewPanel key={`${picked.id}-${sp.split ? 1 : 0}`} line={picked} categories={categories} backHref={base} today={today} startSplit={!!sp.split} />}
      <Split
        aside={
          <>

            <Card className="p-5">
              <CardHeader icon={<IconUpload />} tone="blue" title="Upload a statement" />
              <div className="mt-4">
                <UploadForm wallets={uploadWallets} profiles={profileChoices} defaultWallet={defaultWallet} />
              </div>
              {lastBatch && (
                <Note className="mt-3">
                  Last: {lastBatch.fileName ?? "a statement"} for {lastBatch.walletName}, {fmtDay(lastBatch.createdAt)}, {plural(lastBatch.rows, "line")}
                  {lastBatch.open ? `, ${lastBatch.open} still open` : ", all decided"}.
                </Note>
              )}
            </Card>

            <Card className="p-5">
              <CardHeader icon={<IconClock />} tone={waiting ? "blue" : "green"} title="Waiting on you" />
              {waiting && q.oldest ? (
                <>
                  <Figure className="mt-4" value={waiting} suffix={waiting === 1 ? "line to decide" : "lines to decide"} />
                  <div className="mt-3">
                    {q.byWallet.map((w) => (
                      <KV key={w.walletId} label={<span className="inline-flex items-center gap-2"><WalletMark name={w.name} kind={w.kind} size="xs" />{w.name}</span>}>
                        <Link href={link({ wallet: walletFilter === w.walletId ? undefined : String(w.walletId), line: undefined })} className="hover:underline">
                          {w.n}
                        </Link>
                      </KV>
                    ))}
                  </div>
                  <Note className="mt-2">
                    {q.oldest.waitedDays === 0 ? `The oldest, ${clip(q.oldest.payee, 32)}, was staged today.` : `The oldest, ${clip(q.oldest.payee, 32)} from ${fmtDay(q.oldest.date)}, has waited ${plural(q.oldest.waitedDays, "day")}, since ${fmtDay(q.oldest.createdAt)}.`}
                  </Note>
                </>
              ) : (
                <Empty className="mt-4" icon={<IconImports />} tone="green" title="Nothing waits">
                  {q.counts.all ? "Every imported line is accepted or rejected." : "Upload a statement and its lines wait here."}
                </Empty>
              )}
            </Card>

            <Card className="p-5">
              <CardHeader icon={<IconRepeat />} tone="blue" title="Rules learned" count={rules.length || null} />
              {rules.length ? (
                <>
                  <BarList className="mt-4" items={rules.slice(0, 6).map((r) => ({ key: r.id, label: <><MerchantMark name={r.pattern} size="xs" />{r.pattern}</>, value: <span className="text-muted-foreground">{r.categoryName} · {r.hits}</span>, pct: (r.hits / maxHits) * 100, tip: `${r.pattern} → ${r.categoryName}: used ${plural(r.hits, "time")}` }))} />
                  {topRule && (
                    <Note className="mt-3">
                      &ldquo;{topRule.pattern}&rdquo; is the most used rule, {plural(topRule.hits, "time")}, as {topRule.categoryName}
                      {rules.length > 6 ? `; ${rules.length - 6} more below the top six` : ""}.
                    </Note>
                  )}
                </>
              ) : (
                <Empty className="mt-4" icon={<IconRepeat />} tone="gray" title="No rules yet">
                  Accepting a line teaches one: the payee maps to its category.
                </Empty>
              )}
            </Card>

            <Card className="p-5">
              <CardHeader icon={<IconCard />} tone="gray" title={mealName} />
              <p className="mt-3 text-[13.5px] leading-relaxed">Paste the {mealName} movements into Claude: it adds them for review.</p>
              {mealDrafts.length > 0 && (
                <Note className="mt-2">
                  <Link href="/spending?show=review" className="text-foreground hover:underline">
                    {plural(mealDrafts.length, "meal-card entry waits", "meal-card entries wait")} in Spending
                  </Link>
                  {mealByClaude ? `, ${mealByClaude} of them from Claude.` : "."}
                </Note>
              )}
            </Card>
          </>
        }
      >
        <Chips items={chips} />

        <Card className="overflow-hidden">
          <CardHeader
            className="px-5 pb-3 pt-5"
            icon={<IconImports />}
            title="Statement lines"
            count={q.shown}
            hint={filteredWallet ? <span className="inline-flex items-center gap-1.5">{filteredWallet.name}<Link href={link({ wallet: undefined, line: undefined })} className="ui-icon-btn size-5" aria-label="Show every wallet"><IconClose className="size-3" /></Link></span> : show === "all" ? "decided lines included" : null}
            right={<AcceptAll ids={suggestible.map((l) => l.id)} count={suggestible.length} />}
          />
          {q.lines.length ? (
            <>
              <LinesTable lines={q.lines} categories={categories} base={base} selectedId={lineId} />
              {q.shown > q.lines.length && (
                <div className="border-t px-5 py-3">
                  <MoreLink href={link({ more: String((Number(sp.more) || 1) + 1) })}>Show {Math.min(PAGE, q.shown - q.lines.length)} more</MoreLink>
                </div>
              )}
              <QueueNote lines={q.lines} show={show} />
            </>
          ) : (
            <Empty className="mx-5 mb-5" icon={<IconImports />} tone={show === "review" || show === "duplicates" ? "green" : "gray"} title={show === "duplicates" ? "No possible duplicates" : show === "matched" ? "No line matches an expected entry" : show === "review" ? "Nothing to review" : "No statement lines yet"}>
              {show === "all" ? "Upload a Revolut statement, or map another bank's file once in the wizard." : null}
            </Empty>
          )}
        </Card>
      </Split>
    </PageShell>
  );
}

/** The table's closing sentence: what the visible lines add up to. */
function QueueNote({ lines, show }: { lines: { amountCents: number; status: string; match: unknown; duplicate: unknown }[]; show: ImportShow }) {
  const open = lines.filter((l) => l.status === "new");
  if (!open.length) return null;
  const out = open.filter((l) => l.amountCents < 0).reduce((s, l) => s - l.amountCents, 0);
  const inn = open.filter((l) => l.amountCents > 0).reduce((s, l) => s + l.amountCents, 0);
  const dup = open.filter((l) => l.duplicate).length;
  return (
    <Note className="border-t px-5 py-3">
      {show === "all" ? "Open lines here" : "These lines"} hold {fmtCents(out)} going out{inn ? ` and ${fmtCents(inn)} coming in` : ""}
      {dup ? `; ${plural(dup, "looks", "look")} like ${dup === 1 ? "a transaction" : "transactions"} already in the ledger, so ${dup === 1 ? "it is" : "they are"} left out of Accept all` : ""}.
    </Note>
  );
}

function ReviewPanel({ line, categories, backHref, today, startSplit }: { line: ImportLineView; categories: CategoryOption[]; backHref: string; today: string; startSplit: boolean }) {
  const income = line.amountCents > 0;
  const raw = Object.entries(line.raw ?? {}).filter(([, v]) => v != null && v !== "" && typeof v !== "boolean");
  const s = IMPORT_LINE[line.status];
  return (
    <SidePanel closeHref={backHref} label={`Statement line: ${line.payee}`} icon={<MerchantMark name={merchantOf(line.payee)} size="md" />} title={line.payee} meta={<>{fmtDate(line.date)}<Pill tone={s.tone}>{s.label}</Pill></>}>
      <div className="text-[26px] font-medium leading-none tracking-tight">
        <Money cents={line.amountCents} sign={income} tone={income ? "green" : undefined} />
      </div>
      <div className="mt-4">
        <KV label="Wallet">{line.walletName}</KV>
        <KV label="Statement" wrap>
          {line.fileName ?? "pasted text"} · {relDays(line.createdAt, today)}
        </KV>
        <KV label="Staged by">
          <span className="inline-flex items-center gap-1.5">
            {line.batchActor === "claude" && <IconSpark className="size-3.5 text-tone-violet" />}
            {fmtActor(line.batchActor, line.batchClient)}
          </span>
        </KV>
        {line.balanceCents != null && <KV label="Balance after">{fmtCents(line.balanceCents)}</KV>}
        <KV label="Learned category">{line.suggestedCategoryName ?? "none yet"}</KV>
        <KV label="Match">
          <MatchCell line={line} />
        </KV>
        {raw.map(([k, v]) => (
          <KV key={k} label={k} wrap>
            {String(v)}
          </KV>
        ))}
      </div>
      {line.duplicate && (
        <Callout tone="amber" className="mt-4" title="Possible duplicate">
          {line.duplicate.payee ?? "A transaction"}, {fmtCents(line.duplicate.cents)} on {fmtDate(line.duplicate.date)}, is already in the ledger ({fmtActor(line.duplicate.actor, line.duplicate.client)}).{" "}
          <Link href={`/spending?txn=${line.duplicate.txnId}`} className="underline underline-offset-2">
            Open it
          </Link>
          ; rejecting this line keeps that one and posts nothing.
        </Callout>
      )}
      {line.status === "new" ? (
        <div className="mt-4 border-t pt-4">
          <LineReview line={line} categories={categories} backHref={backHref} startSplit={startSplit} />
        </div>
      ) : (
        line.status === "accepted" &&
        line.txnId && (
          <Note className="mt-3">
            Accepted {line.decidedAt ? fmtDay(line.decidedAt) : ""}:{" "}
            <Link href={`/spending?txn=${line.txnId}`} className="text-foreground hover:underline">
              open the transaction
            </Link>
            .
          </Note>
        )
      )}
    </SidePanel>
  );
}

export const metadata = { title: "Imports" };
