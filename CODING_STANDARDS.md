# Coding standards

Read during review. Apply every section to every diff; a finding counts only with a test that fails on the
current code.

## Blockers

Fixed before a release, each with its test:

- An agent reaches more than the rules allow: another sender than itself, a pair that is not enabled, someone
  else's thread, delivery into a running turn or onto an open permission, an agent with more rights than the rule.
- A secret leaves the process.
- The plugin hangs or takes the Paseo daemon down.
- Stage 1 archives anything but a silent, enabled scheduled run.

Everything else is minor and does not hold up a release.

A finding is fixed only when it can realistically happen and then triggers a blocker, or when its fix cheaply makes
a whole class of errors impossible. A constructed edge case without a realistic trigger is recorded as accepted (in
`.out-of-scope/`, or a GLOSSARY sentence where the docs would promise more), not built.

## Questions for every diff

- **The spec too.** Do the GLOSSARY definitions the diff relies on allow a blocker? Tests follow the spec and
  confirm it, so a definition that allows a blocker is a finding as code would be.
- **Own mark.** Is everything the plugin reads back from Paseo and acts on as its own (metadata, a thread record,
  a stored entry, a schedule found in a list) recognised by a value the plugin generated before its write and
  either stored or signed with its secret, checked against the stored value or by its signature, and bound to
  its holder and sender (for a schedule, the signature is over its project)? Fields an agent or the owner can
  reproduce, or the value's form, recognise nothing.
- **Fresh decision.** Is every write (GLOSSARY "Write") decided by reads that begin after the plugin's last other
  call before it, by the same decision function as the flow's first decision, called in full and not a selection
  of its checks? Between those reads and the write lies nothing else. Another call there is a finding, also when
  the README names the window.
- **Named premise.** Does every exception from the fresh decision name the premise it rests on where it is made?
  An exception is a check left out, an earlier read kept, a write without a read, or a late result left alone. A
  premise whose breach can realistically happen and then trigger a blocker gets a test that attacks it. Any other
  breach is recorded as accepted. A premise about Paseo is a fact in `docs/agents/paseo-facts.md` with its source.
- **Complete or unknown.** Does a read cut short by a limit (pages, candidates, time) count as unknown, so the
  plugin fails closed?
- **Bounds.** Does every limit the owner can set hold at its schema minimum and maximum, and every fixed limit of
  the plugin at its value?
- **Time limit.** Does every call into Paseo or the `paseo` CLI end within a limit, and does a late result stay
  without effect? Reads need no reading: each has its limit inside `server/reads.ts`, and `check:rules` rule 5
  keeps them there. A timed Paseo write goes through `timedWrite` in `server/writes.ts`, whose type requires its
  late handling (a clean-up or a reason word); read that the reason holds. The CLI calls are read one by one.
- **Fail closed.** When the plugin cannot tell what state it is in, does it refuse rather than act?
- **Round trip.** When the plugin sends a value to Paseo and later compares it with what Paseo returns, does it
  compare the value in the form Paseo stores it? And does the fake normalise it as the Paseo source cited in
  `docs/agents/paseo-facts.md` does?

## Classes

A class a pull request names gets its line here in that pull request. A new line, or a new question above, comes
with one pass over the whole code (all three stages) in the same pull request. Each line gives the class's
instances, what goes wrong, what makes it impossible ("none yet" if nothing) and what enforces it.

