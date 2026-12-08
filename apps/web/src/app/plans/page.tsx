import Link from "next/link";
import { cookies } from "next/headers";
import type { GoalKind } from "@bt/schema";
import { getDb } from "@bt/db";
import { getSettings, periodSettings } from "@bt/db/ledger";
import { advancesWithState, listCategories, listWallets, periodSummary, type AdvanceView } from "@bt/db/read";
import { advanceLimits, extraMoney, goalDetail, goalsPlanned, plansView, waitingSaved, type AdvanceLimits, type ExtraMoney, type GoalDetail, type GoalPlan, type PlansView, type WaitingSaved, type WishView } from "@bt/db/read-plans";
import { nextPeriod } from "@bt/db/money/periods";
import { BucketPill, Callout, Card, CardHeader, Empty, Figure, KV, Meter, Money, Note, Pill, RowText, SegBar, Split, TD, TH, Tile } from "@/components/ui";
import { ClaudeMark, MerchantMark } from "@/components/avatar";
import { IconCalendar, IconChevronRight, IconExternal, IconGoal, IconHourglass, IconInfo, IconPlans, IconPlus, IconSavings, IconTransfer } from "@/components/icons";
import { PageShell } from "@/components/page-shell";
import { AffordCard } from "@/components/plans/afford-card";
import { Drawer, DrawerSection } from "@/components/plans/drawer";
import { FreedUpBanner } from "@/components/plans/freed-up";
import { GoalForm } from "@/components/plans/goal-form";
import { AddWish, MoveToGoal, OpenAdvance, RepayAdvance, WishActions, type Source } from "@/components/plans/money-actions";
import { centsInput, FIT, GOAL_ICON, numberWord } from "@/components/plans/meta";
import { andList, fmtActor, fmtCents, fmtDate, fmtDay, fmtHost, fmtPeriod, plural, relDays, todayLisbon } from "@/lib/format";
import { ADVANCE_STATUS, BUCKET, GOAL_KIND, GOAL_PACE, GOAL_STATUS } from "@/lib/style";
import { cn } from "@/lib/utils";
import type { GoalFormInput } from "./actions";

export const metadata = { title: "Plans" };

// Plans (SPEC §8.6): one list of cards, active goals by priority,
// then wishes (ready first), then open advances. Each card is one line until it is opened in
// place, which shows its numbers and its controls; done goals and repaid advances fold into
// one group at the bottom. Above it the green "money freed up" banner when ready wishes fit
// in Extras; beside it three side cards: Can I afford it?, what waiting saved, where the
// extra money went. ?goal=ID opens a goal in the drawer (?goal=new adds one); ?buy=ID opens a
// wish's card and its Buy dialog. No gold button here: nothing on this page is a confirm, a
// close or a split.

const whole = (c: number) => fmtCents(c, { whole: true });
const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

