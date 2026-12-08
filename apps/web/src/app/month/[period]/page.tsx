import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { MonthPage, type MonthParams } from "@/components/month/month-page";
import { isPeriodKey } from "../util";

export const metadata: Metadata = { title: "Month" };

/** Any period's board, by its YYYY-MM label (SPEC §8.2). */
export default async function MonthPeriod({ params, searchParams }: { params: Promise<{ period: string }>; searchParams: Promise<MonthParams> }) {
  const { period } = await params;
  if (!isPeriodKey(period)) notFound();
  return <MonthPage periodKey={period} sp={await searchParams} />;
}
