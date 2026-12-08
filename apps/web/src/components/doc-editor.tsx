"use client";

import { useEffect, useState, useTransition } from "react";
import { actionNewDoc, actionWriteDoc } from "@/app/claude/actions";
import { copyText } from "@/lib/clipboard";
import { fmtWhen, relDays, todayLisbon } from "@/lib/format";
import { Markdown } from "@/components/markdown";
import { Card, CardHeader, Empty, Note } from "@/components/ui";
import { IconCheck, IconCopy, IconNote, IconPencil, IconPlus } from "@/components/icons";

// The docs Claude reads first (the playbook, any other): shown as Markdown, edited as plain
// text. Saving goes through the ledger's doc write, which stamps who changed it, so the
// header always says whether the owner or a Claude session wrote the current version.
// The editor stays mounted while the page re-renders (a pasted write_doc, Claude through
// MCP), so Edit always starts from the doc as shown, and a save carries the version it
// started from: the server refuses it when the doc changed in between.
// Contract with app/claude/actions.ts: actionWriteDoc(slug, title, body, base?) →
// { ok: true } | { ok: false; error }, and actionNewDoc(slug, title) → { ok: false; error } |
// undefined (it redirects to /claude?doc=<slug>&edit=1).

export type DocView = { slug: string; title: string; body: string; updatedAt: string; updatedBy: string | null };

/** A small icon button that copies `text` and flashes a check. */
export function CopyButton({ text, label }: { text: string; label: string }) {
  const [done, setDone] = useState(false);
  return (
    <button
      type="button"
      className="ui-icon-btn size-7"
      aria-label={`Copy ${label}`}
      data-tip={done ? "Copied" : `Copy ${label}`}
      onClick={async () => {
        if (!(await copyText(text))) return;
        setDone(true);
        setTimeout(() => setDone(false), 1400);
      }}
    >
      {done ? <IconCheck className="size-3.5" /> : <IconCopy className="size-3.5" />}
    </button>
  );
}

export function DocEditor({ doc, startEditing = false, isDefault = false, note }: { doc: DocView; startEditing?: boolean; isDefault?: boolean; /** The card's closing sentence, shown under the doc when it is not being edited. */ note?: React.ReactNode }) {
  const [editing, setEditing] = useState(startEditing);
  const [title, setTitle] = useState(doc.title);
  const [body, setBody] = useState(doc.body);
  const [base, setBase] = useState(doc.updatedAt);
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const dirty = editing && (title !== doc.title || body !== doc.body);

  const edit = () => {
    setTitle(doc.title);
    setBody(doc.body);
    setBase(doc.updatedAt);
    setError(null);
    setEditing(true);
  };

  // Leaving the page with unsaved edits asks first.
  useEffect(() => {
    if (!dirty) return;
    const warn = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [dirty]);

  const save = () =>
    start(async () => {
      const r = await actionWriteDoc(doc.slug, title, body, base);
      if (!r.ok) return setError(r.error);
      setError(null);
      setEditing(false);
    });

  const cancel = () => {
    setTitle(doc.title);
    setBody(doc.body);
    setError(null);
    setEditing(false);
  };

  const by = doc.updatedBy ? `updated by ${doc.updatedBy}, ` : "updated ";

  return (
    <Card className="p-5">
      <CardHeader
        className="mb-4"
        icon={<IconNote />}
        title={doc.title}
        hint={
          <span data-tip={fmtWhen(doc.updatedAt)}>
            {by}
            {relDays(doc.updatedAt, todayLisbon())}
          </span>
        }
        right={
          !editing && (
            <>
              <CopyButton text={doc.body} label="the doc as Markdown" />
              <button type="button" className="ui-btn" onClick={edit}>
                <IconPencil className="size-3.5" />
                Edit
              </button>
            </>
          )
        }
      />
      {editing ? (
        <div className="space-y-3">
          <div>
            <label htmlFor="doc-title" className="mb-1.5 block text-[12.5px] text-muted-foreground">
              Title
            </label>
            <input id="doc-title" className="ui-input h-8" value={title} onChange={(e) => setTitle(e.target.value)} />
          </div>
          <div>
            <label htmlFor="doc-body" className="mb-1.5 block text-[12.5px] text-muted-foreground">
              Text <span className="text-muted-foreground/70">· Markdown: # heading, - list, **bold**, [link](https://…)</span>
            </label>
            <textarea
              id="doc-body"
              autoFocus={startEditing}
              spellCheck
              rows={Math.min(40, Math.max(14, body.split("\n").length + 2))}
              className="ui-input resize-none font-mono text-[12.5px] leading-relaxed"
              value={body}
              onChange={(e) => setBody(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "s" && (e.metaKey || e.ctrlKey)) {
                  e.preventDefault();
                  if (!pending) save();
                }
              }}
            />
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <button type="button" className="ui-btn-primary" disabled={pending} onClick={save}>
              {pending ? "Saving…" : "Save"}
            </button>
            <button type="button" className="ui-btn" disabled={pending} onClick={cancel}>
              Cancel
            </button>
            <span className="text-[12.5px] text-muted-foreground">
              <span className="ui-kbd">Ctrl</span> <span className="ui-kbd">S</span> saves
            </span>
          </div>
          {error && <p className="text-[12.5px] text-tone-red">{error}</p>}
        </div>
      ) : doc.body.trim() ? (
        <>
          <Markdown text={doc.body} />
          {note && <Note className="mt-4 border-t pt-3">{note}</Note>}
        </>
      ) : (
        <Empty icon={<IconPencil />} tone={isDefault ? "amber" : "gray"} title="This doc is empty">
          {isDefault ? "Claude reads it at the start of every session, so it is worth filling in." : "Edit it to give Claude something to read."}
        </Empty>
      )}
    </Card>
  );
}

