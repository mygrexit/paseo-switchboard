// Notes on pair rules that cannot work, for the settings screen, through the server entry.
// Expected values come from issue #55 ("Settings page notes pair rules that cannot work").
import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { createPlugin } from "../server/plugin";
import { createHost, type Host } from "./harness";

const ALPHA = "prj_aaaaaaaaaaaaaaaa";
const BETA = "prj_bbbbbbbbbbbbbbbb";
const GONE = "prj_gggggggggggggggg";

function start(t: TestContext, limits: { paseoCallMs?: number } = {}): Host {
  const host = createHost();
  t.after(() => host.restoreConsole());
  const stop = createPlugin(host.server, { env: { PASEO_HOME: host.dir }, limits });
  t.after(() => stop());
  host.projects.set(ALPHA, { projectId: ALPHA, name: "Alpha", rootPath: "/projects/alpha" });
  host.projects.set(BETA, { projectId: BETA, name: "Beta", rootPath: "/projects/beta" });
  host.providers.push(
    {
      provider: "claude",
      label: "Claude",
      models: [
        { id: "opus", label: "Opus", isDefault: true },
        { id: "sonnet", label: "Sonnet" },
      ],
      modes: [{ id: "acceptEdits", label: "Accept edits" }],
    },
    { provider: "off", label: "Switched off", enabled: false, models: [{ id: "m1", label: "M1" }], modes: [] },
  );
  return host;
}

const rule = (over: Record<string, string> = {}) => ({ fromProject: ALPHA, toProject: BETA, provider: "claude", model: "opus", mode: "plan", ...over });

/** The note kinds the RPC returns for each rule, in the order of the settings. */
async function noteKinds(host: Host): Promise<string[][]> {
  const result = await host.rpc("switchboard.pair-notes", {});
  return result.rules.map((r: { notes: Array<{ kind: string }> }) => r.notes.map((n) => n.kind));
}

test("a rule whose projects, provider and model are all offered gets no note", async (t) => {
  const host = start(t);
  await host.setSettings({ pairs: [rule(), rule({ fromProject: BETA, toProject: ALPHA, model: "sonnet", mode: "acceptEdits" })] });
  const result = await host.rpc("switchboard.pair-notes", {});
  assert.deepEqual(result, {
    rules: [
      { rule: rule(), notes: [] },
      { rule: rule({ fromProject: BETA, toProject: ALPHA, model: "sonnet", mode: "acceptEdits" }), notes: [] },
    ],
  });
});

test("a from or to project missing from Paseo's project list gets that note", async (t) => {
  const host = start(t);
  await host.setSettings({ pairs: [rule({ fromProject: GONE }), rule({ toProject: GONE })] });
  assert.deepEqual(await noteKinds(host), [["from-unlisted"], ["to-unlisted"]]);
});

test("a to project Paseo lists with an empty root path gets the root-path note", async (t) => {
  const host = start(t);
  host.projects.set(BETA, { projectId: BETA, name: "Beta", rootPath: "" });
  await host.setSettings({ pairs: [rule(), rule({ fromProject: BETA, toProject: ALPHA })] });
  assert.deepEqual(await noteKinds(host), [["to-no-root"], []]);
});

test("a provider missing from Paseo's snapshot, or present but disabled, gets the provider note", async (t) => {
  const host = start(t);
  await host.setSettings({
    pairs: [rule({ provider: "codex", model: "gpt" }), rule({ fromProject: BETA, toProject: ALPHA, provider: "off", model: "m1" })],
  });
  assert.deepEqual(await noteKinds(host), [["provider-not-offered"], ["provider-not-offered"]]);
});

test("an offered provider without the rule's model gets the model note", async (t) => {
  const host = start(t);
  await host.setSettings({ pairs: [rule({ model: "haiku" })] });
  assert.deepEqual(await noteKinds(host), [["model-not-offered"]]);
});

test("a rule with several causes gets all of their notes, each a fixed text", async (t) => {
  const host = start(t);
  host.projects.set(BETA, { projectId: BETA, name: "Beta", rootPath: "" });
  await host.setSettings({
    pairs: [
      rule({ fromProject: GONE, toProject: "prj_hhhhhhhhhhhhhhhh", provider: "codex", model: "gpt" }),
      rule({ fromProject: GONE, model: "haiku" }),
    ],
  });
  const result = await host.rpc("switchboard.pair-notes", {});
  const kinds = result.rules.map((r: { notes: Array<{ kind: string }> }) => r.notes.map((n) => n.kind));
  assert.deepEqual(kinds, [
    ["from-unlisted", "to-unlisted", "provider-not-offered"],
    ["from-unlisted", "to-no-root", "model-not-offered"],
  ]);
  const texts = new Map<string, string>();
  for (const { notes } of result.rules) {
    for (const note of notes as Array<{ kind: string; text: string }>) {
      assert.ok(note.text.length > 0);
      assert.equal(note.text, texts.get(note.kind) ?? note.text, "one text per kind");
      texts.set(note.kind, note.text);
      for (const value of [GONE, BETA, "Beta", "codex", "gpt", "haiku"]) assert.ok(!note.text.includes(value), `${value} in a note`);
    }
  }
});

for (const call of ["listProjects", "providers"] as const) {
  test(`when Paseo's ${call} call fails or runs over its time limit, the RPC reports that the rules were not checked`, async (t) => {
    const host = start(t, { paseoCallMs: 40 });
    await host.setSettings({ pairs: [rule({ fromProject: GONE })] });
    // A fixed text: never Paseo's own error message.
    const unchecked = (error: Error) => /could not be checked/.test(error.message) && !/list failed|snapshot failed/.test(error.message);
    host.fail[call] = true;
    await assert.rejects(host.rpc("switchboard.pair-notes", {}), unchecked);
    host.fail[call] = false;
    host.hang[call] = true;
    const started = Date.now();
    await assert.rejects(host.rpc("switchboard.pair-notes", {}), unchecked);
    assert.ok(Date.now() - started < 1_000, "settles within the limit");
    host.hang[call] = false;
    assert.deepEqual(await noteKinds(host), [["from-unlisted"]]);
  });
}

test("when the settings cannot be read, the RPC reports that the rules were not checked", async (t) => {
  const host = start(t);
  await host.setSettings({ pairs: [rule({ fromProject: GONE })] });
  host.fail.settingsRead = true;
  await assert.rejects(host.rpc("switchboard.pair-notes", {}), /could not be checked/);
});

test("when the settings document is invalid, the RPC reports that the rules were not checked", async (t) => {
  const host = start(t);
  await host.setSettings({ pairs: "not a list" });
  await assert.rejects(host.rpc("switchboard.pair-notes", {}), /could not be checked/);
});

// The fake host's settings have no write call at all, so the settings stay as stored.
test("checking the rules reads Paseo's lists only: no settings write, no agent created, no text sent", async (t) => {
  const host = start(t);
  const pairs = [rule({ fromProject: GONE, provider: "codex" }), rule()];
  await host.setSettings({ pairs });
  await host.rpc("switchboard.pair-notes", {});
  assert.deepEqual(host.calls.map((c) => c.op).sort(), ["projects.list", "providers.snapshot"]);
  assert.equal(host.agents.size, 0);
  assert.deepEqual(host.notifications, []);
});
