import Link from "next/link";
import { getDb, schema } from "@bt/db";
import { getSettings } from "@bt/db/ledger";
import { paramLabel, paramsFor, TAX_LABEL } from "@bt/db/read-tax";
import { PageShell } from "@/components/page-shell";
import { Card, CardHeader, Hero, Note, Pill, TD, TH, Tabs } from "@/components/ui";
import { IconCalendar, IconCheck, IconChevronLeft, IconPencil, IconPlus, IconSettings } from "@/components/icons";
import { ParamForm } from "@/components/tax/param-form";
import { paramInput, paramText, paramTip } from "@/components/tax/param-text";
import { andList, plural, todayLisbon } from "@/lib/format";
import { cn } from "@/lib/utils";
import { actionMarkChecked } from "../actions";
import type { Metadata } from "next";

export const metadata: Metadata = { title: "Tax parameters" };

// Tax parameters (SPEC §6.1): the `param` table by year (value, source, verified), an edit
// form per value (setParam as the owner; the ledger refuses Claude), and the January check
// ("Mark this year checked" sets paramsCheckedYear). A year without its own row uses the
// latest earlier one, shown as "from 2026". Settings links here.

export default async function TaxParamsPage({ searchParams }: { searchParams: Promise<{ year?: string; edit?: string }> }) {
  const sp = await searchParams;
  const thisYear = Number(todayLisbon().slice(0, 4));
  const asked = Number(sp.year);
  const year = Number.isInteger(asked) && asked > 1990 && asked < 2200 ? asked : thisYear;
  const db = getDb();
  const [stored, s, params] = await Promise.all([db.selectDistinct({ year: schema.param.year }).from(schema.param), getSettings(db), paramsFor(db, year)]);
  const years = [...new Set([...stored.map((r) => r.year), thisYear, year])].sort();
  const editing = sp.edit === "new" ? "new" : params.find((p) => p.key === sp.edit);
  const set = params.filter((p) => p.year != null);
  const unverified = set.filter((p) => !p.verified && !p.fallback);
  const carried = set.filter((p) => p.fallback);
  const carriedFrom = [...new Set(carried.map((p) => String(p.year)))];
  const checked = s.paramsCheckedYear >= year;
  const subtitle = [`${year}: ${plural(set.length, "value")}`, unverified.length ? `${unverified.length} unverified` : null, carried.length ? `${carried.length} carried from ${andList(carriedFrom)}` : null, checked ? `checked` : null].filter(Boolean).join(" · ");

  return (
    <PageShell
      title="Tax parameters"
      subtitle={subtitle}
      actions={
        <>
          <Tabs items={years.map((y) => ({ href: `/tax/params?year=${y}`, label: String(y), active: y === year }))} />
          <Link href={`/tax?year=${year}`} className="ui-btn">
            <IconChevronLeft className="size-3.5" />
            Tax year
          </Link>
        </>
      }
    >
      {!checked && (
        <Hero
          tone="blue"
          icon={<IconCalendar />}
          title={`${year}'s values aren't checked yet`}
          actions={
            <form action={actionMarkChecked}>
              <input type="hidden" name="year" value={year} />
              <button type="submit" className="ui-btn-primary">
                <IconCheck className="size-3.5" />
                {`Mark ${year} checked`}
              </button>
            </form>
          }
        >
          {[carried.length ? `${plural(carried.length, "value")} ${carried.length === 1 ? "is" : "are"} carried from ${andList(carriedFrom)}` : `Every value has a ${year} row`, unverified.length ? `${plural(unverified.length, "value")} ${unverified.length === 1 ? "is" : "are"} unverified` : null].filter(Boolean).join("; ") + `. The last year checked is ${s.paramsCheckedYear}.`}
        </Hero>
      )}

      {editing && (
        <Card className="p-5">
          <CardHeader icon={<IconPencil />} title={editing === "new" ? "New value" : paramLabel(editing.key)} hint={editing === "new" ? `for ${year}` : editing.key} className="mb-4" />
          {editing === "new" ? (
            <ParamForm year={year} paramKey={null} label="Value" value="" numeric={false} source={null} verified={false} carriedFrom={null} />
          ) : (
            <ParamForm year={year} paramKey={editing.key} label={paramLabel(editing.key)} value={paramInput(editing.value)} numeric={typeof editing.value === "number"} source={editing.fallback ? null : editing.source} verified={editing.fallback ? false : editing.verified} carriedFrom={editing.fallback ? editing.year : null} />
          )}
        </Card>
      )}

      <Card>
        <CardHeader
          icon={<IconSettings />}
          title={`Values for ${year}`}
          count={set.length}
          right={
            <Link href={`/tax/params?year=${year}&edit=new`} scroll={false} className="ui-btn">
              <IconPlus className="size-3.5" />
              Add a value
            </Link>
          }
          className="px-5 pb-3 pt-5"
        />
        <div className="overflow-x-auto">
          <table className="w-full min-w-[720px] text-[13px]">
            <thead>
              <tr className="border-y border-border">
                <th className={TH}>Parameter</th>
                <th className={TH}>Value</th>
                <th className={TH}>Source</th>
                <th className={TH}>State</th>
                <th className={TH}>
                  <span className="sr-only">Edit</span>
                </th>
              </tr>
            </thead>
            <tbody className="divide-y divide-border">
              {params.map((p) => (
                <tr key={p.key} className={cn("transition-colors hover:bg-accent/50", editing !== "new" && editing?.key === p.key && "bg-accent/50")}>
                  <td className={TD}>
                    <span className="block leading-5">{paramLabel(p.key)}</span>
                    <span className="block text-[12.5px] text-muted-foreground">{p.key}</span>
                  </td>
                  <td className={cn(TD, "max-w-[22rem] tabular-nums")} data-tip={paramTip(p.key, p.value)}>
                    {paramText(p.key, p.value)}
                  </td>
                  <td className={cn(TD, "max-w-[16rem] text-muted-foreground")}>
                    <span className="line-clamp-2">{p.source ?? "—"}</span>
                  </td>
                  <td className={TD}>{p.year == null ? <Pill tone="gray">not set</Pill> : p.fallback ? <Pill tone="gray">{`from ${p.year}`}</Pill> : p.verified ? <Pill tone="green">verified</Pill> : <Pill tone="blue">unverified</Pill>}</td>
                  <td className={cn(TD, "w-10 text-right")}>
                    <Link href={`/tax/params?year=${year}&edit=${p.key}`} scroll={false} className="ui-icon-btn" aria-label={`Edit ${paramLabel(p.key)}`} data-tip="Edit">
                      <IconPencil className="size-3.5" />
                    </Link>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <Note className="px-5 pb-5">{`${set.length - unverified.length - carried.length} of ${plural(set.length, "value")} verified for ${year}${carried.length ? `; values carried from ${andList(carriedFrom)} apply until ${year} has its own` : ""}.`}</Note>
      </Card>

      <p className="pb-2 pt-1 text-center text-[12.5px] text-muted-foreground">{TAX_LABEL}</p>
    </PageShell>
  );
}
