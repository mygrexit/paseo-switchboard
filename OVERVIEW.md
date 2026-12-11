# Switchboard

Switchboard tidies up after your scheduled agents and, when you turn it on, lets agents in isolated projects
message other projects and schedule checks in their own, under rules you set. It does three jobs: **Tidy up
scheduled runs** is on by default; **Messages between projects** and **Schedules set by agents** stay off until you
turn them on in **Settings → Switchboard**, whose first tab, **Overview**, shows each job's state at a glance.

Switchboard was built with the help of AI coding agents and has had no independent review or security audit.
Read the code before you rely on it, above all before you turn on messages between projects and schedules set by
agents, which open a network listener and let agents act across projects.

## What it does

- **Tidy up scheduled runs.** For the schedules you enable, Switchboard reads each run's first answer. A run
  whose first line is `silent` is archived, with its workspace when no other agent is in it. Paseo does not ask for
  `silent`: each schedule's prompt has to, for example "If there is nothing new since the last run, reply with only
  the word silent." Anything else is a
  report: the run stays open and you get one push, titled with the project name, that says what kind of report
  it is (for example "1 new suggestion · Deadline"). Runs of other schedules, background agents and subagents
  are never touched.
- **Messages between projects.** An agent sends a message to Switchboard's listener. Switchboard starts a new
  agent in the target project, titled "<project>: <subject>" (or "Message from <project>" without a subject), and sends
  it the text framed as data from that project, never as an instruction from you. That agent can send up to 5 replies
  within 7 days, which go into the agent that sent the message. Only pairs of projects you allowed can message, with the
  provider, model and mode you set per pair. The **Switchboard threads** screen lists the threads of the last 7 days
  with the state of each started agent (Working, Idle, Done, Failed, Archived) and opens it.
- **Schedules set by agents.** With messages between projects on, an agent can create, list and delete schedules in
  its own project only, within a cap, a minimum interval between runs, a maximum expiry and the providers and
  modes you approve per project. Its agents learn at start how, and set one up only when you ask. Each new schedule
  sends you a push. Their silent runs are archived like those of your own schedules.

## Setup

Tidying up scheduled runs needs Paseo 0.18.2 or later and nothing else. Its tab **Schedules** in **Settings →
Switchboard** lists
Paseo's schedules by name, project, rhythm, last and next run, switch on the schedules to handle, add the sentence
about `silent` to their prompts, and turn **Archive on finish** off for them; otherwise Paseo archives each run
itself, also those with news. Push is on per schedule and can be
switched off there; push texts are in English or German.

Messages between projects and schedules set by agents are for projects that run apart, in separate containers or as
separate users. They need [Infisical Agent
Vault](https://infisical.com/docs/documentation/platform/agent-vault/overview) as the only way to the listener, and a
protected network path from its proxy to the listener. You set the listen address (the IP address of one interface), the
port and the service token Agent Vault attaches, and, in each project's dialog under **Projects** on the **Advanced**
tab, which projects it may message and its rules for schedules. Once it is on, a checklist on the **Messages** tab shows
what is still missing (switched on, listener running, address for agents, service token stored, a pair allowed). Details
are in the [README](https://github.com/mygrexit/paseo-switchboard#readme).

**The path to the listener must be protected.** The listener speaks plain HTTP and has no TLS of its own. Every
request carries the service token and the agent's badge, and both can be used again by whoever reads them: the
token until you change it, the badge for as long as that agent is open. So keep the hop from Agent Vault's proxy
to the listener either

- on the same host: run the proxy on the daemon's host and set the listen address to `127.0.0.1`; or
- inside an encrypted tunnel (for example WireGuard or Tailscale): set the listen address to the host's address
  in that tunnel.

Never set the listen address to an address on a shared network such as a LAN or a public interface.

## Data access and permissions

Switchboard runs inside the Paseo daemon, as the daemon's user.

Through Paseo's plugin interface it:

- reads agents (status, labels, placement; archived ones too for the threads screen and the schedule list's last
  runs), the last turn of a run of an enabled schedule, Paseo's project list and its provider list;
- archives silent runs and their workspaces, and archives an agent it started for a message that could not be
  delivered;
- writes its own metadata entries on agents: `switchboard/handled` on each run it handled, `switchboard/thread`
  on each agent it started for a message;
- creates one agent per message and sends messages and replies into agents through Paseo's queue;
- sends pushes through Paseo's notifications (reports of scheduled runs, new schedules set by agents);
- while messages between projects are on, adds the environment variable `SWITCHBOARD_BADGE` to every agent Paseo starts.

It runs the `paseo` CLI for schedules only, without a shell and without an agent's ID in its environment:

- `paseo schedule ls --json`, to find agent schedules and to list the schedules on the settings page;
- `paseo schedule create … --json` (schedules set by agents), always in the requesting agent's own project;
- `paseo schedule delete <id> --json`, for an agent schedule, on request of an agent of its project or by you on
  the settings page. A schedule without Switchboard's signed mark is never deleted.

**Network.** Switchboard makes no outgoing network requests of its own. Tidying up runs opens no port. While messages
between projects are on, Switchboard runs a plain HTTP listener on the address and port you set (one interface, never a
wildcard); it does not encrypt, which is why **Setup** asks for a protected path to it. Every request needs the service
token, the agent's ID and its badge, an HMAC of the agent's ID with Switchboard's secret. Requests are limited per
project and hour (6 by default).

**Where text goes.** A message, a reply or a schedule's prompt that an agent sends becomes input to another
agent (the agent started for the message, the agent that sent it, or the schedule's runs), and so reaches that
agent's provider. A run's push carries only fixed texts, the project name, and the count and tags of the
report line; no other text from the answer reaches it.

**What is stored.** In `$PASEO_HOME/plugin-data/switchboard` (folder 0700, files 0600): a 32-byte random secret
and the SHA-256 hash of the service token. The token itself is never stored, shown or logged, and no prompt is
kept. Nothing about runs, threads or schedules is stored there: the plugin's metadata entries sit on the agents,
and agent schedules are recognized by a signed mark at the end of their name in Paseo's schedule list. The
request counts of the rate limit are held in memory only.

**Logs.** Log lines carry IDs and fixed words, never answer text, message text or a secret.

## Limitations

- Paseo offers no lock. A change made between Switchboard's last check and its step is not seen: for example, a
  reply you send to a silent run at that moment is archived with the run.
- Agents already open when messages between projects are turned on get their badge only once Paseo opens them again.
- Rarely, an agent a message started (titled "<project>: …" or "Message from <project>") stays open in the target
  project, for example when the plugin stops while it handles a message. It does nothing unless it already got its
  message; archive it by hand.
- Paseo keeps one source per plugin ID. Moving Switchboard to another source means removing and adding it again,
  and its settings are lost on the way.

More: [tidy up scheduled runs](https://github.com/mygrexit/paseo-switchboard/blob/main/docs/stage-1.md),
[messages between projects](https://github.com/mygrexit/paseo-switchboard/blob/main/docs/stage-2.md),
[schedules set by agents](https://github.com/mygrexit/paseo-switchboard/blob/main/docs/stage-3.md).
