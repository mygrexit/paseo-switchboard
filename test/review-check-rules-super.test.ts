// Review reproduction: CODING_STANDARDS "Log lines and error texts are built in server/texts.ts", checked by
// `npm run check:rules`. An Error subclass that passes its text to `super` with a literal is not caught;
// server/agents.ts (IncompleteListError) does exactly that, and its text reaches the log through
// rpcText.failed(seenSchedulesRpc.name, error).
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const SCRIPT = fileURLToPath(new URL("../scripts/check-rules.mjs", import.meta.url).href);

test("an error text passed to super() as a literal outside server/texts.ts is refused", (t) => {
  const root = mkdtempSync(join(tmpdir(), "switchboard-rules-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const files: Record<string, string> = {
    "package.json": "{}",
    "server/plugin.ts": "export const plugin = 1;\n",
    "server/texts.ts": "export const text = 1;\n",
    "server/agents.ts": 'export class IncompleteListError extends Error {\n  constructor() {\n    super("The agent list did not end within the page limit");\n  }\n}\n',
    "shared/settings.ts": "export const settings = 1;\n",
    "test/harness.ts": "export const harness = 1;\n",
  };
  for (const [name, content] of Object.entries(files)) {
    mkdirSync(dirname(join(root, name)), { recursive: true });
    writeFileSync(join(root, name), content);
  }
  const run = spawnSync(process.execPath, [SCRIPT, root], { encoding: "utf8" });
  assert.notEqual(run.status, 0, "check:rules passed an error text built outside server/texts.ts");
});
