// The settings read that switches stage 2 (issue #34): it has the plugin's time limit for Paseo
// calls, and a read over it counts as an invalid settings document (fail closed: stage 2 off, no
// badge, listener closed, one log line). The next settings change is applied normally; a late
// result of the abandoned read is ignored. The limit is injected small.
import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import type { Host } from "./harness";
import { BADGE_VARIABLE, freePort, listening, openRequest, start, waitFor } from "./stage2";

const LIMIT_MS = 40;

const on = (port: number) => ({ stage2Enabled: true, listenAddress: "127.0.0.1", listenPort: port });

const badge = async (host: Host): Promise<string | undefined> => (await host.open(openRequest("agent-1"))).env[BADGE_VARIABLE];

/** Starts the plugin with stage 2 on and waits until the badge is handed out and the listener answers. */
async function startOn(t: TestContext, port: number): Promise<Host> {
  const { host } = start(t, on(port), { limits: { paseoCallMs: LIMIT_MS } });
  await waitFor(async () => (await badge(host)) !== undefined, "the badge");
  await waitFor(() => listening(port), "the listener");
  return host;
}

/**
 * Makes the settings read hang, stores a settings change and waits until stage 2 is off: no badge
 * and nothing listening. Returns the settings log lines written meanwhile.
 */
async function changeWhileReadHangs(host: Host, port: number, settings: unknown): Promise<string[]> {
  const from = host.logs.length;
  host.hang.settingsRead = true;
  void host.setSettings(settings);
  await waitFor(async () => (await badge(host)) === undefined, "no badge");
  await waitFor(async () => !(await listening(port)), "the listener to close");
  return host.logs.slice(from).filter((line) => line.includes("settings"));
}

test("a settings read over the time limit switches stage 2 off: no badge, the listener closed, one log line", async (t) => {
  const port = await freePort();
  const host = await startOn(t, port);
  const lines = await changeWhileReadHangs(host, port, on(port));
  assert.equal(lines.length, 1, `one log line, got ${JSON.stringify(lines)}`);
  assert.ok(lines[0]?.includes("stage 2 is off"), lines[0]);
  assert.ok(!/no answer from Paseo|within \d+ ms/.test(lines[0] ?? ""), `error message in the log: ${lines[0]}`);
});

test("after a settings read over the time limit, the next settings change with a working read switches stage 2 back on", async (t) => {
  const port = await freePort();
  const host = await startOn(t, port);
  await changeWhileReadHangs(host, port, on(port));
  host.hang.settingsRead = false;
  const next = await freePort();
  void host.setSettings(on(next));
  await waitFor(() => listening(next), "the listener on the new port");
  assert.notEqual(await badge(host), undefined);
});

test("a settings read that settles late, after the time limit, with stage 2 on does not switch stage 2 back on", async (t) => {
  const port = await freePort();
  const host = await startOn(t, port);
  await changeWhileReadHangs(host, port, on(port));
  host.hang.settingsRead = false;
  host.releaseSettingsReads();
  await new Promise((resolve) => setTimeout(resolve, LIMIT_MS * 3));
  assert.equal(await badge(host), undefined);
  assert.equal(await listening(port), false);
});

test("a settings change stored while a read hangs is applied once that read is abandoned", async (t) => {
  const port = await freePort();
  const host = await startOn(t, port);
  host.hang.settingsRead = true;
  void host.setSettings({ stage2Enabled: false });
  // The read starts within the change's microtasks; only then does the next read work again.
  await new Promise((resolve) => setImmediate(resolve));
  host.hang.settingsRead = false;
  const next = await freePort();
  void host.setSettings(on(next));
  await waitFor(() => listening(next), "the listener on the new port");
  assert.notEqual(await badge(host), undefined);
  assert.equal(await listening(port), false);
});
