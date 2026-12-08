import type { CalendarDay } from "@bt/db/read-today";
import { weekday } from "@bt/db/money/periods";
import { Card } from "@/components/ui";
import { IconCalendar, IconCheck } from "@/components/icons";
import { fmtCents, fmtDate, plural } from "@/lib/format";
import { CHART } from "@/lib/style";
import { cn } from "@/lib/utils";

// The ink card (DESIGN.md "Anatomy"): the period as a calendar. Each day's day-to-day spend is
// a sized circle (area grows with the amount, not a colour heatmap); payday is a ring, the
// meal-card load a dot on top, bills a dot below (amber while still due); past days without
// spending get a tick, future days are hatched, today is the one gold mark.

export function PeriodCalendar({ days, today, name }: { days: CalendarDay[]; today: string; name: string }) {
  if (!days.length) return null;
  const max = Math.max(1, ...days.map((d) => d.spentCents));
  const total = days.reduce((s, d) => s + d.spentCents, 0);
  const lead = (weekday(days[0]!.date) + 6) % 7; // Monday first
  // A tick claims "nothing spent": only from the first day the ledger has anything for this period.
  const firstData = days.find((d) => d.count > 0 || d.bills.some((b) => b.paid) || d.mealLoad?.arrived)?.date;
  const past = days.filter((d) => d.date < today);
  const noSpend = firstData ? past.filter((d) => d.date >= firstData && d.spentCents === 0).length : 0;
  const top = days.reduce<CalendarDay | null>((m, d) => (d.spentCents > (m?.spentCents ?? 0) ? d : m), null);
  const nextBill = days.find((d) => d.date >= today && d.bills.some((b) => !b.paid));

  return (
    <Card ink className="p-5">
      <div className="flex items-center gap-2.5">
        <span className="inline-flex size-7 items-center justify-center rounded-[9px] bg-white/[0.12]">
          <IconCalendar className="size-4" />
        </span>
        <h2 className="text-[15px] font-medium tracking-[-0.01em]">{name}</h2>
        <span className="ml-auto text-[12px] tabular-nums text-ink-foreground/55" data-tip="Day-to-day spending this period (bills apart)">
          {fmtCents(total, { whole: true })} spent
        </span>
      </div>
      <div className="mt-4 grid grid-cols-7 gap-1.5">
        {["M", "T", "W", "T", "F", "S", "S"].map((d, i) => (
          <span key={i} className="pb-0.5 text-center text-[11px] text-ink-foreground/45">
            {d}
          </span>
        ))}
        {Array.from({ length: lead }, (_, i) => (
          <span key={`l${i}`} />
        ))}
        {days.map((d) => {
          const isToday = d.date === today;
          const future = d.date > today;
          const tick = !isToday && !future && !!firstData && d.date >= firstData && d.spentCents === 0;
          const size = d.spentCents > 0 && !isToday ? Math.round(38 + 62 * Math.sqrt(d.spentCents / max)) : 0;
          const due = d.bills.some((b) => !b.paid);
          const tip = [
            fmtDate(d.date),
            d.spentCents ? `${fmtCents(d.spentCents)} spent (${plural(d.count, "transaction")})` : !future && tick ? "nothing spent" : null,
            d.payday ? "payday" : null,
            d.mealLoad ? `meal card ${d.mealLoad.arrived ? "loaded" : "load expected"}: ${fmtCents(d.mealLoad.cents)}` : null,
            ...d.bills.map((b) => `${b.name} ${fmtCents(b.cents)}${b.paid ? ", paid" : ", due"}`),
          ].filter(Boolean);
          return (
            <span key={d.date} data-tip={tip.join("\n")} className={cn("relative flex aspect-square w-full items-center justify-center rounded-full text-[11.5px] tabular-nums", isToday ? "bg-brand font-medium text-brand-foreground" : future ? "ui-hatch text-ink-foreground/35 ring-1 ring-inset ring-white/10" : "text-ink-foreground/80")}>
              {size > 0 && <span aria-hidden className="absolute rounded-full bg-white/[0.2]" style={{ width: `${size}%`, height: `${size}%` }} />}
              {d.payday && <span aria-hidden className={cn("absolute inset-0 rounded-full ring-[1.5px] ring-inset", isToday ? "ring-brand-foreground/60" : "ring-white/70")} />}
              {d.mealLoad && <span aria-hidden className={cn("absolute left-1/2 top-[3px] size-1 -translate-x-1/2 rounded-full", isToday ? "bg-brand-foreground/70" : "bg-white/75")} />}
              {d.bills.length > 0 && <span aria-hidden className="absolute bottom-[3px] left-1/2 size-1 -translate-x-1/2 rounded-full" style={{ backgroundColor: due ? CHART.amber : "rgb(255 255 255 / 0.5)" }} />}
              <span className="relative">{tick ? <IconCheck className="size-3.5 text-ink-foreground/55 [stroke-width:2.4]" /> : Number(d.date.slice(8))}</span>
            </span>
          );
        })}
      </div>
      <div className="mt-4 flex flex-wrap items-center gap-x-3 gap-y-1 text-[11.5px] text-ink-foreground/55">
        <span className="flex items-center gap-1.5">
          <span className="size-2.5 rounded-full bg-white/[0.3]" />
          spent
        </span>
        <span className="flex items-center gap-1.5">
          <span className="size-2.5 rounded-full ring-[1.5px] ring-inset ring-white/70" />
          payday
        </span>
        <span className="flex items-center gap-1.5">
          <span className="size-1 rounded-full bg-white/75" />
          meal card
        </span>
        <span className="flex items-center gap-1.5">
          <span className="size-1 rounded-full" style={{ backgroundColor: CHART.amber }} />
          bill due
        </span>
        <span className="flex items-center gap-1.5">
          <span className="size-2.5 rounded-full bg-brand" />
          today
        </span>
      </div>
      <p className="mt-3 text-[12.5px] leading-[18px] text-ink-foreground/70">
        {total === 0 ? "No day-to-day spending yet this period." : `${noSpend ? `${plural(noSpend, "no-spend day")} so far; the` : "The"} biggest day was ${fmtDate(top!.date)} at ${fmtCents(top!.spentCents, { whole: true })}.`}
        {nextBill && ` Next bill: ${nextBill.bills.find((b) => !b.paid)!.name}, ${nextBill.date === today ? "today" : fmtDate(nextBill.date)}.`}
      </p>
    </Card>
  );
}
