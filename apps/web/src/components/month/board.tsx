import Link from "next/link";
import type { BoardCard, BoardColumn } from "@bt/db/read-month";
import { Dot, DuePill, Meter, Money, PacePill, Pill, Tile } from "@/components/ui";
import { ClaudeMark, MerchantMark, WalletMark } from "@/components/avatar";
import { IconArrowRight, IconGoal, IconRepeat, IconSavings, IconTransfer } from "@/components/icons";
import { fmtActor, fmtCents, fmtDay, plural } from "@/lib/format";
import { BUCKET, GOAL_PACE, WELL, WISH_FIT } from "@/lib/style";
import { cn } from "@/lib/utils";
import { ConfirmControl } from "@/components/today/confirm";
import { paceOfLine } from "@/components/today/cards";

// The Month board (SPEC §8.2): four lanes that share the row on a
// desktop (each scrolls sideways only on a phone or a narrow window). "Coming in" sits on top
// of Fixed; Flex has its own lane; Extras, Invest, Buffer and Goals stack in one lane, each
// section with its own header; the meal card is last. Cards are the period's planned moves
// and their state. In the period's last five days (or once it has ended, open) each section
// opens with its leftover in green: what sweeps at close or rolls into the next period. The
// Close button sits in the page header.

export type Show = "all" | "due" | "done" | "claude";

export const matches = (c: BoardCard, show: Show) => show === "all" || (show === "due" ? c.state === "due" || c.state === "late" : show === "done" ? c.state === "done" : !!c.claude);

const whole = (c: number) => fmtCents(c, { whole: true });

type Key = BoardColumn["key"];
type SweepCard = Extract<BoardCard, { kind: "sweep" }>;

/** Left to right; a lane holds one section or several stacked. A bucket missing here gets a
 *  lane of its own at the end. */
const LANES: Key[][] = [["income", "fixed"], ["flex"], ["extras", "invest", "buffer", "goals"], ["meal_card"]];

const EMPTY: Record<Key, string> = {
  income: "No income in this period",
  fixed: "No bills in this period",
  flex: "Nothing spent",
  extras: "Nothing spent",
  invest: "Nothing set aside",
  buffer: "Nothing set aside",
  goals: "No active goals",
  meal_card: "No load in this period",
  sweep: "Nothing left over",
};

export function Board({ columns, show, today, locked, elapsedShare, nextName, prevName }: { columns: BoardColumn[]; show: Show; today: string; locked: boolean; elapsedShare: number; nextName: string; prevName: string }) {
  const byKey = new Map(columns.map((c) => [c.key, c]));
  const placed = new Set(LANES.flat());
  const lanes = [...LANES.map((keys) => keys.flatMap((k) => byKey.get(k) ?? [])), ...columns.filter((c) => !placed.has(c.key) && c.key !== "sweep").map((c) => [c])].filter((l) => l.length > 0);
  const sweeps = (byKey.get("sweep")?.cards ?? []).filter((c): c is SweepCard => c.kind === "sweep");
  return (
    <div className="-mx-4 overflow-x-auto px-4 pb-2 md:mx-0 md:px-0">
      <div className="flex w-max items-start gap-3 md:grid md:w-auto md:auto-cols-[minmax(15rem,1fr)] md:grid-flow-col">
        {lanes.map((lane) => (
          <div key={lane[0]!.key} className="flex w-[17rem] shrink-0 flex-col rounded-[18px] p-2 md:w-auto" style={{ backgroundColor: WELL.gray }}>
            {lane.map((col, i) => (
              <Section key={col.key} col={col} first={i === 0} sweeps={sweeps.filter((s) => s.bucket === col.key)} show={show} today={today} locked={locked} elapsedShare={elapsedShare} nextName={nextName} prevName={prevName} />
            ))}
          </div>
        ))}
      </div>
    </div>
  );
}