/** "New doc": a slug and a title; the doc opens in edit mode. */
export function NewDoc() {
  const [open, setOpen] = useState(false);
  const [title, setTitle] = useState("");
  const [slug, setSlug] = useState("");
  const [touched, setTouched] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const auto = (t: string) =>
    t
      .normalize("NFD")
      .replace(/[̀-ͯ]/g, "")
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/(^-|-$)/g, "")
      .slice(0, 40);

  if (!open)
    return (
      <button type="button" className="ui-chip" onClick={() => setOpen(true)}>
        <IconPlus className="size-3.5" />
        New doc
      </button>
    );

  return (
    <form
      className="ui-row-card flex w-full flex-wrap items-end gap-2 p-3"
      onSubmit={(e) => {
        e.preventDefault();
        start(async () => {
          const r = await actionNewDoc(slug, title);
          if (r && !r.ok) setError(r.error);
        });
      }}
    >
      <div className="min-w-[10rem] flex-1">
        <label htmlFor="new-doc-title" className="mb-1.5 block text-[12.5px] text-muted-foreground">
          Title
        </label>
        <input
          id="new-doc-title"
          autoFocus
          required
          className="ui-input h-8"
          placeholder="Shop names"
          value={title}
          onChange={(e) => {
            setTitle(e.target.value);
            if (!touched) setSlug(auto(e.target.value));
          }}
        />
      </div>
      <div className="min-w-[8rem] flex-1">
        <label htmlFor="new-doc-slug" className="mb-1.5 block text-[12.5px] text-muted-foreground">
          Slug (Claude asks for it by this)
        </label>
        <input
          id="new-doc-slug"
          required
          className="ui-input h-8 font-mono text-[12.5px]"
          placeholder="shop-names"
          value={slug}
          onChange={(e) => {
            setSlug(e.target.value);
            setTouched(true);
          }}
        />
      </div>
      <div className="flex gap-2">
        <button type="submit" className="ui-btn-primary" disabled={pending || !title.trim()}>
          {pending ? "Creating…" : "Create"}
        </button>
        <button type="button" className="ui-btn" disabled={pending} onClick={() => setOpen(false)}>
          Cancel
        </button>
      </div>
      {error && <p className="w-full text-[12.5px] text-tone-red">{error}</p>}
    </form>
  );
}
