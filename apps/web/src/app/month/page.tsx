import type { Metadata } from "next";
import { MonthPage, type MonthParams } from "@/components/month/month-page";

export const metadata: Metadata = { title: "Month" };

/** The current period's board (SPEC §8.2). */
export default async function Month({ searchParams }: { searchParams: Promise<MonthParams> }) {
  return <MonthPage periodKey={null} sp={await searchParams} />;
}
