// The plugin's private folder: spec #1 "Shape of the plugin" (private folder) and "Badge", ticket #4.
import { test } from "node:test";
import assert from "node:assert/strict";
import { chmodSync, existsSync, lstatSync, mkdirSync, readdirSync, symlinkSync } from "node:fs";
import { join } from "node:path";
import { createHost } from "./harness";
import { dataDir, start, stored } from "./stage2";

const mode = (path: string) => lstatSync(path).mode & 0o777;

test("on first start the plugin creates $PASEO_HOME/plugin-data/switchboard, mode 0700", (t) => {
  const { host } = start(t);
  const dir = dataDir(host);
  assert.ok(lstatSync(dir).isDirectory());
  assert.equal(mode(dir), 0o700);
});

test("the folder holds a 32-byte secret and an installation ID, each 0600", (t) => {
  const { host } = start(t);
  const { secret, installationId } = stored(host);
  assert.equal(Buffer.from(secret, "hex").length, 32);
  assert.match(secret, /^[0-9a-f]{64}$/);
  assert.ok(installationId.trim().length > 0);
  assert.equal(mode(join(dataDir(host), "secret")), 0o600);
  assert.equal(mode(join(dataDir(host), "installation-id")), 0o600);
});

test("files are written atomically: no temporary file is left in the folder", (t) => {
  const { host } = start(t);
  assert.deepEqual(readdirSync(dataDir(host)).sort(), ["installation-id", "secret"]);
});

test("two installations get different secrets and installation IDs", (t) => {
  const a = start(t).host;
  const b = start(t).host;
  assert.notEqual(stored(a).secret, stored(b).secret);
  assert.notEqual(stored(a).installationId, stored(b).installationId);
});

test("a restart keeps the secret and the installation ID", async (t) => {
  const first = start(t);
  const before = stored(first.host);
  await first.stop();
  first.host.restoreConsole();
  // A fresh fake host (a new plugin process), with the same PASEO_HOME as before.
  start(t, {}, { env: { PASEO_HOME: first.host.dir } }, createHost());
  assert.deepEqual(stored(first.host), before);
});

test("an existing folder with wider permissions is narrowed to 0700", (t) => {
  const host = createHost();
  mkdirSync(dataDir(host), { recursive: true, mode: 0o755 });
  chmodSync(dataDir(host), 0o755);
  start(t, {}, {}, host);
  assert.equal(mode(dataDir(host)), 0o700);
});

test("the plugin refuses a symlinked folder and writes nothing through it", (t) => {
  const host = createHost();
  const elsewhere = join(host.dir, "elsewhere");
  mkdirSync(elsewhere, { mode: 0o700 });
  mkdirSync(join(host.dir, "plugin-data"), { mode: 0o700 });
  symlinkSync(elsewhere, dataDir(host));
  start(t, {}, {}, host);
  assert.deepEqual(readdirSync(elsewhere), []);
  assert.ok(host.logs.some((line) => line.includes("private folder")), "the refusal is logged");
});

test("the plugin refuses a folder owned by another user and writes nothing into it", (t) => {
  const host = createHost();
  mkdirSync(dataDir(host), { recursive: true, mode: 0o700 });
  const uid = (process.getuid?.() ?? 1000) + 1;
  start(t, {}, { uid }, host);
  assert.deepEqual(readdirSync(dataDir(host)), []);
  assert.ok(host.logs.some((line) => line.includes("private folder")), "the refusal is logged");
});

test("a refused folder does not stop stage 1: the plugin keeps running", (t) => {
  const host = createHost();
  mkdirSync(join(host.dir, "plugin-data"), { mode: 0o700 });
  symlinkSync(join(host.dir, "nowhere"), dataDir(host));
  start(t, {}, {}, host);
  assert.equal(host.hookCount("agent.turn.after"), 1);
  assert.equal(existsSync(join(host.dir, "nowhere")), false);
});
