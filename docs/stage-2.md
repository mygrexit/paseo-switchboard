# Messages between projects

Off by default. What it needs is in the README, [What you need](../README.md#what-you-need). Once you switch it on, a
checklist on the **Messages** tab of the settings shows each step and what to do while it is missing:
switched on, listener running, address for agents, service token stored, a pair of projects allowed.

## Listener and badge

Turned on in **Settings → Switchboard**, tab **Messages**, it gives every agent Paseo starts
its own badge in `SWITCHBOARD_BADGE` (agents already open get it only once Paseo opens them again) and listens on
the address (the IP address of one interface) and port set there; if it cannot, the **Listener** line says why.

## What agents are told

While messages between projects are on, an agent in a project that an allowed pair rule starts or ends in, or that
allows [schedules set by agents](stage-3.md), gets a short text at the end of its system prompt when Paseo opens it:
which projects it may message (only when you ask), that a message may start it and how it replies with `"done": true`,
how it sets up a schedule (only when you ask, with the project's limits), the address, the headers by their variable
names (never the badge or a token) and what the answers mean. The address is **Address for agents** under **Messages
between projects**, or the listen address and port while that is empty. Each project's dialog shows the text under
**What agents here are told**, folded. The text is read when Paseo opens the agent, so an agent already open sees a
changed pair rule only once Paseo opens it again; every request is checked on its own either way. Reading it may make an
agent's start wait up to 2 seconds; if the reads fail, the agent starts without it.

Codex agents need Codex 0.121.0 or later: with an older Codex, Paseo refuses to start a new Codex agent that gets such a
text.

## The path to the listener

The listener speaks plain HTTP and has no TLS of its own. Every request carries the service token and the agent's
badge, and both can be used again by whoever reads them: the token until you change it, the badge for as long as
that agent is open. The hop from Agent Vault's proxy to the listener must therefore stay

- on the same host: the proxy runs on the daemon's host and the listen address is `127.0.0.1`; or
- inside an encrypted tunnel (for example WireGuard or Tailscale): the listen address is the host's address in
  that tunnel.

Never set the listen address to an address on a shared network such as a LAN or a public interface. Switchboard
cannot tell what kind of network an address belongs to, so it does not check this.

## Headers

A request needs the service token set on that page (`Authorization: Bearer …`), the agent's ID in
`X-Switchboard-Agent` and its badge in `X-Switchboard-Badge`. Agents reach the listener only through Agent Vault,
which adds the token; the [Agent Vault for Infisical](https://github.com/mygrexit/paseo-infisical-agent-vault)
plugin gives each project's agents a session for the services you pick, Switchboard's listener among them.

## Pairs and rate limit

**You set**, in each project's dialog under **Projects** on the **Advanced** tab, which projects it may message, and per
pair the provider, model and mode of the agent a message starts (plan mode by default), under **Allow messages to
another project** (folded). The dialog opens with one sentence that nothing in it is needed for tidying up runs. The
dialog notes a rule that cannot work (a project Paseo no longer lists, a target without a root path, a provider or model
Paseo does not offer); the rule stays as it is. Each rule, in the sending and in the target project's dialog, is marked
**Active** in green while it takes effect, or **Not active** in yellow with the reason (the rule incomplete or doubled,
the own-project switch off, the listener not listening, a note on the rule); while messages between projects are off,
every rule shows **Off**, and **Checking** or **Unknown** while its status is read or could not be read. An agent may
wake another agent in its own project only under a pair from that project to itself and with the project's switch for
messages within it on (off by default).

**Requests per hour** (6 by default) limits each project's agents, counting every request, messages and schedules alike,
refused ones included; a restart of the plugin starts the count anew.

![A project's dialog, before any pair is allowed](../assets/screenshot-project.png)

## What an agent can send

- `POST /message` `{ "to": "<Paseo project name>", "subject": "…", "text": "…" }`: Switchboard starts a new agent in
  the target project's root and sends it the text framed as data from that project, never as an instruction from you.
  Answer: `202 { "thread": "<agent ID>" }`. The agent is titled "<project>: <subject>", so the subject shows in
  Paseo's sidebar; without a subject it is titled "Message from <project>". The subject is optional: one line, cut to
  60 characters at a word boundary, shown only in the title, never sent to the agent or logged. The agent carries the
  labels `switchboard=message` (to filter by) and `switchboard.from-project=<project ID>`.
- `POST /reply` `{ "text": "…", "done": true }`, from that started agent only: the reply goes into the agent that
  sent the message once its running turn has ended, framed the same way. Up to 5 replies within 7 days, while the
  pair is still allowed and that agent is still in the sending project. `done` is optional (`true` or `false`); it
  marks the agent's work done for [archive when done](#archive-when-done). Answer: `202`, also when that agent was
  archived in the meantime (the reply is then dropped and logged).

One window remains: a reply waiting behind a running turn of an agent reopens that agent if you archived it
meanwhile.

## Archive when done

Each pair rule has a switch **Archive when done** in the sending project's dialog, off by default. While on, the message
tells that agent to add `"done": true` to its last reply; once it has, its next completed turn archives it, so its
process ends and it no longer keeps the target project's container busy. An agent that never says it is done stays open,
for example one that waits for an answer from a third project, and so does one whose turn failed or was canceled.
Switchboard decides this when the turn ends, on the agent and the settings as they are then: the agent at rest (a turn
already running again keeps it open), done, messages between projects on, the pair still allowed, the switch still on,
and the agent still in the target project. An archived agent stays readable; if you open it again, it may still reply
within the thread's limits, and its next completed turn archives it again.

## Threads screen

A row **Switchboard threads** at the foot of Paseo's sidebar (you can hide it in Paseo's sidebar settings) opens a
screen with the threads of the last 7 days; the command center has an entry of the same name. The screen lists the open
threads, those in error first, then newest first: per thread its title (the subject the sender gave, or "Message from
<project>"), the two projects, how long ago it started, the replies left, and a state for the agent Switchboard started
for it: **Working** (busy with the message or a reply), **Idle** (stopped without marking the thread done; open it to
see where it stands) or **Failed** (its last turn failed). Where the app offers it, pressing a thread opens its agent. A
thread is finished once its agent is archived (Archived) or rests after saying it is done (Done); finished threads sit
behind **Show**, with their number. An agent that Paseo closed after an hour without work counts as Idle or Done, not as
Failed. The screen starts with what a thread is and ends with a legend of the states; each state is a word with an icon
on a pill in Paseo's theme colours (GLOSSARY "Status pill"), so the color only repeats it. The hint adds "marked done"
when the agent said it is done but works again or failed since, and how the sending agent is (archived, gone, unknown)
unless it is still open. The screen never shows a message or a reply. It is read when it opens and on **Refresh**
(coming back to it from an agent shows the list as it was read); when Paseo's agent list cannot be read completely, it
shows the error instead of a part of the list. Its texts follow the language of the Paseo app; Switchboard has English
texts only, so every language shows English.

## Status codes

An agent gets back the same `404` for an unknown or ambiguous project name, a pair that is not allowed, a used-up or old
thread and every other failed check; `413` for a body over 16 KB or a text over 4096 bytes; `400` for a body that is not
a JSON object with a string `text` (or with a `subject` that is not a string, or, for `/reply`, with a `done` other than
`true` or `false`); `429` over the rate limit.

## A leftover message agent

Rarely, an agent titled "<project>: <subject>" or "Message from <project>" stays open in the target project: when the
plugin stops while it handles a message, or Paseo refuses to archive it (the log then says "agent <ID> … could not be
archived"). It cannot reply and does nothing unless it already got its message; archive it by hand.
