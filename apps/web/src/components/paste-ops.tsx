"use client";

import Link from "next/link";
import { useState, useTransition } from "react";
import { actionApplyOps, type PastedResult } from "@/app/claude/actions";
import { Checkbox } from "@/components/fields";
import { Callout, Card, CardHeader, Pill } from "@/components/ui";
import { IconAlert, IconCheck, IconClose, IconMinus, IconUpload } from "@/components/icons";
import { cn } from "@/lib/utils";

// "Paste from Claude": the door for a claude.ai chat on the phone or the web. Claude ends
// its answer with a fenced JSON block of ops (Copy for Claude says how); the owner pastes the
// block, or the whole answer, here. The server applies the block through the same path as
// the MCP server and the inbox, logged as Claude's (via "paste"), in one transaction: one
// refused op and nothing is written. A dry run writes nothing and lists what each op would
// change, then Apply writes it.

/** A quick local count of the ops in the paste, for the button label. The server parses for
 *  real, with the same fence rule: fences open and close at the start of a line, so ``` inside
 *  a JSON string does not end the block; a closing fence glued to the content falls back to
 *  the loose match. */
function countOps(text: string): number | null {
  const of = (re: RegExp) => [...text.matchAll(re)].map((m) => ({ lang: m[1]!.toLowerCase(), body: m[2]!.trim() }));
  const jsonish = (b: { lang: string; body: string }) => b.lang === "json" || /^[[{]/.test(b.body);
  const strict = of(/^[ \t]*```([\w-]*)[^\n]*\n([\s\S]*?)^[ \t]*```[ \t\r]*$/gm);
  const loose = strict.some(jsonish) ? [] : of(/```([\w-]*)[^\n]*\n([\s\S]*?)```/g);
  const blocks = loose.some(jsonish) ? loose : strict;
  const picked = blocks.some((b) => b.lang === "json") ? blocks.filter((b) => b.lang === "json") : blocks.filter((b) => /^[[{]/.test(b.body));
  const sources = picked.length ? picked.map((b) => b.body) : [text.trim()];
  let n = 0;
  for (const s of sources) {
    try {
      const v = JSON.parse(s) as unknown;
      n += Array.isArray(v) ? v.length : v && typeof v === "object" && Array.isArray((v as { ops?: unknown }).ops) ? (v as { ops: unknown[] }).ops.length : 1;
    } catch {
      return null;
    }
  }
  return n;
}

const opsWord = (n: number) => `${n} ${n === 1 ? "op" : "ops"}`;
/** An op that was fine but undone because another one in the block was refused. */
const rolledBack = (r: PastedResult) => !r.ok && /^(rolled back|not applied)/.test(r.detail ?? "");

export function PasteOps() {
  const [text, setText] = useState("");
  const [dry, setDry] = useState(true);
  const [results, setResults] = useState<PastedResult[] | null>(null);
  const [wasDry, setWasDry] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const n = text.trim() ? countOps(text) : null;
  const allOk = !!results?.length && results.every((r) => r.ok);
  const refused = results?.filter((r) => !r.ok && !rolledBack(r)) ?? [];

  const run = (dryRun: boolean) =>
    start(async () => {
      setError(null);
      const r = await actionApplyOps(text, dryRun);
      if (!r.ok) {
        setResults(null);
        return setError(r.error);
      }
      setResults(r.results);
      setWasDry(r.dryRun);
      if (!r.dryRun && r.results.every((x) => x.ok)) setText("");
    });

  const reset = () => {
    setText("");
    setResults(null);
    setError(null);
  };

  return (
    <Card className="p-5">
      <CardHeader className="mb-3" icon={<IconUpload />} title="Paste from Claude" hint="applied as Claude's changes" />
      <p className="mb-3 text-[13px] leading-relaxed text-muted-foreground">Paste the json block from a Claude chat, or its whole answer. The block applies as one: if any op is refused, nothing changes.</p>
      <textarea
        aria-label="Paste the ops block Claude gave you"
        rows={7}
        spellCheck={false}
        className="ui-input min-h-32 resize-none font-mono text-[12px] leading-snug [field-sizing:content]"
        placeholder={'```json\n{ "ops": [ … ] }\n```'}
        value={text}
        onChange={(e) => {
          setText(e.target.value);
          setResults(null);
          setError(null);
        }}
      />
      <div className="mt-2.5 flex flex-wrap items-center gap-2">
        <button type="button" className="ui-btn-primary" disabled={pending || !text.trim()} onClick={() => run(dry)}>
          {pending ? (dry ? "Checking…" : "Applying…") : `${dry ? "Dry run" : "Apply"}${n ? ` ${opsWord(n)}` : ""}`}
        </button>
        <Checkbox checked={dry} onChange={setDry} className="text-muted-foreground">
          <span className="text-[12.5px]">Dry run first</span>
        </Checkbox>
        {text && (
          <button type="button" className="ui-btn" disabled={pending} onClick={reset}>
            Clear
          </button>
        )}
        {text.trim() && n === null && <span className="text-[12.5px] text-muted-foreground">Not JSON yet</span>}
      </div>
      {error && (
        <Callout tone="red" icon={<IconAlert />} className="mt-3">
          {error}
        </Callout>
      )}

      {results && (
        <div className="mt-4">
          <div className="mb-2 flex flex-wrap items-center gap-1.5 text-[12.5px] text-muted-foreground">
            {allOk ? <Pill tone="green">{wasDry ? `${opsWord(results.length)} would apply` : `${opsWord(results.length)} applied`}</Pill> : <Pill tone="red">{refused.length ? `${opsWord(refused.length)} refused` : "refused"}</Pill>}
            <span>{allOk ? (wasDry ? "Nothing was written yet." : "Logged as Claude's, through the paste box.") : "Nothing was written: fix the refused op and try again."}</span>
            {wasDry && allOk && (
              <button type="button" className="ui-btn-primary ml-auto" disabled={pending} onClick={() => run(false)}>
                {pending ? "Applying…" : `Apply ${opsWord(results.length)}`}
              </button>
            )}
          </div>
          <ul className="ui-row-card divide-y overflow-hidden">
            {results.map((r, i) => (
              <li key={i} className="flex items-start gap-2.5 px-3 py-2.5 text-[13px]">
                <span className={cn("mt-px inline-flex size-5 shrink-0 items-center justify-center rounded-[6px]", r.ok ? "tone-green" : rolledBack(r) ? "tone-gray" : "tone-red")} aria-label={r.ok ? (wasDry ? "Would apply" : "Applied") : rolledBack(r) ? "Not applied" : "Refused"}>
                  {r.ok ? <IconCheck className="size-3" /> : rolledBack(r) ? <IconMinus className="size-3" /> : <IconClose className="size-3" />}
                </span>
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-baseline gap-x-2">
                    <span className="font-mono text-[12px]">{r.op}</span>
                    {r.href && r.label && (
                      <Link href={r.href} className="truncate hover:underline">
                        {r.label}
                      </Link>
                    )}
                  </div>
                  {r.detail && !(wasDry && r.ok && r.changes?.length) && <div className={cn("text-[12.5px] [overflow-wrap:anywhere]", r.ok || rolledBack(r) ? "text-muted-foreground" : "text-tone-red")}>{r.detail}</div>}
                  {r.changes && r.changes.length > 0 && (
                    <ul className="mt-1 space-y-0.5 text-[12.5px] text-muted-foreground">
                      {r.changes.map((c, j) => (
                        <li key={j} className="[overflow-wrap:anywhere]">
                          {c}
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
              </li>
            ))}
          </ul>
        </div>
      )}
    </Card>
  );
}
