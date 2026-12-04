# Glossary

Terms used in code, tests, issues and logs. Use them as defined here.

## Stage 1: scheduled runs

- **Run**: an agent created by a Paseo schedule. Paseo labels it `paseo.schedule-id` (and
  `paseo.schedule-run`).
- **Enabled schedule**: a schedule whose ID is in the settings list `schedules`. Only runs of enabled
  schedules are ever touched. An empty or blank ID enables nothing.
- **First answer**: the last assistant text message of a run's first turn.
- **Silent**: the first non-empty line of the first answer, after trimming whitespace and one trailing
  full stop, compared case-insensitively, is exactly `silent`. Anything else is a **report**.
- **Report line**: the first non-empty line of a report, trimmed. It matches when it is a number from 1
  to 99 followed by zero to three distinct tags from `deadline`, `reply`, `info`, separated by single
  spaces, case-insensitive. A report line that does not match is **generic**.
- **Marker**: the metadata entry `switchboard/handled` on a run agent, with the value
  `{ "outcome": "skipped" | "archived" | "reported", "at": <ISO time> }`. It is written before any
  action and makes every stage-1 action happen at most once per run, also across restarts.
- **Push**: the one notification a report run of a schedule with `push` on sends, keyed
  `switchboard:run:<agentId>` and opening the run's chat. Title and body are built from fixed texts in
  the settings' `pushLanguage` (`en` or `de`), the project name and the parsed report line; never
  retried.
- **Workspace protection**: a silent run's workspace is archived only when no other non-archived agent
  (background agents included) is in it.

## Stage 2 and 3: messages and agent schedules

- **Project**: Paseo's own host-local project, identified by its project ID. Never derived from the cwd
  or folder name (worktrees live elsewhere).
- **Badge**: `HMAC-SHA256(secret, installationId + ":" + agentId)`, hex, handed to each agent as the
  environment variable `SWITCHBOARD_BADGE`.
- **Service token**: the token the shared Infisical service attaches to every request to the plugin.
- **Thread**: one message from project A and up to 5 replies from the agent started for it in project B.
- **Agent schedule**: a schedule created through stage 3. The plugin records its ID with the project
  that owns it.

## Everywhere

- **Fail closed**: unknown or unclear state leads to doing nothing (stage 1) or to a refusal (stage 2).