export default async function PlansPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const sp = await searchParams;
  const today = todayLisbon();
  const db = getDb();
  const s = await getSettings(db);
  const v = await plansView(db, today);
  const goalParam = typeof sp.goal === "string" ? sp.goal : null;
  const [allGoals, saved, extra, limits, repaid, summary, wallets, categories, jar, detail] = await Promise.all([
    goalsPlanned(db, {}, today, s),
    waitingSaved(db, today),
    extraMoney(db, today),
    advanceLimits(db, today, s, v.advances),
    advancesWithState(db, { status: "repaid" }, today, s),
    periodSummary(db, undefined, s, today),
    listWallets(db),
    listCategories(db, { kind: "expense" }),
    cookies(),
    goalParam && goalParam !== "new" && /^\d+$/.test(goalParam) ? goalDetail(db, Number(goalParam), today) : Promise.resolve(null),
  ]);

  // Where money can come from for a goal or an early repayment, with what each holds now.
  const sources: Source[] = [
    { value: "unassigned", label: "Ready to assign", cents: summary.readyToAssign },
    ...summary.buckets.filter((b) => b.key !== "meal_card" && b.key !== "goals").map((b) => ({ value: `bucket:${b.key}`, label: b.name, cents: b.available })),
    ...v.goals.map((g) => ({ value: `goal:${g.id}`, label: g.name, cents: g.savedCents })),
  ];
  const ready = v.wishes.filter((w) => w.ready);
  const fu = v.freedUp;
  const fuKey = `${fu.extrasCents}:${fu.fitting.map((w) => w.id).join(",")}`;
  const showFreed = fu.fitting.length > 0 && jar.get("bt-freed-left")?.value !== fuKey;
  const firstPeriod = fmtPeriod(nextPeriod(summary.period.key, periodSettings(s)).key, today);
  const buyId = typeof sp.buy === "string" && /^\d+$/.test(sp.buy) ? Number(sp.buy) : null;

  const subtitle = [plural(v.goals.length, "goal"), `${ready.length} ${ready.length === 1 ? "wish" : "wishes"} ready`, v.advances.length ? `${plural(v.advances.length, "advance")} repaying` : "no advance open"].join(" · ");

  return (
    <PageShell
      title="Plans"
      subtitle={subtitle}
      actions={
        <>
          <Link href="/plans?goal=new" scroll={false} className="ui-btn-primary">
            <IconPlus className="size-4" />
            New goal
          </Link>
          <AddWish goals={v.goals.map((g) => ({ id: g.id, name: g.name }))} today={today} wait={s.wishWait} />
          <OpenAdvance maxMonths={limits.maxMonths} rooms={limits.byBucket} firstPeriod={firstPeriod} />
        </>
      }
    >
      {showFreed && (
        <FreedUpBanner k={fuKey} title={`${whole(fu.extrasCents)} freed up in Extras: ${numberWord(fu.fitting.length)} ${fu.fitting.length === 1 ? "wish fits" : "wishes fit"}`} buyHref={`/plans?buy=${fu.fitting[0]!.id}`}>
          {andList(fu.fitting.slice(0, 3).map((w) => `${w.name} (${whole(w.priceCents)})`))}
          {fu.fitting.length > 3 ? ` and ${fu.fitting.length - 3} more` : ""} {fu.fitting.length === 1 ? "has" : "have"} finished waiting; {whole(fu.leftAfterCents)} would stay in Extras.
        </FreedUpBanner>
      )}

      <Split
        aside={
          <>
            <AffordCard goals={v.goals.map((g) => ({ id: g.id, name: g.name }))} today={today} />
            <WaitingSavedCard w={saved} wait={s.wishWait} />
            <ExtraMoneyCard x={extra} today={today} />
          </>
        }
      >
        <PlanList v={v} closed={allGoals.filter((g) => g.status !== "active")} repaid={repaid} limits={limits} sources={sources} today={today} wallets={wallets.filter((w) => !w.archivedAt).map((w) => ({ id: w.id, name: w.name, kind: w.kind }))} categories={categories.map((c) => ({ id: c.id, name: c.name, bucketKey: c.bucketKey }))} buyId={buyId} wait={s.wishWait} />
      </Split>

      {goalParam === "new" && (
        <Drawer closeHref="/plans" label="New goal" icon={<Tile icon={<IconGoal />} />} title="New goal">
          <GoalForm goalId={null} closeHref="/plans" initial={{ name: "", kind: "trip", target: "", date: "", priority: String(Math.max(0, ...v.goals.map((g) => g.priority)) + 1), status: "active", vaultNote: "", lines: [] }} />
        </Drawer>
      )}
      {detail && <GoalDrawer d={detail} sources={sources.filter((x) => x.value !== `goal:${detail.goal.id}`)} today={today} />}
    </PageShell>
  );
}

// ── the list ────────────────────────────────────────────────────────────────
type Wait = { thresholdCents: number; shortDays: number; longDays: number };
/** What a wish's Buy dialog needs, shared by every wish card. */
type BuyCtx = { wallets: { id: number; name: string }[]; categories: { id: number; name: string; bucketKey: string | null }[]; defaultWalletId: number | null; defaultCategoryId: number | null; buyId: number | null };

