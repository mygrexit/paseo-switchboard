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

- **Bound state.** Is every piece of state read back from Paseo (metadata, a thread record, a stored entry) bound
  to its holder and sender, so a copy on another agent or project is rejected?
- **Check before effect.** Does every check (identity, pair, placement, limits) finish before the first effect
  outside the plugin: an agent created, a prompt sent, a schedule written, a push?
- **Time limit.** Does every call into Paseo or the `paseo` CLI end within a limit, and does a late result stay
  without effect?
- **Fail closed.** When the plugin cannot tell what state it is in, does it refuse rather than act?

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
