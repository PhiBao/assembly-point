#!/usr/bin/env node
/**
 * Verify local Markdown links and file:line references in README/docs.
 * Checks every Markdown link in README.md (relative paths must exist; #Lnn anchors must be in range)
 * and every `path:line` sponsor-map text form against the linked target.
 */
import fs from "node:fs";
import path from "node:path";

const root = path.resolve(import.meta.dirname, "..");
const files = process.argv.slice(2);
const targets = files.length ? files : ["README.md", "docs/RECHECK.md", "docs/SECURITY.md", "docs/RUNBOOK.md", "docs/EVALUATION.md"];
let checked = 0;
let errors = 0;
const fail = (file, msg) => { errors += 1; console.error(`FAIL ${file}: ${msg}`); };

for (const rel of targets) {
  const full = path.join(root, rel);
  if (!fs.existsSync(full)) { fail(rel, "file missing"); continue; }
  const text = fs.readFileSync(full, "utf8");
  const linkRe = /\[([^\]]+)\]\(([^)\s]+)\)/g;
  let m;
  while ((m = linkRe.exec(text)) !== null) {
    const [, label, href] = m;
    if (/^(https?:|mailto:|#)/.test(href)) continue;
    checked += 1;
    const [p, anchor] = href.split("#");
    const target = path.resolve(root, p);
    if (!fs.existsSync(target)) { fail(rel, `broken link ${href}`); continue; }
    const lineMatch = /^L(\d+)$/.exec(anchor ?? "");
    if (lineMatch) {
      const line = Number(lineMatch[1]);
      if (fs.statSync(target).isDirectory()) { fail(rel, `line anchor on directory ${href}`); continue; }
      const count = fs.readFileSync(target, "utf8").split("\n").length;
      if (line < 1 || line > count) fail(rel, `line ${line} out of range (${count} lines) in ${href}`);
      const labelMatch = /^(.+):(\d+)$/.exec(label);
      if (labelMatch && labelMatch[1] === p && Number(labelMatch[2]) !== line) {
        fail(rel, `label ${label} does not match link target ${href}`);
      }
    }
  }
}
console.log(`checked ${checked} local links across ${targets.length} files; errors=${errors}`);
if (errors) process.exit(1);