function Section({ col, first, sweeps, show, today, locked, elapsedShare, nextName, prevName }: { col: BoardColumn; first: boolean; sweeps: SweepCard[]; show: Show; today: string; locked: boolean; elapsedShare: number; nextName: string; prevName: string }) {
  const cards = col.cards.filter((c) => matches(c, show));
  const pace = col.key === "income" || col.key === "sweep" ? null : paceOfLine({ ...col, key: col.key }, elapsedShare);
  return (
    <section id={col.key} className={cn("flex scroll-mt-4 flex-col gap-2", !first && "mt-3 border-t border-foreground/[0.07] pt-3")}>
      <header className="px-1.5 pb-0.5 pt-1">
        <div className="flex min-h-7 items-center gap-2">
          {col.key === "income" || col.key === "sweep" ? <span className="size-2 shrink-0 rounded-full fill-tone-green" /> : <Dot color={BUCKET[col.key].color} />}
          <h2 className="shrink-0 text-[13px] font-medium">{col.name}</h2>
          <span className="ui-count shrink-0 bg-card">{cards.length}</span>
          {pace && <PacePill pace={pace} className="ml-auto" />}
        </div>
        <p className="mt-0.5 text-[12px] tabular-nums text-muted-foreground">
          {col.key === "income" ? (
            `${whole(col.available)} of ${whole(col.planned)} in`
          ) : (
            <>
              {whole(col.planned)} planned · <span className={cn(col.available < 0 && "text-tone-red")}>{whole(col.available)}</span> left
            </>
          )}
        </p>
      </header>
      {sweeps.map((s) => (
        <SweepLine key={s.key} s={s} nextName={nextName} />
      ))}
      {cards.length === 0 ? (
        <p className="px-2 py-3 text-center text-[12px] text-muted-foreground">{show === "all" ? EMPTY[col.key] : show === "due" ? "Nothing due" : show === "done" ? "Nothing done yet" : "Nothing from Claude"}</p>
      ) : (
        <ul className="flex flex-col gap-2">
          {cards.map((c) => (
            <CardView key={c.key} c={c} today={today} locked={locked} nextName={nextName} prevName={prevName} />
          ))}
        </ul>
      )}
    </section>
  );
}

/** A section's leftover at close: green when it sweeps or rolls on, red when it rolls on as a debt. */
function SweepLine({ s, nextName }: { s: SweepCard; nextName: string }) {
  const debt = s.cents < 0;
  const what = s.source === "sweep" ? `sweeps to ${BUCKET[s.to].label} at close` : debt ? `rolls into ${nextName} as a debt` : `rolls into ${nextName}`;
  return (
    <p className="flex items-center gap-2 rounded-[12px] px-2.5 py-2 text-[12px] leading-snug" style={{ backgroundColor: WELL[debt ? "red" : "green"] }} data-tip={s.source === "sweep" ? `Closing the period moves this leftover into ${BUCKET[s.to].label}` : `Closing the period carries this into ${nextName}`}>
      <IconArrowRight className={cn("size-3.5 shrink-0", debt ? "text-tone-red" : "text-tone-green")} />
      <span className="min-w-0 flex-1 truncate">{s.goalName ? `${s.goalName} ${what}` : what}</span>
      <Money cents={s.cents} whole tone={debt ? "red" : undefined} className="font-medium" />
    </p>
  );
}

const SHELL = "rounded-[14px] bg-card p-3 shadow-card";

function Head({ mark, title, meta, amount, claude }: { mark: React.ReactNode; title: React.ReactNode; meta?: React.ReactNode; amount?: React.ReactNode; claude?: BoardCard["claude"] }) {
  return (
    <div className="flex items-start gap-2.5">
      {mark}
      <div className="min-w-0 flex-1">
        <p className="flex min-w-0 items-center gap-1.5 text-[13.5px] leading-snug">
          <span className="truncate">{title}</span>
          {claude && <ClaudeMark client={fmtActor("claude", claude.client)} size="xs" />}
        </p>
        {meta && <p className="mt-0.5 truncate text-[12px] leading-snug text-muted-foreground">{meta}</p>}
      </div>
      {amount && <span className="shrink-0 pt-px text-[13px]">{amount}</span>}
    </div>
  );
}

const expectedPill = (date: string, today: string) => (
  <Pill tone="blue" className="tabular-nums" data-tip="Expected: not real until you confirm it">
    {date < today ? `expected since ${fmtDay(date)}` : date === today ? "expected today" : `expected ${fmtDay(date)}`}
  </Pill>
);

