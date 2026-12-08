import { CHART } from "@/lib/style";

// The Reports gauge: a half ring, the muted track and one gold arc (the one highlighted mark),
// with the figure in the middle. `value` and `target` are amounts in the same unit; the arc
// stops at the end of the track when the value passes the target. Server-safe.

export function Gauge({ value, target, tip, targetTip, children }: { value: number; target: number; tip: string; targetTip: string; children?: React.ReactNode }) {
  const share = target > 0 ? Math.max(0, Math.min(1, value / target)) : 0;
  const d = "M 14 100 A 86 86 0 0 1 186 100";
  return (
    <div className="relative mx-auto w-full max-w-[240px]">
      <svg viewBox="0 0 200 108" className="block w-full" aria-hidden>
        <path d={d} fill="none" stroke={CHART.track} strokeWidth={16} strokeLinecap="round" data-tip={targetTip} />
        {share > 0 && <path d={d} fill="none" stroke={CHART.brand} strokeWidth={16} strokeLinecap="round" pathLength={100} strokeDasharray={`${share * 100} 100`} data-tip={tip} />}
      </svg>
      <div className="pointer-events-none absolute inset-x-0 bottom-0 flex flex-col items-center">{children}</div>
    </div>
  );
}
