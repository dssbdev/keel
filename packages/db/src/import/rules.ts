import type { Dbx } from "../index.ts";
import type { StagedLine } from "../ledger.ts";
import { normPayee, suggestCategoryFor, upsertRule } from "../ledger.ts";

// Learned rules (SPEC §4.4): accepting a line maps its normalised payee to the category and
// the rule's hits go up (reviewImports does it through upsertRule). The longest pattern found
// inside the payee wins, then the most hits.

export { normPayee, suggestCategoryFor, upsertRule };

/** The learned category for each line, in order (null where no rule fits). */
export async function suggestAll(db: Dbx, walletId: number, lines: Pick<StagedLine, "payee">[]): Promise<(number | null)[]> {
  const out: (number | null)[] = [];
  const memo = new Map<string, number | null>();
  for (const l of lines) {
    const k = normPayee(l.payee);
    if (!memo.has(k)) memo.set(k, (await suggestCategoryFor(db, l.payee, walletId))?.categoryId ?? null);
    out.push(memo.get(k)!);
  }
  return out;
}
