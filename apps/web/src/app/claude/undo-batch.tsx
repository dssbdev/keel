"use client";

import { useState, useTransition } from "react";
import { actionUndoBatch } from "./actions";
import { askConfirm } from "@/components/fields";
import { IconUndo } from "@/components/icons";

// "Undo batch" on one of Claude's batches: asks first, then voids exactly what the batch
// created (as the owner). A refusal (a closed period) shows under the button.

export function UndoBatch({ batch, what }: { batch: string; what: string }) {
  const [pending, start] = useTransition();
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  if (msg?.ok) return <span className="text-[12px] text-muted-foreground">{msg.text}</span>;
  return (
    <span className="inline-flex flex-col items-end gap-1">
      <button
        type="button"
        className="ui-btn h-7 px-2.5 text-[12px]"
        disabled={pending}
        data-tip={`Batch ${batch}`}
        onClick={async () => {
          if (!(await askConfirm({ title: "Undo this batch of Claude's?", body: `${what} It voids what the batch created; the rows stay, marked void.`, confirm: "Undo batch", danger: true }))) return;
          start(async () => {
            const r = await actionUndoBatch(batch);
            setMsg(r.ok ? { ok: true, text: r.detail } : { ok: false, text: r.error });
          });
        }}
      >
        <IconUndo className="size-3.5" />
        {pending ? "Undoing…" : "Undo batch"}
      </button>
      {msg && !msg.ok && <span className="max-w-[16rem] text-right text-[12px] text-tone-red">{msg.text}</span>}
    </span>
  );
}
