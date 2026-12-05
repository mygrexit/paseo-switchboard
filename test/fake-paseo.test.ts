// The fake `paseo` executable's behaviours that blocker tests rely on, each against the Paseo 0.18.2
// source its doc comment in `test/fake-paseo.ts` names (facts in `docs/agents/paseo-facts.md`).
import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { installFakePaseo } from "./fake-paseo";

function fake(_t: TestContext) {
  const cli = installFakePaseo(mkdtempSync(join(tmpdir(), "switchboard-fake-paseo-")));
  const run = (...args: string[]) => JSON.parse(execFileSync(join(cli.bin, "paseo"), args, { encoding: "utf8" }));
  return { cli, run };
}

const CREATE = ["schedule", "create", "--cron", "0 9 * * *", "--provider", "claude/sonnet", "--cwd", "/projects/alpha", "--json"];

test("create keeps the name and the prompt trimmed at both ends and otherwise as given; a blank name is none", (t) => {
  const { cli, run } = fake(t);
  const mark = " #0123456789abcdef.1767225600000.0123456789abcdef";
  const name = `Switchboard: ${"x".repeat(133 - 13 - mark.length)}${mark}`;
  assert.equal(name.length, 133);
  const made = run(...CREATE, "--name", ` ${name}\n`, "--", "\n  Check the build.  \t");
  assert.equal(made.name, name);
  run(...CREATE, "--name", "   ", "--", "Second");
  assert.deepEqual(cli.schedules().map((s) => [s.name, s.prompt]), [[name, "Check the build."], [null, "Second"]]);
});

test("ls prints every new-agent schedule in one answer, without the ones that target an existing agent", (t) => {
  const { cli, run } = fake(t);
  for (let n = 0; n < 250; n++) cli.add({ id: `b${String(n).padStart(7, "0")}` });
  cli.add({ id: "c0000001", target: "agent:agent-1" });
  const rows = run("schedule", "ls", "--json") as Array<{ id: string }>;
  assert.equal(rows.length, 250);
  assert.ok(!rows.some((r) => r.id === "c0000001"));
});

test("delete answers { id, status: deleted }, for an unknown ID too", (t) => {
  const { cli, run } = fake(t);
  cli.add({ id: "b0000001" });
  assert.deepEqual(run("schedule", "delete", "b0000001", "--json"), { id: "b0000001", status: "deleted" });
  assert.deepEqual(run("schedule", "delete", "ffffffff", "--json"), { id: "ffffffff", status: "deleted" });
  assert.deepEqual(cli.schedules(), []);
});

test("a create the CLI gave up on lands later: after the next ls has printed", (t) => {
  const { cli, run } = fake(t);
  cli.answer("create", { kind: "late" });
  const gaveUp = spawnSync(join(cli.bin, "paseo"), [...CREATE, "--name", "Late", "--", "Prompt"], { timeout: 500 });
  assert.equal(gaveUp.signal, "SIGTERM");
  assert.deepEqual(run("schedule", "ls", "--json"), []);
  assert.deepEqual(cli.schedules().map((s) => s.name), ["Late"]);
});
