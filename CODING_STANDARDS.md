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

## Questions for every diff

- **The spec too.** Do the GLOSSARY definitions the diff relies on allow a blocker? Tests follow the spec and
  confirm it, so a definition that allows a blocker is a finding as code would be.
- **Own mark.** Is everything the plugin reads back from Paseo and acts on as its own (metadata, a thread record,
  a stored entry, a schedule found in a list) recognised by a value the plugin generated and stored before its
  write, compared with the stored value, and bound to its holder and sender? Fields an agent or the owner can
  reproduce, or the value's form, recognise nothing.
- **Check before effect.** Does every check (identity, pair, placement, limits) finish before the first effect
  outside the plugin: an agent created, a prompt sent, a schedule written, a push?
- **Intent first.** Before a write whose lost result would break a rule the plugin enforces (a cap, a clean-up of
  its own), is the intent in the private folder, and is it cleared only when Paseo confirms the outcome? A
  decided exception names its `.out-of-scope` file.
- **Complete or unknown.** Does a read cut short by a limit (pages, candidates, time) count as unknown, so the
  plugin fails closed?
- **Bounds.** Does every limit the owner can set hold at its schema minimum and maximum, and every fixed limit of
  the plugin at its value?
- **Time limit.** Does every call into Paseo or the `paseo` CLI end within a limit, and does a late result stay
  without effect?
- **Fail closed.** When the plugin cannot tell what state it is in, does it refuse rather than act?

## Classes

A class a pull request names gets its line here in that pull request. A new line, or a new question above, comes
with one pass over the whole code (all three stages) in the same pull request. Each line gives the class's
instances, what goes wrong, what makes it impossible ("none yet" if nothing) and what enforces it.

- **Stale decision** (#77, #78, #86, #97): a write acts on reads from before another call. Impossible by: none
  yet; every write in one module, decided right before it, is #104. Enforced by: the question "Check before
  effect" until #104's `check:rules` rule and #105's model invariant replace it.
- **Recognised by resemblance** (#85, #98): the plugin acts on something because it looks like its own: fields
  the owner can reproduce, or the form of a value. Impossible by: the mark, a random value generated and stored
  in the pending clean-up before the create and compared with the stored value (#91). Enforced by: the question
  "Own mark".
- **Lost intent** (#83): a write completes after the answer was lost or the process ended, and nothing records
  it. Impossible by: the pending clean-up, written before the create (#91). Enforced by: the question "Intent
  first". Decided exception: `.out-of-scope/message-agent-clean-up.md`.
- **Partial read taken as complete** (#84): a read cut short by a limit is used as if it had seen everything.
  Impossible by: the look counts candidates beyond its limit as unchecked, and the agent list throws when it
  does not end. Enforced by: the question "Complete or unknown".
- **Round trip** (#82, the unpaired surrogate in #100): a value is compared after Paseo normalised it. Impossible
  by: none yet (#108); today the name and prompt are kept as the CLI receives them and the prompt's MAC is over
  the prompt trimmed. Enforced by: none yet (#108's question "Round trip").
- **One command, two success criteria** (the schedule delete in #100): call sites of one CLI command count
  different answers as success. Impossible by: one function per CLI command (`deleteInPaseo`). Enforced by: none
  yet.
- **Error text outside `server/texts.ts`** (#81, #87): a log line or error carries text from an error message or
  is built elsewhere. Impossible by: none. Enforced by: `check:rules` rule 2, widened in #109.
- **Limit off at its bound** (#80): a limit does not hold at the value the owner sets. Impossible by: none.
  Enforced by: the question "Bounds" and its tests (`test/bounds.test.ts`, the rate-limit tests named there).

## README

When a diff changes what the plugin does or how it is set up: do the README's first paragraphs still say which
problem the plugin solves, who it is for and what it does, in words a reader new to Paseo plugins follows?

## Checked by `npm run check:rules`

These need no reviewer; `scripts/check-rules.mjs` enforces them in CI:

- Tests reach the plugin through `server/plugin` only. The one exception is the settings page's pure draft module
  `client/draft`, which tests may import too; any other client module stays out of reach.
- Log lines and error texts are built in `server/texts.ts`. Elsewhere in `server/` and `shared/`, no call of
  `log()`, of `…Error(...)` or `…Refused(...)` (with or without `new`) or of `super(...)` starts with a string
  or template literal, and no code reads an error's `.message` or `.stack` or writes to the console.
