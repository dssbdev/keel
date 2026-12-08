import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { getDb } from "@bt/db";
import { closeView, type CloseView } from "@bt/db/read-month";
import { addDays, daysBetween } from "@bt/db/money/periods";
import { inboxApplied } from "@/lib/nav-counts";
import { PageShell } from "@/components/page-shell";
import { Callout, Card, CardHeader, Dot, Empty, KV, Money, Note, Pill, RowText, Split } from "@/components/ui";
import { MerchantMark } from "@/components/avatar";
import { IconCheck, IconColumns } from "@/components/icons";
import { fmtCents, fmtDate, fmtDay, fmtPeriod, plural } from "@/lib/format";
import { OWNER_LABEL } from "@/lib/owner";
import { BUCKET } from "@/lib/style";
import { ConfirmControl } from "@/components/today/confirm";
import { BalanceRow, CloseForm, ReopenButton } from "@/components/month/close-forms";
import { isPeriodKey } from "../../util";

export const metadata: Metadata = { title: "Close" };

// The month close (SPEC §8.10, §3.18): the guided flow, one step per card, with the preview
// before Close. Balances → expected entries → the review queue → leftovers → advances → the
// snapshot → the month in one sentence and Close. A closed period shows its sentence and the
// app-only Reopen.

const whole = (c: number) => fmtCents(c, { whole: true });

function Step({ n, title, right, children }: { n: number; title: string; right?: React.ReactNode; children: React.ReactNode }) {
  return (
    <Card className="overflow-hidden">
      <CardHeader className="px-5 pb-3 pt-5" icon={<span className="text-[13px] font-medium tabular-nums">{n}</span>} title={title} right={right} />
      {children}
    </Card>
  );
}

