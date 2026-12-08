import { getDb } from "@bt/db";
import { portfolioView, type HoldingView, type PortfolioView } from "@bt/db/read-portfolio";
import { listWallets, walletBalances } from "@bt/db/read";
import { PageShell } from "@/components/page-shell";
import { InstrumentMark } from "@/components/avatar";
import { Callout, Card, CardHeader, Empty, Figure, KV, MeasureList, Money, Note, Pill, SegBar, Split, TD, TH, type MeasureItem } from "@/components/ui";
import { IconCoins, IconInfo, IconPortfolio, IconSavings, IconTarget, IconTransfer } from "@/components/icons";
import { Gauge } from "@/components/portfolio/gauge";
import { PortfolioFormButton, PortfolioForms, RefreshPrices } from "@/components/portfolio/portfolio-forms";
import { andList, fmtCents, fmtDate, fmtDay, fmtPct, plural } from "@/lib/format";
import { CHART } from "@/lib/style";
import type { Metadata } from "next";

export const metadata: Metadata = { title: "Portfolio" };

// Portfolio (SPEC §8.7): the gauge of what was bought this year against
// the Invest money, allocation against target with the black target line, the holdings table
// and the side cards (contributions by source, the Invest bucket, dividends and sales). With
// no instrument it is one true sentence and one button. It never names what to buy.

const units = (n: number) => new Intl.NumberFormat("en-GB", { maximumFractionDigits: 6 }).format(n);
const close = (n: number) => new Intl.NumberFormat("en-GB", { maximumFractionDigits: 4 }).format(n);
const whole = (c: number) => fmtCents(c, { whole: true });

export default async function PortfolioPage() {
  const db = getDb();
  const [v, wallets, balances] = await Promise.all([portfolioView(db), listWallets(db), walletBalances(db)]);
  const forms = (
    <PortfolioForms
      instruments={v.instruments.map((i) => ({ id: i.id, isin: i.isin, name: i.name, ticker: i.ticker, exchange: i.exchange, currency: i.currency, assetClass: i.assetClass, targetPct: i.targetPct, note: i.note }))}
      brokers={v.brokers.filter((b) => !b.archived).map((b) => ({ id: b.id, name: b.name, cashCents: b.cashCents }))}
      wallets={wallets.filter((w) => w.kind !== "broker" && w.kind !== "meal_card").map((w) => ({ id: w.id, name: w.name, cashCents: balances.get(w.id) ?? 0 }))}
      today={v.today}
    />
  );

  if (!v.instruments.length) {
    const lead = v.brokers.length ? "No holdings yet." : "No broker yet.";
    return (
      <PageShell title="Portfolio">
        <Card className="p-5">
          <Empty icon={<IconPortfolio />} tone="gray" title={`${lead} Money set aside for investing sits in the Invest bucket: ${whole(v.investBucket.availableCents)}`}>
            <span className="mt-2 inline-block text-foreground">
              <PortfolioFormButton form="holding" label="Add a holding" />
            </span>
          </Empty>
        </Card>
        {forms}
      </PageShell>
    );
  }

  const brokersHeld = [...new Set(v.holdings.map((h) => h.walletName))];
  const subtitle = [v.holdings.length ? `${plural(v.holdings.length, "holding")}${brokersHeld.length ? ` at ${andList(brokersHeld)}` : ""}` : `${plural(v.instruments.length, "instrument")}, no units held`, v.prices.oldest ? `prices as of ${fmtDay(v.prices.oldest)}` : null].filter(Boolean).join(" · ");

  return (
    <PageShell
      title="Portfolio"
      subtitle={subtitle}
      actions={
        <>
          <RefreshPrices />
          <PortfolioFormButton form="holding" label="Add a holding" variant="primary" />
        </>
      }
    >
      <Callout tone="blue" icon={<IconInfo />}>
        {banner(v)}
      </Callout>
      <Split aside={<Aside v={v} />}>
        {(v.investBucket.setAsideYtdCents > 0 || v.allocation) && (
          <div className="grid grid-cols-[minmax(0,1fr)] items-start gap-4 @5xl:grid-cols-2">
            {v.investBucket.setAsideYtdCents > 0 && <BoughtCard v={v} />}
            {v.allocation && <AllocationCard v={v} />}
          </div>
        )}
        <HoldingsCard v={v} />
      </Split>
      {forms}
    </PageShell>
  );
}