function PlanList({ v, closed, repaid, limits, sources, today, wallets, categories, buyId, wait }: { v: PlansView; closed: GoalPlan[]; repaid: AdvanceView[]; limits: AdvanceLimits; sources: Source[]; today: string; wallets: { id: number; name: string; kind: string }[]; categories: { id: number; name: string; bucketKey: string | null }[]; buyId: number | null; wait: Wait }) {
  const ready = v.wishes.filter((w) => w.ready);
  const waiting = v.wishes.filter((w) => !w.ready).sort((a, b) => a.waitUntil.localeCompare(b.waitUntil));
  const open = v.goals.length + v.wishes.length + v.advances.length;
  const done = [...closed.map((g) => ({ g })), ...repaid.slice(0, 6).map((a) => ({ a }))];
  const defaultWallet = wallets.find((w) => w.kind === "bank") ?? wallets.find((w) => w.kind !== "meal_card");
  const defaultCategory = categories.find((c) => c.name === "Other") ?? categories.find((c) => c.bucketKey === "extras");
  const buy: BuyCtx = { wallets: wallets.map((w) => ({ id: w.id, name: w.name })), categories, defaultWalletId: defaultWallet?.id ?? null, defaultCategoryId: defaultCategory?.id ?? null, buyId };
  const capParts = (["flex", "extras"] as const).filter((k) => limits.byBucket[k].limitCents > 0).map((k) => `${whole(limits.byBucket[k].limitCents)} against ${BUCKET[k].label}`);
  const caps = capParts.length ? `Advances are capped at ${andList(capParts)} outstanding, over at most ${plural(limits.maxMonths, "month")}${limits.oneOpen ? ", one at a time" : ""}.` : "Flex and Extras have no planned allocation yet, so neither can take an advance.";

  if (open === 0 && done.length === 0)
    return (
      <Card className="p-5">
        <CardHeader icon={<IconPlans />} title="Goals, wishes and advances" />
        <Empty className="mt-4" icon={<IconGoal />} tone="blue" title="Nothing planned yet">
          A goal holds money for a trip or a purchase until its date. A wish waits {plural(wait.shortDays, "day")} under {whole(wait.thresholdCents)} and {plural(wait.longDays, "day")} from there before it&apos;s ready. {caps}
        </Empty>
      </Card>
    );

  // The closing sentence: what the goals need, what the wishes are doing, what is owed.
  const need = v.goals.filter((g) => g.targetDate && g.monthlyNeedCents > 0).reduce((s, g) => s + g.monthlyNeedCents, 0);
  const behind = v.goals.filter((g) => g.pace === "behind" && g.expectedByNowCents != null);
  const fitsNow = ready.filter((w) => w.fit === "fits");
  const owed = v.advances.reduce((s, a) => s + a.outstandingCents, 0);
  const note = [
    need > 0 ? `The goals need ${whole(need)} a month to land on their dates.` : null,
    behind.length ? `${andList(behind.map((g) => `${g.name} is ${whole(g.expectedByNowCents! - g.savedCents)} behind`))}.` : null,
    ready.length ? `${cap(numberWord(ready.length))} ${ready.length === 1 ? "wish has" : "wishes have"} finished waiting${fitsNow.length ? `, and ${numberWord(fitsNow.length)} ${fitsNow.length === 1 ? "fits" : "fit"} now` : ""}.` : waiting[0] ? `${waiting[0].name} is ready on ${fmtDate(waiting[0].waitUntil)}.` : null,
    owed > 0 ? `${whole(owed)} is owed to future you.` : null,
  ].filter(Boolean).join(" ");

  return (
    <Card className="overflow-hidden">
      <CardHeader className="px-5 pb-3 pt-5" icon={<IconPlans />} title="Goals, wishes and advances" count={open || null} hint="open one for its numbers" />
      <div className="space-y-2 px-5 pb-5">
        {open === 0 && <p className="py-2 text-[13px] text-muted-foreground">Nothing open right now.</p>}
        {v.goals.map((g) => (
          <GoalCard key={`g${g.id}`} g={g} sources={sources} today={today} />
        ))}
        {[...ready, ...waiting].map((w) => (
          <WishCard key={`w${w.id}`} w={w} today={today} buy={buy} />
        ))}
        {v.advances.map((a) => (
          <AdvanceCard key={`a${a.id}`} a={a} sources={sources} today={today} />
        ))}
        {done.length > 0 && (
          <details className="group/done pt-1">
            <summary className="flex w-fit cursor-pointer list-none items-center gap-1.5 py-1 text-[12.5px] text-muted-foreground transition-colors hover:text-foreground [&::-webkit-details-marker]:hidden">
              <IconChevronRight className="size-3.5 transition-transform group-open/done:rotate-90" />
              Done and dropped · {done.length}
            </summary>
            <div className="mt-2 space-y-2">{done.map((x) => ("g" in x ? <GoalCard key={`g${x.g.id}`} g={x.g} sources={[]} today={today} /> : <AdvanceCard key={`a${x.a.id}`} a={x.a} sources={[]} today={today} />))}</div>
          </details>
        )}
      </div>
      {note && <Note className="border-t px-5 py-3">{note}</Note>}
    </Card>
  );
}

/** One plan as a card: mark, name, what it is, the amount, one pill and a thin meter, opened
 *  in place to its numbers and its controls. */
