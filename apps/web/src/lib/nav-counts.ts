import { cache } from "react";
import { getDb } from "@bt/db";
import { processInbox } from "@bt/db/inbox";
import { navCounts } from "@bt/db/read";
import type { NavCounts } from "@/components/nav-items";

// The shell's reads. Claude's inbox files (data/inbox/*.json) are applied before anything is
// read, once per request (React `cache`; the layout and the page render in parallel).

/** Applies pending data/inbox files once per request. Never breaks a page: a bad file is the
 *  inbox's to report (it moves to done/ with its result). */
export const inboxApplied = cache(async () => {
  try {
    await processInbox(getDb());
  } catch (e) {
    console.warn(`inbox: ${(e as Error).message}`);
  }
});

/** The badges: review → Spending and Imports, expected → Month, due → Bills, wishes → Plans. */
export const getNavCounts = cache(async (): Promise<NavCounts> => {
  await inboxApplied();
  try {
    const c = await navCounts(getDb());
    return { review: c.review, expected: c.expected, due: c.due, wishes: c.wishes };
  } catch (e) {
    console.warn(`nav counts: ${(e as Error).message}`);
    return { review: 0, expected: 0, due: 0, wishes: 0 };
  }
});
