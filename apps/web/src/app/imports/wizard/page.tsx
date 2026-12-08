import Link from "next/link";
import { getDb } from "@bt/db";
import { listCategories, listWallets } from "@bt/db/read";
import { listImportProfiles } from "@bt/db/read-imports";
import { PageShell } from "@/components/page-shell";
import { WalletMark } from "@/components/avatar";
import { Card, CardHeader, Empty, Note, Split } from "@/components/ui";
import { IconArrowLeft, IconSheet } from "@/components/icons";
import { ImportWizard } from "@/components/imports/wizard";
import { fmtDay, plural } from "@/lib/format";

// The import wizard page (SPEC §4.3): map an unknown bank file once, save the mapping as the
// wallet's profile, stage the lines. The aside lists the profiles already saved.

const FORMAT: Record<string, string> = { csv: "CSV", html: "HTML table", xlsx: "Excel" };

export default async function WizardPage({ searchParams }: { searchParams: Promise<{ wallet?: string }> }) {
  const sp = await searchParams;
  const d = getDb();
  const [wallets, cats, profiles] = await Promise.all([listWallets(d), listCategories(d), listImportProfiles(d)]);
  const usable = wallets.filter((w) => w.kind !== "meal_card");
  const asked = usable.find((w) => w.id === Number(sp.wallet));
  const defaultWallet = asked?.id ?? usable.find((w) => !profiles.some((p) => p.walletId === w.id) && w.kind === "bank")?.id ?? usable[0]?.id ?? null;
  const kindOf = new Map(wallets.map((w) => [w.id, w.kind]));
  const unmapped = usable.filter((w) => w.kind === "bank" && !profiles.some((p) => p.walletId === w.id));

  return (
    <PageShell
      title="Map a statement"
      subtitle={profiles.length ? `${plural(profiles.length, "profile")} saved · ${unmapped.length ? `${unmapped.map((w) => w.name).join(", ")} ${unmapped.length === 1 ? "has" : "have"} none yet` : "every bank wallet has one"}` : "No profile saved yet: the first mapping becomes the wallet's profile"}
      actions={
        <Link href="/imports" className="ui-btn">
          <IconArrowLeft className="size-4" />
          Imports
        </Link>
      }
    >
      <Split
        aside={
          <Card className="p-5">
            <CardHeader icon={<IconSheet />} tone="blue" title="Saved profiles" count={profiles.length || null} />
            {profiles.length ? (
              <>
                <ul className="mt-3 divide-y">
                  {profiles.map((p) => (
                    <li key={p.id} className="flex items-center gap-3 py-2.5">
                      {p.walletName ? <WalletMark name={p.walletName} kind={kindOf.get(p.walletId ?? 0) ?? "bank"} /> : null}
                      <span className="min-w-0 flex-1">
                        <span className="block truncate text-[13.5px]">{p.name}</span>
                        <span className="block truncate text-[12.5px] text-muted-foreground">
                          {p.walletName ?? "any wallet"} · {FORMAT[p.format] ?? p.format} · saved {fmtDay(p.createdAt)}
                        </span>
                      </span>
                    </li>
                  ))}
                </ul>
                <Note className="mt-2">An upload with &ldquo;Detect&rdquo; uses the wallet&apos;s newest profile when the file isn&apos;t a Revolut statement.</Note>
              </>
            ) : (
              <Empty className="mt-4" icon={<IconSheet />} tone="gray" title="None yet">
                Saving a mapping here makes it the wallet&apos;s profile.
              </Empty>
            )}
          </Card>
        }
      >
        <ImportWizard wallets={usable.map((w) => ({ id: w.id, name: w.name }))} categories={cats.map((c) => ({ id: c.id, name: c.name }))} defaultWallet={defaultWallet} />
      </Split>
    </PageShell>
  );
}

export const metadata = { title: "Map a statement" };
