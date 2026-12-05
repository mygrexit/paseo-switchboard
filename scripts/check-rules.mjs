// Mechanical rules of CODING_STANDARDS.md, checked on every CI run.
// Usage: node scripts/check-rules.mjs [root]; root defaults to the repository root.
//
// 1. Tests reach the plugin through server/plugin only: in a file under test/, a relative import resolves to a
//    file under test/, to server/plugin or to client/draft (the settings page's pure draft module); a bare import is a node: built-in or a package (for @scope/name/sub,
//    @scope/name) listed in package.json dependencies or devDependencies. Anything else is refused.
// 2. Every log line is built in server/texts.ts and every error is built there, and none carries an error's own
//    text: elsewhere in server/ and shared/, no call of log() starts with a string or template literal, on the same
//    line or after a line break; no error is built or defined, whatever its argument: no `new` of a name ending in
//    Error or Refused, no call of such a name, no `extends` of such a name and no super(), which catches an error
//    class of any name; and no code writes to the console. Everywhere in server/ and shared/, server/texts.ts
//    included, no code reads an error's .message or .stack, and no throw is followed by a string or template
//    literal. A text that reaches log() through a variable is not seen.
// 3. Every write is made in server/writes.ts: elsewhere in server/ and shared/, no call of .archive(, .send(,
//    .setMetadata( or agents.create(, and no CLI argument list that names "schedule" then "create" or "delete".
//    Arguments that reach the CLI through a variable are not seen.
// 4. Each CLI command has one function that decides whether it succeeded: runPaseo( is called only in
//    server/writes.ts and in the body of readListed in server/reads.ts, the reader of Paseo's schedule list (from
//    its declaration to the next line that is a closing brace alone). Its definition is not a call.
// 5. Every Paseo read is made in server/reads.ts, which gives each its time limit: elsewhere in server/ and shared/,
//    no call of .refresh(, agents.list(, projects.list(, providers.snapshot( or settings.read(, and no timeline.
//    access. A read through a renamed variable is not seen.
// 6. Every Paseo call gets its time limit in server/reads.ts or in timedWrite in server/writes.ts, whose type requires
//    a write's late handling: elsewhere in server/ and shared/, within( is called only in the body of timedWrite
//    (from its declaration to the next line that is a closing brace alone). Its definition is not a call.

