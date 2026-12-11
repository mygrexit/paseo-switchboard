# Schedules set by agents

Off by default, and needs [messages between projects](stage-2.md) on.

## What you set

**You set**, with messages between projects on, in each project's dialog under **Projects** on the **Advanced** tab: the
switch **Schedules set by agents**, the cap (**Schedules at a time**, 3), the minimum interval between runs (30
minutes), the maximum expiry (30 days) and the approved providers and modes (none); the limits and approved providers
show once the switch is on. Each new schedule sends you a push, titled with the project name, which opens the
**Schedules** tab of the settings.

## Asking an agent for a schedule

While a project allows schedules set by agents, its agents learn at start, in one line of the [agent
instructions](stage-2.md#what-agents-are-told), how to set one up: only when you ask, never because a message from
another project asks, the three requests below, the body's fields and the project's limits. Ask an agent there for a
schedule in your own words; an agent opened before you switched the project on learns it once Paseo opens it again.

## What an agent can send

**An agent can**, with the same [headers](stage-2.md#headers), checks and
[rate limit](stage-2.md#pairs-and-rate-limit) as for messages:

- `POST /schedules` `{ "prompt", "cron", "timezone"?, "expiresIn", "provider", "mode", "name"? }` creates a
  schedule in its own project's root, whatever the body says. `cron` is Paseo's five-field cron, in `timezone` or
  UTC; at least one run must come before the expiry, and no two runs closer than the minimum interval.
  `expiresIn` is mandatory, in Paseo's form (`7d`, `12h`, `2h30m`, or seconds), at most the maximum expiry.
  `provider` (`provider/model`) and `mode` must be an approved provider and mode. `prompt` is at most 4096 bytes,
  `name` at most 80 characters. Answer: `202 { "schedule": "<id>" }`.
- `GET /schedules`: `200 { "schedules": [{ "id", "name", "cron", "timezone", "nextRunAt", "expiresAt" }] }`, the
  agent schedules of its own project, never a prompt.
- `DELETE /schedules/<id>`: deletes one of those, `202 {}`. Agents cannot change a schedule.

**It gets back** `429` at the cap; the same `404` for every other refused check, a failed `paseo` call, an ID that
is not one of its project's agent schedules, and any other method or path.

## The mark

Paseo's schedule list is the only truth: an agent schedule of a project is one whose name ends in a mark that
names the project and that Switchboard signed for it. A schedule without that signed mark, such as one you set up
by hand, is never counted, listed, deleted or tidied up as an agent schedule, even with the same name, prompt and
cadence.

The runs of an agent schedule are tidied up like those of your enabled schedules ([tidy up scheduled runs](stage-1.md)),
with push on, as long as Paseo lists the schedule, also once its project no longer allows schedules set by agents or
messages between projects are off: tidying up gives no new rights, it only archives silent runs.

## The cap

A create whose outcome is unclear (for example no answer in time) counts toward the cap for 60 seconds, then once
Paseo lists it. So a project can end up over its cap, until the list shows the schedule, in two windows: a create
Paseo carries out more than 60 seconds after it failed, and one under way while the plugin restarts.

## In the project dialog

Each project's dialog lists its agent schedules (name, rhythm, next run, end), switches push per schedule and deletes
one with **Delete**. The push switch only switches the push; it is the same switch as the schedule's under **Tidy up
scheduled runs**, and is kept in the settings list `schedules` as an entry with push off. Agent schedules of projects
Paseo no longer lists appear under **Schedules set by agents of removed projects**. A project that does not allow them
still shows its agent schedules, marked "keeps running": switching the project off, or messages between projects, does
not stop them, and their silent runs are still archived, so delete them to stop them. Listing and **Delete** each end
within 20 seconds, Paseo's schedule list read first included: when Paseo answers slower, for example on a busy machine,
the page says it could not list or delete, and the plugin log says why.

**Rollback to 0.4.0**: the settings keep their shape, so 0.4.0 reads them. There, an agent schedule with push off is
an enabled schedule of yours and tidied up without a push; one with push on is tidied up only while messages between
projects are on and its project allows schedules set by agents, unless an entry with push on is left for it (0.4.0's
dialog left one after push went off and on again). Here such a leftover entry keeps the push on, and switching push off
and on removes it.

An entry in `schedules`, with push on or off, makes a schedule one of your enabled schedules, which stage 1 takes by
its ID alone, also for an agent schedule: [accepted](../.out-of-scope/agent-schedule-entry-by-id.md).

## Removed projects

A project Paseo no longer lists that still has settings appears under **Removed projects**. Its **Remove** deletes those
settings in one save, but no schedule in Paseo. It waits until the project's agent schedules are deleted, and while
Paseo's schedule list cannot be read; while Paseo's project list cannot be read, the page offers no **Remove**.
**Projects** and **Removed projects** stay on the **Advanced** tab while messages between projects are off, so agent
schedules can always be deleted and old settings cleaned up.
