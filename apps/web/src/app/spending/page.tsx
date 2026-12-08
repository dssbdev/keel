import Link from "next/link";
import { SECTOR_LABELS, type BucketKey, type EfaturaSector } from "@bt/schema";
import { getDb } from "@bt/db";
import { getSettings, periodSettings } from "@bt/db/ledger";
import { findTransactions, listCategories, listGoals, listWallets, type TxnView } from "@bt/db/read";
import { newLineCount } from "@bt/db/read-imports";
import { likelyDuplicates, type Candidate } from "@bt/db/import/dedupe";
import { addDays, periodByKey, periodFor, prevPeriod } from "@bt/db/money/periods";
import { PageShell } from "@/components/page-shell";
import { ActorMark, ClaudeMark, MerchantMark, WalletMark } from "@/components/avatar";
import { BarList, BucketPill, Callout, Card, CardHeader, Chips, Empty, KV, Money, MoreLink, Note, RowText, Split, StatusPill, TD, TH } from "@/components/ui";
import { IconActivity, IconClose, IconImports, IconInfo, IconReceipt } from "@/components/icons";
import { SpendingFilters, type FilterOption } from "@/components/spending/filters";
import { DuplicateFix, TxnActions, type EditInitial, type EditOptions } from "@/components/spending/txn-actions";
import { SidePanel } from "@/components/spending/panel";
import { fmtActor, fmtCents, fmtDate, fmtPeriod, plural, todayLisbon } from "@/lib/format";
import { BUCKET, SECTOR, TXN_KIND, TXN_SOURCE, bucketColor } from "@/lib/style";
import { OWNER_LABEL } from "@/lib/owner";
import { cn } from "@/lib/utils";

// Spending (SPEC §8.3): the ledger. Chips (needs review, meal card,
// fixed, flex, extras, all) with counts, filters (period, wallet, category, text), and the
// table: merchant mark, payee over category · wallet, when, bucket, amount, status. Claude's
// rows carry the violet spark. ?txn=ID opens the detail panel on the right: what it counts
// against, the receipt fields, the split lines, who wrote it (Undo batch for Claude's), edit,
// void, post, and a "Possible duplicate" card. The aside otherwise says where the money went
// and who wrote the rows.

type SP = { show?: string; period?: string; wallet?: string; category?: string; q?: string; txn?: string; more?: string; keep?: string };
type Show = "review" | "meal_card" | "fixed" | "flex" | "extras" | "all";

const SHOWS: Show[] = ["review", "meal_card", "fixed", "flex", "extras", "all"];
const SHOW_LABEL: Record<Show, string> = { review: "Needs review", meal_card: "Meal card", fixed: "Fixed", flex: "Flex", extras: "Extras", all: "All" };
const PAGE = 50;

const inShow = (t: TxnView, s: Show) => (s === "all" ? true : s === "review" ? t.status === "review" : t.postings.some((p) => p.bucket === s));
const uniq = <T,>(xs: T[]) => [...new Set(xs)];
const isIncome = (t: TxnView) => t.kind === "income" || (t.kind !== "transfer" && t.amountCents > 0);

/** "Eating out", "2 categories", "Transfer"; "Bank", "Meal card + Bank", "Bank → Cash". */
function cellMeta(t: TxnView) {
  const cats = uniq(t.postings.map((p) => p.categoryName).filter((x): x is string => !!x));
  const category = t.kind === "transfer" ? "Transfer" : cats.length > 1 ? `${cats.length} categories` : (cats[0] ?? TXN_KIND[t.kind as keyof typeof TXN_KIND]?.label ?? t.kind);
  const from = t.postings.find((p) => p.amountCents < 0)?.walletName;
  const to = t.postings.find((p) => p.amountCents > 0)?.walletName;
  const wallet = t.kind === "transfer" && from && to ? `${from} → ${to}` : uniq(t.postings.map((p) => p.walletName)).join(" + ");
  return { category, wallet, cats };
}

const titleOf = (t: TxnView) => t.payee ?? cellMeta(t).category;

