"use client";

import { useState, useTransition } from "react";
import type { AffordResult } from "@bt/db/money/afford";
import { actionAddWish, actionCheckAfford } from "@/app/plans/actions";
import { DateField, Select } from "@/components/fields";
import { IconCoins } from "@/components/icons";
import { Card, CardHeader, KV, Money, Note, Pill } from "@/components/ui";
import { centsInput, ERR, humanDates, LABEL } from "@/components/plans/meta";
import { fmtCents, fmtDate, fmtDay, plural } from "@/lib/format";

// "Can I afford it?" (SPEC §3.17, §8.6): amount, date and where it would come from in;
// check_afford's answer out (fits, per day before and after, Extras after, the goal's delay,
// the smallest advance or the guardrail that blocks it, the wish-wait date, work hours and
// its sentence). A follow-up puts it on the wishlist.

const whole = (c: number) => fmtCents(c, { whole: true });

export function AffordCard({ goals, today }: { goals: { id: number; name: string }[]; today: string }) {
  const [amount, setAmount] = useState("");
  const [date, setDate] = useState(today);
  const [from, setFrom] = useState("extras");
  const [res, setRes] = useState<{ result: AffordResult; amountCents: number; from: string } | null>(null);
  const [error, setError] = useState<{ msg: string; field?: string } | null>(null);
  const [wishing, setWishing] = useState(false);
  const [wishName, setWishName] = useState("");
  const [added, setAdded] = useState<string | null>(null);
  const [pending, start] = useTransition();

  const check = (e: React.FormEvent) => {
    e.preventDefault();
    start(async () => {
      const r = await actionCheckAfford({ amount, date, from });
      if (!r.ok) {
        setRes(null);
        return setError({ msg: r.error, field: r.field });
      }
      setError(null);
      setRes({ result: r.result, amountCents: r.amountCents, from });
      setWishing(false);
      setAdded(null);
    });
  };

  const addWish = () =>
    start(async () => {
      if (!res) return;
      const r = await actionAddWish({ name: wishName, price: centsInput(res.amountCents), url: "", goalId: res.from.startsWith("goal:") ? res.from.slice(5) : "", note: "" });
      if (!r.ok) return setError({ msg: r.error, field: r.field === "name" ? "wish" : r.field });
      setError(null);
      setWishing(false);
      setAdded(r.waitUntil);
    });

  const r = res?.result;
  const advance = r?.advance;
  return (
    <Card className="p-5">
      <CardHeader icon={<IconCoins />} title="Can I afford it?" />
      <form onSubmit={check} className="mt-4 space-y-3">
        <div>
          <label htmlFor="af-amount" className={LABEL}>
            Amount
          </label>
          <input id="af-amount" inputMode="decimal" autoComplete="off" placeholder="249" value={amount} onChange={(e) => setAmount(e.target.value)} aria-invalid={error?.field === "amount" || undefined} className="ui-input h-8 tabular-nums" />
        </div>
        <div className="grid grid-cols-2 gap-3">
          <div className="min-w-0">
            <label htmlFor="af-date" className={LABEL}>
              On
            </label>
            <DateField id="af-date" value={date} onChange={setDate} invalid={error?.field === "date"} />
          </div>
          <div className="min-w-0">
            <label htmlFor="af-from" className={LABEL}>
              From
            </label>
            <Select id="af-from" value={from} onChange={setFrom} options={[{ value: "extras", label: "Extras" }, { value: "flex", label: "Flex" }, { group: "Goals", options: goals.map((g) => ({ value: `goal:${g.id}`, label: g.name })) }]} className="w-full" />
          </div>
        </div>
        {error && error.field !== "wish" && <p className={ERR}>{error.msg}</p>}
        <button type="submit" className="ui-btn-primary w-full justify-center" disabled={pending || !amount.trim()}>
          {pending && !wishing ? "Checking…" : "Check"}
        </button>
      </form>

      {r && res && (
        <div className="mt-4 border-t pt-3">
          <div className="mb-1.5 flex flex-wrap items-center gap-2">
            <Pill tone={r.fits ? "green" : "red"}>{r.fits ? "fits now" : "doesn't fit now"}</Pill>
            <span className="text-[12.5px] text-muted-foreground">
              <Money cents={res.amountCents} /> from {r.source === "goal" ? (r.goal?.name ?? "the goal") : r.source === "flex" ? "Flex" : "Extras"}
            </span>
          </div>
          {r.source === "flex" && (
            <KV label="Per day in Flex">
              {r.perDayAfter === r.perDayBefore ? whole(r.perDayAfter) : `${whole(r.perDayAfter)}, from ${whole(r.perDayBefore)}`}
            </KV>
          )}
          <KV label="Extras after">
            <Money cents={r.extrasAfter} whole tone={r.extrasAfter < 0 ? "red" : undefined} />
          </KV>
          {r.goal && (
            <KV label="Funded by">
              {r.goal.fundedByAfter ? fmtDay(r.goal.fundedByAfter) : "no pace yet"}
              {r.goal.delayDays ? `, ${plural(r.goal.delayDays, "day")} later` : ""}
            </KV>
          )}
          {advance && !("blockedBy" in advance) && advance.amountCents > 0 && (
            <KV label="Smallest advance">
              {whole(advance.amountCents)} over {plural(advance.months, "month")}
            </KV>
          )}
          {advance && "blockedBy" in advance && <p className="py-1.5 text-[12.5px] text-tone-red">{advance.sentence}</p>}
          <KV label="As a wish, ready on">{fmtDate(r.wishWaitUntil)}</KV>
          {r.workHours != null && <KV label="In work hours">{String(r.workHours).replace(/\.0$/, "")} h</KV>}
          <Note className="mt-2">{humanDates(r.sentence, fmtDay)}</Note>

          {added ? (
            <p className="mt-3 text-[12.5px] text-tone-green">On the wishlist: ready on {fmtDate(added)}.</p>
          ) : wishing ? (
            <div className="mt-3 flex flex-wrap items-center gap-2">
              <input
                aria-label="What is it"
                autoFocus
                placeholder="What is it?"
                value={wishName}
                onChange={(e) => setWishName(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key !== "Enter") return;
                  e.preventDefault();
                  if (wishName.trim()) addWish();
                }}
                className="ui-input h-8 min-w-0 flex-1 basis-32"
              />
              <button type="button" className="ui-btn-primary" disabled={pending || !wishName.trim()} onClick={addWish}>
                Add
              </button>
              {error?.field === "wish" && <p className={`${ERR} w-full`}>{error.msg}</p>}
            </div>
          ) : (
            <button type="button" className="ui-btn mt-3" onClick={() => setWishing(true)}>
              Add to wishlist
            </button>
          )}
        </div>
      )}
    </Card>
  );
}
