import type { ReactNode } from "react";
import { cn } from "@/lib/utils";

// A small, safe Markdown renderer for notes, docs and project notes. No dependency and no
// raw HTML: every block and span becomes a React element, so text pasted from anywhere can
// never inject markup. It covers what the owner and Claude write: headings, paragraphs, lists
// (one level of nesting), quotes, fenced code, tables, rules, `code`, **bold**, *italics*,
// [links](url) and bare URLs (http, https and mailto only), and line breaks. Server-safe:
// no hooks, so server pages and client islands both use it.

type Align = "left" | "center" | "right" | null;
type ListItem = { lines: string[]; sub: { ordered: boolean; items: string[][] } | null };
type Block =
  | { t: "h"; level: number; text: string }
  | { t: "p"; lines: string[] }
  | { t: "list"; ordered: boolean; start: number; items: ListItem[] }
  | { t: "code"; text: string }
  | { t: "quote"; lines: string[] }
  | { t: "hr" }
  | { t: "table"; head: string[]; align: Align[]; rows: string[][] };

const FENCE = /^\s{0,3}(`{3,}|~{3,})\s*[\w+-]*.*$/;
const HEADING = /^\s{0,3}(#{1,6})\s+(.*?)\s*#*\s*$/;
const HR = /^\s{0,3}([-*_])(\s*\1){2,}\s*$/;
const ITEM = /^(\s*)([-*+]|\d{1,9}[.)])\s+(.*)$/;
const QUOTE = /^\s{0,3}>\s?(.*)$/;
const TABLE_SEP = /^\s*\|?\s*:?-+:?\s*(\|\s*:?-+:?\s*)*\|?\s*$/;
const SAFE_URL = /^(https?:\/\/|mailto:)/i;

const isOrdered = (marker: string) => /\d/.test(marker[0]!);
const isTableStart = (lines: string[], i: number) => lines[i]!.includes("|") && i + 1 < lines.length && lines[i + 1]!.includes("|") && TABLE_SEP.test(lines[i + 1]!);
const isBlockStart = (lines: string[], i: number) => {
  const l = lines[i]!;
  return FENCE.test(l) || HEADING.test(l) || HR.test(l) || ITEM.test(l) || QUOTE.test(l) || isTableStart(lines, i);
};

function cells(row: string): string[] {
  const t = row.trim().replace(/^\|/, "").replace(/\|$/, "");
  const out: string[] = [];
  let cur = "";
  for (let j = 0; j < t.length; j++) {
    if (t[j] === "\\" && t[j + 1] === "|") {
      cur += "|";
      j++;
    } else if (t[j] === "|") {
      out.push(cur.trim());
      cur = "";
    } else cur += t[j];
  }
  return [...out, cur.trim()];
}

function parse(src: string): Block[] {
  const lines = src.replace(/\r\n?/g, "\n").split("\n");
  const blocks: Block[] = [];
  let i = 0;
  while (i < lines.length) {
    const line = lines[i]!;
    if (!line.trim()) {
      i++;
      continue;
    }
    const fence = FENCE.exec(line);
    if (fence) {
      const mark = fence[1]!;
      const body: string[] = [];
      i++;
      while (i < lines.length) {
        const l = lines[i]!.trim();
        if (l.startsWith(mark) && /^(`+|~+)$/.test(l) && l[0] === mark[0]) break;
        body.push(lines[i]!);
        i++;
      }
      i++; // the closing fence (or the end of the text)
      blocks.push({ t: "code", text: body.join("\n") });
      continue;
    }
    const h = HEADING.exec(line);
    if (h) {
      blocks.push({ t: "h", level: h[1]!.length, text: h[2]! });
      i++;
      continue;
    }
    if (HR.test(line)) {
      blocks.push({ t: "hr" });
      i++;
      continue;
    }
    if (QUOTE.test(line)) {
      const body: string[] = [];
      while (i < lines.length && QUOTE.test(lines[i]!)) body.push(QUOTE.exec(lines[i++]!)![1]!);
      blocks.push({ t: "quote", lines: body });
      continue;
    }
    if (isTableStart(lines, i)) {
      const head = cells(line);
      const align = cells(lines[i + 1]!).map((c): Align => (c.startsWith(":") && c.endsWith(":") ? "center" : c.endsWith(":") ? "right" : c.startsWith(":") ? "left" : null));
      const rows: string[][] = [];
      i += 2;
      while (i < lines.length && lines[i]!.includes("|") && lines[i]!.trim()) rows.push(cells(lines[i++]!));
      blocks.push({ t: "table", head, align, rows });
      continue;
    }
    const item = ITEM.exec(line);
    if (item) {
      const ordered = isOrdered(item[2]!);
      const base = item[1]!.length;
      const items: ListItem[] = [];
      while (i < lines.length) {
        const l = lines[i]!;
        const m = ITEM.exec(l);
        if (m) {
          const indent = m[1]!.length;
          const last = items[items.length - 1];
          if (indent >= base + 2 && last) {
            // One level of nesting: anything deeper joins the same sub-list.
            last.sub ??= { ordered: isOrdered(m[2]!), items: [] };
            last.sub.items.push([m[3]!]);
          } else {
            if (isOrdered(m[2]!) !== ordered) break; // another kind of list starts
            items.push({ lines: [m[3]!], sub: null });
          }
          i++;
          continue;
        }
        if (!l.trim()) {
          const next = lines[i + 1];
          const nm = next ? ITEM.exec(next) : null;
          if (nm && (nm[1]!.length >= base + 2 || isOrdered(nm[2]!) === ordered)) {
            i++;
            continue;
          }
          break;
        }
        const last = items[items.length - 1]!;
        if (/^\s{2,}\S/.test(l) || !isBlockStart(lines, i)) {
          // A continuation line belongs to the deepest open item.
          const target = last.sub?.items[last.sub.items.length - 1] ?? last.lines;
          target.push(l.trim());
          i++;
          continue;
        }
        break;
      }
      blocks.push({ t: "list", ordered, start: ordered ? parseInt(item[2]!, 10) || 1 : 1, items });
      continue;
    }
    const para: string[] = [];
    while (i < lines.length && lines[i]!.trim() && (para.length === 0 || !isBlockStart(lines, i))) para.push(lines[i++]!.trim());
    blocks.push({ t: "p", lines: para });
  }
  return blocks;
}

