# Testing: helpers and gotchas

Tests reach the plugin through `server/plugin` only, and the client through its pure module (the settings page's draft,
the rows and texts of the threads screen and the schedule list) `client/draft` only (`npm run check:rules`). The
helpers below do the setup; read their doc comments for the knobs. This file holds what the code does not say.

The fakes stand in for Paseo 0.18.2. What they copy of it, with sources and what is still to be checked on the
VM, is in `docs/agents/paseo-facts.md`. A fake behaviour that a blocker test relies on names its Paseo source in
its doc comment, and `test/fake-host.test.ts` and `test/fake-paseo.test.ts` pin those behaviours. When you change
such a behaviour, read the source first and update the facts in the same pull request.

## Where to start

- Stage 1: `test/runs.ts` (`start`, or `open`/`close` per generated case), fake host `test/harness.ts`.
- Stage 2: `test/stage2.ts` (`start`, `send`, `addAgent`, `badgeOf`, `waitFor`, `freePort`).
- Stage 3: `ready` in `test/stage3.ts`, which installs the fake `paseo` from `test/fake-paseo.ts`.
- Property tests and models: `propertyOptions()` from `test/property.ts` (`FC_SEED`, `FC_RUNS`); the request
  model is `test/request-model.ts`.

## Gotchas

- **Private folder.** A test that calls `createPlugin` itself passes `env: { PASEO_HOME: host.dir }`; without it
  the plugin writes to the real `~/.paseo`. The helpers above already do this.
- **The sweep.** Every stage-2 `start` ends with a sweep: no secret or message text in logs or bodies, every 404
  body identical, the fake host's violations empty. Only requests sent through `send()` are swept for the values
  they presented; texts under 5 characters and credentials under 8 are skipped, so use longer ones.
- **Stage 1: one `start()` per test.** Each fake host captures the console, and stopping two out of order leaves it
  captured. For a case per generated input, use `open`/`close` from `test/runs.ts` and close before the next open.