function PlanCard({ id, open, mark, title, meta, amount, pill, meter, muted = false, children }: { id: string; open?: boolean; mark: React.ReactNode; title: React.ReactNode; meta: React.ReactNode[]; amount: React.ReactNode; pill: React.ReactNode; meter?: React.ReactNode; muted?: boolean; children: React.ReactNode }) {
  return (
    <details id={id} open={open || undefined} className={cn("group/plan ui-row-card scroll-mt-4", muted && "text-muted-foreground")}>
      <summary className="block cursor-pointer list-none rounded-[14px] p-3.5 transition-colors hover:bg-accent/40 group-open/plan:rounded-b-none [&::-webkit-details-marker]:hidden">
        <span className="flex items-center gap-3">
          {mark}
          <RowText title={title} meta={meta} />
          <span className="flex shrink-0 flex-col items-end gap-1">
            <span className="text-[13.5px]">{amount}</span>
            {pill}
          </span>
          <IconChevronRight className="size-3.5 shrink-0 text-muted-foreground/50 transition-transform group-open/plan:rotate-90" />
        </span>
        {meter && <span className="mt-2.5 block pl-10 pr-[26px]">{meter}</span>}
      </summary>
      <div className="border-t px-3.5 pb-3.5 pt-2">{children}</div>
    </details>
  );
}

/** "€881 of €1,100": the amount, then what it is measured against (the meter says it on a phone). */
function OfAmount({ cents, of }: { cents: number; of: number }) {
  return (
    <>
      <Money cents={cents} /> <span className="hidden text-[12px] text-muted-foreground sm:inline">of {whole(of)}</span>
    </>
  );
}

const CONTROLS = "mt-3 flex flex-wrap items-center justify-end gap-2";

// ── goals ───────────────────────────────────────────────────────────────────
function GoalTile({ kind }: { kind: string }) {
  const Icon = GOAL_ICON[kind as GoalKind] ?? IconGoal;
  return <Tile icon={<Icon />} tone="gray" />;
}

function pacePct(g: GoalPlan) {
  return g.targetCents > 0 && g.expectedByNowCents != null ? Math.min(100, (g.expectedByNowCents / g.targetCents) * 100) : null;
}

/** The goal's pace in one sentence: the drawer's callout, in words. */
function goalSentence(g: GoalPlan): string {
  if (g.status === "dropped") return g.savedCents > 0 ? `Dropped; ${fmtCents(g.savedCents)} still sits in it.` : "Dropped; nothing is left in it.";
  if (g.pace === "done") return `Funded: ${fmtCents(g.savedCents)} of ${fmtCents(g.targetCents)}${g.targetDate ? ` for ${fmtDate(g.targetDate)}` : ""}.`;
  if (g.pace === "behind" && g.expectedByNowCents != null) return `${fmtCents(g.expectedByNowCents - g.savedCents)} behind the straight line to ${fmtCents(g.targetCents)} by ${fmtDate(g.targetDate)}; ${fmtCents(g.monthlyNeedCents)} a month from here lands it on the date.`;
  if (g.pace === "on_pace") return `On pace: ${fmtCents(g.monthlyNeedCents)} a month until ${fmtDate(g.targetDate)}.`;
  return g.avgMonthlyCents > 0 && g.fundedBy ? `No date: at ${fmtCents(g.avgMonthlyCents)} a month so far, it's funded by ${fmtDate(g.fundedBy)}.` : "No date and nothing put in on a schedule yet.";
}

function GoalCard({ g, sources, today }: { g: GoalPlan; sources: Source[]; today: string }) {
  const active = g.status === "active";
  const pace = GOAL_PACE[g.pace];
  const st = GOAL_STATUS[g.status as "done"] ?? GOAL_STATUS.active;
  const tip = g.expectedByNowCents != null && g.pace !== "done" ? `${fmtCents(g.expectedByNowCents)} expected by today on a straight line` : undefined;
  return (
    <PlanCard
      id={`goal-${g.id}`}
      mark={<GoalTile kind={g.kind} />}
      title={g.name}
      meta={["Goal", GOAL_KIND[g.kind as GoalKind] ?? g.kind, g.targetDate ? `by ${fmtDay(g.targetDate)}` : "no date"]}
      amount={<OfAmount cents={g.savedCents} of={g.targetCents} />}
      pill={
        active ? (
          <Pill tone={pace.tone} data-tip={tip}>
            {pace.label}
          </Pill>
        ) : (
          <Pill tone={st.tone}>{st.label}</Pill>
        )
      }
      meter={active && <Meter value={g.pct} target={pacePct(g)} />}
      muted={!active}
    >
      <div className="grid gap-x-6 sm:grid-cols-2">
        <KV label="Saved">
          <Money cents={g.savedCents} /> <span className="text-muted-foreground">· {g.pct}%</span>
        </KV>
        <KV label="Still to go">
          <Money cents={g.remainingCents} />
        </KV>
        {active && <KV label="A month, to the date">{g.monthlyNeedCents > 0 ? <Money cents={g.monthlyNeedCents} /> : "none"}</KV>}
        <KV label="Put in a month, on average">
          <Money cents={g.avgMonthlyCents} />
        </KV>
        <KV label="Date">{g.targetDate ? `${fmtDay(g.targetDate)} · ${relDays(g.targetDate, today)}` : "none"}</KV>
        <KV label="Priority">{g.lines.length ? `${g.priority} · ${plural(g.lines.length, "line")}` : g.priority}</KV>
      </div>
      <Note className="mt-2">{goalSentence(g)}</Note>
      <div className={CONTROLS}>
        {active && <MoveToGoal goalId={g.id} goalName={g.name} sources={sources.filter((x) => x.value !== `goal:${g.id}`)} suggestCents={g.monthlyNeedCents} />}
        <Link href={`/plans?goal=${g.id}`} scroll={false} className="ui-btn">
          Details and edit
        </Link>
      </div>
    </PlanCard>
  );
}

