// The badge: spec #1 "Badge" and "Settings document", ticket #4. `agent.open.before` sets
// SWITCHBOARD_BADGE = HMAC-SHA256 with the secret over `["badge", <agent ID>]` (JSON), hex (GLOSSARY
// "Badge", ticket #132), only while stage 2 is on, and never waits for anything (only the agent instructions
// may, with a pair rule: test/instructions.test.ts).
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createHost } from "./harness";
import { BADGE_VARIABLE, assertNoSecrets, badgeOf, dataDir, openRequest, start, stored, waitFor } from "./stage2";

const ON = { stage2Enabled: true };

/** Waits until the plugin applied the settings it read at start. */
async function badgeAppears(host: ReturnType<typeof createHost>, agentId = "agent-1") {
  await waitFor(async () => (await host.open(openRequest(agentId))).env[BADGE_VARIABLE] !== undefined, "the badge");
}

test("settings: stage 2 is off by default, with no address and no port", (t) => {
  const { host } = start(t);
  const values = host.settingsDefinition().schema.parse({});
  assert.equal(values.stage2Enabled, false);
  assert.equal(values.listenAddress, null);
  assert.equal(values.listenPort, null);
});

test("with stage 2 off, agent.open.before leaves env unchanged", async (t) => {
  const { host } = start(t);
  const request = openRequest("agent-1");
  await new Promise((resolve) => setTimeout(resolve, 20));
  const opened = await host.open(request);
  assert.deepEqual(opened.env, request.env);
  assert.deepEqual(opened, request);
});

test("with stage 2 on, each agent gets HMAC-SHA256(secret, [\"badge\", agentId]) as SWITCHBOARD_BADGE", async (t) => {
  const { host } = start(t, ON);
  await badgeAppears(host);
  const one = await host.open(openRequest("agent-1"));
  const two = await host.open(openRequest("agent-2"));
  assert.equal(one.env[BADGE_VARIABLE], badgeOf(host, "agent-1"));
  assert.equal(two.env[BADGE_VARIABLE], badgeOf(host, "agent-2"));
  assert.notEqual(one.env[BADGE_VARIABLE], two.env[BADGE_VARIABLE]);
});

test("worked example: with the secret 00 01 … 1f, agent-1's badge is the HMAC over [\"badge\",\"agent-1\"]", async (t) => {
  const host = createHost();
  mkdirSync(dataDir(host), { recursive: true, mode: 0o700 });
  writeFileSync(join(dataDir(host), "secret"), Buffer.from(Array.from({ length: 32 }, (_, i) => i)).toString("hex"), { mode: 0o600 });
  start(t, ON, {}, host);
  await badgeAppears(host);
  // Computed outside the plugin: printf '["badge","agent-1"]' | openssl dgst -sha256 -mac HMAC -macopt hexkey:0001…1f
  assert.equal((await host.open(openRequest("agent-1"))).env[BADGE_VARIABLE], "4c550ee62c87e8176e340a16c7eac67f1962a69a5278545402e4a1a25a5f6c10");
});

test("the badge is added to env; the rest of the request stays as it was", async (t) => {
  const { host } = start(t, ON);
  await badgeAppears(host);
  const request = openRequest("agent-1", { env: { PATH: "/usr/bin", OTHER: "x" }, reason: "refresh" });
  const opened = await host.open(request);
  assert.deepEqual(opened, { ...request, env: { PATH: "/usr/bin", OTHER: "x", [BADGE_VARIABLE]: badgeOf(host, "agent-1") } });
});

test("switching stage 2 on and off changes whether agents get a badge, without a restart", async (t) => {
  const { host } = start(t);
  await host.setSettings(ON);
  assert.equal((await host.open(openRequest("agent-1"))).env[BADGE_VARIABLE], badgeOf(host, "agent-1"));
  await host.setSettings({ stage2Enabled: false });
  assert.equal((await host.open(openRequest("agent-1"))).env[BADGE_VARIABLE], undefined);
});

test("an invalid settings document counts as stage 2 off", async (t) => {
  const { host } = start(t, ON);
  await badgeAppears(host);
  await host.setSettings({ stage2Enabled: "yes" });
  assert.equal((await host.open(openRequest("agent-1"))).env[BADGE_VARIABLE], undefined);
});

test("the hook answers without waiting, even while settings reads and Paseo calls never settle", async (t) => {
  const { host } = start(t, ON);
  await badgeAppears(host);
  host.hang.settingsRead = true;
  host.hang.refresh = true;
  const [result] = host.openRaw(openRequest("agent-1"));
  const first = await Promise.race([result, new Promise((resolve) => setImmediate(() => resolve("waited")))]);
  assert.notEqual(first, "waited");
  assert.equal((first as any).env[BADGE_VARIABLE], badgeOf(host, "agent-1"));
});

test("a badge stays the same across a restart", async (t) => {
  const first = start(t, ON);
  await badgeAppears(first.host);
  const before = (await first.host.open(openRequest("agent-1"))).env[BADGE_VARIABLE];
  await first.stop();
  first.host.restoreConsole();
  const { host } = start(t, ON, { env: { PASEO_HOME: first.host.dir } });
  await badgeAppears(host);
  assert.equal((await host.open(openRequest("agent-1"))).env[BADGE_VARIABLE], before);
});

test("with the private folder refused, no agent gets a badge even with stage 2 on", async (t) => {
  const host = createHost();
  mkdirSync(join(host.dir, "plugin-data"), { mode: 0o700 });
  symlinkSync(join(host.dir, "nowhere"), dataDir(host));
  start(t, ON, {}, host);
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal((await host.open(openRequest("agent-1"))).env[BADGE_VARIABLE], undefined);
});

test("no badge or secret appears in the log", async (t) => {
  const { host } = start(t, ON);
  await badgeAppears(host);
  await host.open(openRequest("agent-1"));
  await host.setSettings({ stage2Enabled: false });
  assertNoSecrets(host, [badgeOf(host, "agent-1"), stored(host).secret]);
});
