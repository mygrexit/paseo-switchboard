# Coding standards

Read during review. Apply every section to every diff; which findings count is in `AGENTS.md` "Review".

## Blockers

Fixed before a release, each with its test:

- An agent reaches more than the rules allow: another sender than itself, a pair that is not enabled, someone
  else's thread, delivery into a running turn or onto an open permission, an agent with more rights than the rule.
- A secret leaves the process.
- The plugin hangs or takes the Paseo daemon down.
- Stage 1 archives anything but a silent, enabled scheduled run.

Everything else is minor and does not hold up a release.

A finding is fixed only when it can realistically happen and then triggers a blocker, or when its fix cheaply makes
a whole class of errors impossible. A constructed edge case without a realistic trigger is recorded as an accepted
decision in `docs/adr/` (and a GLOSSARY sentence where the docs would promise more), not built.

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
  breach is recorded as an accepted decision in `docs/adr/`. A premise about Paseo is a fact in
  `docs/agents/paseo-facts.md` with its source.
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
- **Upstream watch.** Does the diff change what Switchboard uses from Paseo: an API call, hook, RPC, `paseo` CLI
  call or flag, a setting, a field read from Paseo's output, or a security premise (agent tools, permissions,
  archive, notifications, plugin rights)? Then the same diff updates `.claude/skills/upstream-watch/` where it no
  longer covers that use: the surface in `SKILL.md`, and the paths and the `surface` pattern in `collect.sh`.
  Infisical Agent Vault is watched in `mygrexit/paseo-infisical-agent-vault`, not here.

## Classes

A class of the plugin's code gets its line here in the pull request that makes it impossible: by a module, a type
or a `check:rules` rule. A class nothing makes impossible yet stays in its pull request text, as a one-off does,
and a class of the test code goes to `docs/agents/testing.md`. A new line, or a new question above, comes with one
pass over the whole code (all three stages) in the same pull request. Each line gives what goes wrong, what makes
it impossible and what enforces it.

- **Stale decision**: a write acts on reads from before another call; the clock is one of those reads. Impossible
  by: every write is made in `server/writes.ts` and calls its flow's decision in full immediately before its Paseo
  or CLI call; a decision gets the clock, not a time, and decides every rule about time on its decision time, one
  clock read after its last read, which it hands to the write. Enforced by: `check:rules` rule 3, the question
  "Fresh decision", the request model's I1 for stages 2 and 3 (`test/request-model.ts`), and the decision-time
  tests in `test/schedules.test.ts`, `test/stage3-marks.test.ts`, `test/reply.test.ts` and
  `test/message.test.ts`.
- **Recognised by resemblance**: the plugin acts on something because it looks like its own: fields the owner can
  reproduce, or the form of a value. Impossible by: a signed mark in the schedule's name, checked against
  `paseo schedule ls`. Enforced by: the question "Own mark".
- **Lost intent**: a write completes after the answer was lost or the process ended, and nothing records it.
  Impossible by: stage 3 keeps no intent; Paseo's list is the truth, and a create with an unclear outcome counts in
  memory until the list shows it. Every timed Paseo write goes through `timedWrite`, whose type requires its late
  handling: a clean-up when the call completes after its limit, or the reason word why none is needed. Enforced
  by: `check:rules` rule 6: `within(` is called only in `server/reads.ts` and in `timedWrite`. Decided exception:
  `.out-of-scope/message-agent-clean-up.md`.
- **Partial read taken as complete**: a read cut short by a limit is used as if it had seen everything.
  Impossible by: the agent list counts as not read when it does not end. Enforced by: the question "Complete or
  unknown".