/** The goal drawer: pace in one sentence (with Move money in), the numbers, the trip lines as
 *  plan against actual, the spending tagged to it, the money put in, and the editor. */
function GoalDrawer({ d, sources, today }: { d: GoalDetail; sources: Source[]; today: string }) {
  const g = d.goal;
  const initial: GoalFormInput = { name: g.name, kind: g.kind, target: centsInput(g.targetCents), date: g.targetDate ?? "", priority: String(g.priority), status: g.status, vaultNote: g.vaultNote ?? "", lines: g.lines.map((l) => ({ label: l.label, planned: centsInput(l.plannedCents) })) };
  const move = g.status === "active" ? <MoveToGoal goalId={g.id} goalName={g.name} sources={sources} suggestCents={g.monthlyNeedCents} /> : undefined;
  const planned = d.lines.reduce((s, l) => s + l.plannedCents, 0);
  const over = d.lines.filter((l) => l.actualCents > l.plannedCents);

  let callout: React.ReactNode;
  if (g.status === "dropped")
    callout = (
      <Callout tone="gray" icon={<IconInfo />} title="Dropped">
        {g.savedCents > 0 ? `${fmtCents(g.savedCents)} still sits in it.` : "Nothing is left in it."}
      </Callout>
    );
  else if (g.pace === "done")
    callout = (
      <Callout tone="green" icon={<IconGoal />} title={`Funded: ${fmtCents(g.savedCents)} of ${fmtCents(g.targetCents)}`} actions={move}>
        {g.targetDate ? (d.afterDate ? `The date was ${fmtDate(g.targetDate)}.` : `The date is ${fmtDate(g.targetDate)}, ${relDays(g.targetDate, today)}.`) : "It has no date."}
      </Callout>
    );
  else if (g.pace === "behind" && g.expectedByNowCents != null)
    callout = (
      <Callout tone="blue" icon={<IconCalendar />} title={`Behind by ${fmtCents(g.expectedByNowCents - g.savedCents)}`} actions={move}>
        {fmtCents(g.savedCents)} saved; the straight line to {fmtCents(g.targetCents)} by {fmtDate(g.targetDate)} is at {fmtCents(g.expectedByNowCents)} today. {fmtCents(g.monthlyNeedCents)} a month from here lands it on the date.
      </Callout>
    );
  else if (g.pace === "on_pace")
    callout = (
      <Callout tone="green" icon={<IconCalendar />} title="On pace" actions={move}>
        {fmtCents(g.savedCents)} of {fmtCents(g.targetCents)} saved; {fmtCents(g.monthlyNeedCents)} a month until {fmtDate(g.targetDate)}.
      </Callout>
    );
  else
    callout = (
      <Callout tone="gray" icon={<IconInfo />} title="No date set" actions={move}>
        {g.avgMonthlyCents > 0 && g.fundedBy ? `At ${fmtCents(g.avgMonthlyCents)} a month so far, it's funded by ${fmtDate(g.fundedBy)}.` : `${fmtCents(g.savedCents)} saved; nothing has gone in on a schedule yet.`}
      </Callout>
    );

  return (
    <Drawer closeHref="/plans" label={g.name} icon={<GoalTile kind={g.kind} />} title={g.name}>
      <div>
        <div className="flex flex-wrap items-center gap-1.5">
          <Pill tone="gray">{GOAL_KIND[g.kind as GoalKind] ?? g.kind}</Pill>
          {g.status !== "active" ? <Pill tone={GOAL_STATUS[g.status as "done"]?.tone ?? "gray"}>{GOAL_STATUS[g.status as "done"]?.label ?? g.status}</Pill> : <Pill tone={GOAL_PACE[g.pace].tone}>{GOAL_PACE[g.pace].label}</Pill>}
          <Pill tone="gray">priority {g.priority}</Pill>
        </div>
        <div className="mt-4">
          <Meter value={g.pct} target={pacePct(g)} className="h-2" />
          <div className="mt-1.5 flex justify-between text-[12.5px] tabular-nums text-muted-foreground">
            <span>{g.pct}% saved</span>
            <span>{fmtCents(g.targetCents)}</span>
          </div>
        </div>
        <div className="mt-4">{callout}</div>
      </div>

      <DrawerSection title="The numbers">
        <KV label="Saved">
          <Money cents={g.savedCents} />
        </KV>
        <KV label="Still to go">
          <Money cents={g.remainingCents} />
        </KV>
        {g.status === "active" && g.monthlyNeedCents > 0 && (
          <KV label="A month, to the date">
            <Money cents={g.monthlyNeedCents} />
          </KV>
        )}
        <KV label="Put in a month, on average">
          <Money cents={g.avgMonthlyCents} />
        </KV>
        {g.status === "active" && <KV label="Funded by, at that rate">{g.fundedBy ? fmtDate(g.fundedBy) : "no rate yet"}</KV>}
        <KV label="Date">{g.targetDate ? fmtDate(g.targetDate) : "none"}</KV>
        {g.vaultNote && (
          <KV label="Vault note" wrap>
            {g.vaultNote}
          </KV>
        )}
      </DrawerSection>

      {d.lines.length > 0 && (
        <DrawerSection title={d.afterDate ? "Plan against actual" : "The plan"}>
          <div className="overflow-hidden rounded-[14px] border">
            <table className="w-full text-[13.5px]">
              <thead>
                <tr>
                  <th className={TH}>Line</th>
                  <th className={cn(TH, "text-right")}>Planned</th>
                  <th className={cn(TH, "text-right")}>Actual</th>
                </tr>
              </thead>
              <tbody>
                {d.lines.map((l) => (
                  <tr key={l.label} className="border-t">
                    <td className={TD}>{l.label}</td>
                    <td className={cn(TD, "text-right")}>
                      <Money cents={l.plannedCents} />
                    </td>
                    <td className={cn(TD, "text-right")}>{l.actualCents !== 0 ? <Money cents={l.actualCents} /> : <span className="text-muted-foreground">none</span>}</td>
                  </tr>
                ))}
                {d.otherCents !== 0 && (
                  <tr className="border-t">
                    <td className={cn(TD, "text-muted-foreground")}>Other spending</td>
                    <td className={TD} />
                    <td className={cn(TD, "text-right")}>
                      <Money cents={d.otherCents} />
                    </td>
                  </tr>
                )}
                <tr className="border-t bg-muted/45">
                  <td className={TD}>Total</td>
                  <td className={cn(TD, "text-right")}>
                    <Money cents={planned} />
                  </td>
                  <td className={cn(TD, "text-right")}>
                    <Money cents={d.spentCents} />
                  </td>
                </tr>
              </tbody>
            </table>
          </div>
          <Note className="mt-2">
            {d.spentCents > 0 || d.afterDate
              ? `${fmtCents(d.spentCents)} spent of ${fmtCents(planned)} planned${over.length ? `: ${andList(over.map((l) => `${l.label} came in ${fmtCents(l.actualCents - l.plannedCents)} over`))}` : ""}.`
              : `${fmtCents(planned)} planned across ${plural(d.lines.length, "line")}; nothing spent against it yet.`}
          </Note>
        </DrawerSection>
      )}

      {d.spent.length > 0 && (
        <DrawerSection title="Spent from it" right={<span className="ui-count">{d.spent.length}</span>}>
          <ul className="divide-y rounded-[14px] border">
            {d.spent.slice(0, 10).map((x) => (
              <li key={x.txnId}>
                <Link href={`/spending?txn=${x.txnId}`} className="flex items-center gap-3 px-3 py-2.5 transition-colors hover:bg-accent/50">
                  <MerchantMark name={x.payee ?? x.categoryName ?? "Spending"} size="xs" />
                  <RowText title={x.payee ?? x.categoryName ?? "Spending"} meta={[fmtDate(x.date), x.payee ? x.categoryName : null, x.actor === "claude" ? x.actorLabel : null]} />
                  {x.actor === "claude" && <ClaudeMark client={x.actorLabel} size="xs" />}
                  <Money cents={-x.cents} className="shrink-0" />
                </Link>
              </li>
            ))}
          </ul>
          {d.spent.length > 10 && <Note className="mt-2">{plural(d.spent.length - 10, "more entry", "more entries")} in Spending.</Note>}
        </DrawerSection>
      )}

      {d.contributions.length > 0 && (
        <DrawerSection title="Money put in">
          <div className="rounded-[14px] border px-3 py-1">
            {d.contributions.slice(0, 6).map((c) => (
              <KV key={c.period} label={fmtPeriod(c.period, today)}>
                <Money cents={c.cents} sign tone={c.cents > 0 ? "green" : undefined} />
              </KV>
            ))}
          </div>
        </DrawerSection>
      )}

      <DrawerSection title="Edit">
        <GoalForm key={g.id} goalId={g.id} initial={initial} closeHref="/plans" />
      </DrawerSection>
    </Drawer>
  );
}

