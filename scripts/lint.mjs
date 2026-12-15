#!/usr/bin/env node
// Repo text rules that ESLint does not cover. Run by `pnpm lint`.
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");

// Third-party text kept verbatim.
const VERBATIM = [/^LICENSE$/, /^LICENSES\//, /^CODE_OF_CONDUCT\.md$/, /\/LICENSES\.md$/, /^build\/patches\//, /pnpm-lock\.yaml$/];
// Records of past releases, which name past runtimes.
const HISTORY_DOCS = [/^CHANGELOG\.md$/, /^apps\/website\/blog\//];
const CODE = /\.(c|h|cjs|js|mjs|mts|ts|tsx|sh|ya?ml|env)$|(^|\/)(Dockerfile|Makefile)$/;
const DOC = /\.mdx?$/;
// Branch protection waits forever on a required check that stops reporting.
const REQUIRED_JOBS = ["js", "build-core", "build-core-mt", "tests"];

const DASH = /[\u2013\u2014]/;
const HISTORY_PHRASE = /\b(used to\sbe|was changed\sto|before this\schange)\b/i;
const RUNTIME_VERSION = /\b(Node\.js|Node|Chrome|Chromium|Firefox|Safari|Edge|Deno|Bun) v?\d+/;
const LINK = /\[[^\]]*\]\(([^)\s]+)/g;

const errors = [];
const report = (file, line, msg) => errors.push(`${file}:${line}: ${msg}`);

// Doc lines outside fenced code, with inline code spans removed.
function proseLines(text) {
  const out = [];
  let fence = null;
  text.split("\n").forEach((line, i) => {
    const m = line.match(/^\s*(```|~~~)/);
    if (m) {
      if (!fence) fence = m[1];
      else if (m[1] === fence) fence = null;
      return;
    }
    if (!fence) out.push([i + 1, line.replace(/`[^`]*`/g, "``")]);
  });
  return out;
}

const files = execFileSync("git", ["ls-files", "-z"], { cwd: root, encoding: "utf8" })
  .split("\0")
  .filter((f) => f && existsSync(join(root, f)) && statSync(join(root, f)).isFile());

for (const file of files) {
  const buf = readFileSync(join(root, file));
  if (buf.includes(0)) continue;
  const text = buf.toString("utf8");
  const verbatim = VERBATIM.some((re) => re.test(file));
  const lines = text.split("\n");

  if (!verbatim) {
    lines.forEach((line, i) => {
      if (DASH.test(line)) report(file, i + 1, "en or em dash; use a period, comma or colon");
    });
  }

  if (CODE.test(file)) {
    lines.forEach((line, i) => {
      if (HISTORY_PHRASE.test(line)) report(file, i + 1, "history phrase; describe the current code");
    });
  }

  if (DOC.test(file) && !verbatim) {
    const history = HISTORY_DOCS.some((re) => re.test(file));
    for (const [n, line] of proseLines(text)) {
      if (!history && RUNTIME_VERSION.test(line)) {
        report(file, n, `runtime version "${line.match(RUNTIME_VERSION)[0]}"; say "a current ..." or name the file that sets it`);
      }
      for (const [, target] of line.matchAll(LINK)) {
        if (/^([a-z]+:|#|\/|<)/i.test(target)) continue;
        const path = decodeURIComponent(target.split(/[#?]/)[0]);
        if (path && !existsSync(join(root, dirname(file), path))) {
          report(file, n, `broken link ${target}`);
        }
      }
    }
  }
}

const ci = readFileSync(join(root, ".github/workflows/CI.yml"), "utf8");
for (const job of REQUIRED_JOBS) {
  if (!new RegExp(`^  ${job}:\\s*$`, "m").test(ci)) {
    report(".github/workflows/CI.yml", 1, `required check job "${job}" is missing`);
  }
}

// bind.js is pre-js glue: a top-level function named like a global shadows it
// inside the core.
const bind = readFileSync(join(root, "src/bind/ffmpeg/bind.js"), "utf8");
const bindFns = [...bind.matchAll(/^function (\w+)\(/gm)].map((m) => m[1]);
if (!bindFns.includes("exec")) report("src/bind/ffmpeg/bind.js", 1, "no top-level function exec() found; fix the check");
for (const name of bindFns) {
  if (name in globalThis) report("src/bind/ffmpeg/bind.js", 1, `top-level function "${name}" shadows a global`);
}

if (errors.length) {
  console.error(errors.join("\n"));
  process.exit(1);
}
