// Review reproduction: GLOSSARY "Pending clean-up": cleared once its schedule was deleted or a list read
// that began after the due time did not show it. A look inspects at most five candidates; the others are
// neither inspected nor counted as unchecked, so the entry is cleared although the list showed its schedule.
import { test } from "node:test";
import assert from "node:assert/strict";
import { ALPHA, BETA, VALID, alphaWith, ready } from "./stage3";

const CLI_MS = 400;

test("a pending clean-up is not cleared while a candidate the list showed was never inspected", async (t) => {
  const { create, cli, time } = await ready(t, { agentSchedules: alphaWith({ cap: 1 }) }, { limits: { cliMs: CLI_MS } });
  // Five schedules Switchboard did not record, with the same name, cadence and target but in Beta's root:
  // left behind by Beta's failed creates of the same request.
  for (let i = 1; i <= 5; i++) {
    cli.add({
      id: `0b00000${i}`,
      name: "Switchboard: Daily build check",
      cadence: "cron:0 9 * * *",
      target: "new-agent:claude/sonnet",
      prompt: VALID.prompt,
      cwd: BETA.rootPath,
      mode: "default",
      createdAt: "2026-12-05T09:00:00.000Z",
    });
  }
  cli.answer("create", { kind: "late" });
  assert.equal((await create()).status, 404);
  const leftBehind = cli.schedules().find((s) => s.cwd === ALPHA.rootPath)?.id;
  assert.ok(leftBehind !== undefined, "Paseo made Alpha's schedule late");

  cli.answer("create", { kind: "paseo" });
  time.advance(CLI_MS + 1000);
  const second = await create({ ...VALID, cron: "0 18 * * *" });
  const alpha = cli.schedules().filter((s) => s.cwd === ALPHA.rootPath).map((s) => s.id);
  assert.ok(!(second.status === 202 && alpha.length > 1), `cap 1 exceeded: status ${second.status}, Paseo holds ${alpha.join(", ")} for Alpha`);
});
