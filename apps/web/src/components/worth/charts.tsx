import { fmtCents, fmtPeriod } from "@/lib/format";
import { CHART } from "@/lib/style";
import { cn } from "@/lib/utils";

// Net worth's two charts (DESIGN.md Charts): the history line from snapshots with its
// milestones, and the projection's three lines with the middle one highlighted. Lines are
// inline SVG stretched to the box (non-scaling strokes); dots and labels are HTML placed in
// percent, so they stay round and legible at phone width. Only CHART colours; one highlighted
// mark per chart; every mark carries a data-tip. Server-safe.

/** Three or four round tick values covering [min, max] (cents), 0 included when in range. */
function ticks(min: number, max: number): number[] {
  const span = Math.max(1, max - min);
  const raw = span / 3;
  const mag = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 2.5, 5, 10].map((m) => m * mag).find((s) => s >= raw) ?? 10 * mag;
  const lo = Math.floor(min / step) * step;
  const out: number[] = [];
  for (let v = lo; v <= max + step * 0.999; v += step) out.push(v);
  return out;
}

type Scale = { y: (v: number) => number; ticks: number[] };

/** `zero`: the axis starts at €0 (the projection); else it hugs the values (the history). */
function scale(values: number[], zero = true): Scale {
  let min = zero ? Math.min(0, ...values) : Math.min(...values);
  let max = Math.max(...values, 1);
  // A flat series (one snapshot) still gets a €200 band, so the ticks are whole euros.
  if (max - min < 20000) {
    const mid = (max + min) / 2;
    min = zero ? Math.min(0, mid - 10000) : mid - 10000;
    max = mid + 10000;
  }
  const t = ticks(min, max);
  const lo = t[0]!;
  const hi = t[t.length - 1]!;
  return { y: (v) => (hi === lo ? 50 : ((hi - v) / (hi - lo)) * 100), ticks: t };
}

/** Gridlines and their euro labels in the left gutter. */
function Grid({ s }: { s: Scale }) {
  return (
    <>
      {s.ticks.map((t) => (
        <div key={t} aria-hidden className="absolute inset-x-0 border-t border-border/70" style={{ top: `${s.y(t)}%` }}>
          <span className="absolute -left-2 -translate-x-full -translate-y-1/2 whitespace-nowrap text-[11px] tabular-nums text-muted-foreground">{fmtCents(t, { whole: true })}</span>
        </div>
      ))}
    </>
  );
}

function Line({ pts, color, width }: { pts: [number, number][]; color: string; width: number }) {
  return <polyline points={pts.map(([x, y]) => `${x},${y}`).join(" ")} fill="none" stroke={color} strokeWidth={width} strokeLinejoin="round" strokeLinecap="round" vectorEffect="non-scaling-stroke" />;
}

/** A round mark at (x%, y%) with a generous hover target. */
function Dot({ x, y, color, size = 8, tip, ring = false }: { x: number; y: number; color: string; size?: number; tip: string; ring?: boolean }) {
  return (
    <span data-tip={tip} className="absolute flex size-4 -translate-x-1/2 -translate-y-1/2 items-center justify-center" style={{ left: `${x}%`, top: `${y}%` }}>
      <span className={cn("block rounded-full", ring && "ring-2 ring-card")} style={{ width: size, height: size, backgroundColor: color }} />
    </span>
  );
}

export type HistoryPoint = { period: string; cents: number };
export type HistoryMilestone = { thresholdCents: number; period: string };

/** Net worth at each close (snapshots, never re-derived), the latest point highlighted, and
 *  the first close above each round €5,000 marked with its threshold. */
