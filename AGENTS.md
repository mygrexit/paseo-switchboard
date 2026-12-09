# paseo-switchboard

Paseo plugin "Switchboard" (store id `mygrexit/switchboard`): it archives scheduled runs that have nothing to
report, notifies the owner about the others, and (stages 2 and 3, off by default) lets agents in isolated
projects message other projects and schedule checks in their own, under rules the owner sets.

## How work is done here

- Specs, tickets and their implementation go through `/to-spec`, `/to-tickets` and `/implement-spec`, which the
  owner starts. Use these skills as they are.
- Test-first (`tdd`): tests sit at the seams the spec names and confirm the spec; expected values come from the
  spec. Helpers and gotchas: `docs/agents/testing.md`.
- Keep state to a minimum: every request is decidable on its own, with one serial queue per sending project, and
  deliveries into an agent go through Paseo's queue.
- For a bug class, search all three stages for its other instances. Whether it gets a line in
  `CODING_STANDARDS.md` "Classes" follows the rule at the top of that section.
- Exception to the global rule "one pull request per topic, never stacked": tickets the owner asks for as a chain
  build on each other, because each link needs the previous link's code and the chain's tip stands in for the
  integration branch. Steps, pull request texts and handoff entries: `docs/agents/chains.md`.

## Review

- Every review applies all of `CODING_STANDARDS.md`: blockers, questions, and a finding counts only with a test
  that fails on the current code (without one it becomes an issue at most). A round without blockers ends the
  review.
- A diff of up to about 30 lines is reviewed by reading it, without review subagents.

## Done

`npm run typecheck`, `npm run check:rules`, `npm test` and `npm run build:check` are green. A change to what
Switchboard uses from Paseo or Infisical Agent Vault updates the upstream watch (`.claude/skills/upstream-watch/`)
in the same pull request (`CODING_STANDARDS.md` "Upstream watch").

## GitHub

- Exception to the global rule "`gh` works without login": pull requests go through `gh api` as in
  `docs/agents/issue-tracker.md`, because `gh pr …` finds none here.
- Once a pull request is handed over for merging, follow-ups go into a new pull request.
- After a merge, delete the merged branch on `origin` (`git push origin --delete <branch>`) and locally
  (`git branch -d`), plus its worktree. A branch with an open pull request or not merged into `main` stays.
- When a review of a pull request is announced, open it as a draft and mark it ready once the review's result is
  in; until then report it as under review.

## Boundaries

- The plugin runs unsandboxed as the daemon user on the owner's VM. Only a merged, tagged release is installed
  there, by the owner's infrastructure agent.
- Never install a plugin, never touch the Paseo daemon, never try to reach `/mcp/agents`. Tests run against a
  fake Paseo interface; the one real check on the VM is done by the infrastructure agent.
- Tokens, secrets and the values of `AV_*` and `AGENT_VAULT_PROXY` are capabilities: never print, log or copy
  them.
- Releases: `docs/agents/releasing.md`.

## Agent skills

### Issue tracker

Issues and specs live in GitHub Issues of `mygrexit/paseo-switchboard`, reached through the REST API. See
`docs/agents/issue-tracker.md`.

### Triage labels

The five default labels, under their default names. See `docs/agents/triage-labels.md`.

### Domain docs

Single-context: one `GLOSSARY.md` and `docs/adr/` at the repo root. See `docs/agents/domain.md`.
