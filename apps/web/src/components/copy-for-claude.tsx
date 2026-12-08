"use client";

import { useEffect, useRef, useState } from "react";
import { actionBrief } from "@/app/claude/actions";
import { IconCheck, IconClose, IconCopy, IconSpark } from "@/components/icons";
import { Tile } from "@/components/ui";

// "Copy for Claude": builds the markdown brief on the server (lib/claude-brief.ts: the
// playbook, the current period and the op reference) and puts it on the clipboard, for a claude.ai chat on the phone or the web that cannot reach the
// MCP server. Over `pnpm dev:lan` the page is plain http, where browsers refuse a copy that
// waits for the server; the brief then waits in a small panel for one more tap.

type State = { s: "idle" } | { s: "busy" } | { s: "copied"; chars: number } | { s: "ready"; text: string } | { s: "error"; error: string };

/** The old-fashioned copy, which works on http but only inside a tap. */
function legacyCopy(text: string): boolean {
  const ta = document.createElement("textarea");
  ta.value = text;
  ta.setAttribute("readonly", "");
  ta.style.position = "fixed";
  ta.style.top = "0";
  ta.style.opacity = "0";
  document.body.appendChild(ta);
  ta.select();
  ta.setSelectionRange(0, text.length);
  let ok = false;
  try {
    ok = document.execCommand("copy");
  } catch {
    ok = false;
  }
  ta.remove();
  return ok;
}

const chars = (n: number) => `${n.toLocaleString("en-US")} characters`;

export function CopyForClaude({ label = "Copy for Claude", className = "ui-btn" }: { label?: string; className?: string }) {
  const [st, setSt] = useState<State>({ s: "idle" });
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const area = useRef<HTMLTextAreaElement>(null);

  useEffect(() => () => void (timer.current && clearTimeout(timer.current)), []);

  const copied = (n: number) => {
    setSt({ s: "copied", chars: n });
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => setSt({ s: "idle" }), 5000);
  };

  const fallback = async (text: string) => {
    try {
      if (window.isSecureContext && navigator.clipboard) {
        await navigator.clipboard.writeText(text);
        return copied(text.length);
      }
    } catch {}
    if (legacyCopy(text)) return copied(text.length);
    setSt({ s: "ready", text });
  };

  const click = () => {
    if (st.s === "busy") return;
    setSt({ s: "busy" });
    const brief = actionBrief().then((r) => {
      if (!r.ok) throw new Error(r.error);
      return r.text;
    });
    const fail = (e: unknown) => setSt({ s: "error", error: (e as Error).message || "The brief could not be built." });
    // On localhost or https, hand the clipboard a promise while still inside the click:
    // Safari only allows a copy that starts in the tap itself.
    if (window.isSecureContext && navigator.clipboard?.write && typeof ClipboardItem !== "undefined") {
      navigator.clipboard
        .write([new ClipboardItem({ "text/plain": brief.then((t) => new Blob([t], { type: "text/plain" })) })])
        .then(() => brief.then((t) => copied(t.length)))
        .catch(() => brief.then(fallback, fail));
      return;
    }
    brief.then(fallback, fail);
  };

  return (
    <>
      <button type="button" className={className} onClick={click} disabled={st.s === "busy"} data-tip="A brief for a Claude chat on the phone or the web: the playbook, the period, and how to answer">
        {st.s === "copied" ? <IconCheck className="size-3.5" /> : <IconSpark className="size-3.5" />}
        {st.s === "busy" ? "Preparing…" : st.s === "copied" ? `Copied · ${chars(st.chars)}` : label}
      </button>

      {(st.s === "ready" || st.s === "error") && (
        <div role="dialog" aria-label="Copy for Claude" className="overlay-enter fixed inset-x-4 bottom-24 z-50 mx-auto max-w-sm rounded-[16px] bg-popover p-4 text-popover-foreground shadow-pop md:bottom-6 md:left-auto md:right-6 md:mx-0 md:w-96">
          <div className="flex items-start gap-3">
            <Tile icon={<IconSpark />} tone={st.s === "error" ? "red" : "violet"} />
            <div className="min-w-0 flex-1">
              {st.s === "ready" ? (
                <>
                  <div className="text-sm">The brief is ready: {chars(st.text.length)}</div>
                  <p className="mt-0.5 text-[12.5px] text-muted-foreground">This connection only lets a tap copy. Tap Copy, then paste it into a Claude chat.</p>
                </>
              ) : (
                <>
                  <div className="text-sm">Nothing was copied</div>
                  <p className="mt-0.5 text-[12.5px] text-tone-red">{st.error}</p>
                </>
              )}
            </div>
            <button type="button" className="ui-icon-btn -mr-1.5 -mt-1.5 size-7" aria-label="Close" onClick={() => setSt({ s: "idle" })}>
              <IconClose className="size-3.5" />
            </button>
          </div>
          {st.s === "ready" && (
            <>
              <div className="mt-3 flex gap-2">
                <button
                  type="button"
                  className="ui-btn-primary"
                  onClick={() => {
                    if (legacyCopy(st.text)) return copied(st.text.length);
                    // Last resort: select the text so the phone's own Copy menu takes it.
                    area.current?.focus();
                    area.current?.select();
                  }}
                >
                  <IconCopy className="size-3.5" />
                  Copy
                </button>
                <button type="button" className="ui-btn" onClick={() => setSt({ s: "idle" })}>
                  Close
                </button>
              </div>
              <textarea ref={area} readOnly aria-label="The brief" value={st.text} className="ui-input mt-3 h-24 resize-none text-[12px] leading-snug" onFocus={(e) => e.currentTarget.select()} />
            </>
          )}
        </div>
      )}
    </>
  );
}