- **Stage 1: a change before a write.** `duringRunRecordWrite` from `test/runs.ts` runs it while the run record is
  written. Every write decides the run again: a report run reads agent, settings and timeline twice; a silent
  run that is archived reads them twice and, before its workspace, agent and settings a third time (not the
  timeline: Paseo rebuilds an archived agent's timeline), so count calls accordingly.
- **Rate limit.** A test that sends more than 6 identified requests from one project raises `rateLimitPerHour`.
- **Routes.** `test/listener.test.ts` lists paths that must answer the identity refusal; a new route updates it.
- **GET and DELETE bodies.** Node's client sends them unframed; set `content-length` explicitly.
- **Settings change during a turn.** Wrap the fake Paseo call the turn is in (for example
  `host.paseo.agents.create`) and call `void host.setSettings(...)` inside the wrapper: awaiting it waits for the
  listener to close, which waits for the turn.
- **Holding a request in the queue.** `host.hang.create` or `host.hang.send` with small `limits.paseoCreateMs` /
  `limits.paseoCallMs`; `host.late.send` with `host.releaseSends()` for a send that completes after its limit,
  `host.late.create` with `host.releaseCreates()` for a create (its agent appears only on release).
- **Calls before a write.** Each write of stages 2 and 3 decides its request again (`server/request-decision.ts`).
  A message's create, record write and send: `projects.list`, an `agent.refresh` of the sender, for the record
  and the send one of the new agent, then the settings read. A reply's count and send: an `agent.refresh` of the
  replying agent, one of the origin agent, then the settings read. A schedule create: the settings read, `ls`
  (the cap), `projects.list`, the sender, the settings read again. A `DELETE /schedules/<id>`: `ls`, the
  sender, the settings read. A change made right after `projects.list` answered, or during an `ls`, is
  seen by the reads that follow. A refusal is asserted with `refusedWithoutCli` from `test/stage3.ts`;
  one decided after the `ls` passes the filter `ANY_BUT_LS`, so the `ls` itself is allowed.
- **Decision time.** Each decision reads the plugin's clock once, after its settings read; every rule about
  time but the rate limit is decided on it, so a schedule's runs and the cap are refused only after the `ls`
  (`ANY_BUT_LS`). To move it, advance `time` during a read: the in-process fake's `begin` for an `ls`,
  `duringCreate`, or a wrapped `setMetadata`.
- **Restart in a stage-3 test.** Copy `secret` from `dataDir(first.host)` into the second
  host's data folder before `ready(t, over, { env: first.env }, host2)`, so badges still verify.
- **Schedule names carry a signed mark.** Every create's `--name` ends in
  " #<project ID>.<random>.<expiry>.<signature>" (`MARK_FORM` in `test/stage3.ts`, its groups in that order),
  naming the sender's project and signed with the secret for it. Compare a create's arguments through
  `unmarked(argv)`. A schedule a test adds by hand is an agent schedule only with the name of a create,
  `nameIn(creates(cli)[n].argv)`, and then one of the project that create's mark names, wherever its row
  says it runs; nothing is kept in the private folder. To forge a mark, take a create's name apart with
  `MARK_FORM` and change one part (`lookalikes` in `test/stage3-marks.test.ts`). A create that failed (not one
  that could not start) counts toward the cap until `time.advance` passes two CLI time limits. The fake trims
  a name and a prompt at both ends, as Paseo's CLI does.
- **Stage 1 and agent schedules.** A run of an agent schedule is enabled only when it is placed in the mark's
  project, whatever stage 2 and 3 are: use `addAlphaRun` (or `addRunIn` for another project) from
  `test/stage3.ts`; `addRun` places runs elsewhere.
- **The settings page's agent schedules.** Its list reads the settings and `ls`, its delete `ls` only; neither
  reads Paseo's project list. A project the fake host lists also through an agent's workspace: to have Paseo
  not list it, delete the workspace too (`host.workspaces.delete("ws-agent-1")`).
- **Unpaired surrogates in a schedule request.** The name and the prompt are sent with U+FFFD in place of
  each, so `calls()` shows that form, not the body's. To send one, replace part of the JSON body text with
  the escape after `JSON.stringify`, as the surrogate test in `test/stage3-marks.test.ts` does.
- **Ports.** Every stage-2 test takes a port the system assigned (`freePort()`), the request model a new one per
  run, so no listener of an earlier test or run meets it. No fixed port or range. A restart within a test binds
  the same port again: the plugin's stop resolves only once its listener is closed (`test/listener.test.ts`).
  Another test process can take the port between `freePort()` and the bind; it happens when test runs go on
  at once (#123), and the test's requests then get that process's 404. `listenOnFreePort` (`test/stage2.ts`)
  applies the settings and moves to a new port while the bind fails with EADDRINUSE; the stage-3 `ready`
  uses it. Left open: stage-2 tests that bind through `start` and `setSettings` themselves, and a model run
  while stage 2 is off.
- **Invisible characters.** Write them as code points (`String.fromCodePoint`), not as `\uXXXX` escapes in an
  edit: the file-writing tool can turn escapes into the literal characters.
- **Files of the fake `paseo`.** It rewrites a file only through `put` in `test/fake-paseo.ts` (a temporary file in
  the same folder, renamed over the target), and `calls()` reads only the lines of `calls.jsonl` that ended: a
  read of a half-written file failed a run with "Unexpected end of JSON input" (#147). A new file the fake
  rewrites goes through `put` too.
- **Delays against a time limit.** The plugin keeps its time limits on `Date.now()`, and `setTimeout(n)` can fire
  when `Date.now()` has moved only `n - 1` ms. A test that bounds what is left of a limit by a delay it set waits
  until `Date.now()` has moved on, as `wallClockDelay` in `test/list-delete.test.ts` does (#123).
