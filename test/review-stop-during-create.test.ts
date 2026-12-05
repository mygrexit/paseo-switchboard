// Review reproduction: a `paseo schedule create` under way when the plugin stops. Paseo's runtime
// sends `shutdown`, then SIGTERM and SIGKILL to the plugin process after 2 s each
// (packages/server/src/server/plugins/runtime.ts); the CLI child is not killed with it and Paseo
// makes the schedule. Here the first instance's create is still waiting when the second instance
// starts on the same data, as after that kill. Since #115 the second instance keeps nothing about
// the create either: Paseo's list shows the schedule with its mark, signed with the same secret, and
// that is what counts (#83, lost intent).
import { test } from "node:test";
import assert from "node:assert/strict";
import { copyFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { createHost } from "./harness";
import { dataDir, waitFor } from "./stage2";
import { ALPHA, VALID, alphaWith, ready } from "./stage3";

test("a create under way when the plugin stops: after the restart the schedule Paseo made still counts toward the cap", async (t) => {
  const over = { agentSchedules: alphaWith({ cap: 1 }) };
  const first = await ready(t, over, { limits: { cliMs: 4000 } });
  // Paseo makes the schedule; the CLI's answer never reaches the plugin.
  first.cli.answer("create", { kind: "created-then", then: "hang" });
  const under = first.create().catch(() => null);
  await waitFor(() => first.cli.schedules().length === 1, "Paseo made the schedule");
  await first.stop();
  first.host.restoreConsole();
  await under;

  const host = createHost();
  mkdirSync(dataDir(host), { recursive: true });
  for (const file of ["secret", "installation-id"]) copyFileSync(join(dataDir(first.host), file), join(dataDir(host), file));
  const again = await ready(t, over, { limits: { cliMs: 4000 }, env: first.env }, host);
  first.cli.answer("create", { kind: "paseo" });
  const second = await again.create({ ...VALID, cron: "0 18 * * *" });
  const alpha = first.cli.schedules().filter((s) => s.cwd === ALPHA.rootPath).map((s) => s.id);
  assert.ok(!(second.status === 202 && alpha.length > 1), `cap 1 exceeded: status ${second.status}, Paseo holds ${alpha.join(", ")} for Alpha`);
});
