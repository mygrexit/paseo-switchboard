# Switchboard for Paseo

> Community plugin, not affiliated with or endorsed by Paseo.
>
> **Note:** Built carefully with the help of AI coding agents, but without an independent review or security
> audit. Read the code before you rely on it, above all before you turn on stages 2 and 3, which open a
> network listener and let agents act across projects.

Switchboard is a [Paseo](https://github.com/getpaseo/paseo) plugin that connects your agents when your projects
run isolated from each other: an agent can ask another project for help and set up a recurring check in its own
project, under rules you set. It also tidies up after your scheduled agents, and that part works on any Paseo
install. Stage 1 (scheduled runs) is on by default; stages 2 and 3 stay off until you turn them on.

## Why

**Separate projects close the agents' tool channel.** If each project runs in its own container (for example
rootless Podman) or as its own user, so that one project's agent cannot reach another's files and credentials,
you will want Paseo's tool channel for agents closed: it uses one token for all agents and knows no project
boundaries. Close it with `"daemon": { "tools": { "enabled": false } }` in Paseo's `config.json` (from Paseo 0.19
on it is open by default). Then an agent can neither message another project nor schedule a check for itself
(watch a deadline, poll a mailbox), and you become the relay. Stages 2 and 3 give exactly those two things back,
only between projects you allowed and within limits you set, without reopening the channel.

**Scheduled runs pile up.** This holds with or without isolation. A Paseo schedule starts a new agent for every
run, and most runs have nothing to say. Paseo archives either every run of a schedule, so you miss the one that
mattered, or none, so each run leaves an open agent and workspace for you to archive by hand. Its "agent
finished" notification is likewise on for every run or for none. Stage 1 archives a quiet run on its own, with
its workspace. A run with something to say stays open and sends one short push to your phone that says what kind
of report it is. It needs nothing besides Paseo.

**Example.** An hourly schedule checks a mailbox. Most hours it answers `silent`: Switchboard archives the run,
and your agent list stays empty. One hour it finds a reply with a deadline and answers `1 deadline`: the run
stays open and you get a push titled with the project's name, reading "1 new suggestion · Deadline". Tapping it
opens that run.

## What you need

| Stage | Needs | Worth it when |
| --- | --- | --- |
| 1. Tidy up scheduled runs | Paseo 0.18.2 or later, nothing else: no network listener, no extra service, no container setup | you run Paseo schedules for status reports, monitors or digests |
| 2. Messages between projects | in addition [Infisical Agent Vault](https://infisical.com/docs/documentation/platform/agent-vault/overview) as the only way to the listener, and a protected network path from its proxy to the plugin's listener: on the same host or inside an encrypted tunnel, because the listener speaks plain HTTP ([details](docs/stage-2.md#the-path-to-the-listener)) | your projects run apart (separate containers or users) |
| 3. Schedules created by agents | as stage 2, with stage 2 on | as stage 2 |

Stage 2 tells the agents of projects with a pair rule how to use it ([details](docs/stage-2.md#what-agents-are-told));
for Codex agents there this needs Codex 0.121.0 or later.

If your agents share one user and Paseo's agent tools are open to them, those tools already cover much of what
stages 2 and 3 do; stage 1 is useful either way. Plugin id `switchboard`, npm package `paseo-switchboard`.

## Set up

1. Install the plugin in Paseo.
2. Open **Settings → Switchboard**. Under **Schedules** it lists every schedule Paseo has, by name and project,
   with its rhythm in words, its last run and what came of it (report, nothing new, running, error), and its next
   run. Switch on **Switchboard tidies up** for the schedules to handle. An enabled schedule that Paseo no longer
   lists appears below the list with **Remove**.
3. Turn **Archive on finish** off for those schedules in Paseo. Otherwise Paseo archives each run itself and
   Switchboard leaves it alone.
4. Push is on for each enabled schedule; switch it off per schedule on the same page. The language of push texts
   (English or German) is set there too. The page's own texts follow the Paseo app's language (English for now).

![Settings page: status of each stage, enabled schedules](assets/screenshot-settings.png)
![Settings page: stages 2 and 3, one row per project](assets/screenshot-projects.png)

Paseo keeps one source per plugin ID: to move Switchboard to another source (for example from a local checkout to
the npm package), you remove the plugin and install it again, and its settings are lost on the way. Note your
enabled schedules, rules and stage-2 address and port before you do.

## Answer protocol

A scheduled run's first answer that says `silent` means nothing to report, and the run is archived. Anything else
is a report and stays open; a report line `<n> [deadline] [reply] [info]` gets a push that names the count and the
tags. The strict reading, the push texts and what is never touched: [docs/stage-1.md](docs/stage-1.md).

## Stage 2: messages between projects (off by default)

Listener, badge, headers, pairs, `/message` and `/reply`, the threads screen: [docs/stage-2.md](docs/stage-2.md).

## Stage 3: schedules created by agents (off by default)

`/schedules`, the cap, the mark and the project dialog: [docs/stage-3.md](docs/stage-3.md).

## What is stored

The secret and the hash of the service token, in `$PASEO_HOME/plugin-data/switchboard`. The token itself is never
stored, shown or logged, and no prompt is kept.

## Development

```sh
npm ci
npm run typecheck
npm test
npm run build:check
```

## License

MIT