/** The blue banner: what the holdings are worth against what they cost, and how fresh the prices are. */
function banner(v: PortfolioView): string {
  if (!v.holdings.length) return `${plural(v.instruments.length, "instrument")} added; no trade recorded yet.`;
  const t = v.totals;
  const gain = t.gainPct !== null ? `${fmtCents(t.gainCents, { whole: true, sign: true })} (${fmtPct(t.gainPct, { digits: 1, sign: true })})` : fmtCents(t.gainCents, { whole: true, sign: true });
  const parts = [`Holdings are worth ${whole(t.valueCents)}: ${whole(t.costCents)} paid, ${gain} over cost.`];
  if (v.prices.stale) parts.push(`${plural(v.prices.stale, "price is", "prices are")} older than 3 days.`);
  if (v.prices.missing) parts.push(`${plural(v.prices.missing, "holding has", "holdings have")} no price yet and ${v.prices.missing === 1 ? "counts" : "count"} at cost.`);
  if (v.prices.fxMissing.length) parts.push(`No ECB rate stored for ${andList(v.prices.fxMissing)} yet.`);
  return parts.join(" ");
}

function BoughtCard({ v }: { v: PortfolioView }) {
  const bought = v.boughtYtdCents;
  const target = v.investBucket.setAsideYtdCents;
  const share = (bought / target) * 100;
  return (
    <Card className="p-5">
      <CardHeader icon={<IconTarget />} title="Bought this year" hint={`against the Invest money of ${v.year}`} className="mb-4" />
      <Gauge value={bought} target={target} tip={`Bought in ${v.year} · ${fmtCents(bought)}`} targetTip={`Set aside in Invest in ${v.year} · ${fmtCents(target)}`}>
        <span className="text-[26px] font-medium leading-none tracking-tight tabular-nums">{fmtPct(share)}</span>
        <span className="mt-1 text-[12px] text-muted-foreground">of the Invest money</span>
      </Gauge>
      <div className="mt-4">
        <KV label="Bought">
          <Money cents={bought} />
        </KV>
        <KV label="Set aside in Invest">
          <Money cents={target} />
        </KV>
      </div>
      <Note className="mt-3">
        {whole(bought)} bought in {v.year} against {whole(target)} given to the Invest bucket over the same months.
      </Note>
    </Card>
  );
}

function AllocationCard({ v }: { v: PortfolioView }) {
  const rows = v.allocation ?? [];
  const items: MeasureItem[] = rows.map((r) => ({
    key: r.instrumentId,
    label: (
      <>
        <InstrumentMark name={r.name} ticker={r.ticker} size="xs" />
        <span className="truncate">{r.name}</span>
      </>
    ),
    value: r.targetPct != null ? `${whole(r.valueCents)} · target ${fmtPct(r.targetPct)}` : whole(r.valueCents),
    pct: r.pct,
    target: r.targetPct,
    state: r.state ?? undefined,
    tip: `${r.name} · ${fmtPct(r.pct, { digits: 1 })} of the portfolio${r.targetPct != null ? ` · target ${fmtPct(r.targetPct, { digits: 1 })}` : " · no target"}`,
  }));
  const off = rows.filter((r) => r.targetPct != null).sort((a, b) => Math.abs(b.pct - b.targetPct!) - Math.abs(a.pct - a.targetPct!))[0];
  const gap = off ? Math.abs(off.pct - off.targetPct!) : 0;
  return (
    <Card className="p-5">
      <CardHeader icon={<IconTarget />} title="Allocation against target" count={rows.length} className="mb-4" />
      <MeasureList items={items} />
      {off && (
        <Note className="mt-4">
          {gap <= 2 ? `Every holding with a target is within 2 points of it.` : `Furthest from its target: ${off.name}, ${gap.toFixed(1)} points ${off.pct > off.targetPct! ? "above" : "below"} its ${fmtPct(off.targetPct!)}.`}
        </Note>
      )}
    </Card>
  );
}