export default async function SpendingPage({ searchParams }: { searchParams: Promise<SP> }) {
  const sp = await searchParams;
  const d = getDb();
  const today = todayLisbon();
  const settings = await getSettings(d);
  const ps = periodSettings(settings);
  const cur = periodFor(today, ps);
  const periodKey = sp.period === "all" ? null : /^\d{4}-\d{2}$/.test(sp.period ?? "") ? sp.period! : cur.key;
  const p = periodKey ? periodByKey(periodKey, ps) : null;
  const walletId = Number(sp.wallet) || undefined;
  const categoryId = Number(sp.category) || undefined;
  const q = (sp.q ?? "").trim().slice(0, 80);
  const show: Show = SHOWS.includes(sp.show as Show) ? (sp.show as Show) : "all";
  const limit = PAGE * Math.max(1, Math.min(40, Number(sp.more) || 1));
  const txnId = Number(sp.txn) || null;
  const keep = new Set((sp.keep ?? "").split(",").map(Number).filter(Boolean));

  const [rows, newLines, wallets, cats, goals, picked] = await Promise.all([
    findTransactions(d, { from: p?.start, to: p ? addDays(p.end, -1) : undefined, wallet: walletId, category: categoryId, text: q || undefined, status: ["posted", "review"], limit: 100_000 }),
    newLineCount(d),
    listWallets(d, { archived: true }),
    listCategories(d),
    listGoals(d),
    txnId ? findTransactions(d, { ids: [txnId], status: ["posted", "review", "expected", "void"], limit: 1 }).then((r) => r[0] ?? null) : Promise.resolve(null),
  ]);

  const counts = Object.fromEntries(SHOWS.map((s) => [s, rows.filter((t) => inShow(t, s)).length])) as Record<Show, number>;
  const list = rows.filter((t) => inShow(t, show));
  const shown = list.slice(0, limit);

  const link = (patch: Partial<SP>) => {
    const qs = new URLSearchParams(Object.entries({ show: sp.show, period: sp.period, wallet: sp.wallet, category: sp.category, q: sp.q, more: sp.more, txn: sp.txn, keep: sp.keep, ...patch }).filter(([, v]) => v) as [string, string][]);
    const s = qs.toString();
    return s ? `/spending?${s}` : "/spending";
  };

  // Totals in view (the filters, not the chip): spending is expense postings with the sign
  // flipped (refunds lower it); income is money in on income categories.
  let spent = 0;
  let income = 0;
  const byCategory = new Map<number, { name: string; bucket: BucketKey | null; cents: number }>();
  for (const t of rows) {
    for (const x of t.postings) {
      if (x.bucket && x.categoryId) {
        spent -= x.amountCents;
        const c = byCategory.get(x.categoryId) ?? { name: x.categoryName ?? "", bucket: x.bucket, cents: 0 };
        c.cents -= x.amountCents;
        byCategory.set(x.categoryId, c);
      } else if (t.kind === "income") income += x.amountCents;
    }
  }
  const topCats = [...byCategory.entries()].filter(([, c]) => c.cents > 0).sort((a, b) => b[1].cents - a[1].cents);
  const maxCat = Math.max(1, ...topCats.map(([, c]) => c.cents));
  const byActor = { owner: rows.filter((t) => t.actor === "owner").length, claude: rows.filter((t) => t.actor === "claude").length, system: rows.filter((t) => t.actor === "system").length };
  const claudeReview = rows.filter((t) => t.actor === "claude" && t.status === "review").length;
  const imported = rows.filter((t) => t.source === "import").length;

  const periodLabel = p ? fmtPeriod(p.key, today) : "All time";
  const subtitle = [periodLabel, `${fmtCents(spent, { whole: true })} spent`, income ? `${fmtCents(income, { whole: true })} in` : null, plural(rows.length, "transaction"), counts.review ? `${counts.review} to review` : null].filter(Boolean).join(" · ");

  // Filters: the last 12 periods and all time; wallets; categories by kind.
  const periods: FilterOption[] = [];
  for (let k = cur, i = 0; i < 12; i++, k = prevPeriod(k.key, ps)) periods.push({ value: k.key, label: `${fmtPeriod(k.key, today)}${k.key === cur.key ? " (now)" : ""}` });
  if (periodKey && !periods.some((x) => x.value === periodKey)) periods.push({ value: periodKey, label: fmtPeriod(periodKey, today) });
  periods.push({ value: "all", label: "All time" });
  const walletOpts: FilterOption[] = wallets.map((w) => ({ value: String(w.id), label: w.archivedAt ? `${w.name} (archived)` : w.name }));
  const catOpts: FilterOption[] = cats.map((c) => ({ value: String(c.id), label: c.name, group: c.kind === "income" ? "Income" : "Spending" }));

  const chips = SHOWS.map((s) => ({ href: link({ show: s === "all" ? undefined : s, more: undefined, txn: undefined, keep: undefined }), label: SHOW_LABEL[s], count: s === "review" ? counts.review + newLines : counts[s], active: s === show, tone: s === "review" ? ("blue" as const) : undefined }));
  const filtered = !!(walletId || categoryId || q);
  const closeHref = link({ txn: undefined, keep: undefined });

  // The detail panel's extras: possible duplicates, the batch, the edit form's options.
  let dup: Candidate | null = null;
  let batch: { id: string; count: number; byClaude: boolean } | null = null;
  if (picked && picked.status !== "void" && picked.status !== "expected" && (picked.kind === "expense" || picked.kind === "income")) {
    for (const w of uniq(picked.postings.map((x) => x.walletId))) {
      const cents = picked.postings.filter((x) => x.walletId === w).reduce((s, x) => s + x.amountCents, 0);
      const hit = (await likelyDuplicates(d, { walletId: w, date: picked.date, amountCents: cents, payee: picked.payee, excludeTxnId: picked.id })).find((c) => !keep.has(c.txnId));
      if (hit) {
        dup = hit;
        break;
      }
    }
  }
  if (picked?.batchId) {
    const inBatch = await findTransactions(d, { batch: picked.batchId, status: ["posted", "review", "expected"], limit: 1000 });
    batch = { id: picked.batchId, count: inBatch.length, byClaude: picked.actor === "claude" && inBatch.length > 0 };
  }
  const editOptions: EditOptions = {
    wallets: wallets.filter((w) => !w.archivedAt).map((w) => ({ id: w.id, name: w.name, food: w.scope === "food" })),
    categories: cats.map((c) => ({ id: c.id, name: c.name, kind: c.kind, mealCard: !!c.mealCard })),
    goals: goals.filter((g) => g.status === "active" || g.id === picked?.goalId).map((g) => ({ id: g.id, name: g.name })),
    sectors: Object.entries(SECTOR_LABELS).map(([value, label]) => ({ value, label })),
  };

  return (
    <PageShell title="Spending" subtitle={subtitle}>
      {picked && <TxnPanel t={picked} dup={dup} batch={batch} editOptions={editOptions} goals={goals} closeHref={closeHref} leaveHref={link({ keep: [...keep, dup?.txnId].filter(Boolean).join(",") })} />}
      <Split
        aside={
          <>
            <Card className="p-5">
              <CardHeader icon={<IconReceipt />} tone="gray" title="Where it went" hint={periodLabel} />
              {topCats.length ? (
                <>
                  <BarList className="mt-4" items={topCats.slice(0, 6).map(([id, c]) => ({ key: id, label: <><span aria-hidden className="size-2 shrink-0 rounded-full" style={{ backgroundColor: bucketColor(c.bucket) }} />{c.name}</>, value: <Money cents={c.cents} whole />, pct: (c.cents / maxCat) * 100, color: bucketColor(c.bucket), href: link({ category: String(id), txn: undefined, more: undefined }), tip: `${c.name} · ${fmtCents(c.cents)} · ${c.bucket ? BUCKET[c.bucket].label : ""}` }))} />
                  <Note className="mt-3">
                    {topCats[0]![1].name} took the most, {fmtCents(topCats[0]![1].cents, { whole: true })} of the {fmtCents(spent, { whole: true })} spent{topCats.length > 6 ? `; ${topCats.length - 6} more categories below the top six` : ""}.
                  </Note>
                </>
              ) : (
                <Empty className="mt-4" icon={<IconReceipt />} tone="gray" title="No spending here">
                  {filtered ? "Nothing matches these filters." : `Nothing is posted for ${periodLabel === "All time" ? "any period" : periodLabel} yet.`}
                </Empty>
              )}
            </Card>

            {rows.length > 0 && (
              <Card className="p-5">
                <CardHeader icon={<IconActivity />} tone="gray" title="Who wrote it" />
                <div className="mt-3">
                  <KV label={<span className="inline-flex items-center gap-2"><ActorMark actor="owner" size="sm" />{OWNER_LABEL}</span>}>{byActor.owner}</KV>
                  <KV label={<span className="inline-flex items-center gap-2"><ClaudeMark size="xs" />Claude</span>}>{byActor.claude}</KV>
                  {byActor.system > 0 && <KV label={<span className="inline-flex items-center gap-2"><ActorMark actor="system" size="sm" />System</span>}>{byActor.system}</KV>}
                </div>
                <Note className="mt-2">
                  {byActor.claude ? `Claude wrote ${byActor.claude} of the ${plural(rows.length, "row")}${claudeReview ? `; ${claudeReview} still ${claudeReview === 1 ? "needs" : "need"} review` : ""}.` : `Claude wrote none of the ${plural(rows.length, "row")}.`}
                  {imported ? ` ${imported} came from statements.` : ""}
                </Note>
              </Card>
            )}
          </>
        }
      >
        <Chips items={chips} />
        <SpendingFilters show={show === "all" ? "" : show} period={periodKey ?? "all"} wallet={walletId ? String(walletId) : ""} category={categoryId ? String(categoryId) : ""} q={q} periods={periods} wallets={walletOpts} categories={catOpts} />

        {show === "review" && newLines > 0 && (
          <Callout tone="blue" icon={<IconImports />} title={`${plural(newLines, "statement line waits", "statement lines wait")} in Imports`} actions={<Link href="/imports?show=review" className="ui-btn">Open Imports</Link>}>
            They post only once accepted there; this list holds the entries drafted for review.
          </Callout>
        )}

        <Card className="overflow-hidden">
          <CardHeader
            className="px-5 pb-3 pt-5"
            icon={<IconReceipt />}
            title={show === "all" ? "Ledger" : SHOW_LABEL[show]}
            count={list.length}
            hint={filtered ? <Link href={link({ wallet: undefined, category: undefined, q: undefined, more: undefined })} className="ui-link">Clear filters <IconClose className="size-3" /></Link> : periodLabel}
          />
          {shown.length ? (
            <>
              <div className="overflow-x-auto">
                <table className="w-full min-w-[640px] border-collapse text-sm">
                  <thead>
                    <tr>
                      <th className={TH}>Payee</th>
                      <th className={TH}>When</th>
                      <th className={TH}>Bucket</th>
                      <th className={cn(TH, "text-right")}>Amount</th>
                      <th className={cn(TH, "w-28")}>
                        <span className="sr-only">Status</span>
                      </th>
                    </tr>
                  </thead>
                  <tbody>
                    {shown.map((t) => {
                      const m = cellMeta(t);
                      const buckets = uniq(t.postings.map((x) => x.bucket).filter((x): x is BucketKey => !!x));
                      const inc = isIncome(t);
                      return (
                        <tr key={t.id} className={cn("border-t transition-colors", t.id === txnId ? "bg-accent/70" : "hover:bg-accent/40")}>
                          <td className={cn(TD, "max-w-[22rem]")}>
                            <Link href={link({ txn: String(t.id), keep: undefined })} scroll={false} className="flex min-w-0 items-center gap-3">
                              <MerchantMark name={titleOf(t)} />
                              <RowText title={titleOf(t)} meta={[m.category, m.wallet, t.actor === "claude" ? <ClaudeMark key="c" client={fmtActor(t.actor, t.client)} size="xs" /> : null]} />
                            </Link>
                          </td>
                          <td className={cn(TD, "whitespace-nowrap text-[13px] tabular-nums text-muted-foreground")}>{fmtDate(t.date)}</td>
                          <td className={TD}>
                            <span className="inline-flex flex-wrap gap-1">
                              {buckets.slice(0, 2).map((b) => (
                                <BucketPill key={b} bucket={b} />
                              ))}
                              {!buckets.length && <span className="text-muted-foreground/60">—</span>}
                            </span>
                          </td>
                          <td className={cn(TD, "text-right text-[13.5px]")}>
                            <Money cents={t.amountCents} sign={inc} tone={inc ? "green" : undefined} />
                          </td>
                          <td className={TD}>
                            <StatusPill status={t.status} />
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
              {list.length > shown.length && (
                <div className="border-t px-5 py-3">
                  <MoreLink href={link({ more: String((Number(sp.more) || 1) + 1), txn: undefined, keep: undefined })}>Show {Math.min(PAGE, list.length - shown.length)} more</MoreLink>
                </div>
              )}
              <LedgerNote list={list} show={show} />
            </>
          ) : (
            <Empty className="mx-5 mb-5" icon={<IconReceipt />} tone={show === "review" ? "green" : "gray"} title={show === "review" ? "Nothing needs review" : filtered ? "Nothing matches these filters" : `No ${show === "all" ? "transactions" : `${SHOW_LABEL[show]} spending`} in ${periodLabel === "All time" ? "the ledger" : periodLabel}`} />
          )}
        </Card>
      </Split>
    </PageShell>
  );
}

/** The ledger's closing sentence, from the rows in the chip. */
function LedgerNote({ list, show }: { list: TxnView[]; show: Show }) {
  if (show === "review") {
    const claude = list.filter((t) => t.actor === "claude").length;
    const meal = list.filter((t) => t.postings.some((x) => x.walletKind === "meal_card")).length;
    return <Note className="border-t px-5 py-3">{`${plural(list.length, "entry waits", "entries wait")}${claude ? `, ${claude} drafted by Claude` : ""}${meal ? `, ${meal} on the meal card` : ""}; review entries count nowhere until posted.`}</Note>;
  }
  if (show === "all") return null;
  const cents = list.reduce((s, t) => s - t.postings.filter((x) => x.bucket === show).reduce((a, x) => a + x.amountCents, 0), 0);
  const payees = new Map<string, number>();
  for (const t of list) payees.set(titleOf(t), (payees.get(titleOf(t)) ?? 0) + 1);
  const top = [...payees].sort((a, b) => b[1] - a[1])[0];
  return (
    <Note className="border-t px-5 py-3">
      {fmtCents(cents)} in {SHOW_LABEL[show]} across {plural(list.length, "transaction")}
      {top && top[1] > 1 ? `; ${top[0]} comes up most, ${plural(top[1], "time")}` : ""}.
    </Note>
  );
}

function TxnPanel({ t, dup, batch, editOptions, goals, closeHref, leaveHref }: { t: TxnView; dup: Candidate | null; batch: { id: string; count: number; byClaude: boolean } | null; editOptions: EditOptions; goals: { id: number; name: string }[]; closeHref: string; leaveHref: string }) {
  const m = cellMeta(t);
  const inc = isIncome(t);
  const buckets = uniq(t.postings.map((x) => x.bucket).filter((x): x is BucketKey => !!x));
  const goal = t.goalId ? goals.find((g) => g.id === t.goalId) : null;
  const sector = t.efatura && t.efatura in SECTOR ? SECTOR[t.efatura as EfaturaSector].label : null;
  const p0 = t.postings[0];
  const single = t.postings.length === 1 && (t.kind === "expense" || t.kind === "income");
  const edit: EditInitial | null = t.status === "posted" || t.status === "review" ? { kind: t.refundOf ? "expense" : t.kind, single, payee: t.payee ?? "", note: t.note ?? "", date: t.date, amount: single ? (Math.abs(t.amountCents) / 100).toFixed(2) : null, walletId: p0?.walletId ?? null, categoryId: p0?.categoryId ?? null, goalId: t.goalId, efatura: t.efatura ?? "", vatRate: t.vatRate ? String(t.vatRate) : "", nif: t.nifOnInvoice == null ? "" : t.nifOnInvoice ? "yes" : "no" } : null;
  const who = fmtActor(t.actor, t.client);
  const wallets = uniq(t.postings.map((x) => x.walletId)).map((id) => t.postings.find((x) => x.walletId === id)!);

  return (
    <SidePanel closeHref={closeHref} label={`Transaction: ${titleOf(t)}`} icon={<MerchantMark name={titleOf(t)} size="md" />} title={titleOf(t)} meta={<>{fmtDate(t.date)}<StatusPill status={t.status} showPosted /></>}>
      <div className="text-[26px] font-medium leading-none tracking-tight">
        <Money cents={t.amountCents} sign={inc} tone={inc ? "green" : undefined} />
      </div>

      {t.status === "review" && (
        <Callout tone="blue" icon={<IconInfo />} className="mt-4">
          {t.actor === "claude" ? `Drafted by ${who}` : t.source === "import" ? "From a statement" : "Drafted"} on {fmtDate(t.createdAt)}; it counts in no balance or bucket until posted.
        </Callout>
      )}
      {t.status === "void" && (
        <Callout tone="gray" className="mt-4" title="Void">
          {t.voidReason ?? "Voided"}: it counts nowhere, and the row stays.
        </Callout>
      )}

      <div className="mt-4">
        <KV label="Wallet">
          <span className="inline-flex items-center gap-1.5">
            {wallets.map((x) => (
              <WalletMark key={x.walletId} name={x.walletName} kind={x.walletKind} size="xs" />
            ))}
            {m.wallet}
          </span>
        </KV>
        <KV label="Category">{m.category}</KV>
        <KV label="Bucket">
          <span className="inline-flex gap-1">
            {buckets.length ? buckets.map((b) => <BucketPill key={b} bucket={b} />) : <span className="text-muted-foreground">none</span>}
          </span>
        </KV>
        {t.kind !== "income" && t.kind !== "transfer" && (
          <>
            <KV label="e-fatura">{sector ?? "none"}</KV>
            <KV label="NIF on the invoice">{t.nifOnInvoice == null ? "not set" : t.nifOnInvoice ? "yes" : "no"}</KV>
            <KV label="VAT rate">{t.vatRate ? `${t.vatRate}%` : "not set"}</KV>
          </>
        )}
        <KV label="Goal">
          {goal ? (
            <Link href={`/plans?goal=${goal.id}`} className="hover:underline">
              {goal.name}
            </Link>
          ) : (
            "none"
          )}
        </KV>
        <KV label="Source">{TXN_SOURCE[t.source as keyof typeof TXN_SOURCE] ?? t.source}</KV>
        <KV label="Written by">
          <span className="inline-flex items-center gap-1.5">
            <ActorMark actor={t.actor} label={who} size="sm" />
            {who}
          </span>
        </KV>
        {batch && (
          <KV label="Batch" wrap>
            <span className="text-muted-foreground">{batch.id}</span> · {plural(batch.count, "transaction")}
          </KV>
        )}
        {t.note && (
          <KV label="Note" wrap>
            {t.note}
          </KV>
        )}
      </div>

      {t.postings.length > 1 && t.kind !== "transfer" && (
        <div className="mt-4">
          <div className="ui-section-label mb-1">Split lines</div>
          {t.postings.map((x, i) => (
            <KV key={i} label={`${x.categoryName ?? "no category"} · ${x.walletName}`}>
              <Money cents={x.amountCents} />
            </KV>
          ))}
        </div>
      )}

      {dup && (
        <Callout tone="amber" className="mt-4" title="Possible duplicate" actions={<DuplicateFix id={t.id} otherId={dup.txnId} leaveHref={leaveHref} />}>
          <Link href={`/spending?txn=${dup.txnId}`} className="underline underline-offset-2">
            {dup.payee ?? "A transaction"}
          </Link>
          , {fmtCents(dup.cents)} on the same wallet on {fmtDate(dup.date)}, {dup.status === "review" ? "waiting for review" : "posted"} by {fmtActor(dup.actor, dup.client)}.
        </Callout>
      )}

      <div className="mt-4 border-t pt-4">
        <TxnActions id={t.id} status={t.status} batch={batch} edit={edit} options={editOptions} closeHref={closeHref} />
      </div>
    </SidePanel>
  );
}

export const metadata = { title: "Spending" };
