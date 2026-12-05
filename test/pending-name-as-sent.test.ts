// What a pending clean-up keeps of a request is what the CLI receives of it. Node passes arguments
// as UTF-8, which has no unpaired surrogate: each one reaches `paseo` as U+FFFD. A name or a prompt
// with one is brought into that form before it is used, so the schedule its create leaves behind is
// the request's (GLOSSARY "Left-behind schedule") and is deleted, not held as differing until the
// expiry. Real HTTP requests and the fake `paseo`, which gets its arguments from a real process start.
import { test } from "node:test";
import assert from "node:assert/strict";
import { VALID, callsOf, creates, markIn, ready } from "./stage3";

test("a left-behind schedule that carries its create's value is deleted, also when Paseo stores its name differently than it was sent", async (t) => {
  const { host, create, cli } = await ready(t, {}, { limits: { cliMs: 400 } });
  cli.answer("create", { kind: "created-then", then: "exit" });
  // The name ends in a lone high surrogate, written as a JSON escape.
  const body = JSON.stringify({ ...VALID, name: "Build check X" }).replace("check X", "check \\ud83d");
  assert.equal((await create(body)).status, 404);
  const mark = markIn(creates(cli)[0]!.argv);
  const left = cli.schedules();
  const line = host.logs.find((l) => l.includes("request from agent agent-1"));
  assert.ok(left.every((s) => !(s.name ?? "").endsWith(` #${mark}`)), `still in Paseo with the create's value: ${JSON.stringify(left.map((s) => s.name))}; log line: ${line?.replace(mark, "<mark>")}`);
  assert.deepEqual(callsOf(cli, "delete").map((c) => c.argv[2]), ["a0000001"]);
});

test("a left-behind schedule whose prompt was sent with an unpaired surrogate is deleted", async (t) => {
  const { host, create, cli } = await ready(t, {}, { limits: { cliMs: 400 } });
  cli.answer("create", { kind: "created-then", then: "exit" });
  // The prompt holds a lone low surrogate between two words, written as a JSON escape.
  const body = JSON.stringify({ ...VALID, prompt: "Check the build X and report." }).replace("build X and", "build \\udc00 and");
  assert.equal((await create(body)).status, 404);
  const line = host.logs.find((l) => l.includes("request from agent agent-1"));
  assert.deepEqual(cli.schedules().filter((s) => s.id === "a0000001"), [], `still in Paseo; log line: ${line}`);
  assert.deepEqual(callsOf(cli, "delete").map((c) => c.argv[2]), ["a0000001"]);
});