function tierTip(h: HoldingView): string {
  const byTier = new Map<string, number>();
  for (const l of h.lots) byTier.set(l.tier, (byTier.get(l.tier) ?? 0) + l.units);
  const since = `Held since ${fmtDate(h.since)}`;
  if (byTier.size < 2) return since;
  return `${since} · ${h.lots.map((l) => `${units(l.units)} from ${fmtDay(l.date)}`).join(", ")}`;
}

function HoldingsCard({ v }: { v: PortfolioView }) {
  const first = v.holdings[0]?.instrumentId ?? v.instruments[0]?.id;
  return (
    <Card className="overflow-hidden">
      <CardHeader
        icon={<IconPortfolio />}
        title="Holdings"
        count={v.holdings.length}
        className="px-5 pb-3 pt-5"
        right={
          <>
            <PortfolioFormButton form="trade" instrumentId={first} label="Trade" tip="Record a purchase or a sale" />
            <PortfolioFormButton form="dividend" instrumentId={first} label="Dividend" />
            <PortfolioFormButton form="price" instrumentId={first} label="Price" tip="Set a price by hand" />
          </>
        }
      />
      {v.holdings.length === 0 ? (
        <div className="px-5 pb-5">
          <Empty icon={<IconPortfolio />} tone="gray" title="No trade recorded yet." />
        </div>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full min-w-[760px] text-sm">
            <thead>
              <tr className="border-b">
                <th className={TH}>Holding</th>
                <th className={`${TH} text-right`}>Units</th>
                <th className={`${TH} text-right`}>Avg cost</th>
                <th className={`${TH} text-right`}>Value</th>
                <th className={`${TH} text-right`}>Gain</th>
                <th className={`${TH} text-right`}>Weight</th>
                <th className={TH}>Held</th>
                <th className={TH}>
                  <span className="sr-only">Edit</span>
                </th>
              </tr>
            </thead>
            <tbody className="divide-y">
              {v.holdings.map((h) => (
                <tr key={`${h.walletId}-${h.isin}`} className="transition-colors hover:bg-accent/50">
                  <td className={TD}>
                    <span className="flex min-w-0 items-center gap-3">
                      <InstrumentMark name={h.name} ticker={h.ticker} />
                      <span className="min-w-0">
                        <span className="block truncate text-[14px] leading-5">{h.name}</span>
                        <span className="mt-0.5 block truncate text-[12.5px] leading-4 text-muted-foreground">{[h.ticker, h.walletName, h.isin].filter(Boolean).join(" · ")}</span>
                      </span>
                    </span>
                  </td>
                  <td className={`${TD} text-right tabular-nums`}>{units(h.units)}</td>
                  <td className={`${TD} text-right`}>
                    <Money cents={h.avgCostCents} />
                  </td>
                  <td className={`${TD} text-right`}>
                    <Money cents={h.valueCents} />
                    <span className="mt-0.5 block text-[12.5px] leading-4 text-muted-foreground" data-tip={h.price ? `${close(h.price.close)} ${h.price.currency} on ${fmtDate(h.price.date)} (${h.price.source === "manual" ? "set by hand" : "Yahoo"})${h.price.fxToEur && h.price.currency !== "EUR" ? ` · ECB ${h.price.fxDate ? fmtDay(h.price.fxDate) : ""}` : ""}` : "No price yet: valued at what it cost"}>
                      {h.price ? (h.price.asOf ? `as of ${fmtDay(h.price.asOf)}` : `at ${close(h.price.close)} ${h.price.currency}`) : "at cost"}
                      {h.fxMissing && " · no ECB rate"}
                    </span>
                  </td>
                  <td className={`${TD} text-right`}>
                    <Money cents={h.gainCents} sign />
                    {h.gainPct !== null && <span className="mt-0.5 block text-[12.5px] leading-4 tabular-nums text-muted-foreground">{fmtPct(h.gainPct, { digits: 1, sign: true })}</span>}
                  </td>
                  <td className={`${TD} text-right tabular-nums`}>{fmtPct(h.weightPct, { digits: h.weightPct < 10 ? 1 : 0 })}</td>
                  <td className={TD}>
                    <Pill tone="gray" data-tip={tierTip(h)}>
                      {h.tierLabel}
                    </Pill>
                  </td>
                  <td className={`${TD} w-10`}>
                    <PortfolioFormButton form="holding" instrumentId={h.instrumentId} label={`Edit ${h.name}`} variant="icon" />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </Card>
  );
}

function Aside({ v }: { v: PortfolioView }) {
  const c = v.contributions;
  const top = [...c.bySource].sort((a, b) => b.cents - a.cents)[0];
  const d = v.dividendsYtd;
  const r = v.realisedYtd;
  return (
    <>
      <Card className="p-5">
        <CardHeader icon={<IconTransfer />} tone="gray" title="Contributions" hint={String(v.year)} className="mb-4" />
        {c.totalCents > 0 ? (
          <>
            <Figure value={whole(c.totalCents)} suffix="moved to the broker" />
            <SegBar className="mt-4" items={c.bySource.map((s, i) => ({ label: s.label, n: s.cents, color: s.source === "other" ? CHART.muted : CHART.series[i % CHART.series.length] }))} format={(n) => whole(n)} />
            <Note className="mt-3">
              {top ? `${fmtPct((top.cents / c.totalCents) * 100)} of it came from ${top.label}` : ""}
              {c.withdrawnCents > 0 ? `; ${whole(c.withdrawnCents)} came back out.` : "."}
            </Note>
          </>
        ) : (
          <Note>No transfer into a broker wallet in {v.year}.</Note>
        )}
      </Card>

      <Card className="p-5">
        <CardHeader icon={<IconSavings />} tone="gray" title="Invest bucket" className="mb-4" />
        <Figure value={whole(v.investBucket.availableCents)} suffix="available now" />
        <div className="mt-3">
          <KV label={`Set aside in ${v.year}`}>
            <Money cents={v.investBucket.setAsideYtdCents} />
          </KV>
          <KV label="Cash at the broker">
            <Money cents={v.totals.brokerCashCents} />
          </KV>
        </div>
        <Note className="mt-3">
          {whole(v.investBucket.availableCents)} sits in the Invest bucket this period; {whole(v.totals.brokerCashCents)} is cash at the broker.
        </Note>
      </Card>

      <Card className="p-5">
        <CardHeader icon={<IconCoins />} tone="gray" title="Dividends and sales" hint={String(v.year)} className="mb-4" />
        <Figure value={whole(d.netCents)} suffix="dividends after withholding" />
        <div className="mt-3">
          <KV label="Gross">
            <Money cents={d.grossCents} />
          </KV>
          <KV label="Withheld at source">
            <Money cents={d.withheldCents} />
          </KV>
          <KV label="Realised on sales">
            <Money cents={r.gainCents} sign />
          </KV>
        </div>
        <Note className="mt-3">
          {d.count ? plural(d.count, "dividend") : "No dividend"} and {r.sales ? plural(r.sales, "sale") : "no sale"} in {v.year}.
        </Note>
      </Card>
    </>
  );
}