- **Round trip**: a value the plugin sent is compared after Paseo stored it in another form (trimmed, or with
  U+FFFD for an unpaired surrogate). Impossible by: the only such comparison is the signed mark at the end of a
  schedule's name. Paseo's trim cannot change the mark (the name starts with "Switchboard" and ends in a hex
  digit), and the name reaches the CLI in the form Node passes on (`asArgument`). Enforced by: the question "Round
  trip", and fakes that normalise as the cited Paseo 0.18.2 sources do (`docs/agents/paseo-facts.md`;
  `test/fake-paseo.test.ts` and `test/fake-host.test.ts`).
- **One command, two success criteria**: call sites of one CLI command count different answers as success.
  Impossible by: one function per CLI command that runs it and decides from its answer whether it succeeded
  (`createSchedule`, `deleteInPaseo`, `readListed`). Enforced by: `check:rules` rule 4: `runPaseo(` is called only
  in `server/writes.ts` and in `readListed`.
- **Error text outside `server/texts.ts`**: a log line or error carries text from an error message or is built
  elsewhere. Impossible by: the plugin has one error class, with a code, in `server/texts.ts`, and every error it
  raises is built by a factory there; a log line carries only an error's code or class name (`failureOf`), and
  details are joined in `detailText`. Enforced by: `check:rules` rule 2: outside `server/texts.ts` no error is
  built or defined, whatever its argument; nowhere a `.message` or `.stack` read or a thrown literal. Not seen: a
  log line passed to `log()` through a variable.
- **Outlives the stop**: the plugin's stop resolves while something the stopped instance began can still take
  effect: a listener bound after the stop, a CLI call that completes after it (see "Lost intent"). Impossible by:
  one stop flag, `stopped` in `createStage2`, set first by its `close` and read by the request handler (every
  decision) and the listener (every move); the listener's shutdown awaits the move under way, which closes what
  it opened once it sees the flag; Paseo disposes its API before the cleanup, so later Paseo calls fail. Enforced
  by: the stop test in `test/listener.test.ts` and "a request under way when the plugin stops makes no write" in
  `test/decided-before-write.test.ts`.
- **Read beside the one reader**: a read of Paseo made apart from the one function for it misses that function's
  checks or its limit. Impossible by: every Paseo read is a function of `server/reads.ts` with its checks and its
  time limit inside. Enforced by: `check:rules` rule 5 and the stage-1 test of an agent Paseo answers for with
  another ID (`test/stage1.test.ts`).
- **Read that rejects where a refusal is due**: a read of Paseo that fails or runs over its limit rejects, and a
  caller without a `try` ends in the catch-all line instead of a refusal with its reason word. Impossible by: no
  read of `server/reads.ts` rejects for a failed or late call; each answers a type with a "not read" case that
  carries the error, so a caller cannot reach the value without handling it. Enforced by: the types, and the
  tests of both instances (`test/message.test.ts`, `test/identity.test.ts`).

## Plugin UI

For every diff that touches `client/` or `index.client.tsx`, in this order:

- **Task first.** The screen lets the owner do the task in few, clear steps, and works as well with touch on a
  phone as with mouse and keyboard on a desktop.
- **Accessible.** Every control has a role and a label, state is never told by colour alone, and text follows the
  owner's size settings.
- **Calm.** The look follows Apple's Human Interface Guidelines: much space, a clear hierarchy, few elements on a
  screen, motion only where it explains a change.
- **Paseo's look only.** Colours and sizes come from the host's theme (`theme.colors`, `theme.fontSize`); controls
  come from `@getpaseo/plugin/client/ui`. No colour, font, size or spacing of the plugin's own, and no component of
  its own where the UI kit has one.
- **Seen before the pull request.** A UI change is checked by screenshot at phone and desktop width before its pull
  request. Where the box cannot render the screen, the pull request says so and names what was not seen.

## README

When a diff changes what the plugin does or how it is set up: do the README's first paragraphs still say which
problem the plugin solves, who it is for and what it does, in words a reader new to Paseo plugins follows?

## Checked by `npm run check:rules`

These need no reviewer: `scripts/check-rules.mjs` lists the rules and enforces them in CI.
