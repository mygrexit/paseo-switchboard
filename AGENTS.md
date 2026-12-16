# paseo-switchboard

Paseo plugin "Switchboard" (store id `mygrexit/switchboard`): it archives scheduled runs that have nothing to
report, notifies the owner about the others, and (stages 2 and 3, off by default) lets agents in isolated
projects message other projects and schedule checks in their own, under rules the owner sets.

## How work is done here

- Specs, tickets and their implementation go through `/to-spec`, `/to-tickets` and `/implement-spec`, which the
  owner starts. Use them as they are, except that a chain of tickets runs as in `docs/agents/chains.md`.
- Test-first (`tdd`): tests sit at the seams the spec names and confirm the spec; expected values come from the
  spec. Helpers and gotchas: `docs/agents/testing.md`.
- Keep state to a minimum: every request is decidable on its own, with one serial queue per sending project, and
  deliveries into an agent go through Paseo's queue.
- For a bug class, search all three stages for its other instances. Whether it gets a line in
  `CODING_STANDARDS.md` "Classes" follows the rule at the top of that section.
- Exception to the global rule "one pull request per topic, never stacked": tickets the owner asks for as a chain
  build on each other, because each link needs the previous link's code and the chain's tip stands in for the
  integration branch. Steps, pull request texts and handoff entries: `docs/agents/chains.md`.
- What Switchboard and its fakes rely on in Paseo, with sources: `docs/agents/paseo-facts.md`. Read it before you
  change a fake or a premise about Paseo.
- `GLOSSARY.md` is the binding spec: code and tests follow it, and a change of behaviour updates it in the same
  pull request. What each stage does for the owner: `docs/stage-1.md`, `docs/stage-2.md`, `docs/stage-3.md`.

## Review

Every review applies all of `CODING_STANDARDS.md`: its blockers and its questions for every diff. Exceptions to
the global review rule:

- Fix threshold: a finding shown by a test is fixed only as `CODING_STANDARDS.md` "Blockers" says, and a round
  without blockers ends the review. Reason: review rounds kept producing work on
  constructed edge cases that cost more than they protect.
- Standards: until Switchboard moves into the plugin, they stay in `CODING_STANDARDS.md` and not in
  `CONTRIBUTING.md`, because `mattpocock-skills:code-review` reads it as the source of its standards axis.
- A diff of up to about 30 lines is reviewed by reading it, without review subagents: a subagent costs more than
  the diff.

`.out-of-scope/` is kept as it is; nothing new goes there.

## Done

`npm run typecheck`, `npm run check:rules`, `npm test` and `npm run build:check` are green, and the upstream watch
covers what the diff uses from Paseo (`CODING_STANDARDS.md` "Upstream watch", which also says where Agent Vault is
watched).

## Exceptions from the repo conventions

- Gaps against the owner's repo conventions (linter, formatter, a `check` command, a smoke test) are not closed
  here, because Switchboard moves into the plugin.
- `paseo-plugin.json`, `OVERVIEW.md`, `index.client.tsx` and `index.server.ts` stay in the root: Paseo's compiler
  looks for the entries there, and the registry needs `OVERVIEW.md` beside the manifest.
- No `dev` command: a plugin has no dev server; it runs only inside the Paseo daemon.

## Boundaries

- The plugin runs unsandboxed as the daemon user on the owner's VM. Only a merged, tagged release is installed
  there, by the owner's infrastructure agent.
- Never install a plugin, never touch the Paseo daemon, never try to reach `/mcp/agents`. Tests run against a
  fake Paseo interface; the one real check on the VM is done by the infrastructure agent.
- Releases: `docs/agents/releasing.md`.

## Agent skills

### Issue tracker

Specs and tickets are local markdown under `.scratch/` (git-ignored, the repo is public). Pull requests stay on
GitHub. See `docs/agents/issue-tracker.md`.

### Domain docs

Single-context: one `GLOSSARY.md` and `docs/adr/` at the repo root. See `docs/agents/domain.md`.