// ── the wishlist ────────────────────────────────────────────────────────────
function WishCard({ w, today, buy }: { w: WishView; today: string; buy: BuyCtx }) {
  const host = fmtHost(w.url);
  const fit = w.fit ? FIT[w.fit] : null;
  return (
    <PlanCard
      id={`wish-${w.id}`}
      open={w.id === buy.buyId}
      mark={<MerchantMark name={host || w.name} />}
      title={w.name}
      meta={["Wish", w.paidFrom === "goal" && w.goalName ? `from ${w.goalName}` : "from Extras", w.ready ? fit?.label : `added ${fmtDay(w.addedOn)}`]}
      amount={<Money cents={w.priceCents} />}
      pill={
        w.ready ? (
          <Pill tone="green" data-tip={`Ready since ${fmtDate(w.waitUntil)}`}>
            ready
          </Pill>
        ) : (
          <Pill tone="amber" className="tabular-nums" data-tip={`Cooling off until ${fmtDate(w.waitUntil)}`}>
            {plural(w.daysLeft, "day")} left
          </Pill>
        )
      }
    >
      <div className="grid gap-x-6 sm:grid-cols-2">
        <KV label="Price">
          <Money cents={w.priceCents} />
        </KV>
        <KV label={w.ready ? "Ready since" : "Ready on"}>{fmtDay(w.waitUntil)}</KV>
        <KV label="Paid from">
          {w.paidFrom === "goal" && w.goalId ? (
            <Link href={`/plans?goal=${w.goalId}`} scroll={false}>
              <BucketPill bucket="goals" label={w.goalName ?? "Goal"} />
            </Link>
          ) : (
            <BucketPill bucket="extras" />
          )}
        </KV>
        <KV label="Fit">{fit ? <Pill tone={fit.tone}>{fit.label}</Pill> : "not checked"}</KV>
        <KV label="Added">{fmtDay(w.addedOn)}</KV>
        {host && (
          <KV label="Link">
            <a href={/^[a-z]+:\/\//i.test(w.url!) ? w.url! : `https://${w.url}`} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 hover:underline">
              {host}
              <IconExternal className="size-3" />
            </a>
          </KV>
        )}
      </div>
      {w.note && (
        <KV label="Note" wrap>
          {w.note}
        </KV>
      )}
      {w.fitSentence && <Note className="mt-2">{w.fitSentence}</Note>}
      <div className={CONTROLS}>
        <WishActions wish={{ id: w.id, name: w.name, priceCents: w.priceCents, goalName: w.paidFrom === "goal" ? w.goalName : null }} wallets={buy.wallets} categories={buy.categories} defaultCategoryId={buy.defaultCategoryId} defaultWalletId={buy.defaultWalletId} today={today} initialBuy={w.id === buy.buyId} />
      </div>
    </PlanCard>
  );
}

// ── advances ────────────────────────────────────────────────────────────────
function AdvanceCard({ a, sources, today }: { a: AdvanceView; sources: Source[]; today: string }) {
  const open = a.status === "open";
  const st = ADVANCE_STATUS[a.status as "open"] ?? ADVANCE_STATUS.open;
  const by = a.actor === "claude" ? fmtActor(a.actor, a.client) : null;
  const into = BUCKET[a.bucket].label;
  return (
    <PlanCard
      id={`advance-${a.id}`}
      mark={by ? <ClaudeMark client={by} size="lg" /> : <Tile icon={<IconTransfer />} tone="gray" />}
      title={a.reason}
      meta={["Advance", `into ${into}`, by]}
      amount={open ? <OfAmount cents={a.outstandingCents} of={a.amountCents} /> : <Money cents={a.amountCents} />}
      pill={
        open && a.next ? (
          <Pill tone="blue" className="tabular-nums" data-tip={`The next installment comes off ${into}'s plan`}>
            {whole(a.next.cents)} in {fmtPeriod(a.next.period, today)}
          </Pill>
        ) : (
          <Pill tone={st.tone}>{st.label}</Pill>
        )
      }
      meter={open && <Meter value={a.amountCents > 0 ? (a.paidCents / a.amountCents) * 100 : 0} />}
      muted={!open}
    >
      <div className="grid gap-x-6 sm:grid-cols-2">
        <KV label="Advanced">
          <Money cents={a.amountCents} />
        </KV>
        <KV label="Paid back">
          <span className="text-muted-foreground">
            {a.installmentsPaid} of {a.installmentsTotal} ·
          </span>{" "}
          <Money cents={a.paidCents} />
        </KV>
        <KV label="Still owed">
          <Money cents={a.outstandingCents} />
        </KV>
        <KV label="Next">{a.next ? `${fmtCents(a.next.cents)} in ${fmtPeriod(a.next.period, today)}` : "none"}</KV>
        <KV label="Opened">{fmtDay(a.createdOn)}</KV>
        {by && <KV label="Opened by">{by}</KV>}
      </div>
      <Note className="mt-2">{open ? `${fmtCents(a.outstandingCents)} still owed to future you${a.next ? `; the next ${fmtCents(a.next.cents)} comes out of ${into} in ${fmtPeriod(a.next.period, today)}` : ""}.` : `Repaid: ${fmtCents(a.amountCents)} over ${plural(a.installmentsTotal, "installment")}.`}</Note>
      {open && (
        <div className={CONTROLS}>
          <RepayAdvance advance={{ id: a.id, reason: a.reason, outstandingCents: a.outstandingCents, futureCents: a.outstandingCents }} sources={sources} />
        </div>
      )}
    </PlanCard>
  );
}

// ── side cards ──────────────────────────────────────────────────────────────
function WaitingSavedCard({ w, wait }: { w: WaitingSaved; wait: { thresholdCents: number; shortDays: number; longDays: number } }) {
  return (
    <Card className="p-5">
      <CardHeader icon={<IconHourglass />} title="What waiting saved" hint={String(w.year)} />
      {w.dropped.length === 0 ? (
        <Empty className="mt-4" icon={<IconHourglass />} tone="gray" title={`Nothing dropped in ${w.year}`}>
          Wishes wait {plural(wait.shortDays, "day")} under {whole(wait.thresholdCents)} and {plural(wait.longDays, "day")} from there.
        </Empty>
      ) : (
        <>
          <Figure className="mt-4" value={whole(w.droppedCents)} suffix={`not spent in ${w.year}`} />
          <ul className="mt-3">
            {w.dropped.slice(0, 3).map((x) => (
              <li key={x.id}>
                <KV label={x.name}>
                  <span className="text-muted-foreground">{fmtDay(x.droppedOn)}</span> <Money cents={x.priceCents} />
                </KV>
              </li>
            ))}
          </ul>
          <Note className="mt-2">
            {cap(plural(w.dropped.length, "wish", "wishes"))} dropped{w.bought ? ` and ${w.bought} bought (${whole(w.boughtCents)})` : ""} in {w.year}.
          </Note>
        </>
      )}
    </Card>
  );
}

function ExtraMoneyCard({ x, today }: { x: ExtraMoney; today: string }) {
  const items = [...x.byBucket.map((b) => ({ label: BUCKET[b.key].label, n: b.cents, color: BUCKET[b.key].color })), ...(x.unsplitCents > 0 ? [{ label: "Not split", n: x.unsplitCents }] : [])];
  const top = [...x.byBucket].sort((a, b) => b.cents - a.cents)[0];
  const bonus = x.bonusName ?? "the bonus";
  return (
    <Card className="p-5">
      <CardHeader icon={<IconSavings />} title="Where the extra money went" hint={String(x.year)} />
      {x.totalCents === 0 ? (
        <Empty className="mt-4" icon={<IconSavings />} tone="gray" title={`Nothing from ${bonus} or extras in ${x.year}`}>
          {x.nextBonus ? `The next ${bonus} is expected on ${fmtDate(x.nextBonus.date)}: ${fmtCents(x.nextBonus.cents, { whole: true })}.` : null}
        </Empty>
      ) : (
        <>
          <Figure className="mt-4" value={whole(x.totalCents)} suffix={`came in ${x.year}`}>
            {[x.bonusCount ? `${whole(x.bonusCents)} from ${bonus} (${x.bonusCount}×)` : null, x.extrasCount ? `${whole(x.extrasCents)} from ${plural(x.extrasCount, "extra")}` : null].filter(Boolean).join(" · ")}
          </Figure>
          <SegBar className="mt-4" items={items} format={whole} />
          <Note className="mt-3">
            {top ? `${BUCKET[top.key].label} took ${Math.round((top.cents / x.totalCents) * 100)}% of it.` : ""}
            {x.unsplitCents > 0 ? ` ${whole(x.unsplitCents)} arrived with no split rule.` : ""}
            {x.nextBonus ? ` The next ${bonus} is expected ${relDays(x.nextBonus.date, today)}.` : ""}
          </Note>
        </>
      )}
    </Card>
  );
}