import { readdirSync, readFileSync } from "node:fs";
import { join, posix, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = process.argv[2] ? resolve(process.argv[2]) : fileURLToPath(new URL("..", import.meta.url));
const TEXTS = "server/texts.ts";
const WRITES = "server/writes.ts";
const READS = "server/reads.ts";
/** The one function outside server/writes.ts that runs Paseo's CLI: the schedule list's reader. */
const LIST_READER = { file: READS, declaration: /\bfunction\s+readListed\s*\(/ };
/** The one function outside server/reads.ts that sets a Paseo call's time limit: the timed-write helper. */
const TIMED_WRITE = { file: WRITES, declaration: /\bfunction\s+timedWrite\s*[<(]/ };
/** The only modules outside test/ a test may import: the plugin's server entry and the page's pure draft module. */
const ENTRIES = new Set(["server/plugin", "client/draft"]);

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
const manifest = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
const PACKAGES = new Set([...Object.keys(manifest.dependencies ?? {}), ...Object.keys(manifest.devDependencies ?? {})]);

/** The package a bare import names: @scope/name/sub → @scope/name, name/sub → name. */
const packageOf = (spec) => spec.split("/").slice(0, spec.startsWith("@") ? 2 : 1).join("/");

function allowedImport(file, spec) {
  if (spec.startsWith("./") || spec.startsWith("../")) {
    const target = posix.join(posix.dirname(file), spec);
    return target.startsWith("test/") || ENTRIES.has(target);
  }
  return spec.startsWith("node:") || PACKAGES.has(packageOf(spec));
}

/** Rule 2, server/texts.ts exempt. Matched against the whole file, so a literal on the line after the opening parenthesis counts too. */
const TEXT_RULES = [
  [/\blog\s*\(\s*["'`]/g, "log() with a literal; build the line in server/texts.ts"],
  [/\bnew\s+\w*(?:Error|Refused)\b/g, "builds an error; build it through a factory in server/texts.ts"],
  [/(?<!\bnew\s+)\b\w*(?:Error|Refused)\s*\(/g, "calls an error class; build the error through a factory in server/texts.ts"],
  [/\bextends\s+\w*(?:Error|Refused)\b/g, "defines an error class; define it in server/texts.ts"],
  [/\bsuper\s*\(/g, "super() builds an error of any class; define the class in server/texts.ts"],
  [/\bconsole\./g, "writes to the console; use log() from server/texts.ts"],
];

/** Rule 2, server/texts.ts included. */
const ERROR_RULES = [
  [/\.(?:message|stack)\b/g, "reads an error's message or stack; a text names the failure, not the error's own text"],
  [/\bthrow\s*["'`]/g, "throws a literal; throw an error built in server/texts.ts"],
];

/** Rule 3: the calls that change Paseo or reach the owner. */
const WRITE_RULES = [
  [/\.(?:archive|send|setMetadata)\s*\(/g, "a write (archive, send or metadata); make it in server/writes.ts"],
  [/\bagents\s*\.\s*create\s*\(/g, "an agent create; make it in server/writes.ts"],
  [/["'`]schedule["'`]\s*,\s*["'`](?:create|delete)["'`]/g, "a CLI schedule create or delete; make it in server/writes.ts"],
];

/** Rule 5: the reads of Paseo and of the settings. */
const READ_WHY = "a Paseo read; make it in server/reads.ts, where it gets its time limit";
const READ_RULES = [
  [/\.\s*refresh\s*\(/g, READ_WHY],
  [/\bagents\s*\.\s*list\s*\(/g, READ_WHY],
  [/\bprojects\s*\.\s*list\s*\(/g, READ_WHY],
  [/\bproviders\s*\.\s*snapshot\s*\(/g, READ_WHY],
  [/\btimeline\s*\./g, READ_WHY],
  [/\bsettings\s*\.\s*read\s*\(/g, READ_WHY],
];

/**
 * Rules 4 and 6: a call allowed only in one whole file and in one function's body elsewhere; its definition is not a
 * call.
 */
const CONFINED = [
  {
    call: /(?<!\bfunction\s+)\brunPaseo\s*\(/g,
    file: WRITES,
    body: LIST_READER,
    why: "runs Paseo's CLI; call runPaseo only in server/writes.ts and in readListed, where each command's success is decided",
  },
  {
    call: /(?<!\bfunction\s+)\bwithin\s*\(/g,
    file: READS,
    body: TIMED_WRITE,
    why: "sets a Paseo call's time limit; a read goes in server/reads.ts, a write through timedWrite with its late handling",
  },
];

/** The line numbers of `body`'s function in `lines`, or none when the file has no such function. */
function bodyLines(lines, body) {
  const start = lines.findIndex((line) => body.declaration.test(line));
  if (start === -1) return new Set();
  const end = lines.findIndex((line, i) => i > start && line === "}");
  const last = end === -1 ? start : end;
  return new Set(Array.from({ length: last - start + 1 }, (_, i) => start + i + 1));
}

const failures = [];

/** The line numbers of `pattern`'s matches in `text`. */
const linesOf = (text, pattern) => new Set([...text.matchAll(pattern)].map((match) => text.slice(0, match.index).split("\n").length));

for (const file of filesIn("test")) {
  const text = codeLines(file).join("\n");
  for (const [, spec] of text.matchAll(IMPORT)) {
    if (!allowedImport(file, spec)) failures.push(`${file}: imports ${spec}; tests reach the plugin through ../server/plugin and ../client/draft only`);
  }
}

for (const file of [...filesIn("server"), ...filesIn("shared")]) {
  const text = codeLines(file).join("\n");
  const rules = [
    ...(file === TEXTS ? [] : TEXT_RULES),
    ...ERROR_RULES,
    ...(file === WRITES ? [] : WRITE_RULES),
    ...(file === READS ? [] : READ_RULES),
  ];
  for (const [pattern, why] of rules) {
    for (const line of linesOf(text, pattern)) failures.push(`${file}:${line}: ${why}`);
  }
  for (const { call, file: whole, body, why } of CONFINED) {
    if (file === whole) continue;
    const allowed = file === body.file ? bodyLines(text.split("\n"), body) : new Set();
    for (const line of linesOf(text, call)) if (!allowed.has(line)) failures.push(`${file}:${line}: ${why}`);
  }
}

if (failures.length > 0) {
  console.error(failures.join("\n"));
  process.exit(1);
}