function CardView({ c, today, locked, nextName, prevName }: { c: BoardCard; today: string; locked: boolean; nextName: string; prevName: string }) {
  switch (c.kind) {
    case "income":
    case "load":
      return (
        <li className={SHELL}>
          <Head mark={<MerchantMark name={c.name} />} title={c.name} meta={c.walletName} amount={<Money cents={c.cents} sign tone={c.expected ? undefined : "green"} />} claude={c.claude} />
          <div className="mt-2.5 flex flex-wrap items-center gap-1.5">
            {c.expected ? expectedPill(c.date, today) : <Pill tone="green">arrived {fmtDay(c.date)}</Pill>}
            {c.kind === "income" && c.split === "split" && <Pill tone="gray">split</Pill>}
            {c.kind === "income" && c.split === "unsplit" && <Pill tone="amber">not split</Pill>}
          </div>
          {c.expected && !locked && <ConfirmControl txnId={c.txnId} cents={c.cents} income className="mt-2.5" />}
        </li>
      );
    case "bill":
      return (
        <li className={SHELL}>
          <Head mark={<MerchantMark name={c.name} />} title={<Link href={c.billId ? `/bills?bill=${c.billId}` : "/bills"} className="hover:underline">{c.name}</Link>} meta={[c.walletName, c.autopay ? "autopay" : null, c.subscription ? "subscription" : null].filter(Boolean).join(" · ")} amount={<Money cents={c.cents} />} claude={c.claude} />
          <div className="mt-2.5 flex flex-wrap items-center gap-2">
            <DuePill date={c.date} today={today} paid={!c.expected} />
            {c.expected && !locked && <ConfirmControl txnId={c.txnId} cents={c.cents} className="ml-auto" />}
          </div>
        </li>
      );
    case "spend":
      return (
        <li className={SHELL}>
          <Head mark={<span className="mt-1.5"><Dot color={BUCKET[c.bucket].color} /></span>} title={c.name} meta={[plural(c.count, "transaction"), c.claudeCount ? `${c.claudeCount} by Claude` : null].filter(Boolean).join(" · ")} amount={<Money cents={c.cents} />} claude={c.claude} />
          {c.share != null && (
            <div className="mt-2.5 flex items-center gap-2" data-tip={`${Math.round(c.share * 100)}% of ${BUCKET[c.bucket].label}'s plan`}>
              <Meter value={c.share * 100} color={BUCKET[c.bucket].color} className="h-1.5 min-w-0 flex-1" />
              <span className="w-9 text-right text-[11.5px] tabular-nums text-muted-foreground">{Math.round(c.share * 100)}%</span>
            </div>
          )}
        </li>
      );
    case "aside":
      return (
        <li className={SHELL}>
          <Head mark={<Tile icon={<IconSavings />} tone="gray" />} title={c.how === "plan" ? "Set aside" : c.how === "carried" ? `From ${prevName}` : c.how === "opening" ? "Opening money" : "Moved on at close"} meta={c.how === "carried" ? "carried over at close" : c.how === "plan" ? `given to ${BUCKET[c.bucket].label}` : c.how === "closed" ? `into ${nextName}` : "money from before the app"} amount={<Money cents={c.cents} />} claude={c.claude} />
        </li>
      );
    case "transfer":
      return (
        <li className={SHELL}>
          <Head mark={<WalletMark name={c.walletName} kind="broker" />} title={`To ${c.walletName}`} meta={fmtDay(c.date)} amount={<Money cents={c.cents} />} claude={c.claude} />
        </li>
      );
    case "goal": {
      const pace = GOAL_PACE[c.pct >= 100 ? "done" : c.onPace === null ? "no_date" : c.onPace ? "on_pace" : "behind"];
      return (
        <li className={SHELL}>
          <Head mark={<Tile icon={<IconGoal />} tone="gray" />} title={<Link href={`/plans?goal=${c.goalId}`} className="hover:underline">{c.name}</Link>} meta={c.need > 0 ? `${whole(c.contributed)} of ${whole(c.need)} this month` : c.contributed ? `${whole(c.contributed)} this month` : "nothing this month"} claude={c.claude} />
          <Meter value={c.pct} className="mt-2.5 h-1.5" />
          <div className="mt-2 flex items-center gap-2 text-[12px] tabular-nums text-muted-foreground">
            <span className="min-w-0 flex-1 truncate">
              {whole(c.saved)} of {whole(c.target)}
              {c.targetDate && ` · by ${fmtDay(c.targetDate)}`}
            </span>
            <Pill tone={pace.tone}>{pace.label}</Pill>
          </div>
        </li>
      );
    }
    case "installment":
      return (
        <li className={SHELL}>
          <Head mark={<Tile icon={<IconRepeat />} tone="gray" />} title={c.reason} meta={`advance, installment ${c.n} of ${c.of}`} amount={<Money cents={-c.cents} />} claude={c.claude} />
          <div className="mt-2.5">
            <Pill tone={c.started ? "gray" : "blue"}>{c.started ? "taken from the plan" : "comes off the plan"}</Pill>
          </div>
        </li>
      );
    case "advance":
      return (
        <li className={SHELL}>
          <Head mark={<Tile icon={<IconTransfer />} tone="gray" />} title={c.reason} meta={`advanced into ${BUCKET[c.bucket].label}`} amount={<Money cents={c.cents} sign />} claude={c.claude} />
        </li>
      );
    case "wish": {
      const fit = WISH_FIT[c.fits ? "fits" : "short"];
      return (
        <li className={SHELL}>
          <Head mark={<MerchantMark name={c.name} />} title={<Link href="/plans" className="hover:underline">{c.name}</Link>} meta={`ready since ${fmtDay(c.readySince)}`} amount={<Money cents={c.cents} />} />
          <div className="mt-2.5">
            <Pill tone={fit.tone}>{fit.label}</Pill>
          </div>
        </li>
      );
    }
    case "sweep":
      return null; // drawn as a SweepLine at the top of its section
  }
}

