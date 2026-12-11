# Tidy up scheduled runs

On by default. How to enable a schedule is in the README, [Set up](../README.md#set-up).

## The word silent

Paseo does not ask a run for `silent`; the schedule's prompt has to. A sentence like this does it: "If there is nothing
new since the last run, reply with only the word silent." Without it every run is a report. The **Schedules** tab asks
whether a prompt has it once the five newest runs of an enabled schedule all reported (**Hide question**, when the
prompt already has it, stops the question until a later run of the schedule is silent, for 35 days at most, or until you
switch the schedule off and on again), says when its last run failed, and asks whether **Archive on finish** is still on
once Paseo archived the last run before Switchboard read it (Paseo does not show that setting without the prompt, so
Switchboard cannot read it).

**Rollback to 0.5.0**: the settings stay valid there; 0.5.0 ignores the answers that a prompt already has the sentence
and when a schedule was switched on, and asks again once the last three runs reported. A change saved under 0.5.0 drops
both.

## Answer protocol for scheduled runs

The first non-empty line of a run's first answer (the last message of its first turn) decides:

- `silent` (any case, surrounding whitespace and one trailing full stop allowed): nothing to report; the run is
  archived, with its workspace when no other agent is in it.
- Anything else is a report and stays open. Report lines of the form `<n> [deadline] [reply] [info]` (a number
  from 1 to 99 and up to three distinct tags) are the documented format for reports.

It is read strictly, so that nothing in doubt is archived: a blank last message, `**silent**`, `silently`,
`silent – but`, a no-break space or a look-alike letter such as `ſ` make a report, and `07 deadline` gets the
plain push. Only a line feed ends a line; whitespace and case are ASCII only.

## Push for a report

The push is built from fixed texts only; no other character of the answer reaches it. Its title is the run's
project name ("Scheduled run" without one), and tapping it opens the run. Its body, for a report line in the
format above, gives the count and the tags in the order given: `3 deadline reply` gives "3 new suggestions ·
Deadline · Reply possible" (German: "3 neue Vorschläge · Frist · Antwort möglich"); `info` reads "FYI" ("zur
Info"). Any other first line gives "New report from a scheduled run" ("Neuer Bericht eines geplanten Laufs").

A push is sent at most once per run and never retried; a failed one is only logged. While one of your Paseo
clients was active in the last three minutes, Paseo shows it there instead of on your phone. From Paseo 0.21.0 on,
Paseo drops it while your desktop or web app shows that run and you used it in the last three minutes;
Switchboard logs that and sends no second push.

## What is never touched

- Runs of schedules you did not enable, background agents and subagents.
- Schedules without Switchboard's signed mark, as agent schedules: see [schedules set by agents, the
  mark](stage-3.md#the-mark).
- Runs that failed, were canceled, wait on a permission, are already archived, or have more than one turn (for example
  because you already replied).
- Your projects' files on disk.

Switchboard adds no label to runs: Paseo lets a plugin set labels only on agents it creates. Each run already carries
Paseo's labels `paseo.schedule-id` and `paseo.schedule-run`, which find a schedule's runs (`paseo agent ls --label` from
Paseo 0.20 on).

## Remaining windows

Each run is handled at most once, also across restarts. Right before each step (the push, the archive of the run,
the archive of its workspace), Switchboard checks the run again; if anything changed, or Paseo does not answer in
time, the step is not taken and the log says why. Paseo offers no lock, so some windows remain, short as long as
Paseo answers promptly:

- A change during that check, after the read that would have shown it, is not seen: a schedule you disable then
  still gets its push or archive, and a reply you send then is archived with the run.
- An agent that starts in a run's workspace right before the workspace is archived is not seen.

A reply between projects has a window of its own; see [messages between projects,
`/reply`](stage-2.md#what-an-agent-can-send).
