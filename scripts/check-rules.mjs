// Mechanical rules of CODING_STANDARDS.md, checked on every CI run.
//
// 1. Tests reach the plugin only through its server entry: a file under test/ imports node built-ins,
//    @getpaseo/plugin, fast-check, other files under test/ and ../server/plugin, nothing else of the plugin.
// 2. Every log line and error text is built in server/texts.ts: elsewhere in server/ and shared/, no call of
//    log() and no new …Error/…Refused starts with a string or template literal, and no code reads an error's
//    .message or .stack or writes to the console.

import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

const root = new URL("..", import.meta.url).pathname;
const TEXTS = "server/texts.ts";

function filesIn(dir) {
  return readdirSync(join(root, dir), { recursive: true })
    .filter((name) => /\.tsx?$/.test(name))
    .map((name) => join(dir, name));
}

/** The file's lines with comments blanked, so a rule never fires on prose. */
function codeLines(file) {
  const text = readFileSync(join(root, file), "utf8").replace(/\/\*[\s\S]*?\*\//g, (c) => c.replace(/[^\n]/g, " "));
  return text.split("\n").map((line) => line.replace(/(^|[^:"'`])\/\/.*$/, "$1"));
}

const IMPORT = /(?:\bfrom\s*|\bimport\s*\(?\s*)["']([^"']+)["']/g;
const ALLOWED_IMPORT = (spec) =>
  spec.startsWith("node:") ||
  spec.startsWith("@getpaseo/plugin") ||
  spec === "fast-check" ||
  spec.startsWith("./") ||
  spec === "../server/plugin";

const TEXT_RULES = [
  [/\blog\(\s*["'`]/, "log() with a literal; build the line in server/texts.ts"],
  [/\bnew\s+\w*(?:Error|Refused)\(\s*["'`]/, "error text as a literal; build it in server/texts.ts"],
  [/\.(?:message|stack)\b/, "reads an error's message or stack; only server/texts.ts shortens errors"],
  [/\bconsole\./, "writes to the console; use log() from server/texts.ts"],
];

const failures = [];

for (const file of filesIn("test")) {
  const text = codeLines(file).join("\n");
  for (const [, spec] of text.matchAll(IMPORT)) {
    if (!ALLOWED_IMPORT(spec)) failures.push(`${file}: imports ${spec}; tests reach the plugin through ../server/plugin only`);
  }
}

for (const file of [...filesIn("server"), ...filesIn("shared")]) {
  if (file === TEXTS) continue;
  codeLines(file).forEach((line, index) => {
    for (const [pattern, why] of TEXT_RULES) {
      if (pattern.test(line)) failures.push(`${file}:${index + 1}: ${why}`);
    }
  });
}

if (failures.length > 0) {
  console.error(failures.join("\n"));
  process.exit(1);
}