export default async function ClosePage({ params }: { params: Promise<{ period: string }> }) {
  const { period } = await params;
  if (!isPeriodKey(period)) notFound();
  await inboxApplied();
  const v = await closeView(getDb(), period);
  const p = v.period;
  const name = fmtPeriod(p.key, v.today);
  const nextName = fmtPeriod(v.next.key, v.today);
  const last = addDays(p.end, -1);
  const state = v.closed ? `closed ${fmtDay(v.closed.at)}` : !v.started ? `starts ${fmtDate(p.start)}` : v.ended ? "ended, not closed yet" : `${plural(daysBetween(v.today, p.end), "day")} left`;

  return (
    <PageShell
      title={`Close ${name}`}
      subtitle={`${fmtDay(p.start)} – ${fmtDay(last)} · ${state}`}
      actions={
        <Link href={`/month/${p.key}`} className="ui-btn">
          <IconColumns className="size-4" />
          {name}&rsquo;s board
        </Link>
      }
    >
      {v.closed ? (
        <>
          <Callout tone="green" icon={<IconCheck />} title={v.closed.sentence ?? `${name} is closed`} actions={<ReopenButton periodKey={p.key} name={name} />}>
            {[v.closed.note, `Closed by ${v.closed.by ?? OWNER_LABEL} on ${fmtDate(v.closed.at)}; nothing dated in ${name} can change until it is reopened.`].filter(Boolean).join(" · ")}
          </Callout>
          <div className="max-w-md">{v.snapshot && <SnapshotCard v={v} parts={v.snapshot} />}</div>
        </>
      ) : !v.started ? (
        <Empty icon={<IconColumns />} tone="gray" title={`${name} hasn't started yet`}>
          It starts on {fmtDate(p.start)}; its close comes after it ends.
        </Empty>
      ) : (
        <Split
          aside={
            <>
              {v.plan && <SnapshotCard v={v} parts={v.plan.netWorth} n={6} />}
              <Step n={7} title="The month in one sentence">
                <div className="px-5 pb-5">
                  <p className="text-[15px] leading-snug">{v.plan?.sentence}</p>
                  <CloseForm periodKey={p.key} name={name} early={v.ended ? null : `${name} runs until ${fmtDate(last)}: closing now locks it ${plural(daysBetween(v.today, p.end), "day")} early.`} />
                </div>
              </Step>
            </>
          }
        >
          <Step n={1} title="Balances" right={<span className="text-[12.5px] text-muted-foreground">as of {fmtDay(v.balanceDate)}</span>}>
            <ul className="divide-y border-t">
              {v.wallets.map((w) => (
                <BalanceRow key={w.id} walletId={w.id} name={w.name} kind={w.kind} recordedCents={w.recordedCents} date={v.balanceDate} locked={false} />
              ))}
            </ul>
            <Note className="border-t px-5 py-3">Type each wallet&rsquo;s real balance on {fmtDate(v.balanceDate)}; a difference posts as unlogged spending or found money.</Note>
          </Step>

          <Step n={2} title="Expected entries" right={v.expected.length ? <Pill tone="blue">{v.expected.length} open</Pill> : <Pill tone="green">none open</Pill>}>
            {v.expected.length === 0 ? (
              <Empty className="mx-5 mb-5" icon={<IconCheck />} title={`Every expected entry in ${name} is confirmed or skipped`} />
            ) : (
              <>
                <ul className="divide-y border-t">
                  {v.expected.map((e) => {
                    const income = e.kind === "income";
                    return (
                      <li key={e.id} className="flex flex-wrap items-center gap-x-3 gap-y-2 px-5 py-3">
                        <MerchantMark name={e.payee ?? "Entry"} />
                        <RowText className="basis-40" title={e.payee ?? (income ? "Income" : "Bill")} meta={[e.walletName, fmtDate(e.date), e.billId ? "bill" : null]} />
                        <Money cents={e.cents} sign={income} tone={income ? "green" : undefined} className="text-[13.5px]" />
                        <ConfirmControl txnId={e.id} cents={e.cents} income={income} edit skip label={income ? "Confirm" : "Mark paid"} className="w-full justify-end sm:w-auto" />
                      </li>
                    );
                  })}
                </ul>
                <Note className="border-t px-5 py-3">{expectedSentence(v)}</Note>
              </>
            )}
          </Step>

          <Step n={3} title="The review queue" right={v.review.lines + v.review.drafts ? <Pill tone="blue">{v.review.lines + v.review.drafts} waiting</Pill> : <Pill tone="green">empty</Pill>}>
            <div className="px-5">
              <KV label={<Link href="/imports" className="hover:underline">Statement lines dated in {name}</Link>}>{v.review.lines}</KV>
              <KV label={<Link href="/spending?status=review" className="hover:underline">Drafts dated in {name}</Link>}>{v.review.drafts}</KV>
            </div>
            <Note className="mt-2 border-t px-5 py-3">{v.review.lines + v.review.drafts ? `Leave them on purpose or decide them first: once ${name} is closed, nothing dated in it posts until you reopen it.` : `Nothing dated in ${name} waits in review.`}</Note>
          </Step>

          <Step n={4} title="Leftovers">
            {!v.plan || v.plan.moves.length === 0 ? (
              <Empty className="mx-5 mb-5" icon={<IconCheck />} tone="gray" title="Every bucket ends at zero: nothing sweeps or rolls" />
            ) : (
              <>
                <ul className="divide-y border-t">
                  {v.plan.moves.map((m) => (
                    <li key={`${m.bucket}${m.goalId ?? ""}`} className="flex items-center gap-3 px-5 py-3">
                      <Dot color={BUCKET[m.bucket].color} />
                      <RowText title={m.goalId ? (v.goalNames[m.goalId] ?? BUCKET[m.bucket].label) : BUCKET[m.bucket].label} meta={m.source === "sweep" ? `sweeps to ${BUCKET[m.to].label} in ${nextName}` : m.cents < 0 ? `rolls into ${nextName} as a debt` : `rolls into ${nextName}`} />
                      <Money cents={m.cents} tone={m.cents < 0 ? "red" : undefined} className="text-[13.5px]" />
                    </li>
                  ))}
                </ul>
                <Note className="border-t px-5 py-3">{leftoverSentence(v, nextName)}</Note>
              </>
            )}
          </Step>

          <Step n={5} title="Advances">
            {v.installments.length === 0 ? (
              <Empty className="mx-5 mb-5" icon={<IconCheck />} tone="gray" title={`No advance installment falls in ${name}`} />
            ) : (
              <>
                <ul className="divide-y border-t">
                  {v.installments.map((i) => (
                    <li key={i.advanceId} className="flex items-center gap-3 px-5 py-3">
                      <Dot color={BUCKET[i.bucket].color} />
                      <RowText title={i.reason} meta={[`installment ${i.n} of ${i.of}`, `from ${BUCKET[i.bucket].label}`, i.outstandingCents ? `${fmtCents(i.outstandingCents)} still owed` : "repaid with this one"]} />
                      <Money cents={-i.cents} className="text-[13.5px]" />
                    </li>
                  ))}
                </ul>
                <Note className="border-t px-5 py-3">{`${fmtCents(v.installments.reduce((s, i) => s + i.cents, 0))} came off ${name}'s plan to repay future me.`}</Note>
              </>
            )}
          </Step>
        </Split>
      )}
    </PageShell>
  );
}

