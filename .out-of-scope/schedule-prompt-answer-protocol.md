# Checking a schedule's prompt for the answer protocol

Switchboard does not check whether the prompt of an enabled stage-1 schedule asks for the answer protocol
(`silent` on the first line when there is nothing to report). The settings page notes an enabled schedule ID
that `paseo schedule ls` does not list, and nothing about its prompt.

## Why this is out of scope

**The plugin does not read the owner's prompts.** It never keeps a prompt, never shows one, and reads no
prompt for the settings page or for an agent. The only prompt it compares is the one an agent's own
`POST /schedules` request just sent, while it looks for a schedule left behind by a failed create. A check
of the owner's schedules would need `paseo schedule inspect` for each of them, and would bring every
prompt into the plugin process for a yes or no.

**A check can only guess.** A prompt instructs the run; it does not contain the protocol in a form that can
be matched. "The word `silent` occurs somewhere" holds for a prompt that tells the run never to answer
`silent`, and fails for one that refers to a shared instruction file. A note based on that would be wrong in
both directions.

**A missing protocol is already visible and safe.** Stage 1 archives a run only when its first answer is
silent; anything else is a report. A schedule whose prompt lacks the protocol is never archived. With push on,
the owner is told about each of its runs, which shows the problem.

**It would need a second time mechanism.** One `inspect` per enabled schedule, each with the RPC's CLI time
limit, can run past Paseo's 30 seconds for a plugin request as soon as there are a few schedules. Keeping it
within that would need a budget over all calls, next to the per-call limits. That was ruled out for schedule
requests (`schedule-request-queue-budget.md`) for the same reason.

## Prior requests

- #52: "Settings page shows why a stage does not work" (the part: a schedule whose prompt does not contain
  the answer protocol)
