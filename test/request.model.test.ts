// The event-sequence model for stages 2 and 3 (issue #46): random sequences of requests, settings
// changes, Paseo and CLI calls that are slow, run over their time limit or fail, owner actions and
// restarts, against the real plugin. The events, the invariants and the model's assumptions are
// described in test/request-model.ts. A failure prints the seed, the path, the events and what
// happened. `FC_SEED` and `FC_RUNS` set seed and runs (test/property.ts); runs repeat exactly when this
// file runs alone (node --import tsx --test test/request.model.test.ts).
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { after, before, test } from "node:test";
import fc from "fast-check";
import { propertyOptions } from "./property";
import { OWNER_AGENTS, TARGET_NAMES, describeEvent, installModelHooks, runModel, type Change, type Faults, type ModelEvent } from "./request-model";

let uninstall: (() => void) | null = null;
before(() => {
  uninstall = installModelHooks();
});
after(() => uninstall?.());

const project = fc.constantFrom("alpha" as const, "beta" as const, "gamma" as const);
/** Mostly the owner's agents, sometimes an agent a message started. */
const sender = fc.oneof({ weight: 3, arbitrary: fc.nat({ max: OWNER_AGENTS.length - 1 }) }, { weight: 1, arbitrary: fc.nat({ max: 7 }) });
/** Half the time the agent the latest message started, so that threads get many replies. */
const holder = fc.oneof(fc.constant(-1), fc.nat({ max: 7 }));
/** Mostly names that exist from the start. */
const target = fc.oneof({ weight: 6, arbitrary: fc.constantFrom("Beta", "Beta", "Gamma", "Alpha") }, { weight: 1, arbitrary: fc.constantFrom(...TARGET_NAMES) });

const changeArb: fc.Arbitrary<Change> = fc.oneof(
  { weight: 4, arbitrary: fc.record({ k: fc.constant("pair" as const), from: project, to: project }) },
  { weight: 2, arbitrary: fc.record({ k: fc.constant("model" as const), from: project, to: project }) },
  { weight: 1, arbitrary: fc.constant({ k: "stage2" as const }) },
  { weight: 1, arbitrary: fc.record({ k: fc.constant("same" as const), project }) },
  { weight: 2, arbitrary: fc.record({ k: fc.constant("stage3" as const), project }) },
  { weight: 2, arbitrary: fc.record({ k: fc.constant("cap" as const), project, cap: fc.integer({ min: 1, max: 3 }) }) },
  { weight: 1, arbitrary: fc.record({ k: fc.constant("approve" as const), project }) },
  { weight: 2, arbitrary: fc.record({ k: fc.constant("rate" as const), limit: fc.constantFrom(1, 2, 1000) }) },
);

const bodyArb = fc.oneof(
  { weight: 8, arbitrary: fc.constant("ok" as const) },
  { weight: 1, arbitrary: fc.constantFrom("bad" as const, "big" as const, "huge" as const) },
);

