# Switchboard for Paseo

> Community plugin, not affiliated with or endorsed by Paseo.
>
> **Note:** Built carefully with the help of AI coding agents, but without an independent review or security
> audit. Read the code before you rely on it, above all before you turn on messages between projects and schedules
> set by agents, which open a network listener and let agents act across projects.

Switchboard is a [Paseo](https://github.com/getpaseo/paseo) plugin that connects your agents when your projects
run isolated from each other: an agent can ask another project for help and set up a recurring check in its own
project, under rules you set. It also tidies up after your scheduled agents, and that part works on any Paseo
install. It does three jobs:

- **Tidy up scheduled runs** (on by default): a run with nothing new is archived, a run with news stays open and
  sends you a push.
- **Messages between projects** (off by default): an agent messages an agent in another project and gets replies.
- **Schedules set by agents** (off by default): an agent sets up a schedule for its own project, within your limits.

## Why

**Separate projects close the agents' tool channel.** If each project runs in its own container (for example
rootless Podman) or as its own user, so that one project's agent cannot reach another's files and credentials,
you will want Paseo's tool channel for agents closed: it uses one token for all agents and knows no project
boundaries. Close it with `"daemon": { "tools": { "enabled": false } }` in Paseo's `config.json` (from Paseo 0.19
on it is open by default). Then an agent can neither message another project nor schedule a check for itself
(watch a deadline, poll a mailbox), and you become the relay. Messages between projects and schedules set by agents
give exactly those two things back, only between projects you allowed and within limits you set, without reopening
the channel.

**Scheduled runs pile up.** This holds with or without isolation. A Paseo schedule starts a new agent for every
run, and most runs have nothing to say. Paseo archives either every run of a schedule, so you miss the one that
mattered, or none, so each run leaves an open agent and workspace for you to archive by hand. Its "agent
finished" notification is likewise on for every run or for none. Switchboard archives a quiet run on its own, with
its workspace. A run with something to say stays open and sends one short push to your phone that says what kind
of report it is. It needs nothing besides Paseo.

**Example.** An hourly schedule checks a mailbox, and its prompt ends with "If there is nothing new since the last
run, reply with only the word silent." Most hours it answers `silent`: Switchboard archives the run,
and your agent list stays empty. One hour it finds a reply with a deadline and answers `1 deadline`: the run
stays open and you get a push titled with the project's name, reading "1 new suggestion · Deadline". Tapping it
opens that run.

## What you need

| Job | Needs | Worth it when |
| --- | --- | --- |
| Tidy up scheduled runs | Paseo 0.18.2 or later, nothing else: no network listener, no extra service, no container setup | you run Paseo schedules for status reports, monitors or digests |
| Messages between projects | in addition [Infisical Agent Vault](https://infisical.com/docs/documentation/platform/agent-vault/overview) as the only way to the listener, and a protected network path from its proxy to the plugin's listener: on the same host or inside an encrypted tunnel, because the listener speaks plain HTTP ([details](docs/stage-2.md#the-path-to-the-listener)) | your projects run apart (separate containers or users) |
| Schedules set by agents | as messages between projects, switched on | as messages between projects |

Messages between projects tells the agents of projects with a pair rule how to use it
([details](docs/stage-2.md#what-agents-are-told)); for Codex agents there this needs Codex 0.121.0 or later.

If your agents share one user and Paseo's agent tools are open to them, those tools already cover much of what messages
between projects and schedules set by agents do; tidying up scheduled runs is useful either way. Plugin id
`switchboard`, npm package `paseo-switchboard`.

## Set up

1. Install the plugin in Paseo.
2. Open **Settings → Switchboard**. It has four tabs: **Overview** shows each job's state at a glance (press a tile to
   open its tab), **Schedules**, **Messages** and **Advanced** (optional). Until a schedule's first run after you switch
   it on, the overview says **Waiting** for it. The **Schedules** tab lists every schedule Paseo has, by name and
   project, with its rhythm in words, its last run and what came of it (report, nothing new, running, error, archived
   before Switchboard read it), and its next run. Switch on **Tidy up** for the schedules to handle. An enabled schedule
   that Paseo no longer lists appears below the list with **Remove**.
3. Add a sentence like this to the prompt of each of those schedules (the tab has it with **Copy**): "If there is
   nothing new since the last run, reply with only the word silent." Only an answer that starts with `silent` counts as
   nothing new. When the five newest runs of a schedule all reported, the tab asks whether its prompt has that sentence;
   **Hide question** (the prompt already has it) stops the question until a later run is silent, for 35 days at most.
4. Turn **Archive on finish** off for those schedules in Paseo. Otherwise Paseo archives each run itself, also those
   with news, and you get no push. Switchboard cannot read that setting; you notice it when every run disappears right
   away, and the tab asks about it when Paseo archived a run before Switchboard read it.
5. Push is on for each enabled schedule; switch it off per schedule on the same tab. The language of push texts (English
   or German) is set there too. The settings' own texts follow the Paseo app's language (English for now).

![Settings, Overview tab: one tile per job with its state](assets/screenshot-settings.png)

Paseo's own schedule list, with the schedules the overview above counts:

![Paseo's schedule list with six schedules](assets/screenshot-schedules.png)

The screenshot below still shows the settings before the tabs (now on the **Advanced** tab):

![Settings page: messages between projects, one row per project](assets/screenshot-projects.png)

Paseo keeps one source per plugin ID: to move Switchboard to another source (for example from a local checkout to
the npm package), you remove the plugin and install it again, and its settings are lost on the way. Note your
enabled schedules, rules and the listen address and port before you do.

## Answer protocol

A scheduled run's first answer that says `silent` means nothing to report, and the run is archived. Paseo does not ask
for it: the schedule's prompt has to (see Set up). Anything else is a report and stays open; a report line `<n>
[deadline] [reply] [info]` gets a push that names the count and the tags. The strict reading, the push texts and what is
never touched: [docs/stage-1.md](docs/stage-1.md).

## Messages between projects (off by default)

For projects that run apart. It needs Agent Vault, a protected network path and a service token; once it is switched on,
the **Messages** tab shows a checklist of what is still missing. Listener, badge, headers, pairs, `/message` and
`/reply`, the threads screen: [docs/stage-2.md](docs/stage-2.md).

## Schedules set by agents (off by default)

Needs messages between projects, and is switched on per project. Agents of such a project learn at start how to set up
a schedule, only when you ask, so ask one in your own words. Switching a project off does not stop its schedules;
delete them in its dialog. `/schedules`, the cap, the mark and the project dialog: [docs/stage-3.md](docs/stage-3.md).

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