- **Stale decision** (#77, #78, #86, #97, and in #104 a report's push, the workspace archive, a message's thread
  record, a reply's count and `DELETE /schedules/<id>`; in #128 the clock read when the request began: a schedule
  create's minimum-interval window, first run, mark's expiry and count of unclear creates, a reply's thread age
  at its send, and a thread record's `created`): a write acts on reads from before another call; the clock is
  one of those reads. Impossible by: every write is made in `server/writes.ts` and calls its flow's decision in
  full immediately before its Paseo or CLI call (#104); a decision gets the clock, not a time, and decides every
  rule about time on its decision time, one clock read after its last read, which it hands to the write (#128).
  Enforced by: `check:rules` rule 3, the question "Fresh decision", the request model's I1 for stages 2 and 3
  (`test/request-model.ts`, #105), and the decision-time tests in `test/schedules.test.ts`,
  `test/stage3-marks.test.ts`, `test/reply.test.ts` and `test/message.test.ts` (#128).
- **Recognised by resemblance** (#85, #98): the plugin acts on something because it looks like its own: fields
  the owner can reproduce, or the form of a value. Impossible by: a signed mark in the schedule's name, checked
  against `paseo schedule ls` (#115). Enforced by: the question "Own mark".
- **Lost intent** (#83, #112, and in #145 a thread record write over its limit that the discard did not remove):
  a write completes after the answer was lost or the process ended, and nothing records it. Impossible by: stage 3
  keeps no intent; Paseo's list is the truth, and a create with an unclear outcome counts in memory until the list
  shows it (#115). Every timed Paseo write goes through `timedWrite`, whose type requires its late handling: a
  clean-up when the call completes after its limit, or the reason word why none is needed (#145). Enforced by:
  `check:rules` rule 6 (#145): `within(` is called only in `server/reads.ts` and in `timedWrite`. Decided
  exception: `.out-of-scope/message-agent-clean-up.md`.
- **Partial read taken as complete** (#84): a read cut short by a limit is used as if it had seen everything.
  Impossible by: the agent list counts as not read when it does not end (#146); the clean-up look of #84 went
  with #115. Enforced by: the question "Complete or unknown".
- **Round trip** (#82, the unpaired surrogate in #100): a value the plugin sent is compared after Paseo stored it
  in another form (trimmed, or with U+FFFD for an unpaired surrogate). Impossible by: since #115 the only such
  comparison is the signed mark at the end of a schedule's name. Paseo's trim cannot change the mark (the name
  starts with "Switchboard" and ends in a hex digit), and the name reaches the CLI in the form Node passes on
  (`asArgument`, #100). Enforced by: the question "Round trip", and fakes that normalise as the cited Paseo
  0.18.2 sources do (`docs/agents/paseo-facts.md`; `test/fake-paseo.test.ts` and `test/fake-host.test.ts`, #108).
- **One command, two success criteria** (the schedule delete in #100, the schedule create's ID read by its flow
  until #130): call sites of one CLI command count different answers as success. Impossible by: one function per
  CLI command that runs it and decides from its answer whether it succeeded (`createSchedule`, `deleteInPaseo`,
  `readListed`). Enforced by: `check:rules` rule 4 (#130): `runPaseo(` is called only in `server/writes.ts` and
  in `readListed`.
- **Error text outside `server/texts.ts`** (#81, #87, and in #126 the workspace archive's error from Paseo's own
  error string, the listener's from `String(error)`, the store's refusals and the incomplete agent list without a
  code): a log line or error carries text from an error message or is built elsewhere. Impossible by: the plugin
  has one error class, with a code, in `server/texts.ts`, and every error it raises is built by a factory there;
  a log line carries only an error's code or class name (`failureOf`), and details are joined in `detailText`
  (#126). Enforced by: `check:rules` rule 2 (#109, #126): outside `server/texts.ts` no error is built or defined,
  whatever its argument; nowhere a `.message` or `.stack` read or a thrown literal. Not seen: a log line passed
  to `log()` through a variable (a typed line was decided against in #109).
- **Limit off at its bound** (#80): a limit does not hold at the value the owner sets. Impossible by: none.
  Enforced by: the question "Bounds" and its tests (`test/bounds.test.ts`, the rate-limit tests named there).
- **Outlives the stop** (#117, and in #126 three stop flags that could disagree): the plugin's stop resolves while
  something the stopped instance began can still take effect: a listener bound after the stop (#117), a CLI call
  that completes after it (see "Lost intent"). Impossible by: one stop flag, `stopped` in `createStage2`, set
  first by its `close` and read by the request handler (every decision) and the listener (every move) (#126); the
  listener's shutdown awaits the move under way, which closes what it opened once it sees the flag (#117);
  Paseo disposes its API before the cleanup, so later Paseo calls fail. Enforced by: the stop test in
  `test/listener.test.ts` and "a request under way when the plugin stops makes no write" in
  `test/decided-before-write.test.ts`.
- **Read beside the one reader** (#131: stage 1 read its run with its own `refresh()` and took the placement's
  `projectKey` itself, without the exact-ID check of the one agent lookup, so an ID Paseo resolved as a prefix
  of another agent's was acted on as that agent; the time limit was wrapped by hand around every read): a read
  of Paseo made apart from the one function for it misses that function's checks or its limit. Impossible by:
  every Paseo read is a function of `server/reads.ts` with its checks and its time limit inside (#131).
  Enforced by: `check:rules` rule 5 (#131) and the stage-1 test of an agent Paseo answers for with another ID
  (`test/stage1.test.ts`).
- **Read that rejects where a refusal is due** (#146: the route's first settings read in `decideRoute` and
  `decideStage3`, and the sender lookup in `identify`): a read of Paseo that fails or runs over its limit rejects,
  and a caller without a `try` ends in the catch-all line instead of a refusal with its reason word. Impossible
  by: no read of `server/reads.ts` rejects for a failed or late call; each answers a type with a "not read" case
  that carries the error, so a caller cannot reach the value without handling it (#146). Enforced by: the types,
  and the tests of both instances (`test/message.test.ts`, `test/identity.test.ts`).
- **Half-written file read by a test** (#147: the fake `paseo` rewrote its schedule store, plan, counter and
  late-create file in place, and one run failed with "Unexpected end of JSON input"): a test or another call of a
  fake reads a file another process is still writing. Impossible by: every file the fake `paseo` and its host side
  rewrite goes through `put`, a temporary file in the same folder renamed over the target; `calls()` reads only
  the lines of `calls.jsonl` that ended (#147). The plugin's own files are written atomically already (GLOSSARY
  "Private folder"); no other fake writes files. Enforced by: none (no test can make the race happen on purpose).

## README

When a diff changes what the plugin does or how it is set up: do the README's first paragraphs still say which
problem the plugin solves, who it is for and what it does, in words a reader new to Paseo plugins follows?

## Checked by `npm run check:rules`

These need no reviewer; `scripts/check-rules.mjs` enforces them in CI:

- Tests reach the plugin through `server/plugin` only. The one exception is the settings page's pure draft module
  `client/draft`, which tests may import too; any other client module stays out of reach.
- Log lines and errors are built in `server/texts.ts`. Elsewhere in `server/` and `shared/`, no call of `log()`
  starts with a string or template literal; no error is built or defined, whatever its argument: no `new` of a
  name ending in `Error` or `Refused`, no call of such a name, no `extends` of such a name, no `super(`; and no
  code writes to the console. Everywhere in `server/` and `shared/`, `server/texts.ts` included, no code reads an
  error's `.message` or `.stack`, and no `throw` is followed by a string or template literal. A text that
  reaches `log()` through a variable is not seen.
- Every write is made in `server/writes.ts`. Elsewhere in `server/` and `shared/`, no call of `.archive(`,
  `.send(`, `.setMetadata(` or `agents.create(`, and no CLI argument list that names `schedule` then `create` or
  `delete`.
- Each CLI command has one function that decides whether it succeeded. In `server/` and `shared/`, `runPaseo(` is
  called only in `server/writes.ts` and in `readListed` (`server/reads.ts`), the reader of Paseo's schedule
  list.
- Every Paseo read is made in `server/reads.ts`, which gives each its time limit. Elsewhere in `server/` and
  `shared/`, no call of `.refresh(`, `agents.list(`, `projects.list(`, `providers.snapshot(` or `settings.read(`,
  and no `timeline.` access; `server/writes.ts` is no exception. A read through a renamed variable is not seen.
- Every Paseo call gets its time limit in `server/reads.ts` or in `timedWrite` (`server/writes.ts`), which requires a
  write's late handling. Elsewhere in `server/` and `shared/`, `within(` is not called.