export function HistoryChart({ points, milestones, todayKey }: { points: HistoryPoint[]; milestones: HistoryMilestone[]; todayKey: string }) {
  const s = scale(points.map((p) => p.cents), false);
  const n = points.length;
  const x = (i: number) => (n === 1 ? 50 : (i / (n - 1)) * 100);
  const pts = points.map((p, i) => [x(i), s.y(p.cents)] as [number, number]);
  const labelEvery = Math.max(1, Math.ceil(n / 6));
  return (
    <div className="pb-6 pl-16 pr-3 pt-5">
      <div className="relative h-44">
        <Grid s={s} />
        {n > 1 && (
          <svg viewBox="0 0 100 100" preserveAspectRatio="none" className="absolute inset-0 size-full overflow-visible" aria-hidden>
            <Line pts={pts} color={CHART.blue} width={2} />
          </svg>
        )}
        {milestones.map((m) => {
          const i = points.findIndex((p) => p.period === m.period);
          if (i < 0) return null;
          const same = milestones.filter((o) => o.period === m.period);
          const label = same.length > 1 ? same.map((o) => fmtCents(o.thresholdCents, { whole: true })).join(", ") : fmtCents(m.thresholdCents, { whole: true });
          if (same[0] !== m) return null;
          return (
            <span key={m.thresholdCents} className="absolute -translate-x-1/2 -translate-y-full whitespace-nowrap pb-2.5 text-[11px] tabular-nums text-muted-foreground" style={{ left: `${x(i)}%`, top: `${s.y(points[i]!.cents)}%` }}>
              {label}
            </span>
          );
        })}
        {points.map((p, i) => {
          const last = i === n - 1;
          const m = milestones.filter((o) => o.period === p.period);
          const tip = `${fmtPeriod(p.period, todayKey)} · ${fmtCents(p.cents, { whole: true })}${m.length ? ` · first above ${m.map((o) => fmtCents(o.thresholdCents, { whole: true })).join(", ")}` : ""}`;
          return <Dot key={p.period} x={x(i)} y={s.y(p.cents)} color={last ? CHART.brand : m.length ? CHART.ink : CHART.blue} size={last ? 10 : m.length ? 8 : 6} ring={last || m.length > 0} tip={tip} />;
        })}
        {points.map((p, i) =>
          i % labelEvery === 0 || i === n - 1 ? (
            <span key={p.period} className={cn("absolute top-full mt-2 whitespace-nowrap text-[11px] text-muted-foreground", n === 1 ? "-translate-x-1/2" : i === 0 ? "" : i === n - 1 ? "-translate-x-full" : "-translate-x-1/2")} style={{ left: `${x(i)}%` }}>
              {fmtPeriod(p.period, todayKey)}
            </span>
          ) : null,
        )}
      </div>
    </div>
  );
}

export type ProjectionLine = { ratePct: number; highlight: boolean; points: number[] };

/** The projection: one line per annual rate over the months ahead (month 0 = today), the
 *  middle rate highlighted, a dot at each marked year, the rate at each line's end. */
export function ProjectionChart({ lines, years }: { lines: ProjectionLine[]; years: readonly number[] }) {
  const all = lines.flatMap((l) => l.points);
  const s = scale(all);
  const months = Math.max(1, ...lines.map((l) => l.points.length - 1));
  const x = (m: number) => (m / months) * 100;
  const ordered = [...lines].sort((a, b) => Number(a.highlight) - Number(b.highlight));
  return (
    <div className="pb-6 pl-16 pr-10 pt-3">
      <div className="relative h-48">
        <Grid s={s} />
        <svg viewBox="0 0 100 100" preserveAspectRatio="none" className="absolute inset-0 size-full overflow-visible" aria-hidden>
          {ordered.map((l) => (
            <Line key={l.ratePct} pts={l.points.map((c, m) => [x(m), s.y(c)])} color={l.highlight ? CHART.brand : CHART.muted} width={l.highlight ? 2.5 : 1.5} />
          ))}
        </svg>
        {ordered.flatMap((l) =>
          years.map((y) => {
            const c = l.points[y * 12];
            if (c == null) return null;
            return <Dot key={`${l.ratePct}-${y}`} x={x(y * 12)} y={s.y(c)} color={l.highlight ? CHART.brand : CHART.muted} size={l.highlight ? 8 : 6} ring={l.highlight} tip={`In ${y} ${y === 1 ? "year" : "years"} at ${l.ratePct}% a year · ${fmtCents(c, { whole: true })}`} />;
          }),
        )}
        {lines.map((l) => (
          <span key={l.ratePct} data-tip={`${l.ratePct}% a year`} className={cn("absolute left-full ml-2 -translate-y-1/2 whitespace-nowrap text-[11px] tabular-nums", l.highlight ? "text-foreground" : "text-muted-foreground")} style={{ top: `${s.y(l.points[l.points.length - 1] ?? 0)}%` }}>
            {l.ratePct}%
          </span>
        ))}
        <span className="absolute left-0 top-full mt-2 text-[11px] text-muted-foreground">Today</span>
        {years.map((y) => (
          <span key={y} className={cn("absolute top-full mt-2 whitespace-nowrap text-[11px] tabular-nums text-muted-foreground", y * 12 >= months ? "-translate-x-full" : "-translate-x-1/2")} style={{ left: `${x(y * 12)}%` }}>
            {y}y
          </span>
        ))}
      </div>
    </div>
  );
}
