"use client";

import Link from "next/link";
import { useActionState, useState } from "react";
import { actionUpload, type UploadResult } from "@/app/imports/actions";
import { FilePicker, Select } from "@/components/fields";
import { IconUpload } from "@/components/icons";
import { plural } from "@/lib/format";

// Upload a statement (SPEC §4.3): a file, the wallet it belongs to and a profile ("Detect"
// tries Revolut's header, then the wallet's saved profile, then the column names). The server
// stages the lines; nothing posts until they are decided above.

const LABEL = "mb-1.5 block text-[12.5px] text-muted-foreground";

export type ProfileChoice = { value: string; label: string };

export function UploadForm({ wallets, profiles, defaultWallet }: { wallets: { id: number; name: string }[]; profiles: ProfileChoice[]; defaultWallet: number | null }) {
  const [state, action, pending] = useActionState<UploadResult, FormData>(actionUpload, undefined);
  const [tooBig, setTooBig] = useState(false);
  // React resets the form once the server answers, the file input with it: a fresh picker
  // per answer keeps the drop zone from naming a file the form no longer holds.
  const [answered, setAnswered] = useState({ state, n: 0 });
  if (answered.state !== state) setAnswered({ state, n: answered.n + 1 });
  return (
    <form action={action} className="space-y-3" onSubmit={(e) => tooBig && e.preventDefault()}>
      <div>
        <label htmlFor="up-file" className={LABEL}>
          Statement file
        </label>
        <FilePicker key={answered.n} id="up-file" name="file" accept=".csv,.txt,.tsv,.xls,.xlsx,.htm,.html" hint="Up to 7 MB" onChange={(f) => setTooBig((f?.size ?? 0) > 7_500_000)} />
        {tooBig && <p className="mt-1 text-[12.5px] text-tone-red">The file is over 7 MB: export a shorter period.</p>}
      </div>
      <div className="grid grid-cols-2 gap-3">
        <div className="min-w-0">
          <label htmlFor="up-wallet" className={LABEL}>
            Wallet
          </label>
          <Select id="up-wallet" name="wallet" defaultValue={defaultWallet ? String(defaultWallet) : ""} options={wallets.map((w) => ({ value: String(w.id), label: w.name }))} placeholder="Pick a wallet" className="w-full" />
        </div>
        <div className="min-w-0">
          <label htmlFor="up-profile" className={LABEL}>
            Profile
          </label>
          <Select id="up-profile" name="profile" defaultValue="auto" options={profiles} className="w-full" />
        </div>
      </div>
      <button type="submit" className="ui-btn-primary w-full justify-center" disabled={pending || tooBig}>
        <IconUpload className="size-4" />
        {pending ? "Reading the file…" : "Stage for review"}
      </button>
      {state?.ok === false && (
        <p className="text-[12.5px] leading-[18px] text-tone-red">
          {state.error}{" "}
          {state.wizard && (
            <Link href={`/imports/wizard?wallet=${state.wizard}`} className="text-foreground underline underline-offset-2">
              Map it in the wizard
            </Link>
          )}
        </p>
      )}
      {state?.ok && (
        <div className="space-y-1.5 text-[12.5px] leading-[18px]">
          <p>{state.sentence}</p>
          {state.notBookedCount > 0 && (
            <ul className="space-y-1 text-muted-foreground">
              {state.notBooked.map((s) => (
                <li key={s.row} className="truncate" data-tip={s.text}>
                  Row {s.row}: {s.reason}
                </li>
              ))}
              {state.notBookedCount > state.notBooked.length && <li>and {plural(state.notBookedCount - state.notBooked.length, "more row")}</li>}
            </ul>
          )}
        </div>
      )}
    </form>
  );
}
