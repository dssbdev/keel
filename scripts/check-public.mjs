#!/usr/bin/env node
// `pnpm check:public`: fails when a file that git would publish holds something private.
//
// It lists the publishable files (tracked, plus untracked ones that .gitignore does not
// exclude) and searches each for:
//   - the terms in config/private-terms.txt: one per line, case-insensitive; a line written
//     as /…/ is a regular expression; blank lines and lines starting with # are skipped.
//     The file is git-ignored, so the terms themselves are never published. Without it only
//     the built-in patterns run;
//   - the built-in patterns below: home-folder paths and common secret-key shapes.
// File names are searched for the private terms too. Every hit is printed as
// file:line: [what] text, and the exit code is 1.
//
// No dependencies. The script is the same in every repo that uses it: only ALLOW and SKIP
// differ.
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const TERMS_FILE = path.join(ROOT, "config", "private-terms.txt");

/** Lines that may hold a private term on purpose: { file (path from the repo root), line (a
 *  pattern the whole line must match) }. Written without the terms themselves. */
const ALLOW = [
  { file: "LICENSE", line: /^Copyright \(c\) \d{4} / },
  { file: "package.json", line: /^\s*"author": / },
];

/** Files that are not searched (generated, and too noisy to be useful). */
const SKIP = [/^pnpm-lock\.yaml$/, /(^|\/)package-lock\.json$/];

const BUILT_IN = [
  { name: "Windows home path", re: /[A-Za-z]:\\{1,2}Users\\{1,2}[A-Za-z0-9._-]+/ },
  { name: "home path", re: /(?<![A-Za-z0-9_.-])\/(?:Users|home)\/[A-Za-z0-9._-]+\// },
  { name: "private key", re: /-----BEGIN [A-Z ]*PRIVATE KEY-----/ },
  { name: "API key (sk-…)", re: /\bsk-(?:ant-|proj-)?[A-Za-z0-9_-]{24,}/ },
  { name: "GitHub token", re: /\b(?:gh[pousr]_[A-Za-z0-9]{36,}|github_pat_[A-Za-z0-9_]{40,})/ },
  { name: "AWS access key", re: /\bAKIA[0-9A-Z]{16}\b/ },
  { name: "Google API key", re: /\bAIza[0-9A-Za-z_-]{35}\b/ },
  { name: "Slack token", re: /\bxox[abprs]-[A-Za-z0-9-]{10,}/ },
];

function privateTerms() {
  if (!fs.existsSync(TERMS_FILE)) return null;
  const out = [];
  for (const raw of fs.readFileSync(TERMS_FILE, "utf8").replace(/^﻿/, "").split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith("#")) continue;
    const m = /^\/(.+)\/([a-z]*)$/.exec(line);
    try {
      out.push({ name: line, re: m ? new RegExp(m[1], m[2].includes("i") ? m[2].replace("g", "") : `${m[2].replace("g", "")}i`) : new RegExp(line.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "i") });
    } catch (e) {
      console.error(`check:public: bad pattern in ${path.relative(ROOT, TERMS_FILE)}: ${line} (${e.message})`);
      process.exit(2);
    }
  }
  return out;
}

function publishableFiles() {
  const out = execFileSync("git", ["ls-files", "-co", "--exclude-standard", "-z"], { cwd: ROOT, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
  return out.split("\0").filter(Boolean).filter((f) => !SKIP.some((re) => re.test(f)));
}

const allowed = (file, line) => ALLOW.some((a) => a.file === file && a.line.test(line));
const clip = (s) => (s.length > 160 ? `${s.slice(0, 157)}…` : s);

const terms = privateTerms();
const patterns = [...BUILT_IN, ...(terms ?? [])];
const files = publishableFiles();
const hits = [];

for (const file of files) {
  for (const t of terms ?? []) if (t.re.test(file)) hits.push(`${file}: [${t.name}] in the file name`);
  let buf;
  try {
    buf = fs.readFileSync(path.join(ROOT, file));
  } catch {
    continue; // deleted in the working tree: nothing to publish
  }
  if (buf.subarray(0, 8000).includes(0)) continue; // binary
  const lines = buf.toString("utf8").split(/\r?\n/);
  for (const [i, line] of lines.entries()) {
    for (const p of patterns) {
      if (!p.re.test(line) || allowed(file, line)) continue;
      hits.push(`${file}:${i + 1}: [${p.name}] ${clip(line.trim())}`);
    }
  }
}

const scope = terms ? `${terms.length} private terms and ${BUILT_IN.length} built-in patterns` : `${BUILT_IN.length} built-in patterns (no config/private-terms.txt)`;
if (hits.length) {
  console.error(hits.join("\n"));
  console.error(`\ncheck:public FAILED: ${hits.length} ${hits.length === 1 ? "hit" : "hits"} in ${files.length} publishable files (${scope}).`);
  process.exit(1);
}
console.log(`check:public OK: ${files.length} publishable files, ${scope}.`);