const eventArb: fc.Arbitrary<ModelEvent> = fc.oneof(
  { weight: 7, arbitrary: fc.record({ t: fc.constant("message" as const), from: sender, to: target, body: bodyArb }) },
  { weight: 7, arbitrary: fc.record({ t: fc.constant("reply" as const), from: holder, body: bodyArb }) },
  {
    weight: 5,
    arbitrary: fc.record({
      t: fc.constant("schedule" as const),
      from: sender,
      providerMode: fc.oneof({ weight: 4, arbitrary: fc.constant("approved" as const) }, { weight: 1, arbitrary: fc.constant("other" as const) }),
      cron: fc.oneof({ weight: 4, arbitrary: fc.constant("daily" as const) }, { weight: 1, arbitrary: fc.constant("tight" as const) }),
      expiry: fc.oneof({ weight: 4, arbitrary: fc.constant("7d" as const) }, { weight: 1, arbitrary: fc.constant("60d" as const) }),
      body: fc.oneof({ weight: 8, arbitrary: fc.constant("ok" as const) }, { weight: 1, arbitrary: fc.constantFrom("bad" as const, "huge" as const) }),
    }),
  },
  { weight: 1, arbitrary: fc.record({ t: fc.constant("list" as const), from: sender }) },
  { weight: 2, arbitrary: fc.record({ t: fc.constant("delete" as const), from: sender, pick: fc.nat({ max: 7 }) }) },
  { weight: 6, arbitrary: fc.record({ t: fc.constant("settings" as const), change: changeArb }) },
  // One Paseo time limit, the create and CLI limit, and eight days (threads and schedules expire).
  { weight: 2, arbitrary: fc.record({ t: fc.constant("time" as const), ms: fc.constantFrom(10_000, 30_000, 30_000, 8 * 24 * 60 * 60 * 1000) }) },
  { weight: 1, arbitrary: fc.record({ t: fc.constant("owner-delete" as const), pick: fc.nat({ max: 7 }) }) },
  { weight: 1, arbitrary: fc.constant({ t: "owner-list" as const }) },
  { weight: 1, arbitrary: fc.record({ t: fc.constant("rename" as const), project: fc.constantFrom("beta" as const, "gamma" as const) }) },
  { weight: 1, arbitrary: fc.record({ t: fc.constant("remove" as const), project: fc.constantFrom("beta" as const, "gamma" as const) }) },
  { weight: 1, arbitrary: fc.record({ t: fc.constant("archive" as const), agent: sender }) },
  {
    weight: 1,
    arbitrary: fc.record({ t: fc.constant("turn" as const), agent: fc.nat({ max: OWNER_AGENTS.length - 1 }), running: fc.boolean(), permission: fc.boolean() }),
  },
  { weight: 1, arbitrary: fc.constant({ t: "restart" as const }) },
);

const faultsArb: fc.Arbitrary<Faults> = fc.record({
  paseo: fc.array(fc.oneof({ weight: 14, arbitrary: fc.constant(false) }, { weight: 1, arbitrary: fc.constant(true) }), { maxLength: 80 }),
  cli: fc.array(
    fc.oneof(
      { weight: 6, arbitrary: fc.constant("paseo" as const) },
      { weight: 1, arbitrary: fc.constantFrom("exit" as const, "made-then-exit" as const) },
    ),
    { maxLength: 30 },
  ),
});

const eventsArb = fc.array(eventArb, { minLength: 1, maxLength: 30, size: "max" });

test("request model: every invariant holds over random event sequences", async (t) => {
  const options = propertyOptions();
  const started = Date.now();
  const digest = createHash("sha256");
  const outcomes = new Map<string, number>();
  await fc.assert(
    fc.asyncProperty(eventsArb, faultsArb, fc.scheduler(), async (events, faults, s) => {
      const world = await runModel(s, events, faults);
      digest.update(world.digest());
      for (const [outcome, n] of world.outcomes) outcomes.set(outcome, (outcomes.get(outcome) ?? 0) + n);
      if (world.violations.length > 0) {
        throw new Error(
          [
            "Violations:",
            ...world.violations.map((v) => `  ${v.inv}: ${v.message}`),
            "Events:",
            ...events.map((e, i) => `  ${i + 1}. ${describeEvent(e)}`),
            `Faults: ${JSON.stringify(faults)}`,
            "What happened:",
            ...world.story.map((line) => `  ${line}`),
          ].join("\n"),
        );
      }
    }),
    options,
  );
  t.diagnostic(`seed ${options.seed}, ${options.numRuns} runs, ${Date.now() - started} ms`);
  t.diagnostic(`digest ${digest.digest("hex").slice(0, 16)}`);
  t.diagnostic(`outcomes ${JSON.stringify(Object.fromEntries([...outcomes].sort()))}`);
  assert.ok(outcomes.size > 0);
});
