// CODING_STANDARDS.md "Checked by `npm run check:rules`": tests reach the plugin through `server/plugin` only, and
// the settings page through its pure draft module `client/draft` only.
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

/** Runs the script on a tree whose only test file is test/{testFile} with the given import. */
function check(t: { after: (fn: () => void) => void }, spec: string, testFile = "x.test.ts") {
  const root = mkdtempSync(join(tmpdir(), "switchboard-rules-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const files: Record<string, string> = {
    "package.json": JSON.stringify(PACKAGE),
    "server/plugin.ts": "export const plugin = 1;\n",
    "server/texts.ts": "export const text = 1;\n",
    "shared/settings.ts": "export const settings = 1;\n",
    "test/harness.ts": "export const harness = 1;\n",
    [`test/${testFile}`]: `import { x } from ${JSON.stringify(spec)};\n`,
  };
  for (const [name, content] of Object.entries(files)) {
    mkdirSync(dirname(join(root, name)), { recursive: true });
    writeFileSync(join(root, name), content);
  }
  const run = spawnSync(process.execPath, [SCRIPT, root], { encoding: "utf8" });
  return { ok: run.status === 0, stderr: run.stderr };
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
