// CODING_STANDARDS.md "Checked by `npm run check:rules`": tests reach the plugin through `server/plugin` only, and
// the settings page through its pure draft module `client/draft` only; log lines and errors are built in
// `server/texts.ts` only; every write is made in `server/writes.ts`; `runPaseo` runs only there and in `readListed`; every
// Paseo read is made in `server/reads.ts`; `within(` is called only there and in `timedWrite`.
// The script runs as a child process against a fixture tree; a test may not import it (that is the rule).
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const SCRIPT = fileURLToPath(new URL("../scripts/check-rules.mjs", import.meta.url).href);

const PACKAGE = {
  dependencies: { "some-runtime-lib": "1.0.0" },
  devDependencies: { "some-test-tool": "1.0.0", "@scope/tool": "1.0.0" },
};

type Cleanup = { after: (fn: () => void) => void };

/** Runs the script on a fixture tree: the files every tree has, plus `extra` (path → content). */
function checkTree(t: Cleanup, extra: Record<string, string>) {
  const root = mkdtempSync(join(tmpdir(), "switchboard-rules-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const files: Record<string, string> = {
    "package.json": JSON.stringify(PACKAGE),
    "server/plugin.ts": "export const plugin = 1;\n",
    "server/texts.ts": "export const text = 1;\n",
    "shared/settings.ts": "export const settings = 1;\n",
    "test/harness.ts": "export const harness = 1;\n",
    ...extra,
  };
  for (const [name, content] of Object.entries(files)) {
    mkdirSync(dirname(join(root, name)), { recursive: true });
    writeFileSync(join(root, name), content);
  }
  const run = spawnSync(process.execPath, [SCRIPT, root], { encoding: "utf8" });
  return { ok: run.status === 0, stderr: run.stderr };
}

/** Runs the script on a tree whose only test file is test/{testFile} with the given import. */
function check(t: Cleanup, spec: string, testFile = "x.test.ts") {
  return checkTree(t, { [`test/${testFile}`]: `import { x } from ${JSON.stringify(spec)};\n` });
}

for (const spec of ["./harness", "../server/plugin", "node:fs", "some-test-tool", "some-runtime-lib", "@scope/tool/sub/path"]) {
  test(`a test may import ${spec}`, (t) => {
    const result = check(t, spec);
    assert.ok(result.ok, result.stderr);
  });
}

test("a test in a subfolder may import another test file, the plugin's server entry and the draft module", (t) => {
  assert.ok(check(t, "../harness", "sub/x.test.ts").ok);
  assert.ok(check(t, "../../server/plugin", "sub/x.test.ts").ok);
  assert.ok(check(t, "../../client/draft", "sub/x.test.ts").ok);
});

test("a test may import the settings page's draft module", (t) => {
  const result = check(t, "../client/draft");
  assert.ok(result.ok, result.stderr);
});

for (const spec of [
  "../server/texts",
  "../shared/settings",
  "../client/x",
  "../client/settings-screen",
  "../client/draft/../save",
  "../client/draft/x",
  "../client/drafts",
  "./../server/texts",
  "../server/plugin/../texts",
  "not-in-package-json",
  "@scope/other",
  "@other/tool",
  "fs",
  "/etc/x",
]) {
  test(`a test may not import ${spec}`, (t) => {
    const result = check(t, spec);
    assert.equal(result.ok, false);
    assert.match(result.stderr, /test\/x\.test\.ts: imports /);
  });
}

test("an error text passed to Error() without new as a literal outside server/texts.ts is refused", (t) => {
  const result = checkTree(t, { "server/x.ts": 'export function refuse(): never {\n  throw Error("The list is incomplete");\n}\n' });
  assert.equal(result.ok, false);
  assert.match(result.stderr, /server\/x\.ts:2: /);
});

test("an error text on the line after the opening parenthesis is refused, at the line of the call", (t) => {
  const result = checkTree(t, {
    "shared/x.ts": 'export function refuse(): never {\n  throw new Error(\n    "The list is incomplete",\n  );\n}\n',
  });
  assert.equal(result.ok, false);
  assert.match(result.stderr, /shared\/x\.ts:2: /);
});

for (const [what, line] of [
  ["a new error with a literal", 'throw new StoreRefused("no folder");'],
  ["a new error with a template literal", "throw new TypeError(`no folder ${1}`);"],
  ["log() with a literal", 'log("switchboard: started");'],
  ["super() with a literal in an error class", 'export class IncompleteListError extends Error { constructor() { super("The agent list did not end"); } }'],
  ["a read of an error's message", "const text = (error as Error).message;"],
  ["a write to the console", "console.error(error);"],
] as const) {
  test(`outside server/texts.ts, ${what} is refused`, (t) => {
    const result = checkTree(t, { "server/x.ts": `export const x = 1;\n${line}\n` });
    assert.equal(result.ok, false);
    assert.match(result.stderr, /server\/x\.ts:2: /);
  });
}

test("error classes and errors with literal texts in server/texts.ts are allowed", (t) => {
  const result = checkTree(t, {
    "server/texts.ts": [
      'export const text = { incomplete: "The list is incomplete" };',
      "export class Refused extends Error {",
      "  constructor() {",
      '    super("refused");',
      "  }",
      "}",
      'export const refused = () => Error("refused");',
      "export const wrapped = (why: string) => new Refused(why);",
      "",
    ].join("\n"),
  });
  assert.ok(result.ok, result.stderr);
});

// Rule 2 widened (issue #126): outside server/texts.ts no error is built at all, whatever its argument.
test("error texts from server/texts.ts, built into an error elsewhere, are refused at each line", (t) => {
  const result = checkTree(t, {
    "server/x.ts": [
      'import { text } from "./texts";',
      '// new Error("in a comment")',
      "export class IncompleteListError extends Error {",
      "  constructor() {",
      "    super(text.incomplete);",
      "  }",
      "}",
      "export const again = (error: unknown) => new Error(String(error));",
      "export const plain = () => Error(text.incomplete);",
      "",
    ].join("\n"),
  });
  assert.equal(result.ok, false);
  for (const line of [3, 5, 8, 9]) assert.match(result.stderr, new RegExp(`server/x\\.ts:${line}: `), `line ${line}`);
  assert.doesNotMatch(result.stderr, /server\/x\.ts:2: /, "a comment");
});

for (const [what, line] of [
  ["new of a class whose name ends in Error, with a variable", "throw new Error(reason);"],
  ["new of a class whose name ends in Refused, with a text from server/texts.ts", "throw new StoreRefused(storeText.malformed(path));"],
  ["new of such a class without arguments", "throw new IncompleteListError();"],
  ["new of such a class on the line after new", "throw new\n  TypeError(reason);"],
  ["a call of a name that ends in Error, with a variable", "throw TypeError(reason);"],
  ["a call of a name that ends in Refused, without arguments", "throw storeRefused();"],
  ["extends Error", "export class Refused extends Error {}"],
  ["super( with a variable", "class A extends B { constructor(why: string) { super(why); } }"],
  ["super( without arguments", "class A extends B { constructor() { super(); } }"],
] as const) {
  test(`outside server/texts.ts, ${what} is refused`, (t) => {
    for (const file of ["server/x.ts", "shared/x.ts"]) {
      const result = checkTree(t, { [file]: `export const x = 1;\n${line}\n` });
      assert.equal(result.ok, false, file);
      assert.match(result.stderr, new RegExp(`${file.replace(".", "\\.")}:2: .*server/texts\\.ts`), file);
    }
  });
}

test("outside server/texts.ts, a factory of server/texts.ts, an instanceof check and a type that names an error class are allowed", (t) => {
  const result = checkTree(t, {
    "server/x.ts": [
      'import { requestError } from "./texts";',
      "export const a = () => { throw requestError.noAgentId(); };",
      "export const b = (error: unknown) => error instanceof Error;",
      "export const c = (error: unknown) => (error as NodeJS.ErrnoException).code;",
      "export let d: TypeError | null = null;",
      "export const e = (error: unknown) => errorCode(error);",
      "",
    ].join("\n"),
  });
  assert.ok(result.ok, result.stderr);
});

// Rule 2 widened (issue #109): server/texts.ts is exempt only from the literal and console patterns it needs.
for (const [what, line] of [
  ["a read of an error's message", "const text = (error as Error).message;"],
  ["a read of an error's stack", "const text = (error as Error).stack;"],
] as const) {
  test(`in server/texts.ts too, ${what} is refused`, (t) => {
    const result = checkTree(t, { "server/texts.ts": `export const x = 1;\n${line}\n` });
    assert.equal(result.ok, false);
    assert.match(result.stderr, /server\/texts\.ts:2: /);
    assert.doesNotMatch(result.stderr, /shortens/);
  });
}

for (const [what, line] of [
  ["a string literal", 'throw "The list is incomplete";'],
  ["a string literal in single quotes", "throw 'The list is incomplete';"],
  ["a template literal", "throw `The list is incomplete: ${1}`;"],
] as const) {
  test(`a throw of ${what} is refused, in server/texts.ts too`, (t) => {
    for (const file of ["server/x.ts", "shared/x.ts", "server/texts.ts"]) {
      const result = checkTree(t, { [file]: `export function refuse(): never {\n  ${line}\n}\n` });
      assert.equal(result.ok, false, file);
      assert.match(result.stderr, new RegExp(`${file.replace(".", "\\.")}:2: `), file);
    }
  });
}

test("in server/texts.ts, a literal passed to log() and log()'s write to the console are allowed", (t) => {
  const result = checkTree(t, {
    "server/texts.ts": [
      'export const started = () => log("switchboard: started");',
      "export function log(line: string): void {",
      "  console.log(line);",
      "}",
      "",
    ].join("\n"),
  });
  assert.ok(result.ok, result.stderr);
});

test("a throw of an error built in server/texts.ts, or of a value by name, is allowed", (t) => {
  const result = checkTree(t, {
    "server/x.ts": [
      'import { refused } from "./texts";',
      "export const a = () => { throw refused(); };",
      "export const b = (error: unknown) => { throw error; };",
      "",
    ].join("\n"),
  });
  assert.ok(result.ok, result.stderr);
});

// Rule 3: every write is made in server/writes.ts (issue #104).
for (const [what, line] of [
  ["an agent archive", "await paseo.agents.ref(id).archive();"],
  ["a workspace archive", "await paseo.workspaces.ref(id).archive();"],
  ["a text sent into an agent", 'await agent.send(text, { activeTurnBehavior: "queue" });'],
  ["a push", "await notifications.send({ title, body, key });"],
  ["a metadata write", "await agent.setMetadata({ key: null });"],
  ["an agent create", "await paseo.agents.create({ cwd });"],
  ["a CLI schedule create", 'await runPaseo(["schedule", "create", "--cwd", root], env, limits);'],
  ["a CLI schedule delete, its arguments over two lines", 'await runPaseo([\n  "schedule",\n  "delete", id], env, limits);'],
] as const) {
  test(`outside server/writes.ts, ${what} is refused`, (t) => {
    for (const file of ["server/x.ts", "shared/x.ts", "server/texts.ts"]) {
      const result = checkTree(t, { [file]: `export const x = 1;\n${line}\n` });
      assert.equal(result.ok, false, file);
      // At the line of the call, or for CLI arguments of the line where "schedule" stands.
      assert.match(result.stderr, new RegExp(`${file.replace(".", "\\.")}:${line.includes("\n") ? 3 : 2}: .*server/writes\\.ts`), file);
    }
  });

  test(`in server/writes.ts, ${what} is allowed`, (t) => {
    const result = checkTree(t, { "server/writes.ts": `export const x = 1;\n${line}\n` });
    assert.ok(result.ok, result.stderr);
  });
}

// Since #130 a CLI list is allowed only in readListed (rule 4), and since #131 a Paseo read only in server/reads.ts
// (rule 5), so the list and the refresh sit there.
test("reads stay allowed outside server/writes.ts: the CLI list in readListed, an agent refresh, a comment that names a write", (t) => {
  const result = checkTree(t, {
    "server/reads.ts": [LIST_READER, "await paseo.agents.ref(id).refresh();", "// agent.archive() is made in server/writes.ts", ""].join("\n"),
  });
  assert.ok(result.ok, result.stderr);
});

// Rule 4: each CLI command has one function that decides whether it succeeded (issue #130). `runPaseo(` is called
// only in server/writes.ts and in `readListed` of server/reads.ts, the reader of Paseo's schedule list.
const LIST_READER = [
  'import { runPaseo } from "./cli";',
  "export async function readListed(deps: CliDeps): Promise<Listed> {",
  '  const result = await runPaseo(["schedule", "ls", "--json"], deps.env, deps.limits);',
  "  return result;",
  "}",
  "",
].join("\n");

for (const [what, file, content, line] of [
  ["a CLI list in another module", "server/x.ts", 'await runPaseo(["schedule", "ls", "--json"], env, limits);', 2],
  ["a CLI inspect in another module", "shared/x.ts", 'await runPaseo(["schedule", "inspect", id, "--json"], env, limits);', 2],
  ["a call in server/texts.ts", "server/texts.ts", "await runPaseo(args, env, limits);", 2],
  ["a call with its arguments on the next line", "server/x.ts", "await runPaseo(\n  args, env, limits);", 2],
  ["a call in server/reads.ts outside readListed", "server/reads.ts", `${LIST_READER}export const inspect = () => runPaseo(["schedule", "inspect", id], env, limits);`, 7],
] as const) {
  test(`outside server/writes.ts and readListed, ${what} is refused`, (t) => {
    const result = checkTree(t, { [file]: `export const x = 1;\n${content}\n` });
    assert.equal(result.ok, false);
    assert.match(result.stderr, new RegExp(`${file.replace(".", "\\.")}:${line}: .*runPaseo`));
  });
}

test("runPaseo( in server/writes.ts, in readListed, its definition and its import are allowed", (t) => {
  const result = checkTree(t, {
    "server/writes.ts": 'export const a = () => runPaseo(["schedule", "delete", id, "--json"], env, limits);\n',
    "server/reads.ts": LIST_READER,
    "server/cli.ts": "export function runPaseo(args: readonly string[], env: NodeJS.ProcessEnv, limits: CliLimits): Promise<CliResult> {\n  return run(args);\n}\n",
    "server/x.ts": 'import { runPaseo } from "./cli";\n// runPaseo(args) is called in server/writes.ts\nexport const y = 1;\n',
  });
  assert.ok(result.ok, result.stderr);
});

// Rule 5: every Paseo read is made in server/reads.ts, which gives each its time limit (issue #131).
for (const [what, line] of [
  ["an agent lookup", "const found = await paseo.agents.ref(id).refresh();"],
  ["the agent list", "await paseo.agents.list({ page });"],
  ["the project list", "await paseo.projects.list();"],
  ["the provider snapshot", "await paseo.providers.snapshot();"],
  ["a timeline read", "await paseo.agents.ref(id).timeline.refetch({ limit: 1 });"],
  ["the settings read", "const state = await deps.settings.read();"],
  ["the project list, its call over two lines", "await paseo.projects\n  .list();"],
] as const) {
  test(`outside server/reads.ts, ${what} is refused`, (t) => {
    for (const file of ["server/x.ts", "shared/x.ts", "server/writes.ts", "server/texts.ts"]) {
      const result = checkTree(t, { [file]: `export const x = 1;\n${line}\n` });
      assert.equal(result.ok, false, file);
      assert.match(result.stderr, new RegExp(`${file.replace(".", "\\.")}:2: .*server/reads\\.ts`), file);
    }
  });

  test(`in server/reads.ts, ${what} is allowed`, (t) => {
    const result = checkTree(t, { "server/reads.ts": `export const x = 1;\n${line}\n` });
    assert.ok(result.ok, result.stderr);
  });
}

test("a comment that names a read is allowed anywhere", (t) => {
  const result = checkTree(t, { "server/x.ts": "// agents.list( and settings.read( are made in server/reads.ts\nexport const y = 1;\n" });
  assert.ok(result.ok, result.stderr);
});

// Rule 6: every Paseo call gets its time limit in server/reads.ts or in the timed-write helper of server/writes.ts,
// whose type requires the write's late handling (issue #145).
const TIMED_WRITE = [
  "function timedWrite<T>(call: Promise<T>, ms: number, late: LateHandling<T>): Promise<T> {",
  "  const result = within(call, ms);",
  "  return result;",
  "}",
  "",
].join("\n");

test("within( is refused outside server/reads.ts and the timed-write helper, and allowed in both", (t) => {
  for (const [file, content, line] of [
    ["server/x.ts", "await within(paseo.agents.ref(id).archive(), ms);", 2],
    ["shared/x.ts", "await within(\n  call, ms);", 2],
    ["server/writes.ts", `${TIMED_WRITE}export const late = () => within(agent.archive(), ms);`, 6],
  ] as const) {
    const result = checkTree(t, { [file]: `export const x = 1;\n${content}\n` });
    assert.equal(result.ok, false, file);
    assert.match(result.stderr, new RegExp(`${file.replace(".", "\\.")}:${line}: .*timedWrite`), file);
  }
  const allowed = checkTree(t, {
    "server/writes.ts": TIMED_WRITE,
    "server/reads.ts": "export const read = () => within(paseo.projects.list(), ms);\n",
    "server/within.ts": "export function within<T>(promise: Promise<T>, ms: number): Promise<T> {\n  return promise;\n}\n",
    "server/y.ts": 'import { within } from "./within";\n// within(call, ms) is called in server/writes.ts\nexport const y = 1;\n',
  });
  assert.ok(allowed.ok, allowed.stderr);
});
