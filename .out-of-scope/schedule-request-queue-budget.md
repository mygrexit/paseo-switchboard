# A time budget for one schedule request in its project's queue

Switchboard does not cap how long a single `POST /schedules` may hold its sending project's queue beyond the time limits each call already has.

## Why this is out of scope

Every request runs in one serial queue per sending project, so a slow schedule request delays that project's next message or reply. Each CLI call already has a 30-second limit, so the wait is bounded: a request runs at most `ls` (only at the cap), `create`, and — only after a failed create — the clean-up's `ls` plus `inspect` and `delete` for up to five candidates. While the project has pending clean-ups (#43), each of its schedule requests first runs one more `ls` plus `inspect` and `delete` for up to five candidates per pending clean-up; the cap keeps their number small.

In practice the long case does not occur:

- If the CLI hangs, the clean-up's `ls` fails as well and the clean-up stops at once (about 90 seconds in total).
- The arithmetic worst case (several minutes) needs five unrecorded schedules that match the failed request's name, cadence and target exactly, with every call succeeding just under its limit. Realistically there are zero or one candidates.

The obvious ways to shorten it make the plugin less closed or add complexity for a case that does not happen:

- Moving the clean-up out of the queue would let a second, identical request from the same project create a schedule that the clean-up then deletes before it is recorded.
- An extra overall budget would add a second timing mechanism next to the per-call limits, and would leave more schedules behind for the owner to check by hand.

## Prior requests

- #27: "Bound how long one schedule request can hold its project's queue"