const LINK = "text-foreground underline decoration-foreground/30 underline-offset-2 transition-colors hover:decoration-foreground";

function closingBracket(text: string, open: number): number {
  let depth = 0;
  for (let j = open; j < text.length; j++) {
    if (text[j] === "\\") j++;
    else if (text[j] === "[") depth++;
    else if (text[j] === "]" && --depth === 0) return j;
  }
  return -1;
}

/** A bare URL's end: stops at whitespace, drops trailing punctuation and an unbalanced ")". */
function bareUrl(rest: string): string | null {
  const m = /^(https?:\/\/|mailto:)[^\s<>"]+/i.exec(rest);
  if (!m) return null;
  let url = m[0];
  while (/[.,;:!?'")\]*_]$/.test(url)) {
    if (url.endsWith(")") && (url.match(/\(/g)?.length ?? 0) >= (url.match(/\)/g)?.length ?? 0)) break;
    url = url.slice(0, -1);
  }
  return url.length > 8 ? url : null;
}

function inline(text: string, k: string): ReactNode[] {
  const out: ReactNode[] = [];
  let buf = "";
  let n = 0;
  const key = () => `${k}.${n++}`;
  const flush = () => {
    if (buf) out.push(buf);
    buf = "";
  };
  let i = 0;
  while (i < text.length) {
    const c = text[i]!;
    const prev = i > 0 ? text[i - 1]! : " ";
    if (c === "\\" && i + 1 < text.length && /[\\`*_[\]()#>+\-.!|~]/.test(text[i + 1]!)) {
      buf += text[i + 1];
      i += 2;
      continue;
    }
    if (c === "`") {
      const j = text.indexOf("`", i + 1);
      if (j > i + 1) {
        flush();
        out.push(
          <code key={key()} className="rounded-[5px] bg-muted px-1 py-px font-mono text-[0.88em]">
            {text.slice(i + 1, j)}
          </code>,
        );
        i = j + 1;
        continue;
      }
    }
    if ((c === "*" || c === "_") && text[i + 1] === c && !(c === "_" && /\w/.test(prev))) {
      const j = text.indexOf(c + c, i + 2);
      if (j > i + 2 && text[i + 2] !== " " && text[j - 1] !== " ") {
        flush();
        out.push(
          <strong key={key()} className="font-medium">
            {inline(text.slice(i + 2, j), key())}
          </strong>,
        );
        i = j + 2;
        continue;
      }
    }
    if ((c === "*" || c === "_") && text[i + 1] && text[i + 1] !== " " && text[i + 1] !== c && !(c === "_" && /\w/.test(prev))) {
      let j = i + 1;
      for (;;) {
        j = text.indexOf(c, j);
        if (j < 0 || (text[j - 1] !== " " && text[j + 1] !== c && !(c === "_" && /\w/.test(text[j + 1] ?? "")))) break;
        j++;
      }
      if (j > i + 1) {
        flush();
        out.push(<em key={key()}>{inline(text.slice(i + 1, j), key())}</em>);
        i = j + 1;
        continue;
      }
    }
    if (c === "[") {
      const close = closingBracket(text, i);
      if (close > i && text[close + 1] === "(") {
        // The URL ends at the ")" that balances its "(" (URLs may hold parentheses).
        let end = -1;
        for (let j = close + 2, depth = 1; j < text.length; j++) {
          if (text[j] === "(") depth++;
          else if (text[j] === ")" && --depth === 0) {
            end = j;
            break;
          }
        }
        if (end > close) {
          const label = text.slice(i + 1, close);
          const url = text.slice(close + 2, end).trim().split(/\s+/)[0] ?? "";
          flush();
          out.push(
            SAFE_URL.test(url) ? (
              <a key={key()} href={url} target="_blank" rel="noreferrer" className={LINK}>
                {inline(label, key())}
              </a>
            ) : (
              <span key={key()}>{inline(label, key())}</span>
            ),
          );
          i = end + 1;
          continue;
        }
      }
    }
    if ((c === "h" || c === "m") && !/\w/.test(prev)) {
      const url = bareUrl(text.slice(i));
      if (url) {
        flush();
        const shown = url.replace(/^mailto:/i, "");
        out.push(
          <a key={key()} href={url} target="_blank" rel="noreferrer" className={LINK}>
            {shown.length > 64 ? `${shown.slice(0, 61)}…` : shown}
          </a>,
        );
        i += url.length;
        continue;
      }
    }
    buf += c;
    i++;
  }
  flush();
  return out;
}

/** Lines of one paragraph or item, joined with line breaks. */
function lines(ls: string[], k: string): ReactNode[] {
  return ls.flatMap((l, j) => (j === 0 ? inline(l, `${k}.${j}`) : [<br key={`${k}.br${j}`} />, ...inline(l, `${k}.${j}`)]));
}

const HEADING_CLASS = ["", "pt-1 text-[15px] font-medium tracking-[-0.01em]", "pt-1 text-[14px] font-medium", "pt-0.5 text-[13px] font-medium text-muted-foreground"];

function render(b: Block, k: string): ReactNode {
  switch (b.t) {
    case "h": {
      const level = Math.min(b.level, 3);
      const Tag = (["h3", "h4", "h5"] as const)[level - 1]!;
      return (
        <Tag key={k} className={HEADING_CLASS[level]}>
          {inline(b.text, k)}
        </Tag>
      );
    }
    case "p":
      return <p key={k}>{lines(b.lines, k)}</p>;
    case "hr":
      return <hr key={k} className="border-border" />;
    case "code":
      return (
        <pre key={k} className="overflow-x-auto rounded-[10px] bg-muted px-3 py-2 font-mono text-[12.5px] leading-relaxed [overflow-wrap:normal]">
          <code>{b.text}</code>
        </pre>
      );
    case "quote":
      return (
        <blockquote key={k} className="rounded-[10px] bg-muted/55 px-3 py-2 text-muted-foreground">
          {lines(b.lines, k)}
        </blockquote>
      );
    case "table":
      return (
        <div key={k} className="overflow-x-auto">
          <table className="w-full text-[13px] [overflow-wrap:normal]">
            <thead>
              <tr className="border-b text-left text-[12px] text-muted-foreground">
                {b.head.map((h, j) => (
                  <th key={j} className="py-1.5 pr-4 font-normal" style={{ textAlign: b.align[j] ?? undefined }}>
                    {inline(h, `${k}.h${j}`)}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody className="divide-y">
              {b.rows.map((r, ri) => (
                <tr key={ri}>
                  {b.head.map((_, j) => (
                    <td key={j} className="py-1.5 pr-4 align-top" style={{ textAlign: b.align[j] ?? undefined }}>
                      {inline(r[j] ?? "", `${k}.${ri}.${j}`)}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      );
    case "list": {
      const items = b.items.map((it, j) => (
        <li key={j} className="pl-0.5">
          {lines(it.lines, `${k}.${j}`)}
          {it.sub && (
            <ul className={cn("mt-1 space-y-1 pl-5 marker:text-muted-foreground", it.sub.ordered ? "list-decimal" : "list-[circle]")}>
              {it.sub.items.map((s, si) => (
                <li key={si} className="pl-0.5">
                  {lines(s, `${k}.${j}.${si}`)}
                </li>
              ))}
            </ul>
          )}
        </li>
      ));
      const cls = "space-y-1 pl-5 marker:text-muted-foreground";
      return b.ordered ? (
        <ol key={k} start={b.start !== 1 ? b.start : undefined} className={cn(cls, "list-decimal")}>
          {items}
        </ol>
      ) : (
        <ul key={k} className={cn(cls, "list-disc")}>
          {items}
        </ul>
      );
    }
  }
}

export function Markdown({ text, className }: { text: string; className?: string }) {
  const blocks = parse(text ?? "");
  if (!blocks.length) return null;
  return <div className={cn("space-y-2.5 text-sm leading-relaxed [overflow-wrap:anywhere]", className)}>{blocks.map((b, j) => render(b, `b${j}`))}</div>;
}
