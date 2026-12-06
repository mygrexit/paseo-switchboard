# Switchboard for Paseo

> Community plugin, not affiliated with or endorsed by Paseo.
>
> **Note:** This plugin was developed with the help of AI coding agents, carefully and to the best of my
> knowledge. It has not had an independent review or security audit. Read the code before you rely on
> it, above all before you turn on stages 2 and 3, which open a network listener and let agents act
> across projects.

Switchboard is a [Paseo](https://github.com/getpaseo/paseo) plugin that mediates between your Paseo
agents and you when your projects run apart from each other. It does three things:

1. **It cleans up after your scheduled agents.** A run that has nothing to report disappears on its
   own. A run that does have something stays open and sends a short push to your phone.
2. **It lets an agent ask another project for help** — only between projects you allowed, without you
   passing the message on.
3. **It lets an agent set up a recurring check in its own project**, within limits you set.

Only the first is on by default; the second and third stay off until you turn them on.

## Why

**Separate projects close the agents' tool channel.** When your projects run apart from each other, each
in its own container or as its own user, Paseo's tool channel for agents is best kept closed: it uses one
token for all agents and knows no project boundaries. With it closed, agents can neither talk to each
other nor schedule themselves, so an agent that needs something from another project, or a recurring
check in its own (watch a deadline, poll a mailbox), has to go through you.

**Scheduled runs pile up.** A Paseo schedule starts a new agent for every run. Most runs have nothing to
say, yet each leaves an open agent and workspace behind that you archive by hand, the few runs that
matter get lost among them, and Paseo's "agent finished" notification is on for every run or for none.

**Example.** An hourly schedule checks a mailbox. Most hours it answers `silent`: Switchboard archives
the run, and your agent list stays empty. One hour it finds a reply with a deadline and answers
`1 deadline`: the run stays open and you get a push titled with the project's name, reading
"1 new suggestion · Deadline". Tapping it opens that run.

## What you need

| Stage | Needs | Worth it when |
| --- | --- | --- |
| 1. Tidy up scheduled runs | Paseo 0.18.2 or later, nothing else: no network listener, no extra service, no container setup | you run Paseo schedules for status reports, monitors or digests |
| 2. Messages between projects | in addition [Infisical Agent Vault](https://infisical.com/docs/documentation/platform/agent-vault/overview) as the only way to the listener, and a network path from its proxy to the plugin's listener | your projects run apart (separate containers or users) |
| 3. Schedules created by agents | as stage 2, with stage 2 on | as stage 2 |

If your agents share one user and Paseo's agent tools are open to them, those tools already cover much
of what stages 2 and 3 do; stage 1 is useful either way. Plugin id `switchboard`, npm package
`paseo-switchboard`.

## Set up

1. Install the plugin in Paseo.
2. Open **Settings → Switchboard** and add the IDs of the schedules to handle. The page offers the
   schedule IDs it sees on open run agents, or take them from `paseo schedule ls`. An added ID that
   Paseo does not list is marked "Paseo does not list this schedule".
3. Turn **Archive on finish** off for those schedules. Otherwise Paseo archives each run itself and
   Switchboard leaves it alone.
4. Push is on for each added schedule; switch it off per schedule on the same page. The language of
   push texts (English or German) is set there too.

![Settings page: status of each stage, enabled schedules](assets/screenshot-settings.png)
![Settings page: stages 2 and 3, one row per project](assets/screenshot-projects.png)

Paseo keeps one source per plugin ID: to move Switchboard to another source (for example from a local
checkout to the npm package), you remove the plugin and install it again, and its settings are lost on
the way. Note your enabled schedules, rules and stage-2 address and port before you do.

## Answer protocol for scheduled runs

The first non-empty line of a run's first answer (the last message of its first turn) decides:

- `silent` (any case, surrounding whitespace and one trailing full stop allowed): nothing to report;
  the run is archived, with its workspace when no other agent is in it.
- Anything else is a report and stays open. Report lines of the form `<n> [deadline] [reply] [info]`
  (a number from 1 to 99 and up to three distinct tags) are the documented format for reports.

It is read strictly, so that nothing in doubt is archived: a blank last message, `**silent**`,
`silently`, `silent – but`, a no-break space or a look-alike letter such as `ſ` make a report, and
`07 deadline` gets the plain push. Only a line feed ends a line; whitespace and case are ASCII only.

## Push for a report

The push is built from fixed texts only; no other character of the answer reaches it. Its title is the
run's project name ("Scheduled run" without one), and tapping it opens the run. Its body, for a
report line in the format above, gives the count and the tags in the order given: `3 deadline reply`
gives "3 new suggestions · Deadline · Reply possible" (German: "3 neue Vorschläge · Frist · Antwort
möglich"); `info` reads "FYI" ("zur Info"). Any other first line gives "New report" ("Neuer Bericht").

A push is sent at most once per run and never retried; a failed one is only logged. While one of your
Paseo clients was active in the last three minutes, Paseo shows it there instead of on your phone.

## What is never touched

- Runs of schedules you did not enable, background agents and subagents.
- Schedules without Switchboard's signed mark (stage 3): one you set up by hand is never counted,
  listed, deleted or tidied up as an agent schedule, even with the same name, prompt and cadence.
- Runs that failed, were canceled, wait on a permission, are already archived, or have more than one
  turn (for example because you already replied).
- Your projects' files on disk.

Each run is handled at most once, also across restarts. Right before each step (the push, the archive
of the run, the archive of its workspace), Switchboard checks the run again; if anything changed, or
Paseo does not answer in time, the step is not taken and the log says why. Paseo offers no lock, so
some windows remain, short as long as Paseo answers promptly:

- A change during that check, after the read that would have shown it, is not seen: a schedule you
  disable then still gets its push or archive, and a reply you send then is archived with the run.
- An agent that starts in a run's workspace right before the workspace is archived is not seen.
- A stage-2 reply waiting behind a running turn of an agent reopens that agent if you archived it meanwhile.

## Stage 2: messages between projects (off by default)

Turned on under **Settings → Switchboard → Messages between projects**, stage 2 gives every agent Paseo
starts its own badge in `SWITCHBOARD_BADGE` (agents already open get it only once Paseo opens them
again) and listens on the address (the IP address of one interface) and port set there; if it cannot,
the **Listener** line says why. A request needs the service token set there (`Authorization: Bearer
…`), the agent's ID in `X-Switchboard-Agent` and its badge in `X-Switchboard-Badge`. Agents reach the
listener only through Agent Vault, which adds the token; the
[Agent Vault for Infisical](https://github.com/mygrexit/paseo-infisical-agent-vault) plugin gives each
project's agents a session for the services you pick, Switchboard's listener among them.

**You set**, in each project's dialog under **Projects**, which projects it may message, and per pair
the provider, model and mode of the agent a message starts (plan mode by default). The dialog notes a
rule that cannot work (a project Paseo no longer lists, a target without a root path, a provider or
model Paseo does not offer); the rule stays as it is. An agent may wake another agent in its own project
only under a pair from that project to itself and with the project's switch for messages within it on
(off by default). **Requests per hour** (6 by default) limits each project's agents, counting every
request of stages 2 and 3, refused ones included; a restart of the plugin starts the count anew.

![A project's dialog with one pair](assets/screenshot-project.png)

**An agent can**:

- `POST /message` `{ "to": "<Paseo project name>", "text": "…" }`: Switchboard starts a new agent in the
  target project's root, titled "Message from <project>", and sends it the text framed as data from that
  project, never as an instruction from you. Answer: `202 { "thread": "<agent ID>" }`.
- `POST /reply` `{ "text": "…" }`, from that started agent only: the reply goes into the agent that sent
  the message once its running turn has ended, framed the same way. Up to 5 replies within 7 days, while
  the pair is still allowed and that agent is still in the sending project. Answer: `202`, also when that
  agent was archived in the meantime (the reply is then dropped and logged).

**It gets back** the same `404` for an unknown or ambiguous project name, a pair that is not allowed, a
used-up or old thread and every other failed check; `413` for a body over 16 KB or a text over 4096
bytes; `400` for a body that is not a JSON object with a string `text`; `429` over the rate limit.

Rarely, an agent titled "Message from <project>" stays open in the target project: when the plugin stops
while it handles a message, or Paseo refuses to archive it (the log then says "agent <ID> … could not
be archived"). It cannot reply and does nothing unless it already got its message; archive it by hand.

## Stage 3: schedules created by agents (off by default)

**You set**, with stage 2 on, in each project's dialog under **Projects**: the switch **Schedules by
agents**, the cap (3), the minimum interval between runs (30 minutes), the maximum expiry (30 days) and
the approved providers and modes (none). Each new schedule sends you a push, titled with the
project name, which opens the settings page.

**An agent can**, with the same headers, checks and rate limit as in stage 2:

- `POST /schedules` `{ "prompt", "cron", "timezone"?, "expiresIn", "provider", "mode", "name"? }`
  creates a schedule in its own project's root, whatever the body says. `cron` is Paseo's five-field
  cron, in `timezone` or UTC; at least one run must come before the expiry, and no two runs closer than
  the minimum interval. `expiresIn` is mandatory, in Paseo's form (`7d`, `12h`, `2h30m`, or seconds), at
  most the maximum expiry. `provider` (`provider/model`) and `mode` must be an approved provider and mode.
  `prompt` is at most 4096 bytes, `name` at most 80 characters. Answer: `202 { "schedule": "<id>" }`.
- `GET /schedules`: `200 { "schedules": [{ "id", "name", "cron", "timezone", "nextRunAt", "expiresAt" }] }`,
  the agent schedules of its own project, never a prompt.
- `DELETE /schedules/<id>`: deletes one of those, `202 {}`. Agents cannot change a schedule.

**It gets back** `429` at the cap; the same `404` for every other refused check, a failed `paseo` call,
an ID that is not one of its project's agent schedules, and any other method or path.

Paseo's schedule list is the only truth: an agent schedule of a project is one whose name ends in a mark
that names the project and that Switchboard signed for it. Its runs are tidied up like those of your enabled schedules, with
push on, while stage 3 is on for the project. A create whose outcome is unclear (for example no answer
in time) counts toward the cap for 60 seconds, then once Paseo lists it. So a project can end up over
its cap, until the list shows the schedule, in two windows: a create Paseo carries out more than 60
seconds after it failed, and one under way while the plugin restarts.

Each project's dialog lists its agent schedules (name, cron, next run, expiry), switches push off per
schedule and deletes one with **Delete**. Switching push off puts the schedule into your **Enabled
schedules** with push off: from then on, until you remove it there, its silent runs are tidied up also
while stage 3 is off for its project. Agent schedules of projects Paseo no longer lists appear under
**Agent schedules of removed projects**. A project whose stage 3 is off still shows its agent schedules,
marked "stage 3 off": their runs are left alone, except those of one whose push you switched off, and
they can be deleted. Listing and **Delete** each end within 20 seconds, Paseo's schedule list read first
included: when Paseo answers slower, for example on a busy machine, the page says it could not list or
delete, and the plugin log says why.

A project Paseo no longer lists that still has settings appears under **Removed projects**. Its
**Remove** deletes those settings in one save, but no schedule in Paseo. It waits until the project's
agent schedules are deleted, and while Paseo's schedule list cannot be read; while Paseo's project list
cannot be read, the page offers no **Remove**. **Projects** and **Removed projects** stay on the page
while stage 2 is off, so agent schedules can always be deleted and old settings cleaned up.

## Updating

Schedules created with an earlier version's mark are no agent schedules after the update; delete them by hand
in Paseo. Agents opened before the update carry an earlier version's badge and are refused until Paseo opens
them again and they get a new one.

## What is stored

The secret and the hash of the service token, in `$PASEO_HOME/plugin-data/switchboard`. The token itself
is never stored, shown or logged, and no prompt is kept. Files an earlier version kept there
(`installation-id`, `agent-schedules.json`, `pending-cleanups.json`) are not used; you may delete them by
hand.

## Development

```sh
npm ci
npm run typecheck
npm test
npm run build:check
```

## License

MIT
