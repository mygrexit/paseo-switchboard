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
other nor schedule themselves. An agent in one project that needs something from another project has to
go through you, and an agent that wants a recurring check in its own project (watch a deadline, poll a
mailbox) cannot set up a schedule, because Paseo's schedule tools for agents use that same channel.

**Scheduled runs pile up.** A Paseo schedule starts a new agent for every run. Most runs have nothing to
say, yet each one leaves an open chat and workspace behind that you have to open and archive by hand.
The few runs that do matter get lost among them, and Paseo's own "agent finished" notification is either
on for every run or off for all of them.

## How it works

```mermaid
flowchart LR
  subgraph runs["Scheduled runs (stage 1)"]
    R["Scheduled run"] --> D{"First answer"}
    D -- "silent" --> X["Archived"]
    D -- "report" --> O["Stays open"] --> P["Push to you"]
  end
  subgraph msgs["Between projects (stages 2 and 3)"]
    A["Agent in project A"] -- "request with badge" --> V["Agent Vault<br>adds the service token"]
    V --> S["Switchboard<br>checks badge and rule"]
    S -- "allowed pair" --> B["New chat in project B"]
    B -- "reply" --> V
    S -- "reply into the asking chat" --> A
  end
```

## What you need

| Stage | Needs | Worth it when |
| --- | --- | --- |
| 1. Tidy up scheduled runs | Paseo 0.18.2 or later, nothing else: no network listener, no extra service, no container setup | you run Paseo schedules for status reports, monitors or digests |
| 2. Messages between projects | in addition [Infisical Agent Vault](https://infisical.com/docs/documentation/platform/agent-vault/overview) as the only way to the listener, and a network path from its proxy to the plugin's listener | your projects run apart (separate containers or users) |
| 3. Schedules created by agents | as stage 2, with stage 2 on | as stage 2 |

If your agents share one user and Paseo's agent tools are open to them, those tools already cover much
of what stages 2 and 3 do; stage 1 is useful either way.

Plugin id `switchboard`, npm package `paseo-switchboard`.

## Use cases

- **A personal assistant** works through your mail and tasks every hour on a schedule and only stays in
  your chat list, with a push, when there is something for you to decide.
- **One project asks another**: an agent that needs a fact another project holds sends it a message and
  gets the answer back in its own chat, without you passing it on.
- **An agent watches a deadline**: it sets up a daily check in its own project that expires after the
  deadline and reports only when something changes.

## The three stages in short

1. **Tidy up scheduled runs** (stage 1). For each schedule you enable, Switchboard reads the first
   answer of every run. A run that answers `silent` is archived, with its workspace when no other agent
   is in it. Every other run stays open and, if push is on for its schedule, sends you a short push.
2. **Messages between projects** (stage 2). An agent sends a message to another project by name; if you
   allowed that pair, Switchboard starts a fresh agent there with the message, and that agent can reply
   into the chat that asked. You allow each pair of projects and choose the provider, model and mode of
   the agent it starts (plan mode by default); every message is framed as data from that project, never
   as an instruction from you.
3. **Schedules created by agents** (stage 3, switched per project). An agent can create, list and
   delete schedules for its own project within the limits you set: a cap, a minimum interval, a
   mandatory expiry, approved models and modes, and a push to you for every new schedule.

**Example.** An hourly schedule checks a mailbox. Most hours it answers `silent`: Switchboard archives
the run, and your chat list stays empty. One hour it finds a reply with a deadline and answers
`1 deadline`: the run stays open and you get a push titled with the project's name, reading
"1 new suggestion · Deadline". Tapping it opens that run's chat.

## Set up

1. Install the plugin in Paseo.
2. Open **Settings → Switchboard** and add the IDs of the schedules to handle. The page offers the
   schedule IDs it sees on open run agents, or take them from `paseo schedule ls`. An added ID that
   `paseo schedule ls` does not list is marked "Paseo does not list this schedule".
3. Turn **Archive on finish** off for those schedules. Otherwise Paseo archives each run itself and
   Switchboard leaves it alone.
4. Push is on for each added schedule; switch it off per schedule on the same page. The language of
   push texts (English or German) is set there too.

Paseo keeps one source per plugin ID: to move Switchboard to another source (for example from a
local checkout to the npm package), you remove the plugin and install it again, and its settings are
lost on the way. Note your enabled schedules, rules and stage-2 address and port before you do.

## Answer protocol for scheduled runs

The first non-empty line of a run's first answer decides:

- `silent` (any case, surrounding whitespace and one trailing full stop allowed): nothing to report;
  the run is archived.
- Anything else is a report and stays open. Report lines of the form `<n> [deadline] [reply] [info]`
  (a number from 1 to 99 and up to three distinct tags) are the documented format for reports.

Text that only resembles `silent`, such as `**silent**`, `` `silent` ``, `silently` or `silent – but`,
counts as a report, so nothing with content is archived.

The details, read strictly so that nothing in doubt is archived:

- The first answer is the last message the run writes in its first turn. If that message is blank, the
  run is a report with the plain "New report" push, also when an earlier message said `silent`.
- A line ends at a line feed only; Windows line ends work.
- Whitespace means ASCII space, tab, carriage return, vertical tab and form feed. Any other character,
  even an invisible one such as a no-break space, U+3000 or U+FEFF, makes the answer a report.
- The number has no leading zero: `07 deadline` gets the plain "New report" push.
- "Any case" means the ASCII letters A to Z; look-alikes such as `ſilent` are reports.

## Push for a report

The push is built from fixed texts only; no other character of the answer reaches it. Tapping it opens
the run's chat.

- Title: the run's Paseo project name, or "Scheduled run" when the run has no project.
- Body: for a report line in the format above, the count and the tags in the order given, for example
  `3 deadline reply` gives "3 new suggestions · Deadline · Reply possible" (German: "3 neue Vorschläge
  · Frist · Antwort möglich"); `info` reads "FYI" ("zur Info"). Any other first line, such as `0`,
  `123`, an unknown or repeated tag, free text or Markdown, gives "New report" ("Neuer Bericht").

A push is sent at most once per run and never retried; a rate-limited or failed push is only logged.

Where the notification appears is up to Paseo: while one of your Paseo clients was active in the last
three minutes, it shows up there as an in-app notification instead of a push to your phone.

## What is never touched

- Runs of schedules you did not enable, background agents and subagents.
- Schedules without Switchboard's mark (stage 3): only a schedule whose name ends in a mark Switchboard
  signed for its project is ever counted, listed, deleted or tidied up as an agent schedule. One you set
  up by hand, with the same name, prompt and cadence, is not; neither is one whose mark was copied
  from another project's or changed.
- Runs that failed, were canceled, wait on a permission, are already archived, or have more than one
  turn (for example because you already replied).
- The project folder on disk.

Each run is handled at most once, also across restarts: the plugin marks it with the metadata entry
`switchboard/handled` before it acts.

Right before each step after the mark (the push for a report, the archive of a silent run, the archive
of that run's workspace), Switchboard checks the run once more, in three reads one after the other: the
run itself (waiting on no permission, and not archived unless Switchboard just archived it), the
settings (its schedule still enabled, for a push with push on) and the run's timeline (its only turn
still answers as before). Before the workspace, the timeline is not read again: the run is archived by
then, its timeline cannot change, and Paseo would rebuild it from the provider's history. If a read shows something else than the first look did, or Paseo does not
answer one within 10 seconds, that step is not taken: no push is sent, or the run or its workspace
stays open; the run stays marked, and the log says why.

Paseo offers no lock on an agent or a workspace, so two windows remain, both short as long as Paseo
answers promptly:

- Each check sees each of the three as it was when it read it. Its window lasts from the moment it
  begins to read until the push or archive call, and each read may take up to 10 seconds. A change in
  that window that comes after the read which would have shown it is not seen: a schedule you disable
  while the timeline is read (the push is sent, or the run archived), or a reply you send into the run
  after the timeline was read (the reply is archived with it).
- Before it archives the run's workspace, Switchboard also lists the agents open in it. An agent that
  starts in that workspace between the list and the archive is not seen.

## Stage 2: messages between projects (off by default)

Stage 2 delivers new messages and their replies. Turned on under **Settings → Switchboard → Messages
between projects**, it:

- gives every agent Paseo starts its own badge in the environment variable `SWITCHBOARD_BADGE`;
- listens on the address and port set there (the IP address of one interface; a busy port or a bad
  address leaves it off with a log entry, and the **Listener** line on the same page says why);
- accepts a request only with the service token set on the same page (`Authorization: Bearer …`), the
  agent's ID in `X-Switchboard-Agent` and its badge in `X-Switchboard-Badge`.

Agents reach the listener only through Agent Vault, which adds the service token. The
[Agent Vault for Infisical](https://github.com/mygrexit/paseo-infisical-agent-vault) plugin gives each
project's agents an Agent Vault session for the services you pick per project, so Switchboard's listener
can be one of them. Agents already open when stage 2 is turned on get their badge only once Paseo opens
them again.

`POST /message` with the body `{ "to": "<Paseo project name>", "text": "…" }` (at most 4096 bytes of
text) sends a message to another project, if the owner allowed that pair in the sending project's dialog
under **Projects** on the settings page.
Switchboard starts a new agent in the target project's root, titled "Message from <project>" and
labelled `switchboard.from-project`, with the provider, model and mode of the pair's rule (plan mode by
default). Only once Paseo placed it in the target project and its thread record is written, and while
it is still placed there, does it get the message: a fixed note that the message comes from the other
project and is not an instruction from the owner, with the text between two markers. The answer is
`202 { "thread": "<agent ID>" }`. An unknown or ambiguous project name, a pair that is not allowed and
every failed check get the same `404`. So that a rule that cannot work does not go unnoticed, the dialog notes each reason on the
rule: a project Paseo no longer lists, a target project without a root path, or a provider or model
Paseo does not offer (as in the dialog's form, which offers no target without a root path). The notes
only inform; the rule stays as it is. The receiving project's dialog shows the rule without changing it.

A chat may also wake another chat in its own project, but only in a project whose switch for messages
within the project is on in its dialog (all off by default) and under a pair from that project to
itself, which sets the new agent's provider, model and mode as for any pair. Without the
switch, or without that pair, the answer is the same `404` and no agent is started. Turning the switch
off also stops replies on threads within that project.

`POST /reply` with the body `{ "text": "…" }` lets the agent Switchboard started for a message answer
it. The thread is read from that agent's own thread record, never from the body, so no other agent can
reply on it. A thread takes up to 5 replies within 7 days of the message, as long as the pair is still
allowed. Each reply is counted in the record before it is sent, then goes into the chat that sent the
message with a fixed note naming the replying project and the text between two markers. Paseo queues
it until that chat's running turn has ended and leaves an open permission untouched. The answer is
`202`, also when that chat has been archived in the meantime: the reply is then dropped and logged. A
reply only goes to the sending project: if Paseo now places that chat in another project, or in none,
the reply gets the same `404` as a pair that is no longer allowed. A missing, edited or copied record,
an old or used-up thread and every failed check get the same `404`.

Misuse is refused: a body over 16 KB or a text over 4096 bytes gets `413`, a body that is not a JSON
object with a string `text` gets `400`. Each project's agents may make 6 requests (messages, replies
and the schedule requests of stage 3) within any hour (**Requests per hour** on the same page), refused
ones included; further ones get `429`. The count is kept in memory only, so a restart of the plugin
starts it anew. Requests from one project are handled one at a time. A request whose sending agent was
archived, removed or moved to another project while it waited gets the same `404`: it starts no agent,
writes no thread record, counts no reply, sends no text, and creates or deletes no schedule. Each of
these steps checks the request again right before it, the settings last: what you change in the
settings while a request is handled counts for every step that follows, also a message whose target
project you rename (its agent gets no text and is archived).

In rare cases an agent titled "Message from <project>" stays open in the target project without a
thread record: when the plugin stops while it handles a message, or when Paseo refuses to archive an
agent Switchboard discards (also one created, or sent its message, after the time limit). Apart from
a stop, the log says "agent <ID> … could not be archived". Such an agent cannot reply, and it does
nothing unless it already got its message. Switchboard does not look for these agents; archive them by
hand.

## Stage 3: schedules created by agents (off by default)

With stage 2 on, a project's agents may create schedules for their own project once its switch
**Schedules by agents** is on in its dialog under **Projects**. There the owner also sets, per project, the cap (3), the minimum interval
between runs (30 minutes), the maximum expiry (30 days) and the approved provider/model/mode pairs (none).

`POST /schedules` with the body `{ "prompt", "cron", "timezone"?, "expiresIn", "provider", "mode", "name"? }`
creates one, with the same headers and checks as the other requests, the rate limit included:

- The project and the working directory are always the sending agent's own project and its root; a
  `cwd` or project field in the body is ignored.
- `cron` is Paseo's five-field cron (numbers, `*`, ranges, lists, `*/n`, `a-b/n`), in `timezone` or
  UTC. At least one run must come before the expiry, and no two runs before the expiry may be closer
  than the minimum interval; the plugin checks every run the way Paseo will start them, a wall-clock
  time repeated at the end of summer time included.
- `expiresIn` is mandatory, in Paseo's duration form (`7d`, `12h`, `2h30m`, or seconds), at most the
  maximum expiry.
- `provider` (`provider/model`) and `mode` must be exactly a pair approved for the project.
- `prompt` is at most 4096 bytes, `name` at most 80 characters. An unpaired surrogate in either is
  replaced by U+FFFD, as it would reach Paseo's CLI anyway.

Over the cap the answer is `429`; every other refused check, and a failed CLI call, get the same `404`.
Switchboard calls `paseo schedule create` without a shell: `--cwd`, `--cron`, `--timezone` if given,
`--provider`, `--mode`, `--expires-in <seconds>s`, `--no-archive-on-finish`,
`--name "Switchboard: <name, or the cron expression> #<mark>"`, `--json`, then `--` and the prompt as
the last argument. `PASEO_AGENT_ID` is removed from its environment; the call has a 30-second time
limit and a bounded output buffer. The answer is `202 { "schedule": "<id>" }`. You get one push,
titled with the project name, "New schedule by an agent", which opens this settings page.

Switchboard keeps no list of agent schedules: Paseo's own schedule list (`paseo schedule ls --json`) is
the only truth, read each time it is needed. The mark tells a schedule of Switchboard's from any other:
a random value new for every create, the requested expiry, and a signature with Switchboard's secret
over the project, the random value and the expiry. Only Switchboard can make a mark that verifies for a
project, and Paseo keeps a name as given apart from trimming its ends, so the mark arrives whole. An
**agent schedule** of a project is a schedule whose mark verifies for that project and that Paseo has
not completed.

Before each create, Switchboard reads Paseo's list once and counts the project's agent schedules
against its cap (`429` at the cap). If the list cannot be read, the answer is `404` and no create is
called. A create whose outcome is unclear (no answer in time, no usable ID, an error exit) may still
make its schedule; Switchboard does not look for it or delete it. Instead it counts toward the cap in
memory for two CLI time limits (60 seconds) after the failure, until the list shows it, and from then
on through the list. Two windows remain: a create Paseo carries out more than 60 seconds after it
failed, and one under way while the plugin restarts (the restart forgets the count in memory) that
Paseo carries out only after the restarted plugin's next create read the list. Until Paseo's list
shows such a schedule it does not count, so the project can end up with more agent schedules than its
cap; once the list shows it, it counts, and creates are refused while the project is at or over the
cap.

`GET /schedules` answers `200 { "schedules": [{ "id", "name", "cron", "timezone", "nextRunAt",
"expiresAt" }] }` with the agent schedules of the sender's own project: name (without the mark), cron,
time zone and next run from `paseo schedule ls --json`, the expiry from the mark. Never a prompt. If
Paseo's list cannot be read, the answer is `404`. `DELETE /schedules/<id>` reads the list once more and
deletes one of them with `paseo schedule delete <id> --json`, then answers `202 {}`. The owner's
schedules, another project's agent schedules, unknown IDs, and any ID while the list cannot be read get
`404` without a delete; every other method or path gets `404` without any CLI call (agents cannot
change a schedule). Both count toward the rate limit; a body is ignored.

Runs of agent schedules are tidied up like those of the schedules you enabled, with push on, while
stage 3 is on for their project: for a run of a schedule you did not enable, Switchboard reads Paseo's
list once and checks the schedule's mark against the run's project. If the list cannot be read, the run
is left alone. Each project's dialog lists its agent schedules, as Paseo's list shows them now, with
name, cron, next run and expiry, and switches push off per schedule (it then appears under **Enabled
schedules** with push off). The page checks each mark against every project it knows of: those
Paseo lists and those the settings name. So the agent schedules of a project whose stage 3 is off, or
whose stage-3 rules were removed, are listed too, marked "stage 3 off"; their runs are left alone.
**Delete** reads the list again and deletes only an agent schedule, with the same CLI call, also
one of those. Each call the page
makes to the plugin has a 20-second time limit for all the Paseo and CLI calls it needs together, below
Paseo's 30 seconds for a plugin request.

A project Paseo no longer lists that still has settings (pair rules from or to it, its switch for
messages within it, its rules for schedules by agents) appears under **Removed projects**. Its
**Remove** deletes these settings in one save, but no schedule in Paseo: the agent schedules of
projects Paseo no longer lists stay below, to be deleted one by one. **Remove** waits until the
project's agent schedules are deleted, and while Paseo's schedule list cannot be read. While Paseo's project list cannot
be read, the page says so and offers no **Remove**. **Projects** and **Removed projects** stay on the
page while stage 2 is off, so agent schedules can always be deleted and old settings cleaned up.

The badge secret, an installation ID and the hash of the service token are kept in
`$PASEO_HOME/plugin-data/switchboard`, nothing for stage 3. Files an earlier version kept there for
stage 3 (`agent-schedules.json`, `pending-cleanups.json`) are neither read nor deleted; you may delete
them by hand. The token itself is never stored, shown or logged, and no prompt is kept.

## Development

```sh
npm ci
npm run typecheck
npm test
npm run build:check
```

Tests drive the plugin's server entry against a fake Paseo host (`test/harness.ts`); stage-3 tests put
a fake `paseo` executable first on the plugin's `PATH` (`test/fake-paseo.ts`). The build check compiles
the plugin with Paseo's own compiler.

## License

MIT