function SnapshotCard({ v, parts, n }: { v: CloseView; parts: { liquidCents: number; mealCardCents: number; investedCents: number; itemsCents: number; advancesCents: number; netWorthCents: number }; n?: number }) {
  const change = v.prevSnapshot ? parts.netWorthCents - v.prevSnapshot.netWorthCents : null;
  const body = (
    <>
      <div className="px-5">
        <KV label="Liquid">
          <Money cents={parts.liquidCents} />
        </KV>
        <KV label="Meal card">
          <Money cents={parts.mealCardCents} />
        </KV>
        <KV label="Invested">
          <Money cents={parts.investedCents} />
        </KV>
        <KV label="Items">
          <Money cents={parts.itemsCents} />
        </KV>
        <KV label="Net worth" className="border-t font-medium">
          <Money cents={parts.netWorthCents} />
        </KV>
        {parts.advancesCents > 0 && (
          <KV label={<span data-tip="Shown, never subtracted: it is owed to no one else">Owed to future me</span>}>
            <Money cents={parts.advancesCents} />
          </KV>
        )}
      </div>
      <Note className="mt-2 border-t px-5 py-3">{change === null ? `The first snapshot, as of ${fmtDate(addDays(v.period.end, -1))}.` : `${fmtCents(change, { whole: true, sign: true })} since the ${fmtPeriod(v.prevSnapshot!.period, v.today)} snapshot.`}</Note>
    </>
  );
  return n ? (
    <Step n={n} title="The snapshot">
      {body}
    </Step>
  ) : (
    <Card className="overflow-hidden">
      <CardHeader className="px-5 pb-3 pt-5" icon={<IconCheck />} title="The snapshot" hint={fmtPeriod(v.period.key, v.today)} />
      {body}
    </Card>
  );
}

function expectedSentence(v: CloseView): string {
  const inc = v.expected.filter((e) => e.kind === "income");
  const out = v.expected.filter((e) => e.kind !== "income");
  const parts = [inc.length && `${whole(inc.reduce((s, e) => s + e.cents, 0))} of income`, out.length && `${whole(out.reduce((s, e) => s + e.cents, 0))} of bills`].filter(Boolean);
  return `${parts.join(" and ")} still expected: confirm what happened, skip what didn't.`;
}

function leftoverSentence(v: CloseView, nextName: string): string {
  const moves = v.plan!.moves;
  const swept = moves.filter((m) => m.source === "sweep").reduce((s, m) => s + m.cents, 0);
  const rolled = moves.filter((m) => m.source === "rollover" && m.cents > 0).reduce((s, m) => s + m.cents, 0);
  const debt = moves.filter((m) => m.cents < 0);
  const parts = [swept && `${whole(swept)} sweeps`, rolled && `${whole(rolled)} rolls into ${nextName}`].filter(Boolean);
  return `${parts.length ? `${parts.join(" and ")}.` : ""}${debt.length ? ` ${debt.map((m) => `${BUCKET[m.bucket].label} starts ${nextName} ${whole(-m.cents)} short`).join("; ")}.` : ""}`.trim();
}
